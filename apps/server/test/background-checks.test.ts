import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { RestCorralRepository, WorkspacesApi } from '@corral/client';
import type { AgentHost, RegisteredCheck, RunResultBundle } from '@corral/contracts';
import { publicProof } from '@corral/core';
import { openDatabase } from '@corral/storage-sqlite';
import { FakeClock, Gate, ScriptedAgentAdapter, SequentialIdFactory } from '@corral/testkit';
import { PNG } from 'pngjs';
import { afterEach, expect, it, vi } from 'vitest';
import { readCheckQueue } from '../src/background-checks/queue-read.ts';
import { BackgroundChecks } from '../src/background-checks/scheduler.ts';
import { WorkspaceService } from '../src/files/service.ts';
import {
  createDesktopProofCaptureChannel,
  type DesktopProofCapture,
  prepareDesktopCommandPath,
  startCorralServer,
} from '../src/index.ts';
import { PreviewService } from '../src/preview/service.ts';
import { SessionControl } from '../src/preview/session-control.ts';
import { PreviewToolsBroker } from '../src/preview/tools.ts';
import { CommandRuntime } from '../src/processes/runtime.ts';
import { hashValue } from '../src/repo-config/content.ts';
import { FAKE_PROFILES, fakeOpenAI, fauxAssistantMessage, fauxToolCall } from '../src/testing.ts';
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

