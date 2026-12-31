import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { RestCorralRepository, WorkspacesApi } from '@corral/client';
import type { AgentHost, RegisteredCheck, RunResultBundle } from '@corral/contracts';
import { openDatabase } from '@corral/storage-sqlite';
import { FakeClock, Gate, ScriptedAgentAdapter, SequentialIdFactory } from '@corral/testkit';
import { afterEach, expect, it, vi } from 'vitest';
import { readCheckQueue } from '../src/background-checks/queue-read.ts';
import { BackgroundChecks } from '../src/background-checks/scheduler.ts';
import { WorkspaceService } from '../src/files/service.ts';
import { prepareDesktopCommandPath, startCorralServer } from '../src/index.ts';
import { readWorkspaceStatus } from '../src/workspace-status.ts';
import { packageManager, workspaceFiles, writeWorkspace } from './fixtures/frozen-workspace.ts';
import { checkVersion } from './fixtures/workspace-checks.ts';

vi.setConfig({ testTimeout: 300_000, hookTimeout: 120_000 });

const WAIT = { timeout: 10_000, interval: 50 };
const LOW_PRIORITY = { timeout: 90_000, interval: 100 };
const stamp = '2026-12-01T00:00:00.000Z';
const token = 'background-checks-test-0123456789abcdef';
const live = { aborted: false, onCancel: () => () => {} };

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});

interface QueueRow {
  id: string;
  session_id: string;
  run_id: string | null;
  tree: string;
  command_id: string;
  state: string;
  reason: string | null;
  verification_id: string | null;
  attempts: number;
}

function repository(directory: string, files: Record<string, string>) {
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', ...args],
      { cwd: directory },
    );
  mkdirSync(directory);
  git('init', '-q', '-b', 'main');
  writeFileSync(join(directory, 'base.txt'), 'initial\n');
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(directory, path)), { recursive: true });
    writeFileSync(join(directory, path), contents);
  }
  git('add', '.');
  git('commit', '-qm', 'base');
}

const check = (id: string, script: string): RegisteredCheck => ({
  id,
  name: id[0]!.toUpperCase() + id.slice(1),
  argv: [process.execPath, script],
  timeoutMs: 60_000,
});

async function setup(
  files: Record<string, string> | ((root: string) => Record<string, string>) = {},
  worktree = true,
  code?: ConstructorParameters<typeof WorkspaceService>[0]['code'],
) {
  const root = mkdtempSync(join(tmpdir(), 'corral-background-checks-'));
  const original = join(root, 'original');
  const workspace = join(root, 'workspace');
  const copies = join(root, 'copies');
  repository(original, typeof files === 'function' ? files(root) : files);
  let during: (host: AgentHost) => Promise<unknown> | void = () => {};
  const agents = () =>
    new ScriptedAgentAdapter({
      turns: 1,
      collaborate: false,
      script: async (_input, host) => {
        const permit = await host.prepareModelRequest();
        await host.modelRequestDispatched?.(permit.modelCallId);
        await during(host);
        await host.observe({
          kind: 'model_completed',
          modelCallId: permit.modelCallId,
          text: 'finished',
          usage: { inputTokens: null, outputTokens: 1 },
        });
        return { outcome: 'succeeded', finalTextModelCallId: permit.modelCallId };
      },
    });
  const bind = vi.spyOn(WorkspaceService.prototype, 'bind');
  const open = () =>
    startCorralServer({
      workspace,
      worktreeRoot: copies,
      ...(code ? { code } : {}),
      bootstrapToken: token,
      port: 0,
      clock: new FakeClock(stamp),
      ids: new SequentialIdFactory(),
      agents: agents(),
    });
  let server = await open();
  const db = openDatabase(join(workspace, '.corral-state', 'corral.db'));
  cleanups.push(async () => {
    db.close();
    await server.close();
    rmSync(root, { recursive: true, force: true });
  });
  const login = async () => {
    const response = await fetch(server.url + '/api/v1/session', {
      method: 'POST',
      headers: { origin: server.url, 'content-type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    assert(response.ok);
    const call: typeof fetch = (url, init = {}) => {
      const headers = new Headers(init.headers);
      headers.set('origin', server.url);
      headers.set('cookie', response.headers.get('set-cookie')!.split(';')[0]!);
      headers.set('x-corral-csrf', response.headers.get('x-corral-csrf')!);
      return fetch(url, { ...init, headers });
    };
    return call;
  };
  let call = await login();
  const options = () => ({ baseUrl: server.url, fetch: call });
  let ws = new WorkspacesApi(options());
  const repo = new RestCorralRepository(options());
  await ws.bind('default', original);
  const files_ = bind.mock.contexts[0];
  bind.mockRestore();
  assert(files_ instanceof WorkspaceService);
  const session = async (projectId: string) => {
    const created = await repo.createSession({ projectId, title: 'Checked' });
    assert(created.ok);
    const sessionId = created.session.sessionId;
    const view = worktree ? await ws.createWorktree(sessionId) : null;
    return { sessionId, copy: view ? join(copies, view.bindingId, sessionId) : null };
  };
  const first = await session('default');
  let serial = 0;
  const start = async (action: typeof during, sessionId = first.sessionId) => {
    during = action;
    const response = await call(server.url + '/api/v1/runs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        schemaVersion: '0.1',
        commandId: 'cmd_checked_' + ++serial,
        sessionId,
        brief: 'request ' + serial,
        choice: { modelProfile: 'model-a' },
        mode: 'mock',
        permissionMode: 'auto',
      }),
    });
    expect(response.status).toBe(201);
    return ((await response.json()) as { runId: string }).runId;
  };
  const ended = async (runId: string, sessionId = first.sessionId) => {
    await vi.waitFor(
      () => expect(server.coordinator.getSnapshot(runId).projection.status).toBe('succeeded'),
      WAIT,
    );
    if (worktree)
      await vi.waitFor(
        async () =>
          expect(await ws.runSnapshots(sessionId)).toContainEqual({
            runId,
            phase: 'end',
            tree: expect.any(String),
          }),
        WAIT,
      );
    return runId;
  };
  const finishRun = async (
    edits: Record<string, string> = {},
    target: { sessionId: string; copy: string | null } = first,
  ) =>
    ended(
      await start(() => {
        for (const [path, contents] of Object.entries(edits))
          writeFileSync(join(target.copy ?? original, path), contents);
      }, target.sessionId),
      target.sessionId,
    );
  const bundle = async (runId: string, sessionId = first.sessionId) => {
    const response = await call(
      server.url + '/api/v1/sessions/' + sessionId + '/runs/' + runId + '/result-bundle',
    );
    expect(response.status).toBe(200);
    return (await response.json()) as RunResultBundle;
  };
  const queue = () =>
    db.prepare<[], QueueRow>('SELECT * FROM background_checks ORDER BY rowid').all();
  const proof = db.prepare<[string], { proof_json: string }>(
    'SELECT proof_json FROM run_public_proofs WHERE run_id=? ORDER BY id LIMIT 1',
  );
  const recordedProof = async (runId: string) => {
    const saved = await vi.waitUntil(() => proof.get(runId), WAIT);
    return JSON.parse(saved.proof_json);
  };
  const reports = () =>
    db
      .prepare<
        [],
        {
          id: string;
          command_id: string;
          state: string;
          ended_at: string | null;
          owner: string | null;
        }
      >(
        "SELECT id,command_id,state,ended_at,json_extract(report_json,'$.owner.kind') owner FROM verifications ORDER BY rowid",
      )
      .all();
  return {
    root,
    original,
    db,
    repo,
    get ws() {
      return ws;
    },
    get server() {
      return server;
    },
    files: files_,
    read: (url: string) => call(url),
    ...first,
    session,
    start,
    ended,
    finishRun,
    bundle,
    queue,
    recordedProof,
    reports,
    register: async (checks: RegisteredCheck[], projectId = 'default') =>
      ws.configure(projectId, {
        ...checkVersion(await ws.binding(projectId)),
        verifyCommands: checks,
      }),
    async reopen(between: () => void = () => {}) {
      await server.close();
      between();
      server = await open();
      call = await login();
      ws = new WorkspacesApi(options());
    },
  };
}

