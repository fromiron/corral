import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { ProjectAutomationApi, RestCorralRepository, WorkspacesApi } from '@corral/client';
import { type AgentAdapter, type ExternalAgent, TERMINAL_RUN_STATUSES } from '@corral/contracts';
import { externalTurnViews, InProcessTransport, waitForProjection } from '@corral/core';
import { openDatabase } from '@corral/storage-sqlite';
import { linearCorral, ScriptedAgentAdapter } from '@corral/testkit';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as binding from '../src/acp-registry/binder.ts';
import { startCorralServer } from '../src/app.ts';
import { FAKE_PROFILES, fakeOpenAI } from '../src/testing.ts';

const readWorker = (file: string) =>
  readFileSync(new URL(`../../../packages/adapter-acp/test/${file}.mjs`, import.meta.url), 'utf8');
const proof = { version: '1.0', checkedAt: '2026-01-01T00:00:00Z' };
async function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'acp-bound-'));
  const source = join(root, 'source');
  const workspace = join(root, 'workspace');
  const fake = fakeOpenAI({
    env: { OPENAI_API_KEY: 'fixture' },
    configDir: join(root, 'accounts'),
  });
  fake.answerWith('Draft for ACP review');
  const token = 'local-acp-binding-fixture-token';
  const checks = new Map<string, { command: string[]; version: string }>();
  let onDraft = () => {};
  const optionsForServer = {
    workspace,
    bootstrapToken: token,
    worktreeRoot: join(root, 'copies'),
    agents: new ScriptedAgentAdapter({ turns: 1 }),
    externalAgentWriteCheck: (id: string, command: readonly string[]) => {
      const check = checks.get(id);
      return check && JSON.stringify(check.command) === JSON.stringify(command)
        ? { ...proof, version: check.version }
        : null;
    },
    live: {
      ...fake.live,
      defaultProfiles: async () => FAKE_PROFILES,
      agents: (...args: Parameters<typeof fake.live.agents>): AgentAdapter => {
        const pi = fake.live.agents(...args);
        return {
          start: (input, host) => {
            if (input.nodeId === 'draft') onDraft();
            return pi.start(input, host);
          },
        };
      },
    },
  };
  const bindings = vi.spyOn(binding, 'externalAgentBinder');
  const binder = () =>
    bindings.mock.results.at(-1)!.value as ReturnType<typeof binding.externalAgentBinder>;
  let server = await startCorralServer(optionsForServer);
  const db = openDatabase(join(workspace, '.corral/corral.db'));
  const login = await fetch(server.url + '/api/v1/session', {
    method: 'POST',
    headers: { origin: server.url, 'content-type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  const options = {
    baseUrl: server.url,
    fetch: ((url, init) => {
      const headers = new Headers(init?.headers);
      headers.set('origin', server.url);
      headers.set('cookie', login.headers.get('set-cookie')?.split(';')[0] ?? '');
      headers.set('x-corral-csrf', login.headers.get('x-corral-csrf') ?? '');
      return fetch(url, { ...init, headers });
    }) as typeof fetch,
  };
  const api = new ProjectAutomationApi(options);
  const repo = new RestCorralRepository(options);
  const files = new WorkspacesApi(options);
  execFileSync('git', ['init', '-q', source]);
  writeFileSync(join(source, 'target.txt'), 'pinned');
  mkdirSync(join(source, '.corral'));
  writeFileSync(join(source, '.corral', 'private-record'), 'internal');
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
  await files.bind('default', source);
  await files.configure('default', { trusted: true });
  const created = await repo.createSession({ projectId: 'default', title: 'fixture' });
  if (!created.ok) throw new Error(created.message);
  const sessionId = created.session.sessionId;
  await files.createWorktree(sessionId);
  const copy = (
    db.prepare('SELECT worktree_path FROM session_worktrees WHERE session_id=?').get(sessionId) as {
      worktree_path: string;
    }
  ).worktree_path;
  const start = (definition: ReturnType<typeof linearCorral>, withCopy = true) =>
    server.coordinator.startRun({
      schemaVersion: '0.1',
      commandId: 'cmd_' + crypto.randomUUID(),
      mode: 'live',
      permissionMode: 'accept_checks',
      definition,
      ...(withCopy && { sessionId }),
    });

  const finish = (run: ReturnType<typeof start>) => {
    if (!run.runId) throw new Error(JSON.stringify(run.receipt.error));
    return waitForProjection(new InProcessTransport(server.coordinator), run.runId, (p) =>
      TERMINAL_RUN_STATUSES.has(p.status),
    );
  };
  function team(id: string, review: boolean, writes = false) {
    const def = linearCorral(review ? ['draft', 'external'] : ['external']);
    const role = def.roles.at(-1)!;
    role.outputContract = review ? 'review' : 'text';
    role.externalAgentId = id;
    if (writes) role.allowedWorkTools.push('write_file');
    return def;
  }
  async function startSaved(def: ReturnType<typeof linearCorral>) {
    const saved = await repo.save({ definition: def, expectedDefinitionRevision: null });
    if (!saved.ok) throw new Error(saved.message);
    return options.fetch(`${server.url}/api/v1/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        schemaVersion: '0.1',
        commandId: `cmd_${crypto.randomUUID()}`,
        corralId: saved.record.corralId,
        definitionRevision: 1,
        mode: 'live',
        sessionId,
      }),
    });
  }
  const register = (script: string, ...args: string[]) =>
    api.registerExternalAgent({
      preset: 'custom',
      command: [process.execPath, '--input-type=module', '-e', script, ...args],
    });
  const attest = (agent: ExternalAgent, version = proof.version) => {
    checks.set(agent.agentId, { command: agent.command, version });
  };
  async function writer(mode: string) {
    const worker = `
      import { createInterface } from 'node:readline';
      const mode = process.argv[1];
      const send = value => console.log(JSON.stringify({ jsonrpc: '2.0', ...value }));
      const write = (id,path) => send({id, method:'fs/write_text_file',params:{sessionId:'s',path,content:'new text'}});
      const text = (sessionId,text) => send({method:'session/update',params:{sessionId,update:{
        sessionUpdate:'agent_message_chunk',content:{type:'text',text}
      }}});
      let prompt;
      for await (const line of createInterface({input:process.stdin})) {
        const msg = JSON.parse(line);
        if (msg.method === 'initialize') send({id:msg.id,result:{
          protocolVersion:1,agentInfo:{version:'1.0'},
          agentCapabilities:{_meta:{'corral/brokeredWrite':{method:'fs/write_text_file',directFilesystem:false}}}
        }});
        if (msg.method === 'session/new') send({id:msg.id,result:{sessionId:'s'}});
        if (msg.method === 'session/prompt') {
          prompt = msg.id;
          if (mode === 'first' && msg.params.prompt.some(part =>
            part.type === 'text' && part.text.includes('Continue where you left off. Your last turn was cut short'))) {
            text('s','The earlier write needs verification.');
            send({id:prompt,result:{stopReason:'end_turn',usage:{inputTokens:3}}});
            continue;
          }
          write(501, mode === 'first' ? 'first.txt' : 'result.txt');
        }
        if (msg.id === 501) {
          if (msg.error) process.exit(8);
          write(502,'../escape.txt');
        }
        if (msg.id === 502) {
          if (!msg.error) process.exit(9);
          text('wrong-session','other work');
          if (mode === 'text') text('s','Completed ACP edit');
          send({id:prompt,result:{stopReason:'end_turn',usage:{inputTokens:3}}});
        }
      }`;
    const agent = await register(worker, mode);
    attest(agent);
    return api.checkExternalAgent(agent.agentId);
  }
  return {
    api,
    request: (path: string, init?: RequestInit) =>
      options.fetch(server.url + '/api/v1' + path, init),
    files,
    binder,
    startSaved,
    server,
    copy,
    source,
    start,
    finish,
    sessionId,
    team,
    register,
    attest,
    writer,
    workspace,
    configDir: join(root, 'accounts'),
    changeFileAfterPin() {
      onDraft = () => writeFileSync(join(copy, 'target.txt'), 'live edit');
    },
    async restart() {
      await server.close();
      server = await startCorralServer(optionsForServer);
    },
    async close() {
      await server.close();
      bindings.mockRestore();
      db.close();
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

it('refuses unknown, unchecked, unavailable and removed registrations before starting a Run', async () => {
  const agent = await f.api.registerExternalAgent({
    preset: 'custom',
    command: ['missing-corral-acp-fixture'],
  });
  const role = f.team(agent.agentId, true);
  const refused = (reason: RegExp) =>
    expect(f.start(role)).toMatchObject({
      runId: null,
      receipt: { error: { code: 'CAPABILITY_DENIED', message: expect.stringMatching(reason) } },
    });
  refused(/not ready/i);
  expect((await f.api.checkExternalAgent(agent.agentId)).probeState).toBe('not_found');
  refused(/not ready/i);
  await f.api.removeExternalAgent(agent.agentId);
  refused(/no such/i);
  expect(f.server.coordinator.listRuns()).toHaveLength(0);
});

it('requires verified version and a Paddock for output writers and workspace-write review roles', async () => {
  const agent = await f.register(readWorker('broker-worker'), 'readonly');
  expect((await f.api.checkExternalAgent(agent.agentId)).accessLevel).toBe('read_only');
  const deny = (id: string, review: boolean, withCopy = true) =>
    expect(f.start(f.team(id, review, review), withCopy)).toMatchObject({
      runId: null,
      receipt: { error: { code: 'CAPABILITY_DENIED' } },
    });
  deny(agent.agentId, false);
  deny(agent.agentId, true);
  const claims = await f.register(readWorker('broker-worker'), 'ok');
  f.attest(claims, 'stale');
  expect((await f.api.checkExternalAgent(claims.agentId)).accessLevel).toBe('write_denied');
  deny(claims.agentId, false);
  const unverified = await f.register(readWorker('broker-worker'), 'direct');
  f.attest(unverified);
  expect((await f.api.checkExternalAgent(unverified.agentId)).writeCheckPassed).toBeNull();
  const verified = await f.writer('ok');
  expect(verified.accessLevel).toBe('brokered_write');
  deny(verified.agentId, false, false);
});

it('refuses an external writer at HTTP intake if the Paddock directory was lost', async () => {
  const agent = await f.writer('ok');
  rmSync(f.copy, { recursive: true });
  const response = await f.startSaved(f.team(agent.agentId, false, true));
  expect(response.status).toBe(403);
  expect(await response.json()).toMatchObject({
    runId: null,
    receipt: { error: { code: 'CAPABILITY_DENIED' } },
  });
  expect(f.server.coordinator.listRuns()).toHaveLength(0);
});

it('runs a registered reviewer on isolated pinned bytes without the role profile model and includes external usage in the Proof Brief', async () => {
  const script = `
    process.stdin.on('data', (chunk) => { if (String(chunk).includes('session/set_config_option')) process.exit(5); });
    if (process.cwd() === '/snapshot') {
      if (existsSync(process.argv[1]) || existsSync(process.argv[2]) || existsSync('.corral') || readFileSync('target.txt','utf8') !== 'pinned') process.exit(9);
      try { accessSync('target.txt', constants.W_OK); process.exit(8); } catch {}
    }
    ${readWorker('worker')}`;
  const agent = await f.register(script, f.source, f.copy);
  f.changeFileAfterPin();
  await f.api.checkExternalAgent(agent.agentId);
  const def = f.team(agent.agentId, true);
  const response = await f.startSaved(def);
  const intake = await response.json();
  expect(response.status, JSON.stringify(intake.receipt?.error)).toBe(201);
  const projection = await f.finish(intake);
  expect(projection.status).toBe('succeeded');
  expect(readFileSync(join(f.copy, 'target.txt'), 'utf8')).toBe('live edit');
  const turns = externalTurnViews(projection.usage);
  expect(turns).toMatchObject([{ totalTokens: 14 }]);
  expect((await f.files.proofBrief(f.sessionId)).externalTurns).toEqual(turns);
});

it.each([
  ['ok', 'ACP applied 1 brokered file write(s).'],
  ['text', 'Completed ACP edit'],
])(
  'writes through the broker, refuses traversal and submits %s output',
  async (mode, expectedText) => {
    const agent = await f.writer(mode);
    const p = await f.finish(f.start(f.team(agent.agentId, false, true)));
    expect(p.status).toBe('succeeded');
    expect(readFileSync(join(f.copy, 'result.txt'), 'utf8')).toBe('new text');
    expect(existsSync(join(dirname(f.copy), 'escape.txt'))).toBe(false);
    expect(existsSync(join(f.source, 'result.txt'))).toBe(false);
    expect(externalTurnViews(p.usage)).toMatchObject([{ inputTokens: 3 }]);
    const submitted = Object.values(p.tasks).flatMap((task) => task.submittedArtifactVersionIds);
    expect(submitted.map((id) => f.server.coordinator.getArtifactText(p.runId, id))).toContain(
      expectedText,
    );
    const audit = readFileSync(join(f.workspace, '.corral', 'acp', 'writes.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(audit).toEqual([
      {
        runId: p.runId,
        executionId: expect.any(String),
        attemptNo: 1,
        method: 'fs/write_text_file',
        outcome: 'allowed',
        path: 'result.txt',
      },
      {
        runId: p.runId,
        executionId: audit[0].executionId,
        attemptNo: 1,
        method: 'fs/write_text_file',
        outcome: 'refused',
        path: null,
      },
    ]);
  },
);

it.each([false, true])(
  'keeps the evidence for a lost host write when its worker exits (automatic continuation %s)',
  async (enabled) => {
    if (!enabled) {
      const configured = await f.request('/settings/recovery', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ autoResumeInterruptedRuns: false, expectedRevision: 0 }),
      });
      expect(configured.status).toBe(200);
    }
    const adapter = f.binder().adapter;
    const start = adapter.start.bind(adapter);
    vi.spyOn(adapter, 'start').mockImplementationOnce((input, host) =>
      start(input, {
        ...host,
        invokeTool: async (proposal) => {
          const reply = await host.invokeTool(proposal);
          if (reply.ok && proposal.name === 'write_file') {
            expect(() => f.binder().reconcileUncertainWriter(input.runId)).toThrow();
            throw new Error('Lost host reply');
          }
          return reply;
        },
      }),
    );
    const agent = await f.writer('first');
    const second = await f.writer('ok');
    const def = f.team(agent.agentId, false, true);
    const first = f.start(def);
    expect(first.runId).toBeTruthy();
    expect(f.start(def)).toMatchObject({
      runId: null,
      receipt: { error: { code: 'RUN_ALREADY_ACTIVE' } },
    });
    const p = await f.finish(first);
    expect(p.status).toBe('interrupted');
    const decision = await vi.waitFor(
      async () => {
        const { recovery } = await (await f.request(`/runs/${p.runId}/recovery`)).json();
        expect(recovery).toMatchObject({
          trigger: 'adapter_worker_lost',
          ...(enabled
            ? { status: 'continued', mode: 'fresh' }
            : { status: 'refused', reason: 'disabled' }),
        });
        return recovery;
      },
      { timeout: 10_000 },
    );
    expect(f.binder().protectedRuns()).toContain(p.runId);
    if (enabled) {
      const continued = await f.finish({ ...first, runId: decision.successorRunId });
      expect(continued.status).toBe('succeeded');
      const bodies = Object.values(continued.tasks).flatMap(
        (task) => task.submittedArtifactVersionIds,
      );
      expect(
        bodies.map((id) => f.server.coordinator.getArtifactText(continued.runId, id)),
      ).toContain('The earlier write needs verification.');
      expect(
        f.server.coordinator.listRuns().filter((run) => run.sessionId === f.sessionId),
      ).toHaveLength(2);
    } else {
      for (const restart of [false, true]) {
        if (restart) await f.restart();
        expect(f.start(def)).toMatchObject({
          runId: null,
          receipt: { error: { code: 'RUN_ALREADY_ACTIVE', owner: { state: 'uncertain' } } },
        });
      }
      expect(f.binder().protectedRuns()).toContain(p.runId);
      f.binder().reconcileUncertainWriter(p.runId);
      expect(f.binder().protectedRuns()).not.toContain(p.runId);
    }
    expect(readFileSync(join(f.copy, 'first.txt'), 'utf8')).toBe('new text');
    const next = await f.finish(f.start(f.team(second.agentId, false, true)));
    expect(next.status).toBe('succeeded');
    expect(readFileSync(join(f.copy, 'result.txt'), 'utf8')).toBe('new text');
  },
);

it('reports actual file and byte counts when a registered reviewer exceeds the whole-tree limit', async () => {
  const chunk = Buffer.alloc(8 * 1024 * 1024);
  for (let i = 0; i < 4; i++) writeFileSync(join(f.copy, `large-${i}`), chunk);
  const agent = await f.register(readWorker('worker'));
  await f.api.checkExternalAgent(agent.agentId);
  const p = await f.finish(f.start(f.team(agent.agentId, true)));
  expect(p.status).toBe('failed');
  expect(JSON.stringify(p)).toMatch(/5 files.*33554438 bytes.*4096 files.*32 MiB/);
});

it.each([
  ['high', 'succeeded'],
  ['unconfirmed', 'failed'],
])(
  'sends the role agent model and reasoning %s to the reviewer and records only what the agent confirmed',
  async (reasoning, status) => {
    const agent = await f.register(readWorker('worker'));
    await f.api.checkExternalAgent(agent.agentId);
    const def = f.team(agent.agentId, true);
    const role = def.roles.at(-1);
    if (!role) throw new Error('team has no role');
    role.externalAgentConfig = {
      model: { configId: 'model', value: 'gemini-pro' },
      reasoning: { configId: 'thinking', value: reasoning },
    };
    const p = await f.finish(f.start(def));
    expect(p.status).toBe(status);
    const usage = Object.values(p.usage).filter((record) => record.kind === 'external_acp');
    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({
      costMicros: null,
      unobserved: ['model_request_payload', 'provider_cost', 'per_call_permits'],
    });
    if (status === 'succeeded') expect(usage[0]).toMatchObject({ totalTokens: 14 });
    else
      expect(usage[0]).toMatchObject({ inputTokens: null, outputTokens: null, totalTokens: null });
    const confirmed = (await f.api.externalAgents()).agents[0]?.observed.catalog.confirmed;
    expect(
      confirmed?.map(({ modelId, configId, value }) => `${modelId}:${configId}=${value}`),
    ).toEqual(
      status === 'succeeded'
        ? ['gemini-pro:model=gemini-pro', 'gemini-pro:thinking=high']
        : ['gemini-pro:model=gemini-pro'],
    );
    const cache = readFileSync(join(f.configDir, 'external-agent-catalog-v1.json'), 'utf8');
    expect(cache).not.toContain(agent.agentId);
    expect(cache).not.toMatch(/--input-type|createInterface/);
  },
);

it('discovers a catalog over HTTP in the default isolation without changing the check result', async () => {
  const agent = await f.register(readWorker('catalog-worker'));
  const found = await f.api.discoverExternalAgentCatalog(agent.agentId);
  expect(found).toMatchObject({ probeState: 'not_checked', writeCheckPassed: null });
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
