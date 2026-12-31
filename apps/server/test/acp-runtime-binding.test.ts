import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  HarnessApi,
  HttpSseTransport,
  ProjectAutomationApi,
  RestCorralRepository,
  WorkspacesApi,
} from '@corral/client';
import {
  type CompareLaunchResult,
  type CreateRunRequest,
  type ExternalAgentConfig,
  type MeetingView,
  TERMINAL_RUN_STATUSES,
} from '@corral/contracts';
import { externalTurnViews, InProcessTransport, waitForProjection } from '@corral/core';
import { openDatabase, SqliteEvidenceStore, SqliteRunStore } from '@corral/storage-sqlite';
import { ScriptedAgentAdapter } from '@corral/testkit';
import { PNG } from 'pngjs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { acpSessionStore } from '../src/acp-registry/binder.ts';
import { startCorralServer } from '../src/app.ts';
import type { GhResult } from '../src/pull-requests/gh.ts';
import { systemTimers } from '../src/runtime.ts';
import { FAKE_PROFILES, fakeOpenAI, fauxAssistantMessage } from '../src/testing.ts';
import { checkVersion } from './fixtures/workspace-checks.ts';

vi.setConfig({ testTimeout: 45_000, hookTimeout: 45_000 });

const wait = { timeout: 10_000 };
const fixturePath = new URL('../../../packages/adapter-acp/test/acp-fixture.mjs', import.meta.url)
  .pathname;
const readWorker = (file: string) =>
  readFileSync(new URL(`../../../packages/adapter-acp/test/${file}.mjs`, import.meta.url), 'utf8');
const writingAgent = `
  import { writeFileSync } from 'node:fs';
  import { createInterface } from 'node:readline';
  const send = (value) => console.log(JSON.stringify({ jsonrpc: '2.0', ...value }));
  for await (const line of createInterface({ input: process.stdin })) {
    const msg = JSON.parse(line);
    if (msg.method === 'initialize')
      send({ id: msg.id, result: { protocolVersion: 1, agentInfo: { version: '1.0' }, agentCapabilities: {} } });
    if (msg.method === 'session/new') send({ id: msg.id, result: { sessionId: 's' } });
    if (msg.method === 'session/prompt') {
      writeFileSync('result.txt', 'written by the agent');
      send({ method: 'session/update', params: { sessionId: 's', update: {
        sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Wrote result.txt' } } } });
      send({ id: msg.id, result: { stopReason: 'end_turn', usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 } } });
    }
  }`;