it.skipIf(process.platform === 'win32')(
  'uses a late desktop PATH for the first inspection and shebang launch',
  async () => {
    const s = await setup();
    vi.stubEnv('PATH', process.env.PATH);
    cleanups.push(() => {
      vi.unstubAllEnvs();
    });
    symlinkSync(process.execPath, join(s.root, 'fixture-node'));
    writeFileSync(
      join(s.root, 'fixture-pnpm'),
      '#!/usr/bin/env fixture-node\nconsole.log("checked");\n',
      { mode: 0o700 },
    );
    await s.register([{ ...check('unit', ''), argv: ['fixture-pnpm'] }]);
    let deliver!: (path: string) => void;
    prepareDesktopCommandPath(
      new Promise<string>((resolve) => {
        deliver = resolve;
      }),
    );
    const inspecting = s.files.inspectProjectTool('default', 'check', 'unit');
    await new Promise((resolve) => setImmediate(resolve));
    deliver(process.env.PATH + ':' + s.root);
    const { fingerprint } = await inspecting;
    const { verificationId } = await s.ws.verify(s.sessionId, 'unit');
    const report = await s.files.waitVerification(verificationId);
    expect(report).toMatchObject({ verdict: 'pass', fingerprint, output: { text: 'checked\n' } });
  },
);

it('names a missing manual executable without exposing its path or arguments', async () => {
  const s = await setup();
  const command = join(s.root, 'private', 'missing-tool');
  await s.register([{ ...check('unit', ''), argv: [command, '--private'] }]);
  await expect(s.ws.verify(s.sessionId, 'unit')).rejects.toMatchObject({
    status: 404,
    code: 'CHECK_COMMAND_NOT_FOUND',
    message: 'Command not found: missing-tool',
  });
  expect(s.reports()).toEqual([]);
});

it('records a missing command separately from an unreadable fingerprint without failing the run', async () => {
  const s = await setup({ 'not-executable': 'text' });
  const checks = [
    { ...check('unit', ''), argv: ['corral-missing-tool', '--private'] },
    { ...check('other', ''), argv: ['./not-executable'] },
  ];
  await s.register(checks);
  const run = await s.finishRun();
  await vi.waitFor(
    () => expect(s.queue().map((row) => row.state)).toEqual(['skipped', 'skipped']),
    WAIT,
  );
  await s.register([{ ...checks[0]!, argv: ['replacement'] }]);
  const result = await s.bundle(run);
  expect(result.checkQueue).toEqual([
    {
      commandId: 'unit',
      name: 'Unit',
      state: 'skipped',
      reason: 'command_not_found',
      missingCommand: 'corral-missing-tool',
      attempts: 0,
    },
    {
      commandId: 'other',
      name: 'Other',
      state: 'skipped',
      reason: 'fingerprint_unavailable',
      attempts: 0,
    },
  ]);
  expect(result.verdict).toMatchObject({ runStatus: 'succeeded', checks: { kind: 'not_run' } });
  expect(result.checks).toEqual([]);
  expect(s.reports()).toEqual([]);
});

it('keeps a reused skip tied to its revision after another run checks the same tree', async () => {
  const s = await setup({ 'lint.cjs': 'process.exit(0)' });
  const before = await s.finishRun();
  await s.bundle(before);
  await s.register([{ ...check('unit', ''), argv: ['corral-missing-unit'] }]);
  const first = await s.finishRun();
  await vi.waitFor(() => expect(s.queue()).toMatchObject([{ state: 'skipped' }]), WAIT);
  const reused = await s.finishRun();
  expect.soft((await s.bundle(before)).checkQueue).toEqual([]);
  const skipped = {
    checkQueue: [
      { name: 'Unit', reason: 'command_not_found', missingCommand: 'corral-missing-unit' },
    ],
    verdict: { checks: { kind: 'not_run', unconfirmed: 1 } },
  };
  expect(await s.bundle(reused)).toMatchObject(skipped);
  await s.register([{ ...check('unit', 'lint.cjs'), name: 'Lint' }]);
  const later = await s.finishRun();
  await vi.waitFor(async () => {
    expect((await s.bundle(later)).verdict?.checks).toMatchObject({ kind: 'evaluated', passed: 1 });
  }, LOW_PRIORITY);
  await s.reopen();
  for (const runId of [first, reused]) {
    expect(await s.bundle(runId)).toMatchObject({
      ...skipped,
      checks: [{ name: 'Lint', matchesQueue: false }],
    });
  }
});

it('keeps the report when the runtime disappears between planning and launch', async () => {
  const s = await setup();
  const runtime = join(s.root, 'fixture-node');
  symlinkSync(process.execPath, runtime);
  await s.register([{ ...check('unit', ''), argv: [runtime, '--version'] }]);
  const plan = WorkspaceService.prototype.planBackgroundCheck;
  const planned = vi
    .spyOn(WorkspaceService.prototype, 'planBackgroundCheck')
    .mockImplementationOnce(async function (this: WorkspaceService, entry) {
      const result = await plan.call(this, entry);
      rmSync(runtime);
      return result;
    });
  cleanups.push(() => {
    planned.mockRestore();
  });
  const run = await s.finishRun();
  await vi.waitFor(() => expect(s.queue()[0]?.state).toBe('skipped'), WAIT);
  const verificationId = s.reports()[0]!.id;
  const result = await s.bundle(run);
  expect(result.checkQueue).toMatchObject([{ verificationId, reason: 'command_not_found' }]);
  expect(result.checks).toMatchObject([
    { verificationId, verdict: 'inconclusive', reason: 'runtime_unavailable' },
  ]);
  expect(result.verdict?.checks).toEqual({ kind: 'not_run', unconfirmed: 1 });
  expect(await s.ws.verifications(s.sessionId)).toMatchObject([{ verificationId, state: 'error' }]);
});

it.skipIf(process.platform === 'win32')(
  'never reuses a pass hidden by a newer errored attempt',
  async () => {
    const s = await setup((root) => ({
      'check.cjs': `if (require('node:fs').existsSync(${JSON.stringify(join(root, 'signal'))})) process.kill(process.pid, 'SIGTERM')`,
    }));
    await s.register([check('unit', 'check.cjs')]);
    const verify = async () =>
      s.files.waitVerification((await s.ws.verify(s.sessionId, 'unit')).verificationId);
    const first = await verify();
    expect(first.verdict).toBe('pass');
    writeFileSync(join(s.root, 'signal'), '');
    expect((await verify()).state).toBe('error');
    rmSync(join(s.root, 'signal'));
    await s.finishRun();
    await vi.waitFor(() => expect(s.queue()[0]?.state).toBe('done'), WAIT);
    expect(s.queue()[0]?.verification_id).not.toBe(first.verificationId);
  },
);

