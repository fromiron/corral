import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HttpSseTransport, RestCorralRepository, WorkspacesApi } from '@corral/client';
import { Gate, ScriptedAgentAdapter } from '@corral/testkit';
import { afterEach, expect, it, vi } from 'vitest';
import { WorkspaceService } from '../src/files/service.ts';
import { startCorralServer } from '../src/index.ts';

// A local host shares the Paddock with people's work, but an agent run that writes files is one
// at a time per copy (workbench.md 공유 개발 모드): every way a run starts meets the same copy
// admission, and the refusal names the run that is writing (api-contract.md 오류, `owner`).
vi.setConfig({ testTimeout: 40_000 });
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of cleanups.splice(0).reverse()) await close();
});

async function setup() {
  const root = mkdtempSync(join(tmpdir(), 'corral-shared-runs-'));
  const original = join(root, 'original');
  execFileSync('git', ['init', '-q', original]);
  writeFileSync(join(original, 'a.txt'), 'one\n');
  writeFileSync(join(original, 'package.json'), JSON.stringify({ scripts: {} }));
  execFileSync('git', ['add', '.'], { cwd: original });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@e', 'commit', '-qm', 'first'], {
    cwd: original,
  });
  const gate = new Gate();
  const token = 'shared-copy-runs-fixture-0123456789abcd';
  const server = await startCorralServer({
    workspace: join(root, 'workspace'),
    worktreeRoot: join(root, 'copies'),
    bootstrapToken: token,
    agents: new ScriptedAgentAdapter({ turns: 1, beforeReply: () => gate.wait() }),
    port: 0,
    allowSharedDevelopment: true,
  });
  cleanups.push(async () => {
    gate.open();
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
    if (init.body && !headers.has('content-type')) headers.set('content-type', 'application/json');
    return fetch(url, { ...init, headers });
  };
  const options = { baseUrl: server.url, fetch: call };
  const repository = new RestCorralRepository(options);
  const transport = new HttpSseTransport(options);
  const workspaces = new WorkspacesApi(options);
  await workspaces.bind('default', original);
  const created = await repository.createSession({ projectId: 'default', title: 'Writers' });
  assert(created.ok);
  const sessionId = created.session.sessionId;
  await workspaces.createWorktree(sessionId);
  const launch = (commandId: string, taskScope: 'work' | 'review_only' = 'work') =>
    transport.startRun({
      schemaVersion: '0.1',
      commandId,
      sessionId,
      taskScope,
      brief: taskScope === 'work' ? 'Edit a.txt' : 'Review a.txt',
      choice: { modelProfile: 'model-a' },
      mode: 'mock',
    });
  return { server, repository, sessionId, launch };
}

it('refuses a second writing run on the copy, naming the run that writes, and admits a reader beside it', async () => {
  const s = await setup();
  const first = await s.launch('writer_a');
  expect(first.receipt.status).toBe('applied');
  const second = await s.launch('writer_b');
  expect(second.runId).toBeNull();
  expect(second.receipt.error).toMatchObject({
    code: 'RUN_ALREADY_ACTIVE',
    owner: { kind: 'run', id: first.runId, sessionId: s.sessionId, state: 'active' },
  });
  const reading = await s.launch('reader', 'review_only');
  expect(reading.receipt.status).toBe('applied');
});

it("a queued start that races in past the session's open run is refused, and its entry keeps the owner", async () => {
  const s = await setup();
  const waiting = new Gate();
  const proceed = new Gate();
  const current = WorkspaceService.prototype.currentTree;
  vi.spyOn(WorkspaceService.prototype, 'currentTree').mockImplementationOnce(async function (
    this: WorkspaceService,
    ...args
  ) {
    waiting.open();
    await proceed.wait();
    return current.apply(this, args);
  });
  cleanups.push(async () => proceed.open());
  const added = await s.repository.addSessionEntry(s.sessionId, {
    intent: 'queue',
    text: 'After the writer.',
    state: 'queued',
    start: { choice: { modelProfile: 'model-a' }, mode: 'mock' },
  });
  assert(added.ok);
  const entryId = added.session.entries.at(-1)?.entryId;
  await waiting.wait();
  const writer = await s.launch('writer_b');
  assert(writer.runId);
  proceed.open();
  await vi.waitFor(
    async () =>
      expect(
        (await s.repository.getSession(s.sessionId))?.entries.find(
          (entry) => entry.entryId === entryId,
        ),
      ).toMatchObject({
        state: 'refused',
        runId: null,
        refusal: {
          code: 'RUN_ALREADY_ACTIVE',
          owner: { kind: 'run', id: writer.runId, sessionId: s.sessionId, state: 'active' },
        },
      }),
    { timeout: 10_000 },
  );
});

it.each(['resume', 'fork'] as const)('keeps the writing run named by a blocked %s', async (way) => {
  const s = await setupWithWriter();
  const coordinator = s.server.coordinator;
  const commandId = `blocked_${way}`;
  const sourceRunId = s.writing;
  const hash = '0'.repeat(64);
  // The restore gate answers before looking up the checkpoint or preparing a branch.
  const result =
    way === 'resume'
      ? await coordinator.resumeRuntime({
          commandId,
          sourceRunId,
          checkpointId: 'checkpoint',
          expectedSourceSeq: 1,
          manifestHash: hash,
        })
      : await coordinator.branchRun(
          { commandId, sourceRunId, requestStart: true, expectedHash: hash },
          () => Promise.reject(new Error('A blocked fork cannot prepare a session')),
        );
  expect(result).toMatchObject({
    runId: null,
    receipt: {
      error: {
        code: 'RUN_ALREADY_ACTIVE',
        owner: { kind: 'run', id: s.writing, sessionId: s.sessionId, state: 'active' },
      },
    },
  });
});

/** The fixture with one writing run holding the copy. */
async function setupWithWriter() {
  const s = await setup();
  const first = await s.launch('writer_a');
  expect(first.receipt.status).toBe('applied');
  assert(first.runId);
  return { ...s, writing: first.runId };
}
