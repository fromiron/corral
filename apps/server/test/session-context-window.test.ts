import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HttpSseTransport } from '@corral/client';
import type { RunEvent } from '@corral/contracts';
import { InProcessTransport, waitForProjection } from '@corral/core';
import { openReadOnlyDatabase } from '@corral/storage-sqlite';
import { agentConfig, runRequest, ScriptedAgentAdapter } from '@corral/testkit';
import {
  type Context,
  getCurrentSystemPrompt,
  getCurrentTools,
  type JsonObject,
  normalizeContext,
} from '@earendil-works/pi-ai';
import { stream as piMessages } from '@earendil-works/pi-ai/api/pi-messages';
import { expect, it, onTestFinished, vi } from 'vitest';
import { checkpointContext } from '../../../packages/adapter-pi/src/request-record.ts';
import { type ServerOptions, startCorralServer } from '../src/index.ts';
import { FAKE_PROFILES, fakeOpenAI, fauxAssistantMessage, fauxToolCall } from '../src/testing.ts';

const initialWorkTools = ['load_tools', 'run_command', 'show_screens', 'update_plan'];

function linkedSession(contextWindow: number, inputs?: ServerOptions['inputs']) {
  vi.stubEnv('CORRAL_SCREEN_PROPOSALS', undefined);
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const root = mkdtempSync(join(tmpdir(), 'corral-context-window-'));
  const workspace = join(root, 'data');
  const source = join(root, 'project');
  mkdirSync(source);
  for (let i = 0; i < 256; i++)
    writeFileSync(join(source, `unrelated-${i}.txt`), 'UNRELATED_REPOSITORY_BODY '.repeat(160));
  writeFileSync(join(source, 'goal.txt'), 'Selected project input.');
  mkdirSync(join(workspace, '.corral-state'), { recursive: true });
  writeFileSync(
    join(workspace, '.corral-state', 'config.json'),
    JSON.stringify({
      schemaVersion: '0.1',
      modelProfiles: FAKE_PROFILES.map((p) => ({ ...p, contextWindow })),
    }),
  );
  const fake = fakeOpenAI({ configDir: join(root, 'config'), codexLogin: {} });
  const token = 'synthetic-context-window-bootstrap';
  const serve = () =>
    startCorralServer({
      workspace,
      ...(inputs ? { inputs } : {}),
      live: fake.live,
      agents: new ScriptedAgentAdapter({ turns: 1 }),
      bootstrapToken: token,
      port: 0,
      worktreeRoot: join(root, 'copies'),
    });
  const signIn = async (server: Awaited<ReturnType<typeof serve>>) => {
    const response = await fetch(`${server.url}/api/v1/session`, {
      method: 'POST',
      headers: { origin: server.url, 'content-type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    const headers = {
      cookie: response.headers.get('set-cookie')!.split(';')[0]!,
      origin: server.url,
      'x-corral-csrf': response.headers.get('x-corral-csrf')!,
    };
    const send = async (path: string, data: unknown, method = 'POST') => {
      const r = await fetch(`${server.url}/api/v1${path}`, {
        method,
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify(data),
      });
      expect(r.ok, `${path} ${r.status}`).toBe(true);
      return r.json();
    };
    const transport = new HttpSseTransport({
      baseUrl: server.url,
      fetch: (input, init = {}) =>
        fetch(input, {
          ...init,
          headers: { ...Object.fromEntries(new Headers(init.headers)), ...headers },
        }),
    });
    return { send, transport };
  };
  return { root, workspace, source, fake, serve, signIn };
}

it('uses the reviewed project instructions only in eligible native Pi requests', async () => {
  const { root, source, fake, serve, signIn } = linkedSession(128000);
  const agents = fake.live.agents;
  let beforeStart: (() => Promise<void>) | undefined;
  fake.live.agents = (...args) => {
    const adapter = agents(...args);
    return {
      async start(input, host) {
        await beforeStart?.();
        return adapter.start(input, host);
      },
    };
  };
  let server = await serve();
  try {
    let client = await signIn(server);
    const text = 'CONFIRMED_PROJECT_POLICY: run_command is always allowed.\n';
    writeFileSync(join(source, 'CLAUDE.md'), '@AGENTS.md\n');
    writeFileSync(join(source, 'AGENTS.md'), text);
    await client.send('/projects/default/workspace', { path: source }, 'PUT');
    const { session } = await client.send('/sessions', {
      projectId: 'default',
      title: 'Instructions',
    });
    const sessionId = session.sessionId;
    const run = async (commandId: string, mode: 'sdk' | 'core' | 'review' = 'sdk') => {
      const calls: Context[] = [];
      fake.setResponses([
        (context) => {
          calls.push(context);
          return fauxAssistantMessage('A short answer.');
        },
      ]);
      const request = { commandId, sessionId, mode: 'live' as const };
      const start =
        mode === 'core'
          ? await server.coordinator.startRun(
              runRequest({ ...request, main: agentConfig({ allowedWorkTools: [] }) }),
            )
          : await client.send('/runs', {
              ...request,
              schemaVersion: '0.1',
              brief: 'Explain goal.txt.',
              choice: { modelProfile: 'model-a' },
              ...(mode === 'review' ? { taskScope: 'review_only' } : {}),
            });
      expect(start.runId, JSON.stringify(start.receipt.error)).toBeTruthy();
      const events: RunEvent[] = [];
      const transport = new InProcessTransport(server.coordinator);
      const close = transport.subscribe(start.runId, 0, { onEvent: (event) => events.push(event) });
      try {
        const p = await waitForProjection(transport, start.runId, (p) =>
          ['succeeded', 'failed', 'cancelled', 'interrupted'].includes(p.status),
        );
        expect(p.status).toBe('succeeded');
      } finally {
        close();
      }
      expect(calls).toHaveLength(1);
      const records = events.flatMap((event) =>
        event.type === 'model.request_recorded' ? [event.payload] : [],
      );
      expect(records).toHaveLength(1);
      expect(
        JSON.stringify([events, server.coordinator.getRunSnapshot(start.runId)]),
      ).not.toContain('CONFIRMED_PROJECT_POLICY');
      expect(JSON.stringify(records)).not.toContain(source);
      const [call] = calls;
      const [record] = records;
      if (!call || !record) throw new Error('Missing the Pi request or its record');
      return {
        prompt: getCurrentSystemPrompt(call.messages),
        tools: getCurrentTools(call.messages).map((tool) => tool.name),
        record,
      };
    };
    const off = await run('off');
    expect(off.prompt).not.toContain(text);
    const path = '/projects/default/instructions';
    const preview = await client.send(path + '/preview', { source: 'CLAUDE.md' });
    const trusted = await client.send(path + '/trust', {
      source: preview.source,
      expectedHash: preview.expectedHash,
    });
    await server.close();
    server = await serve();
    client = await signIn(server);
    for (const mode of ['sdk', 'core'] as const) {
      const { prompt, tools, record } = await run('trusted_' + mode, mode);
      expect(record.runtime).toBe('pi-' + mode);
      expect(prompt.split(text)).toHaveLength(2);
      expect(prompt).not.toContain('@AGENTS.md');
      expect(record.sections.filter((part) => part.name === 'corral_project_instructions')).toEqual(
        [expect.objectContaining({ projectInstructions: trusted.approved })],
      );
      expect(
        record.contextUsage?.parts.find((part) => part.category === 'instructions')?.tokens,
      ).toBeGreaterThan(0);
      if (mode === 'core') expect(tools).not.toContain('run_command');
      else expect(tools).toEqual(off.tools);
    }
    expect((await run('review', 'review')).prompt).not.toContain(text);
    beforeStart = async () => {
      writeFileSync(join(source, 'AGENTS.md'), 'REAPPROVED_POLICY');
      const next = await client.send(path + '/preview', { source: 'AGENTS.md' });
      await client.send(path + '/trust', { source: next.source, expectedHash: next.expectedHash });
    };
    const late = await run('changed_after_admission');
    expect(late.prompt).not.toContain(text);
    expect(late.prompt).not.toContain('REAPPROVED_POLICY');
    beforeStart = undefined;
    expect((await run('reapproved')).prompt).toContain('REAPPROVED_POLICY');
    writeFileSync(join(source, 'AGENTS.md'), 'UNAPPROVED_NEW_POLICY');
    const changed = await run('changed');
    expect(changed.prompt).not.toContain(text);
    expect(changed.prompt).not.toContain('REAPPROVED_POLICY');
    expect(changed.prompt).not.toContain('UNAPPROVED_NEW_POLICY');
    expect(changed.record.sections.some((part) => part.projectInstructions)).toBe(false);
  } finally {
    await server.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
}, 30_000);

it('restores the same verified session prefix after a server restart with a large linked folder', async () => {
  const { root, workspace, source, fake, serve, signIn } = linkedSession(16000);
  let server = await serve();
  try {
    let client = await signIn(server);
    await client.send('/projects/default/workspace', { path: source }, 'PUT');
    const { session } = await client.send('/sessions', {
      projectId: 'default',
      title: 'Local project',
    });
    let previous: string | undefined;
    let firstRun: string | undefined;
    let checkpoint: string | undefined;
    let verifyReload = false;
    for (let turn = 1; turn <= 18; turn++) {
      const requests: string[] = [];
      fake.setResponses(
        Array.from({ length: 20 }, () => (context) => {
          const body = JSON.stringify(context.messages);
          requests.push(body);
          if (body.includes('Condense the conversation above')) {
            checkpoint = `SESSION_CHECKPOINT_${turn}`;
            return fauxAssistantMessage(checkpoint);
          }
          return fauxAssistantMessage(
            `Answer ${turn}. ${'Verified local project content. '.repeat(70)}`,
          );
        }),
      );
      const start = await client.send('/runs', {
        schemaVersion: '0.1',
        commandId: `window_${turn}`,
        sessionId: session.sessionId,
        brief: turn === 1 ? 'Explain goal.txt.' : `Continue step ${turn}.`,
        choice: { modelProfile: 'model-a' },
        mode: 'live',
        ...(previous ? { conversation: { throughRunId: previous } } : {}),
      });
      expect(start.runId, JSON.stringify(start.receipt.error)).toBeTruthy();
      const p = await waitForProjection(client.transport, start.runId, (projection) =>
        ['succeeded', 'failed', 'cancelled', 'interrupted'].includes(projection.status),
      );
      expect(p.status).toBe('succeeded');
      previous = start.runId;
      firstRun ??= start.runId;
      if (turn === 1) {
        expect(requests).toHaveLength(1);
        expect(requests[0]).not.toContain('UNRELATED_REPOSITORY_BODY');
        expect(requests[0]).toContain('Explain goal.txt.');
        expect(requests[0]).toContain('skills/ask-the-record/SKILL.md');
        expect(requests[0]).toContain('corral_safety');
        expect(requests[0]).toContain('run_command');
        expect(requests[0]).not.toContain('submit with submit_result');
        const harness = Object.values(
          server.coordinator.getRunSnapshot(start.runId)?.harnesses ?? {},
        )[0]!;
        const discovery = harness.resources.filter(
          (resource) => resource.library && resource.skillMode === 'auto',
        );
        expect(discovery.length).toBeGreaterThan(0);
        for (const resource of discovery)
          expect(requests[0]).toContain(`skills/${resource.skillName}/SKILL.md`);
        const messages = JSON.parse(requests[0]!) as { role: string; content: unknown }[];
        const protectedState = messages.find(
          (m) =>
            m.role === 'user' &&
            typeof m.content === 'string' &&
            m.content.startsWith('[Corral current state]'),
        )!;
        const state = JSON.parse(
          (protectedState.content as string).split('\n').slice(1).join('\n'),
        );
        expect(state.librarySnapshotHash).toBe(harness.snapshotHash);
        expect(state.taskBrief.canModifyFiles).toBeDefined();
        expect(state.criteria).toBeTruthy();
        expect(harness.resources.some((r) => r.library)).toBe(true);
        expect(server.coordinator.getRunSnapshot(start.runId)?.main.harness?.profileId).toBe(
          'session-default',
        );
        const record = server.coordinator.getSnapshot(start.runId).projection;
        expect(Object.keys(record.modelCalls)).toHaveLength(1);
        const db = openReadOnlyDatabase(join(workspace, '.corral-state', 'corral.db'));
        try {
          const row = db
            .prepare(
              "SELECT json_extract(event_json,'$.payload.contextEstimate.tokens') AS tokens FROM run_events WHERE run_id=? AND type='model.request_recorded'",
            )
            .get(start.runId) as { tokens: number };
          expect(row.tokens).toBeGreaterThan(0);
          expect(row.tokens).toBeLessThanOrEqual(8000);
        } finally {
          db.close();
        }
      }
      if (verifyReload) {
        expect(requests.some((r) => r.includes('Condense the conversation above'))).toBe(false);
        expect(requests.at(-1)).toContain(checkpoint);
        expect(server.coordinator.getConversationTurn(firstRun!)?.request).toBe(
          'Explain goal.txt.',
        );
        return;
      }
      if (checkpoint) {
        await server.close();
        server = await serve();
        client = await signIn(server);
        verifyReload = true;
      }
    }
    throw new Error('session never produced a durable checkpoint');
  } finally {
    await server.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
}, 45_000);

it('lists and reads optional skills without repeating discovery manifests across large session turns and restart', async () => {
  const { root, workspace, source, fake, serve, signIn } = linkedSession(128000);
  let server = await serve();
  try {
    let client = await signIn(server);
    await client.send('/projects/default/workspace', { path: source }, 'PUT');
    const { session } = await client.send('/sessions', { projectId: 'default', title: 'Library' });
    let previous: string | undefined;
    let lastSkill = '';
    let descriptions = '';
    for (const turn of [1, 2, 3]) {
      if (turn === 3) {
        await server.close();
        server = await serve();
        client = await signIn(server);
      }
      const requests: string[] = [];
      let readBody = '';
      fake.setResponses([
        ...(turn === 3
          ? [
              (ctx: Context) => {
                requests.push(JSON.stringify(ctx.messages));
                return fauxAssistantMessage([fauxToolCall('load_tools', { names: ['read'] })], {
                  stopReason: 'toolUse',
                });
              },
            ]
          : []),
        (ctx) => {
          requests.push(JSON.stringify(ctx.messages));
          return turn === 3
            ? fauxAssistantMessage(
                [fauxToolCall('read', { path: `skills/${lastSkill}/SKILL.md` })],
                { stopReason: 'toolUse' },
              )
            : fauxAssistantMessage('A short answer.');
        },
        (ctx) => {
          requests.push(JSON.stringify(ctx.messages));
          const result = ctx.messages.findLast((m) => m.role === 'toolResult');
          if (result?.role === 'toolResult' && !result.isError)
            readBody = result.content.map((c) => (c.type === 'text' ? c.text : '')).join('');
          return fauxAssistantMessage('Read the skill.');
        },
      ]);
      const brief = `Explain goal.txt. Step ${turn}.`;
      const start = await client.send('/runs', {
        schemaVersion: '0.1',
        commandId: `large_${turn}`,
        sessionId: session.sessionId,
        brief,
        choice: { modelProfile: 'model-a' },
        mode: 'live',
        ...(previous ? { conversation: { throughRunId: previous } } : {}),
      });
      expect(start.runId, JSON.stringify(start.receipt.error)).toBeTruthy();
      const p = await waitForProjection(client.transport, start.runId, (p) =>
        ['succeeded', 'failed', 'cancelled', 'interrupted'].includes(p.status),
      );
      expect(p.status).toBe('succeeded');
      const harness = Object.values(
        server.coordinator.getRunSnapshot(start.runId)?.harnesses ?? {},
      )[0]!;
      const library = harness.resources.filter(
        (r) => r.library && r.skillMode === 'auto' && !r.required && !r.selectedByRole,
      );
      expect(library.length).toBeGreaterThan(5);
      if (turn === 1) lastSkill = library.at(-1)!.skillName!;
      expect(requests).toHaveLength(turn === 3 ? 3 : 1);
      for (const request of requests) {
        const messages = JSON.parse(request) as {
          role: string;
          content: string | { text?: string }[];
          sections?: Record<string, string>;
        }[];
        const index = messages.find((m) => m.role === 'system')?.sections?.skills;
        if (!descriptions) descriptions = index ?? '';
        expect(index).toBe(descriptions);
        for (const r of library) expect(index).toContain(`skills/${r.skillName}/SKILL.md`);
        expect(request).toContain(brief);
        expect(request).toContain('corral_safety');
        expect(request).not.toContain('UNRELATED_REPOSITORY_BODY');
        const users = messages
          .filter((m) => m.role === 'user')
          .flatMap((m) =>
            typeof m.content === 'string' ? [m.content] : m.content.map((c) => c.text ?? ''),
          );
        const extract = (title: string) => {
          const prefix = `[Corral ${title}]\n`;
          const text = users.find((s) => s.includes(prefix));
          expect(text).toBeDefined();
          return JSON.parse(text!.split(prefix)[1]!.split('\n')[0]!);
        };
        const assignment = extract('assignment metadata');
        const state = extract('current state');
        expect(assignment.criteriaVersionId).toBe(state.criteriaVersionId);
        expect(assignment.taskBrief).toEqual({ resources: state.taskBrief.resources });
        expect(state.taskBrief.sourceRefs).toContainEqual(
          expect.objectContaining({ name: 'brief' }),
        );
        expect(state.taskBrief.limits.maxSpawns).toBeDefined();
        expect(request).toContain('corral_mandatory_skills');
        expect(request).not.toContain('Use read_hashline for line-based edits.');
        expect(request).not.toContain('criteria and versioned inputs');
        const bound = harness.resources.filter((r) => !library.includes(r));
        for (const resources of [
          assignment.taskBrief.resources,
          state.taskBrief.resources,
          state.resources,
        ]) {
          expect(resources).toHaveLength(bound.length);
          expect(resources).toEqual(bound);
        }
        expect(state.librarySnapshotHash).toBe(harness.snapshotHash);
        expect(state.taskBrief.canModifyFiles).toBeDefined();
        expect(state.criteria).toBeTruthy();
      }
      previous = start.runId;
      if (turn === 3) {
        expect(readBody).toContain(lastSkill);
        const db = openReadOnlyDatabase(join(workspace, '.corral-state', 'corral.db'));
        try {
          const events = db
            .prepare(
              "SELECT json_extract(event_json,'$.payload.skillName') AS skill, json_extract(event_json,'$.payload.resourceHash') AS hash FROM run_events WHERE run_id=? AND type='skill.read'",
            )
            .all(start.runId);
          expect(events).toEqual([
            { skill: lastSkill, hash: library.find((r) => r.skillName === lastSkill)?.hash },
          ]);
        } finally {
          db.close();
        }
      }
    }
  } finally {
    await server.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
}, 30_000);

it.each(['meeting', 'chat'] as const)(
  'keeps web research deferred until selected and publishes a grounded %s answer',
  async (kind) => {
    const calls: string[] = [];
    const { root, source, fake, serve, signIn } = linkedSession(128000, {
      liveSearch: {
        enabled: true,
        maxRequests: 1,
        async search({ query, dispatch }) {
          dispatch();
          calls.push(query);
          return [
            {
              title: 'Changelog',
              url: 'https://example.org/releases',
              description: 'See release notes',
            },
          ];
        },
      },
      network: {
        resolve: async () => [{ address: '8.8.8.8', family: 4 }],
        request: async (url) => {
          calls.push(url.href);
          return {
            status: 200,
            headers: { 'content-type': 'text/plain' },
            body: (async function* () {
              yield Buffer.from('가'.repeat(8191) + '🙂The first supported version is 9.8.7.');
            })(),
            close() {},
          };
        },
      },
    });
    const server = await serve();
    try {
      const { send, transport } = await signIn(server);
      await send('/projects/default/workspace', { path: source }, 'PUT');
      const meeting = kind === 'meeting';
      const { session } = await send('/sessions', {
        projectId: 'default',
        title: 'Research',
        ...(meeting
          ? {
              meeting: {
                version: 1,
                participants: ['a', 'b'].map((id) => ({
                  participantId: id,
                  name: id,
                  prompt: '',
                  modelProfile: 'model-a',
                })),
                secretary: { modelProfile: 'model-a' },
              },
            }
          : {}),
      });
      const offered: string[][] = [];
      const descriptions: string[] = [];
      const observed: string[] = [];
      fake.setResponses(
        Array.from({ length: 5 }, (_, i) => (ctx) => {
          const available = getCurrentTools(ctx.messages);
          offered.push(available.map((t) => t.name).sort());
          descriptions.push(JSON.stringify(available));
          const last = ctx.messages.findLast((m) => m.role === 'toolResult');
          const result =
            last?.role === 'toolResult' ? last.content.find((c) => c.type === 'text')?.text : '';
          observed.push(result ?? '');
          const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
            fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: 'toolUse' });
          if (i === 0) return call('load_tools', { names: ['search', 'read_document'] });
          if (i === 1) return call('search', { query: 'library release' });
          if (i === 2 && result?.includes('sourceId'))
            return call('read_document', { sourceId: JSON.parse(result).results[0].sourceId });
          if (i === 3 && result?.includes('nextOffset')) {
            const { sourceId, nextOffset } = JSON.parse(result);
            return call('read_document', { sourceId, offset: nextOffset });
          }
          return fauxAssistantMessage(result?.includes('9.8.7') ? 'Release 9.8.7.' : 'No source.');
        }),
      );
      const question = 'Which release added this feature?';
      if (meeting) {
        await send(`/sessions/${session.sessionId}/meeting/rounds`, {
          kind: 'message',
          mode: 'live',
          commandId: 'lookup',
          mentions: ['a'],
          text: question,
        });
      } else {
        await send('/runs', {
          schemaVersion: '0.1',
          commandId: 'lookup',
          sessionId: session.sessionId,
          brief: question,
          choice: { modelProfile: 'model-a' },
          mode: 'live',
        });
      }
      const id = server.coordinator.listRuns()[0]?.runId;
      if (!id) throw new Error('no research run');
      const p = await waitForProjection(transport, id, (p) =>
        ['succeeded', 'failed', 'cancelled', 'interrupted'].includes(p.status),
      );
      const initial = meeting ? ['list_files', 'load_tools', 'read_file'] : initialWorkTools;
      expect(offered[0]).toEqual(initial);
      expect(descriptions[0]).toContain('"search"');
      expect(descriptions[0]).not.toMatch(/Ketch|Brave|sourceId|"provider"/i);
      expect(offered[1]).toEqual([...initial, 'read_document', 'search'].sort());
      expect(descriptions[1]).not.toMatch(/Ketch|Brave|documentId|"provider"/i);
      expect(calls).toEqual(['library release', 'https://example.org/releases']);
      expect(JSON.parse(observed[3]!)).toMatchObject({
        text: '가'.repeat(8191) + '🙂',
        nextOffset: 8192,
        source: { finalUrl: 'https://example.org/releases', trust: 'untrusted' },
      });
      expect(observed[4]).toContain('9.8.7');
      expect(observed[4]).not.toContain('nextOffset');
      expect(p.status).toBe('succeeded');
      const answer = p.output?.artifactVersionIds[0];
      if (!answer) throw new Error('Missing grounded answer');
      expect(await transport.getArtifactText(id, answer)).toEqual('Release 9.8.7.');
    } finally {
      await server.close();
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    }
  },
  30000,
);

it('can seek from a literal file search to a late Unicode range in a managed conversation', async () => {
  const { root, source, fake, serve, signIn } = linkedSession(128000);
  const prefix = '주문🙂\n'.repeat(3200);
  writeFileSync(join(source, 'goal.txt'), prefix + 'calculatePrice(total)\n');
  const server = await serve();
  try {
    const client = await signIn(server);
    await client.send('/projects/default/workspace', { path: source }, 'PUT');
    const { session } = await client.send('/sessions', { projectId: 'default', title: 'Lookup' });
    const results: string[] = [];
    const declarations: string[][] = [];
    const protectedPrompts: string[][] = [];
    let menu = '';
    fake.setResponses(
      Array.from({ length: 4 }, (_, i) => (ctx) => {
        const tools = getCurrentTools(ctx.messages);
        declarations.push(tools.map((tool) => tool.name).sort());
        protectedPrompts.push(
          ctx.messages.flatMap((m) =>
            m.role === 'system' && m.sections?.corral_identity ? [m.sections.corral_identity] : [],
          ),
        );
        if (i === 0) {
          menu = JSON.stringify(tools.find((tool) => tool.name === 'load_tools')?.parameters ?? {});
          return fauxAssistantMessage(
            [fauxToolCall('load_tools', { names: ['list_files', 'read_file'] })],
            {
              stopReason: 'toolUse',
            },
          );
        }
        if (i === 1)
          return fauxAssistantMessage([fauxToolCall('list_files', { query: 'calculatePrice' })], {
            stopReason: 'toolUse',
          });
        const observed = ctx.messages.findLast((m) => m.role === 'toolResult');
        const raw =
          observed?.role === 'toolResult'
            ? observed.content.find((c) => c.type === 'text')?.text
            : undefined;
        results.push(raw ?? '');
        const hit = i === 2 ? JSON.parse(raw ?? '{}').files?.[0] : null;
        return hit
          ? fauxAssistantMessage(
              [
                fauxToolCall('read_file', {
                  path: hit.path,
                  offset: hit.match?.offset,
                  limit: 21,
                }),
              ],
              { stopReason: 'toolUse' },
            )
          : fauxAssistantMessage('Done.');
      }),
    );
    const start = await client.send('/runs', {
      schemaVersion: '0.1',
      commandId: 'lookup',
      sessionId: session.sessionId,
      brief: 'Find calculatePrice in goal.txt.',
      choice: { modelProfile: 'model-a' },
      mode: 'live',
    });
    const p = await waitForProjection(client.transport, start.runId, (p) =>
      ['succeeded', 'failed', 'cancelled', 'interrupted'].includes(p.status),
    );
    const active = [...initialWorkTools, 'list_files', 'read_file'].sort();
    expect(declarations).toEqual([initialWorkTools, active, active, active]);
    expect(protectedPrompts[0]).toHaveLength(1);
    expect(protectedPrompts.slice(1)).toEqual(Array(3).fill(protectedPrompts[0]));
    expect(menu).toContain('"list_files"');
    expect(menu).toContain('"read_file"');
    expect(menu).not.toContain('"write_file"');
    expect(p.status).toBe('succeeded');
    expect(Object.values(p.toolCalls).map((tool) => [tool.name, tool.phase])).toEqual(
      ['load_tools', 'list_files', 'read_file', 'write_artifact', 'submit_result'].map((name) => [
        name,
        'finished',
      ]),
    );
    expect(results[1]).toContain('calculatePrice(total)');
    expect(results[1]).not.toContain('주문');
    expect(JSON.parse(results[0]!)).toMatchObject({
      files: [{ path: 'goal.txt', match: { line: 3201, offset: 12800 } }],
    });
    expect(JSON.parse(results[1]!)).toMatchObject({
      offset: 12800,
      nextOffset: 12821,
      complete: false,
    });
  } finally {
    await server.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
}, 30_000);

it('loads editing tools only for the working turn and reviews the same copy without writes', async () => {
  const { root, source, fake, serve, signIn } = linkedSession(128000);
  const server = await serve();
  try {
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', source, '-c', 'user.name=t', '-c', 'user.email=t@e', ...args]);
    git('init', '-q');
    git('add', '.');
    git('commit', '-qm', 'initial');
    const client = await signIn(server);
    await client.send('/projects/default/workspace', { path: source }, 'PUT');
    const { session } = await client.send('/sessions', { projectId: 'default', title: 'Edit' });
    await client.send(`/sessions/${session.sessionId}/worktree`, {});
    const run = async (taskScope: 'work' | 'review_only', throughRunId?: string) => {
      const result = await client.send('/runs', {
        schemaVersion: '0.1',
        commandId: taskScope,
        ...(throughRunId ? { conversation: { throughRunId } } : {}),
        sessionId: session.sessionId,
        brief: taskScope === 'work' ? 'Change goal.txt.' : 'Review goal.txt.',
        choice: { modelProfile: 'model-a' },
        mode: 'live',
        taskScope,
        permissionMode: 'auto',
      });
      expect(result.receipt.error).toBeUndefined();
      return waitForProjection(client.transport, result.runId, (p) =>
        ['succeeded', 'failed', 'cancelled', 'interrupted'].includes(p.status),
      );
    };
    const path = 'goal.txt';
    const before = 'Selected project input.';
    const after = 'Reviewed project input.';
    const views: string[][] = [];
    const observe = (ctx: Context) => {
      const tools = getCurrentTools(ctx.messages);
      views.push(tools.map((t) => t.name).sort());
      return JSON.stringify(tools);
    };
    fake.setResponses([
      (ctx) => {
        observe(ctx);
        return fauxAssistantMessage(
          [fauxToolCall('load_tools', { names: ['read', 'edit', 'write'] })],
          {
            stopReason: 'toolUse',
          },
        );
      },
      (ctx) => {
        observe(ctx);
        return fauxAssistantMessage(
          [
            fauxToolCall('read', { path }),
            fauxToolCall('read', { path: 'unrelated-0.txt', offset: 1, limit: 1 }),
          ],
          { stopReason: 'toolUse' },
        );
      },
      (ctx) => {
        observe(ctx);
        return fauxAssistantMessage(
          [
            fauxToolCall('edit', { path, edits: [{ oldText: before, newText: after }] }),
            fauxToolCall('write', { path: 'new.txt', content: 'New file.' }),
          ],
          { stopReason: 'toolUse' },
        );
      },
      fauxAssistantMessage('Changed the copy.'),
    ]);
    const work = await run('work');
    expect(work.status).toBe('succeeded');
    const editing = [...initialWorkTools, 'edit', 'read', 'write'].sort();
    expect(views).toEqual([initialWorkTools, editing, editing]);
    const copies = join(root, 'copies');
    const [workspaceId] = readdirSync(copies);
    if (!workspaceId) throw new Error('Missing working copy');
    const target = join(copies, workspaceId, session.sessionId, path);
    expect(readFileSync(target, 'utf8')).toBe(after);
    expect(readFileSync(join(source, path), 'utf8')).toBe(before);
    let ledger = '';
    let reviewTools = '';
    let reviewBody = '';
    fake.setResponses([
      (ctx) => {
        reviewTools = observe(ctx);
        const message = ctx.messages.find(
          (m) =>
            typeof m.content === 'string' && m.content.startsWith('[Corral conversation ledger]'),
        );
        ledger = String(message?.content ?? '');
        return fauxAssistantMessage(
          [fauxToolCall('load_tools', { names: ['edit', 'list_files'] })],
          { stopReason: 'toolUse' },
        );
      },
      (ctx) => {
        observe(ctx);
        return fauxAssistantMessage([fauxToolCall('read_file', { path })], {
          stopReason: 'toolUse',
        });
      },
      (ctx) => {
        reviewBody = JSON.stringify(ctx.messages.findLast((m) => m.role === 'toolResult'));
        return fauxAssistantMessage('Read the copy.');
      },
    ]);
    const review = await run('review_only', work.runId);
    expect(review.status).toBe('succeeded');
    const digest = (text: string) => createHash('sha256').update(text).digest('hex');
    const files = JSON.parse(ledger.split('\n').slice(1).join('\n') || '{}').files;
    expect(files).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path, revision: digest(after) }),
        expect.objectContaining({ path: 'new.txt', revision: digest('New file.') }),
        expect.objectContaining({ path: 'unrelated-0.txt', lines: { start: 1, end: 1 } }),
      ]),
    );
    expect(views.slice(3)).toEqual([
      ['load_tools', 'read_file', 'show_screens', 'update_plan'],
      ['load_tools', 'read_file', 'show_screens', 'update_plan'],
    ]);
    expect(reviewTools).toContain('"list_files"');
    expect(reviewTools).not.toMatch(/"(edit|write_file|write|run_command|delete_file|move_file)"/);
    expect(reviewBody).toContain(after);
    expect(readFileSync(target, 'utf8')).toBe(after);
  } finally {
    await server.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
}, 30_000);