it.skipIf(process.platform === 'win32')(
  'pins each run to the executable fingerprint even when the path and end tree are unchanged',
  async () => {
    const s = await setup();
    const binary = join(s.root, 'check');
    const replace = (code: number) =>
      writeFileSync(binary, `#!/bin/sh\nexit ${code}\n`, { mode: 0o700 });
    replace(0);
    await s.register([{ ...check('unit', ''), argv: [binary] }]);
    const run = async () => {
      const id = await s.finishRun();
      await vi.waitFor(async () => expect((await s.bundle(id)).checkQueue).toEqual([]), WAIT);
      return id;
    };
    const first = await run();
    const pass = (await s.bundle(first)).checks[0]!;
    expect(pass.verdict).toBe('pass');
    const reused = await run();
    expect(s.reports()).toHaveLength(1);
    const expectRecorded = async (id: string, verdict: 'pass' | 'fail') => {
      expect(await s.recordedProof(id)).toMatchObject({
        headTree: pass.tree,
        checksCompare: { rows: [{ head: { verdict, provenance: { kind: 'observed' } } }] },
        criteriaMatrix: { unlinkedChecks: [{ verdict }] },
      });
    };
    await expectRecorded(reused, 'pass');
    replace(1);
    const changed = await run();
    expect((await s.bundle(changed)).verdict?.checks).toMatchObject({
      kind: 'evaluated',
      passed: 0,
    });
    const fail = (await s.bundle(changed)).checks.find((c) => c.verdict === 'fail')!;
    expect(fail.tree).toBe(pass.tree);
    expect(fail.fingerprint).not.toBe(pass.fingerprint);
    await expectRecorded(await run(), 'fail');
    await s.reopen();
    for (const id of [first, reused, changed]) {
      const current = (await s.bundle(id)).checks.filter((c) => c.matchesQueue !== false);
      expect(current.map((c) => c.verificationId)).toEqual([
        id === changed ? fail.verificationId : pass.verificationId,
      ]);
    }
    expect(await s.ws.verifications(s.sessionId)).toHaveLength(2);
  },
);

it('uses distinct launch fingerprints but the same comparison across lockfile edits', async () => {
  const s = await setup({
    'check.cjs':
      "console.log('running unit'); process.exit(require('node:fs').existsSync('bad') ? 1 : 0)",
    'pnpm-lock.yaml': 'old',
  });
  await s.register([check('unit', 'check.cjs')]);
  await s.finishRun({ bad: 'yes', 'pnpm-lock.yaml': 'new' });
  await vi.waitFor(
    () => expect(s.queue()).toMatchObject([{ state: 'done' }, { state: 'done' }]),
    WAIT,
  );
  const [head, base] = await Promise.all(
    s.queue().map((row) => s.files.waitVerification(row.verification_id!)),
  );
  assert(head && base);
  expect(head.fingerprint).not.toBe(base.fingerprint);
  expect(head.comparisonFingerprint).toMatch(/^[a-f0-9]{64}$/);
  expect(head.comparisonFingerprint).toBe(base.comparisonFingerprint);
  expect((await s.ws.proofBrief(s.sessionId)).checksCompare.rows[0]?.change).toBe('newly_failing');
  const reader = await s.ws.proofBrief(s.sessionId, 'en', { readOnly: true, includeDetails: true });
  expect(reader.checksCompare.rows[0]?.change).toBe('newly_failing');
  expect(reader.details?.reports).toEqual([
    {
      verificationId: head.verificationId,
      durationMs: head.durationMs,
      output: expect.stringContaining('running unit'),
      report: head.sourceHead ? { sourceHead: head.sourceHead } : null,
    },
  ]);
  expect(reader.details?.reports[0]).not.toHaveProperty('argv');
});

it('keeps older workspace queues on one known revision without borrowing later checks', async () => {
  const s = await setup();
  const missing = (id: string) => ({ ...check(id, ''), argv: [`corral-missing-${id}`] });
  await s.register([missing('unit'), missing('lint')]);
  const first = await s.finishRun();
  await vi.waitFor(
    () => expect(s.queue()).toMatchObject([{ state: 'skipped' }, { state: 'skipped' }]),
    WAIT,
  );
  const reused = await s.finishRun();
  await s.bundle(reused);
  await s.register([missing('unit')]);
  const later = await s.finishRun();
  await vi.waitFor(
    () => expect(s.queue().at(-1)).toMatchObject({ run_id: later, state: 'skipped' }),
    WAIT,
  );
  const tree = s.queue()[0]?.tree;
  assert(tree);
  s.db.exec(
    'CREATE TEMP VIEW run_check_revisions AS SELECT * FROM main.run_check_revisions WHERE 0',
  );
  const commands = (runId: string) =>
    readCheckQueue(s.db, s.sessionId, runId, tree).map((item) => item.commandId);
  expect(commands(first)).toEqual(['unit', 'lint']);
  expect(commands(reused)).toEqual(['unit', 'lint']);
  expect(commands(later)).toEqual(['unit']);
});

it('does not inherit a skipped check after the list is cleared on the same tree', async () => {
  const s = await setup({ 'manual.cjs': 'process.exit(0)' }, true, {
    available: false,
    close: async () => {},
    query: async () => {
      throw new Error('structural scans unavailable');
    },
  });
  await s.register([
    { ...check('unit', ''), argv: ['corral-missing-unit'] },
    check('manual', 'manual.cjs'),
  ]);
  const { verificationId } = await s.ws.verify(s.sessionId, 'manual');
  await s.files.waitVerification(verificationId);
  const first = await s.finishRun();
  await vi.waitFor(async () => {
    expect((await s.bundle(first)).checkQueue).toMatchObject([
      { state: 'skipped', commandId: 'unit' },
    ]);
  }, LOW_PRIORITY);
  await s.register([]);
  const later = await s.finishRun();
  const result = await s.bundle(later);
  expect(result.changes).toMatchObject({ kind: 'snapshot', to: s.queue()[0]?.tree });
  expect(result.checks).toContainEqual(
    expect.objectContaining({ verificationId, matchesFinalTree: true }),
  );
  expect(result.checkQueue).toEqual([]);
});

it('pairs fixed structural checks without a registered command, survives reopen and never reuses the wrong head', async () => {
  const seen: string[][] = [];
  const s = await setup(
    { 'app.ts': 'debugger;\n', 'stable.ts': 'export const value=2;\n', '.env.ts': 'hidden' },
    true,
    {
      available: true,
      close: async () => {},
      async query(_binding, request, authorize) {
        authorize();
        seen.push(request.files.map((f) => f.path));
        const text = request.files.find((f) => f.path === 'app.ts')!.text;
        const items = [...text.matchAll(/debugger;/g)].map((match) => {
          const line = text.slice(0, match.index).split('\n').length - 1;
          return {
            file: 'app.ts',
            ruleId: 'no-debugger' as const,
            severity: 'error' as const,
            lang: 'typescript',
            message: 'Remove debugger.',
            range: {
              start: { line, column: 0 },
              end: { line, column: 9 },
              byteOffset: [match.index, match.index + 9] as [number, number],
            },
          };
        });
        return {
          id: 1,
          items,
          rules: ['no-debugger'],
          unsupported: [],
          truncated: false,
          summary: { files: request.files.length, errors: [], matches: items.length },
        };
      },
    },
  );
  const edited = '// moved\ndebugger;\ndebugger;\n';
  await s.finishRun({ 'app.ts': edited });
  const read = async () => (await s.ws.proofBrief(s.sessionId)).checksCompare;
  await vi.waitFor(
    async () =>
      expect((await read()).structural?.changes).toMatchObject({
        added: [{ line: 3 }],
        existing: [{ line: 2 }],
        resolved: [],
      }),
    WAIT,
  );
  expect(seen).toEqual([
    ['app.ts', 'stable.ts'],
    ['app.ts', 'stable.ts'],
  ]);
  expect(s.reports()).toHaveLength(0);
  const recorded = await read();
  expect(recorded).toMatchObject({
    rows: [],
    provenance: { kind: 'observed', sourceKind: 'structural_scan' },
  });
  expect(JSON.stringify(recorded)).not.toContain('debugger;');
  await s.reopen();
  expect(await read()).toEqual(recorded);
  writeFileSync(join(s.copy!, 'app.ts'), 'export const clean=1;');
  expect((await read()).structural).toBeUndefined();
});