function repository(directory: string, files: Record<string, string | Buffer>) {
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
  files: Record<string, string | Buffer> | ((root: string) => Record<string, string>) = {},
  worktree = true,
  code?: ConstructorParameters<typeof WorkspaceService>[0]['code'],
  desktopProofCapture?: DesktopProofCapture,
  model?: ReturnType<typeof fakeOpenAI>,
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
  const ids = new SequentialIdFactory();
  const open = () =>
    startCorralServer({
      workspace,
      worktreeRoot: copies,
      desktopProofCapture,
      proofAuthDirectory: join(root, 'proof-auth'),
      ...(code ? { code } : {}),
      bootstrapToken: token,
      port: 0,
      clock: new FakeClock(stamp),
      ids,
      agents: agents(),
      ...(model ? { live: { ...model.live, defaultProfiles: async () => FAKE_PROFILES } } : {}),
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
        mode: model ? 'live' : 'mock',
        permissionMode: 'auto',
      }),
    });
    expect(response.status).toBe(201);
    return ((await response.json()) as { runId: string }).runId;
  };
  const ended = async (runId: string, sessionId = first.sessionId) => {
    await vi.waitFor(
      () => expect(server.coordinator.getSnapshot(runId).projection.status).toBe('succeeded'),
      { ...WAIT, timeout: 20_000 },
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
    edits: Record<string, string | Buffer> = {},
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
    read: (url: string, init?: RequestInit) => call(url, init),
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

it('refuses automatic preview dispatch without a live approved run even for an ordinary command', async () => {
  const s = await setup();
  const config = s.files.sharedConfig;
  const scope = config.sessionScope(s.sessionId);
  const options = {
    automatic: true,
    tree: scope.baseTree,
    sideTree: scope.baseTree,
    readTree: true,
    owner: { operationId: 'orphan' },
    autoCapture: {
      runId: 'orphan',
      revision: 1,
      approvalRef: 'orphan',
      authenticated: false as const,
      digest: 'a'.repeat(64),
    },
  };
  for (const state of ['ask', 'declined', 'off']) {
    s.db
      .prepare(
        'INSERT OR REPLACE INTO project_auto_capture(project_id,state,revision,updated_at) VALUES(?,?,1,?)',
      )
      .run('default', state, stamp);
    expect(() => config.execution(scope, 'scenario', 'demo', {}, 'vite', options)).toThrow();
  }
});

const previewFiles = {
  'package.json': JSON.stringify({ scripts: { dev: 'node app.cjs' } }),
  'app.cjs': `require('node:http').createServer((req,res)=>res.setHeader('content-type','text/html').end('<script>document.write(new Date().toISOString())</script>')).listen(+process.env.PORT,process.env.HOST)`,
  'Page.tsx': 'before',
};
it('offers only the latest visual run, rejects stale approvals and suppresses declined or disabled previews', async () => {
  const s = await setup(previewFiles);
  const status = () => s.ws.projectAutoCapture!('default');
  const first = await s.finishRun({ 'Page.tsx': 'one' });
  const offer = await vi.waitUntil(async () => (await status()).currentOffer, WAIT);
  expect(offer).toMatchObject({
    sessionId: s.sessionId,
    runId: first,
    recipe: { command: 'node app.cjs' },
  });
  const second = await s.finishRun({ 'Page.tsx': 'two' });
  await vi.waitFor(async () => expect((await status()).currentOffer?.runId).toBe(second), WAIT);
  expect((await s.bundle(first)).autoCapture?.offer).toBeUndefined();
  const decision = {
    operationId: 'review',
    sessionId: s.sessionId,
    candidateId: offer.candidateId,
    expectedHash: offer.scopeHash,
    expectedRevision: 0,
  };
  await expect(
    s.ws.decideProjectAutoCapture!('default', { ...decision, action: 'approve', runId: first }),
  ).rejects.toThrow();
  await expect(
    s.ws.decideProjectAutoCapture!('default', {
      ...decision,
      action: 'approve',
      expectedHash: 'f'.repeat(64),
    }),
  ).rejects.toThrow();
  expect(
    await s.ws.decideProjectAutoCapture!('default', {
      ...decision,
      action: 'decline',
      runId: second,
    }),
  ).toMatchObject({ state: 'declined', revision: 1 });
  for (const state of ['declined', 'off']) {
    if (state === 'off')
      await s.ws.decideProjectAutoCapture!('default', {
        action: 'off',
        expectedRevision: 1,
        operationId: 'off',
      });
    const run = await s.finishRun({
      'Page.tsx': state,
      'package.json': JSON.stringify({ scripts: { dev: 'node changed.cjs' } }),
      'changed.cjs': previewFiles['app.cjs'],
    });
    await vi.waitFor(
      async () =>
        expect((await s.bundle(run)).autoCapture).toMatchObject({ state, status: 'skipped' }),
      WAIT,
    );
    expect((await s.bundle(run)).autoCapture?.offer).toBeUndefined();
    expect((await status()).currentOffer?.runId).toBe(run);
  }
  expect(s.db.prepare('SELECT * FROM proof_auto_attempts').all()).toHaveLength(0);
  const settings = (await status()).currentOffer!;
  expect(
    await s.ws.decideProjectAutoCapture!('default', {
      operationId: 'enable',
      expectedRevision: 2,
      action: 'approve',
      sessionId: s.sessionId,
      runId: settings.runId,
      candidateId: settings.candidateId,
      expectedHash: settings.scopeHash,
    }),
  ).toMatchObject({ state: 'approved', revision: 3 });
});

it.skipIf(!process.env.CORRAL_BROWSER_EXECUTABLE)(
  'turning automatic capture off revokes an in-flight preview and leaves no published data',
  async () => {
    const s = await setup((root) => ({
      ...previewFiles,
      'app.cjs': `require('node:fs').writeFileSync(${JSON.stringify(join(root, 'launched'))}, 'started'); setInterval(()=>{},1000)`,
    }));
    const runId = await s.finishRun({ 'Page.tsx': 'edited' });
    const offer = await vi.waitUntil(
      async () => (await s.ws.projectAutoCapture!('default')).currentOffer,
      WAIT,
    );
    expect(existsSync(join(s.root, 'launched'))).toBe(false);
    await s.ws.decideProjectAutoCapture!('default', {
      operationId: 'approve',
      expectedRevision: 0,
      action: 'approve',
      sessionId: s.sessionId,
      runId,
      expectedHash: offer.scopeHash,
      candidateId: offer.candidateId,
    });
    await vi.waitUntil(() => existsSync(join(s.root, 'launched')), LOW_PRIORITY);
    await s.ws.decideProjectAutoCapture!('default', {
      operationId: 'off',
      expectedRevision: 1,
      action: 'off',
    });
    expect((await s.bundle(runId)).autoCapture).toMatchObject({ status: 'skipped', state: 'off' });
    expect(s.db.prepare('SELECT state FROM proof_auto_attempts').pluck().all()).toEqual([
      'cancelled',
    ]);
    expect(s.db.prepare('SELECT * FROM proof_visual_snapshots').all()).toHaveLength(0);
  },
);

type AutoFixture = Awaited<ReturnType<typeof setup>>;
async function approveCapture(
  s: AutoFixture,
  runId: string,
  revision = 0,
  guidedScreens?: boolean,
) {
  const offer = await vi.waitUntil(
    async () => (await s.ws.projectAutoCapture!('default')).currentOffer,
    WAIT,
  );
  expect(offer.runId).toBe(runId);
  return s.ws.decideProjectAutoCapture!('default', {
    operationId: 'approve_' + revision,
    guidedScreens,
    expectedRevision: revision,
    action: 'approve',
    sessionId: s.sessionId,
    runId,
    expectedHash: offer.scopeHash,
    candidateId: offer.candidateId,
  });
}
async function captureEnded(s: AutoFixture, runId: string, state = 'completed') {
  const job = await vi.waitUntil(
    () =>
      s.db
        .prepare<
          [string],
          { state: string; reason: string; failure_stage: string; skip_code: string }
        >(
          "SELECT state,reason,failure_stage,skip_code FROM proof_auto_runs WHERE run_id=? AND state NOT IN ('waiting','pending_discovery','running')",
        )
        .get(runId),
    LOW_PRIORITY,
  );
  expect(job).toMatchObject({ state });
  return s.bundle(runId);
}
const browserTest = it.skipIf(!process.env.CORRAL_BROWSER_EXECUTABLE);
it('reports a clean app shutdown during capture separately from revoking approval', async () => {
  const { channel } = proofDesktop();
  const s = await setup(
    (root) => ({
      ...previewFiles,
      'app.cjs': `require('node:fs').writeFileSync(${JSON.stringify(join(root, 'started'))},'1'); setInterval(()=>{},1000)`,
    }),
    true,
    undefined,
    channel,
  );
  const run = await s.finishRun({ 'Page.tsx': 'edited' });
  await approveCapture(s, run);
  await vi.waitUntil(() => existsSync(join(s.root, 'started')), LOW_PRIORITY);
  await s.reopen();
  const { autoCapture, captures } = await captureEnded(s, run, 'cancelled');
  expect(autoCapture).toMatchObject({
    state: 'approved',
    status: 'skipped',
    skipCode: 'app_closed',
    canRetry: true,
  });
  expect(captures).toEqual([]);
});

it('keeps an unguarded registered install manual-only even when invoked by a script', async () => {
  const s = await setup({
    'package.json': JSON.stringify({ scripts: { preview: 'npm ci && node app.cjs' } }),
    'app.cjs': previewFiles['app.cjs'],
  });
  s.files.configureProjectTools('default', 0, {
    checks: [],
    lspServers: [],
    previewServices: [
      { id: 'app', command: 'pnpm install && node app.cjs' },
      { id: 'web', command: 'npm run preview' },
    ],
  });
  const run = await s.finishRun({ 'Page.tsx': 'view' });
  expect((await captureEnded(s, run, 'skipped')).autoCapture).toMatchObject({
    skipCode: 'no_preview_candidate',
  });
  expect((await s.ws.proofCaptureOptions(s.sessionId)).candidates.map((c) => c.command)).toEqual([
    'pnpm install && node app.cjs',
    'npm run preview',
  ]);
});

it('keeps pending offers in concurrent sessions independent', async () => {
  const s = await setup(previewFiles);
  const second = await s.session('default');
  const first = await s.finishRun({ 'Page.tsx': 'first' });
  const offer = (await captureEnded(s, first, 'skipped')).autoCapture?.offer;
  assert(offer);
  const other = await s.finishRun({ 'Page.tsx': 'second' }, second);
  await vi.waitFor(
    async () =>
      expect((await s.bundle(other, second.sessionId)).autoCapture?.offer?.runId).toBe(other),
    WAIT,
  );
  expect((await s.bundle(first)).autoCapture?.offer).toEqual(offer);
  await s.ws.decideProjectAutoCapture!('default', {
    action: 'dismiss',
    operationId: 'only_first',
    expectedRevision: 0,
    runId: first,
    sessionId: s.sessionId,
  });
  expect((await s.bundle(other, second.sessionId)).autoCapture?.offer?.runId).toBe(other);
});

it('dismisses one offer and permits only the next run without changing project preferences', async () => {
  const { channel, state } = proofDesktop();
  state.colors.push(255, 0);
  const screen = {
    ...openCoupon,
    files: ['Page.tsx'],
    route: '/checkout',
    focusTarget: { role: 'heading', name: 'Discount' },
  };
  const s = await setup(previewFiles, true, undefined, channel);
  for (const action of ['dismiss', 'allow_once'] as const) {
    const runId = await declaredRun(s, { 'Page.tsx': action }, [screen]);
    const offer = (await captureEnded(s, runId, 'skipped')).autoCapture?.offer;
    assert(offer);
    const request = {
      action,
      operationId: action,
      expectedRevision: 0,
      runId,
      sessionId: s.sessionId,
      expectedHash: offer.scopeHash,
    };
    for (let i = 0; i < 2; i++) {
      const result = await s.ws.decideProjectAutoCapture!(
        'default',
        action === 'dismiss'
          ? { ...request, action }
          : { ...request, action, candidateId: offer.candidateId },
      );
      expect(result).toMatchObject({ state: 'ask', revision: 0 });
      expect(result.currentOffer).toBeUndefined();
    }
    if (action === 'dismiss')
      expect((await s.bundle(runId)).autoCapture?.skipCode).toBe('dismissed');
    else {
      expect((await captureEnded(s, runId)).captures.map((pair) => pair.screen)).toEqual([
        screen,
        screen,
      ]);
      expect(
        s.db.prepare('SELECT once_guided FROM proof_auto_runs WHERE run_id=?').pluck().get(runId),
      ).toBe(1);
    }
  }
  const later = await s.finishRun({ 'Page.tsx': 'later' });
  expect((await captureEnded(s, later, 'skipped')).autoCapture?.offer?.runId).toBe(later);
});

it('falls back to static HTML when the registered command fails automatic eligibility', async () => {
  const { channel } = proofDesktop();
  const s = await setup({ 'index.html': 'before' }, true, undefined, channel);
  s.files.configureProjectTools('default', 0, {
    checks: [],
    lspServers: [],
    previewServices: [{ id: 'unavailable', command: 'node missing.cjs' }],
  });
  const run = await s.finishRun({ 'index.html': 'after' });
  const { autoCapture, captures } = await captureEnded(s, run);
  expect(autoCapture).toMatchObject({ state: 'ask', status: 'completed', route: '/index.html' });
  expect(autoCapture?.offer).toBeUndefined();
  expect(captures).toHaveLength(2);
  const options = await s.ws.proofCaptureOptions(s.sessionId);
  const candidate = options.candidates.find((item) => item.source === 'static');
  expect(candidate).toMatchObject({ source: 'static', route: '/index.html' });
  assert(candidate);
  expect(options.canSave).toBe(true);
  const { route, readiness, themes, viewports } = candidate;
  const request = {
    operationId: 'static_once',
    candidateId: candidate.id,
    fingerprint: options.fingerprint,
    route,
    readiness,
    themes,
    viewports,
  };
  await expect(
    s.ws.captureProofBriefOnce(s.sessionId, {
      ...request,
      operationId: 'save_static',
      saveAs: 'Static',
    }),
  ).rejects.toMatchObject({ code: 'CAPABILITY_DENIED' });
  expect((await s.ws.captureProofBriefOnce(s.sessionId, request)).pairs).toHaveLength(2);
  await s.ws.decideProjectAutoCapture!('default', {
    operationId: 'disable',
    action: 'decline',
    expectedRevision: 0,
  });
  const later = await s.finishRun({ 'index.html': 'another edit' });
  expect((await captureEnded(s, later, 'skipped')).autoCapture?.skipCode).toBe('disabled');
  expect((await s.ws.projectAutoCapture!('default')).state).toBe('declined');
});

it('offers the same nested package script for an automatic and one-time comparison', async () => {
  const s = await setup({
    ...previewFiles,
    'package.json': JSON.stringify({
      scripts: {
        dev: 'pnpm run web',
        predev: 'echo before',
        web: 'node app.cjs',
        postweb: 'echo after',
      },
    }),
  });
  const runId = await s.finishRun({ 'Page.tsx': 'one' });
  const offer = (await captureEnded(s, runId, 'skipped')).autoCapture?.offer;
  assert(offer);
  expect((await s.ws.proofCaptureOptions(s.sessionId)).candidates).toContainEqual(
    expect.objectContaining({ id: offer.candidateId, command: 'node app.cjs' }),
  );
});

it('selects a component consumer instead of a previous run’s navigation', async () => {
  const s = await setup({
    ...previewFiles,
    'src/Badge.tsx': 'before',
    'src/pages/account.tsx': 'import Badge from "../Badge";',
  });
  const earlier = await s.finishRun();
  s.db
    .prepare(
      'INSERT INTO proof_run_navigated_routes(run_id,session_id,route,recorded_at) VALUES(?,?,?,?)',
    )
    .run(earlier, s.sessionId, '/unrelated', stamp);
  const run = await s.finishRun({ 'src/Badge.tsx': 'after' });
  expect((await captureEnded(s, run, 'skipped')).autoCapture?.offer).toMatchObject({
    runId: run,
    route: '/account',
    routeSource: 'component_import',
  });
  expect((await s.ws.proofCaptureOptions(s.sessionId)).candidates[0]).toMatchObject({
    route: '/account',
    routeSource: 'component_import',
  });
});

it('refreshes the route prompt when a saved scenario is removed before approval', async () => {
  const page = 'app/orders/[id]/page.tsx';
  const s = await setup({ 'app.cjs': previewFiles['app.cjs'], [page]: 'before' });
  const config = {
    checks: [],
    lspServers: [],
    previewServices: [{ id: 'app', command: 'node app.cjs' }],
  };
  const saved = s.files.configureProjectTools('default', 0, {
    ...config,
    visualScenarios: [
      {
        scenarioId: 'order',
        name: 'Order',
        serviceCommandId: 'app',
        revision: 1,
        route: '/orders/7',
        viewports: [{ label: 'Small', width: 320, height: 180 }],
        themes: ['light'],
        readiness: { kind: 'selector', value: 'body', timeoutMs: 3000 },
      },
    ],
  });
  const run = await s.finishRun({ [page]: 'after' });
  expect((await captureEnded(s, run, 'skipped')).autoCapture?.offer).toMatchObject({
    route: '/orders/7',
    routeSource: 'configured',
  });
  s.files.configureProjectTools('default', 1, { ...config, visualScenarios: [] });
  const brief = await s.ws.proofBrief(s.sessionId, 'en', { readOnly: true });
  expect(brief.autoCapture).toMatchObject({
    runId: run,
    offer: { route: '/', routeSource: 'home_fallback' },
    needsRoutePrompt: true,
  });
  s.files.configureProjectTools('default', 2, {
    ...config,
    previewServices: [{ id: 'app', command: 'storybook dev' }],
    visualScenarios: saved.visualScenarios?.map((scenario) => ({ ...scenario, revision: 2 })),
  });
  const options = await s.ws.proofCaptureOptions(s.sessionId);
  expect(options.candidates.map((candidate) => candidate.route)).not.toContain('/orders/7');
});

it.each([
  ['other', 'node other.cjs'],
  ['app', 'storybook dev'],
])(
  'keeps a retry route bound to its service when replaced by %s (%s) in the same folder',
  async (id, command) => {
    const page = 'web/app/orders/[id]/page.tsx';
    const s = await setup({ 'web/app.cjs': '', 'web/other.cjs': '', [page]: 'before' });
    const configure = (revision: number, service: { id: string; command: string }) =>
      s.files.configureProjectTools('default', revision, {
        checks: [],
        lspServers: [],
        previewServices: [{ ...service, cwd: 'web' }],
      });
    configure(0, { id: 'app', command: 'node app.cjs' });
    const runId = await s.finishRun({ [page]: 'after' });
    await approveCapture(s, runId);
    expect((await captureEnded(s, runId, 'skipped')).autoCapture).toMatchObject({
      needsRoutePrompt: true,
      canRetry: true,
    });
    configure(1, { id, command });
    assert(s.ws.retryProofAutoCapture);
    await s.ws.retryProofAutoCapture(s.sessionId, {
      operationId: 'route',
      runId,
      route: '/orders/7',
    });
    const { autoCapture } = await captureEnded(s, runId, 'skipped');
    expect(autoCapture).toMatchObject({ skipCode: 'no_preview_candidate' });
    expect(autoCapture?.offer).toBeUndefined();
  },
);

it('keeps a dynamic route prompt through nonvisual runs and approval', async () => {
  const path = 'app/orders/[id]/page.tsx';
  const s = await setup({ ...previewFiles, [path]: 'before' });
  const visual = await s.finishRun({ [path]: 'after' });
  const offer = (await captureEnded(s, visual, 'skipped')).autoCapture?.offer;
  assert(offer);
  const next = await s.finishRun({ 'base.txt': 'text' });
  await captureEnded(s, next, 'skipped');
  const brief = async () =>
    (await s.ws.proofBrief(s.sessionId, 'en', { readOnly: true })).autoCapture;
  expect.soft(await brief()).toMatchObject({
    runId: visual,
    state: 'ask',
    needsRoutePrompt: true,
    offer,
  });
  await approveCapture(s, visual);
  expect(await brief()).toMatchObject({
    runId: visual,
    state: 'approved',
    status: 'skipped',
    needsRoutePrompt: true,
    canRetry: true,
  });
  const slots = vi.spyOn(s.files, 'backgroundCheckSlots').mockReturnValue(0);
  cleanups.push(() => {
    slots.mockRestore();
  });
  assert(s.ws.retryProofAutoCapture);
  await s.ws.retryProofAutoCapture(s.sessionId, {
    operationId: 'route',
    runId: visual,
    route: '/orders/7',
  });
  await vi.waitUntil(
    () =>
      s.db.prepare("SELECT 1 FROM proof_auto_runs WHERE run_id=? AND state='waiting'").get(visual),
    WAIT,
  );
  expect(await brief()).toMatchObject({ runId: visual, status: 'queued', route: '/orders/7' });
  expect((await s.bundle(next)).autoCapture).toMatchObject({
    runId: next,
    skipCode: 'no_visual_changes',
    canRetry: false,
  });
});

it('keeps a pending visual offer on the session brief across a later nonvisual run', async () => {
  enableScreenProposals();
  const { channel } = proofDesktop();
  const release = new Gate();
  const s = await setup({ ...previewFiles, 'pages/about.tsx': 'before' }, true, undefined, {
    ...channel,
    preflight: async (signal) => {
      await release.wait();
      return channel.preflight(signal);
    },
  });
  cleanups.push(() => release.open());
  const noVisibleChange = 'Only a comment changed.';
  const visual = await reportedRun(s, { 'pages/about.tsx': 'one' }, { noVisibleChange });
  const offer = (await captureEnded(s, visual, 'skipped')).autoCapture?.offer;
  assert(offer);
  await captureEnded(s, await s.finishRun({ 'base.txt': 'nonvisual' }), 'skipped');
  const next = await declaredRun(s, {}, [
    { route: '/orders', focus: 'Team', reason: 'New label', files: ['base.txt'] },
  ]);
  const uncapturedProposals = { runId: next, screens: [{ route: '/orders', focus: 'Team' }] };
  const skipped = (await captureEnded(s, next, 'skipped')).autoCapture;
  expect(skipped).toMatchObject({
    runId: next,
    skipCode: 'no_visual_changes',
    uncapturedProposals,
  });
  expect(skipped).not.toHaveProperty('noVisibleChange');
  expect((await s.ws.proofBrief(s.sessionId, 'en', { readOnly: true })).autoCapture).toMatchObject({
    state: 'ask',
    runId: visual,
    noVisibleChange,
    offer,
    uncapturedProposals,
  });
  await approveCapture(s, visual);
  await vi.waitUntil(
    () =>
      s.db.prepare("SELECT 1 FROM proof_auto_runs WHERE run_id=? AND state='running'").get(visual),
    WAIT,
  );
  expect((await s.ws.proofBrief(s.sessionId, 'en', { readOnly: true })).autoCapture).toMatchObject({
    status: 'capturing',
    runId: visual,
    uncapturedProposals,
  });
  release.open();
  await captureEnded(s, visual);
  const whole = await s.ws.proofBrief(s.sessionId, 'en', { readOnly: true });
  expect(whole.autoCapture).toMatchObject({
    runId: visual,
    status: 'completed',
    noVisibleChange,
    uncapturedProposals,
  });
  expect((await s.bundle(visual)).autoCapture).not.toHaveProperty('uncapturedProposals');
  expect(whole.visualCompare.pairs[0]?.reusedFrom).toMatchObject({
    runId: visual,
    changes: { kind: 'changed', path: 'base.txt', count: 1 },
  });
  expect((await s.bundle(next)).autoCapture).toMatchObject({
    runId: next,
    skipCode: 'no_visual_changes',
  });
});

it('fails browser preflight before launching the installer or preview for an unusable executable', async () => {
  const manifest = JSON.parse(workspaceFiles['package.json']);
  manifest.scripts.dev = 'node app.cjs';
  const s = await setup((root) => ({
    ...workspaceFiles,
    ...previewFiles,
    'package.json': JSON.stringify(manifest),
    'app.cjs': `require('node:fs').writeFileSync(${JSON.stringify(join(root, 'launched'))}, 'yes');${previewFiles['app.cjs']}`,
  }));
  const runId = await s.finishRun({ 'Page.tsx': 'one' });
  const launches = vi.spyOn(CommandRuntime.prototype, 'startService');
  vi.stubEnv('CORRAL_BROWSER_EXECUTABLE', process.execPath);
  try {
    const status = await approveCapture(s, runId);
    expect(status.approvedRecipe?.preparation).toBe('pnpm_frozen');
    const failed = await captureEnded(s, runId, 'failed');
    expect(failed.autoCapture).toMatchObject({ failureStage: 'browser', canRetry: true });
    expect(launches.mock.calls).toHaveLength(0);
    expect(existsSync(join(s.root, 'launched'))).toBe(false);
    expect(s.db.prepare('SELECT * FROM proof_auto_attempts').all()).toHaveLength(0);
  } finally {
    launches.mockRestore();
    vi.unstubAllEnvs();
  }
});

browserTest('resumes a failed manual retry with the newly approved command and route', async () => {
  const s = await setup({ 'broken.cjs': 'process.exit(1)', 'app.cjs': previewFiles['app.cjs'] });
  const configure = (revision: number, command: string) =>
    s.files.configureProjectTools('default', revision, {
      checks: [],
      lspServers: [],
      previewServices: [{ id: 'app', command }],
    });
  configure(0, 'node broken.cjs');
  const runId = await s.finishRun({ 'Page.tsx': 'view' });
  await approveCapture(s, runId);
  expect((await captureEnded(s, runId, 'failed')).autoCapture).toMatchObject({
    failureStage: 'start',
    canRetry: true,
  });
  configure(1, 'node app.cjs');
  assert(s.ws.retryProofAutoCapture);
  await s.ws.retryProofAutoCapture(s.sessionId, { operationId: 'retry', runId, route: '/retry' });
  expect((await captureEnded(s, runId, 'skipped')).autoCapture?.offer).toMatchObject({
    changedReasons: ['command_changed'],
    recipe: { command: 'node app.cjs' },
    route: '/retry',
  });
  await approveCapture(s, runId, 1);
  const completed = await captureEnded(s, runId);
  expect(completed.autoCapture).toMatchObject({
    revision: 2,
    status: 'completed',
    route: '/retry',
  });
  expect(completed.captures).toHaveLength(2);
  expect(
    s.db.prepare('SELECT state FROM proof_auto_attempts WHERE is_manual=1').pluck().all(),
  ).toEqual(['completed', 'completed']);
});

browserTest(
  'keeps anonymous automatic comparisons separate from a private manual scenario status',
  async () => {
    const s = await setup(previewFiles);
    const scenario = {
      name: 'Home',
      serviceCommandId: 'preview',
      revision: 1,
      route: '/',
      viewports: [{ label: 'Small', width: 320, height: 180 }],
      themes: ['light' as const],
      readiness: { kind: 'selector' as const, value: 'body', timeoutMs: 3000 },
    };
    s.files.configureProjectTools('default', 0, {
      checks: [],
      lspServers: [],
      previewServices: [{ id: 'preview', command: 'node app.cjs' }],
      visualScenarios: [
        { ...scenario, scenarioId: 'home' },
        { ...scenario, scenarioId: 'second', name: 'Other', route: '/other' },
      ],
    });
    const runId = await s.finishRun({ 'Page.tsx': 'view' });
    await approveCapture(s, runId);
    const [anonymous] = (await captureEnded(s, runId)).captures;
    assert(anonymous);
    expect(anonymous.scenarioId).toBe('home');
    const authenticated = {
      ...anonymous,
      private: true,
      base: { ...anonymous.base, captureId: 'private_base' },
      head: { ...anonymous.head, captureId: 'private_head' },
    };
    s.db
      .prepare(
        "INSERT INTO proof_captures(session_id,scenario_id,scenario_revision,block_json) VALUES(?,'home',1,?)",
      )
      .run(
        s.sessionId,
        JSON.stringify({
          kind: 'visual_compare',
          private: true,
          pairs: [authenticated],
          provenance: authenticated.provenance,
        }),
      );
    const block = (await s.ws.proofBrief(s.sessionId)).visualCompare;
    expect(block.pairs).toEqual([anonymous, authenticated]);
    expect(
      block.scenarioStatuses?.find((item) => item.scenarioId === 'home')?.private,
    ).toBeUndefined();
    expect(block.scenarioStatuses?.find((item) => item.scenarioId === 'second')).toBeDefined();
  },
);

browserTest(
  'publishes sealed A-B-C clock comparisons, reuses anchors, recomputes diffs, and keeps approvals off public proof',
  async () => {
    const s = await setup(previewFiles);
    const first = await s.finishRun({ 'Page.tsx': 'one' });
    await approveCapture(s, first);
    await vi.waitUntil(
      () => s.db.prepare("SELECT 1 FROM proof_auto_attempts WHERE state='running'").get(),
      WAIT,
    );
    writeFileSync(join(s.copy!, 'Page.tsx'), 'concurrent');
    const one = await captureEnded(s, first);
    expect(one.captures).toHaveLength(2);
    expect(one.captures[0]).toMatchObject({ pixelDiffRatio: 0, stability: 'stable' });
    writeFileSync(join(s.copy!, 'Page.tsx'), 'one');
    const second = await s.finishRun({ 'Page.tsx': 'two' });
    const two = await captureEnded(s, second);
    expect(two.captures[0]).toMatchObject({ base: one.captures[0]!.head, pixelDiffRatio: 0 });
    expect(s.db.prepare('SELECT count(*) FROM proof_auto_attempts').pluck().get()).toBe(3);
    expect(s.db.prepare('SELECT count(*) FROM proof_visual_snapshots').pluck().get()).toBe(6);
    const condition = s.db
      .prepare(
        "SELECT browser_kind,browser_version,json_extract(recipe_json,'$.fixedTime') fixed FROM proof_visual_conditions LIMIT 1",
      )
      .get();
    expect(condition).toMatchObject({
      browser_kind: expect.any(String),
      browser_version: expect.stringMatching(/^\d+\./),
      fixed: stamp,
    });
    s.db.prepare('DELETE FROM proof_visual_diffs').run();
    const view = await s.ws.proofBrief(s.sessionId);
    expect(view.visualCompare.pairs[0]).toMatchObject({
      base: one.captures[0]!.base,
      head: two.captures[0]!.head,
      pixelDiffRatio: 0,
    });
    const historic = await s.ws.proofBrief(s.sessionId, 'en', {
      readOnly: true,
      includeDetails: true,
      runId: second,
    });
    expect(historic.visualCompare.pairs).toEqual(two.captures);
    expect(historic.autoCapture).toMatchObject({ status: 'completed', route: '/' });
    expect(s.db.prepare('SELECT count(*) FROM proof_visual_diffs').pluck().get()).toBe(4);
    expect(await s.recordedProof(first)).not.toHaveProperty('autoCapture');
    expect(s.db.prepare('SELECT count(*) FROM model_attempts').pluck().get()).toBe(0);
    for (const run of [first, second])
      expect(Object.keys(s.server.coordinator.getSnapshot(run).projection.modelCalls)).toHaveLength(
        1,
      );
    const uri =
      '/api/v1/sessions/' +
      s.sessionId +
      '/proof-brief/captures/' +
      two.captures[0]!.head.captureId +
      '/image';
    expect((await s.read(s.server.url + uri)).status).toBe(200);
    expect((await s.read(s.server.url + uri.replace(s.sessionId, 'other'))).status).toBe(404);
    const retry = { operationId: 'manual', runId: second, route: '/checkout' };
    await s.ws.retryProofAutoCapture!(s.sessionId, retry);
    await s.ws.retryProofAutoCapture!(s.sessionId, retry);
    expect((await captureEnded(s, second)).autoCapture?.route).toBe('/checkout');
    expect(
      s.db.prepare('SELECT count(*) FROM proof_auto_attempts WHERE is_manual=1').pluck().get(),
    ).toBe(3);
  },
);

browserTest(
  'retries a missing baseline on the next visual run and never shows a single side',
  async () => {
    const s = await setup((root) => ({
      ...previewFiles,
      'app.cjs': `
 const fs=require('node:fs'), path=${JSON.stringify(join(root, 'attempted'))};
 if(fs.readFileSync('Page.tsx','utf8')==='before'&&!fs.existsSync(path)){fs.writeFileSync(path,'');process.exit(1)}
 ${previewFiles['app.cjs']}`,
    }));
    const run = await s.finishRun({ 'Page.tsx': 'one' });
    await approveCapture(s, run);
    const failed = await captureEnded(s, run, 'failed');
    expect(failed.autoCapture).toMatchObject({ failureStage: 'start', canRetry: true });
    expect(failed.captures).toHaveLength(0);
    expect(
      s.db.prepare('SELECT state FROM proof_auto_attempts ORDER BY rowid').pluck().all(),
    ).toEqual(['failed', 'completed']);
    const next = await s.finishRun({ 'Page.tsx': 'two' });
    const bundle = await captureEnded(s, next);
    const view = await s.ws.proofBrief(s.sessionId);
    expect(
      s.db
        .prepare('SELECT count(*) FROM proof_auto_attempts WHERE tree=?')
        .pluck()
        .get(view.baseTree),
    ).toBe(2);
    expect(view.visualCompare.pairs).toHaveLength(2);
    expect(view.visualCompare.pairs[0]).toMatchObject({
      baseTree: view.baseTree,
      head: bundle.captures[0]!.head,
      pixelDiffRatio: 0,
    });
    const baseId = view.visualCompare.pairs[0]!.base.captureId;
    s.db
      .prepare(`INSERT INTO proof_visual_conditions(session_id,binding_id,copy_generation,browser_kind,browser_version,recipe_json)
 SELECT session_id,binding_id,copy_generation,browser_kind,'different-version',recipe_json FROM proof_visual_conditions WHERE id=(SELECT condition_id FROM proof_visual_snapshots WHERE id=?)`)
      .run(baseId);
    s.db.prepare('DELETE FROM proof_visual_diffs WHERE base_id=?').run(baseId);
    s.db
      .prepare(
        "UPDATE proof_visual_snapshots SET condition_id=(SELECT id FROM proof_visual_conditions WHERE browser_version='different-version') WHERE id=?",
      )
      .run(baseId);
    expect((await s.ws.proofBrief(s.sessionId)).visualCompare.pairs).toHaveLength(1);
  },
);

browserTest(
  'prioritizes waiting checks and leaves one slot free while another session is live',
  async () => {
    const s = await setup((root) => ({
      ...previewFiles,
      'hold.cjs': heldCheck(root),
      'unit.cjs': 'process.exit(0)',
    }));
    await s.register([check('hold', 'hold.cjs'), check('unit', 'unit.cjs')]);
    const busy = await s.session('default');
    const entered = new Gate(),
      release = new Gate();
    cleanups.push(() => release.open());
    const foreground = await s.start(async () => {
      entered.open();
      await release.wait();
    }, busy.sessionId);
    await entered.wait();
    const run = await s.finishRun({ 'Page.tsx': 'one' });
    await vi.waitUntil(() => existsSync(join(s.root, 'held')), WAIT);
    await approveCapture(s, run);
    expect((await s.bundle(run)).autoCapture?.status).toBe('queued');
    expect(s.queue().map((q) => q.state)).toEqual(['running', 'waiting']);
    expect(s.db.prepare('SELECT * FROM proof_auto_attempts').all()).toHaveLength(0);
    writeFileSync(join(s.root, 'release'), '');
    await vi.waitUntil(
      () => s.db.prepare("SELECT 1 FROM proof_auto_attempts WHERE state='running'").get(),
      LOW_PRIORITY,
    );
    expect(s.files.backgroundCheckSlots()).toBe(1);
    expect(s.queue().every((q) => q.state === 'done')).toBe(true);
    await captureEnded(s, run);
    release.open();
    await s.ended(foreground, busy.sessionId);
  },
);

browserTest(
  'uses pnpm frozen on each sealed tree without reapproval for lockfile or dependency updates',
  async () => {
    const manifest = JSON.parse(workspaceFiles['package.json']);
    manifest.scripts.dev = 'node app.cjs';
    const s = await setup({
      ...workspaceFiles,
      ...previewFiles,
      'package.json': JSON.stringify(manifest),
    });
    const first = await s.finishRun({
      'Page.tsx': 'one',
      'pnpm-lock.yaml': workspaceFiles['pnpm-lock.yaml'] + '# first\n',
    });
    const status = await approveCapture(s, first);
    expect(status.approvedRecipe?.installCommand).toContain('--ignore-scripts');
    await captureEnded(s, first);
    const next = await s.finishRun({
      'Page.tsx': 'two',
      'package.json': JSON.stringify({
        ...manifest,
        dependencies: { 'fixture-local': 'workspace:^' },
      }),
      'pnpm-lock.yaml': workspaceFiles['pnpm-lock.yaml'].replace('workspace:*', 'workspace:^'),
    });
    expect((await captureEnded(s, next)).autoCapture).toMatchObject({
      state: 'approved',
      revision: 1,
    });
    const drift = await s.finishRun({
      'Page.tsx': 'three',
      'package.json': JSON.stringify({
        ...manifest,
        scripts: { ...manifest.scripts, dev: 'node other.cjs' },
      }),
      'other.cjs': 'throw Error()',
    });
    const offered = await captureEnded(s, drift, 'skipped');
    expect(offered.autoCapture?.offer).toMatchObject({
      changedReasons: ['command_changed'],
      previousRecipe: { command: 'node app.cjs' },
      recipe: { command: 'node other.cjs' },
    });
    expect(
      s.db.prepare('SELECT count(*) FROM proof_auto_attempts WHERE run_id=?').pluck().get(drift),
    ).toBe(0);
  },
);

browserTest(
  'preserves a saved component and flags motion while the fixed clock leaves timers running',
  async () => {
    const s = await setup({
      ...previewFiles,
      'app.cjs': `require('node:http').createServer((req,res)=>res.setHeader('content-type','text/html').end('<button id="motion" style="width:100px;height:42px">Hello</button><script>let i=0;setInterval(()=>document.querySelector("button").textContent=String(++i),20)</script>')).listen(+process.env.PORT,process.env.HOST)`,
    });
    s.files.configureProjectTools('default', 0, {
      checks: [],
      lspServers: [],
      previewServices: [{ id: 'saved', command: 'node app.cjs' }],
      visualScenarios: [
        {
          scenarioId: 'motion',
          name: 'Moving button',
          serviceCommandId: 'saved',
          revision: 1,
          route: '/motion',
          viewports: [{ label: 'Small', width: 320, height: 180 }],
          themes: ['light'],
          readiness: { kind: 'selector', value: '#motion', timeoutMs: 3000 },
          component: { selector: '#motion', state: 'hover' },
        },
      ],
    });
    const run = await s.finishRun({ 'Page.tsx': 'one' });
    await approveCapture(s, run);
    const result = await captureEnded(s, run);
    expect(result.autoCapture?.route).toBe('/motion');
    expect(result.captures).toMatchObject([
      {
        scenarioId: 'motion',
        componentState: 'hover',
        stability: 'unstable',
        head: { width: 100, height: 42 },
      },
    ]);
  },
);

browserTest(
  'marks interrupted jobs unconfirmed and resumes only the newest waiting job after restart',
  async () => {
    const s = await setup(previewFiles);
    const slots = vi.spyOn(s.files, 'backgroundCheckSlots').mockReturnValue(0);
    const first = await s.finishRun({ 'Page.tsx': 'one' });
    await approveCapture(s, first);
    const second = await s.finishRun({ 'Page.tsx': 'two' });
    await vi.waitUntil(
      () =>
        s.db
          .prepare("SELECT 1 FROM proof_auto_runs WHERE run_id=? AND state='waiting'")
          .get(second),
      WAIT,
    );
    expect((await s.bundle(first)).autoCapture?.skipCode).toBe('superseded');
    const third = await s.finishRun({ 'Page.tsx': 'three' });
    await vi.waitUntil(
      () =>
        s.db.prepare("SELECT 1 FROM proof_auto_runs WHERE run_id=? AND state='waiting'").get(third),
      WAIT,
    );
    await s.reopen(() => {
      slots.mockRestore();
      s.db
        .prepare("UPDATE proof_auto_runs SET state='running',skip_code=NULL WHERE run_id=?")
        .run(first);
      s.db
        .prepare(`INSERT INTO proof_auto_attempts(operation_id,run_id,session_id,binding_id,copy_generation,tree,conditions_hash,state,started_at)
 SELECT 'interrupted',run_id,session_id,binding_id,copy_generation,run_end_tree,'hash','running',? FROM proof_auto_runs WHERE run_id=?`)
        .run(stamp, first);
    });
    expect((await s.bundle(first)).autoCapture).toMatchObject({
      status: 'failed',
      failureStage: 'cleanup',
      reason: 'cleanup_unconfirmed',
    });
    expect((await s.bundle(second)).autoCapture?.skipCode).toBe('superseded');
    await captureEnded(s, third);
    expect(
      s.db.prepare('SELECT state FROM proof_auto_attempts WHERE run_id=?').pluck().all(first),
    ).toEqual(['cleanup_unconfirmed']);
    expect(
      s.db.prepare('SELECT count(*) FROM proof_auto_attempts WHERE run_id=?').pluck().get(third),
    ).toBe(3);
  },
);

it('does not treat a Vite entry as standalone HTML when the npm lockfile is removed', async () => {
  const s = await setup({
    'package.json': JSON.stringify({ scripts: { dev: 'vite' } }),
    'package-lock.json': '{"lockfileVersion":3,"packages":{"":{}}}',
    'index.html': '<div id="root"></div>',
  });
  const run = await s.start(() => {
    rmSync(join(s.copy!, 'package-lock.json'));
    writeFileSync(join(s.copy!, 'index.html'), '<main id="root"></main>');
  });
  await s.ended(run);
  const result = await captureEnded(s, run, 'skipped');
  expect.soft(result.autoCapture?.offer).toBeUndefined();
  expect((await s.ws.proofCaptureOptions(s.sessionId)).candidates).toEqual([]);
});

it.each(['npm', 'yarn', 'bun'])(
  'explains unsupported %s automatic preparation without spawning a preview',
  async (manager) => {
    const s = await setup({
      'index.html': '<div id="root"></div><script type="module" src="/main.tsx"></script>',
      'package.json': JSON.stringify({
        packageManager: manager + '@1.0.0',
        scripts: { dev: 'vite' },
      }),
    });
    const run = await s.finishRun({ 'Page.tsx': 'one' });
    expect((await captureEnded(s, run, 'skipped')).autoCapture?.skipCode).toBe(
      'unsupported_manager_' + manager,
    );
    const second = await s.finishRun({
      'index.html':
        '<h1>Two</h1><div id="root"></div><script type="module" src="/main.tsx"></script>',
    });
    expect((await captureEnded(s, second, 'skipped')).autoCapture).toMatchObject({
      skipCode: 'unsupported_manager_' + manager,
    });
    expect((await s.ws.proofCaptureOptions(s.sessionId)).candidates).toEqual([]);
    expect(s.db.prepare('SELECT * FROM proof_auto_attempts').all()).toHaveLength(0);
  },
);

it('excludes independent and external review copies from automatic preview discovery', async () => {
  const s = await setup(previewFiles);
  s.db
    .prepare(
      "INSERT INTO conversation_branch_drafts(command_id,request_hash,session_id,draft_json,context_json,ready) VALUES('draft','draft',?,'{}','{}',1)",
    )
    .run(s.sessionId);
  await s.finishRun({ 'Page.tsx': 'one' });
  const external = await s.session('default');
  s.db
    .prepare('UPDATE work_sessions SET permission_review_copy=1 WHERE id=?')
    .run(external.sessionId);
  await s.finishRun({ 'Page.tsx': 'two' }, external);
  expect(s.db.prepare('SELECT * FROM proof_auto_runs').all()).toHaveLength(0);
});

it('identifies changed cwd, install policy and project folder without dispatching a preview', async () => {
  const manifest = JSON.parse(workspaceFiles['package.json']);
  const s = await setup({
    ...workspaceFiles,
    ...previewFiles,
    'package.json': JSON.stringify(manifest),
    'web/app.cjs': previewFiles['app.cjs'],
    'legacy/app.cjs': previewFiles['app.cjs'],
  });
  const slots = vi.spyOn(s.files, 'backgroundCheckSlots').mockReturnValue(0);
  const configure = (revision: number, cwd: string, install: boolean) =>
    s.files.configureProjectTools('default', revision, {
      checks: [],
      lspServers: [],
      previewServices: [{ id: 'registered', command: 'node app.cjs', cwd }],
      visualScenarios: [
        {
          scenarioId: 'saved',
          name: 'Saved',
          serviceCommandId: 'registered',
          revision: revision + 1,
          route: '/preview',
          viewports: [{ label: 'Small', width: 320, height: 180 }],
          themes: ['light'],
          readiness: { kind: 'selector', value: 'body', timeoutMs: 3000 },
          ...(install ? { preparation: 'pnpm_frozen' } : {}),
        },
      ],
    });
  configure(0, 'legacy', false);
  const first = await s.finishRun({ 'Page.tsx': 'one' });
  await approveCapture(s, first);
  configure(1, 'web', true);
  const next = await s.finishRun({ 'Page.tsx': 'two' });
  expect((await captureEnded(s, next, 'skipped')).autoCapture?.offer?.changedReasons).toEqual([
    'cwd_changed',
    'install_changed',
  ]);
  s.db
    .prepare(
      "UPDATE project_auto_capture SET original_id='previous_identity' WHERE project_id='default'",
    )
    .run();
  const drift = await s.finishRun({ 'Page.tsx': 'three' });
  const stale = (await captureEnded(s, drift, 'skipped')).autoCapture?.offer;
  assert(stale);
  expect(stale.changedReasons).toEqual([
    'cwd_changed',
    'install_changed',
    'project_folder_changed',
  ]);
  const nonvisual = await s.finishRun({ 'base.txt': 'text only' });
  await captureEnded(s, nonvisual, 'skipped');
  configure(2, 'web', false);
  assert(s.ws.decideProjectAutoCapture && s.ws.projectAutoCapture);
  await expect(
    s.ws.decideProjectAutoCapture('default', {
      operationId: 'stale',
      expectedRevision: 1,
      action: 'approve',
      sessionId: s.sessionId,
      runId: drift,
      expectedHash: stale.scopeHash,
      candidateId: stale.candidateId,
    }),
  ).rejects.toMatchObject({ status: 409 });
  const fresh = (await s.ws.proofBrief(s.sessionId, 'en', { readOnly: true })).autoCapture?.offer;
  expect(fresh).toEqual((await s.ws.projectAutoCapture('default')).currentOffer);
  expect(fresh).toMatchObject({
    runId: drift,
    changedReasons: ['cwd_changed', 'project_folder_changed'],
    recipe: { cwd: 'web', preparation: null },
  });
  expect(fresh?.scopeHash).not.toBe(stale.scopeHash);
  expect((await s.bundle(next)).autoCapture?.offer).toBeUndefined();
  expect(s.db.prepare('SELECT * FROM proof_auto_attempts').all()).toHaveLength(0);
  slots.mockRestore();
});

it.each(['replay', 'restart'])(
  'recovers a failed automatic PNG removal on project deletion %s',
  async (mode) => {
    const s = await setup();
    const project = await s.repo.createProject({ name: 'Cleanup' });
    assert(project.ok);
    const { projectId, revision } = project.project;
    const created = await s.repo.createSession({ projectId, title: 'Captured' });
    assert(created.ok);
    const { sessionId } = created.session;
    const id = `capture_${randomUUID()}`;
    const condition = s.db
      .prepare(`INSERT INTO proof_visual_conditions(session_id,binding_id,copy_generation,browser_kind,browser_version,recipe_json)
 VALUES(?,'binding',1,'chromium','1','{}')`)
      .run(sessionId);
    s.db
      .prepare(`INSERT INTO proof_visual_snapshots(id,condition_id,tree,is_baseline,width,height,png_bytes,png_sha256,captured_at)
 VALUES(?,?,?,1,1,1,1,?,?)`)
      .run(id, condition.lastInsertRowid, 'a'.repeat(40), 'b'.repeat(64), stamp);
    const folder = join(
      s.root,
      'workspace',
      '.corral-state',
      'proof-brief',
      'images',
      createHash('sha256').update(sessionId).digest('hex'),
    );
    const image = join(folder, `${id}.png`);
    const manual = join(folder, `capture_${randomUUID()}.png`);
    mkdirSync(image, { recursive: true });
    writeFileSync(manual, 'manual');
    const remember = s.db.prepare(
      'INSERT OR REPLACE INTO proof_route_memory(project_id,cwd,route,updated_at) VALUES(?,?,?,?)',
    );
    remember.run(projectId, '.', '/removed', stamp);
    remember.run('default', '.', '/keep', stamp);
    const routes = () => s.db.prepare('SELECT route FROM proof_route_memory').pluck().all();
    const remove = () =>
      s.read(`${s.server.url}/api/v1/projects/${projectId}/commands`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          type: 'remove_project',
          commandId: 'remove',
          expectedRevision: revision,
        }),
      });
    expect((await remove()).ok).toBe(false);
    expect(s.db.prepare('SELECT deleted_at FROM projects WHERE id=?').pluck().get(projectId)).toBe(
      stamp,
    );
    expect.soft(routes()).toEqual(['/keep']);
    remember.run(projectId, '.', '/legacy', stamp);
    rmSync(image, { recursive: true });
    writeFileSync(image, 'automatic');
    if (mode === 'restart') await s.reopen();
    else expect((await remove()).status).toBe(200);
    expect(routes()).toEqual(['/keep']);
    expect(existsSync(image)).toBe(false);
    expect(existsSync(manual)).toBe(true);
    expect(s.db.prepare('SELECT 1 FROM proof_visual_snapshots WHERE id=?').get(id)).toBeUndefined();
  },
);

