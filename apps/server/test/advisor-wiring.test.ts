import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RestCorralRepository, WorkspacesApi } from '@corral/client';
import type { AgentAdapter } from '@corral/contracts';
import { buildRunRequest } from '@corral/core';
import { openDatabase } from '@corral/storage-sqlite';
import { FakeClock, Gate, ScriptedAgentAdapter } from '@corral/testkit';
import { afterEach, expect, it, vi } from 'vitest';
import { startCorralServer } from '../src/index.ts';

vi.setConfig({ testTimeout: 40_000 });
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanups.splice(0)) await close();
});

it('a run names its linked folder to its reviews, and kept advice remains readable in the result without an inbox item', async () => {
  const root = mkdtempSync(join(tmpdir(), 'corral-advisor-wiring-'));
  const folder = join(root, 'project');
  mkdirSync(folder);
  writeFileSync(join(folder, 'a.txt'), 'one\n');
  const token = 'advisor-wiring-fixture-0123456789abcdef';
  const reviewing = new Gate();
  const release = new Gate();
  // The writer ends first, so its one review is the last one and its concern is kept.
  const advisor = new ScriptedAgentAdapter({
    turns: 1,
    beforeReply: async () => {
      reviewing.open();
      await release.wait();
    },
    advise: () => [{ severity: 'concern', note: 'The figure has no source.\nCheck page 4.' }],
  });
  const writer = new ScriptedAgentAdapter({ turns: 1 });
  const agents: AgentAdapter = {
    start: (input, host) =>
      (input.assignment.kind === 'advisor' ? advisor : writer).start(input, host),
  };
  const clock = new FakeClock();
  const server = await startCorralServer({
    clock,
    workspace: join(root, 'workspace'),
    worktreeRoot: join(root, 'copies'),
    bootstrapToken: token,
    agents,
    port: 0,
  });
  cleanups.push(async () => {
    release.open();
    await server.close();
    rmSync(root, { recursive: true, force: true });
  });
  const login = await fetch(`${server.url}/api/v1/session`, {
    method: 'POST',
    headers: { origin: server.url, 'content-type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  const call: typeof fetch = (url, init = {}) => {
    const headers = new Headers(init.headers);
    headers.set('origin', server.url);
    headers.set('cookie', cookie);
    headers.set('x-corral-csrf', login.headers.get('x-corral-csrf') ?? '');
    return fetch(url, { ...init, headers });
  };
  const options = { baseUrl: server.url, fetch: call };
  const workspaces = new WorkspacesApi(options);
  await workspaces.bind('default', folder);
  const repo = new RestCorralRepository(options);
  const created = await repo.createSession({
    projectId: 'default',
    title: 'Claims',
  });
  if (!created.ok) throw new Error('no session');
  const sessionId = created.session.sessionId;
  const started = server.coordinator.startRun(
    buildRunRequest(
      {
        schemaVersion: '0.1',
        commandId: 'cmd_start',
        mode: 'mock',
        sessionId,
        choice: { modelProfile: 'model-a' },
        brief: 'Check the figure.',
      },
      { advisor: { modelProfile: 'model-a' } },
    ),
  );
  expect(started.receipt.error).toBeUndefined();
  const runId = started.runId!;
  await reviewing.wait();
  // While the run works in the linked folder, that folder is the run's work folder.
  const roots = (
    server.coordinator as unknown as { workspaceRoots?: (id: string) => readonly string[] }
  ).workspaceRoots?.(runId);
  expect(roots?.map((path) => path.replace(/\/$/, ''))).toContain(folder);
  release.open();
  await vi.waitFor(() =>
    expect(server.coordinator.getSnapshot(runId).projection.status).toBe('succeeded'),
  );
  const execution = Object.values(server.coordinator.getSnapshot(runId).projection.executions).find(
    (e) => e.purpose === 'main',
  );
  if (!execution || !workspaces.runResultBundle) throw new Error('missing result reader or writer');
  const executionId = execution.executionId;
  const result = workspaces.runResultBundle.bind(workspaces);
  const bundle = async () => (await result(sessionId, runId)).advice;
  const expected = {
    targetExecutionId: executionId,
    severity: 'concern',
    note: 'The figure has no source.\nCheck page 4.',
    delivery: 'preserve',
  };
  const db = openDatabase(join(root, 'workspace', '.corral-state', 'corral.db'));
  try {
    db.prepare(`INSERT INTO review_decisions
      (id,session_id,from_tree,to_tree,decision,note,created_at) VALUES ('approval',?,'base','end','approved','',?)`).run(
      sessionId,
      clock.nowIso(),
    );
    expect((await repo.getSession(sessionId))?.triage).toMatchObject({
      settled: true,
      reason: 'proof_approved',
    });
  } finally {
    db.close();
  }
  expect.soft(await workspaces.inbox('default')).toEqual([]);
  expect.soft(await bundle()).toMatchObject([{ ...expected, personRead: false }]);
  expect.soft(await bundle()).toMatchObject([{ personRead: false }]);
  await workspaces.executionOpened(runId, executionId);
  expect(await bundle()).toMatchObject([{ ...expected, personRead: true }]);
});