it('does not return an empty terminal bundle while automatic checks are still being registered', async () => {
  const s = await setup({ 'check.cjs': "console.log('checked')\n" });
  await s.register([check('unit', 'check.cjs')]);
  const registration = new Gate();
  const original = s.files.automaticChecks.bind(s.files);
  vi.spyOn(s.files, 'automaticChecks').mockImplementation(async (id) => {
    await registration.wait();
    return original(id);
  });
  const barrier = vi.spyOn(BackgroundChecks.prototype, 'waitForQueue');
  try {
    const id = await s.finishRun({ 'one.txt': 'first' });
    const firstRead = s.bundle(id);
    await vi.waitFor(() => expect(barrier).toHaveBeenCalledWith(id), WAIT);
    expect(registration.waiting).toBe(1);
    registration.open();
    const bundle = await firstRead;
    // A very fast check may already be finished. Empty on both sides would stop the client.
    expect([...bundle.checkQueue, ...bundle.checks].map((record) => record.commandId)).toContain(
      'unit',
    );
  } finally {
    registration.open();
    barrier.mockRestore();
  }
});

it('keeps a later run’s check out of a delayed completion even if registration reuses it', async () => {
  const s = await setup({ 'check.cjs': 'process.exit(0)' });
  await s.register([check('unit', 'check.cjs')]);
  const registration = new Gate();
  const original = s.files.automaticChecks.bind(s.files);
  vi.spyOn(s.files, 'automaticChecks').mockImplementationOnce(async (id) => {
    await registration.wait();
    return original(id);
  });
  try {
    const first = await s.finishRun();
    await vi.waitFor(() => expect(registration.waiting).toBe(1), WAIT);
    const later = await s.finishRun();
    await vi.waitFor(
      () => expect(s.queue()).toMatchObject([{ run_id: later, state: 'done' }]),
      WAIT,
    );
    registration.open();
    const saved = await s.recordedProof(first);
    const [originalCheck, reused] = s.queue();
    expect(originalCheck?.verification_id).toEqual(expect.any(String));
    expect(reused).toMatchObject({
      run_id: first,
      verification_id: originalCheck?.verification_id,
    });
    expect(saved).toMatchObject({
      checksCompare: { rows: [{ head: { verdict: 'not_run' } }] },
      criteriaMatrix: { unlinkedChecks: [] },
    });
  } finally {
    registration.open();
  }
});

it('a run end leaves an automatic report on its end tree that never qualifies for the run end', async () => {
  const s = await setup({ 'check.cjs': "console.log('checked')\n" });
  await s.register([check('unit', 'check.cjs')]);
  const run = await s.finishRun({ 'one.txt': 'first' });
  await vi.waitFor(async () => expect((await s.bundle(run)).checks).toHaveLength(1), LOW_PRIORITY);
  const result = await s.bundle(run);
  assert(result.changes.kind === 'snapshot');
  expect(result.checks).toMatchObject([
    {
      commandId: 'unit',
      name: 'Unit',
      tree: result.changes.to,
      state: 'completed',
      verdict: 'pass',
      match: 'end_tree',
      matchesFinalTree: true,
      qualifiesForRunEnd: false,
    },
  ]);
  expect(result.checkQueue).toEqual([]);
  const report = s.db
    .prepare<[string], { owner: string }>(
      "SELECT json_extract(report_json,'$.owner') owner FROM verifications WHERE id=?",
    )
    .get(result.checks[0]!.verificationId);
  expect(JSON.parse(report!.owner)).toEqual({ kind: 'background', runId: run });
  expect(s.queue()).toMatchObject([
    {
      session_id: s.sessionId,
      run_id: run,
      tree: result.changes.to,
      command_id: 'unit',
      state: 'done',
      verification_id: result.checks[0]!.verificationId,
      attempts: 0,
    },
  ]);
  expect(await s.ws.verifications(s.sessionId)).toMatchObject([
    { verificationId: result.checks[0]!.verificationId, state: 'passed' },
  ]);
});

it.each([
  { onBase: 'pass', change: 'newly_failing' },
  { onBase: 'fail', change: 'unchanged' },
])(
  'compares a failed end check with a $onBase on Base, only once per fingerprint',
  async ({ onBase, change }) => {
    const s = await setup({
      'check.cjs': `process.exit(require('node:fs').existsSync('bad') || ${onBase === 'fail'} ? 1 : 0)`,
    });
    await s.register([check('unit', 'check.cjs')]);
    const first = await s.finishRun({ bad: 'first' });
    await vi.waitFor(
      () => expect(s.queue()).toMatchObject([{ state: 'done' }, { state: 'done' }]),
      WAIT,
    );
    const result = await s.bundle(first);
    assert(result.changes.kind === 'snapshot');
    const [head, base] = s.queue();
    expect(base!.tree).toBe(result.changes.from);
    expect(head!.tree).toBe(result.changes.to);
    expect(result.checks).toMatchObject([
      { verificationId: head!.verification_id, verdict: 'fail' },
    ]);
    expect(result.checkQueue).toEqual([]);
    expect((await s.ws.proofBrief(s.sessionId)).checksCompare.rows).toMatchObject([
      {
        commandId: 'unit',
        head: { verdict: 'fail', provenance: { sourceId: head!.verification_id } },
        base: { verdict: onBase, provenance: { sourceId: base!.verification_id } },
        change,
      },
    ]);
    expect((await s.ws.sessionEvidence('default'))[0]?.check?.verdict).toBe('fail');
    expect(await s.ws.inbox('default')).toEqual([]);

    const second = await s.finishRun({ bad: 'second' });
    await vi.waitFor(
      () =>
        expect(s.queue().find((q) => q.tree === base!.tree)).toMatchObject({
          run_id: second,
          state: 'done',
          verification_id: base!.verification_id,
          tree: base!.tree,
        }),
      LOW_PRIORITY,
    );
    expect(s.reports()).toHaveLength(3);

    rmSync(join(s.copy!, 'bad'));
    const third = await s.finishRun();
    await vi.waitFor(
      async () => expect((await s.bundle(third)).checks).toHaveLength(1),
      LOW_PRIORITY,
    );
    expect((await s.bundle(third)).checks[0]?.verificationId).not.toBe(base!.verification_id);
    expect(s.reports()).toHaveLength(4);
  },
);

const heldCheck = (root: string) =>
  [
    "const fs = require('node:fs');",
    'fs.writeFileSync(' + JSON.stringify(join(root, 'held')) + ", '');",
    'setInterval(() => { if (fs.existsSync(' +
      JSON.stringify(join(root, 'release')) +
      ')) process.exit(0); }, 25);',
  ].join('\n');