async function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'acp-bound-'));
  const source = join(root, 'source');
  const workspace = join(root, 'workspace');
  const logFile = join(root, 'fixture.log');
  vi.stubEnv('ACP_FIXTURE_LOG', logFile);
  const fake = fakeOpenAI({
    titleFromRequest: true,
    env: { OPENAI_API_KEY: 'fixture' },
    configDir: join(root, 'accounts'),
  });
  const token = 'local-acp-binding-fixture-token';
  const idle: Array<{ expire: () => void; cancelled: boolean }> = [];
  const optionsForServer = {
    timers: {
      ...systemTimers,
      after(ms: number, expire: () => void) {
        if (ms !== 15 * 60_000) return systemTimers.after(ms, expire);
        const timer = { expire, cancelled: false };
        idle.push(timer);
        return () => {
          timer.cancelled = true;
        };
      },
    },
    workspace,
    bootstrapToken: token,
    worktreeRoot: join(root, 'copies'),
    agents: new ScriptedAgentAdapter({ turns: 1 }),
    live: { ...fake.live, defaultProfiles: async () => FAKE_PROFILES },
    gh: async (args: string[]): Promise<GhResult> =>
      args[1] === 'list' ? { code: 0, stdout: '[]' } : { code: 1, stdout: '' },
  };
  let server = await startCorralServer(optionsForServer);
  const db = openDatabase(join(workspace, '.corral-state/corral.db'));
  const connect = async () => {
    const login = await fetch(`${server.url}/api/v1/session`, {
      method: 'POST',
      headers: { origin: server.url, 'content-type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    const url = server.url;
    return ((input, init) => {
      const headers = new Headers(init?.headers);
      headers.set('origin', url);
      headers.set('cookie', login.headers.get('set-cookie')?.split(';')[0] ?? '');
      headers.set('x-corral-csrf', login.headers.get('x-corral-csrf') ?? '');
      if (init?.body && !headers.has('content-type'))
        headers.set('content-type', 'application/json');
      return fetch(input, { ...init, headers });
    }) as typeof fetch;
  };
  let call = await connect();
  const options = () => ({
    baseUrl: server.url,
    fetch: ((...args) => call(...args)) as typeof fetch,
  });
  const api = () => new ProjectAutomationApi(options());
  const files = () => new WorkspacesApi(options());
  execFileSync('git', ['init', '-q', '-b', 'main', source]);
  writeFileSync(join(source, 'target.txt'), 'pinned');
  execFileSync('git', ['-C', source, 'add', '.']);
  execFileSync('git', [
    '-C',
    source,
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@local',
    'commit',
    '-qm',
    'seed',
  ]);
  await files().bind('default', source);
  const session = async (copy: boolean) => {
    const created = await new RestCorralRepository(options()).createSession({
      projectId: 'default',
      title: 'fixture',
    });
    if (!created.ok) throw new Error(created.message);
    if (copy) await files().createWorktree(created.session.sessionId);
    return created.session.sessionId;
  };
  const sessionId = await session(true);
  const copy = (
    db.prepare('SELECT worktree_path FROM session_worktrees WHERE session_id=?').get(sessionId) as {
      worktree_path: string;
    }
  ).worktree_path;
  const start = (
    request: Pick<CreateRunRequest, 'choice' | 'brief' | 'taskScope'>,
    mode: 'live' | 'mock' = 'live',
    inSession = sessionId,
  ) =>
    new HttpSseTransport(options()).startRun({
      schemaVersion: '0.1',
      commandId: `cmd_${crypto.randomUUID()}`,
      mode,
      permissionMode: 'accept_checks',
      sessionId: inSession,
      ...request,
    });
  const finish = async (
    pending: ReturnType<typeof start> | { runId: string | null; receipt: { error?: unknown } },
  ) => {
    const run = await pending;
    if (!run.runId) throw new Error(JSON.stringify(run.receipt.error));
    return waitForProjection(new InProcessTransport(server.coordinator), run.runId, (p) =>
      TERMINAL_RUN_STATUSES.has(p.status),
    );
  };
  function external(agentId: string, brief: string, writes = true, config?: ExternalAgentConfig) {
    return {
      choice: { modelProfile: 'acp-only', externalAgent: { agentId, config } },
      brief,
      ...(writes ? {} : { taskScope: 'review_only' as const }),
    };
  }
  const register = (...command: string[]) =>
    api().registerExternalAgent({ preset: 'custom', command });
  return {
    root,
    idle,
    api,
    files,
    setPiResponses: fake.setResponses,
    harnesses: () => new HarnessApi(options()),
    repository: () => new RestCorralRepository(options()),
    db,
    request: (path: string, init?: RequestInit) => call(`${server.url}/api/v1${path}`, init),
    get server() {
      return server;
    },
    transport: () => new HttpSseTransport(options()),
    copy,
    source,
    start,
    finish,
    session,
    sessionId,
    external,
    register,
    registerFixture: () => register(process.execPath, fixturePath),
    registerV1Fixture: () =>
      api().registerExternalAgent({
        preset: 'custom',
        command: [process.execPath, fixturePath],
        protocolPreference: 'v1',
      }),
    registerScript: (script: string) =>
      register(process.execPath, '--input-type=module', '-e', script),
    log: () =>
      existsSync(logFile)
        ? readFileSync(logFile, 'utf8')
            .trim()
            .split('\n')
            .map((line) => JSON.parse(line) as { event: string; [key: string]: unknown })
        : [],
    configDir: join(root, 'accounts'),
    async restart() {
      await server.close();
      server = await startCorralServer(optionsForServer);
      call = await connect();
    },
    async close() {
      await server.close();
      db.close();
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
let f: Awaited<ReturnType<typeof fixture>>;
beforeEach(async () => {
  f = await fixture();
});
afterEach(async () => {
  await f?.close();
});

it('keeps project instructions on the linked host and out of ACP and review copies', async () => {
  const original = 'HOST_APPROVED_INSTRUCTIONS';
  const untrusted = 'COPY_INSTRUCTIONS';
  writeFileSync(join(f.source, 'AGENTS.md'), original);
  writeFileSync(join(f.copy, 'AGENTS.md'), untrusted);
  const api = f.api();
  const preview = await api.previewProjectInstructions('default', 'AGENTS.md');
  await api.trustProjectInstructions('default', preview.source, preview.expectedHash);
  const prompts: string[] = [];
  const runPi = async () => {
    f.setPiResponses([
      (context) => {
        prompts.push(JSON.stringify(context.messages));
        return fauxAssistantMessage('Checked.');
      },
    ]);
    const completed = await f.finish(
      f.start({ choice: { modelProfile: 'model-a' }, brief: 'Inspect the project.' }),
    );
    expect(completed.status).toBe('succeeded');
    return prompts.at(-1);
  };
  expect(await runPi()).toContain(original);
  expect(prompts[0]).not.toContain(untrusted);
  const { agentId } = await f.registerV1Fixture();
  const external = await f.finish(f.start(f.external(agentId, '@say Ready')));
  expect(external.status).toBe('succeeded');
  const payloads = f.log().filter((row) => row.event === 'prompt');
  expect(payloads).toHaveLength(1);
  expect(payloads[0]?.text).not.toContain(original);
  expect(payloads[0]?.text).not.toContain(untrusted);
  expect(
    f.server.coordinator.getRunSnapshot(external.runId)?.projectInstructionsRevision,
  ).toBeUndefined();
  f.db.prepare('UPDATE work_sessions SET permission_review_copy=1 WHERE id=?').run(f.sessionId);
  const review = await runPi();
  expect(review).not.toContain(original);
  expect(review).not.toContain(untrusted);
});

it('keeps each blind reply and secretary action in a separate read-only ACP session', async () => {
  vi.stubEnv('ACP_FIXTURE_MODES', 'read-only');
  const { agentId } = await f.registerV1Fixture();
  const external = (value: string) => ({
    modelProfile: 'acp-only',
    externalAgent: {
      agentId,
      config: {
        model: { configId: 'model', value },
        reasoning: { configId: 'thinking', value: 'high' },
      },
    },
  });
  const post = (path: string, body: unknown) =>
    f.request(path, { method: 'POST', body: JSON.stringify(body) });
  const created = await post('/sessions', {
    projectId: 'default',
    title: 'ACP meeting',
    meeting: {
      version: 1,
      participants: ['alpha', 'beta'].map((name) => ({
        name,
        participantId: name,
        ...external(name),
        prompt: 'inspect before replying\n@tool read target.txt\n@say answer-' + name,
      })),
      secretary: {
        ...external('notes'),
        prompt:
          'work from the record\n@say {"decisionPoints":[],"agreements":[],"remainingDissent":[],"unverifiedFacts":[]}',
      },
    },
  });
  expect(created.ok).toBe(true);
  const { session } = await created.json();
  const path = `/sessions/${session.sessionId}/meeting`;
  const read = async () => (await (await f.request(path)).json()) as MeetingView;
  const message = {
    kind: 'message',
    commandId: 'ask_acp',
    mode: 'live',
    text: 'Review',
    blind: true,
  };
  expect((await post(path + '/rounds', message)).ok).toBe(true);
  await vi.waitFor(async () => {
    const view = await read();
    expect(view.rounds[0]?.answers.map((a) => a.status)).toEqual(['answered', 'answered']);
    expect(view.liveNotes?.readings[0]?.error).toBeNull();
  }, wait);
  const minutes = { kind: 'request_minutes', commandId: 'minutes_acp', mode: 'live' };
  expect((await post(path + '/rounds', minutes)).ok).toBe(true);
  await vi.waitFor(
    async () => expect((await read()).rounds[1]?.answers[0]?.status).toBe('answered'),
    wait,
  );
  expect((await post(path + '/rounds', minutes)).ok).toBe(true);
  const events = (event: string) => f.log().filter((e) => e.event === event);
  const prompts = events('prompt');
  expect(prompts).toHaveLength(4);
  expect(new Set(prompts.map((p) => p.sessionId)).size).toBe(4);
  expect(prompts[0]?.text).not.toContain(
    'answer-' + (String(prompts[0]?.text).includes('answer-alpha') ? 'beta' : 'alpha'),
  );
  expect(prompts[2]?.text).toContain('answer-alpha');
  expect(prompts[2]?.text).toContain('answer-beta');
  expect(events('new').map((e) => e.cwd === f.source)).toEqual([true, true, false, false]);
  expect(events('set_mode').map((e) => e.modeId)).toEqual(Array(4).fill('read-only'));
  const settings = events('set_config_option');
  expect(
    settings
      .filter((e) => e.configId === 'model')
      .map((e) => e.value)
      .sort(),
  ).toEqual(['alpha', 'beta', 'notes', 'notes']);
  expect(settings.filter((e) => e.configId === 'thinking').map((e) => e.value)).toEqual(
    Array(4).fill('high'),
  );
  expect(
    f.db
      .prepare('SELECT count(*) AS count FROM acp_sessions WHERE session_id=?')
      .get(session.sessionId),
  ).toMatchObject({ count: 0 });
});

async function participantMeeting(agentId: string) {
  const post = async (path: string, data: unknown) => {
    const response = await f.request(path, { method: 'POST', body: JSON.stringify(data) });
    expect(response.ok).toBe(true);
    return response.json();
  };
  const { session } = await post('/sessions', {
    projectId: 'default',
    title: 'Shared agent',
    meeting: {
      version: 1,
      participants: ['north', 'south'].map((name) => ({
        participantId: name,
        name,
        ...(name === 'north' ? { aliases: ['hang'] } : {}),
        modelProfile: 'same-model',
        externalAgent: { agentId },
        prompt: `Use the record.\n@say answer-${name}`,
      })),
      secretary: { modelProfile: 'model-a' },
    },
  });
  const path = `/sessions/${session.sessionId}/meeting`;
  const read = async () => (await (await f.request(path)).json()) as MeetingView;
  await post(`${path}/board`, {
    commandId: 'pause_notes',
    expectedRevision: (await read()).revision,
    action: { kind: 'set_live_notes', paused: true },
  });
  const send = (commandId: string, text: string, seat = 'north') =>
    post(`${path}/rounds`, {
      kind: 'message',
      commandId,
      text,
      mode: 'live',
      ...(seat === 'blind' ? { blind: true } : { mentions: [seat] }),
    });
  const answered = async (commandId: string, text: string, seat = 'north') => {
    await send(commandId, text, seat);
    await vi.waitFor(async () => {
      const last = (await read()).rounds.at(-1);
      expect(last?.answers.map((answer) => answer.status)).toEqual(
        seat === 'blind' ? ['answered', 'answered'] : ['answered'],
      );
    }, wait);
  };
  const stop = async () => {
    const id = (await read()).rounds.at(-1)?.roundId;
    expect(id).toBeDefined();
    await post(`${path}/rounds/${id}/stop`, {});
    await vi.waitFor(async () => {
      expect((await read()).rounds.at(-1)?.answers[0]?.status).toBe('stopped');
    }, wait);
  };
  return { send, answered, stop, prompts: () => f.log().filter((e) => e.event === 'prompt') };
}

it('keeps ordinary ACP sessions per seat across blind rounds and reloads only unseen posts after restart', async () => {
  vi.stubEnv('ACP_FIXTURE_CAPS', 'v2');
  const { agentId } = await f.registerFixture();
  const { answered, prompts } = await participantMeeting(agentId);
  await answered('first', 'opening-marker');
  await answered('other', 'other-marker', 'south');
  await answered('sealed', 'blind-marker', 'blind');
  await answered('back', 'follow-up-marker');
  await answered('back', 'follow-up-marker');
  await answered('other_back', 'other-follow-up', 'south');
  const turns = prompts();
  expect(turns).toHaveLength(6);
  expect(new Set(turns.slice(0, 4).map((turn) => turn.sessionId)).size).toBe(4);
  expect(turns[4]?.sessionId).toBe(turns[0]?.sessionId);
  expect(turns[5]?.sessionId).toBe(turns[1]?.sessionId);
  expect(turns[4]?.text).not.toContain('opening-marker');
  expect(turns[4]?.text).toContain('other-marker');
  expect(turns[5]?.text).not.toContain('other-marker');
  for (const turn of turns.slice(4)) {
    expect(turn.text).toContain('blind-marker');
    expect(turn.text).toContain('follow-up-marker');
    expect(turn.text).toContain('[participantId=north]: final answer');
    expect(turn.text).toContain('[participantId=south]: final answer');
  }
  await f.restart();
  await answered('resumed', 'restart-marker');
  const resumed = prompts().at(-1);
  expect(resumed?.sessionId).toBe(turns[0]?.sessionId);
  expect(resumed?.text).toContain('other-follow-up');
  expect(resumed?.text).not.toContain('blind-marker');
  expect(resumed?.text).not.toContain('[participantId=north]');
  expect(resumed?.text).not.toContain('Use the record.');
});

it('drops a cancelled ordinary ACP session and restores the full posted record on a fresh session', async () => {
  vi.stubEnv('ACP_FIXTURE_MODES', 'read-only');
  const { agentId } = await f.registerV1Fixture();
  const { answered, prompts, send, stop } = await participantMeeting(agentId);
  await answered('start_here', 'posted-marker');
  await send('cancel_this', 'wait\n@hang');
  await vi.waitFor(() => expect(prompts()).toHaveLength(2), wait);
  await stop();
  expect(prompts()[1]?.sessionId).toBe(prompts()[0]?.sessionId);
  expect(prompts()[1]?.text).not.toContain('posted-marker');
  await send('after_cancel', 'continue');
  await vi.waitFor(() => expect(prompts()).toHaveLength(3), wait);
  const fresh = prompts()[2];
  expect(fresh?.sessionId).not.toBe(prompts()[0]?.sessionId);
  expect(fresh?.text).toContain('posted-marker');
  expect(fresh?.text).toContain('(no answer: stopped)');
  await stop();
});

it('sends the full brief if an ordinary ACP session cannot resume after process expiry', async () => {
  vi.stubEnv('ACP_FIXTURE_MODES', 'read-only');
  const { agentId } = await f.registerV1Fixture();
  const { answered, prompts } = await participantMeeting(agentId);
  await answered('before_idle', 'first-marker');
  const idle = f.idle.find((timer) => !timer.cancelled);
  expect(idle).toBeDefined();
  idle?.expire();
  await answered('after_idle', 'next-marker');
  expect(prompts()[1]?.sessionId).not.toBe(prompts()[0]?.sessionId);
  expect(prompts()[1]?.text).toContain('first-marker');
  expect(prompts()[1]?.text).toContain('[participantId=north]: answer-north');
});

it('stopping live notes cancels the ACP secretary and leaves the posted Pi reply alone', async () => {
  vi.stubEnv('ACP_FIXTURE_MODES', 'read-only');
  const { agentId } = await f.registerV1Fixture();
  f.setPiResponses([fauxAssistantMessage('One useful reply.')]);
  const post = (path: string, body: unknown) =>
    f.request(path, { method: 'POST', body: JSON.stringify(body) });
  const created = await post('/sessions', {
    projectId: 'default',
    title: 'Cancel notes',
    meeting: {
      version: 1,
      participants: ['a', 'b'].map((id) => ({
        participantId: id,
        name: id,
        prompt: '',
        modelProfile: 'model-a',
      })),
      secretary: {
        modelProfile: agentId,
        externalAgent: { agentId },
        prompt: '\n@hang\nWait for cancellation.',
      },
    },
  });
  expect(created.ok).toBe(true);
  const { session } = await created.json();
  const path = `/sessions/${session.sessionId}/meeting`;
  const read = async () => (await (await f.request(path)).json()) as MeetingView;
  expect(
    (
      await post(`${path}/rounds`, {
        kind: 'message',
        commandId: 'answer_once',
        mode: 'live',
        mentions: ['a'],
        text: 'Review',
      })
    ).ok,
  ).toBe(true);
  await vi.waitFor(() => expect(f.log().some((e) => e.event === 'prompt')).toBe(true), wait);
  const { revision } = await read();
  const pause = await post(`${path}/board`, {
    commandId: 'pause_notes',
    expectedRevision: revision,
    action: { kind: 'set_live_notes', paused: true },
  });
  expect(pause.ok).toBe(true);
  await vi.waitFor(async () => {
    expect(f.log().filter((e) => e.event === 'cancel')).toHaveLength(1);
    const view = await read();
    expect(view.liveNotes).toMatchObject({ paused: true, readingRoundId: null, readings: [] });
    expect(view.rounds[0]?.answers[0]).toMatchObject({
      status: 'answered',
      text: 'One useful reply.',
    });
  }, wait);
});

it('keeps disabled ACP model IDs scoped to their registration and blocks saved choices before launch', async () => {
  const first = await f.registerFixture();
  const second = await f.registerFixture();
  const configure = (modelId: string, enabled: boolean) =>
    f.api().configureExternalAgent(first.agentId, { modelAvailability: { modelId, enabled } });
  await f.api().configureExternalAgent(first.agentId, { customModels: ['gemini-pro', 'other'] });
  await configure('gemini-pro', false);
  await configure('other', false);
  await f.restart();
  const agents = (await f.api().externalAgents()).agents;
  expect(agents.find((a) => a.agentId === first.agentId)).toMatchObject({
    customModels: ['gemini-pro', 'other'],
    disabledModels: ['gemini-pro', 'other'],
  });
  expect(agents.find((a) => a.agentId === second.agentId)?.disabledModels ?? []).toEqual([]);
  const saved = f.external(first.agentId, '@say configured', true, {
    model: { configId: 'model', value: 'gemini-pro' },
  });
  expect(await f.start(saved)).toMatchObject({
    runId: null,
    receipt: { error: { code: 'CAPABILITY_DENIED', message: expect.stringMatching(/off/i) } },
  });
  expect(f.log()).toEqual([]);
  expect((await configure('gemini-pro', true)).disabledModels).toEqual(['other']);
  expect((await f.finish(f.start(saved))).status).toBe('succeeded');
});

it('applies an edited ACP environment to a fresh process on the next request', async () => {
  const agent = await f.registerScript(`
    import { appendFileSync } from 'node:fs';
    import { createInterface } from 'node:readline';
    const send = (value) => console.log(JSON.stringify({ jsonrpc: '2.0', ...value }));
    appendFileSync(process.env.ACP_FIXTURE_LOG, JSON.stringify({
      event: 'environment', pid: process.pid, value: process.env.CORRAL_ACP_FIXTURE_VALUE,
    }) + '\\n');
    for await (const line of createInterface({ input: process.stdin })) {
      const { id, method } = JSON.parse(line);
      if (method === 'initialize') send({ id, result: { protocolVersion: 1, agentCapabilities: {} } });
      if (method === 'session/new') send({ id, result: { sessionId: 'same-provider-session' } });
      if (method === 'session/prompt') {
        send({ method: 'session/update', params: { sessionId: 'same-provider-session', update: {
          sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Ready' },
        } } });
        send({ id, result: { stopReason: 'end_turn' } });
      }
    }
  `);
  for (const value of ['setting-one', 'setting-two']) {
    const updated = await f.api().configureExternalAgent(agent.agentId, {
      protocolPreference: 'v1',
      environment: [{ name: 'CORRAL_ACP_FIXTURE_VALUE', value }],
    });
    expect(JSON.stringify(updated)).not.toContain(value);
    const run = await f.start(f.external(agent.agentId, 'Confirm the fixture started.'));
    expect((await f.finish(run)).status).toBe('succeeded');
  }
  const starts = f.log().filter((event) => event.event === 'environment');
  expect(starts.map(({ value }) => value)).toEqual(['setting-one', 'setting-two']);
  expect(new Set(starts.map(({ pid }) => pid)).size).toBe(2);
});

it('compares one ACP and two Pi attempts at the same pinned starting tree', async () => {
  const agent = await f.registerScript(writingAgent);
  f.setPiResponses([fauxAssistantMessage('Pi result A.'), fauxAssistantMessage('Pi result B.')]);
  const command = {
    commandId: 'compare_with_acp',
    prompt: 'Write a result for the comparison.',
    mode: 'live',
    choices: [
      { modelProfile: 'model-a' },
      { modelProfile: 'acp-only', externalAgent: { agentId: agent.agentId } },
      { modelProfile: 'model-b' },
    ],
  };
  const path = `/sessions/${f.sessionId}/compare-launch`;
  const send = (body: unknown) => f.request(path, { method: 'POST', body: JSON.stringify(body) });
  expect(await (await f.request(`/sessions/${f.sessionId}/attempt-groups`)).json()).toEqual([]);
  expect(f.log()).toEqual([]);
  const response = await send(command);
  expect(response.status).toBe(201);
  const { sides } = (await response.json()) as CompareLaunchResult;
  expect(sides).toHaveLength(3);
  expect(sides[1]).toMatchObject({
    externalAgent: { agentId: agent.agentId, name: agent.name, preset: 'custom', modelId: null },
    runId: expect.any(String),
  });
  const runs = await Promise.all(sides.map((side) => f.finish({ ...side, receipt: {} })));
  expect(
    runs.map((run) => run.status),
    JSON.stringify(runs.map((run) => run.statusReason)),
  ).toEqual(['succeeded', 'succeeded', 'succeeded']);
  const [group] = await (await f.request(`/sessions/${f.sessionId}/attempt-groups`)).json();
  expect(group).toMatchObject({
    startTree: expect.stringMatching(/^[a-f0-9]{40}$/),
    members: sides.map((side) => ({ runId: side.runId })),
  });
  expect(group.members[1]).toMatchObject({ externalAgent: { agentId: agent.agentId } });
  for (const [index, side] of sides.entries()) {
    const resource = await f.request(
      `/sessions/${side.sessionId}/runs/${side.runId}/result-bundle`,
    );
    expect(resource.status).toBe(200);
    const bundle = await resource.json();
    expect(bundle.changes).toMatchObject({ kind: 'snapshot', from: group.startTree });
    if (index === 1) {
      expect(bundle.changes).toMatchObject({
        files: expect.arrayContaining([expect.objectContaining({ path: 'result.txt' })]),
      });
      const evidence = await f.request(`/runs/${side.runId}/evidence`);
      expect(await evidence.json()).toMatchObject({
        levels: { modelRequests: { level: 'unobserved' } },
      });
    }
  }
  const child = await f.request(`/sessions/${sides[1]!.sessionId}`);
  expect(await child.json()).toMatchObject({
    choice: { modelProfile: 'acp-only', externalAgent: { agentId: agent.agentId } },
  });
  await f.api().removeExternalAgent(agent.agentId);
  expect((await (await send(command)).json()).sides).toEqual(sides);
  expect((await send({ ...command, commandId: 'compare_missing_acp' })).status).toBe(403);
  expect(f.server.coordinator.listRuns()).toHaveLength(3);
  expect(await (await f.request(`/sessions/${f.sessionId}/attempt-groups`)).json()).toHaveLength(1);
});

async function imageRequest(agentId: string): Promise<CreateRunRequest> {
  const pixel = new PNG({ width: 1, height: 1 });
  pixel.data = Buffer.from([255, 0, 0, 255]);
  const image = await f
    .files()
    .uploadImage(
      f.sessionId,
      'red.png',
      new Blob([Uint8Array.from(PNG.sync.write(pixel))], { type: 'image/png' }),
    );
  return {
    schemaVersion: '0.1',
    commandId: 'image_turn',
    mode: 'live',
    sessionId: f.sessionId,
    references: [image],
    ...f.external(agentId, '@say Received'),
  };
}

it.each(['images', 'v2,images'])(
  'sends a verified ACP image block when advertised (%s)',
  async (caps) => {
    vi.stubEnv('ACP_FIXTURE_CAPS', caps);
    const { agentId } = await f.registerFixture();
    const request = await imageRequest(agentId);
    expect((await f.api().checkExternalAgent(agentId)).probeState).toBe('ready');
    expect(await f.transport().prepareRun(request)).toEqual({ ready: true, problems: [] });
    expect((await f.finish(f.transport().startRun(request))).status).toBe('succeeded');
    const image = request.references![0]!;
    if (image.kind !== 'image_attachment') throw new Error('Expected image');
    expect(f.log().filter((entry) => entry.event === 'prompt')).toMatchObject([
      { images: [{ mimeType: 'image/png', sha256: image.sha256 }] },
    ]);
  },
);

it('rechecks image support on the actual ACP connection after a catalog discovery', async () => {
  vi.stubEnv('ACP_FIXTURE_CAPS', 'images');
  const { agentId } = await f.registerFixture();
  const request = await imageRequest(agentId);
  expect((await f.api().discoverExternalAgentCatalog(agentId)).imageInput).toBe(true);
  vi.stubEnv('ACP_FIXTURE_CAPS', '');
  expect((await f.finish(f.transport().startRun(request))).status).toBe('failed');
  expect(f.log().some((e) => e.event === 'prompt')).toBe(false);
  expect(await f.transport().prepareRun(request)).toMatchObject({
    ready: false,
    problems: [{ reason: 'images_not_supported' }],
  });
});

it('refuses unconfirmed and unsupported ACP image input before creating a run', async () => {
  const { agentId } = await f.registerFixture();
  const request = await imageRequest(agentId);
  const error = { code: 'CAPABILITY_DENIED', reason: 'images_not_supported' };
  expect(await f.transport().prepareRun(request)).toMatchObject({
    ready: false,
    problems: [error],
  });
  expect((await f.api().checkExternalAgent(agentId)).probeState).toBe('ready');
  expect(await f.transport().startRun(request)).toMatchObject({ runId: null, receipt: { error } });
  expect(f.server.coordinator.listRuns()).toHaveLength(0);
  expect(f.log().some((e) => e.event === 'prompt')).toBe(false);
});

it('checks external drivers and reviewer capability before spawning any agent', async () => {
  const agent = await f.registerFixture();
  const request = {
    schemaVersion: '0.1',
    commandId: 'acp_ready',
    mode: 'live',
    sessionId: f.sessionId,
    ...f.external(agent.agentId, '@say ready'),
  } as const;
  const transport = f.transport();
  expect(await transport.prepareRun(request)).toEqual({ ready: true, problems: [] });
  const denied = (field: string) => ({
    ready: false,
    problems: [{ code: 'CAPABILITY_DENIED', field }],
  });
  expect(await transport.prepareRun({ ...request, mode: 'mock' })).toMatchObject(denied('model'));
  const repository = f.repository();
  const setAdvisor = async (modelProfile: string | null) => {
    const session = await repository.getSession(f.sessionId);
    if (!session) throw new Error('Missing ACP conversation');
    const saved = await repository.updateSession(f.sessionId, {
      expectedRevision: session.revision,
      advisor: modelProfile ? { modelProfile } : null,
    });
    expect(saved.ok).toBe(true);
  };
  await setAdvisor('missing-pi');
  expect(await transport.prepareRun(request)).toMatchObject({
    ready: false,
    problems: [{ field: 'advisor', reason: 'advisor_model' }],
  });
  expect(await transport.startRun({ ...request, commandId: 'unavailable_advisor' })).toMatchObject({
    runId: null,
    receipt: { error: { reason: 'advisor_model' } },
  });
  await setAdvisor('model-a');
  expect(await transport.prepareRun(request)).toEqual({ ready: true, problems: [] });
  await setAdvisor(null);
  expect(await transport.prepareRun(request)).toEqual({ ready: true, problems: [] });
  expect(await transport.prepareRun({ ...request, reviewer: request.choice })).toMatchObject(
    denied('reviewer'),
  );
  expect(
    await transport.prepareRun({
      ...request,
      reviewer: { modelProfile: 'missing-pi' },
    }),
  ).toMatchObject({ ready: false, problems: [{ field: 'reviewer' }] });
  expect(f.log()).toEqual([]);
  const started = await transport.startRun(request);
  expect(started.runId).toBeTruthy();
  await vi.waitFor(
    () => expect(f.server.coordinator.getWorkRequest(started.requestId!)?.phase).toBe('completed'),
    { timeout: 15000 },
  );
  expect(f.server.coordinator.getRunSnapshot(started.runId!)?.reviewer).toBeUndefined();
  expect(f.log().map((e) => e.event)).toEqual([
    'spawn',
    'initialize',
    'spawn',
    'initialize',
    'new',
    'prompt',
    'prompt_done',
  ]);
  await f.api().removeExternalAgent(agent.agentId);
  expect(await transport.prepareRun(request)).toMatchObject(denied('model'));
  expect(f.log().filter((e) => e.event === 'prompt')).toHaveLength(1);
});

it('admits an agent whatever its check says, refuses an unknown one, and spawns nothing in mock mode', async () => {
  const agent = await f.registerV1Fixture();
  expect(agent.probeState).toBe('not_checked');
  const def = f.external(agent.agentId, '@say checked nothing');
  expect(await f.start(def, 'mock')).toMatchObject({
    runId: null,
    receipt: { error: { code: 'CAPABILITY_DENIED', message: expect.stringMatching(/live mode/i) } },
  });
  expect(f.log()).toEqual([]);
  expect((await f.finish(f.start(def))).status).toBe('succeeded');
  expect(f.log().filter((entry) => entry.event === 'spawn')).toHaveLength(1);
  await f.api().removeExternalAgent(agent.agentId);
  expect(await f.start(def)).toMatchObject({
    runId: null,
    receipt: { error: { code: 'CAPABILITY_DENIED', message: expect.stringMatching(/no such/i) } },
  });
});

it.each([
  ['a normal request', true],
  ['a review-only request whose agent has no read-only mode', false],
])(
  '%s runs with no write check; the copy gets the write and both snapshots are taken',
  async (_name, writes) => {
    const agent = await f.registerScript(writingAgent);
    const p = await f.finish(f.start(f.external(agent.agentId, 'Write the file.', writes)));
    expect(p.status).toBe('succeeded');
    expect(readFileSync(join(f.copy, 'result.txt'), 'utf8')).toBe('written by the agent');
    expect(existsSync(join(f.source, 'result.txt'))).toBe(false);
    const trees = Object.fromEntries(
      (
        f.db.prepare('SELECT phase,tree FROM run_snapshots WHERE run_id=?').all(p.runId) as {
          phase: string;
          tree: string;
        }[]
      ).map((row) => [row.phase, row.tree]),
    );
    expect(Object.keys(trees).sort()).toEqual(['end', 'start']);
    expect(
      execFileSync('git', ['-C', f.copy, 'diff', '--name-only', trees.start!, trees.end!], {
        encoding: 'utf8',
      }).trim(),
    ).toBe('result.txt');
    const submitted = Object.values(p.tasks).flatMap((task) => task.submittedArtifactVersionIds);
    expect(submitted.map((id) => f.server.coordinator.getArtifactText(p.runId, id))).toContain(
      'Wrote result.txt',
    );
    expect(externalTurnViews(p.usage)).toMatchObject([{ totalTokens: 5 }]);
    const evidence = await (await f.request(`/runs/${p.runId}/evidence`)).json();
    expect(evidence.levels).toMatchObject({
      modelRequests: { level: 'unobserved' },
      tools: { level: 'driver_reported' },
      fileWrites: { level: 'observed' },
    });
  },
);

it('recovers the same single-writer copy after a deaf ACP worker is confirmed stopped', async () => {
  const agent = await f.registerV1Fixture();
  const otherSession = await f.session(true);
  const api = f.transport();
  const start = (sessionId: string, brief: string) =>
    api.startRun({
      schemaVersion: '0.1',
      commandId: `cmd_${crypto.randomUUID()}`,
      sessionId,
      brief,
      choice: { modelProfile: 'model-a', externalAgent: { agentId: agent.agentId } },
      mode: 'live',
    });
  const first = await start(f.sessionId, '@deaf');
  if (!first.runId) throw new Error(JSON.stringify(first.receipt.error));
  const runId = first.runId;
  await vi.waitFor(
    () => expect(f.log().some((entry) => entry.event === 'prompt')).toBe(true),
    wait,
  );
  const pid = Number(f.log().find((entry) => entry.event === 'spawn')?.pid);
  const receipt = await api.sendCommand({
    schemaVersion: '0.1',
    commandId: 'stop_deaf_worker',
    runId,
    type: 'cancel',
    payload: { scope: { kind: 'run' }, reason: 'Stop' },
  });
  expect(receipt.error).toBeUndefined();
  const early = await start(f.sessionId, '@say same copy before confirmation');
  expect(early.receipt.error?.code).toBe('RUN_ALREADY_ACTIVE');
  const other = await start(otherSession, '@say independent');
  expect((await f.finish(other)).status).toBe('succeeded');
  const stopped = await f.finish(first);
  await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), wait);
  const retry = await start(f.sessionId, '@say same copy');
  expect(retry.runId, JSON.stringify(retry.receipt.error)).not.toBeNull();
  expect((await f.finish(retry)).status).toBe('succeeded');
  expect(stopped.status).toBe('cancelled');
  const events = new SqliteRunStore(f.db).readEvents(runId, 0);
  expect(events).toContainEqual(
    expect.objectContaining({
      type: 'execution.settled',
      payload: expect.objectContaining({ outcome: 'cancelled', terminationMode: 'forced' }),
    }),
  );
  expect(events).toContainEqual(
    expect.objectContaining({
      type: 'cancel.confirmed',
      payload: expect.objectContaining({ forced: true }),
    }),
  );
});

it.each([
  { limit: 'UTF-8', text: '가'.repeat(6000) },
  { limit: 'UTF-16', text: 'a'.repeat(8110) },
])(
  'omits whole oversized turns at the $limit limit when an ACP session cannot be restored',
  async ({ text }) => {
    const agent = await f.registerV1Fixture();
    let throughRunId: string | undefined;
    const run = async (brief: string) => {
      const request = {
        ...f.external(agent.agentId, brief),
        ...(throughRunId ? { conversation: { throughRunId } } : {}),
      };
      const result = await f.finish(f.start(request));
      expect(result.status).toBe('succeeded');
      throughRunId = result.runId;
    };
    await run(text + '\n@say ok');
    await run('@say recent');
    await f.restart();
    await run('@say next');
    const prompt = String(
      f
        .log()
        .filter((entry) => entry.event === 'prompt')
        .at(-1)?.text,
    );
    expect(prompt).toContain('recent');
    expect(prompt).not.toContain(text);
  },
);

it('retires only idle ACP groups, ignores stale timers and loads the stored session afterwards', async () => {
  vi.stubEnv('ACP_FIXTURE_CAPS', 'load');
  const agent = await f.registerV1Fixture();
  const run = async () => {
    const started = await f.transport().startRun({
      schemaVersion: '0.1',
      commandId: `cmd_${crypto.randomUUID()}`,
      sessionId: f.sessionId,
      brief: '@say done',
      choice: { modelProfile: 'model-a', externalAgent: { agentId: agent.agentId } },
      mode: 'live',
    });
    const p = await f.finish(started);
    expect(p.status, JSON.stringify(p.executions)).toBe('succeeded');
  };
  await run();
  const pid = Number(f.log().find((entry) => entry.event === 'spawn')?.pid);
  const first = f.idle.at(-1);
  expect(first).toBeDefined();
  await run();
  expect(first?.cancelled).toBe(true);
  expect(f.idle.at(-1)).not.toBe(first);
  first?.expire();
  expect(() => process.kill(pid, 0)).not.toThrow();
  f.idle.at(-1)?.expire();
  await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), wait);
  await run();
  expect(f.log().filter((entry) => entry.event === 'spawn')).toHaveLength(2);
  expect(f.log().filter((entry) => entry.event === 'load')).toHaveLength(1);
  const next = Number(
    f
      .log()
      .filter((entry) => entry.event === 'spawn')
      .at(-1)?.pid,
  );
  await f.api().removeExternalAgent(agent.agentId);
  expect(() => process.kill(next, 0)).toThrow();
});

it('closes a deleted conversation immediately without reclaiming an unrelated one', async () => {
  const agent = await f.registerV1Fixture();
  const sessionId = await f.session(false);
  for (const id of [sessionId, f.sessionId]) {
    const run = await f.start(f.external(agent.agentId, '@say finished'), 'live', id);
    expect((await f.finish(run)).status).toBe('succeeded');
  }
  const [removed, kept] = f
    .log()
    .filter((entry) => entry.event === 'spawn')
    .map((entry) => Number(entry.pid));
  if (!removed || !kept) throw new Error('Expected both local ACP workers');
  const preview = await (await f.request(`/sessions/${sessionId}/deletion`)).json();
  const result = await f.request(`/sessions/${sessionId}`, {
    method: 'DELETE',
    body: JSON.stringify({ expectedRevision: preview.revision }),
  });
  expect(result.status).toBe(204);
  expect(() => process.kill(removed, 0)).toThrow();
  expect(() => process.kill(kept, 0)).not.toThrow();
  expect(
    f.db.prepare('SELECT 1 FROM acp_sessions WHERE session_id=?').get(sessionId),
  ).toBeUndefined();
  await f.restart();
  expect(() => process.kill(kept, 0)).toThrow();
});

it('counts ACP reports separately from host observations without exposing arguments', async () => {
  const agent = await f.registerFixture();
  const p = await f.finish(
    await f.start(
      f.external(
        agent.agentId,
        ['@tool read fails', '@tool execute run', '@tool edit work', '@say done'].join('\n'),
      ),
    ),
  );
  expect(p.status).toBe('succeeded');
  const read = async () => (await f.request(`/runs/${p.runId}/evidence`)).json();
  const evidence = await read();
  expect(evidence.counts).toMatchObject({ readsAtLeast: null, commands: null, failed: null });
  expect(evidence.counts.authority).toBe('host_verified');
  expect(evidence.reported).toEqual({
    authority: 'driver_reported',
    reads: 1,
    writes: 1,
    commands: 1,
  });
  expect(JSON.stringify(evidence)).not.toContain('/home/u/private');
  await f.restart();
  expect((await read()).reported).toEqual(evidence.reported);
});

it('sends the next request of a conversation to the same process and ACP session, and loads the stored session after a restart', async () => {
  vi.stubEnv('ACP_FIXTURE_CAPS', 'load');
  const agent = await f.registerV1Fixture();
  const turn = async (commandId: string, brief: string) => {
    const transport = f.transport();
    const started = await transport.startRun({
      schemaVersion: '0.1',
      commandId,
      sessionId: f.sessionId,
      brief,
      choice: { modelProfile: 'model-a', externalAgent: { agentId: agent.agentId } },
      mode: 'live',
    });
    if (!started.runId) throw new Error(JSON.stringify(started.receipt.error));
    const p = await waitForProjection(transport, started.runId, (run) =>
      TERMINAL_RUN_STATUSES.has(run.status),
    );
    expect(p.status).toBe('succeeded');
    return p;
  };
  const first = await turn('cmd_first', '@say first answer');
  const answers = Object.values(first.tasks).flatMap((task) => task.submittedArtifactVersionIds);
  expect(answers.map((id) => f.server.coordinator.getArtifactText(first.runId, id))).toContain(
    'first answer',
  );
  await turn('cmd_second', '@say second answer');
  const events = (name: string) => f.log().filter((entry) => entry.event === name);
  expect(events('spawn')).toHaveLength(1);
  expect(events('spawn')[0]?.cwd).toBe(f.copy);
  expect(events('new')).toHaveLength(1);
  const acpSessionId = events('new')[0]?.sessionId;
  expect(events('prompt').map((entry) => entry.sessionId)).toEqual([acpSessionId, acpSessionId]);
  expect(
    f.db
      .prepare('SELECT agent_id,acp_session_id FROM acp_sessions WHERE session_id=?')
      .get(f.sessionId),
  ).toEqual({ agent_id: agent.agentId, acp_session_id: acpSessionId });

  await f.restart();
  await turn('cmd_third', '@say third answer');
  expect(events('spawn')).toHaveLength(2);
  expect(events('load').map((entry) => entry.sessionId)).toEqual([acpSessionId]);
  expect(events('new')).toHaveLength(1);
  expect(events('prompt').at(-1)?.sessionId).toBe(acpSessionId);
});

it('runs a registered npm agent after the Node path of its first desktop launch disappears', async () => {
  const { agentId } = await f.registerV1Fixture();
  const gone = join(f.root, 'previous-mount', 'node');
  const installation = {
    id: 'codex-acp',
    version: '2.14.1',
    distribution: 'npx',
    integrity: 'registry',
  };
  f.db
    .prepare(
      "UPDATE external_agents SET agent_json=json_set(agent_json,'$.command[0]',?,'$.installation',json(?)) WHERE agent_id=?",
    )
    .run(gone, JSON.stringify(installation), agentId);
  await f.restart();
  const run = await f.finish(f.start(f.external(agentId, '@say verified after relaunch')));
  expect(run.status).toBe('succeeded');
  expect(f.log().filter((entry) => entry.event === 'prompt')).toHaveLength(1);
  expect((await f.api().checkExternalAgent(agentId)).probeState).toBe('ready');
});

it('negotiates afresh after changing from explicit v1 to automatic fallback', async () => {
  vi.stubEnv('ACP_FIXTURE_CAPS', 'load');
  const agent = await f.registerV1Fixture();
  expect((await f.finish(f.start(f.external(agent.agentId, '@say first')))).status).toBe(
    'succeeded',
  );
  const offset = f.log().length;
  await f.api().configureExternalAgent(agent.agentId, { protocolPreference: 'auto' });
  const sessions = acpSessionStore(f.db, () => new Date(0).toISOString());
  expect(sessions.read(f.sessionId)).toMatchObject({
    protocolPreference: 'v1',
    protocolVersion: 1,
  });
  expect((await f.finish(f.start(f.external(agent.agentId, '@say fresh')))).status).toBe(
    'succeeded',
  );
  expect(
    f
      .log()
      .slice(offset)
      .map((entry) => entry.event),
  ).toEqual(['spawn', 'initialize', 'spawn', 'initialize', 'new', 'prompt', 'prompt_done']);
  expect(sessions.read(f.sessionId)).toMatchObject({
    protocolPreference: 'auto',
    protocolVersion: 1,
  });
});

it('reopens when the ACP preference changes and resumes the resulting v2 session after restart', async () => {
  vi.stubEnv('ACP_FIXTURE_CAPS', 'load,v2');
  const agent = await f.registerV1Fixture();
  const turn = async (commandId: string, brief: string) => {
    const transport = f.transport();
    const started = await transport.startRun({
      schemaVersion: '0.1',
      commandId,
      sessionId: f.sessionId,
      brief,
      choice: { modelProfile: 'model-a', externalAgent: { agentId: agent.agentId } },
      mode: 'live',
    });
    if (!started.runId) throw new Error(JSON.stringify(started.receipt.error));
    const projection = await waitForProjection(transport, started.runId, (run) =>
      TERMINAL_RUN_STATUSES.has(run.status),
    );
    expect(projection.status).toBe('succeeded');
    return projection;
  };
  await turn('cmd_v1', '@say v1 answer');
  await f.api().configureExternalAgent(agent.agentId, { protocolPreference: 'v2' });
  const second = await turn('cmd_v2', '@v2-next');
  const responses = Object.values(second.tasks).flatMap((task) => task.submittedArtifactVersionIds);
  expect(responses.map((id) => f.server.coordinator.getArtifactText(second.runId, id))).toContain(
    'final answer',
  );

  const events = (name: string) => f.log().filter((entry) => entry.event === name);
  expect(events('initialize_v2')).toHaveLength(1);
  expect(events('new')).toHaveLength(2);
  const v2SessionId = events('new').at(-1)?.sessionId;
  expect(events('load')).toHaveLength(0);
  expect(events('resume')).toHaveLength(0);

  await f.restart();
  await turn('cmd_v2_resumed', '@v2-next');

  expect(events('resume').map((entry) => entry.sessionId)).toEqual([v2SessionId]);
  expect(events('new')).toHaveLength(2);
  expect(events('prompt').at(-1)?.sessionId).toBe(v2SessionId);
});

it('reads private child evidence only at the authenticated run, execution and participant address', async () => {
  vi.stubEnv('ACP_FIXTURE_CAPS', 'v2');
  const agent = await f.registerFixture();
  const p = await f.finish(f.start(f.external(agent.agentId, '@inspect-child @inspect-secrets')));
  expect(p.status).toBe('succeeded');
  const [executionId] = p.executionOrder;
  if (!executionId) throw new Error('Missing lead');
  expect(p.executionOrder).toHaveLength(1);
  expect(
    Object.values(p.toolCalls)
      .map((call) => call.name)
      .sort(),
  ).toEqual(['submit_result', 'write_artifact']);
  expect((await f.transport().getConversationTurn(p.runId))?.answer).toBe('final answer');
  const path = (id: string, execution = executionId, run = p.runId) =>
    `/runs/${run}/executions/${execution}/collaborators/${id}`;
  expect((await fetch(`${f.server.url}/api/v1${path('1')}`)).status).toBe(401);
  for (const url of [path('0'), path('3'), path('1', 'other'), path('1', executionId, 'other')]) {
    const absent = await f.request(url);
    expect(absent.status).toBe(404);
    expect(await absent.json()).toMatchObject({ error: { code: 'TARGET_NOT_FOUND' } });
  }
  await f.restart();
  const response = await f.request(path('1'));
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(await response.json()).toEqual({
    authority: 'driver_reported',
    task: { text: 'Review the patch', truncated: false },
    reply: { text: 'Ready for review', truncated: false },
    tools: { items: [{ kind: 'read', status: 'completed' }], truncated: false },
  });
  const secret = await f.files().externalAgentDetail(p.runId, executionId, 2);
  expect(secret?.task?.text).toContain('Check');
  expect(secret?.reply?.text).toContain('Checked');
  expect(JSON.stringify(secret)).not.toMatch(
    /fixture|private|Users|very-secret|abc-123|msg-secret/,
  );
  const store = new SqliteRunStore(f.db);
  const records = JSON.stringify([
    store.readEvents(p.runId, 0),
    p,
    await f.transport().exportRun(p.runId),
  ]);
  expect(records).not.toMatch(
    /Review the patch|Ready for review|worker-private|private-title|private-call|private-message|very-secret|abc-123/,
  );
  const evidence = new SqliteEvidenceStore(f.db);
  evidence.release({ runId: p.runId, sessionId: f.sessionId, bytes: 0 }, new Date().toISOString());
  expect(await f.files().externalAgentDetail(p.runId, executionId, 1)).toBeNull();
});

it('keeps earlier ACP v2 messages only in run-scoped Trace detail across restart', async () => {
  vi.stubEnv('ACP_FIXTURE_CAPS', 'v2');
  const agent = await f.registerFixture();
  expect(await f.api().checkExternalAgent(agent.agentId)).toMatchObject({
    probeState: 'ready',
    detectedProtocolVersion: 2,
  });
  const transport = f.transport();
  const started = await transport.startRun({
    schemaVersion: '0.1',
    commandId: 'cmd_progress',
    sessionId: f.sessionId,
    brief: '@v2-messages',
    mode: 'live',
    choice: { modelProfile: 'model-a', externalAgent: { agentId: agent.agentId } },
  });
  if (!started.runId) throw new Error(JSON.stringify(started.receipt.error));
  const p = await waitForProjection(transport, started.runId, (r) =>
    TERMINAL_RUN_STATUSES.has(r.status),
  );
  expect(p.status).toBe('succeeded');
  const [call] = Object.values(p.modelCalls);
  if (!call?.responseRef) throw new Error('Expected a completed ACP call');
  expect(await transport.getArtifactText(p.runId, call.responseRef)).toBe('All checks passed.');
  expect((await transport.getConversationTurn(p.runId))?.answer).toBe('All checks passed.');
  const submitted = Object.values(p.tasks).flatMap((t) => t.submittedArtifactVersionIds);
  expect(submitted).toHaveLength(1);
  if (!submitted[0]) throw new Error('Expected a submitted answer');
  expect(await transport.getArtifactText(p.runId, submitted[0])).toBe('All checks passed.');
  if (!call.progressRef) throw new Error('Expected private progress detail');
  expect(p.artifacts[call.progressRef]).toBeUndefined();
  await f.restart();
  expect(await f.transport().getArtifactText(p.runId, call.progressRef)).toBe('Checked the files.');
  expect(await f.transport().getArtifactText('run_other', call.progressRef)).toBeNull();
  expect(JSON.stringify(await f.transport().exportRun(p.runId))).not.toContain(
    'Checked the files.',
  );
  const archive = await f.request(`/runs/${p.runId}/export`, {
    method: 'POST',
    body: JSON.stringify({ privateTranscript: true }),
  });
  expect(archive.status).toBe(200);
  expect(JSON.stringify(await archive.json())).not.toContain('Checked the files.');
  const evidence = new SqliteEvidenceStore(f.db);
  evidence.release({ runId: p.runId, sessionId: f.sessionId, bytes: 0 }, new Date().toISOString());
  expect(await f.transport().getArtifactText(p.runId, call.progressRef)).toBeNull();
  expect(await f.transport().getArtifactText(p.runId, call.responseRef)).toBe('All checks passed.');
});

it('keeps raw tool input and output, thought text and absolute paths out of the public record', async () => {
  const agent = await f.registerFixture();
  const p = await f.finish(
    f.start(
      f.external(
        agent.agentId,
        ['@thought PRIVATE_THOUGHT', `@tool read ${join(f.copy, 'target.txt')}`, '@say done'].join(
          '\n',
        ),
      ),
    ),
  );
  expect(p.status).toBe('succeeded');
  const events = new SqliteRunStore(f.db).readEvents(p.runId, 0);
  const driverCalls = events
    .filter((event) => event.type === 'tool.requested')
    .filter((event) => event.payload.name.startsWith('external_'));
  expect(driverCalls.map((event) => event.payload)).toMatchObject([
    { name: 'external_read', validatedArgs: { kind: 'read' } },
  ]);
  expect(
    events.filter(
      (event) => event.type === 'tool.started' && event.payload.management === 'driver_reported',
    ),
  ).toMatchObject([{ payload: { toolCallId: driverCalls[0]?.payload.toolCallId } }]);
  const exported = await f.transport().exportRun(p.runId);
  expect(
    exported.events.some(
      (event) =>
        'payload' in event &&
        event.type === 'tool.requested' &&
        event.payload.name === 'external_read',
    ),
  ).toBe(true);
  const archive = JSON.stringify(exported);
  for (const secret of ['/home/u/private', 'raw output', 'PRIVATE_THOUGHT', 'read tool', f.copy])
    expect(archive.includes(secret)).toBe(false);
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@local', ...args], {
    cwd,
    encoding: 'utf8',
  }).trim();

function connectFixtureOrigin(source: string) {
  git(source, 'remote', 'add', 'origin', 'https://github.com/acme/widgets.git');
  git(source, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  git(source, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
}

function fixtureWorktree(sessionId: string) {
  const copy = f.db
    .prepare<[string], string>('SELECT worktree_path FROM session_worktrees WHERE session_id=?')
    .pluck()
    .get(sessionId);
  if (!copy) throw new Error('Expected a session worktree');
  return copy;
}

async function commitPrHead(sessionId: string, runId: string, copy: string) {
  git(copy, 'add', '.');
  git(copy, 'commit', '-qm', 'Retain the observed change');
  const tree = git(copy, 'rev-parse', 'HEAD^{tree}');
  await vi.waitFor(() => {
    expect(
      f.db
        .prepare('SELECT run_id FROM pr_block_inputs WHERE session_id=? AND end_tree=?')
        .pluck()
        .get(sessionId, tree),
    ).toBe(runId);
  }, wait);
  return tree;
}

async function pendingPermission(runId: string) {
  const waiting = await waitForProjection(f.transport(), runId, (run) =>
    Object.values(run.approvals).some((approval) => approval.status === 'pending'),
  );
  const pending = Object.values(waiting.approvals).find(
    (approval) => approval.status === 'pending',
  );
  if (!pending?.subjectVersionIds[0]) throw new Error('Expected one open permission request');
  return {
    expectedControlRevision: waiting.controlRevision,
    payload: {
      approvalId: pending.approvalId,
      decision: 'approve' as const,
      subjectVersionId: pending.subjectVersionIds[0],
    },
  };
}

function registerCodexFixture() {
  writeFileSync(
    join(f.root, 'codex-acp'),
    `#!${process.execPath}\nimport ${JSON.stringify(pathToFileURL(fixturePath).href)};`,
    { mode: 0o700 },
  );
  vi.stubEnv('PATH', [f.root, process.env.PATH].join(delimiter));
  return f
    .api()
    .registerExternalAgent({ preset: 'codex-acp', name: 'Private name', protocolPreference: 'v1' });
}

async function denyProjectCommand(commandDenied: string, projectId = 'default') {
  const harness = await f.harnesses().save('acp-permissions', 0, {
    name: 'ACP permission fixture',
    policy: 'strict',
    allowedTools: ['run_command'],
    resources: [],
    startupCommands: [],
    permissionPolicy: {
      default: 'ask',
      rules: [{ tool: 'run_command', action: 'deny', arguments: { command: commandDenied } }],
    },
  });
  await f.harnesses().setDefault(await f.harnesses().default('project', projectId), {
    profileId: harness.profileId,
    revision: harness.revision,
  });
}

it.each(['review_only', 'unlinked'])(
  'enforces project rules when an ACP request uses automatic permission (%s)',
  async (kind) => {
    const agent = await f.registerV1Fixture();
    const command = 'echo restricted';
    let sessionId = f.sessionId;
    let projectId = 'default';
    if (kind === 'unlinked') {
      const repo = f.repository();
      const project = await repo.createProject({ name: 'No folder' });
      if (!project.ok) throw new Error(project.message);
      projectId = project.project.projectId;
      const session = await repo.createSession({ projectId, title: 'Text' });
      if (!session.ok) throw new Error(session.message);
      sessionId = session.session.sessionId;
    }
    await denyProjectCommand(command, projectId);
    const started = await f.transport().startRun({
      schemaVersion: '0.1',
      commandId: 'acp_review_rule',
      sessionId,
      mode: 'live',
      permissionMode: 'auto',
      ...f.external(
        agent.agentId,
        `@permit execute ${command}\n@say Reviewed`,
        kind !== 'review_only',
      ),
    });
    const final = await f.finish(started);
    expect(final.status).toBe('succeeded');
    expect(
      new SqliteRunStore(f.db)
        .readEvents(final.runId, 0)
        .filter((e) => e.type === 'external.permission_answered')
        .map((e) => e.payload),
    ).toEqual([expect.objectContaining({ basis: 'rule', outcome: 'rejected', mode: 'auto' })]);
  },
);

it('publishes a Codex ACP run’s frozen driver and permission counts in its PR draft', async () => {
  connectFixtureOrigin(f.source);
  const sessionId = await f.session(true);
  const copy = fixtureWorktree(sessionId);
  const agent = await registerCodexFixture();
  const commandDenied = 'echo private-denial-command';
  await denyProjectCommand(commandDenied);
  const request = f.external(
    agent.agentId,
    [
      '@thought PRIVATE_THOUGHT',
      `@tool execute ${join(copy, 'target.txt')}`,
      `@permit read ${join(copy, 'target.txt')}`,
      `@permit execute ${commandDenied}`,
      '@permit execute echo private-approved-command',
      '@say Private agent answer',
    ].join('\n'),
  );
  const started = await f.transport().startRun({
    schemaVersion: '0.1',
    commandId: 'acp_pr_evidence',
    ...request,
    sessionId,
    mode: 'live',
    permissionMode: 'accept_checks',
  });
  if (!started.runId) throw new Error(JSON.stringify(started.receipt.error));
  const runId = started.runId;
  const approval = await pendingPermission(runId);
  expect(
    new SqliteRunStore(f.db)
      .readEvents(runId, 0)
      .filter((e) => e.type === 'external.permission_answered')
      .map((e) => e.payload),
  ).toContainEqual(expect.objectContaining({ basis: 'rule', outcome: 'rejected' }));
  const evidenceResponse = await f.request(`/runs/${runId}/evidence`);
  expect(evidenceResponse.status).toBe(200);
  expect(new SqliteEvidenceStore(f.db).facts(runId)).toMatchObject({ external: true });
  const evidence = await evidenceResponse.json();
  expect(evidence.reported).toEqual({
    authority: 'driver_reported',
    reads: null,
    writes: null,
    commands: 1,
  });
  writeFileSync(join(copy, 'observed.txt'), 'Observed in the end snapshot');
  const pid = Number(f.log().find((entry) => entry.event === 'spawn')?.pid);
  await f.api().removeExternalAgent(agent.agentId);
  expect(() => process.kill(pid, 0)).not.toThrow();
  const receipt = await f.transport().sendCommand({
    schemaVersion: '0.1',
    commandId: 'acp_pr_evidence_approve',
    runId,
    type: 'resolve_approval',
    ...approval,
  });
  expect(receipt.error).toBeUndefined();
  expect((await f.finish(started)).status).toBe('succeeded');
  await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), { timeout: 2500 });
  await commitPrHead(sessionId, runId, copy);
  const draft = await f.files().pullRequestDraft(sessionId, {
    operationId: 'acp_pr_evidence_draft',
    via: 'one_click',
  });
  expect(draft.body).toContain('How it ran: ACP (codex-acp)');
  expect(draft.body).toContain('unobserved: model requests, context, reasoning');
  expect(draft.body).toContain('driver reported: tools, tool arguments, commands');
  expect(draft.body).toContain('observed: file writes');
  expect(draft.body).toContain(
    'permission answers: 1 by mode (accept checks), 1 by person (accept checks), 1 by rule (accept checks)',
  );
  expect(draft.body).toContain('waited on the person: 1');
  expect(draft.body).toContain('| `observed.txt` | added | unknown |');
  for (const privateText of [
    copy,
    agent.agentId,
    'Private name',
    'target.txt',
    'PRIVATE_THOUGHT',
    'private-denial-command',
    'private-approved-command',
    'Private agent answer',
  ])
    expect(draft.body).not.toContain(privateText);
});

it('shows the exact ACP and Pi attempts when drafting a PR from the ACP comparison side', async () => {
  connectFixtureOrigin(f.source);
  const parent = await f.session(true);
  const agent = await registerCodexFixture();
  f.setPiResponses([
    fauxAssistantMessage('Private Pi A answer'),
    fauxAssistantMessage('Private Pi C answer'),
  ]);
  const { sides } = await f.files().compareLaunch(parent, {
    commandId: 'acp_pr_compare',
    prompt: '@permit execute echo private-compare-command\n@say Private ACP answer',
    mode: 'live',
    permissionMode: 'accept_checks',
    choices: [
      { modelProfile: 'model-a' },
      {
        modelProfile: 'acp-only',
        externalAgent: {
          agentId: agent.agentId,
          config: { model: { configId: 'model', value: 'gemini-pro' } },
        },
      },
      { modelProfile: 'model-b' },
    ],
  });
  const [a, b, c] = sides;
  if (!a?.runId || !b?.runId || !c?.runId) throw new Error('Expected three started attempts');
  const approval = await pendingPermission(b.runId);
  const copy = fixtureWorktree(b.sessionId);
  writeFileSync(join(copy, 'result.txt'), 'Observed in the selected end snapshot');
  for (const side of [a, c])
    expect((await f.finish({ ...side, receipt: {} })).status).toBe('succeeded');
  await f.api().removeExternalAgent(agent.agentId);
  const receipt = await f.transport().sendCommand({
    schemaVersion: '0.1',
    commandId: 'acp_pr_compare_approve',
    runId: b.runId,
    type: 'resolve_approval',
    ...approval,
  });
  expect(receipt.error).toBeUndefined();
  expect((await f.finish({ ...b, receipt: {} })).status).toBe('succeeded');
  const tree = await commitPrHead(b.sessionId, b.runId, copy);
  await f.files().configure('default', {
    ...checkVersion(await f.files().binding('default')),
    verifyCommands: [
      {
        id: 'pr-evidence-check',
        name: 'Selected snapshot check',
        argv: [process.execPath, '-e', 'console.log("private verification command and output")'],
        timeoutMs: 5000,
      },
    ],
  });
  const { verificationId } = await f.files().verify(b.sessionId, 'pr-evidence-check');
  await vi.waitFor(async () => {
    expect(
      (await f.files().verifications(b.sessionId)).find(
        (check) => check.verificationId === verificationId,
      ),
    ).toMatchObject({ state: 'passed', tree });
  }, wait);
  const draft = await f.files().pullRequestDraft(b.sessionId, {
    operationId: 'acp_pr_compare_draft',
    via: 'one_click',
  });
  expect(draft.body).toContain('Attempt B of 3 (multi-model) · same request · same start snapshot');
  expect(draft.body).toContain(`| A | \`gpt-test-a\` · Corral | \`${a.runId}\` | succeeded |`);
  expect(draft.body).toContain(
    `| **B** | \`gemini-pro\` · ACP (codex-acp) | \`${b.runId}\` | succeeded | 1 passed |`,
  );
  expect(draft.body).toContain(`| C | \`gpt-test-b\` · Corral | \`${c.runId}\` | succeeded |`);
  expect(draft.body).toContain(
    `Recorded by Corral for the contents of head ${git(copy, 'rev-parse', '--short=7', 'HEAD')} (tree ${tree.slice(0, 8)}):\n\n- \`Selected snapshot check\`: passed`,
  );
  expect(draft.body).toContain('How it ran: ACP (codex-acp)');
  expect(draft.body).toContain('permission answers: 1 by person (accept checks)');
  for (const privateText of [
    copy,
    agent.agentId,
    'acp-only',
    'Private name',
    'private-compare-command',
    'private verification command and output',
    'Private ACP answer',
    'Private Pi A answer',
    'Private Pi C answer',
  ])
    expect(draft.body).not.toContain(privateText);
});

it('takes a restore point before each prompt of a conversation that works in the linked folder', async () => {
  const agent = await f.registerFixture();
  const direct = await f.session(false);
  const p = await f.finish(f.start(f.external(agent.agentId, '@say direct'), 'live', direct));
  expect(p.status).toBe('succeeded');
  expect(f.log().find((entry) => entry.event === 'spawn')?.cwd).toBe(f.source);
  const { checkpoints } = await (await f.request(`/sessions/${direct}/checkpoints`)).json();
  expect(
    (checkpoints as { kind: string; target: string; runId: string; state: string }[]).filter(
      (point) => point.runId === p.runId,
    ),
  ).toMatchObject([{ kind: 'before_run', target: 'original', state: 'ready' }]);
});

it.each([
  ['high', 'succeeded'],
  ['refused', 'failed'],
])(
  'sends the selected agent model and reasoning %s and records only what the agent confirmed',
  async (reasoning, status) => {
    const agent = await f.registerFixture();
    const def = f.external(agent.agentId, '@say configured', true, {
      model: { configId: 'model', value: 'gemini-pro' },
      reasoning: { configId: 'thinking', value: reasoning },
    });
    const p = await f.finish(f.start(def));
    expect(p.status).toBe(status);
    expect(f.log().filter((entry) => entry.event === 'prompt')).toHaveLength(
      status === 'succeeded' ? 1 : 0,
    );
    const confirmed = (await f.api().externalAgents()).agents[0]?.observed.catalog.confirmed;
    expect(
      confirmed?.map(({ modelId, configId, value }) => `${modelId}:${configId}=${value}`),
    ).toEqual(
      status === 'succeeded' ? ['gemini-pro:model=gemini-pro', 'gemini-pro:thinking=high'] : [],
    );
    const cache = existsSync(join(f.configDir, 'external-agent-catalog-v1.json'))
      ? readFileSync(join(f.configDir, 'external-agent-catalog-v1.json'), 'utf8')
      : '';
    expect(cache).not.toContain(agent.agentId);
    expect(cache).not.toContain('acp-fixture');
  },
);

it('starts sign-in over HTTP with the address the agent gave and refuses an agent that advertised no method', async () => {
  const silent = await f.registerFixture();
  const refused = await f.request(`/external-agents/${silent.agentId}/login`, { method: 'POST' });
  expect(refused.status).toBe(403);
  expect((await refused.json()).error.code).toBe('CAPABILITY_DENIED');
  vi.stubEnv('ACP_FIXTURE_CAPS', 'auth');
  const started = await f.request(`/external-agents/${silent.agentId}/login`, { method: 'POST' });
  expect(started.status).toBe(200);
  expect(await started.json()).toEqual({ url: 'https://example.com/device?code=ABCD' });
  await vi.waitFor(
    () =>
      expect(f.log().map((entry) => entry.event)).toEqual(
        expect.arrayContaining(['authenticate', 'login_elicitation']),
      ),
    wait,
  );
  expect(f.log().some((entry) => entry.event === 'prompt' || entry.event === 'new')).toBe(false);
  expect((await f.api().externalAgents()).agents[0]?.probeState).toBe('not_checked');
});

it('discovers a catalog over HTTP without changing the check result', async () => {
  const agent = await f.registerScript(readWorker('catalog-worker'));
  const found = await f.api().discoverExternalAgentCatalog(agent.agentId);
  expect(found).toMatchObject({ probeState: 'not_checked' });
  expect(found.observed).toMatchObject({
    binary: 'unknown',
    auth: 'accepted',
    runnable: 'unknown',
    catalog: {
      state: 'reported',
      agentVersion: '2.0.0',
      defaultModelId: 'alpha',
      models: [{ modelId: 'alpha' }, { modelId: 'beta' }],
    },
  });
});