browserTest(
  'soft deletion cancels a later batch and removes only the project’s published automatic snapshots',
  async () => {
    const s = await setup();
    const project = await s.repo.createProject({ name: 'Automatic' });
    assert(project.ok);
    const { projectId, revision } = project.project;
    const root = join(s.root, 'other');
    repository(root, previewFiles);
    await s.ws.bind(projectId, root);
    const other = await s.session(projectId);
    const { sessionId } = other;
    const runId = await s.finishRun({ 'Page.tsx': 'one' }, other);
    const offer = await vi.waitUntil(
      async () => (await s.ws.projectAutoCapture!(projectId)).currentOffer,
      WAIT,
    );
    await s.ws.decideProjectAutoCapture!(projectId, {
      action: 'approve',
      operationId: 'approve',
      expectedHash: offer.scopeHash,
      expectedRevision: 0,
      sessionId,
      runId,
      candidateId: offer.candidateId,
    });
    await vi.waitUntil(
      () =>
        s.db
          .prepare("SELECT 1 FROM proof_auto_runs WHERE run_id=? AND state='completed'")
          .get(runId),
      LOW_PRIORITY,
    );
    const bundle = await s.bundle(runId, sessionId);
    const id = bundle.captures[0]!.head.captureId;
    const folder = join(
      s.root,
      'workspace',
      '.corral-state',
      'proof-brief',
      'images',
      createHash('sha256').update(sessionId).digest('hex'),
    );
    expect(existsSync(join(folder, id + '.png'))).toBe(true);
    const next = await s.finishRun({ 'Page.tsx': 'two' }, other);
    await vi.waitUntil(
      () =>
        s.db
          .prepare("SELECT 1 FROM proof_auto_attempts WHERE run_id=? AND state='running'")
          .get(next),
      WAIT,
    );
    const response = await s.read(s.server.url + '/api/v1/projects/' + projectId + '/commands', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        type: 'remove_project',
        commandId: 'remove',
        expectedRevision: revision,
      }),
    });
    expect(response.status).toBe(200);
    expect(existsSync(join(folder, id + '.png'))).toBe(false);
    expect(
      (
        await s.read(
          s.server.url + '/api/v1/sessions/' + sessionId + '/proof-brief/captures/' + id + '/image',
        )
      ).status,
    ).toBe(404);
    for (const table of [
      'proof_auto_runs',
      'proof_auto_attempts',
      'proof_visual_conditions',
      'proof_visual_snapshots',
      'proof_visual_diffs',
      'proof_session_capture_clock',
      'project_auto_capture',
    ])
      expect(
        s.db
          .prepare('SELECT count(*) FROM ' + table)
          .pluck()
          .get(),
      ).toBe(0);
  },
);

browserTest(
  'blocks a changed disposable entry at the dispatch gate and publishes nothing',
  async () => {
    const s = await setup((root) => ({
      ...previewFiles,
      'app.cjs': `require('node:fs').writeFileSync(${JSON.stringify(join(root, 'ran'))},'yes');process.exit(0)`,
    }));
    const run = await s.finishRun({ 'Page.tsx': 'first' });
    const shared = s.files.sharedConfig;
    const execute = shared.execution.bind(shared);
    const tamper = vi
      .spyOn(shared, 'execution')
      .mockImplementation((scope, kind, id, definition, command, options) => {
        if (options?.autoCapture && options.launchRoot && !options.readTree)
          writeFileSync(join(options.launchRoot, 'app.cjs'), previewFiles['app.cjs']);
        return execute(scope, kind, id, definition, command, options);
      });
    await approveCapture(s, run);
    const result = await captureEnded(s, run, 'failed');
    expect(result.autoCapture?.failureStage).toBe('start');
    expect(
      s.db.prepare("SELECT count(*) FROM proof_auto_attempts WHERE state='failed'").pluck().get(),
    ).toBe(2);
    expect(existsSync(join(s.root, 'ran'))).toBe(false);
    expect(s.db.prepare('SELECT count(*) FROM proof_visual_snapshots').pluck().get()).toBe(0);
    tamper.mockRestore();
  },
);

it('rejects a stale saved command before approval and shows the reviewed replacement in settings', async () => {
  const s = await setup({ 'app.cjs': 'process.exit(1)', 'other.cjs': 'process.exit(1)' });
  const configure = (revision: number, command: string) =>
    s.files.configureProjectTools('default', revision, {
      checks: [],
      lspServers: [],
      previewServices: [{ id: 'app', command }],
    });
  configure(0, 'node app.cjs');
  const runId = await s.finishRun({ 'Page.tsx': 'view' });
  const first = await vi.waitUntil(
    async () => (await s.ws.projectAutoCapture!('default')).currentOffer,
    WAIT,
  );
  configure(1, 'node other.cjs');
  const request = {
    operationId: 'approve',
    action: 'approve' as const,
    sessionId: s.sessionId,
    runId,
    expectedRevision: 0,
    expectedHash: first.scopeHash,
    candidateId: first.candidateId,
  };
  await expect(s.ws.decideProjectAutoCapture!('default', request)).rejects.toMatchObject({
    status: 409,
  });
  const current = await s.ws.projectAutoCapture!('default');
  expect(current.currentOffer?.recipe.command).toBe('node other.cjs');
  expect(current.currentOffer?.scopeHash).not.toBe(first.scopeHash);
  const brief = await s.ws.proofBrief(s.sessionId, 'en', { readOnly: true });
  expect(brief.autoCapture?.offer).toEqual(current.currentOffer);
  expect(brief.autoCapture?.candidateId).toBe(current.currentOffer?.candidateId);
  expect((await s.bundle(runId)).autoCapture?.offer).toEqual(current.currentOffer);
  expect(s.db.prepare('SELECT count(*) FROM proof_auto_attempts').pluck().get()).toBe(0);
});

function proofDesktop() {
  type Capture = Parameters<DesktopProofCapture['capture']>[0];
  const state = {
    available: true,
    cleanupFailsAt: 0,
    readinessFailsAt: 0,
    colors: [] as number[],
    probes: 0,
    blocked: [] as number[],
    captures: [] as Capture[],
    responses: [] as number[],
  };
  const browser = { browserKind: 'electron-chromium', browserVersion: 'chrome-1/electron-2' };
  const channel = createDesktopProofCaptureChannel((message) => {
    const { requestId, capture, type } = message as {
      requestId: string;
      capture: Capture;
      type: string;
    };
    const reply = (result: unknown) =>
      channel.receive({ type: 'proof-capture-reply', requestId, ok: true, result });
    if (type === 'proof-capture-preflight') {
      state.probes++;
      reply(
        state.available
          ? { ...browser, available: true, platform: 'linux' }
          : { available: false, platform: 'darwin', reason: 'unsupported_platform' },
      );
      return;
    }
    if (type !== 'proof-capture-run') return;
    const warm =
      capture.variants.length === 1 &&
      capture.variants[0]?.viewport.width === 1280 &&
      capture.shortWait;
    if (!warm) state.captures.push(capture);
    if (!warm && state.readinessFailsAt === state.captures.length) {
      channel.receive({
        type: 'proof-capture-reply',
        requestId,
        ok: false,
        error: { code: 'readiness_failed', stage: 'readiness', cleanupConfirmed: true },
      });
      return;
    }
    const probe = (secret: string) =>
      new Promise<number>((resolve, reject) => {
        httpRequest(
          capture.proxyUrl,
          {
            path: capture.url,
            headers: { host: new URL(capture.url).host, 'x-corral-preview': secret },
          },
          (response) => {
            response.resume();
            resolve(response.statusCode!);
          },
        )
          .on('error', reject)
          .end();
      });
    void Promise.all([probe('wrong'), probe(requestId)]).then(
      (codes) => {
        if (!warm) state.responses.push(...codes);
        const color = warm ? 100 : (state.colors.shift() ?? 0);
        const image = (width: number, height: number) => {
          const png = new PNG({ width, height });
          png.data.fill(color);
          return PNG.sync.write(png).toString('base64');
        };
        const variants = capture.screens?.flatMap(() => capture.variants) ?? capture.variants;
        const selected = capture.variantIndices?.map((i) => variants[i]!) ?? variants;
        reply({
          ...browser,
          cleanupConfirmed: !!warm || state.cleanupFailsAt !== state.captures.length,
          images: selected.map(({ viewport: { width, height } }) => ({
            width,
            height,
            ...(capture.screens ? { observation: {} } : {}),
            blockedExternalRequests: warm ? 0 : (state.blocked.shift() ?? 0),
            pngBase64: image(width, height),
            stability: 'stable',
          })),
        });
      },
      () => channel.disconnect(),
    );
  });
  return { state, channel, browser };
}

const servedHtml = {
  ...previewFiles,
  'app.cjs': `require('node:http').createServer((req,res)=>res.setHeader('content-type','text/html').end(require('node:fs').readFileSync('index.html'))).listen(+process.env.PORT,process.env.HOST)`,
};

const openCoupon = {
  route: '/index.html',
  actions: [{ kind: 'click', role: 'button', name: 'Coupon' }],
  ready: { text: 'Discount' },
  focus: 'Updated coupon label',
  reason: 'The text is inside a dialog.',
  files: ['index.html', 'other.html', 'not-changed.html'],
};

function enableScreenProposals() {
  vi.stubEnv('CORRAL_SCREEN_PROPOSALS', '1');
  cleanups.push(() => {
    vi.unstubAllEnvs();
  });
}

async function reportedRun(
  s: AutoFixture,
  edits: Record<string, string>,
  args: Record<string, unknown>,
) {
  const run = await s.start(async (host) => {
    for (const [file, contents] of Object.entries(edits))
      writeFileSync(join(s.copy!, file), contents);
    const report = await host.invokeTool({ name: 'show_screens', args });
    expect(report.ok).toBe(true);
  });
  return s.ended(run);
}
const declaredRun = (
  s: AutoFixture,
  edits: Record<string, string>,
  screens: unknown[],
  launch?: Record<string, unknown>,
) => reportedRun(s, edits, { screens, ...(launch && { launch }) });

it('keeps a no visible change report as a private judgment without hiding pages the host detected', async () => {
  enableScreenProposals();
  const s = await setup({ ...previewFiles, 'worker.py': 'before' });
  const noVisibleChange = 'Only the retry interval changed.';
  const backend = await reportedRun(s, { 'worker.py': 'after' }, { noVisibleChange });
  expect((await captureEnded(s, backend, 'skipped')).autoCapture).toMatchObject({
    skipCode: 'no_visual_changes',
    screenReport: 'no_visible_change',
    noVisibleChange,
  });
  const omitted = (await captureEnded(s, await s.finishRun({ 'worker.py': 'again' }), 'skipped'))
    .autoCapture;
  expect(omitted).not.toHaveProperty('noVisibleChange');
  expect(omitted).not.toHaveProperty('uncapturedProposals');

  // A server file is no screen file to the host, but the suggested path makes the run a candidate.
  const server = await reportedRun(
    s,
    { 'worker.py': 'served' },
    { screens: [{ route: '/orders', focus: 'Team', reason: 'New label', files: ['worker.py'] }] },
  );
  const suggested = (await captureEnded(s, server, 'skipped')).autoCapture;
  expect(suggested).toMatchObject({
    screenReport: 'present',
    offer: { runId: server, screens: [{ route: '/orders', files: ['worker.py'] }] },
  });
  expect(suggested).not.toHaveProperty('uncapturedProposals');
  expect(JSON.stringify(await s.recordedProof(server))).not.toContain('/orders');

  // The host found a changed page, so the agent's word changes neither the offer nor its coverage.
  const page = await reportedRun(s, { 'Page.tsx': 'one' }, { noVisibleChange });
  const declared = (await captureEnded(s, page, 'skipped')).autoCapture;
  expect(declared).toMatchObject({ screenReport: 'no_visible_change', noVisibleChange });
  expect(declared?.offer?.runId).toBe(page);
  expect(declared?.offer?.screens).toBeUndefined();
  expect(JSON.stringify(await s.recordedProof(page))).not.toContain(noVisibleChange);

  const silent = await s.finishRun({ 'Page.tsx': 'two' });
  const { offer, unselectedDetails, routeSource } =
    (await captureEnded(s, silent, 'skipped')).autoCapture ?? {};
  expect(offer?.recipe).toEqual(declared?.offer?.recipe);
  expect({ unselectedDetails, routeSource }).toEqual({
    unselectedDetails: declared?.unselectedDetails,
    routeSource: declared?.routeSource,
  });
  await s.reopen();
  for (const run of [backend, page])
    expect((await s.bundle(run)).autoCapture).toMatchObject({ noVisibleChange });
});

const readBrief = async (s: AutoFixture, runId?: string) =>
  (
    await s.ws.proofBrief(s.sessionId, 'en', {
      readOnly: true,
      includeDetails: true,
      ...(runId ? { runId } : {}),
    })
  ).details?.presentation;

it('fills a composed brief with captures and values the host can confirm, and marks the rest', async () => {
  enableScreenProposals();
  const { state, channel } = proofDesktop();
  const s = await setup(
    {
      ...servedHtml,
      'index.html': 'old',
      'templates/cart.html': '<h1>{{title}}</h1>',
      'coupon.ts': 'const max = 14;\nconst width = 30;\nconst limit = 3;\n',
    },
    true,
    undefined,
    channel,
  );
  state.colors.push(0, 255);
  const row = (before: string | undefined, after: string | undefined) => ({
    label: `${before} to ${after}`,
    ...(before ? { before } : {}),
    ...(after ? { after } : {}),
    path: 'coupon.ts',
  });
  const title = 'Coupons now take up to 30% off';
  const brief = {
    title,
    sections: [
      {
        grid: ['dialog rule', 'dialog cart'],
        blocks: [
          { id: 'dialog', kind: 'screen', screen: 1 },
          {
            id: 'rule',
            kind: 'values',
            rows: [
              row('14', '30'),
              row('3', '7'),
              row('30', '70'),
              row(undefined, 'late'),
              row(undefined, 'max'),
            ],
          },
          { id: 'cart', kind: 'screen', screen: 2, fallback: 'words' },
          { id: 'words', kind: 'text', text: 'The cart shows the same discount.' },
        ],
      },
    ],
  };
  const screens = [
    { ...openCoupon, files: ['index.html'] },
    {
      ...openCoupon,
      route: '/iframe.html?id=cart--coupon&viewMode=story',
      files: ['templates/cart.html'],
    },
  ];
  const first = await reportedRun(
    s,
    {
      'index.html': 'new',
      'templates/cart.html': '<h2>{{title}}</h2>',
      'coupon.ts':
        'const max = 30;\nconst width = 70;\nconst limit = 9;\nconst late = 7;\nconst five = 5;\n',
    },
    { screens, brief },
  );
  await captureEnded(s, first, 'skipped');
  const parts = async (runId?: string) =>
    (await readBrief(s, runId))?.composition?.sections[0]?.cells.map(({ part }) => part);
  expect(await parts()).toMatchObject([
    { id: 'dialog', pairs: [], gap: { state: 'approval' } },
    { id: 'rule' },
    { id: 'cart', pairs: [], fallback: { id: 'words' } },
  ]);
  await approveCapture(s, first);
  await captureEnded(s, first);
  const [dialog, rule, cart] = (await parts()) ?? [];
  assert(dialog?.kind === 'screen' && rule?.kind === 'values' && cart?.kind === 'screen');
  expect(dialog.pairs.length).toBeGreaterThan(0);
  expect(dialog.pairs.every(({ screen }) => screen?.route === '/index.html')).toBe(true);
  expect(dialog).not.toHaveProperty('gap');
  // Digits inside 30 and 70, or in unrelated lines, confirm nothing about 3 becoming 7.
  expect(rule.rows.map(({ source }) => source?.text)).toEqual([
    'const max = 30;',
    undefined,
    'const width = 70;',
    'const late = 7;',
    undefined,
  ]);
  expect(cart).toMatchObject({
    pairs: [],
    gap: { state: 'missed', reason: 'incompatible' },
    fallback: { kind: 'text' },
  });
  expect((await readBrief(s))?.composition?.title).toBe(title);
  expect((await readBrief(s))?.uncovered).toEqual({ paths: ['templates/cart.html'], count: 1 });
  expect(JSON.stringify(await s.recordedProof(first))).not.toContain(title);

  await s.ended(await s.start(() => rmSync(join(s.copy!, 'coupon.ts'))));
  expect(await readBrief(s)).not.toHaveProperty('chapters');
  await s.finishRun({ 'coupon.ts': 'const max = 14;\nconst width = 30;\nconst limit = 3;\n' });
  const last = await reportedRun(
    s,
    { 'pay.ts': 'retry();\n' },
    {
      brief: {
        title: 'Payments retry',
        sections: [{ blocks: [{ id: 'code', kind: 'code', path: 'pay.ts', line: 1 }] }],
      },
    },
  );
  const combined = await readBrief(s);
  expect(combined).not.toHaveProperty('composition');
  expect(combined?.chapters).toMatchObject([
    { runId: last, title: 'Payments retry', part: { path: 'pay.ts' } },
    { runId: first, title, files: { total: 3, later: 0, gone: 1 } },
  ]);
  expect(combined?.chapters?.[1]).not.toHaveProperty('part');
});

it('keeps a still relevant chapter photo with the same later-edit warning as the combined comparison', async () => {
  enableScreenProposals();
  const { state, channel } = proofDesktop();
  const path = 'src/coupon.ts';
  const s = await setup(
    { 'index.html': 'old', [path]: 'const max = 14;' },
    true,
    undefined,
    channel,
  );
  state.colors.push(0, 255, 0, 255, 0, 255);
  const title = 'Coupons now take up to 30% off';
  const first = await reportedRun(
    s,
    { 'index.html': 'new', [path]: 'const max = 30;' },
    {
      screens: [
        { ...openCoupon, files: ['index.html'] },
        { route: '/index.html', focus: 'Home', reason: 'New home', files: [] },
      ],
      brief: {
        title,
        sections: [
          {
            grid: ['code rule', 'home dialog'],
            blocks: [
              { id: 'code', kind: 'code', path },
              {
                id: 'rule',
                kind: 'values',
                rows: [{ label: 'Discount', path, before: '14', after: '30' }],
              },
              { id: 'home', kind: 'screen', screen: 2 },
              { id: 'dialog', kind: 'screen', screen: 1 },
            ],
          },
        ],
      },
    },
  );
  const { captures } = await captureEnded(s, first);
  expect(captures.some(({ screen }) => screen?.files.length === 0)).toBe(true);
  await captureEnded(s, await s.finishRun({ [path]: 'const max = 25;' }), 'skipped');
  const whole = await s.ws.proofBrief(s.sessionId, 'en', { readOnly: true, includeDetails: true });
  const expected = whole.visualCompare.pairs.filter(
    ({ screen }) => screen?.focus === openCoupon.focus,
  );
  expect(expected[0]?.reusedFrom?.changes).toEqual({ kind: 'changed', path, count: 1 });
  const presentation = whole.details?.presentation;
  expect(presentation?.chapters).toMatchObject([
    {
      runId: first,
      title,
      files: { total: 2, later: 1, gone: 0 },
      part: { id: 'dialog', kind: 'screen', pairs: expected },
    },
  ]);
  expect(presentation?.uncovered).toEqual({ paths: [path], count: 1 });
  await captureEnded(s, await s.finishRun({ 'index.html': 'changed again' }));
  expect(await readBrief(s)).not.toHaveProperty('chapters');
  expect((await readBrief(s, first))?.composition?.title).toBe(title);
});