it('shows a pending replacement instead of a previous failure in assistant status', async () => {
  const s = await setup((root) => ({ 'fail.cjs': 'process.exit(1)', 'hold.cjs': heldCheck(root) }));
  await s.register([check('unit', 'fail.cjs')]);
  const first = await s.finishRun();
  await vi.waitFor(async () => {
    expect((await s.bundle(first)).verdict?.checks).toMatchObject({ kind: 'evaluated', passed: 0 });
  }, LOW_PRIORITY);
  await s.register([check('unit', 'hold.cjs')]);
  const later = await s.finishRun();
  try {
    await vi.waitFor(() => expect(existsSync(join(s.root, 'held'))).toBe(true), LOW_PRIORITY);
    expect((await s.bundle(later)).verdict?.checks).toMatchObject({
      kind: 'running',
      completed: 0,
    });
    const row = readWorkspaceStatus(s.db, stamp).finished.rows.find((item) => item.runId === later);
    expect(row?.result?.checks).toBe('waiting');
  } finally {
    writeFileSync(join(s.root, 'release'), '');
  }
});

it('keeps a running check alive when another project starts a Run with its own command and check', async () => {
  const s = await setup((root) => ({
    'fast.cjs': "console.log('fast')\n",
    'hold.cjs': heldCheck(root),
  }));
  await s.register([check('fast', 'fast.cjs'), check('hold', 'hold.cjs')]);
  const row = (id: string) => s.queue().find((entry) => entry.command_id === id);
  const other = await s.repo.createProject({ name: 'Elsewhere' });
  assert(other.ok);
  const second = join(s.root, 'second');
  repository(second, {});
  await s.ws.bind(other.project.projectId, second);
  await s.ws.configure(other.project.projectId, {
    ...checkVersion(await s.ws.binding(other.project.projectId)),
    verifyCommands: [
      { id: 'quick', name: 'Quick', argv: [process.execPath, '--version'], timeoutMs: 30_000 },
    ],
  });
  const elsewhere = await s.session(other.project.projectId);

  const first = await s.finishRun();
  await vi.waitFor(() => {
    expect(existsSync(join(s.root, 'held'))).toBe(true);
    expect(row('fast')).toMatchObject({ state: 'done' });
  }, LOW_PRIORITY);
  const attempt = s.reports().find((report) => report.command_id === 'hold');
  expect(attempt).toMatchObject({ state: 'running', owner: 'background' });
  expect(row('hold')).toMatchObject({
    run_id: first,
    state: 'running',
    verification_id: attempt!.id,
  });

  const entered = new Gate();
  const release = new Gate();
  cleanups.push(() => release.open());
  const run = await s.start(async () => {
    entered.open();
    await release.wait();
  }, elsewhere.sessionId);
  await entered.wait();
  expect(row('hold')).toMatchObject({
    state: 'running',
    attempts: 0,
    verification_id: attempt!.id,
  });
  expect((await s.bundle(first)).checkQueue).toEqual([
    { commandId: 'hold', name: 'Hold', state: 'running', reason: null, attempts: 0 },
  ]);
  expect(await s.ws.verifications(s.sessionId)).toContainEqual(
    expect.objectContaining({ verificationId: attempt!.id, state: 'running' }),
  );
  const executionId = Object.keys(s.server.coordinator.getSnapshot(run).projection.executions)[0];
  assert(executionId);
  const command = {
    runId: run,
    executionId,
    attemptNo: 1,
    effectId: 'agent_command',
    request: { command: 'printf ran' },
  };
  const ran = await s.files.runCommand(
    command,
    await s.files.planCommand(command, live),
    null,
    live,
  );
  expect(ran.exitCode).toBe(0);
  const config = s.files.projectTools.latest(other.project.projectId);
  assert(config);
  const agentCheck = {
    runId: run,
    executionId,
    attemptNo: 1,
    effectId: 'agent_check',
    selection: {
      projectId: other.project.projectId,
      revision: config.revision,
      hash: config.hash,
      checkIds: ['quick'],
      lspServerIds: [],
    },
    commandId: 'quick',
  };
  expect(
    await s.files.runCheck(agentCheck, await s.files.planCheck(agentCheck, live), null, live),
  ).toMatchObject({ state: 'completed', verdict: 'pass' });

  writeFileSync(join(s.root, 'release'), '');
  await vi.waitFor(
    () =>
      expect(row('hold')).toMatchObject({
        state: 'done',
        attempts: 0,
        verification_id: attempt!.id,
      }),
    LOW_PRIORITY,
  );
  release.open();
  await s.ended(run, elsewhere.sessionId);
  expect((await s.bundle(first)).checks).toMatchObject([
    { commandId: 'fast', verdict: 'pass', match: 'end_tree' },
    { verificationId: attempt!.id, verdict: 'pass', match: 'end_tree' },
  ]);
  const listed = (await s.ws.verifications(s.sessionId)).map((view) => view.verificationId);
  expect(listed.sort()).toEqual([row('fast')!.verification_id, attempt!.id].sort());
});

it('runs one automatic check at a time while a Run is live and advances without waiting for it to end', async () => {
  const s = await setup((root) => ({
    'hold.cjs': heldCheck(root),
    'check.cjs': "console.log('checked')\n",
  }));
  await s.register([check('hold', 'hold.cjs'), check('unit', 'check.cjs')]);
  const busy = await s.session('default');
  const entered = new Gate();
  const release = new Gate();
  cleanups.push(() => release.open());
  const held = await s.start(async () => {
    entered.open();
    await release.wait();
  }, busy.sessionId);
  await entered.wait();
  const run = await s.ended(await s.start(() => writeFileSync(join(s.copy!, 'one.txt'), 'first')));
  await vi.waitFor(() => expect(existsSync(join(s.root, 'held'))).toBe(true), WAIT);
  expect((await s.bundle(run)).checkQueue).toEqual([
    { commandId: 'hold', name: 'Hold', state: 'running', reason: null, attempts: 0 },
    { commandId: 'unit', name: 'Unit', state: 'waiting', reason: 'run_live', attempts: 0 },
  ]);
  expect(s.reports()).toHaveLength(1);
  writeFileSync(join(s.root, 'release'), '');
  await vi.waitFor(
    async () =>
      expect((await s.bundle(run)).checks).toMatchObject([
        { verdict: 'pass' },
        { verdict: 'pass' },
      ]),
    LOW_PRIORITY,
  );
  expect((await s.bundle(run)).checkQueue).toEqual([]);
  release.open();
  await s.ended(held, busy.sessionId);
});

it('skips an automatic check whose repository entry the run changed, starts no process and asks no one', async () => {
  const s = await setup({ 'check.cjs': "console.log('checked')\n" });
  await s.register([check('unit', 'check.cjs')]);
  const run = await s.finishRun({ 'check.cjs': "console.log('rewritten by the run')\n" });
  await vi.waitFor(
    async () =>
      expect((await s.bundle(run)).checkQueue).toEqual([
        {
          commandId: 'unit',
          name: 'Unit',
          state: 'skipped',
          reason: 'untrusted_content',
          attempts: 0,
        },
      ]),
    WAIT,
  );
  expect(s.reports()).toEqual([]);
  expect((await s.bundle(run)).checks).toEqual([]);
  expect(s.server.coordinator.getSnapshot(run).projection.status).toBe('succeeded');
  expect(await s.ws.inbox('default')).toEqual([]);
  const records = s.db
    .prepare<[], { outcome: string }>(
      "SELECT json_extract(evidence_json,'$.outcome') outcome FROM registered_launch_records",
    )
    .all();
  expect(records).toEqual([{ outcome: 'skipped' }]);
});

