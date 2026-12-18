import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HttpSseTransport } from '@corral/client';
import { builtinPlaybooks, emptyProjection, type StoredRun } from '@corral/core';
import { openDatabase, SqliteRunStore } from '@corral/storage-sqlite';
import { runSnapshot, ScriptedAgentAdapter } from '@corral/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { type CorralServer, startCorralServer } from '../src/index.ts';

const TOKEN = 'test-bootstrap-token-0123456789abcdef';
const servers: CorralServer[] = [];
const dirs: string[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'corral-run-stats-'));
  dirs.push(dir);
  return dir;
}

const book = builtinPlaybooks()[0]!;
const ref = { scope: book.scope, id: book.id, hash: book.hash };
function finishedRun(runId: string, mode: 'mock' | 'live'): StoredRun {
  const projection = emptyProjection(runId);
  projection.requestId = 'request_' + mode;
  projection.status = 'succeeded';
  projection.startedAt = '2026-11-08T00:00:00.000Z';
  projection.endedAt = '2026-11-08T00:05:00.000Z';
  projection.executions.exec_1 = {
    executionId: 'exec_1',
    name: 'Assistant',
    purpose: 'main',
    taskId: 'task_1',
    attemptNo: 1,
    parentExecutionId: null,
    previousExecutionId: null,
    depth: 0,
    modelProfile: 'local',
    configRevision: 0,
    criteriaVersionId: null,
    status: 'failed',
    activity: null,
    waitingOn: null,
    modelCallIds: [],
    error: 'model error with private details',
  };
  projection.executionOrder.push('exec_1');
  return {
    runId,
    projection,
    snapshot: runSnapshot({
      requestId: projection.requestId,
      playbook: book,
      mode,
      startedAt: projection.startedAt,
      input: { brief: 'private details', criteria: ['return findings'] },
    }),
  };
}

async function seededWorkspace(deleted = false) {
  const workspace = tempDir();
  mkdirSync(join(workspace, '.corral-state'), { recursive: true });
  const db = openDatabase(join(workspace, '.corral-state', 'corral.db'));
  const runs = new SqliteRunStore(db);
  for (const mode of ['mock', 'live'] as const) {
    const run = finishedRun('run_' + mode, mode);
    runs.insertRun(run);
    runs.putWorkRequest({
      requestId: run.snapshot.requestId,
      revision: 1,
      commandId: 'send_' + mode,
      input: run.snapshot.input,
      options: {
        choice: { modelProfile: run.snapshot.main.modelProfile },
        mode,
        playbook: { kind: 'saved', ref },
      },
      playbook: book,
      round: 1,
      runIds: [run.runId],
      currentRunId: run.runId,
      phase: 'completed',
      paused: false,
      maxContinuations: 0,
      remainingContinuations: 0,
    });
  }
  if (deleted) {
    db.prepare(
      "INSERT INTO projects(id,name,description,revision,created_at,updated_at,deleted_at) VALUES ('deleted','Removed','',1,'2026-11-07','2026-11-09','2026-11-09')",
    ).run();
    db.prepare("UPDATE runs SET project_id='deleted' WHERE id='run_live'").run();
  }
  db.close();
  return workspace;
}

async function signedIn(server: CorralServer) {
  const login = await fetch(`${server.url}/api/v1/session`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: server.url },
    body: JSON.stringify({ token: TOKEN }),
  });
  expect(login.status).toBe(204);
  const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  const call: typeof fetch = (input, init = {}) => {
    const headers = new Headers(init.headers);
    headers.set('cookie', cookie);
    headers.set('origin', server.url);
    return fetch(input, { ...init, headers });
  };
  return call;
}

describe('run stats API', () => {
  it('omits deleted projects even for a built-in shared across projects', async () => {
    const server = await startCorralServer({
      workspace: await seededWorkspace(true),
      port: 0,
      agents: new ScriptedAgentAdapter({ turns: 1 }),
      bootstrapToken: TOKEN,
      worktreeRoot: join(tempDir(), 'copies'),
    });
    servers.push(server);
    const transport = new HttpSseTransport({ baseUrl: server.url, fetch: await signedIn(server) });
    expect(await transport.getRunStats(ref)).toEqual({
      ref,
      runs: [],
      partial: false,
      totalOutputTokens: null,
    });
  });

  it('serves the finished live runs of a saved revision without bodies', async () => {
    const server = await startCorralServer({
      workspace: await seededWorkspace(),
      port: 0,
      agents: new ScriptedAgentAdapter({ turns: 1 }),
      bootstrapToken: TOKEN,
      worktreeRoot: join(tempDir(), 'worktrees'),
    });
    servers.push(server);
    const call = await signedIn(server);

    const address = server.url + '/api/v1/playbooks/stats?' + new URLSearchParams(ref);
    const response = await call(address);
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain('private details');
    expect(JSON.parse(text)).toEqual({
      ref,
      runs: [
        {
          requestId: 'request_live',
          runId: 'run_live',
          rounds: 1,
          status: 'completed',
          startedAt: '2026-11-08T00:00:00.000Z',
          endedAt: '2026-11-08T00:05:00.000Z',
          outputTokens: null,
          partial: false,
        },
      ],
      totalOutputTokens: null,
      partial: false,
    });

    expect(
      (await call(server.url + '/api/v1/playbooks/stats?scope=builtin&id=invalid')).status,
    ).toBe(400);
    expect((await fetch(address)).status).toBe(401);
    const transport = new HttpSseTransport({ baseUrl: server.url, fetch: call });
    expect((await transport.getRunStats(ref)).runs).toHaveLength(1);
    expect((await transport.getRunStats({ ...ref, hash: '0'.repeat(64) })).runs).toEqual([]);
  });
});