it('keeps only confirmed chapter values that still match from the start of that run', async () => {
  enableScreenProposals();
  const path = 'coupon.ts';
  const rule = (max: number, limit: number, days = 14) =>
    `const max = ${max};\nconst limit = ${limit};\nconst days = ${days};\n`;
  const s = await setup({ [path]: rule(10, 1) });
  await s.finishRun({ [path]: rule(14, 3) });
  const first = await reportedRun(
    s,
    { [path]: rule(30, 7) },
    {
      brief: {
        title: 'Coupon limits',
        sections: [
          {
            blocks: [
              {
                id: 'limits',
                kind: 'values',
                rows: [
                  { label: 'Maximum', path, before: '14', after: '30' },
                  { label: 'Uses', path, before: '3', after: '7' },
                  { label: 'Unconfirmed', before: 'x', after: 'y' },
                ],
              },
            ],
          },
        ],
      },
    },
  );
  await s.finishRun({ [path]: '// revised\n' + rule(25, 7, 30) });
  expect((await readBrief(s))?.chapters).toMatchObject([
    {
      runId: first,
      part: {
        kind: 'values',
        rows: [
          {
            label: 'Uses',
            before: '3',
            after: '7',
            source: { path, line: 2, text: 'const limit = 7;' },
          },
        ],
      },
    },
  ]);
  await s.finishRun({ [path]: rule(25, 3) });
  expect(await readBrief(s)).not.toHaveProperty('chapters');
});