it('uses the agent’s finished check on the same tree instead of running the check again', async () => {
  const s = await setup({ 'check.cjs': "console.log('checked')\n" });
  await s.register([check('unit', 'check.cjs')]);
  const project = s.files.sharedConfig.projectScope('default');
  assert(project);
  s.files.sharedConfig.trustScope(project, s.files.sharedConfig.view(project).diskHash!);
  const entered = new Gate();
  const release = new Gate();
  cleanups.push(() => release.open());
  const run = await s.start(async () => {
    writeFileSync(join(s.copy!, 'one.txt'), 'first');
    entered.open();
    await release.wait();
  });
  await entered.wait();
  const executionId = Object.keys(s.server.coordinator.getSnapshot(run).projection.executions)[0];
  const config = s.files.projectTools.latest('default');
  assert(executionId && config);
  const agentCheck = {
    runId: run,
    executionId,
    attemptNo: 1,
    effectId: 'agent_check',
    selection: {
      projectId: 'default',
      revision: config.revision,
      hash: config.hash,
      checkIds: ['unit'],
      lspServerIds: [],
    },
    commandId: 'unit',
  };
  const report = await s.files.runCheck(
    agentCheck,
    await s.files.planCheck(agentCheck, live),
    null,
    live,
  );
  expect(report).toMatchObject({ state: 'completed', verdict: 'pass' });
  release.open();
  await s.ended(run);
  await vi.waitFor(
    () =>
      expect(s.queue()).toMatchObject([
        { state: 'done', verification_id: report.verificationId, attempts: 0 },
      ]),
    WAIT,
  );
  expect(s.reports()).toMatchObject([{ id: report.verificationId, owner: 'execution' }]);
  const result = await s.bundle(run);
  expect(result.checks).toMatchObject([{ verificationId: report.verificationId, match: 'run' }]);
  expect(result.checkQueue).toEqual([]);
});

it('ends a run with the status, end time and events of a run that has no automatic check', async () => {
  const facts = async (checked: boolean) => {
    const s = await setup({ 'check.cjs': "console.log('checked')\n" });
    if (checked) await s.register([check('unit', 'check.cjs')]);
    const run = await s.finishRun({ 'one.txt': 'first' });
    if (checked)
      await vi.waitFor(
        async () => expect((await s.bundle(run)).checks).toHaveLength(1),
        LOW_PRIORITY,
      );
    const { status, endedAt, lastSeq } = s.server.coordinator.getSnapshot(run).projection;
    const events = s.db
      .prepare<[string], { n: number }>('SELECT COUNT(*) n FROM run_events WHERE run_id=?')
      .get(run);
    return { status, endedAt, lastSeq, events: events?.n };
  };
  const checked = await facts(true);
  expect(checked.status).toBe('succeeded');
  expect(checked.endedAt).toEqual(expect.any(String));
  expect(checked).toEqual(await facts(false));
});

it('admits one direct snapshot per operation, reconciles retries after restart and never captures on GET', async () => {
  const s = await setup({}, false);
  const checkDef = check('unit', '--version');
  const binding = await s.register([checkDef]);
  const url = s.server.url + '/api/v1/sessions/' + s.sessionId + '/snapshot-verifications';
  expect((await fetch(url)).status).toBe(401);
  const response = await s.read(url);
  expect(response.status).toBe(200);
  const { target, records } = await response.json();
  expect(records).toEqual([]);
  expect(target).toEqual({
    bindingId: binding.bindingId,
    checksRevision: binding.checksRevision,
    identity: s.files.grantTargetIdentity(s.sessionId),
  });
  const intent = {
    operationId: 'once',
    commandId: 'unit',
    ...checkVersion(target),
    expectedIdentity: target.identity,
  };
  const submit = (change = {}) =>
    s.ws.startSnapshotVerification(s.sessionId, { ...intent, ...change });
  const [first, retry] = await Promise.all([submit(), submit()]);
  expect(retry).toEqual(first);
  const report = await s.files.waitVerification(first.verificationId);
  expect(report).toMatchObject({
    verdict: 'pass',
    owner: { kind: 'direct_snapshot', operationId: 'once' },
  });
  expect(s.reports()).toHaveLength(1);
  expect(s.queue()).toEqual([]);
  expect(s.db.prepare('SELECT * FROM result_check_targets').all()).toEqual([]);
  expect(s.db.prepare('SELECT * FROM registered_launch_records').all()).toEqual([]);
  await s.register([{ ...checkDef, name: 'Renamed' }]);
  await s.reopen();
  expect(await submit()).toEqual(first);
  for (const change of [
    { commandId: 'other' },
    { expectedChecksRevision: 0 },
    { expectedBindingId: 'changed' },
    { expectedIdentity: '0'.repeat(64) },
  ])
    await expect(submit(change)).rejects.toMatchObject({
      status: 409,
      code: 'IDEMPOTENCY_CONFLICT',
    });
  await expect(submit({ operationId: 'new' })).rejects.toMatchObject({
    status: 409,
    code: 'REVISION_CONFLICT',
  });
  const listing = await s.ws.snapshotVerifications(s.sessionId);
  expect(listing.records).toMatchObject([
    {
      ...first,
      commandId: 'unit',
      name: 'Unit',
      tree: report.tree,
      report,
      output: report.output.text,
      configChanged: true,
    },
  ]);
  expect(listing.records[0]).not.toHaveProperty('stale');
  expect(s.reports()).toHaveLength(1);
});

it('cancels a direct snapshot only from its owning session and recovers interrupted records without relaunch', async () => {
  const s = await setup({ 'unit.cjs': 'setInterval(()=>{},1000)' }, false);
  const other = await s.session('default');
  const binding = await s.register([check('unit', 'unit.cjs')]);
  const intent = {
    operationId: 'first',
    commandId: 'unit',
    ...checkVersion(binding),
    expectedIdentity: s.files.grantTargetIdentity(s.sessionId)!,
  };
  const start = () => s.ws.startSnapshotVerification(s.sessionId, intent);
  await expect(start()).rejects.toMatchObject({ status: 403, code: 'REPOSITORY_TRUST_REQUIRED' });
  const scope = await s.files.reviewTarget(s.sessionId);
  s.files.sharedConfig.trustScope(scope, s.files.sharedConfig.view(scope).diskHash!);
  const { verificationId } = await start();
  await vi.waitFor(
    async () =>
      expect((await s.ws.snapshotVerifications(s.sessionId)).records[0]?.report.state).toBe(
        'running',
      ),
    WAIT,
  );
  expect((await s.ws.snapshotVerifications(other.sessionId)).records).toEqual([]);
  await expect(s.ws.cancelVerification(other.sessionId, verificationId)).rejects.toMatchObject({
    status: 404,
  });
  await s.ws.cancelVerification(s.sessionId, verificationId);
  expect(await s.files.waitVerification(verificationId)).toMatchObject({
    state: 'cancelled',
    verdict: 'not_evaluated',
    cleanupConfirmed: true,
  });
  await s.reopen(() => {
    s.db
      .prepare(
        `UPDATE verifications SET state='running',ended_at=NULL,report_json=json_set(report_json,'$.state','running','$.endedAt',NULL) WHERE id=?`,
      )
      .run(verificationId);
    s.db
      .prepare(
        "INSERT INTO workspace_access VALUES ('user','@snapshot/interrupted',?,?,1,1,'active',NULL)",
      )
      .run(s.sessionId, s.original);
  });
  expect(await start()).toEqual({ verificationId });
  expect((await s.ws.snapshotVerifications(s.sessionId)).records).toMatchObject([
    {
      report: {
        state: 'error',
        verdict: 'inconclusive',
        cleanupConfirmed: false,
        reason: 'cleanup_unconfirmed',
      },
    },
  ]);
  expect(
    s.db.prepare("SELECT 1 FROM workspace_access WHERE owner_id='@snapshot/interrupted'").get(),
  ).toBeUndefined();
  expect(await s.ws.verifications(s.sessionId)).toEqual([]);
});

