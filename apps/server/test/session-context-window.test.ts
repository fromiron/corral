import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HttpSseTransport } from '@corral/client';
import { waitForProjection } from '@corral/core';
import { openReadOnlyDatabase } from '@corral/storage-sqlite';
import { ScriptedAgentAdapter } from '@corral/testkit';
import { expect, it } from 'vitest';
import { startCorralServer } from '../src/index.ts';
import { FAKE_PROFILES, fakeOpenAI, fauxAssistantMessage } from '../src/testing.ts';

it('restores the same verified session prefix after a server restart with a large linked folder', async () => {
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
      modelProfiles: FAKE_PROFILES.map((p) => ({ ...p, contextWindow: 16000 })),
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
  let server = await serve();
  const signIn = async () => {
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
  try {
    let client = await signIn();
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
        client = await signIn();
        verifyReload = true;
      }
    }
    throw new Error('session never produced a durable checkpoint');
  } finally {
    await server.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
}, 45_000);