it('confirms only unambiguous value replacements and shows the actual match on long lines', async () => {
  enableScreenProposals();
  const rules = (updated: boolean) =>
    [
      ...(updated ? ['set(4);', 'set(7);'] : ['set(3);', 'set(6);']),
      '// Tiers',
      ...(updated ? ['tier(12);'] : ['tier(10);', '  tier(11);']),
      '// Unit',
      updated ? 'wait("8 s");' : 'wait("2 ms");',
      '// Batch',
      updated ? 'batch([15, 20]);' : 'batch([13, 14]);',
      '// Limits',
      ...(updated ? ['next();', '  const limit = 26;'] : ['const limit = 25;']),
      '// Terms',
      updated ? '𠀀42' : '𠀀41',
      '// Long change',
      ...Array.from({ length: 80 }, (_, i) => `const item${i} = ${updated ? 'true' : 'false'};`),
      `label(32, "${'할인🎫'.repeat(100)}", ${updated ? 32 : 31});`,
      '',
    ].join('\n');
  const s = await setup({ 'rules.ts': rules(false) });
  const rows = (pairs: [string, string][]) =>
    pairs.map(([before, after]) => ({
      label: before,
      before,
      after,
      path: 'rules.ts',
    }));
  await reportedRun(
    s,
    { 'rules.ts': rules(true) },
    {
      brief: {
        title: 'Rules',
        sections: [
          {
            blocks: [
              {
                id: 'limits',
                kind: 'values',
                rows: rows([
                  ['3', '7'],
                  ['6', '7'],
                  ['10', '12'],
                  ['2', '8'],
                  ['2 ms', '8 s'],
                  ['13', '15'],
                  ['13, 14', '15, 20'],
                  ['25', '26'],
                ]),
              },
              {
                id: 'label',
                kind: 'values',
                rows: rows([
                  ['31', '32'],
                  ['41', '42'],
                ]),
              },
            ],
          },
        ],
      },
    },
  );
  const [limits, label] =
    (await readBrief(s))?.composition?.sections[0]?.cells.map((c) => c.part) ?? [];
  assert(limits?.kind === 'values' && label?.kind === 'values');
  expect
    .soft(limits.rows.map(({ source }) => source?.text))
    .toEqual([
      undefined,
      'set(7);',
      undefined,
      undefined,
      'wait("8 s");',
      undefined,
      'batch([15, 20]);',
      'const limit = 26;',
    ]);
  expect(label.rows[1]?.source).toBeUndefined();
  const match = label.rows[0]?.source;
  expect(match).toMatchObject({
    line: 95,
    side: 'head',
    text: expect.stringMatching(/^….*", 32\);$/u),
  });
  expect(match?.text.length).toBeLessThanOrEqual(240);
  expect(match?.text).not.toMatch(/\p{Cs}/u);
});

it('skips a missing screen and unconfirmed values when picking a chapter example', async () => {
  enableScreenProposals();
  const s = await setup({
    ...servedHtml,
    'index.html': 'before',
    'limit.ts': 'const limit = 6;\n',
  });
  await s.finishRun({ 'readme.txt': 'Release' });
  const missed = await reportedRun(
    s,
    { 'index.html': 'after' },
    {
      screens: [openCoupon],
      brief: {
        title: 'Coupon dialog',
        sections: [
          {
            blocks: [
              { id: 'modal', kind: 'screen', screen: 1, fallback: 'words' },
              { id: 'words', kind: 'text', text: 'Apply coupons at checkout.' },
            ],
          },
        ],
      },
    },
  );
  await captureEnded(s, missed, 'skipped');
  expect.soft((await readBrief(s))?.chapters).toBeUndefined();
  const run = await reportedRun(
    s,
    { 'limit.ts': 'const limit = 9;\n' },
    {
      brief: {
        title: 'Raised limit',
        sections: [
          {
            blocks: [
              {
                id: 'limit',
                kind: 'values',
                rows: [{ label: 'Limit', before: '6', after: '8', path: 'limit.ts' }],
              },
            ],
          },
          { blocks: [{ id: 'actual', kind: 'code', path: 'limit.ts' }] },
        ],
      },
    },
  );
  expect((await readBrief(s))?.chapters).toMatchObject([
    { runId: run, part: { id: 'actual' } },
    { runId: missed, title: 'Coupon dialog' },
  ]);
});

it('shows the closest changed code when the proposed line names the enclosing function', async () => {
  enableScreenProposals();
  const source = (name: string, limit: number) =>
    `const name = "${name}";\n\nexport function check(n) {\n  return n <= ${limit};\n}\n`;
  const s = await setup({ 'limit.ts': source('old', 10), 'fixed.ts': 'const fixed = 10;' });
  const run = await reportedRun(
    s,
    { 'limit.ts': source('new', 20), 'default.ts': 'const limit = 20;' },
    {
      brief: {
        title: 'Raised limit',
        sections: [
          {
            grid: ['limit note', 'fixed initial'],
            blocks: [
              { id: 'initial', kind: 'code', path: 'default.ts' },
              { id: 'note', kind: 'text', text: 'The initial value matches the limit.' },
              { id: 'fixed', kind: 'code', path: 'fixed.ts' },
              { id: 'limit', kind: 'code', path: 'limit.ts', line: 3 },
            ],
          },
        ],
      },
    },
  );
  const result = await readBrief(s);
  const cells = result?.composition?.sections[0]?.cells;
  expect(cells?.map(({ part }) => part)).toMatchObject([
    { id: 'limit', excerpt: { after: [{ line: 4, text: '  return n <= 20;' }] } },
    { id: 'note' },
    { id: 'fixed', excerpt: null },
    { id: 'initial', excerpt: { after: [{ line: 1, text: 'const limit = 20;' }] } },
  ]);
  expect((await readBrief(s, run))?.composition?.sections[0]?.cells).toEqual(cells);
  expect(result?.uncovered).toBeUndefined();
});

it('keeps diagram sources from the described run after an introductory section', async () => {
  enableScreenProposals();
  const s = await setup({ 'pay.ts': 'charge();\n' });
  await s.finishRun({ 'pay.ts': 'retry();\n' });
  const run = await reportedRun(
    s,
    { 'pay.ts': 'queue();\n' },
    {
      brief: {
        title: 'Queue payments',
        sections: [
          { blocks: [{ id: 'intro', kind: 'text', text: 'No more synchronous retries.' }] },
          {
            blocks: [
              {
                id: 'payment',
                kind: 'diagram',
                nodes: [{ nodeId: 'pay', label: 'Queue', beforeLabel: 'Retry', change: 'changed' }],
                edges: [],
                fileBindings: ['base', 'head'].map((side) => ({
                  nodeId: 'pay',
                  path: 'pay.ts',
                  line: 1,
                  side,
                })),
              },
            ],
          },
        ],
      },
    },
  );
  const combined = await readBrief(s);
  expect(combined?.chapters).toMatchObject([
    {
      runId: run,
      part: { kind: 'diagram' },
      sources: [
        { path: 'pay.ts', line: 1, side: 'base', text: 'retry();' },
        { path: 'pay.ts', line: 1, side: 'head', text: 'queue();' },
      ],
    },
  ]);
  expect(combined?.excerpts[0]?.before[0]?.text).toBe('charge();');
});

it('keeps a proposed explanation out of an unchanged comparison', async () => {
  enableScreenProposals();
  const s = await setup({ 'limit.py': 'MAX_RETRIES = 2\n' });
  const run = await reportedRun(
    s,
    {},
    {
      brief: {
        title: 'Retry more often',
        sections: [{ blocks: [{ id: 'limit', kind: 'code', path: 'limit.py' }] }],
      },
    },
  );
  expect(await readBrief(s)).not.toHaveProperty('composition');
  expect(await readBrief(s, run)).not.toHaveProperty('composition');
});

it.each(['kept', 'edited again'])(
  'lists an earlier run in a combined brief when its files are %s',
  async (standing) => {
    const s = await setup({ 'pay.ts': 'charge();\n', 'log.ts': 'print();\n' });
    const told = (title: string, path: string) => ({
      brief: { title, sections: [{ blocks: [{ id: 'code', kind: 'code', path }] }] },
    });
    const kept = standing === 'kept';
    const first = await reportedRun(s, { 'pay.ts': 'retry();\n' }, told('Retry', 'pay.ts'));
    const second = await reportedRun(
      s,
      { 'log.ts': 'save();\n', ...(kept ? {} : { 'pay.ts': 'retry(3);\n' }) },
      told('Save logs', 'log.ts'),
    );
    const { chapters, uncovered } = (await readBrief(s)) ?? {};
    expect(chapters).toMatchObject([
      { runId: second, part: { kind: 'code', path: 'log.ts' } },
      { runId: first, files: { total: 1, later: kept ? 0 : 1, gone: 0 } },
    ]);
    expect(!!chapters?.[1]?.part).toBe(kept);
    const missing = kept ? [] : ['pay.ts'];
    expect(uncovered).toEqual(kept ? undefined : { paths: missing, count: 1 });
    expect((await readBrief(s, first))?.composition?.title).toBe('Retry');
    // A run without a brief keeps the ordinary comparison.
    const silent = await s.finishRun({ 'other.ts': 'one' });
    expect(await readBrief(s, silent)).not.toHaveProperty('composition');
    expect((await readBrief(s))?.uncovered).toEqual({
      paths: expect.arrayContaining(['other.ts', ...missing]),
      count: 1 + missing.length,
    });
  },
);

it('does not photograph unrendered server templates or start an invalid suggestion', async () => {
  const s = await setup({ 'templates/orders.html': '<h1>{{ title }}</h1>', 'app.py': 'pass' });
  const run = await s.finishRun({ 'templates/orders.html': '<h2>{{ title }}</h2>' });
  const raw = await captureEnded(s, run, 'skipped');
  expect(raw.autoCapture?.skipCode).toBe('template_source');
  expect(raw.autoCapture?.offer).toBeUndefined();
  const replaced = await s.finishRun({ 'templates/orders.html': '<h2>Orders</h2>' });
  const prior = await captureEnded(s, replaced, 'skipped');
  expect(prior.autoCapture?.skipCode).toBe('template_source');
  const invalid = await declaredRun(s, { 'app.py': 'print(1)' }, [openCoupon], {
    command: 'python3 app.py && echo extra',
  });
  const result = await captureEnded(s, invalid, 'skipped');
  expect(result.autoCapture?.skipCode).toBe('unsupported_launch');
  expect(result.autoCapture?.offer).toBeUndefined();
  expect(result.autoCapture?.uncapturedProposals).toEqual({
    runId: invalid,
    screens: [
      {
        route: '/index.html',
        actions: openCoupon.actions,
        ready: openCoupon.ready,
        focus: openCoupon.focus,
      },
    ],
  });
  expect(s.db.prepare('SELECT * FROM proof_auto_attempts').all()).toEqual([]);
});

it('lists a rendered template as an unverified file and an uncaptured static page as a route', async () => {
  enableScreenProposals();
  const { state, channel } = proofDesktop();
  const file = 'templates/orders.html';
  const s = await setup(
    {
      'app.cjs': previewFiles['app.cjs'],
      [file]: '<h1>{{ title }}</h1>',
      'other.html': 'Other',
    },
    true,
    undefined,
    channel,
  );
  state.colors.push(0, 255);
  const run = await declaredRun(
    s,
    { [file]: '<h2>{{ title }}</h2>', 'other.html': 'Updated' },
    [{ route: '/orders', focus: 'Orders', reason: 'New title', files: [file] }],
    { command: 'node app.cjs' },
  );
  await approveCapture(s, run);
  const { captures, autoCapture } = await captureEnded(s, run);
  expect(captures[0]?.route).toBe('/orders');
  expect(autoCapture?.unselectedDetails).toEqual([
    { name: '/other.html', reason: 'not_captured' },
    { name: file, reason: 'not_verified', claimed: true },
  ]);
  const legacy = [
    { name: '/other.html', reason: 'not_captured' },
    { name: '/' + file, reason: 'not_captured', claimed: true },
  ];
  s.db
    .prepare(
      `UPDATE proof_auto_runs SET plan_json=json_set(json_remove(plan_json,'$.templatesChecked'),
        '$.unselectedDetails',json(?),'$.unselectedScreens',json(?)) WHERE run_id=?`,
    )
    .run(JSON.stringify(legacy), JSON.stringify(legacy.map(({ name }) => name)), run);
  const restored = await s.ws.proofBrief(s.sessionId, 'en', {
    readOnly: true,
    includeDetails: true,
    runId: run,
  });
  expect(restored.autoCapture?.unselectedDetails).toEqual(autoCapture?.unselectedDetails);
  expect(restored.autoCapture?.unselectedScreens).toEqual(['/other.html', file]);
});

it('keeps the approved package preview when a screen report suggests the same start command', async () => {
  const { state, channel } = proofDesktop();
  const s = await setup(previewFiles, true, undefined, channel);
  state.colors.push(255, 0, 64, 0, 255);
  const first = await s.finishRun({ 'Page.tsx': 'first' });
  await approveCapture(s, first);
  await captureEnded(s, first);
  const next = await declaredRun(
    s,
    { 'Page.tsx': 'next' },
    [{ ...openCoupon, route: '/orders', files: ['Page.tsx'] }],
    { command: 'node app.cjs' },
  );
  const result = await captureEnded(s, next);
  expect(result.captures[0]?.route).toBe('/orders');
  expect(result.autoCapture?.offer).toBeUndefined();
});

it('does not serve a proposed server template through an unrelated static entry point', async () => {
  const s = await setup({ 'index.html': 'Home', 'templates/cart.html': '<h1>{{title}}</h1>' });
  const next = await declaredRun(
    s,
    { 'index.html': 'New home', 'templates/cart.html': '<h1>{{cart}}</h1>' },
    [{ ...openCoupon, route: '/templates/cart.html', files: ['templates/cart.html'] }],
  );
  const result = await captureEnded(s, next, 'skipped');
  expect(result.autoCapture?.skipCode).toBe('template_source');
  expect(result.autoCapture?.offer).toBeUndefined();
  const { details } = await s.ws.proofBrief(s.sessionId, 'en', {
    readOnly: true,
    includeDetails: true,
  });
  expect(details?.presentation?.excerpts.map(({ path }) => path)).toEqual([
    'templates/cart.html',
    'index.html',
  ]);
});

it('reopens a saved static screen when only its script changes', async () => {
  const { state, channel } = proofDesktop();
  const s = await setup(
    { 'index.html': '<script src="copy.js"></script>', 'copy.js': 'const label="First"' },
    true,
    undefined,
    channel,
  );
  state.colors.push(0, 255, 64, 0, 255);
  const first = await declaredRun(s, { 'copy.js': 'const label="Second"' }, [
    { ...openCoupon, files: ['copy.js'] },
  ]);
  await captureEnded(s, first);
  const again = await s.finishRun({ 'copy.js': 'const label="Third"' });
  const result = await captureEnded(s, again);
  expect(result.autoCapture?.routeSource).toBe('saved_method');
  expect(result.captures[0]?.screen?.actions).toEqual(openCoupon.actions);
  expect(result.captures[0]?.route).toBe('/index.html');
});

it('shows the path of a server template excluded from an otherwise usable static proposal', async () => {
  const { channel, state } = proofDesktop();
  state.colors.push(0, 255);
  const s = await setup(
    { 'index.html': 'Home', 'templates/cart.html': '<h1>{{title}}</h1>' },
    true,
    undefined,
    channel,
  );
  const next = await declaredRun(s, { 'index.html': 'New home' }, [
    openCoupon,
    { ...openCoupon, route: '/templates/cart.html', files: [] },
  ]);
  const result = await captureEnded(s, next);
  expect(result.captures.map((p) => p.route)).toEqual(['/index.html', '/index.html']);
  expect(result.autoCapture?.missedScreens).toMatchObject([
    { route: '/templates/cart.html', reason: 'incompatible' },
  ]);
});

browserTest(
  'approves a suggested installer only on disposable trees and rechecks dependency changes',
  async () => {
    const launch = {
      command: 'node app.js',
      cwd: 'web',
      installCommand: 'node install.cjs',
      dependencyFiles: ['web/deps.lock', 'web/install.cjs'],
    };
    const page = (text: string) => `
    const fs=require('fs');
    if(!fs.existsSync(require('path').join(require('os').homedir(), 'installed'))) process.exit(2);
    require('http').createServer((request,response)=>{
      response.setHeader('content-type','text/html');
      response.end(request.url==='/orders'?'<h1>Orders</h1><p>${text}</p>':'Home');
    }).listen(+process.env.PORT,process.env.HOST)`;
    const s = await setup({
      'web/app.js': page('Old code'),
      'web/deps.lock': 'one',
      'web/install.cjs': `const fs=require('fs');
      fs.writeFileSync(require('path').join(require('os').homedir(), 'installed'),fs.readFileSync('deps.lock'))`,
    });
    const screen = {
      route: '/orders',
      focus: 'Discount',
      reason: 'Updated orders',
      ready: { text: 'Orders' },
      files: ['web/app.js'],
    };
    const first = await declaredRun(s, { 'web/app.js': page('New code') }, [screen], launch);
    const pending = await captureEnded(s, first, 'skipped');
    const offer = pending.autoCapture?.offer;
    expect(offer?.recipe).toMatchObject({
      source: 'suggested',
      command: launch.command,
      cwd: 'web',
      installCommand: launch.installCommand,
      installCwd: 'web',
      installMayRunCode: true,
      installMayUseNetwork: true,
    });
    expect(s.db.prepare('SELECT * FROM proof_auto_attempts').all()).toEqual([]);
    await approveCapture(s, first, 0, true);
    const observed = await captureEnded(s, first);
    expect(observed.captures[0]?.pixelDiffRatio).toBeGreaterThan(0);
    expect(observed.captures[0]?.route).toBe('/orders');
    expect(JSON.stringify(publicProof(await s.ws.proofBrief(s.sessionId)))).not.toContain(
      'install.cjs',
    );
    expect(readFileSync(join(s.original, 'web/app.js'), 'utf8')).toBe(page('Old code'));
    expect(readFileSync(join(s.copy!, 'web/app.js'), 'utf8')).toBe(page('New code'));
    await s.reopen();
    const next = await declaredRun(s, { 'web/app.js': page('More details') }, [screen]);
    expect((await captureEnded(s, next)).captures[0]?.pixelDiffRatio).toBeGreaterThan(0);
    const changed = await declaredRun(s, { 'web/deps.lock': 'two', 'web/app.js': page('Bonus') }, [
      screen,
    ]);
    const review = await captureEnded(s, changed, 'skipped');
    expect(review.autoCapture?.offer?.scopeHash).not.toBe(offer?.scopeHash);
    expect(review.autoCapture?.offer?.changedReasons).toContain('dependencies_changed');
    expect(s.db.prepare('SELECT * FROM proof_auto_attempts WHERE run_id=?').all(changed)).toEqual(
      [],
    );
  },
);

it('stops using a broken saved launch and asks before starting a different service', async () => {
  const { state, channel } = proofDesktop();
  const s = await setup(
    { ...previewFiles, 'orders.cjs': previewFiles['app.cjs'] },
    true,
    undefined,
    channel,
  );
  state.colors.push(16, 240);
  const first = await declaredRun(
    s,
    { 'Page.tsx': 'first' },
    [{ ...openCoupon, route: '/orders', files: ['Page.tsx'] }],
    { command: 'node orders.cjs' },
  );
  await approveCapture(s, first);
  await captureEnded(s, first);
  const next = await s.finishRun({ 'Page.tsx': 'second', 'orders.cjs': 'process.exit(1)' });
  const offer = (await captureEnded(s, next, 'skipped')).autoCapture?.offer;
  expect(offer?.previousRecipe?.command).toBe('node orders.cjs');
  expect(offer?.recipe.command).toBe('node app.cjs');
  expect(offer?.changedReasons).toContain('command_changed');
  expect(
    s.db.prepare('SELECT state,failure_stage FROM proof_auto_attempts WHERE run_id=?').all(next),
  ).toEqual([{ state: 'failed', failure_stage: 'start' }]);
  expect(state.captures).toHaveLength(2);
});

it('turns a service preview into an approval candidate for a server-only edit', async () => {
  const s = await setup({ 'app.py': 'print("first")' });
  const screen = {
    route: '/orders',
    actions: [{ kind: 'click', role: 'DisclosureTriangle', name: 'Orders menu' }],
    focus: 'Order information',
    reason: 'Observed during the edit',
    files: [],
  };
  const run = await s.ended(
    await s.start(() => {
      writeFileSync(join(s.copy!, 'app.py'), 'print("next")');
      s.db
        .prepare(`INSERT INTO proof_run_preview_methods(run_id,session_id,method_json,recorded_at)
      SELECT id,session_id,?,? FROM runs WHERE session_id=?`)
        .run(JSON.stringify({ screen, launch: { command: 'python3 app.py' } }), stamp, s.sessionId);
    }),
  );
  const proposed = (await captureEnded(s, run, 'skipped')).autoCapture?.offer;
  expect(proposed).toMatchObject({
    routeSource: 'agent_navigation',
    route: '/orders',
    recipe: { source: 'suggested', command: 'python3 app.py', cwd: '.', installCommand: null },
    screens: [{ actions: screen.actions }],
  });
  expect(s.db.prepare('SELECT * FROM proof_auto_attempts').all()).toEqual([]);
});

function captureModel() {
  const fake = fakeOpenAI({ env: { OPENAI_API_KEY: 'fixture' } });
  cleanups.push(() => rmSync(fake.configDir, { force: true, recursive: true }));
  return fake;
}

const couponBrief = {
  title: 'Bigger coupon',
  sections: [{ blocks: [{ id: 'dialog', kind: 'screen', screen: 1 }] }],
};
async function changedCoupon(
  s: AutoFixture,
  model: ReturnType<typeof fakeOpenAI>,
  html: string,
  extra: Record<string, unknown> = {},
) {
  model.setResponses([
    () => {
      writeFileSync(join(s.copy!, 'index.html'), html);
      const report = { screens: [openCoupon], ...extra };
      return fauxAssistantMessage([fauxToolCall('show_screens', report)], {
        stopReason: 'toolUse',
      });
    },
    fauxAssistantMessage('Updated coupon copy'),
  ]);
  const run = await s.ended(await s.start(() => {}));
  const pending = await captureEnded(s, run, 'skipped');
  expect(pending.autoCapture?.offer).toMatchObject({
    guidedScreens: true,
    mayRetryScreens: true,
    screens: [{ route: '/index.html' }],
  });
  return run;
}

it('binds a screen sharing decision to the approved scope without granting a new launch', async () => {
  const { channel, state } = proofDesktop();
  state.colors = [0, 255];
  const s = await setup({ ...servedHtml, 'index.html': 'old' }, true, undefined, channel);
  const run = await s.finishRun({ ...servedHtml, 'index.html': 'new' });
  const approved = await approveCapture(s, run);
  await captureEnded(s, run);
  const option = {
    action: 'guidance' as const,
    operationId: 'share',
    expectedRevision: approved.revision,
    expectedHash: approved.scopeHash!,
    guidedScreens: true,
  };
  const decide = (request: typeof option) => s.ws.decideProjectAutoCapture!('default', request);
  await expect(decide({ ...option, expectedHash: 'c'.repeat(64) })).rejects.toThrow();
  const enabled = await decide(option);
  expect(enabled).toMatchObject({
    state: 'approved',
    guidedScreens: true,
    revision: 2,
    scopeHash: approved.scopeHash,
  });
  expect(await decide(option)).toEqual(enabled);
  await expect(decide({ ...option, operationId: 'old', guidedScreens: false })).rejects.toThrow();
  const disabled = await decide({
    ...option,
    operationId: 'hide',
    guidedScreens: false,
    expectedRevision: 2,
  });
  expect(disabled).toMatchObject({ guidedScreens: false, state: 'approved', revision: 3 });
  expect(state.captures).toHaveLength(2);
});

function chooseDialogSteps(
  ...names: string[]
): Parameters<ReturnType<typeof fakeOpenAI>['setResponses']>[0] {
  return names.map((name, index) => (context) => {
    const content = context.messages.find((message) => message.role === 'user')?.content;
    if (typeof content !== 'string') throw new Error('expected a text-only observation');
    const elements: { id: number; name: string }[] = JSON.parse(content).view.elements;
    const id = elements.find((item) => item.name === name)?.id;
    return fauxAssistantMessage(
      JSON.stringify(
        index === names.length - 1
          ? { kind: 'capture', id, focus: 'Updated code', reason: 'Dialog' }
          : { kind: 'click', id },
      ),
    );
  });
}

browserTest('reuses a dialog discovered after a rule-based capture showed no change', async () => {
  const model = captureModel();
  const page = (text: string) =>
    `<button onclick="document.querySelector('dialog').showModal()">Promo</button><dialog aria-label="Discount"><p>${text}</p></dialog>`;
  const s = await setup(
    { ...servedHtml, 'index.html': page('Before') },
    true,
    undefined,
    undefined,
    model,
  );
  const edit = (text: string) => () => {
    writeFileSync(join(s.copy!, 'index.html'), page(text));
    return fauxAssistantMessage('Changed the discount inside the dialog.');
  };
  model.setResponses([edit('First'), ...chooseDialogSteps('Promo', 'Discount')]);
  const first = await s.ended(await s.start(() => {}));
  await approveCapture(s, first, 0, true);
  const result = await captureEnded(s, first);
  expect(result.autoCapture).toMatchObject({ routeSource: 'agent_retry', screenCalls: 2 });
  expect(result.captures[0]?.pixelDiffRatio).toBeGreaterThan(0);
  model.setResponses([edit('Second')]);
  const next = await captureEnded(s, await s.ended(await s.start(() => {})));
  expect(next.autoCapture?.routeSource).toBe('saved_method');
  expect(next.captures[0]?.pixelDiffRatio).toBeGreaterThan(0);
  expect(model.seen.hostRequests).toHaveLength(2);
});

browserTest(
  'replaces a failed saved action and replays the correction after restart without more calls',
  async () => {
    const model = captureModel();
    const page = (text: string, old = false) => {
      const button = (name: string) =>
        `<button onclick="document.querySelector('dialog').showModal()">${name}</button>`;
      return `${old ? button('Coupon') : ''}${button('Promo')}<dialog aria-label="Discount"><h1>Discount</h1><p>${text}</p></dialog>`;
    };
    const s = await setup(
      { ...servedHtml, 'index.html': page('Before', true) },
      true,
      undefined,
      undefined,
      model,
    );
    const first = await changedCoupon(s, model, page('First', true));
    await approveCapture(s, first, 0, true);
    expect((await captureEnded(s, first)).captures[0]?.screen?.actions).toEqual(openCoupon.actions);
    const edit = (text: string) => () => {
      writeFileSync(join(s.copy!, 'index.html'), page(text));
      return fauxAssistantMessage('Updated the code inside the discount dialog.');
    };
    model.setResponses([edit('Second'), ...chooseDialogSteps('Promo', 'Discount')]);
    const next = await captureEnded(s, await s.ended(await s.start(() => {})));
    expect(next.autoCapture).toMatchObject({ routeSource: 'agent_retry', screenCalls: 2 });
    expect(next.captures[0]?.pixelDiffRatio).toBeGreaterThan(0);
    await s.reopen();
    model.setResponses([edit('Third')]);
    const last = await captureEnded(s, await s.ended(await s.start(() => {})));
    expect(last.autoCapture?.routeSource).toBe('saved_method');
    expect(last.captures[0]?.screen?.actions?.map((action) => action.name)).toEqual(['Promo']);
    expect(last.captures[0]?.pixelDiffRatio).toBeGreaterThan(0);
    expect(model.seen.hostRequests).toHaveLength(2);
  },
);

browserTest(
  'uses a single guided search to replay a menu and dialog from scratch on both trees and sizes',
  async () => {
    const model = captureModel();
    const page = (label: string) =>
      `<details><summary>Orders</summary><button onclick="document.querySelector('dialog').showModal()">Apply discount</button></details><dialog aria-label="Coupon details"><h1>${label}</h1></dialog>`;
    const s = await setup(
      { ...servedHtml, 'index.html': page('Old code') },
      true,
      undefined,
      undefined,
      model,
    );
    const run = await changedCoupon(s, model, page('New code'));
    model.setResponses(chooseDialogSteps('Orders', 'Apply discount', 'Coupon details'));
    await approveCapture(s, run, 0, true);
    const result = await captureEnded(s, run);
    expect(result.autoCapture).toMatchObject({ routeSource: 'agent_retry', screenCalls: 3 });
    expect(result.autoCapture?.lastScreen).toBeUndefined();
    expect(model.seen.hostRequests).toHaveLength(3);
    expect(result.captures).toHaveLength(2);
    for (const pair of result.captures) {
      expect(pair.screen?.actions?.map((action) => action.name)).toEqual([
        'Orders',
        'Apply discount',
      ]);
      expect(pair.pixelDiffRatio).toBeGreaterThan(0);
    }
    await s.reopen();
    expect((await s.ws.proofBrief(s.sessionId)).visualCompare.pairs).toEqual(result.captures);
  },
);

it('keeps the explored frame separate when a clean replay cannot start', async () => {
  const model = captureModel();
  const { channel, state } = proofDesktop();
  state.colors = [12, 82];
  state.readinessFailsAt = 3;
  const desktop: DesktopProofCapture = {
    preflight: channel.preflight,
    async capture(request, signal, id, guide) {
      const result = await channel.capture(request, signal, id);
      if (guide) {
        const image = result.images[0]!;
        const choice = await guide({
          text: 'Discount',
          pngBase64: image.pngBase64,
          actions: [],
          elements: [],
        });
        if (choice.kind !== 'capture') throw new Error('Expected a capture choice');
        image.observation = { guided: request.screens![0] };
        result.images = [image];
      } else for (const image of result.images) image.observation = { failure: 'missing' };
      return result;
    },
  };
  const s = await setup({ ...servedHtml, 'index.html': 'Before' }, true, undefined, desktop, model);
  const run = await changedCoupon(s, model, 'Discount');
  model.replyText('{"kind":"capture","focus":"Discount","reason":"Visible"}');
  await approveCapture(s, run, 0, true);
  const result = await captureEnded(s, run, 'skipped');
  expect(result.captures).toEqual([]);
  expect(result.autoCapture).toMatchObject({
    screenCalls: 1,
    screenFailure: 'replay',
    lastScreen: { route: '/index.html' },
    needsRoutePrompt: true,
  });
  const url = s.ws.proofCaptureImageUrl(s.sessionId, result.autoCapture!.lastScreen!.captureId);
  const png = PNG.sync.read(Buffer.from(await (await s.read(url)).arrayBuffer()));
  expect(png.data[0]).toBe(82);
});

browserTest(
  'keeps the last reached screen private after stopping and lets the user specify a route without another dispatch',
  async () => {
    const model = captureModel();
    const s = await setup(
      { ...servedHtml, 'index.html': '<h1>Before</h1>' },
      true,
      undefined,
      undefined,
      model,
    );
    const run = await changedCoupon(s, model, '<h1>After</h1>');
    model.replyText('{"kind":"stop"}');
    await approveCapture(s, run, 0, true);
    const result = await captureEnded(s, run, 'skipped');
    expect(result.captures).toEqual([]);
    expect(result.autoCapture).toMatchObject({
      screenFailure: 'stopped',
      screenCalls: 1,
      needsRoutePrompt: true,
      canRetry: true,
      lastScreen: { route: '/index.html' },
    });
    const { captureId } = result.autoCapture!.lastScreen!;
    const read = async () => s.read(s.ws.proofCaptureImageUrl(s.sessionId, captureId));
    expect((await read()).status).toBe(200);
    expect(JSON.stringify(publicProof(await s.ws.proofBrief(s.sessionId)))).not.toContain(
      captureId,
    );
    await s.reopen();
    expect((await read()).status).toBe(200);
    const oldMiss = { route: '/index.html', focus: openCoupon.focus, reason: 'stopped' };
    s.db
      .prepare(
        "UPDATE proof_auto_runs SET plan_json=json_set(plan_json,'$.missedScreens',json(?)) WHERE run_id=?",
      )
      .run(JSON.stringify([oldMiss]), run);
    const saved = (await s.ws.proofBrief(s.sessionId)).autoCapture;
    expect(saved?.missedScreens).toMatchObject([{ ...oldMiss, files: [] }]);
    expect(saved?.lastScreen?.captureId).toBe(captureId);
    s.db
      .prepare(
        "UPDATE proof_auto_runs SET plan_json=json_remove(plan_json,'$.missedScreens') WHERE run_id=?",
      )
      .run(run);
    expect((await s.ws.proofBrief(s.sessionId)).autoCapture?.lastScreen?.captureId).toBe(captureId);
    await s.ws.retryProofAutoCapture!(s.sessionId, {
      operationId: 'specified',
      runId: run,
      route: '/index.html',
    });
    expect((await captureEnded(s, run)).captures[0]?.pixelDiffRatio).toBeGreaterThan(0);
    expect(model.seen.hostRequests).toHaveLength(1);
    expect((await read()).status).toBe(404);
  },
);

browserTest(
  'compares the opened dialog when only the new text is ready and retains that distinction after restart',
  async () => {
    const modal = (label: string) =>
      `<button onclick="document.querySelector('dialog').showModal()">Coupon</button><dialog><h1>${label}</h1></dialog>`;
    const s = await setup({ 'index.html': modal('Coupon number') });
    const changed = 'Enter your discount code';
    const run = await declaredRun(s, { 'index.html': modal(changed) }, [
      { ...openCoupon, ready: { text: changed } },
    ]);
    const result = await captureEnded(s, run);
    expect(result.autoCapture?.screenFailure).toBeUndefined();
    expect(result.autoCapture?.screenRetried).toBeUndefined();
    expect(result.captures).toHaveLength(2);
    for (const pair of result.captures) {
      expect(pair).toMatchObject({
        routeSource: 'agent_proposal',
        readyOnlyAfter: true,
        stability: 'stable',
      });
      expect(pair.previousStateUnavailable).toBeUndefined();
      expect(pair.pixelDiffRatio).toBeGreaterThan(0);
    }
    await s.reopen();
    expect((await s.ws.proofBrief(s.sessionId)).visualCompare.pairs).toEqual(result.captures);
  },
);

browserTest(
  'opens a declared dialog only after approval and keeps unobserved changed pages despite claimed files',
  async () => {
    enableScreenProposals();
    const modal = (
      label: string,
    ) => `<button onclick="document.querySelector('dialog').showModal()">Coupon</button>
    <dialog>Discount <h1>${label}</h1></dialog>`;
    const s = await setup({
      ...servedHtml,
      'index.html': modal('Before'),
      'pages/other.tsx': 'other',
    });
    const run = await declaredRun(
      s,
      { 'index.html': modal('After'), 'pages/other.tsx': 'also changed' },
      [{ ...openCoupon, files: ['index.html', 'pages/other.tsx', 'not-changed.html'] }],
    );
    const pending = await captureEnded(s, run, 'skipped');
    expect(pending.autoCapture?.offer?.screens).toEqual([
      { ...openCoupon, files: ['index.html', 'pages/other.tsx'] },
    ]);
    expect(s.db.prepare('SELECT count(*) FROM proof_auto_attempts').pluck().get()).toBe(0);
    await approveCapture(s, run);
    const result = await captureEnded(s, run);
    expect(result.captures).toHaveLength(2);
    expect(result.captures[0]).toMatchObject({
      routeSource: 'agent_proposal',
      screen: { focus: openCoupon.focus },
    });
    expect(result.captures.every((pair) => (pair.pixelDiffRatio ?? 0) > 0)).toBe(true);
    expect(result.autoCapture?.unselectedDetails).toContainEqual({
      name: '/other',
      reason: 'not_captured',
      claimed: true,
    });
    expect(result.autoCapture?.screenRetried).not.toBe(true);
  },
);

browserTest(
  'keeps distinct states on the same route and never computes a diff for a missing earlier button',
  async () => {
    enableScreenProposals();
    const s = await setup({ 'index.html': '<h1>Previous Coupon</h1>' });
    const run = await declaredRun(
      s,
      { 'index.html': '<button onclick="this.textContent=&#39;Discount&#39;">Coupon</button>' },
      [openCoupon, { ...openCoupon, actions: [], ready: { text: 'Coupon' }, focus: 'New button' }],
    );
    const result = await captureEnded(s, run);
    expect(result.captures).toHaveLength(4);
    const previous = result.captures.filter((p) => p.previousStateUnavailable);
    expect(previous).toHaveLength(2);
    for (const pair of previous) {
      expect(pair.screen?.focus).toBe(openCoupon.focus);
      expect(pair.pixelDiffRatio).toBeUndefined();
      expect(
        s.db
          .prepare('SELECT 1 FROM proof_visual_diffs WHERE base_id=? AND head_id=?')
          .get(pair.base.captureId, pair.head.captureId),
      ).toBeUndefined();
    }
    expect(
      s.db.prepare('SELECT count(*) FROM proof_auto_attempts WHERE run_id=?').pluck().get(run),
    ).toBe(2);
    const revised = await s.finishRun({
      'index.html': '<button onclick="this.textContent=&#39;Discount code&#39;">Coupon</button>',
    });
    const replay = await captureEnded(s, revised);
    expect(replay.captures).toContainEqual(
      expect.objectContaining({
        routeSource: 'saved_method',
        screen: expect.objectContaining({ actions: openCoupon.actions }),
        pixelDiffRatio: expect.any(Number),
      }),
    );
  },
);

browserTest(
  'removes the failed trailing-slash proposal after the same page succeeds by its discovered path',
  async () => {
    const s = await setup({
      ...previewFiles,
      'app.cjs':
        "require('node:http').createServer((req,res)=>res.setHeader('content-type','text/html').end(require('node:fs').readFileSync('pages/checkout.tsx'))).listen(+process.env.PORT,process.env.HOST)",
      'pages/checkout.tsx': '<h1>Before</h1>',
    });
    const run = await declaredRun(s, { 'pages/checkout.tsx': '<h1>After</h1>' }, [
      { ...openCoupon, route: '/checkout/', files: ['pages/checkout.tsx'] },
    ]);
    await approveCapture(s, run);
    const result = await captureEnded(s, run);
    expect(result.captures[0]).toMatchObject({ route: '/checkout', routeSource: 'direct_file' });
    expect(result.autoCapture?.unselectedDetails ?? []).not.toContainEqual(
      expect.objectContaining({ name: '/checkout/', reason: 'failed' }),
    );
  },
);

browserTest(
  'retains an external agent failure without a replacement model or a home comparison',
  async () => {
    enableScreenProposals();
    const s = await setup({ ...servedHtml, 'index.html': '<h1>Before</h1>' });
    const run = await declaredRun(s, { 'index.html': '<h1>After</h1>' }, [openCoupon]);
    await captureEnded(s, run, 'skipped');
    s.db
      .prepare(
        "UPDATE runs SET snapshot_json=json_set(snapshot_json,'$.main.externalAgentId','acp') WHERE id=?",
      )
      .run(run);
    await approveCapture(s, run);
    const result = await captureEnded(s, run, 'skipped');
    expect(result.captures).toEqual([]);
    expect(result.autoCapture).toMatchObject({
      screenFailure: 'missing',
      screenCalls: 0,
      needsRoutePrompt: true,
      lastScreen: { route: '/index.html' },
    });
    expect(s.db.prepare('SELECT * FROM proof_screen_retries').all()).toEqual([]);
  },
);

browserTest(
  'does not replay an incorrect proposal on the earlier tree and falls back without a paid call in mock mode',
  async () => {
    enableScreenProposals();
    const s = await setup({ 'index.html': '<h1>Before</h1>' });
    const run = await declaredRun(s, { 'index.html': '<h1>After</h1>' }, [openCoupon]);
    const result = await captureEnded(s, run);
    expect(result.autoCapture).toMatchObject({
      screenFailure: 'missing',
      routeSource: 'direct_file',
      missedScreens: [
        {
          route: '/index.html',
          actions: openCoupon.actions,
          focus: openCoupon.focus,
          files: ['index.html'],
          reason: 'missing',
          reached: true,
        },
      ],
      lastScreen: { route: '/index.html' },
    });
    expect(result.autoCapture?.missedScreens?.[0]).not.toHaveProperty('viewports');
    const stop = result.autoCapture!.lastScreen!;
    const image = await s.read(s.ws.proofCaptureImageUrl(s.sessionId, stop.captureId));
    expect(image.status).toBe(200);
    expect(image.headers.get('content-type')).toContain('image/png');
    expect(JSON.stringify(publicProof(await s.ws.proofBrief(s.sessionId)))).not.toContain(
      openCoupon.focus,
    );
    expect(result.captures[0]?.pixelDiffRatio).toBeGreaterThan(0);
    expect(result.autoCapture?.unselectedDetails ?? []).not.toContainEqual(
      expect.objectContaining({ name: '/index.html', reason: 'failed' }),
    );
    expect(
      s.db.prepare('SELECT count(*) FROM proof_auto_attempts WHERE run_id=?').pluck().get(run),
    ).toBe(3);
    expect(s.db.prepare('SELECT * FROM proof_screen_retries').all()).toEqual([]);
  },
);

browserTest(
  'keeps the desktop state when a proposed button is missing only on mobile',
  async () => {
    enableScreenProposals();
    const page = (label: string) =>
      `<style>@media(max-width:600px){button{display:none}}</style><h1>${label}</h1><button onclick="this.textContent='Discount'">Coupon</button>`;
    const s = await setup({ 'index.html': page('Before') });
    const view = (id: string, viewport: string) => ({ id, kind: 'screen', screen: 1, viewport });
    const brief = {
      title: 'Discount',
      sections: [{ blocks: [view('desk', 'desktop'), view('phone', 'Mobile')] }],
    };
    const run = await reportedRun(
      s,
      { 'index.html': page('After') },
      { screens: [openCoupon], brief },
    );
    const result = await captureEnded(s, run);
    const cells = (await readBrief(s))?.composition?.sections[0]?.cells.map(({ part }) => part);
    expect(cells).toMatchObject([
      { id: 'desk', pairs: [{ viewport: { label: 'Desktop' } }] },
      {
        id: 'phone',
        pairs: [],
        gap: { state: 'missed', reason: 'missing', viewports: ['Mobile'] },
      },
    ]);
    const states = result.captures.filter((p) => p.screen);
    expect(states.map((p) => p.viewport.label)).toEqual(['Desktop']);
    expect(states[0]?.pixelDiffRatio).toBeGreaterThan(0);
    expect(result.captures.some((p) => !p.screen && p.viewport.label === 'Mobile')).toBe(true);
    expect(result.autoCapture?.screenFailure).toBe('missing');
    expect(result.autoCapture?.missedScreens).toMatchObject([
      { focus: openCoupon.focus, viewports: ['Mobile'] },
    ]);
  },
);

browserTest(
  'reports only the unreached state when two proposals share a path, and starts from its changed source',
  async () => {
    const page = (price: string) =>
      `<h1>${price}</h1><button onclick="document.querySelector('dialog').showModal()">Order</button><dialog></dialog><script src="offer.js"></script>`;
    const offer = (text: string) => `document.querySelector('dialog').textContent = '${text}';`;
    const s = await setup({ 'index.html': page('34,000'), 'offer.js': offer('Save 3,000') });
    const plain = { ...openCoupon, actions: [], ready: { text: '38,000' }, focus: 'New price' };
    const coupon = { ...openCoupon, focus: 'Larger coupon', files: ['offer.js'] };
    const run = await declaredRun(
      s,
      { 'index.html': page('38,000'), 'offer.js': offer('Save 5,000') },
      [plain, coupon],
    );
    const result = await captureEnded(s, run);
    expect(result.captures.some((pair) => pair.screen?.focus === plain.focus)).toBe(true);
    expect(result.autoCapture?.missedScreens).toMatchObject([
      { focus: coupon.focus, files: ['offer.js'], reason: 'missing' },
    ]);
    const { details, visualCompare } = await s.ws.proofBrief(s.sessionId, 'en', {
      readOnly: true,
      includeDetails: true,
    });
    expect(visualCompare.pairs.map((pair) => pair.screen?.focus)).toEqual([
      plain.focus,
      plain.focus,
    ]);
    expect(details?.presentation?.excerpts.map((item) => item.path)).toEqual([
      'offer.js',
      'index.html',
    ]);
  },
);

browserTest(
  'treats a corrected step as recovered but a plain replacement as a different screen',
  async () => {
    const model = captureModel();
    const page = (text: string) =>
      `<h1>${text}</h1><button onclick="document.querySelector('dialog').showModal()">Promo</button><dialog aria-label="Discount"><p>${text}</p></dialog>`;
    const s = await setup(
      { ...servedHtml, 'index.html': page('Before') },
      true,
      undefined,
      undefined,
      model,
    );
    const corrected = {
      ...openCoupon,
      actions: [{ kind: 'click', role: 'button', name: 'Promo' }],
      ready: undefined,
      files: ['index.html'],
    };
    const first = await changedCoupon(s, model, page('First'), { brief: couponBrief });
    model.replyText(JSON.stringify({ screens: [corrected] }));
    await approveCapture(s, first, 0, false);
    const recovered = await captureEnded(s, first);
    expect(recovered.autoCapture).toMatchObject({ routeSource: 'agent_retry' });
    expect(recovered.autoCapture).not.toHaveProperty('missedScreens');
    expect(recovered.autoCapture).not.toHaveProperty('screenFailure');
    expect(recovered.autoCapture?.unselectedDetails).toEqual([
      { name: 'index.html', reason: 'not_verified', claimed: true },
    ]);
    const dialog = async (run: string) =>
      (await readBrief(s, run))?.composition?.sections[0]?.cells[0]?.part;
    expect(await dialog(first)).toMatchObject({
      pairs: expect.arrayContaining([
        expect.objectContaining({
          screen: expect.objectContaining({ actions: corrected.actions }),
        }),
      ]),
    });

    model.setResponses([
      () => {
        writeFileSync(join(s.copy!, 'index.html'), page('Second'));
        return fauxAssistantMessage(
          [fauxToolCall('show_screens', { screens: [openCoupon], brief: couponBrief })],
          {
            stopReason: 'toolUse',
          },
        );
      },
      fauxAssistantMessage('Updated coupon copy'),
      fauxAssistantMessage(JSON.stringify({ screens: [{ ...corrected, actions: undefined }] })),
    ]);
    const second = await s.ended(await s.start(() => {}));
    const replaced = await captureEnded(s, second);
    expect(await dialog(second)).toMatchObject({
      pairs: [],
      gap: { state: 'missed', reason: 'missing' },
    });
    expect(replaced.captures[0]).toMatchObject({ routeSource: 'agent_retry' });
    expect(replaced.captures[0]?.pixelDiffRatio).toBeGreaterThan(0);
    expect(replaced.autoCapture?.missedScreens).toMatchObject([
      { focus: openCoupon.focus, actions: openCoupon.actions, reason: 'missing' },
    ]);
  },
);

browserTest('keeps a missed dialog when the retry opens a different changed feature', async () => {
  const model = captureModel();
  const page = (price: string) =>
    `<button onclick="document.querySelector('dialog').showModal()">Price</button><dialog>${price}</dialog><script src="coupon.js"></script>`;
  const s = await setup(
    { ...servedHtml, 'index.html': page('34,000'), 'coupon.js': "const discount = '3,000';" },
    true,
    undefined,
    undefined,
    model,
  );
  const coupon = { ...openCoupon, files: ['coupon.js'] };
  const price = {
    ...openCoupon,
    focus: 'Bag price',
    actions: [{ kind: 'click', role: 'button', name: 'Price' }],
    ready: undefined,
    files: ['index.html'],
  };
  model.setResponses([
    () => {
      assert(s.copy);
      writeFileSync(join(s.copy, 'coupon.js'), "const discount = '5,000';");
      writeFileSync(join(s.copy, 'index.html'), page('38,000'));
      return fauxAssistantMessage([fauxToolCall('show_screens', { screens: [coupon] })], {
        stopReason: 'toolUse',
      });
    },
    fauxAssistantMessage('Changed coupon and bag price'),
  ]);
  const run = await s.ended(await s.start(() => {}));
  await captureEnded(s, run, 'skipped');
  model.replyText(JSON.stringify({ screens: [price] }));
  await approveCapture(s, run, 0, false);
  const result = await captureEnded(s, run);
  expect(result.captures[0]?.screen?.focus).toBe(price.focus);
  expect(result.autoCapture?.screenCalls).toBe(1);
  expect(result.captures[0]?.pixelDiffRatio).toBeGreaterThan(0);
  expect(result.autoCapture?.missedScreens).toMatchObject([
    { focus: coupon.focus, files: coupon.files, reason: 'missing' },
  ]);
});

browserTest('captures a proposed static page when only its script changed', async () => {
  const page =
    '<button onclick="document.querySelector(\'dialog\').showModal()">Coupon</button><dialog></dialog><script src="offer.js"></script>';
  const offer = (text: string) => `document.querySelector('dialog').textContent = '${text}';`;
  const s = await setup({ 'index.html': page, 'offer.js': offer('Discount 3,000') });
  const run = await declaredRun(s, { 'offer.js': offer('Discount 5,000') }, [
    { ...openCoupon, files: ['offer.js'] },
  ]);
  const result = await captureEnded(s, run);
  expect(result.captures[0]).toMatchObject({ screen: { actions: openCoupon.actions } });
  expect(result.captures[0]?.pixelDiffRatio).toBeGreaterThan(0);
  expect(result.captures[0]?.changedRegions).toHaveLength(1);
  expect(result.autoCapture).not.toHaveProperty('missedScreens');
});

it('prefers the last observed proposal path for a shared stylesheet edit without replaying past actions', async () => {
  enableScreenProposals();
  const { state, channel } = proofDesktop();
  const page = '<link rel="stylesheet" href="style.css">';
  const s = await setup(
    { 'index.html': page, 'detail.html': page, 'style.css': 'body{}' },
    true,
    undefined,
    channel,
  );
  state.colors.push(0, 255, 0, 255, 0);
  const run = await declaredRun(s, { 'detail.html': page + 'detail' }, [
    { ...openCoupon, route: '/detail.html' },
  ]);
  await captureEnded(s, run);
  const second = await s.finishRun({ 'style.css': 'body{color:green}' });
  const next = await captureEnded(s, second);
  expect(next.autoCapture?.route).toBe('/detail.html');
  expect(next.captures.every((pair) => !pair.screen)).toBe(true);
});

it('keeps the most recent comparison per route and action across runs, independent of ready text', async () => {
  const { state, channel } = proofDesktop();
  const s = await setup(
    { 'index.html': 'home', 'checkout.html': 'checkout' },
    true,
    undefined,
    channel,
  );
  const checkout = { ...openCoupon, route: '/checkout.html' };
  const read = (runId?: string) =>
    s.ws.proofBrief(s.sessionId, 'en', { readOnly: true, includeDetails: true, runId });
  state.colors.push(255, 0, 128, 0, 0, 128, 255, 0, 64, 16, 0, 64);
  const first = await declaredRun(s, { 'checkout.html': 'one' }, [checkout]);
  const old = await captureEnded(s, first);
  const second = await s.finishRun({ 'index.html': 'two' });
  await captureEnded(s, second);
  const both = await read();
  expect(publicProof(both).visualCompare.pairs.map((p) => p.headTree)).toEqual([
    both.headTree,
    both.headTree,
  ]);
  expect(both.visualCompare.pairs.map((p) => p.route)).toEqual([
    '/index.html',
    '/index.html',
    '/checkout.html',
    '/checkout.html',
  ]);
  for (const pair of both.visualCompare.pairs.slice(0, 2)) {
    expect(pair.capturedRunNumber).toBe(2);
    expect(pair.reusedFrom).toBeUndefined();
  }
  for (const pair of both.visualCompare.pairs.slice(2)) {
    expect(pair.reusedFrom).toEqual({
      runId: first,
      runNumber: 1,
      forTree: both.headTree,
      changes: { kind: 'changed', path: 'index.html', count: 1 },
    });
  }
  expect((await read(first)).visualCompare.pairs).toEqual(old.captures);
  const third = await declaredRun(s, { 'checkout.html': 'three' }, [
    { ...checkout, ready: { text: 'New label' } },
  ]);
  await captureEnded(s, third);
  const latest = (await read()).visualCompare.pairs;
  expect(latest.map((p) => p.capturedRunNumber)).toEqual([3, 3, 2, 2]);
  expect(latest[0]?.screen?.ready).toEqual({ text: 'New label' });
  const fourth = await declaredRun(s, { 'checkout.html': 'four' }, [{ ...checkout, actions: [] }]);
  await captureEnded(s, fourth);
  const attempts = state.captures.length;
  expect((await read()).visualCompare.pairs.map((p) => p.capturedRunNumber)).toEqual([
    4, 4, 3, 3, 2, 2,
  ]);
  expect(state.captures).toHaveLength(attempts);
  expect((await read(second)).visualCompare.pairs.map((pair) => pair.route)).toEqual([
    '/index.html',
    '/index.html',
  ]);
});

it('drops the reverted dialog but keeps the home comparison after a partial undo', async () => {
  const { state, channel } = proofDesktop();
  const s = await setup(
    { 'index.html': 'home', 'checkout.html': 'checkout' },
    true,
    undefined,
    channel,
  );
  const read = (runId?: string) =>
    s.ws.proofBrief(s.sessionId, 'en', { readOnly: true, includeDetails: true, runId });
  state.colors.push(255, 0);
  const first = await declaredRun(s, { 'checkout.html': 'dialog' }, [
    { ...openCoupon, route: '/checkout.html' },
  ]);
  const dialog = await captureEnded(s, first);
  expect(dialog.captures[0]?.screen?.actions).toEqual(openCoupon.actions);
  state.colors.push(0, 0, 128);
  const second = await s.finishRun({ 'index.html': 'new home' });
  await captureEnded(s, second);
  const home = (await read()).visualCompare.pairs.filter((pair) => pair.route === '/index.html');
  expect(home).toHaveLength(2);
  state.colors.push(0, 255, 0);
  const third = await s.finishRun({ 'checkout.html': 'checkout' });
  const undo = await captureEnded(s, third);
  const whole = await read();
  expect(whole.visualCompare.pairs.map((pair) => [pair.route, pair.pixelDiffRatio])).toEqual([
    ['/checkout.html', 0],
    ['/checkout.html', 0],
    ['/index.html', 1],
    ['/index.html', 1],
  ]);
  expect(whole.visualCompare.pairs.slice(2)).toEqual(
    home.map((pair) => ({
      ...pair,
      reusedFrom: {
        runId: second,
        runNumber: 2,
        forTree: whole.headTree,
        changes: { kind: 'changed', path: 'checkout.html', count: 1 },
      },
    })),
  );
  expect(publicProof(whole).visualCompare.pairs.map((pair) => pair.headTree)).toEqual([
    whole.headTree,
    whole.headTree,
  ]);
  expect((await read(first)).visualCompare.pairs).toEqual(dialog.captures);
  expect((await read(third)).visualCompare.pairs).toEqual(undo.captures);
});

it('keeps a dynamic page unverified when a proposed literal sibling matches its pattern', async () => {
  enableScreenProposals();
  const { state, channel } = proofDesktop();
  const literal = 'app/orders/new/page.tsx',
    dynamic = 'app/orders/[id]/page.tsx';
  const s = await setup(
    { 'app.cjs': previewFiles['app.cjs'], [literal]: 'before', [dynamic]: 'before' },
    true,
    undefined,
    channel,
  );
  s.files.configureProjectTools('default', 0, {
    checks: [],
    lspServers: [],
    previewServices: [{ id: 'web', command: 'node app.cjs' }],
  });
  state.colors.push(0, 255);
  const run = await declaredRun(s, { [literal]: 'after', [dynamic]: 'after' }, [
    { ...openCoupon, route: '/orders/new', files: [literal, dynamic] },
  ]);
  await approveCapture(s, run);
  const result = await captureEnded(s, run);
  expect(result.autoCapture?.unselectedDetails).toContainEqual({
    name: dynamic,
    reason: 'not_captured',
    claimed: true,
  });
});

it('keeps identical proposed states alongside a changed fallback page after the longer check', async () => {
  enableScreenProposals();
  const { state, channel } = proofDesktop();
  const s = await setup({ 'index.html': 'before' }, true, undefined, channel);
  state.colors.push(0, 0, 0, 0, 0, 255);
  const run = await declaredRun(s, { 'index.html': 'after' }, [openCoupon]);
  const result = await captureEnded(s, run);
  expect(result.captures.filter((pair) => pair.screen && pair.pixelDiffRatio === 0)).toHaveLength(
    2,
  );
  expect(
    result.captures.filter(
      (pair) => pair.routeSource === 'direct_file' && pair.pixelDiffRatio === 1,
    ),
  ).toHaveLength(2);
  expect(result.autoCapture?.screenFailure).toBe('identical');
  expect(result.autoCapture?.missedScreens).toMatchObject([{ reason: 'identical' }]);
  expect(result.autoCapture?.lastScreen).toBeUndefined();
  expect(state.captures.filter((item) => item.longWait)).toHaveLength(2);
});

it('retakes both identical direct screens once, ignoring cached frames, before publishing the delayed change', async () => {
  const { state, channel } = proofDesktop();
  const s = await setup({ 'index.html': 'base' }, true, undefined, channel);
  state.colors.push(0, 255, 255, 255, 128);
  const first = await s.finishRun({ 'index.html': 'one' });
  const previous = await captureEnded(s, first);
  expect(previous.captures[0]!.pixelDiffRatio).toBe(1);
  const next = await s.finishRun({ 'index.html': 'two' });
  const result = await captureEnded(s, next);
  expect(result.captures[0]).toMatchObject({ relatedScreen: true, pixelDiffRatio: 1 });
  expect(result.captures[0]!.base.captureId).not.toBe(previous.captures[0]!.head.captureId);
  expect(state.captures.filter((c) => c.longWait)).toHaveLength(2);
  expect((await s.ws.proofBrief(s.sessionId)).visualCompare.pairs).toHaveLength(2);
});

it('rechecks the conversation and run baselines when a configured page shows the same loading screen on all three trees', async () => {
  const { state, channel } = proofDesktop();
  const page = 'app/checkout/page.tsx';
  const s = await setup(
    { 'app.cjs': previewFiles['app.cjs'], [page]: 'before' },
    true,
    undefined,
    channel,
  );
  s.files.configureProjectTools('default', 0, {
    checks: [],
    lspServers: [],
    previewServices: [{ id: 'app', command: 'node app.cjs' }],
    visualScenarios: [
      {
        scenarioId: 'checkout',
        name: 'Checkout',
        serviceCommandId: 'app',
        revision: 1,
        route: '/checkout',
        viewports: [{ label: 'Small', width: 320, height: 180 }],
        themes: ['light'],
        readiness: { kind: 'selector', value: 'body', timeoutMs: 3000 },
      },
    ],
  });
  await s.finishRun({ 'README.md': 'notes' });
  state.colors.push(0, 0, 0, 128, 128, 255);
  const run = await s.finishRun({ [page]: 'after' });
  await approveCapture(s, run);
  const result = await captureEnded(s, run);
  expect(state.captures.filter((c) => c.longWait)).toHaveLength(3);
  expect(result.captures[0]).toMatchObject({
    relatedScreen: true,
    routeSource: 'configured',
    pixelDiffRatio: 1,
  });
  const whole = await s.ws.proofBrief(s.sessionId);
  expect(whole.visualCompare.pairs[0]).toMatchObject({ relatedScreen: true, pixelDiffRatio: 1 });
});

it('keeps the two stable photos when the longer direct screen check also finds no change', async () => {
  const { state, channel } = proofDesktop();
  const s = await setup({ 'index.html': 'before' }, true, undefined, channel);
  const run = await s.finishRun({ 'index.html': 'same picture' });
  const result = await captureEnded(s, run);
  expect(state.captures).toHaveLength(4);
  expect(result.captures[0]).toMatchObject({ relatedScreen: true, pixelDiffRatio: 0 });
  expect(result.autoCapture?.needsRoutePrompt).not.toBe(true);
});

it('does not reuse a tree photographed at another origin or under the old stabilization rule', async () => {
  const { state, channel } = proofDesktop();
  const s = await setup({ 'index.html': 'before' }, true, undefined, channel);
  state.colors.push(0, 100, 0, 100, 255);
  const run = await s.finishRun({ 'index.html': 'one' });
  const first = await captureEnded(s, run);
  expect(
    s.db
      .prepare(`SELECT DISTINCT json_extract(recipe_json,'$.origin') origin,
    json_extract(recipe_json,'$.stabilityVersion') version FROM proof_visual_conditions`)
      .all(),
  ).toEqual([{ origin: 'http://proof.localhost', version: expect.any(Number) }]);
  s.db.exec(`UPDATE proof_visual_conditions SET recipe_json = CASE
    WHEN json_extract(recipe_json,'$.viewport.label')='Desktop'
    THEN json_set(recipe_json,'$.origin','http://proof.test')
    ELSE json_remove(recipe_json,'$.stabilityVersion') END`);
  expect((await s.bundle(run)).captures).toEqual(first.captures);
  const next = await s.finishRun({ 'index.html': 'two' });
  const second = await captureEnded(s, next);
  expect(state.captures).toHaveLength(5);
  expect(second.captures).toHaveLength(2);
  expect(second.captures[0]!.base.captureId).not.toBe(first.captures[0]!.head.captureId);
  expect((await s.ws.proofBrief(s.sessionId)).visualCompare.pairs).toHaveLength(2);
});

it('skips older commands without attempting them and compares the next edit using only the new approval', async () => {
  const { state, channel } = proofDesktop();
  const s = await setup(
    { ...previewFiles, 'new.cjs': previewFiles['app.cjs'] },
    true,
    undefined,
    channel,
  );
  const first = await s.finishRun({ 'Page.tsx': 'first' });
  const original = await approveCapture(s, first);
  expect(original.guidedScreens).toBe(true);
  await captureEnded(s, first);
  const changed = await s.finishRun({
    'package.json': JSON.stringify({ scripts: { dev: 'node new.cjs' } }),
    'Page.tsx': 'second',
  });
  const current = await approveCapture(s, changed, 1, false);
  expect(current.guidedScreens).toBe(false);
  const updated = await captureEnded(s, changed);
  const brief = await s.ws.proofBrief(s.sessionId, 'en', {
    runId: changed,
    readOnly: true,
    includeDetails: true,
  });
  expect(brief.referenceImages).toHaveLength(2);
  const head = brief.referenceImages![0]!;
  expect(head).toMatchObject({ kind: 'head_only', tree: brief.headTree, runId: changed });
  expect((await s.read(new URL(head.url, s.server.url).href)).status).toBe(200);
  expect(publicProof(brief)).not.toHaveProperty('referenceImages');
  expect(updated.captures).toEqual([]);
  expect(updated.autoCapture?.omitted).toEqual({
    sessionBase: 'scope_changed',
    runStart: 'scope_changed',
  });
  expect(updated.autoCapture?.failureStage).toBeUndefined();
  expect(
    s.db.prepare('SELECT tree FROM proof_auto_attempts WHERE run_id=?').pluck().all(changed),
  ).toEqual([
    s.db.prepare('SELECT run_end_tree FROM proof_auto_runs WHERE run_id=?').pluck().get(changed),
  ]);
  const third = await s.finishRun({ 'Page.tsx': 'third' });
  const next = await captureEnded(s, third);
  expect(next.autoCapture?.omitted).toEqual({ sessionBase: 'scope_changed' });
  expect(next.captures).toHaveLength(2);
  expect(state.captures).toHaveLength(4);
  const reverted = await s.finishRun({
    'package.json': previewFiles['package.json'],
    'Page.tsx': 'fourth',
  });
  const reused = (await captureEnded(s, reverted)).autoCapture;
  expect(reused?.offer).toBeUndefined();
  expect(reused).toMatchObject({ scopeHash: original.scopeHash, guidedScreens: false });
  expect(s.db.prepare('SELECT count(*) FROM project_auto_capture_grants').pluck().get()).toBe(2);
});

it('publishes conversation pairs when only the intermediate version could not start', async () => {
  const { channel } = proofDesktop();
  const s = await setup(previewFiles, true, undefined, channel);
  const broken = await s.finishRun({ 'app.cjs': 'process.exit(1)', 'Page.tsx': 'broken' });
  await approveCapture(s, broken);
  await captureEnded(s, broken, 'failed');
  const next = await s.finishRun({ 'app.cjs': previewFiles['app.cjs'], 'Page.tsx': 'fixed' });
  const result = await captureEnded(s, next);
  expect(result.autoCapture?.omitted).toEqual({ runStart: 'unavailable' });
  expect(result.captures).toHaveLength(0);
  const brief = await s.ws.proofBrief(s.sessionId);
  expect(brief.visualCompare.pairs).toHaveLength(2);
  expect(brief.autoCapture?.failureStage).toBeUndefined();
});

it('uses desktop proof for manual and automatic anonymous previews without a working Chrome and keeps the proxy private', async () => {
  vi.stubEnv('CORRAL_BROWSER_EXECUTABLE', process.execPath);
  cleanups.push(() => {
    vi.unstubAllEnvs();
  });
  const { state, channel } = proofDesktop();
  const s = await setup(
    {
      ...previewFiles,
      'app.cjs':
        "require('node:http').createServer((req,res)=>res.writeHead(req.headers['x-corral-preview']?403:200).end('Ready')).listen(+process.env.PORT,process.env.HOST)",
    },
    true,
    undefined,
    channel,
  );
  const first = await s.finishRun({ 'Page.tsx': 'one' });
  await approveCapture(s, first);
  const result = await captureEnded(s, first);
  expect(result.captures).toHaveLength(2);
  expect(
    s.db.prepare('SELECT DISTINCT browser_kind,browser_version FROM proof_visual_conditions').all(),
  ).toEqual([{ browser_kind: 'electron-chromium', browser_version: 'chrome-1/electron-2' }]);
  expect(state.captures[0]).toMatchObject({
    allowedOrigin: 'http://proof.localhost',
    url: 'http://proof.localhost/',
    stabilize: true,
    clock: { fixedTime: stamp },
  });
  const options = await s.ws.proofCaptureOptions(s.sessionId);
  const manual = await s.ws.captureProofBriefOnce(s.sessionId, {
    operationId: 'manual',
    candidateId: options.candidates[0]!.id,
    fingerprint: options.fingerprint,
    route: '/preview',
    themes: ['dark'],
    viewports: [{ width: 320, height: 180, label: 'Small' }],
    readiness: { kind: 'text', value: 'Ready', timeoutMs: 3000 },
    component: { selector: 'button', state: 'focus' },
  });
  expect(manual.pairs).toHaveLength(1);
  expect(state.captures[2]).toMatchObject({
    url: 'http://proof.localhost/preview',
    ready: { kind: 'text', value: 'Ready' },
    component: { selector: 'button', state: 'focus' },
    variants: [{ viewport: { width: 320, height: 180 }, theme: 'dark' }],
  });
  expect(state.captures[2]?.clock).toBeUndefined();
  expect(state.probes).toBe(2);
  expect(state.responses).toEqual([403, 200, 403, 200, 403, 200, 403, 200]);
});

it('publishes no partial desktop proof when teardown is unconfirmed', async () => {
  const { state, channel } = proofDesktop();
  state.cleanupFailsAt = 2;
  const s = await setup(previewFiles, true, undefined, channel);
  const first = await s.finishRun({ 'Page.tsx': 'one' });
  await approveCapture(s, first);
  const result = await captureEnded(s, first, 'cleanup_unconfirmed');
  expect(state.captures).toHaveLength(2);
  expect(result.autoCapture).toMatchObject({
    failureStage: 'cleanup',
    reason: 'cleanup_unconfirmed',
  });
  expect(s.db.prepare('SELECT count(*) FROM proof_visual_snapshots').pluck().get()).toBe(0);
  expect(result.captures).toHaveLength(0);
  expect(
    execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: s.original, encoding: 'utf8' }),
  ).not.toContain('auto-copies');
});