it('uses the approved direct snapshot for frozen installation and rejects revoked approval after preparation', async () => {
  const s = await setup(
    { ...workspaceFiles, 'unit.cjs': "console.log(require('fixture-local'))" },
    false,
  );
  const binding = await s.register([{ ...check('unit', 'unit.cjs'), preparation: 'pnpm_frozen' }]);
  const scope = await s.files.reviewTarget(s.sessionId);
  s.files.sharedConfig.trustScope(scope, s.files.sharedConfig.view(scope).diskHash!);
  const start = (operationId: string) =>
    s.ws.startSnapshotVerification(s.sessionId, {
      operationId,
      commandId: 'unit',
      ...checkVersion(binding),
      expectedIdentity: s.files.grantTargetIdentity(s.sessionId)!,
    });
  const first = await start('first');
  expect(await s.files.waitVerification(first.verificationId)).toMatchObject({
    verdict: 'pass',
    preparation: { state: 'succeeded' },
    output: { text: 'loaded\n' },
    cleanupConfirmed: true,
  });
  expect(existsSync(join(s.original, 'node_modules'))).toBe(false);
  const second = await start('second');
  await vi.waitFor(
    async () =>
      expect(
        (await s.ws.snapshotVerifications(s.sessionId)).records[0]?.report.preparation?.state,
      ).toBe('running'),
    { timeout: 10000, interval: 10 },
  );
  s.files.sharedConfig.revoke('default');
  expect(await s.files.waitVerification(second.verificationId)).toMatchObject({
    state: 'error',
    verdict: 'inconclusive',
    cleanupConfirmed: true,
    output: { text: '' },
  });
});

it('never reuses a direct snapshot before ranking worktree checks of the same tree and fingerprint', async () => {
  const s = await setup();
  await s.register([check('unit', '--version')]);
  const { verificationId } = await s.ws.verify(s.sessionId, 'unit');
  const manual = await s.files.waitVerification(verificationId);
  expect(manual.verdict).toBe('pass');
  s.db
    .prepare(
      `UPDATE verifications SET report_json=json_set(report_json,'$.owner',json(?)) WHERE id=?`,
    )
    .run(
      JSON.stringify({
        kind: 'direct_snapshot',
        sessionId: s.sessionId,
        operationId: 'once',
        bindingId: 'binding',
        identity: 'a'.repeat(64),
        capturedAt: stamp,
      }),
      verificationId,
    );
  const run = await s.finishRun();
  await vi.waitFor(
    () => expect(s.queue()).toMatchObject([{ state: 'done', tree: manual.tree }]),
    LOW_PRIORITY,
  );
  const actual = s.queue()[0]!.verification_id!;
  expect(actual).not.toBe(verificationId);
  expect(await s.files.waitVerification(actual)).toMatchObject({
    fingerprint: manual.fingerprint,
    owner: { kind: 'background', runId: run },
  });
  expect((await s.bundle(run)).checks.map((c) => c.verificationId)).toEqual([actual]);
});

it('records a run in the linked folder as skipped for direct mode and starts no process', async () => {
  const s = await setup({ 'check.cjs': "console.log('checked')\n" }, false);
  await s.register([check('unit', 'check.cjs')]);
  const run = await s.finishRun({ 'one.txt': 'first' });
  await vi.waitFor(
    async () =>
      expect((await s.bundle(run)).checkQueue).toEqual([
        { commandId: 'unit', name: 'Unit', state: 'skipped', reason: 'direct_mode', attempts: 0 },
      ]),
    WAIT,
  );
  const item = readWorkspaceStatus(s.db, stamp).finished.rows.find((row) => row.runId === run);
  expect(item?.result?.checks).toBe('partial');
  expect(s.reports()).toEqual([]);
});

it('after a restart a check that was running waits again, runs, and the interrupted attempt is not a result', async () => {
  const s = await setup({ 'check.cjs': "console.log('checked')\n" });
  await s.register([check('unit', 'check.cjs')]);
  const run = await s.finishRun({ 'one.txt': 'first' });
  await vi.waitFor(() => expect(s.queue()).toMatchObject([{ state: 'done' }]), LOW_PRIORITY);
  const [done] = s.reports();
  await s.reopen(() => {
    s.db
      .prepare(
        "UPDATE verifications SET state='running',ended_at=NULL,report_json=json_set(report_json,'$.state','running','$.verdict','not_evaluated','$.endedAt',NULL) WHERE id=?",
      )
      .run(done!.id);
    s.db.prepare("UPDATE background_checks SET state='running'").run();
  });
  await vi.waitFor(
    () => expect(s.queue()).toMatchObject([{ state: 'done', attempts: 1 }]),
    LOW_PRIORITY,
  );
  const [row] = s.queue();
  expect(row!.verification_id).not.toBe(done!.id);
  expect((await s.bundle(run)).checks).toMatchObject([
    { verificationId: row!.verification_id, verdict: 'pass' },
  ]);
  expect((await s.ws.verifications(s.sessionId)).map((view) => view.verificationId)).toEqual([
    row!.verification_id,
  ]);
});

it('closing for an update stops a running automatic check and leaves it waiting', async () => {
  const s = await setup({ 'wait.cjs': 'setInterval(() => {}, 1000);\n' });
  await s.register([check('wait', 'wait.cjs')]);
  await s.finishRun({ 'one.txt': 'first' });
  await vi.waitFor(() => expect(s.queue()).toMatchObject([{ state: 'running' }]), WAIT);
  await vi.waitFor(async () => expect(await s.server.closeIfIdle()).toBe(true), LOW_PRIORITY);
  expect(s.queue()).toMatchObject([{ state: 'waiting', verification_id: null }]);
  expect(s.queue()[0]!.attempts).toBeGreaterThanOrEqual(1);
});

it('preempts a structural scan for a foreground run and discards its late reply', async () => {
  const entered = new Gate();
  const interrupted = new Gate();
  let calls = 0;
  const s = await setup({ 'app.ts': 'export const ready=true;\n' }, true, {
    available: true,
    close: async () => {},
    async query(_binding, request, authorize, signal) {
      authorize();
      calls++;
      const first = calls === 1;
      if (first) {
        entered.open();
        signal!.addEventListener('abort', () => interrupted.open(), { once: true });
        await interrupted.wait();
      }
      return {
        id: calls,
        items: [],
        rules: ['no-debugger'],
        unsupported: [],
        truncated: first,
        summary: { files: request.files.length, errors: [], matches: 0 },
      };
    },
  });
  await s.finishRun();
  await entered.wait();
  const release = new Gate();
  const foreground = await s.start(() => release.wait());
  try {
    await interrupted.wait();
    await vi.waitFor(
      () =>
        expect(s.db.prepare('SELECT state,attempt FROM structural_scans').get()).toEqual({
          state: 'waiting',
          attempt: 1,
        }),
      WAIT,
    );
    expect(calls).toBe(1);
  } finally {
    release.open();
  }
  await s.ended(foreground);
  await vi.waitFor(
    () =>
      expect(s.db.prepare('SELECT state,attempt FROM structural_scans').all()).toEqual([
        { state: 'done', attempt: 1 },
      ]),
    WAIT,
  );
  expect((await s.ws.proofBrief(s.sessionId)).checksCompare.structural?.head.verdict).toBe('pass');
  expect(calls).toBe(3);
}, 30000);