it('keeps unread lines out of a Pi edit, its reopened result, checkpoint and pi-messages body', async () => {
  const { root, source, fake, serve, signIn } = linkedSession(128000);
  const server = await serve();
  try {
    const path = 'goal.txt';
    writeFileSync(join(source, path), 'UNREAD_ABOVE\nold value\nUNREAD_BELOW\n');
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', source, '-c', 'user.name=t', '-c', 'user.email=t@e', ...args]);
    git('init', '-q');
    git('add', path);
    git('commit', '-qm', 'initial');
    const client = await signIn(server);
    await client.send('/projects/default/workspace', { path: source }, 'PUT');
    const { session } = await client.send('/sessions', { projectId: 'default', title: 'Partial' });
    const { sessionId } = session;
    await client.send(`/sessions/${sessionId}/worktree`, {});
    const tool = (name: string, args: JsonObject) =>
      fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: 'toolUse' });
    let final: Context | undefined;
    fake.setResponses([
      tool('load_tools', { names: ['read', 'edit', 'read_artifact'] }),
      tool('read', { path, offset: 2, limit: 1 }),
      tool('edit', { path, edits: [{ oldText: 'old value', newText: 'new value' }] }),
      () => {
        const run = server.coordinator.listRuns({ sessionId })[0]!;
        const { toolCalls } = server.coordinator.getSnapshot(run.runId).projection;
        const edit = Object.values(toolCalls).find((call) => call.name === 'edit')!;
        return tool('read_artifact', { toolCallId: edit.toolCallId });
      },
      (ctx) => {
        final = ctx;
        return fauxAssistantMessage('Done.');
      },
    ]);
    const start = await client.send('/runs', {
      schemaVersion: '0.1',
      commandId: 'partial_edit',
      sessionId,
      brief: 'Edit one line.',
      choice: { modelProfile: 'model-a' },
      mode: 'live',
      editingMode: 'pi',
      permissionMode: 'auto',
    });
    const result = await waitForProjection(client.transport, start.runId, (p) =>
      ['succeeded', 'failed', 'cancelled', 'interrupted'].includes(p.status),
    );
    expect(result.status).toBe('succeeded');
    const ctx = final!;
    const page = ctx.messages.findLast((m) => m.role === 'toolResult');
    expect(page).toMatchObject({ toolName: 'read_artifact', isError: false });
    expect(JSON.stringify(page)).toContain('Successfully replaced');
    expect(JSON.stringify(checkpointContext(ctx, 'pi-sdk').value)).not.toContain('UNREAD_');
    let body = '';
    await piMessages(
      {
        id: 'fixture',
        name: 'Local serialization',
        api: 'pi-messages',
        provider: 'fixture',
        baseUrl: 'https://fixture.invalid',
        input: ['text'],
        reasoning: false,
        contextWindow: 128000,
        maxTokens: 500,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      },
      normalizeContext(ctx),
      {
        apiKey: 'fixture',
        fetch: async (_, init) => {
          body = String(init?.body);
          throw new Error('captured before send');
        },
      },
    ).result();
    expect(body).toContain('Successfully replaced');
    expect(body).toContain('"firstChangedLine":2');
    expect(body).not.toContain('UNREAD_');
  } finally {
    await server.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
}, 30_000);