browserTest(
  'falls back to external Chromium then recaptures A, B and C on an electron-chromium switch',
  async () => {
    const { state, channel, browser } = proofDesktop();
    state.available = false;
    const s = await setup(previewFiles, true, undefined, channel);
    const first = await s.finishRun({ 'Page.tsx': 'one' });
    await approveCapture(s, first);
    const one = await captureEnded(s, first);
    expect(one.captures).toHaveLength(2);
    expect(state.captures).toHaveLength(0);
    browser.browserVersion = s.db
      .prepare('SELECT browser_version FROM proof_visual_conditions LIMIT 1')
      .pluck()
      .get() as string;
    state.available = true;
    const next = await s.finishRun({ 'Page.tsx': 'two' });
    const two = await captureEnded(s, next);
    expect(state.captures).toHaveLength(3);
    expect(two.captures[0]!.base.captureId).not.toBe(one.captures[0]!.head.captureId);
    expect(
      s.db
        .prepare(
          "SELECT count(DISTINCT tree) FROM proof_visual_snapshots s JOIN proof_visual_conditions c ON s.condition_id=c.id WHERE c.browser_kind='electron-chromium'",
        )
        .pluck()
        .get(),
    ).toBe(3);
    state.available = false;
    const third = await s.finishRun({ 'Page.tsx': 'three' });
    const three = await captureEnded(s, third);
    expect(three.captures[0]!.base.captureId).not.toBe(two.captures[0]!.head.captureId);
    expect(
      s.db.prepare('SELECT count(*) FROM proof_auto_attempts WHERE run_id=?').pluck().get(third),
    ).toBe(2);
    expect(state.captures).toHaveLength(3);
    expect(
      s.db
        .prepare(
          'SELECT count(*) FROM proof_visual_diffs d JOIN proof_visual_snapshots b ON d.base_id=b.id JOIN proof_visual_snapshots h ON d.head_id=h.id WHERE b.condition_id!=h.condition_id',
        )
        .pluck()
        .get(),
    ).toBe(0);
  },
);