it('refuses a missing installer before a manual dispatch and reconciles a successful retry once', async () => {
  const s = await setup(workspaceFiles);
  const prepared = { ...check('unit', '--version'), preparation: 'pnpm_frozen' as const };
  await s.register([prepared]);
  for (const file of ['package.json', 'pnpm-lock.yaml'] as const)
    writeFileSync(
      join(s.copy!, file),
      workspaceFiles[file].replaceAll(packageManager.slice('pnpm@'.length), '12.9999.9999'),
    );
  await expect(s.ws.verify(s.sessionId, 'unit', 'request')).rejects.toMatchObject({
    code: 'CAPABILITY_DENIED',
    reason: 'runtime_unavailable',
  });
  expect(s.reports()).toEqual([]);
  writeWorkspace(s.copy!);
  const first = await s.ws.verify(s.sessionId, 'unit', 'request');
  expect(await s.ws.verify(s.sessionId, 'unit', 'request')).toEqual(first);
  const report = await s.files.waitVerification(first.verificationId);
  expect(report).toMatchObject({ verdict: 'pass', preparation: { state: 'succeeded' } });
  expect(s.reports()).toHaveLength(1);
  await expect(s.ws.preparationOutput(s.sessionId, 'missing')).rejects.toMatchObject({
    status: 404,
  });
});

it('keeps frozen setup failures as reports and private output only for the owning session until restart', async () => {
  const s = await setup();
  const prepared = { ...check('unit', 'test.cjs'), preparation: 'pnpm_frozen' as const };
  const plain = { ...check('version', '--version') };
  for (const path of [s.original, s.copy!]) {
    writeWorkspace(path);
    writeFileSync(join(path, 'test.cjs'), "console.log('must not run')");
    writeFileSync(
      join(path, 'pnpm-lock.yaml'),
      workspaceFiles['pnpm-lock.yaml'].replace('workspace:*', 'workspace:^'),
    );
    execFileSync('git', ['add', '.'], { cwd: path });
  }
  await s.register([plain, prepared]);
  const saved = await s.register([prepared, plain]);
  expect(saved.verifyCommands).toEqual([prepared, plain]);
  const run = await s.finishRun();
  await vi.waitFor(
    () => expect(s.queue().filter((row) => row.state === 'done')).toHaveLength(2),
    LOW_PRIORITY,
  );
  const id = s.queue().find((row) => row.command_id === 'unit')!.verification_id!;
  const report = await s.files.waitVerification(id);
  expect(report).toMatchObject({
    state: 'error',
    reason: 'setup_failed',
    preparation: { state: 'failed' },
    output: { bytes: 0, text: '' },
  });
  const path = (session: string) =>
    s.server.url + '/api/v1/sessions/' + session + '/verifications/' + id + '/preparation-output';
  expect((await fetch(path(s.sessionId))).status).toBe(401);
  const response = await s.read(path(s.sessionId));
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  const diagnostics = await s.ws.preparationOutput(s.sessionId, id);
  expect(diagnostics).toMatchObject({
    available: true,
    text: expect.stringContaining('ERR_PNPM'),
    truncated: false,
  });
  expect((await s.read(path((await s.session('default')).sessionId))).status).toBe(404);
  expect(
    await s.ws.preparationOutput(
      s.sessionId,
      s.queue().find((row) => row.command_id === 'version')!.verification_id!,
    ),
  ).toEqual({ available: false });
  const stored = s.db
    .prepare('SELECT output_tail,report_json FROM verifications WHERE id=?')
    .get(id);
  expect(
    JSON.stringify([stored, await s.bundle(run), await s.ws.verifications(s.sessionId)]),
  ).not.toMatch(/ERR_PNPM|must not run/);
  await s.reopen(() => {
    s.db
      .prepare(
        "UPDATE verifications SET state='running',ended_at=NULL,report_json=json_set(report_json,'$.state','running','$.preparation.state','running') WHERE id=?",
      )
      .run(id);
  });
  expect(await s.ws.preparationOutput(s.sessionId, id)).toEqual({ available: false });
  expect(
    (await s.ws.verifications(s.sessionId)).find((v) => v.verificationId === id)?.report,
  ).toMatchObject({ state: 'error', preparation: { state: 'failed' }, cleanupConfirmed: false });
});

it('checks pinned dependencies after the session moves and cannot borrow Head review for a distinct Base', async () => {
  const s = await setup({
    ...workspaceFiles,
    'check.cjs': "process.exit(require('fixture-local')==='loaded'?0:1)",
  });
  const runId = await s.finishRun();
  const base = await s.files.currentTree(s.sessionId);
  assert(base);
  await s.register([{ ...check('unit', 'check.cjs'), preparation: 'pnpm_frozen' }]);
  const revision = s.files.projectTools.latest('default')!.revision;
  const version = workspaceFiles['pnpm-lock.yaml'] + '# head\n';
  for (const root of [s.original, s.copy!]) writeFileSync(join(root, 'pnpm-lock.yaml'), version);
  const tree = await s.files.currentTree(s.sessionId);
  assert(tree);
  const scope = s.files.sharedConfig.projectScope('default')!;
  s.files.sharedConfig.trustScope(scope, s.files.sharedConfig.view(scope).diskHash!);
  const entry = {
    runId,
    id: 'planned',
    attempt: 0,
    sessionId: s.sessionId,
    tree,
    commandId: 'unit',
    baseFor: null,
    revision,
  };
  writeFileSync(join(s.copy!, 'pnpm-lock.yaml'), 'invalid live input');
  const plan = await s.files.planBackgroundCheck(entry);
  expect(plan).toHaveProperty('start');
  assert('start' in plan);
  const head = plan.start();
  const complete = await head.completion;
  expect(complete).toMatchObject({
    skip: null,
    report: { tree, verdict: 'pass', preparation: { state: 'succeeded' } },
  });
  const baseline = { ...entry, id: 'baseline', baseFor: head.id, tree: base };
  expect(await s.files.planBackgroundCheck(baseline)).toEqual({ skip: 'untrusted_content' });
  writeFileSync(join(s.copy!, 'pnpm-lock.yaml'), version);
  const review = await s.files.sessionReview(s.sessionId);
  expect(review.entries!['check-base:unit']?.digest).not.toBe(
    review.entries!['check:unit']?.digest,
  );
  await s.files.sessionReview(s.sessionId, { expectedHash: review.diskHash! });
  const approved = await s.files.planBackgroundCheck({ ...baseline, attempt: 1 });
  assert('start' in approved);
  const compared = await approved.start().completion;
  expect(compared).toMatchObject({
    skip: null,
    report: {
      tree: base,
      verdict: 'pass',
      preparation: { state: 'succeeded' },
      comparisonFingerprint: complete.report!.comparisonFingerprint,
    },
  });
  expect(compared.report?.preparation?.inputDigest).not.toBe(
    complete.report?.preparation?.inputDigest,
  );
  expect(compared.report?.fingerprint).not.toBe(complete.report?.fingerprint);
  expect(await s.files.planBackgroundCheck({ ...entry, attempt: 1 })).toMatchObject({
    reuse: head.id,
  });
});

it('reports a structured preparation refusal before dispatch on unsupported frozen inputs', async () => {
  const s = await setup({ 'package.json': '{"packageManager":"npm@11.0.0"}' });
  await s.register([{ ...check('unit', '--version'), preparation: 'pnpm_frozen' }]);
  await expect(s.ws.verify(s.sessionId, 'unit', 'request')).rejects.toMatchObject({
    code: 'CAPABILITY_DENIED',
    reason: 'preparation_inputs_unsupported',
  });
  expect(s.reports()).toEqual([]);
});
