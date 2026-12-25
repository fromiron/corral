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

it('returns the requested consultation to the caller without an inbox item or a second answer', async () => {
  const root = mkdtempSync(join(tmpdir(), 'corral-advisor-wiring-'));
  const folder = join(root, 'project');
  mkdirSync(folder);
  writeFileSync(join(folder, 'a.txt'), 'one\n');
  const token = 'advisor-wiring-fixture-0123456789abcdef';
  const reviewing = new Gate();
  const release = new Gate();
  const advisor = new ScriptedAgentAdapter({
    turns: 1,
    beforeReply: async () => {
      reviewing.open();
      await release.wait();
    },
    reply: () => 'Check page 4 for the figure.',
  });
  let result: unknown;
  const writer = new ScriptedAgentAdapter({
    turns: 1,
    script: async (_, host) => {
      result = await host.invokeTool({
        name: 'ask_advisor',
        args: { question: 'Where was the figure?' },
      });
      return null;
    },
    reply: () => 'The figure is on page four.',
  });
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
  const active = server.coordinator.getSnapshot(runId).projection;
  expect(Object.values(active.executions).filter((e) => e.purpose === 'advisor')).toHaveLength(1);
  const link = Object.values(active.executions).find((e) => e.purpose === 'advisor')?.consultation;
  expect(link).toBeDefined();
  const localBody = async (ref: string) => {
    const response = await call(`${server.url}/api/v1/runs/${runId}/artifact-versions/${ref}`);
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toMatch(/no-store/);
    return response.json();
  };
  expect(await localBody(link!.questionRef)).toEqual({ text: 'Where was the figure?' });
  expect(active.toolCalls[link!.toolCallId]?.resultRef).toBeFalsy();
  release.open();
  await vi.waitFor(() =>
    expect(server.coordinator.getSnapshot(runId).projection.status).toBe('succeeded'),
  );
  expect(result).toMatchObject({ ok: true, result: { answer: 'Check page 4 for the figure.' } });
  const p = server.coordinator.getSnapshot(runId).projection;
  expect(await localBody(link!.questionRef)).toEqual({ text: 'Where was the figure?' });
  expect(await localBody(p.toolCalls[link!.toolCallId]!.resultRef!)).toEqual({
    text: 'Check page 4 for the figure.',
  });
  expect(p.output?.artifactVersionIds).toHaveLength(1);
  expect(server.coordinator.getArtifactText(runId, p.output!.artifactVersionIds[0]!)).toBe(
    'The figure is on page four.',
  );
  const db = openDatabase(join(root, 'workspace', '.corral-state', 'corral.db'));
  try {
    db.prepare(`INSERT INTO review_decisions
      (id,session_id,from_tree,to_tree,decision,note,created_at) VALUES ('approval',?,'base','base','approved','',?)`).run(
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
});