browserTest('never preflights or sends authenticated proof to the desktop browser', async () => {
  const { state, channel } = proofDesktop();
  const s = await setup(
    {
      'app.cjs':
        "require('node:http').createServer((req,res)=>res.setHeader('content-type','text/html').end(req.headers.cookie==='fixture=synthetic'?'<button>Sign out</button>':'Anonymous')).listen(+process.env.PORT,process.env.HOST)",
    },
    true,
    undefined,
    channel,
  );
  s.files.configureProjectTools('default', 0, {
    checks: [],
    lspServers: [],
    previewServices: [{ id: 'serve', command: 'node app.cjs' }],
    visualScenarios: [
      {
        scenarioId: 'local',
        revision: 1,
        name: 'Account',
        serviceCommandId: 'serve',
        route: '/',
        themes: ['light'],
        viewports: [{ width: 320, height: 180, label: 'Small' }],
        readiness: { kind: 'text', value: 'Sign out', timeoutMs: 4000 },
      },
    ],
  });
  const tree = await s.ws.worktree(s.sessionId);
  assert(tree);
  const saved = await s.server.saveProofAuthState({
    selection: {
      projectId: 'default',
      sessionId: s.sessionId,
      scenarioId: 'local',
      scenarioRevision: 1,
      bindingId: tree.bindingId,
      copyGeneration: tree.copyGeneration,
      origin: 'http://localhost:4183',
      cookies: ['fixture'],
      localStorage: [],
      indexedDB: [],
      signedInText: 'Sign out',
    },
    source: { kind: 'page' },
    storageState: {
      cookies: [
        {
          name: 'fixture',
          value: 'synthetic',
          domain: 'localhost',
          expires: -1,
          path: '/',
          secure: false,
          httpOnly: true,
          sameSite: 'Lax',
        },
      ],
      origins: [],
    },
  });
  const { baseTree, headTree } = await s.ws.proofBrief(s.sessionId);
  const block = await s.ws.captureProofBrief(s.sessionId, 'local', undefined, {
    profileId: saved.profileId,
    baseTree,
    headTree,
  });
  expect(block).toMatchObject({ private: true, pairs: [{ private: true }] });
  expect(state.probes).toBe(0);
  expect(state.captures).toHaveLength(0);
});

const previewCli = { name: 'fixture-preview', version: '1.0.0', bin: { vite: 'serve.cjs' } };
const npmManifest = {
  private: true,
  name: 'preview',
  version: '1.0.0',
  scripts: { dev: 'vite', postinstall: 'exit 1' },
  dependencies: { 'fixture-preview': 'file:preview' },
};
const npmPackages = {
  '': npmManifest,
  'node_modules/fixture-preview': { ...previewCli, resolved: 'file:preview' },
};
const npmFiles = {
  ...previewFiles,
  '.gitignore': 'node_modules/\n',
  '.npmrc': 'install-links=true\n',
  'preview/package.json': JSON.stringify(previewCli),
  'preview/serve.cjs': "#!/usr/bin/env node\nrequire(process.cwd() + '/app.cjs')\n",
  'package.json': JSON.stringify(npmManifest),
  'package-lock.json': JSON.stringify({ lockfileVersion: 3, packages: npmPackages }),
  'local/package.json': JSON.stringify({
    name: 'fixture-local',
    version: '1.0.0',
    scripts: { install: 'exit 1' },
  }),
};

it.each([
  ['pnpm_frozen', 'npm_ci'],
  ['npm_ci', 'pnpm_frozen'],
] as const)('skips mixed trees and offers %s → %s only after a clean switch', async (from, to) => {
  const framework = (preparation: typeof from) => {
    const pnpm = preparation === 'pnpm_frozen';
    return {
      'package.json': JSON.stringify({
        packageManager: pnpm ? packageManager : 'npm@10.0.0',
        scripts: { dev: 'vite' },
      }),
      ...(pnpm
        ? { 'pnpm-lock.yaml': "lockfileVersion: '9.0'\nimporters:\n  .: {}\n" }
        : { 'package-lock.json': '{"lockfileVersion":3,"packages":{"":{}}}' }),
    };
  };
  const s = await setup(framework(from));
  const slots = vi.spyOn(s.files, 'backgroundCheckSlots').mockReturnValue(0);
  cleanups.push(() => {
    slots.mockRestore();
  });
  const first = await s.finishRun({ 'Page.tsx': 'one' });
  expect((await approveCapture(s, first)).approvedRecipe?.preparation).toBe(from);
  const copy = s.copy;
  assert(copy);
  const change = (root: string) => {
    rmSync(join(root, from === 'npm_ci' ? 'package-lock.json' : 'pnpm-lock.yaml'));
    for (const [path, contents] of Object.entries(framework(to)))
      writeFileSync(join(root, path), contents);
  };
  const mixed = await s.start(() => {
    change(copy);
    writeFileSync(join(copy, 'Page.tsx'), 'two');
  });
  await s.ended(mixed);
  const skipped = async (run: string) => {
    const { autoCapture } = await captureEnded(s, run, 'skipped');
    expect(autoCapture?.skipCode).toBe('no_preview_candidate');
    expect(autoCapture?.offer).toBeUndefined();
  };
  await skipped(mixed);
  await skipped(await s.finishRun({ 'Page.tsx': 'three' }));
  expect((await s.ws.proofCaptureOptions(s.sessionId)).candidates).toEqual([]);
  change(s.original);
  execFileSync('git', ['add', '-A'], { cwd: s.original });
  execFileSync(
    'git',
    [
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.test',
      'commit',
      '-qm',
      'switch manager',
    ],
    { cwd: s.original },
  );
  const fresh = await s.session('default');
  const runId = await s.finishRun({ 'Page.tsx': 'fresh' }, fresh);
  const offer = await vi.waitUntil(
    async () => (await s.bundle(runId, fresh.sessionId)).autoCapture?.offer,
    WAIT,
  );
  expect(offer).toMatchObject({
    changedReasons: ['install_changed'],
    recipe: { preparation: to },
    previousRecipe: { preparation: from },
  });
  expect((await s.ws.proofCaptureOptions(fresh.sessionId)).candidates).toMatchObject([
    { id: offer.candidateId, preparation: to, command: offer.recipe.command },
  ]);
  expect(s.db.prepare('SELECT count(*) FROM proof_auto_attempts').pluck().get()).toBe(0);
});

it('does not let a stale saved pnpm scenario hide a clean migration to npm_ci', async () => {
  const { channel } = proofDesktop();
  const s = await setup(
    {
      'package.json': JSON.stringify({
        packageManager,
        scripts: { dev: 'vite' },
      }),
      'pnpm-lock.yaml': "lockfileVersion: '9.0'\nimporters:\n  .: {}\n",
    },
    true,
    undefined,
    channel,
  );
  const slots = vi.spyOn(s.files, 'backgroundCheckSlots').mockReturnValue(0);
  cleanups.push(() => {
    slots.mockRestore();
  });
  const first = await s.finishRun({ 'Page.tsx': 'one' });
  expect((await approveCapture(s, first)).approvedRecipe?.preparation).toBe('pnpm_frozen');
  const pnpmCandidate = (await s.ws.proofCaptureOptions(s.sessionId)).candidates[0];
  assert(pnpmCandidate);
  const generatedServiceId = `preview_${hashValue(['.', pnpmCandidate.command]).slice(0, 24)}`;
  s.files.configureProjectTools('default', 0, {
    checks: [],
    lspServers: [],
    previewServices: [{ id: generatedServiceId, command: pnpmCandidate.command }],
    visualScenarios: [
      {
        scenarioId: 'home_saved',
        name: 'Home',
        revision: 1,
        serviceCommandId: generatedServiceId,
        preparation: 'pnpm_frozen',
        route: '/',
        viewports: [{ label: 'Desktop', width: 1440, height: 900 }],
        themes: ['light'],
        readiness: { kind: 'selector', value: 'body', timeoutMs: 15000 },
      },
    ],
  });
  rmSync(join(s.original, 'pnpm-lock.yaml'));
  writeFileSync(
    join(s.original, 'package.json'),
    JSON.stringify({ packageManager: 'npm@10.0.0', scripts: { dev: 'vite' } }),
  );
  writeFileSync(join(s.original, 'package-lock.json'), '{"lockfileVersion":3,"packages":{"":{}}}');
  execFileSync('git', ['add', '-A'], { cwd: s.original });
  execFileSync(
    'git',
    [
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.test',
      'commit',
      '-qm',
      'migrate to npm with stale saved pnpm scenario',
    ],
    { cwd: s.original },
  );
  const fresh = await s.session('default');
  const runId = await s.finishRun({ 'Page.tsx': 'migrated' }, fresh);
  const offer = await vi.waitUntil(
    async () => (await s.bundle(runId, fresh.sessionId)).autoCapture?.offer,
    WAIT,
  );
  expect(offer).toMatchObject({
    changedReasons: ['install_changed'],
    recipe: { preparation: 'npm_ci' },
    previousRecipe: { preparation: 'pnpm_frozen' },
  });
  const options = await s.ws.proofCaptureOptions(fresh.sessionId);
  expect(options.candidates).toMatchObject([
    { id: offer.candidateId, preparation: 'npm_ci', command: offer.recipe.command },
  ]);
  const npmCandidate = options.candidates[0];
  assert(npmCandidate);
  const outcome = await s.ws
    .captureProofBriefOnce(fresh.sessionId, {
      operationId: 'save_migrated_npm',
      candidateId: npmCandidate.id,
      fingerprint: options.fingerprint,
      route: npmCandidate.route,
      readiness: npmCandidate.readiness,
      viewports: npmCandidate.viewports,
      themes: npmCandidate.themes,
      saveAs: 'Home npm',
    })
    .catch((error) => error);
  expect(String(outcome)).not.toContain('duplicate tool ID');
  expect(outcome).not.toBeInstanceOf(Error);
});

it.each(['npm-shrinkwrap.json', 'package-lock.json'])(
  'suggests npm_ci only with an unambiguous tracked root %s on both sides',
  async (lock) => {
    const s = await setup({
      'package.json': JSON.stringify({ scripts: { dev: 'vite' } }),
      [lock]: '{"lockfileVersion":3,"packages":{"":{}}}',
    });
    const first = await s.finishRun({ 'Page.tsx': 'one' });
    const offer = (await captureEnded(s, first, 'skipped')).autoCapture?.offer;
    expect(offer?.recipe).toMatchObject({
      preparation: 'npm_ci',
      installCommand: 'npm ci --ignore-scripts',
    });
    expect((await s.ws.proofCaptureOptions(s.sessionId)).candidates).toMatchObject([
      { framework: 'Vite', preparation: 'npm_ci' },
    ]);
    const mixed = await s.finishRun({ 'Page.tsx': 'two', 'yarn.lock': 'conflict' });
    expect((await captureEnded(s, mixed, 'skipped')).autoCapture?.offer).toBeUndefined();
    expect((await s.ws.proofCaptureOptions(s.sessionId)).candidates).toEqual([]);
    const restored = await s.start(() => {
      rmSync(join(s.copy!, 'yarn.lock'));
      writeFileSync(join(s.copy!, 'Page.tsx'), 'three');
    });
    await s.ended(restored);
    expect((await captureEnded(s, restored, 'skipped')).autoCapture?.offer).toBeUndefined();
  },
);

browserTest(
  'installs npm_ci once per anchor without scripts, reuses B for a dependency update and skips mixed managers',
  async () => {
    const s = await setup(npmFiles);
    const first = await s.finishRun({ 'Page.tsx': 'one' });
    const approved = await approveCapture(s, first);
    expect(approved.approvedRecipe).toMatchObject({
      preparation: 'npm_ci',
      installCommand: 'npm ci --ignore-scripts',
    });
    const one = await captureEnded(s, first);
    expect(one.captures).toHaveLength(2);
    const added = {
      ...npmManifest,
      dependencies: { ...npmManifest.dependencies, 'fixture-local': 'file:local' },
    };
    const second = await s.finishRun({
      'Page.tsx': 'two',
      'package.json': JSON.stringify(added),
      'package-lock.json': JSON.stringify({
        lockfileVersion: 3,
        packages: {
          ...npmPackages,
          '': added,
          'node_modules/fixture-local': { version: '1.0.0', resolved: 'file:local' },
        },
      }),
      'app.cjs': "require('fixture-local/package.json');" + previewFiles['app.cjs'],
    });
    const two = await captureEnded(s, second);
    expect(two.autoCapture).toMatchObject({ state: 'approved', revision: 1 });
    expect(two.captures[0]!.base).toEqual(one.captures[0]!.head);
    expect(s.db.prepare('SELECT count(*) FROM proof_auto_attempts').pluck().get()).toBe(3);
    expect(s.db.prepare('SELECT count(*) FROM proof_visual_snapshots').pluck().get()).toBe(6);
    const changed = await s.start(() => {
      rmSync(join(s.copy!, 'package-lock.json'));
      rmSync(join(s.copy!, '.npmrc'));
      writeWorkspace(s.copy!);
      const manifest = JSON.parse(workspaceFiles['package.json']);
      manifest.scripts.dev = 'vite';
      writeFileSync(join(s.copy!, 'package.json'), JSON.stringify(manifest));
      writeFileSync(join(s.copy!, 'Page.tsx'), 'three');
    });
    await s.ended(changed);
    const { autoCapture } = await captureEnded(s, changed, 'skipped');
    expect(autoCapture?.skipCode).toBe('no_preview_candidate');
    expect(autoCapture?.offer).toBeUndefined();
  },
);

it('keeps npm user config and cache private on a saved manual preview without running lifecycle hooks', async () => {
  const { state, channel } = proofDesktop();
  const s = await setup(
    {
      ...npmFiles,
      '.gitignore': '',
      'package.json': JSON.stringify({ ...npmManifest, engines: { node: '<1' } }),
      'app.cjs':
        `const fs=require('node:fs');
      for(const name of ['NPM_CONFIG_USERCONFIG','NPM_CONFIG_GLOBALCONFIG']){
        const path=process.env[name];
        if(require('node:path').dirname(path)!==process.env.HOME || fs.readFileSync(path,'utf8'))process.exit(1);
        if(process.platform!=='win32' && (fs.statSync(path).mode&0o777)!==0o600)process.exit(1);
      }
      ` + previewFiles['app.cjs'],
    },
    true,
    undefined,
    channel,
  );
  const host = join(s.root, 'host');
  mkdirSync(host);
  const npmrc = join(host, '.npmrc');
  const sentinel = 'engine-strict=true\nignore-scripts=false\n';
  writeFileSync(npmrc, sentinel);
  vi.stubEnv('HOME', host);
  vi.stubEnv('NPM_CONFIG_USERCONFIG', npmrc);
  vi.stubEnv('NPM_CONFIG_CACHE', join(host, '.npm'));
  cleanups.push(() => {
    vi.unstubAllEnvs();
  });
  writeFileSync(join(s.copy!, 'Page.tsx'), 'manual');
  const brief = await s.ws.proofBrief(s.sessionId, 'en', { readOnly: true, includeDetails: true });
  expect(brief.details?.captureCandidateAvailable).toBe(true);
  const options = await s.ws.proofCaptureOptions(s.sessionId);
  const once = await s.ws.captureProofBriefOnce(s.sessionId, {
    operationId: 'save_npm',
    candidateId: options.candidates[0]!.id,
    fingerprint: options.fingerprint,
    route: '/',
    themes: ['light'],
    viewports: [{ width: 256, height: 180, label: 'Small' }],
    readiness: { kind: 'selector', value: 'body', timeoutMs: 5000 },
    saveAs: 'Prepared preview',
  });
  expect(once.pairs).toHaveLength(1);
  const saved = await s.ws.proofCaptureOptions(s.sessionId);
  expect(saved.candidates[0]).toMatchObject({ source: 'registered', preparation: 'npm_ci' });
  expect(
    (await s.ws.captureProofBrief(s.sessionId, once.pairs[0]!.scenarioId, 'saved_npm')).pairs,
  ).toHaveLength(1);
  expect(state.captures).toHaveLength(4);
  expect(existsSync(join(host, '.npm'))).toBe(false);
  expect(readFileSync(npmrc, 'utf8')).toBe(sentinel);
});

it('reports missing npm at install and a preview requiring install scripts at start without enabling them', async () => {
  const { state, channel } = proofDesktop();
  const s = await setup(
    {
      ...npmFiles,
      'app.cjs': "require('./built.cjs');" + previewFiles['app.cjs'],
      'package.json': JSON.stringify({
        ...npmManifest,
        scripts: {
          dev: 'vite',
          postinstall: `node -e "require('fs').writeFileSync('built.cjs','')"`,
        },
      }),
    },
    true,
    undefined,
    channel,
  );
  const first = await s.finishRun({ 'Page.tsx': 'one' });
  const preparation = await import('../src/files/check-preparation.ts');
  const unavailable = vi.spyOn(preparation, 'installedNpm').mockResolvedValue(null);
  try {
    await approveCapture(s, first);
    expect((await captureEnded(s, first, 'failed')).autoCapture).toMatchObject({
      failureStage: 'install',
      reason: 'missing_npm',
    });
    const { candidates, fingerprint } = await s.ws.proofCaptureOptions(s.sessionId);
    const [candidate] = candidates;
    assert(candidate);
    await expect(
      s.ws.captureProofBriefOnce(s.sessionId, {
        operationId: 'missing_host_npm',
        candidateId: candidate.id,
        fingerprint,
        route: candidate.route,
        themes: candidate.themes,
        viewports: candidate.viewports,
        readiness: candidate.readiness,
      }),
    ).rejects.toMatchObject({
      code: 'CAPABILITY_DENIED',
      reason: 'runtime_unavailable',
      message: expect.stringContaining('missing_npm'),
    });
  } finally {
    unavailable.mockRestore();
  }
  const second = await s.finishRun({ 'Page.tsx': 'two' });
  expect((await captureEnded(s, second, 'failed')).autoCapture).toMatchObject({
    failureStage: 'start',
    reason: expect.stringContaining('MODULE_NOT_FOUND'),
  });
  expect((await s.bundle(second)).autoCapture?.reason).not.toContain(s.root);
  expect((await s.bundle(second)).autoCapture).toMatchObject({
    reason: expect.stringContaining('[path]'),
  });
  expect(state.captures).toHaveLength(0);
  expect(s.db.prepare('SELECT count(*) FROM proof_visual_snapshots').pluck().get()).toBe(0);
});

browserTest(
  'captures pinned static HTML, CSS and images with blocked external requests in Chromium',
  async () => {
    function logo(color: number) {
      const png = new PNG({ width: 8, height: 8 });
      png.data.fill(color);
      return PNG.sync.write(png);
    }
    const html =
      '<link rel="stylesheet" href="/style.css"><img width="100" height="100" src="logo.png"><img src="https://cdn.invalid/test.png">';
    const s = await setup({
      'index.html': html,
      'style.css': 'body{background:red}',
      'logo.png': logo(0),
    });
    const first = await s.finishRun({ 'index.html': html + '<p>Welcome</p>' });
    expect((await captureEnded(s, first)).autoCapture?.offer).toBeUndefined();
    const edits: (Record<string, string | Buffer> | null)[] = [
      null,
      { 'style.css': 'body{background:blue}' },
      { 'logo.png': logo(255) },
    ];
    for (const edit of edits) {
      const runId = edit ? await s.finishRun(edit) : first;
      const result = await captureEnded(s, runId);
      expect(result.captures).toHaveLength(2);
      for (const pair of result.captures) {
        expect(pair.routeSource).toBe('direct_file');
        expect(pair.pixelDiffRatio).toBeGreaterThan(0);
        expect(pair.blockedExternalRequests).toBeGreaterThan(0);
      }
    }
    expect(
      s.db
        .prepare('SELECT min(blocked_external_requests) FROM proof_visual_snapshot_signals')
        .pluck()
        .get(),
    ).toBeGreaterThan(0);
    const switched = await s.finishRun({ ...previewFiles, 'index.html': html });
    expect((await captureEnded(s, switched, 'skipped')).autoCapture?.offer).toMatchObject({
      recipe: { command: 'node app.cjs' },
    });
  },
);