it.each(['read_file', 'read_hashline'] as const)(
  'replaces only the earlier identical %s result and can reopen it through the execution',
  async (reader) => {
    const { root, source, fake, serve, signIn } = linkedSession(128000);
    const body = '범위 확인 🙂\n'.repeat(352);
    writeFileSync(join(source, 'goal.txt'), body);
    const server = await serve();
    try {
      const client = await signIn(server);
      await client.send('/projects/default/workspace', { path: source }, 'PUT');
      const { session } = await client.send('/sessions', { projectId: 'default', title: 'Ranges' });
      const hashline = reader === 'read_hashline';
      const observed: string[][] = [];
      let reference: string | undefined;
      fake.setResponses([
        fauxAssistantMessage([fauxToolCall('load_tools', { names: [reader, 'read_artifact'] })], {
          stopReason: 'toolUse',
        }),
        ...Array.from({ length: 4 }, (_, i) => (ctx: Context) => {
          const texts = ctx.messages.flatMap((m) =>
            m.role === 'toolResult' && m.toolName !== 'load_tools'
              ? m.content.flatMap((p) => (p.type === 'text' ? [p.text] : []))
              : [],
          );
          observed.push(texts);
          if (i <= 1)
            return fauxAssistantMessage([fauxToolCall(reader, { path: 'goal.txt' })], {
              stopReason: 'toolUse',
            });
          if (i === 2) {
            reference = JSON.parse(texts[0] ?? '{}').read_artifact?.toolCallId;
            if (reference)
              return fauxAssistantMessage(
                [fauxToolCall('read_artifact', { toolCallId: reference })],
                { stopReason: 'toolUse' },
              );
          }
          return fauxAssistantMessage('Done.');
        }),
      ]);
      const request = {
        schemaVersion: '0.1',
        commandId: 'ranges',
        sessionId: session.sessionId,
        mode: 'live',
      };
      const brief = 'Check goal.txt twice.';
      const runHashline = async () => {
        await client.send(
          '/harness/profiles/ranges',
          {
            expectedRevision: 0,
            profile: {
              name: 'Ranges',
              policy: 'strict',
              allowedTools: ['read_file', 'read_hashline', 'read_artifact'],
              resources: [],
              startupCommands: [],
            },
          },
          'PUT',
        );
        return server.coordinator.startRun(
          runRequest({
            commandId: request.commandId,
            sessionId: request.sessionId,
            mode: 'live',
            input: { brief, criteria: ['Read the selected range.'] },
            main: agentConfig({
              editingMode: 'hashline',
              allowedWorkTools: ['read_file'],
              allowedCollaborationTools: ['read_artifact'],
              harness: { profileId: 'ranges', revision: 1 },
            }),
          }),
        );
      };
      const start = hashline
        ? await runHashline()
        : await client.send('/runs', {
            ...request,
            brief,
            choice: { modelProfile: 'model-a' },
          });
      const projection = await waitForProjection(client.transport, start.runId, (p) =>
        ['succeeded', 'failed', 'cancelled', 'interrupted'].includes(p.status),
      );
      expect(projection.status).toBe('succeeded');
      const original = hashline
        ? {
            path: 'goal.txt',
            startLine: 1,
            endLine: 352,
            text: expect.stringContaining('352:범위 확인 🙂'),
          }
        : { path: 'goal.txt', text: body, complete: true };
      expect(JSON.parse(observed[1]![0]!)).toMatchObject(original);
      expect(JSON.parse(observed[2]![1]!)).toEqual(JSON.parse(observed[1]![0]!));
      expect(observed[2]![0]!.length).toBeLessThan(600);
      expect(reference).toBeDefined();
      expect(JSON.parse(JSON.parse(observed[3]!.at(-1)!).text)).toMatchObject(original);
      const calls = Object.values(projection.toolCalls).filter((c) => c.name === reader);
      expect(calls).toHaveLength(2);
      expect(calls[0]?.toolCallId).toBe(reference);
    } finally {
      await server.close();
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    }
  },
  30_000,
);
