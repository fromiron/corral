import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HttpSseTransport } from '@corral/client';
import { waitForProjection } from '@corral/core';
import { openReadOnlyDatabase } from '@corral/storage-sqlite';
import { linearCorral, ScriptedAgentAdapter } from '@corral/testkit';
import { expect, it } from 'vitest';
import { startCorralServer } from '../src/index.ts';
import { FAKE_PROFILES, fakeOpenAI, fauxAssistantMessage, fauxToolCall } from '../src/testing.ts';

function linkedSession(contextWindow: number) {
  const root = mkdtempSync(join(tmpdir(), 'corral-context-window-'));
  const workspace = join(root, 'data');
  const source = join(root, 'project');
  mkdirSync(source);
  for (let i = 0; i < 256; i++)
    writeFileSync(join(source, `unrelated-${i}.txt`), 'UNRELATED_REPOSITORY_BODY '.repeat(160));
  writeFileSync(join(source, 'goal.txt'), 'Selected project input.');
  mkdirSync(join(workspace, '.corral'), { recursive: true });
  writeFileSync(
    join(workspace, '.corral', 'config.json'),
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
      const start = await client.send('/runs/auto', {
        schemaVersion: '0.1',
        commandId: `window_${turn}`,
        sessionId: session.sessionId,
        brief: turn === 1 ? 'Explain goal.txt.' : `Continue step ${turn}.`,
        choice: { modelProfile: 'model-a' },
        team: 'none',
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
        expect(
          server.coordinator.getRunSnapshot(start.runId)?.definition.roles[0]?.harness?.profileId,
        ).toBe('session-default');
        const record = server.coordinator.getSnapshot(start.runId).projection;
        expect(Object.keys(record.modelCalls)).toHaveLength(1);
        const db = openReadOnlyDatabase(join(workspace, '.corral', 'corral.db'));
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
      const start = await client.send('/runs/auto', {
        schemaVersion: '0.1',
        commandId: `large_${turn}`,
        sessionId: session.sessionId,
        brief,
        choice: { modelProfile: 'model-a' },
        team: 'none',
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
      expect(requests).toHaveLength(turn === 3 ? 2 : 1);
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
        const db = openReadOnlyDatabase(join(workspace, '.corral', 'corral.db'));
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
    fake.setResponses(
      Array.from({ length: 3 }, (_, i) => (ctx) => {
        if (i === 0)
          return fauxAssistantMessage([fauxToolCall('list_files', { query: 'calculatePrice' })], {
            stopReason: 'toolUse',
          });
        const observed = ctx.messages.findLast((m) => m.role === 'toolResult');
        const raw =
          observed?.role === 'toolResult'
            ? observed.content.find((c) => c.type === 'text')?.text
            : undefined;
        results.push(raw ?? '');
        const hit = i === 1 ? JSON.parse(raw ?? '{}').files?.[0] : null;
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
    const start = await client.send('/runs/auto', {
      schemaVersion: '0.1',
      commandId: 'lookup',
      sessionId: session.sessionId,
      brief: 'Find calculatePrice in goal.txt.',
      choice: { modelProfile: 'model-a' },
      team: 'none',
      mode: 'live',
    });
    const p = await waitForProjection(client.transport, start.runId, (p) =>
      ['succeeded', 'failed', 'cancelled', 'interrupted'].includes(p.status),
    );
    expect(p.status).toBe('succeeded');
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
      fake.setResponses(
        Array.from({ length: 4 }, (_, i) => (ctx) => {
          const texts = ctx.messages.flatMap((m) =>
            m.role === 'toolResult'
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
      );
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
        const definition = linearCorral(['reader']);
        definition.input.brief = brief;
        Object.assign(definition.roles[0]!, {
          answer: 'final_reply',
          editingMode: 'hashline',
          allowedWorkTools: ['read_file'],
          allowedCollaborationTools: ['read_artifact'],
          harness: { profileId: 'ranges', revision: 1 },
        });
        const { record } = await client.send('/corrals', { definition, projectId: 'default' });
        return client.send('/runs', {
          ...request,
          corralId: record.corralId,
          definitionRevision: record.definitionRevision,
        });
      };
      const start = hashline
        ? await runHashline()
        : await client.send('/runs/auto', {
            ...request,
            brief,
            choice: { modelProfile: 'model-a' },
            team: 'none',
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