it('serves static desktop variants behind the proof proxy and retains the larger per-side block count', async () => {
  const { state, channel } = proofDesktop();
  state.colors.push(0, 255);
  state.blocked.push(3, 0, 2, 4);
  const s = await setup({ 'index.html': 'before' }, true, undefined, channel);
  const first = await s.finishRun({ 'index.html': 'after' });
  const result = await captureEnded(s, first);
  expect(result.captures.map((p) => p.blockedExternalRequests)).toEqual([3, 4]);
  expect(state.responses).toEqual([403, 200, 403, 200]);
  expect(state.captures[0]?.url).toBe('http://proof.localhost/index.html');
  const options = await s.ws.proofCaptureOptions(s.sessionId);
  state.blocked.push(1, 2);
  const [candidate] = options.candidates;
  assert(candidate);
  const capture = (operationId: string, route: string) =>
    s.ws.captureProofBriefOnce(s.sessionId, {
      operationId,
      candidateId: candidate.id,
      fingerprint: options.fingerprint,
      route,
      themes: ['dark'],
      viewports: [{ label: 'Small', width: 320, height: 180 }],
      readiness: { kind: 'selector', value: 'body', timeoutMs: 1000 },
    });
  const manual = await capture('static-once', candidate.route);
  expect(manual.pairs).toMatchObject([{ routeSource: 'direct_file', blockedExternalRequests: 2 }]);
  expect(state.responses.slice(4)).toEqual([403, 200, 403, 200]);
  const edited = await capture('static-edited', '/');
  expect(edited.pairs).toHaveLength(1);
  expect(edited.pairs[0]).not.toHaveProperty('routeSource');
});

it('keeps failed Storybook captures retryable after an invalid edit and remembers a corrected story', async () => {
  const { state, channel } = proofDesktop();
  state.readinessFailsAt = 1;
  const path = 'Button.stories.tsx';
  const s = await setup(
    { 'storybook.cjs': previewFiles['app.cjs'], [path]: 'before' },
    true,
    undefined,
    channel,
  );
  s.files.configureProjectTools('default', 0, {
    checks: [],
    lspServers: [],
    previewServices: [{ id: 'story', command: 'node storybook.cjs' }],
  });
  const runId = await s.finishRun({
    [path]: "export default { title: 'Atoms/Button' }; export const Demo = {};",
  });
  await approveCapture(s, runId);
  const failed = await captureEnded(s, runId, 'failed');
  expect(failed.autoCapture).toMatchObject({
    failureStage: 'readiness',
    route: '/iframe.html?id=atoms-button--demo&viewMode=story',
    canRetry: true,
  });
  const retry = (route: string) =>
    s.ws.retryProofAutoCapture!(s.sessionId, { operationId: 'fix_story', runId, route });
  await expect(retry('/checkout')).rejects.toMatchObject({ code: 'SCHEMA_INVALID' });
  await expect(retry('/iframe.html?id=atoms-button--primary&extra=1')).rejects.toMatchObject({
    code: 'SCHEMA_INVALID',
  });
  expect((await s.bundle(runId)).autoCapture).toMatchObject({
    storybook: true,
    canRetry: true,
    status: 'failed',
  });
  const route = '/iframe.html?id=atoms-button--primary&viewMode=story';
  await retry(route);
  expect((await captureEnded(s, runId)).autoCapture).toMatchObject({ status: 'completed', route });
  expect(s.db.prepare('SELECT route FROM proof_route_memory').pluck().all()).toEqual([route]);
});

it('keeps a failed route editable and remembers only a successful retry', async () => {
  const { state, channel } = proofDesktop();
  state.readinessFailsAt = 2;
  const path = 'app/orders/[id]/page.tsx';
  const s = await setup({ ...previewFiles, [path]: 'before' }, true, undefined, channel);
  const runId = await s.finishRun({ [path]: 'after' });
  await approveCapture(s, runId);
  const { ws } = s;
  assert(ws.retryProofAutoCapture);
  const retry = ws.retryProofAutoCapture.bind(ws);

  const remembered = () => s.db.prepare('SELECT route FROM proof_route_memory').pluck().all();
  await retry(s.sessionId, { operationId: 'mistyped', runId, route: '/typo' });
  expect.soft(remembered()).toEqual([]);
  const failed = await captureEnded(s, runId, 'failed');
  expect.soft(remembered()).toEqual([]);
  expect(failed.autoCapture).toMatchObject({
    runId,
    reason: 'readiness_failed',
    route: '/typo',
    needsRoutePrompt: true,
    canRetry: true,
  });
  await retry(s.sessionId, { operationId: 'corrected', runId, route: '/orders/17' });
  expect((await captureEnded(s, runId)).autoCapture?.needsRoutePrompt).not.toBe(true);
  expect(remembered()).toEqual(['/orders/17']);
});

it('prompts for unresolved dynamic pages before launch and remembers one retry per project folder', async () => {
  const { state, channel } = proofDesktop();
  const file = 'app/orders/[id]/page.tsx';
  const s = await setup({ ...previewFiles, [file]: 'old' }, true, undefined, channel);
  const dynamic = await s.finishRun({ [file]: 'new' });
  const pending = await captureEnded(s, dynamic, 'skipped');
  expect(pending.autoCapture).toMatchObject({ needsRoutePrompt: true });
  await approveCapture(s, dynamic);
  expect((await captureEnded(s, dynamic, 'skipped')).autoCapture).toMatchObject({
    needsRoutePrompt: true,
    canRetry: true,
  });
  expect(state.captures).toHaveLength(0);
  const orphan = await s.finishRun({ 'Page.tsx': 'orphan' });
  expect((await captureEnded(s, orphan)).autoCapture).toMatchObject({
    routeSource: 'home_fallback',
    needsRoutePrompt: true,
  });
  assert(s.ws.retryProofAutoCapture);
  await s.ws.retryProofAutoCapture(s.sessionId, {
    operationId: 'set-route',
    runId: orphan,
    route: '/orders/17',
  });
  const manual = await captureEnded(s, orphan);
  expect(manual.autoCapture).toMatchObject({ route: '/orders/17', routeSource: 'saved_route' });
  expect(manual.autoCapture?.needsRoutePrompt).not.toBe(true);
  expect(s.db.prepare('SELECT project_id,cwd,route FROM proof_route_memory').all()).toEqual([
    { project_id: 'default', cwd: '.', route: '/orders/17' },
  ]);
  const next = await s.finishRun({ 'Page.tsx': 'orphan again' });
  expect((await captureEnded(s, next)).captures[0]).toMatchObject({
    routeSource: 'recent_capture',
  });
  expect(state.captures.at(-1)?.url).toBe('http://proof.localhost/orders/17');
});

browserTest(
  'records only public preview navigation and keeps agent images out of comparisons and exports',
  async () => {
    const { channel, state } = proofDesktop();
    const file = 'app/orders/[id]/page.tsx';
    const s = await setup(
      { ...previewFiles, [file]: 'old', 'index.html': 'static' },
      true,
      undefined,
      channel,
    );
    const copy = s.copy;
    assert(copy);
    const gate = new Gate();
    const runId = await s.start(async () => {
      await gate.wait();
      writeFileSync(join(copy, file), 'new');
    });
    const app = createServer((_req, res) =>
      res
        .setHeader('content-type', 'text/html')
        .end(
          _req.url?.startsWith('/orders/42')
            ? '<a href="/orders/34?token=secret#detail">Next order</a>'
            : '<p>Detail</p>',
        ),
    );
    await new Promise<void>((resolve) => app.listen(0, '127.0.0.1', resolve));
    const port = (app.address() as { port: number }).port;
    const service = new PreviewService({
      resolveRoot: async () => copy,
      operationRun: async () => runId,
      attestConnection: async () => true,
    });
    const broker = new PreviewToolsBroker(service, {
      directory: join(s.root, 'workspace', '.corral-state', 'previews'),
      sessionOfRun: () => s.sessionId,
      proof: { db: s.db, clock: new FakeClock(stamp) },
    });
    const base = { runId, executionId: 'exec_preview', attemptNo: 1 };
    let serial = 0;
    const call = (
      name: 'preview_action' | 'preview_app' | 'preview_file',
      args: Record<string, unknown>,
    ) => broker.execute({ ...base, name, effectId: 'step_' + serial++, args }, live);
    try {
      const { leaseId } = await call('preview_app', {
        operationId: 'preview',
        port,
        entryPath: '/entry?private=value#test',
      });
      const target = await service.desktopTarget(s.sessionId, String(leaseId));
      assert(target);
      const url = target.origin + '/orders/42?token=secret#frag';
      const navigate = await call('preview_action', {
        leaseId,
        tool: 'browser_navigate',
        args: { url },
      });
      expect(navigate.result).not.toMatchObject({ isError: true });
      const shot = await call('preview_action', {
        leaseId,
        tool: 'browser_take_screenshot',
        args: {},
      });
      expect(shot.result).not.toMatchObject({ isError: true });
      const snapshot = await call('preview_action', {
        leaseId,
        tool: 'browser_snapshot',
        args: {},
      });
      const ref = /link.*?Next order.*?\[ref=([^\]]+)\]/.exec(JSON.stringify(snapshot))?.[1];
      assert(ref);
      const clicked = await call('preview_action', {
        leaseId,
        tool: 'browser_click',
        args: { element: 'Next order', target: ref },
      });
      expect(clicked.result).not.toMatchObject({ isError: true });
      await call('preview_action', { leaseId, tool: 'browser_take_screenshot', args: {} });
      expect(
        s.db.prepare('SELECT route FROM proof_run_reference_images ORDER BY id').pluck().all(),
      ).toEqual(['/orders/42', '/orders/34']);
      const control = new SessionControl(String(leaseId));
      control.connect('viewer');
      await control.take({ viewerId: 'viewer', expectedEpoch: 0 });
      await control.release({ viewerId: 'viewer', expectedEpoch: 1 }, async () => 'fresh');
      const shared = vi.spyOn(service, 'sharedControl').mockReturnValue(control);
      const binding = { leaseId, expectedEpoch: 2, snapshotRef: 'fresh' };
      expect(
        await call('preview_action', {
          ...binding,
          tool: 'browser_navigate',
          args: { url: '/private' },
        }),
      ).toMatchObject({ private: true });
      await call('preview_action', { ...binding, tool: 'browser_take_screenshot', args: {} });
      shared.mockRestore();
      const other = await call('preview_file', { path: 'index.html' });
      const otherTarget = await service.desktopTarget(s.sessionId, String(other.leaseId));
      assert(otherTarget);
      await call('preview_action', {
        leaseId: other.leaseId,
        tool: 'browser_navigate',
        args: { url: otherTarget.url },
      });
      expect(
        s.db.prepare('SELECT route FROM proof_run_navigated_routes ORDER BY id').pluck().all(),
      ).toEqual(['/entry', '/orders/42', '/orders/34']);
    } finally {
      gate.open();
      await broker.dispose();
      await service.dispose();
      app.closeAllConnections();
      app.close();
    }
    await s.ended(runId);
    const brief = await s.ws.proofBrief(s.sessionId);
    expect(brief.referenceImages).toMatchObject([
      { runId, route: '/orders/34', evidenceId: expect.stringMatching(/^[a-f0-9]{64}$/) },
      { runId, route: '/orders/42', evidenceId: expect.stringMatching(/^[a-f0-9]{64}$/) },
    ]);
    const image = brief.referenceImages?.[0];
    assert(image);
    expect(image.url).toBe(`/api/v1/sessions/${s.sessionId}/preview-evidence/${image.evidenceId}`);
    const response = await s.read(s.server.url + image.url);
    expect(response.headers.get('content-type')).toContain('image/png');
    expect(PNG.sync.read(Buffer.from(await response.arrayBuffer())).width).toBeGreaterThan(0);
    expect(brief.visualCompare.pairs).toEqual([]);
    expect(publicProof(brief)).not.toHaveProperty('referenceImages');
    await approveCapture(s, runId);
    const result = await captureEnded(s, runId);
    expect(result.captures[0]).toMatchObject({ routeSource: 'agent_navigation' });
    expect(state.captures[0]?.url).toBe('http://proof.localhost/orders/34');
    const historical = await s.ws.proofBrief(s.sessionId, 'en', {
      runId,
      readOnly: true,
      includeDetails: true,
    });
    expect(historical.referenceImages).toEqual(brief.referenceImages);
  },
);

it('limits reference images to the newest eight for the current session or requested historical run', async () => {
  const s = await setup();
  const first = await s.finishRun({ 'base.txt': 'one' });
  const second = await s.finishRun({ 'base.txt': 'two' });
  const insert = s.db.prepare(
    'INSERT INTO proof_run_reference_images(run_id,session_id,evidence_id,route,recorded_at) VALUES(?,?,?,?,?)',
  );
  const ids = Array.from({ length: 10 }, (_, i) => String(i).repeat(64));
  for (const [i, id] of ids.entries())
    insert.run(i === 9 ? second : first, s.sessionId, id, null, stamp);
  const session = await s.ws.proofBrief(s.sessionId, 'en', { readOnly: true });
  expect(session.referenceImages?.map((image) => image.evidenceId)).toEqual(ids.slice(2).reverse());
  const history = await s.ws.proofBrief(s.sessionId, 'en', {
    runId: first,
    readOnly: true,
    includeDetails: true,
  });
  expect(history.referenceImages?.map((image) => image.evidenceId)).toEqual(
    ids.slice(1, 9).reverse(),
  );
  expect(history.referenceImages?.[0]).not.toHaveProperty('route');
});

it('keeps the app proposal when a Storybook route is mixed in and an invalid launch is suggested', async () => {
  const s = await setup(previewFiles);
  const app = { ...openCoupon, route: '/checkout', files: ['Page.tsx'] };
  const run = await declaredRun(
    s,
    { 'Page.tsx': 'new' },
    [app, { ...app, route: '/iframe.html?id=cart--open&viewMode=story' }],
    { command: 'node missing.cjs' },
  );
  const result = await captureEnded(s, run, 'skipped');
  expect(result.autoCapture?.offer).toMatchObject({
    screens: [app],
    recipe: { command: 'node app.cjs' },
  });
});

browserTest(
  'centers a uniquely normalized offscreen accessible focus target in both variants',
  async () => {
    const page = (value: string) =>
      `<div style="height:2500px"></div><h2 aria-label="Coupon total">${value}</h2>`;
    const s = await setup({ 'index.html': page('Before') });
    const run = await declaredRun(s, { 'index.html': page('After') }, [
      {
        route: '/index.html',
        files: ['index.html'],
        focus: 'Coupon',
        reason: 'Total changed',
        focusTarget: { role: 'heading', name: ' coupon   TOTAL ' },
      },
    ]);
    const result = await captureEnded(s, run);
    expect(result.captures).toHaveLength(2);
    for (const pair of result.captures) {
      expect(pair.focusRegion?.y).toBeLessThan(pair.viewport.height);
      expect(pair.pixelDiffRatio).toBeGreaterThan(0);
    }
  },
);

it('returns bounded in-turn static images, stores local evidence and keeps the tool log free of pixels', async () => {
  const { channel } = proofDesktop();
  const s = await setup({ 'index.html': 'before' }, true, undefined, channel);
  const screen = {
    route: '/index.html',
    focus: 'Cart',
    reason: 'Total changed',
    files: ['index.html'],
  };
  const results: unknown[] = [];
  const run = await s.ended(
    await s.start(async (host) => {
      writeFileSync(join(s.copy!, 'index.html'), '<h1>Cart</h1>');
      for (const route of ['/checkout', '/index.html', '/index.html', '/index.html'])
        results.push(
          await host.invokeTool({
            name: 'show_screens',
            args: { screens: [{ ...screen, route }] },
          }),
        );
    }),
  );
  expect(results).toMatchObject(
    ['deferred', 'observed', 'observed', 'deferred'].map((state) => ({
      ok: true,
      result: { screens: [{ state }] },
    })),
  );
  const {
    result: {
      images: [image],
    },
  } = results[1] as { result: { images: { width: number; data: string }[] } };
  expect(image!.width).toBeLessThanOrEqual(1024);
  expect(PNG.sync.read(Buffer.from(image!.data, 'base64')).width).toBe(image!.width);
  const brief = await s.ws.proofBrief(s.sessionId, 'en', {
    runId: run,
    readOnly: true,
    includeDetails: true,
  });
  const ref = brief.referenceImages?.find((image) => image.kind === 'live_preview');
  expect(ref).toMatchObject({ tree: brief.headTree, route: '/index.html', focus: 'Cart' });
  expect((await s.read(new URL(ref!.url, s.server.url).href)).status).toBe(200);
  expect(JSON.stringify(s.server.coordinator.getSnapshot(run))).not.toContain(image!.data);
  expect(publicProof(brief)).not.toHaveProperty('referenceImages');
});

it('observes isolated static HTML in a direct run without creating a worktree or starting a server', async () => {
  const { channel } = proofDesktop();
  const s = await setup({ 'index.html': 'before' }, false, undefined, channel);
  let observed: unknown;
  const run = await s.ended(
    await s.start(async (host) => {
      writeFileSync(join(s.original, 'index.html'), '<h1>Changed</h1>');
      observed = await host.invokeTool({
        name: 'show_screens',
        args: {
          screens: [
            { route: '/index.html', focus: 'Title', reason: 'New title', files: ['index.html'] },
          ],
        },
      });
    }),
  );
  expect(observed).toMatchObject({ ok: true, result: { screens: [{ state: 'observed' }] } });
  expect(
    s.db.prepare('SELECT kind FROM proof_run_reference_images WHERE run_id=?').pluck().get(run),
  ).toBe('live_preview');
  expect(s.db.prepare('SELECT 1 FROM proof_auto_attempts').get()).toBeUndefined();
});

it('rechecks only missed groups when one proposed screen changes and another stays identical', async () => {
  const { channel, state } = proofDesktop();
  const desktop: DesktopProofCapture = {
    preflight: channel.preflight,
    async capture(...args) {
      const result = await channel.capture(...args);
      if (args[0].screens?.length === 2) {
        for (const image of args[0].variantIndices ? result.images : result.images.slice(2)) {
          const png = new PNG({ width: image.width, height: image.height });
          png.data.fill(50);
          image.pngBase64 = PNG.sync.write(png).toString('base64');
        }
      }
      return result;
    },
  };
  const s = await setup({ ...previewFiles }, true, undefined, desktop);
  state.colors.push(255, 0, 255, 0);
  const screen = { focus: 'Total', reason: 'Total changed', files: ['Page.tsx'] };
  const run = await declaredRun(s, { 'Page.tsx': 'new' }, [
    { ...screen, route: '/orders' },
    { ...screen, route: '/history' },
  ]);
  await approveCapture(s, run);
  const result = await captureEnded(s, run);
  expect(state.captures.slice(2).map((capture) => capture.variantIndices)).toEqual([
    [2, 3],
    [2, 3],
  ]);
  expect(result.autoCapture?.missedScreens).toMatchObject([
    { route: '/history', reason: 'identical' },
  ]);
  expect(
    result.captures.filter((p) => p.route === '/orders' && p.pixelDiffRatio === 1),
  ).toHaveLength(2);
});

it('keeps a stable head variant when one prior variant failed to reach the state', async () => {
  const { channel, state } = proofDesktop();
  const desktop: DesktopProofCapture = {
    preflight: channel.preflight,
    async capture(...args) {
      const result = await channel.capture(...args);
      if (args[0].previous && result.images[1])
        result.images[1].observation = { failure: 'ambiguous' };
      return result;
    },
  };
  const s = await setup(previewFiles, true, undefined, desktop);
  state.colors.push(255, 0);
  const screen = { ...openCoupon, route: '/checkout', files: ['Page.tsx'] };
  const run = await declaredRun(s, { 'Page.tsx': 'new' }, [screen]);
  await approveCapture(s, run);
  const result = await captureEnded(s, run);
  expect(result.captures.map((pair) => pair.viewport.label)).toEqual(['Desktop']);
  const brief = await s.ws.proofBrief(s.sessionId, 'en', {
    runId: run,
    readOnly: true,
    includeDetails: true,
  });
  expect(brief.referenceImages).toMatchObject([
    {
      kind: 'head_only',
      tree: brief.headTree,
      route: '/checkout',
      width: 390,
      focus: screen.focus,
    },
  ]);
});

for (const reason of ['unsafe', 'missing']) {
  browserTest('returns no pixels for a static screen when the target is ' + reason, async () => {
    const s = await setup({ 'index.html': 'before' });
    const text = reason === 'unsafe' ? 'api_key=secret-example' : 'Cart';
    let answer: unknown;
    const run = await s.ended(
      await s.start(async (host) => {
        writeFileSync(
          join(s.copy!, 'index.html'),
          '<h2>' + text + '</h2><button>Continue</button>',
        );
        answer = await host.invokeTool({
          name: 'show_screens',
          args: {
            screens: [
              {
                route: '/index.html',
                files: ['index.html'],
                focus: 'Cart',
                reason: 'Total',
                ...(reason === 'missing'
                  ? { focusTarget: { role: 'button', name: 'Continue now' } }
                  : {}),
              },
            ],
          },
        });
      }),
    );
    expect(answer).toMatchObject({
      result: {
        screens: [
          {
            state: 'missed',
            reason,
            visibleElements:
              reason === 'unsafe'
                ? []
                : expect.arrayContaining([{ role: 'button', name: 'Continue' }]),
          },
        ],
      },
    });
    expect(JSON.stringify(answer)).not.toMatch(/"images"|secret-example/);
    expect(
      s.db.prepare('SELECT 1 FROM proof_run_reference_images WHERE run_id=?').get(run),
    ).toBeUndefined();
  });
}

it('demotes a live observation when the agent edits the tree after reporting', async () => {
  const { channel } = proofDesktop();
  const s = await setup({ 'index.html': 'before' }, true, undefined, channel);
  const run = await s.ended(
    await s.start(async (host) => {
      writeFileSync(join(s.copy!, 'index.html'), 'observed');
      const response = await host.invokeTool({
        name: 'show_screens',
        args: {
          screens: [
            { route: '/index.html', files: ['index.html'], focus: 'Cart', reason: 'Total' },
          ],
        },
      });
      expect(response).toMatchObject({ result: { screens: [{ state: 'observed' }] } });
      writeFileSync(join(s.copy!, 'index.html'), 'later');
    }),
  );
  const brief = await s.ws.proofBrief(s.sessionId, 'en', {
    runId: run,
    readOnly: true,
    includeDetails: true,
  });
  expect(brief.referenceImages?.[0]).toMatchObject({
    kind: 'reference',
    tree: expect.not.stringMatching(brief.headTree!),
  });
});

it('reports only a bounded, redacted startup log after a preview exits', async () => {
  const { channel } = proofDesktop();
  const s = await setup(
    {
      ...previewFiles,
      'app.cjs':
        "console.error('noise'.repeat(1000)); console.error('Install missing fixture at /home/example/private token=private-credential'); process.exit(1);",
    },
    true,
    undefined,
    channel,
  );
  const run = await s.finishRun({ 'Page.tsx': 'new' });
  await approveCapture(s, run);
  const result = (await captureEnded(s, run, 'failed')).autoCapture;
  expect(result?.failureStage).toBe('start');
  expect(result?.reason).toContain('Install missing fixture at [path]');
  expect(result?.reason).not.toMatch(/private-credential|home|example/);
  expect(result?.reason?.length).toBeLessThanOrEqual(512);
});
