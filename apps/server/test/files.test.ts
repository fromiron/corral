import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { rename, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { editText, memoryChannelPair, probeMcp } from '@corral/adapter-pi';
import {
  type AgentHost,
  type EffectiveHarnessSnapshot,
  type RegisteredCheck,
  TERMINAL_RUN_STATUSES,
  type ToolDescriptor,
  type ToolOutcome,
} from '@corral/contracts';
import { Coordinator, InProcessTransport, ToolRefusal, waitForProjection } from '@corral/core';
import {
  openDatabase,
  SqliteHarnessStore,
  SqliteProjectToolStore,
  SqliteRunStore,
} from '@corral/storage-sqlite';
import {
  agentConfig,
  FakeClock,
  Gate,
  runRequest,
  ScriptedAgentAdapter,
  SequentialIdFactory,
} from '@corral/testkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReviewService } from '../src/files/review.ts';
import { safeRelative, WorkspaceService } from '../src/files/service.ts';
import { WorkspaceAccessStore } from '../src/files/workspace-access.ts';
import { HarnessService } from '../src/harness/service.ts';
import * as ownedProcesses from '../src/processes/owned-process.ts';
import { SharedConfig } from '../src/repo-config/service.ts';
import { readInbox } from '../src/session-inbox.ts';
import { writeWorkspace } from './fixtures/frozen-workspace.ts';
import { stdioProgram } from './fixtures/stdio-mcp.ts';
import { checkVersion } from './fixtures/workspace-checks.ts';

// The file broker's rules: paths, the read-before-change rule, and what a stop leaves.
// These integration cases create real Git worktrees and capture multiple trees
// (including 52 checkpoints for retention). Keep their outer deadline separate
// from the explicit command and LSP deadlines exercised by the broker.
vi.setConfig({ testTimeout: 30000 });

const dirs: string[] = [];
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'corral-files-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function setup(
  edit?: ConstructorParameters<typeof WorkspaceService>[0]['edit'],
  io?: ConstructorParameters<typeof WorkspaceService>[0]['io'],
  lsp?: ConstructorParameters<typeof WorkspaceService>[0]['lsp'],
  seed?: (original: string) => void,
  code?: ConstructorParameters<typeof WorkspaceService>[0]['code'],
) {
  const original = temp();
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@e', ...args], { cwd: original });
  git('init', '-q');
  // Fixtures assert exact bytes; developer-global checkout conversion must not
  // rewrite their LF baseline when the broker creates the managed worktree.
  git('config', 'core.autocrlf', 'false');
  writeFileSync(join(original, 'a.txt'), 'one\n');
  seed?.(original);
  git('add', '.');
  git('commit', '-q', '-m', 'first');
  const db = openDatabase(':memory:');
  db.prepare(
    "INSERT INTO work_sessions (id, project_id, title, objective, pinned, revision, created_at, updated_at, archived_at, entries_json) VALUES ('session_1', 'default', 't', '', 0, 1, 'x', 'x', NULL, '[]')",
  ).run();
  db.prepare(
    `INSERT INTO runs (id, request_id, spec_hash, snapshot_json, status, last_seq,
       projection_json, started_at, project_id, session_id)
     VALUES ('run_1', 'request_run_1', 'h', '{}', 'running', 0, '{}', 'x', 'default', 'session_1')`,
  ).run();
  const clock = new FakeClock();
  const service = new WorkspaceService({
    db,
    clock,
    worktreeRoot: join(temp(), 'worktrees'),
    forbidden: [],
    ...(edit ? { edit } : {}),
    ...(io ? { io } : {}),
    ...(lsp ? { lsp } : {}),
    ...(code ? { code } : {}),
  });
  await service.bind('default', original);
  await service.createWorktree('session_1', 'default');
  const call = (
    name:
      | 'read'
      | 'read_file'
      | 'write_file'
      | 'delete_file'
      | 'move_file'
      | 'edit'
      | 'write'
      | 'list_files',
    args: Record<string, unknown>,
    executionId = 'exec_1',
  ) =>
    service.execute(
      { name, args, runId: 'run_1', executionId, toolCallId: `tool_${Math.random()}` },
      { aborted: false, onCancel: () => () => {} },
    );
  return { db, service, call, original, clock };
}

function withCheck(source: string) {
  return setup(undefined, undefined, undefined, (original) =>
    writeFileSync(join(original, 'check.cjs'), source),
  );
}

function reviewLocalCheck(service: WorkspaceService) {
  const scope = service.sharedConfig.projectScope('default')!;
  service.sharedConfig.trustScope(scope, service.sharedConfig.view(scope).diskHash!);
}

it('a newly linked folder takes saved checks, a worktree and a check run with no trust step', async () => {
  const original = temp();
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@e', ...args], { cwd: original });
  git('init', '-q');
  writeFileSync(join(original, 'a.txt'), 'one\n');
  git('add', '.');
  git('commit', '-q', '-m', 'first');
  const db = openDatabase(':memory:');
  db.prepare(
    "INSERT INTO work_sessions (id, project_id, title, objective, pinned, revision, created_at, updated_at, archived_at, entries_json) VALUES ('session_1', 'default', 't', '', 0, 1, 'x', 'x', NULL, '[]')",
  ).run();
  db.prepare(
    `INSERT INTO runs (id, request_id, spec_hash, snapshot_json, status, last_seq,
       projection_json, started_at, project_id, session_id)
     VALUES ('run_1', 'request_run_1', 'h', '{}', 'running', 0, '{}', 'x', 'default', 'session_1')`,
  ).run();
  const service = new WorkspaceService({
    db,
    clock: new FakeClock(),
    worktreeRoot: join(temp(), 'worktrees'),
    forbidden: [],
  });
  try {
    await service.bind('default', original);
    expect(service.sharedConfig.projectScope('default')).not.toBeNull();
    await service.configure('default', {
      ...checkVersion(await service.view('default')),
      verifyCommands: [
        { id: 'ok', name: 'OK', argv: [process.execPath, '--version'], timeoutMs: 10000 },
      ],
    });
    await service.createWorktree('session_1', 'default');
    const config = service.projectTools.latest('default');
    if (!config) throw new Error('missing config');
    const context = {
      runId: 'run_1',
      executionId: 'exec_1',
      attemptNo: 1,
      effectId: 'effect_saved',
      selection: {
        projectId: 'default',
        revision: config.revision,
        hash: config.hash,
        checkIds: ['ok'],
        lspServerIds: [],
      },
      commandId: 'ok',
    };
    const cancellation = { aborted: false, onCancel: () => () => {} };
    const plan = await service.planCheck(context, cancellation);
    expect(plan).not.toHaveProperty('trusted');
    expect(await service.runCheck(context, plan, null, cancellation)).toMatchObject({
      state: 'completed',
      verdict: 'pass',
    });
  } finally {
    await service.dispose();
    db.close();
  }
}, 60_000);

describe('repository execution trust', () => {
  const check: RegisteredCheck = {
    id: 'greeting',
    name: 'Greeting',
    argv: ['node', 'greeting.cjs', 'first'],
    timeoutMs: 10000,
  };
  const cancel = { aborted: false, onCancel: () => () => {} };
  const writeCheck = (root: string, definition: RegisteredCheck) =>
    writeFileSync(join(root, '.corral/checks.json'), JSON.stringify([definition]));

  async function fixture() {
    const s = await setup(undefined, undefined, undefined, (root) => {
      mkdirSync(join(root, '.corral'));
      writeCheck(root, check);
      writeFileSync(join(root, 'greeting.cjs'), 'console.log(process.argv[2]);\n');
    });
    const shared = new SharedConfig(s.db, s.service.projectTools);
    const review = () => shared.status('default', s.original);
    const accept = () => shared.trust('default', s.original, review().diskHash!);
    accept();
    const config = s.service.projectTools.latest('default')!;
    const input = {
      runId: 'run_1',
      executionId: 'exec_1',
      attemptNo: 1,
      effectId: 'greeting_1',
      selection: {
        projectId: 'default',
        revision: config.revision,
        hash: config.hash,
        checkIds: [check.id],
        lspServerIds: [],
      },
      commandId: check.id,
    };
    const manual = async () => {
      const id = await s.service.verify('session_1', 'default', check.id);
      return s.service.waitVerification(id);
    };
    const copy = s.service.copyOf('session_1')!.worktree;
    return { ...s, shared, review, accept, input, manual, copy };
  }

  it.each([
    {
      title: 'runs the same reviewed check twice without a launch approval after an unrelated edit',
      ask: false,
      grant: false,
    },
    {
      title: 'an explicit harness ask still waits when the repository content is trusted',
      ask: true,
      grant: false,
    },
    {
      title: 'an active conversation grant cannot satisfy a changed content review',
      ask: false,
      grant: true,
    },
  ])('$title', async ({ ask, grant }) => {
    const s = await fixture();
    let detach = () => {};
    try {
      if (ask) expect((await s.service.planCheck(s.input, cancel)).contentReview).toBeDefined();
      s.db.prepare("DELETE FROM runs WHERE id='run_1'").run();
      const harnesses = new HarnessService({ root: temp(), db: s.db, clock: s.clock });
      const profile = harnesses.saveProfile('reviewer', 0, {
        name: 'Reviewer',
        policy: 'trusted-native',
        resources: [],
        allowedTools: ['run_check'],
        checkIds: [check.id],
        ...(ask
          ? {
              permissionPolicy: {
                default: 'deny' as const,
                rules: [{ tool: 'run_check', action: 'ask' as const }],
              },
            }
          : {}),
        startupCommands: [],
      });
      const main = agentConfig({
        harness: { profileId: profile.profileId, revision: profile.revision },
      });
      const outcomes: ToolOutcome[] = [];
      const agents = new ScriptedAgentAdapter({
        turns: 0,
        script: async (input, host) => {
          const harness = input.harness!;
          await host.reportHarness!({
            ok: true,
            snapshotHash: harness.snapshotHash,
            tools: harness.tools,
            diagnostics: [],
          });
          const runCheck = () =>
            host.invokeTool({ name: 'run_check', args: { commandId: check.id } });
          const first = await runCheck();
          outcomes.push(first);
          if (first.ok) {
            writeFileSync(join(s.copy, 'a.txt'), 'ordinary edit\n');
            outcomes.push(await runCheck());
            if (grant) {
              writeFileSync(join(s.copy, 'greeting.cjs'), 'console.log(42);\n');
              outcomes.push(await runCheck());
            }
          }
          return { outcome: 'cancelled' };
        },
      });
      const coordinator = new Coordinator({
        clock: s.clock,
        timers: s.clock,
        ids: new SequentialIdFactory(),
        store: new SqliteRunStore(s.db),
        files: s.service,
        harnesses,
        agents,
      });
      const transport = new InProcessTransport(coordinator);
      const { runId, receipt } = await transport.startRun(
        runRequest({
          commandId: 'reviewed_checks',
          sessionId: 'session_1',
          permissionMode: grant ? 'ask' : 'accept_checks',
          main,
        }),
      );
      if (!runId) throw new Error(receipt.error?.message);
      const prompts: string[] = [];
      detach = transport.subscribe(runId, 0, {
        onEvent(event) {
          if (event.type !== 'approval.requested') return;
          prompts.push(event.payload.tool?.purpose ?? 'other');
          coordinator.submit({
            schemaVersion: '0.1',
            commandId: `reject_${event.runSeq}`,
            runId,
            type: 'resolve_approval',
            expectedControlRevision: coordinator.getSnapshot(runId).projection.controlRevision,
            payload: {
              approvalId: event.payload.approvalId,
              subjectVersionId: event.payload.subjectVersionIds[0]!,
              decision: grant ? 'approve' : 'reject',
              ...(grant ? { scope: 'conversation' as const } : {}),
            },
          });
        },
      });
      await waitForProjection(transport, runId, (run) => TERMINAL_RUN_STATUSES.has(run.status));
      if (ask) {
        expect(prompts).toEqual(['check']);
        expect(outcomes).toMatchObject([{ ok: false }]);
        expect(s.service.verifications('session_1', null)).toEqual([]);
        return;
      }
      if (grant) {
        expect(prompts).toEqual(['tool']);
        expect(outcomes).toMatchObject([
          { ok: true },
          { ok: true },
          { ok: false, error: { code: 'REPOSITORY_TRUST_REQUIRED' } },
        ]);
        expect(
          s.db
            .prepare("SELECT count(*) FROM conversation_grants WHERE state='active'")
            .pluck()
            .get(),
        ).toBe(1);
        const events = new SqliteRunStore(s.db)
          .readEvents(runId, 0)
          .flatMap((e) =>
            e.type === 'tool.authorized' && e.payload.target.tool === 'run_check'
              ? [e.payload]
              : [],
          );
        expect(events).toMatchObject([
          {
            basis: { kind: 'approval' },
            contentEvidence: {
              source: 'repository',
              digest: expect.stringMatching(/^[a-f0-9]{64}$/),
              reviewRef: expect.stringMatching(/^review_/),
            },
          },
          { basis: { kind: 'conversation_grant' }, contentEvidence: events[0]?.contentEvidence },
        ]);
        expect(s.service.verifications('session_1', null)).toHaveLength(2);
        return;
      }
      expect(prompts).toEqual([]);
      expect(outcomes).toMatchObject([
        { ok: true, result: { verdict: 'pass' } },
        { ok: true, result: { verdict: 'pass' } },
      ]);
    } finally {
      detach();
      await s.service.dispose();
      s.db.close();
    }
  });

  it('revoking content between planning and dispatch also invalidates an exact tool approval', async () => {
    const s = await fixture();
    try {
      const plan = await s.service.planCheck(s.input, cancel);
      s.shared.revoke('default');
      await expect(
        s.service.runCheck(s.input, plan, plan.fingerprint, cancel),
      ).rejects.toMatchObject({ code: 'REPOSITORY_TRUST_REQUIRED' });
      expect(s.service.verifications('session_1', null)).toEqual([]);
    } finally {
      await s.service.dispose();
      s.db.close();
    }
  });

  it('a person runs a check whose script changed after review without asking and keeps its digest and script diff', async () => {
    const s = await fixture();
    try {
      writeFileSync(join(s.copy, 'greeting.cjs'), "console.log('changed script');\n");
      expect(await s.manual()).toMatchObject({
        verdict: 'pass',
        output: { text: expect.stringContaining('changed script') },
      });
      const record = (await s.service.sessionReview('session_1')).executions![0]!.executionTrust;
      expect(record).toMatchObject({
        source: 'repository',
        digest: expect.stringMatching(/^[a-f0-9]{64}$/),
        previousDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
        reviewedCommand: check.argv,
        launchedCommand: check.argv,
        changedInputs: [
          {
            path: 'greeting.cjs',
            previousHash: expect.stringMatching(/^[a-f0-9]{64}$/),
            currentHash: expect.stringMatching(/^[a-f0-9]{64}$/),
          },
        ],
      });
      expect(record.digest).not.toBe(record.previousDigest);
      const [changed] = record.changedInputs!;
      await vi.waitFor(
        async () =>
          expect(
            (await s.service.sessionReview('session_1')).executions![0]!.executionTrust
              .changedInputs,
          ).toEqual([
            {
              path: 'greeting.cjs',
              previousHash: changed!.previousHash,
              currentHash: changed!.currentHash,
              diff: "--- a/greeting.cjs\n+++ b/greeting.cjs\n@@ -1 +1 @@\n-console.log(process.argv[2]);\n+console.log('changed script');\n",
            },
          ]),
        { timeout: 10_000 },
      );
    } finally {
      await s.service.dispose();
      s.db.close();
    }
  });

  it('an agent check of a repository entry the agent edited after review is skipped at once as skipped_untrusted', async () => {
    const spawned = vi.spyOn(ownedProcesses, 'spawnOwnedProcess');
    const s = await fixture();
    spawned.mockClear();
    try {
      await s.call('read_file', { path: 'greeting.cjs' });
      await s.call('write_file', { path: 'greeting.cjs', text: "console.log('edited');\n" });
      const run = async () => {
        const plan = await s.service.planCheck(s.input, cancel);
        return s.service.runCheck(s.input, plan, plan.fingerprint, cancel);
      };
      await expect(run()).rejects.toMatchObject({ code: 'REPOSITORY_TRUST_REQUIRED' });
      expect(spawned).not.toHaveBeenCalled();
      const receipt = (await s.service.sessionReview('session_1')).executions![0]!.executionTrust;
      expect(receipt).toMatchObject({
        outcome: 'skipped_untrusted',
        changedInputs: [
          {
            path: 'greeting.cjs',
            previousHash: expect.stringMatching(/^[a-f0-9]{64}$/),
            currentHash: expect.stringMatching(/^[a-f0-9]{64}$/),
          },
        ],
        reviewRef: null,
        launchedCommand: null,
        reviewedCommand: check.argv,
        previousDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
      });
      await vi.waitFor(
        async () =>
          expect(
            (await s.service.sessionReview('session_1')).executions![0]!.executionTrust
              .changedInputs,
          ).toMatchObject([
            {
              diff: expect.stringContaining(
                "\n-console.log(process.argv[2]);\n+console.log('edited');\n",
              ),
            },
          ]),
        { timeout: 10_000 },
      );
      expect((await s.call('read_file', { path: 'greeting.cjs' })).text).toContain('edited');
    } finally {
      spawned.mockRestore();
      await s.service.dispose();
      s.db.close();
    }
  });

  it('a person check never asks after agent edits or branch changes', async () => {
    const s = await fixture();
    try {
      const run = async () => {
        let prompts = 0;
        try {
          await s.manual();
        } catch (error) {
          expect(error).toMatchObject({ code: 'REPOSITORY_TRUST_REQUIRED' });
          prompts++;
          const view = await s.service.sessionReview('session_1');
          await s.service.sessionReview('session_1', { expectedHash: view.diskHash! });
          expect((await s.manual()).verdict).toBe('pass');
        }
        return prompts;
      };
      expect(await run()).toBe(0);
      await s.call('read_file', { path: 'a.txt' });
      await s.call('write_file', { path: 'a.txt', text: 'ordinary edit' });
      expect(await run()).toBe(0);
      await s.call('read_file', { path: 'greeting.cjs' });
      await s.call('write_file', { path: 'greeting.cjs', text: "console.log('agent entry');\n" });
      expect([await run(), await run()]).toEqual([0, 0]);
      const git = (...args: string[]) =>
        execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@e', ...args], {
          cwd: s.copy,
        });
      git('switch', '-qc', 'agent-change');
      git('commit', '-qam', 'agent edit');
      git('switch', '-qc', 'topic');
      writeFileSync(join(s.copy, 'greeting.cjs'), "console.log('topic');\n");
      git('commit', '-qam', 'topic');
      git('switch', '-q', 'agent-change');
      expect(await run()).toBe(0);
      git('switch', '-q', 'topic');
      expect([await run(), await run()]).toEqual([0, 0]);
    } finally {
      await s.service.dispose();
      s.db.close();
    }
  });

  it('an agent check of unaccepted dynamic repository content is skipped at once and the run goes on', async () => {
    const s = await fixture();
    const spawn = vi.spyOn(ownedProcesses, 'spawnOwnedProcess');
    const store = new SqliteRunStore(s.db);
    let result: ToolOutcome | undefined;
    try {
      const command = { ...check, argv: ['sh', '-c', 'sh "$1"', 'entry', 'hello.sh'] };
      writeCheck(s.original, command);
      writeCheck(s.copy, command);
      s.db.prepare("DELETE FROM runs WHERE id='run_1'").run();
      const harnesses = new HarnessService({ root: temp(), db: s.db, clock: s.clock });
      const profile = harnesses.saveProfile('checks', 0, {
        name: 'Checks',
        policy: 'trusted-native',
        resources: [],
        allowedTools: ['run_check'],
        checkIds: [check.id],
        startupCommands: [],
      });
      const main = agentConfig({
        harness: { profileId: profile.profileId, revision: profile.revision },
      });
      const coordinator = new Coordinator({
        clock: s.clock,
        timers: s.clock,
        ids: new SequentialIdFactory(),
        store,
        files: s.service,
        harnesses,
        agents: new ScriptedAgentAdapter({
          turns: 0,
          script: async (input, host) => {
            await host.reportHarness!({
              ok: true,
              snapshotHash: input.harness!.snapshotHash,
              tools: input.harness!.tools,
              diagnostics: [],
            });
            result = await host.invokeTool({ name: 'run_check', args: { commandId: check.id } });
            return { outcome: 'cancelled' };
          },
        }),
      });
      const transport = new InProcessTransport(coordinator);
      const started = await transport.startRun(
        runRequest({
          commandId: 'cancel_waiting_check',
          sessionId: 'session_1',
          permissionMode: 'auto',
          main,
        }),
      );
      if (!started.runId) throw new Error(started.receipt.error?.message);
      const runId = started.runId;
      await vi.waitFor(() => expect(result).toBeDefined(), { timeout: 10_000 });
      expect(result).toMatchObject({ ok: false, error: { code: 'REPOSITORY_TRUST_REQUIRED' } });
      await waitForProjection(transport, runId, (p) => TERMINAL_RUN_STATUSES.has(p.status));
      const facts = store
        .readEvents(runId, 0)
        .filter((e) => 'toolCallId' in e.payload && e.payload.toolCallId === result?.toolCallId);
      expect(
        facts.flatMap((e) =>
          e.type === 'tool.finished'
            ? [[e.payload.error, e.payload.errorCode]]
            : e.type === 'tool.blocked'
              ? [[e.payload.reason, e.payload.errorCode]]
              : [],
        ),
      ).toEqual([['skipped_untrusted', 'REPOSITORY_TRUST_REQUIRED']]);
      expect(spawn).not.toHaveBeenCalled();
      expect(
        (await s.service.sessionReview('session_1')).executions![0]!.executionTrust,
      ).toMatchObject({ outcome: 'skipped_untrusted', launchedCommand: null });
    } finally {
      spawn.mockRestore();
      await s.service.dispose();
      s.db.close();
    }
  });

  it('a working copy declaration a person runs uses its edited argv without asking or changing the original registration', async () => {
    const s = await fixture();
    try {
      const changed = { ...check, argv: ['node', 'greeting.cjs', 'copy-only'] };
      writeCheck(s.copy, changed);
      expect((await s.manual()).output.text.trim()).toBe('copy-only');
      expect(s.service.projectTools.latest('default')!.checks).toEqual([check]);
    } finally {
      await s.service.dispose();
      s.db.close();
    }
  });

  it('an unqualified persisted check cannot borrow a historic launch fingerprint after its declaration disappears', async () => {
    const s = await fixture();
    try {
      const old = { ...check, argv: ['node', '--version'] };
      for (const root of [s.original, s.copy]) writeCheck(root, old);
      s.accept();
      const config = s.service.projectTools.latest('default')!;
      const plan = await s.service.planCheck(
        {
          ...s.input,
          selection: { ...s.input.selection, revision: config.revision, hash: config.hash },
        },
        cancel,
      );
      expect(plan.contentReview).toBeDefined();
      s.db.prepare('DELETE FROM execution_registered_sources').run();
      s.db.prepare('DELETE FROM execution_review_scopes').run();
      for (const root of [s.copy, s.original])
        writeFileSync(join(root, '.corral/checks.json'), '[]');
      await expect(s.manual()).rejects.toMatchObject({ code: 'REPOSITORY_TRUST_REQUIRED' });
      expect(s.service.verifications('session_1', null)).toHaveLength(0);
    } finally {
      await s.service.dispose();
      s.db.close();
    }
  });

  it('a personally installed registry MCP launcher needs no repository review for its package name', async () => {
    const s = await fixture();
    try {
      const server = {
        id: 'installed',
        name: 'Installed',
        transport: 'stdio' as const,
        argv: ['npx', '-y', '@example/test-server@1.0.0'],
        timeoutMs: 5000,
        exposure: 'direct' as const,
      };
      const config = s.service.configureProjectTools(
        'default',
        s.service.projectTools.latest('default')!.revision,
        { checks: [], lspServers: [], mcpServers: [server] },
      );
      s.service.registerPersonalMcp('default', server);
      const selected = await s.service.runtimeMcp('run_1', {
        projectId: 'default',
        revision: config.revision,
        hash: config.hash,
        checkIds: [],
        lspServerIds: [],
        mcpServerIds: [server.id],
      });
      expect(selected.servers[0]?.content).toMatchObject({ source: 'personal' });
    } finally {
      await s.service.dispose();
      s.db.close();
    }
  });
  it('an agent MCP connection to unaccepted dynamic repository content is not opened and the call goes on', async () => {
    const s = await fixture();
    try {
      const { McpService } = await import('../src/harness/mcp-service.ts');
      const { McpCredentials } = await import('../src/harness/mcp-credentials.ts');
      const marker = join(temp(), 'processes');
      writeFileSync(marker, '');
      const pids = () => readFileSync(marker, 'utf8').split('\n').filter(Boolean);
      writeFileSync(
        join(s.copy, 'echo.cjs'),
        stdioProgram +
          "\nrequire('node:fs').appendFileSync(" +
          JSON.stringify(marker) +
          ", process.pid + '\\n');",
      );
      const server = {
        id: 'dynamic',
        name: 'Dynamic',
        transport: 'stdio' as const,
        argv: ['sh', '-c', 'node "$1"', 'entry', 'echo.cjs'],
        timeoutMs: 5000,
        exposure: 'direct' as const,
      };
      const config = s.service.configureProjectTools(
        'default',
        s.service.projectTools.latest('default')!.revision,
        { checks: [], lspServers: [], mcpServers: [server] },
      );
      s.service.registerPersonalMcp('default', server);
      const tool = 'mcp__dynamic__echo';
      const input = {
        runId: 'run_1',
        sessionId: 'session_1',
        executionId: 'exec_1',
        attemptNo: 1,
        harness: {
          policy: 'trusted-native',
          allowedTools: [tool],
          projectTools: {
            projectId: 'default',
            revision: config.revision,
            hash: config.hash,
            checkIds: [],
            lspServerIds: [],
            mcpServerIds: [server.id],
          },
        },
      } satisfies Parameters<InstanceType<typeof McpService>['authorization']>[0];
      s.db.prepare("UPDATE runs SET projection_json=? WHERE id='run_1'").run(
        JSON.stringify({
          executions: { exec_1: { status: 'active', attemptNo: 1, taskId: 'task' } },
          tasks: { task: { activeExecutionId: 'exec_1' } },
        }),
      );
      const mcp = new McpService(s.service, new McpCredentials({ directory: temp() }), {
        store: new SqliteHarnessStore(s.db, s.clock),
        clock: s.clock,
        leaseDirectory: temp(),
      });
      const ready = probeMcp({
        server,
        cwd: s.copy,
        leaseDirectory: temp(),
        signal: new AbortController().signal,
        authorization: (id) => mcp.authorization(input, id),
        dispatched: () => mcp.dispatched(input, server.id),
      });
      const outcome = await Promise.race([
        ready.then(
          () => 'opened',
          () => 'skipped',
        ),
        new Promise((done) => setTimeout(() => done('waiting'), 10_000)),
      ]);
      expect(outcome).toBe('skipped');
      expect(pids()).toEqual([]);
      expect(
        (await s.service.sessionReview('session_1')).executions!.map((e) => e.executionTrust),
      ).toMatchObject([
        { outcome: 'skipped_untrusted', commandId: server.id, launchedCommand: null },
      ]);
    } finally {
      await s.service.dispose();
      s.db.close();
    }
  }, 30000);
  it('an agent start leaves out an MCP server whose repository script nobody accepted, records skipped_untrusted and keeps the other server', async () => {
    const s = await fixture();
    try {
      const { McpService } = await import('../src/harness/mcp-service.ts');
      const { McpCredentials } = await import('../src/harness/mcp-credentials.ts');
      const marker = join(temp(), 'processes');
      writeFileSync(marker, '');
      writeFileSync(
        join(s.copy, 'echo.cjs'),
        stdioProgram +
          "\nrequire('node:fs').appendFileSync(" +
          JSON.stringify(marker) +
          ", process.pid + '\\n');",
      );
      const repository = {
        id: 'repo',
        name: 'Repository',
        transport: 'stdio' as const,
        argv: ['node', 'echo.cjs'],
        timeoutMs: 5000,
        exposure: 'direct' as const,
      };
      const installed = {
        id: 'installed',
        name: 'Installed',
        transport: 'stdio' as const,
        argv: ['npx', '-y', '@example/test-server@1.0.0'],
        timeoutMs: 5000,
        exposure: 'direct' as const,
      };
      s.service.configureProjectTools(
        'default',
        s.service.projectTools.latest('default')!.revision,
        { checks: [], lspServers: [], mcpServers: [repository, installed] },
      );
      for (const server of [repository, installed])
        s.service.registerPersonalMcp('default', server);
      const mcp = new McpService(s.service, new McpCredentials({ directory: temp() }), {
        store: new SqliteHarnessStore(s.db, s.clock),
        clock: s.clock,
        leaseDirectory: temp(),
      });
      const harnesses = new HarnessService({ root: temp(), db: s.db, clock: s.clock, mcp });
      const profile = harnesses.saveProfile('tools', 0, {
        name: 'Tools',
        policy: 'trusted-native',
        resources: [],
        allowedTools: ['mcp__repo__echo', 'mcp__installed__echo'],
        mcpServerIds: [repository.id, installed.id],
        startupCommands: [],
      });
      const snapshot = harnesses.preview(
        { profileId: profile.profileId, revision: profile.revision },
        'default',
      ).snapshot!;
      expect(snapshot.projectTools?.mcpServerIds).toEqual([repository.id, installed.id]);
      const resources = await harnesses.runtimeResources({
        harness: snapshot,
        inputs: [],
        runId: 'run_1',
        executionId: 'exec_1',
        attemptNo: 1,
      });
      expect(resources.mcp?.map(({ server }) => server.id)).toEqual([installed.id]);
      expect(readFileSync(marker, 'utf8')).toBe('');
      expect(
        s.service.sharedConfig.decisions
          .records({ runId: 'run_1' })
          .map((record) => record.executionTrust),
      ).toMatchObject([
        {
          outcome: 'skipped_untrusted',
          commandId: repository.id,
          launchedCommand: null,
          owner: { effectId: 'mcp_start' },
        },
      ]);
      const call = {
        runId: 'run_1',
        sessionId: 'session_1',
        executionId: 'exec_1',
        attemptNo: 1,
        harness: snapshot,
      };
      await expect(mcp.checkTool(call, 'mcp__installed__unpicked', {})).rejects.toThrow(
        'not selected',
      );
      await expect(mcp.checkTool(call, 'mcp__installed__echo', {})).resolves.toMatchObject({
        source: 'personal',
      });
      await expect(mcp.checkTool(call, 'list_mcp_resources', {})).resolves.toBeUndefined();
      await expect(mcp.checkTool(call, 'mcp__repo__echo', {})).rejects.toMatchObject({
        code: 'REPOSITORY_TRUST_REQUIRED',
      });
    } finally {
      await s.service.dispose();
      s.db.close();
    }
  }, 30000);
  it('an agent start leaves out repository skills no accepted version covers and records skipped_untrusted once per run without waiting', async () => {
    const s = await fixture();
    try {
      const { McpService } = await import('../src/harness/mcp-service.ts');
      const { McpCredentials } = await import('../src/harness/mcp-credentials.ts');
      const skill = (name: string, body: string) => {
        mkdirSync(join(s.copy, '.corral/skills', name), { recursive: true });
        writeFileSync(
          join(s.copy, '.corral/skills', name, 'SKILL.md'),
          `---\nname: ${name}\ndescription: ${name} rules\n---\n${body}\n`,
        );
      };
      skill('house-style', 'Use tabs.');
      skill('kept', 'Keep it.');
      const review = await s.service.sessionReview('session_1');
      await s.service.sessionReview('session_1', { expectedHash: review.diskHash! });
      skill('house-style', 'Use spaces.');
      skill('fresh', 'New rule.');
      const mcp = new McpService(s.service, new McpCredentials({ directory: temp() }), {
        store: new SqliteHarnessStore(s.db, s.clock),
        clock: s.clock,
        leaseDirectory: temp(),
      });
      const harnesses = new HarnessService({ root: temp(), db: s.db, clock: s.clock, mcp });
      const profile = harnesses.saveProfile('plain', 0, {
        name: 'Plain',
        policy: 'strict',
        resources: [],
        allowedTools: [],
        startupCommands: [],
      });
      const snapshot = harnesses.preview(
        { profileId: profile.profileId, revision: profile.revision },
        'default',
      ).snapshot!;
      const start = (executionId: string) =>
        harnesses.runtimeResources({
          harness: snapshot,
          inputs: [],
          runId: 'run_1',
          executionId,
          attemptNo: 1,
        });
      expect((await start('exec_1')).skills).toEqual([]);
      await start('exec_2');
      const records = s.service.sharedConfig.decisions
        .records({ runId: 'run_1' })
        .map((record) => record.executionTrust)
        .sort((a, b) => String(a.commandId).localeCompare(String(b.commandId)));
      const owner = {
        runId: 'run_1',
        executionId: 'exec_1',
        attemptNo: 1,
        effectId: 'skill_start',
      };
      expect(records).toMatchObject([
        {
          source: 'repository',
          outcome: 'skipped_untrusted',
          commandId: 'fresh',
          reviewedCommand: '.corral/skills/fresh/SKILL.md',
          launchedCommand: null,
          previousDigest: null,
          previousCommand: null,
          changedInputs: [],
          owner,
        },
        {
          source: 'repository',
          outcome: 'skipped_untrusted',
          commandId: 'house-style',
          reviewedCommand: '.corral/skills/house-style/SKILL.md',
          launchedCommand: null,
          previousDigest: expect.stringMatching(/^[0-9a-f]{64}$/),
          previousCommand: '.corral/skills/house-style/SKILL.md',
          changedInputs: [{ path: '.corral/skills/house-style/SKILL.md' }],
          owner,
        },
      ]);
      expect(records[1]!.digest).not.toBe(records[1]!.previousDigest);
      await vi.waitFor(
        () =>
          expect(
            s.service.sharedConfig.decisions
              .records({ runId: 'run_1' })
              .find((record) => record.executionTrust.commandId === 'house-style')!.executionTrust
              .changedInputs,
          ).toMatchObject([{ diff: expect.stringContaining('\n-Use tabs.\n+Use spaces.\n') }]),
        { timeout: 10_000 },
      );
    } finally {
      await s.service.dispose();
      s.db.close();
    }
  }, 30000);
  it('keeps the digest, previous command and actual launch in each local check record after revocation', async () => {
    const s = await fixture();
    try {
      const first = await s.manual();
      const next = { ...check, argv: ['node', 'greeting.cjs', 'second'] };
      writeCheck(s.original, next);
      writeCheck(s.copy, next);
      s.accept();
      const second = await s.manual();
      expect([first.output.text.trim(), second.output.text.trim()]).toEqual(['first', 'second']);
      s.shared.revoke('default');
      const records = s.service.verifications('session_1', null);
      const firstRecord = records.find((r) => r.verificationId === first.verificationId);
      expect(firstRecord).toMatchObject({
        executionTrust: {
          source: 'repository',
          digest: expect.stringMatching(/^[a-f0-9]{64}$/),
          previousDigest: null,
          previousCommand: null,
          reviewedCommand: check.argv,
          launchedCommand: check.argv,
        },
      });
      const firstDigest =
        firstRecord &&
        'executionTrust' in firstRecord &&
        (firstRecord.executionTrust as { digest: string }).digest;
      const secondRecord = records.find((r) => r.verificationId === second.verificationId);
      expect(secondRecord).toMatchObject({
        executionTrust: {
          source: 'repository',
          digest: expect.stringMatching(/^[a-f0-9]{64}$/),
          previousDigest: firstDigest,
          previousCommand: check.argv,
          reviewedCommand: next.argv,
          launchedCommand: next.argv,
        },
      });
      expect(secondRecord).not.toMatchObject({ executionTrust: { digest: firstDigest } });
    } finally {
      await s.service.dispose();
      s.db.close();
    }
  });

  it('keeps a failed process start distinct from the command the person reviewed', async () => {
    const spawn = vi.spyOn(ownedProcesses, 'spawnOwnedProcess');
    const s = await fixture();
    try {
      spawn.mockImplementationOnce(() => {
        throw new Error('fixture process unavailable');
      });
      const result = await s.manual();
      expect(result).toMatchObject({ state: 'error', exitCode: null });
      const record = s.service
        .verifications('session_1', result.tree)
        .find((row) => row.verificationId === result.verificationId);
      expect(record).toMatchObject({
        executionTrust: {
          digest: expect.stringMatching(/^[a-f0-9]{64}$/),
          reviewedCommand: check.argv,
          launchedCommand: null,
        },
      });
    } finally {
      spawn.mockRestore();
      await s.service.dispose();
      s.db.close();
    }
  });
});

describe('file broker', () => {
  it('records the managed edit worker deadline before the Coordinator deadline without changing the file', async () => {
    const clock = new FakeClock();
    const { host: channel, worker } = memoryChannelPair();
    const { db, service } = await setup((request, cancellation) => {
      const result = editText(request, { spawn: () => channel, timers: clock, cancellation });
      worker.send({ type: 'ready' });
      return result;
    });
    worker.onFrame(() => clock.advance(10_000));
    try {
      db.prepare("DELETE FROM runs WHERE id='run_1'").run();
      const store = new SqliteRunStore(db);
      const tools: ToolDescriptor[] = ['read_file', 'edit'].map((name) => ({
        name,
        source: 'corral',
        exposure: 'direct',
        schemaHash: 'a'.repeat(64),
        sideEffect: name === 'edit' ? 'workspace' : 'none',
      }));
      const harness: EffectiveHarnessSnapshot = {
        binding: { profileId: 'editor', revision: 1 },
        snapshotHash: 'b'.repeat(64),
        piVersion: '1.3.0',
        policyRevision: 1,
        policy: 'trusted-native',
        resources: [],
        allowedTools: tools.map((t) => t.name),
        tools,
        diagnostics: [],
      };
      const coordinator = new Coordinator({
        clock,
        timers: clock,
        ids: new SequentialIdFactory(),
        store,
        files: service,
        harnesses: { resolve: () => harness },
        agents: new ScriptedAgentAdapter({
          turns: 1,
          script: async (_input, host) => {
            await host.reportHarness!({
              ok: true,
              snapshotHash: harness.snapshotHash,
              tools,
              diagnostics: [],
            });
            await host.invokeTool({ name: 'read_file', args: { path: 'a.txt' } });
            await host.invokeTool({
              name: 'edit',
              args: { path: 'a.txt', edits: [{ oldText: 'one', newText: 'private edit' }] },
            });
            return { outcome: 'failed' };
          },
        }),
      });
      const main = agentConfig({
        harness: harness.binding,
        allowedWorkTools: ['read_file', 'write_file'],
      });
      const start = coordinator.startRun(
        runRequest({
          commandId: 'edit_deadline',
          sessionId: 'session_1',
          permissionMode: 'auto',
          main,
        }),
      );
      if (!start.runId) throw new Error(start.receipt.error?.message);
      const projection = await waitForProjection(
        new InProcessTransport(coordinator),
        start.runId,
        (p) => TERMINAL_RUN_STATUSES.has(p.status),
      );
      const edit = Object.values(projection.toolCalls).find((call) => call.name === 'edit');
      expect(clock.monotonicMs()).toBe(10_000);
      const finished = store
        .readEvents(start.runId, 0)
        .find((e) => e.type === 'tool.finished' && e.payload.toolCallId === edit?.toolCallId);
      expect(finished?.payload).toMatchObject({
        error: 'tool_timeout',
        errorCode: 'TARGET_TERMINAL',
        resultRef: null,
      });
      expect(readFileSync(join(service.copyOf('session_1')!.worktree, 'a.txt'), 'utf8')).toBe(
        'one\n',
      );
    } finally {
      await service.dispose();
      db.close();
    }
  });
  it('returns managed-file diagnostics to the agent and stores only the reason for missing and failed deletions', async () => {
    const { db, service, clock } = await setup(undefined, {
      unlink: async () => {
        throw new Error('private host failure');
      },
    });
    try {
      db.prepare("DELETE FROM runs WHERE id='run_1'").run();
      const store = new SqliteRunStore(db);
      const results: ToolOutcome[] = [];
      const coordinator = new Coordinator({
        clock,
        timers: clock,
        ids: new SequentialIdFactory(),
        store,
        files: service,
        agents: new ScriptedAgentAdapter({
          turns: 1,
          script: async (_input, host) => {
            results.push(
              await host.invokeTool({
                name: 'delete_file',
                args: { path: 'requested-private.txt' },
              }),
            );
            await host.invokeTool({ name: 'read_file', args: { path: 'a.txt' } });
            results.push(await host.invokeTool({ name: 'delete_file', args: { path: 'a.txt' } }));
            return { outcome: 'failed' };
          },
        }),
      });
      const main = agentConfig({ allowedWorkTools: ['read_file', 'delete_file'] });
      const start = coordinator.startRun(
        runRequest({
          commandId: 'delete',
          sessionId: 'session_1',
          permissionMode: 'auto',
          main,
        }),
      );
      if (!start.runId) throw new Error(start.receipt.error?.message);
      await waitForProjection(new InProcessTransport(coordinator), start.runId, (p) =>
        TERMINAL_RUN_STATUSES.has(p.status),
      );
      expect(results).toMatchObject([
        {
          ok: false,
          error: {
            code: 'TARGET_NOT_FOUND',
            message: expect.stringContaining('requested-private.txt'),
          },
        },
        {
          ok: false,
          error: { code: 'CAPABILITY_DENIED', message: expect.stringContaining('a.txt') },
        },
      ]);
      const outcomes = store
        .readEvents(start.runId, 0)
        .flatMap((e) =>
          e.type === 'tool.finished' && results.some((r) => r.toolCallId === e.payload.toolCallId)
            ? [e.payload]
            : [],
        );
      expect(outcomes).toMatchObject([
        { error: 'tool_target_changed', errorCode: 'TARGET_NOT_FOUND', resultRef: null },
        { error: 'tool_failed', errorCode: 'CAPABILITY_DENIED', resultRef: null },
      ]);
      expect(outcomes.map((o) => o.error).join(' ')).not.toMatch(/private|a\.txt|could not/);
    } finally {
      await service.dispose();
      db.close();
    }
  });
  it('checks the read ledger before granting a managed write and withholds publication if the grant fails', async () => {
    const { service, call, db } = await setup();
    const grant = vi.fn(() => {
      throw new ToolRefusal('STORAGE_UNAVAILABLE', 'grant failed');
    });
    const write = () =>
      service.execute(
        {
          name: 'write_file',
          runId: 'run_1',
          executionId: 'exec_1',
          toolCallId: 'tool_write',
          args: { path: 'a.txt', text: 'new' },
        },
        { aborted: false, onCancel: () => () => {} },
        grant,
      );
    try {
      await expect(write()).rejects.toThrow(/read/i);
      expect(grant).not.toHaveBeenCalled();
      await call('read_file', { path: 'a.txt' });
      await expect(write()).rejects.toMatchObject({ code: 'STORAGE_UNAVAILABLE' });
      expect(grant).toHaveBeenCalledOnce();
      const nestedRoot = service.copyOf('session_1')!.worktree;
      await expect(
        service.execute(
          {
            name: 'write_file',
            runId: 'run_1',
            executionId: 'exec_1',
            toolCallId: 'nested_write',
            args: { path: 'unpublished/note.txt', text: 'draft' },
          },
          { aborted: false, onCancel: () => () => {} },
          grant,
        ),
      ).rejects.toMatchObject({ code: 'STORAGE_UNAVAILABLE' });
      expect(existsSync(join(nestedRoot, 'unpublished'))).toBe(false);
      expect(readFileSync(join(service.copyOf('session_1')!.worktree, 'a.txt'), 'utf8')).toBe(
        'one\n',
      );
    } finally {
      await service.dispose();
      db.close();
    }
  });
  it('reports a missing list folder as a safe typed refusal', async () => {
    const s = await setup();
    try {
      await expect(s.call('list_files', { path: 'missing-private-folder' })).rejects.toMatchObject({
        code: 'TARGET_NOT_FOUND',
        message: 'the folder is unavailable',
      });
      await expect(s.call('list_files', { path: 'missing-private-folder' })).rejects.toBeInstanceOf(
        ToolRefusal,
      );
    } finally {
      await s.service.dispose();
      s.db.close();
    }
  });
  it('list_files with a folder that names the root lists the root; other paths keep their refusals', async () => {
    const s = await setup();
    try {
      const root = s.service.copyOf('session_1')!.worktree;
      mkdirSync(join(root, 'src'));
      writeFileSync(join(root, 'src', 'b.txt'), 'two\n');
      const whole = await s.call('list_files', {});
      expect(whole.files).toEqual(
        expect.arrayContaining([
          { path: 'a.txt', bytes: 4 },
          { path: 'src/b.txt', bytes: 4 },
        ]),
      );
      for (const path of ['.', './', ''])
        expect(await s.call('list_files', { path })).toEqual(whole);
      expect((await s.call('list_files', { path: './src' })).files).toEqual([
        { path: 'src/b.txt', bytes: 4 },
      ]);
      await expect(s.call('list_files', { path: '..' })).rejects.toMatchObject({
        code: 'CAPABILITY_DENIED',
      });
      await expect(s.call('list_files', { path: '/etc' })).rejects.toMatchObject({
        code: 'SCHEMA_INVALID',
      });
      for (const path of ['.git', '.corral', './.git'])
        await expect(s.call('list_files', { path })).rejects.toMatchObject({
          code: 'CAPABILITY_DENIED',
        });
      // A file tool still refuses a path that names no file.
      for (const path of ['.', './'])
        await expect(s.call('read_file', { path })).rejects.toMatchObject({
          code: 'SCHEMA_INVALID',
          message: 'the path names no file',
        });
    } finally {
      await s.service.dispose();
      s.db.close();
    }
  });
  it('counts only the lines returned by Pi read and joins them with matching Unicode ranges', async () => {
    const s = await setup();
    try {
      const root = s.service.copyOf('session_1')!.worktree;
      const path = 'range.txt';
      writeFileSync(join(root, path), '\ufeffA🙂\r\n둘\r\nlast');
      expect(await s.call('read', { path, offset: 2, limit: 1 })).toMatchObject({
        readPage: {
          startLine: 2,
          endLine: 2,
          totalLines: 3,
          truncated: true,
          nextOffset: 3,
          text: '둘\r',
        },
      });
      const replace = () => s.call('write_file', { path, text: 'now covered' });
      await expect(replace()).rejects.toThrow(/read/);
      expect(await s.call('read_file', { path, offset: 0, limit: 4 })).toMatchObject({
        text: 'A🙂\r\n',
        nextOffset: 4,
        complete: false,
      });
      await expect(replace()).rejects.toThrow(/read/);
      expect(await s.call('read_file', { path, offset: 7 })).toMatchObject({
        text: 'last',
        nextOffset: null,
        complete: false,
      });
      await replace();
      expect(readFileSync(join(root, path), 'utf8')).toBe('now covered');
    } finally {
      await s.service.dispose();
      s.db.close();
    }
  });
  it('leaves unshown lines beyond the Pi display limit unread even below 8192 characters', async () => {
    const s = await setup();
    try {
      const root = s.service.copyOf('session_1')!.worktree;
      for (const [path, body] of [
        ['lines.txt', 'a\n'.repeat(2000) + 'tail'],
        ['bytes.txt', '🙂'.repeat(8000) + '\n' + 'x'.repeat(22000)],
      ] as const) {
        writeFileSync(join(root, path), body);
        const endLine = path === 'lines.txt' ? 2000 : 1;
        expect(await s.call('read', { path })).toMatchObject({
          readPage: { startLine: 1, endLine, truncated: true, nextOffset: endLine + 1 },
        });
        await expect(s.call('write_file', { path, text: 'replace' })).rejects.toThrow(/read/);
        await s.call('read', { path, offset: path === 'lines.txt' ? 2001 : 2 });
        await s.call('write_file', { path, text: 'covered' });
      }
    } finally {
      await s.service.dispose();
      s.db.close();
    }
  });
  it('locates the first search match without granting file read evidence', async () => {
    const s = await setup();
    try {
      const root = s.service.copyOf('session_1')!.worktree;
      const path = 'search.txt';
      const before = '한🙂İ\r\n' + 'a'.repeat(9500) + '\n  ';
      const text = before + 'FiNdMe\nfindme';
      writeFileSync(join(root, path), '\ufeff' + text);
      const result = await s.call('list_files', { query: 'findme' });
      const offset = Array.from(before).length;
      expect(result.files).toEqual([
        { path, bytes: Buffer.byteLength('\ufeff' + text), match: { line: 3, offset } },
      ]);
      await expect(s.call('write_file', { path, text: 'unread' })).rejects.toThrow(/read/);
      expect(await s.call('read_file', { path, offset, limit: 6 })).toMatchObject({
        text: 'FiNdMe',
        nextOffset: offset + 6,
        complete: false,
      });
    } finally {
      await s.service.dispose();
      s.db.close();
    }
  });
  it('searches the whole tool page with lowercase expansion and only locates the first 20 matches', async () => {
    const s = await setup();
    try {
      const root = s.service.copyOf('session_1')?.worktree;
      if (!root) throw new Error('fixture copy missing');
      for (let i = 0; i < 9; i++) writeFileSync(join(root, `a${i}`), 'x'.repeat(1024 * 1024));
      const body = '\uFEFF🙂\r\nİ';
      const paths = Array.from({ length: 23 }, (_, i) => `found-${String(i).padStart(2, '0')}`);
      for (const path of paths) writeFileSync(join(root, path), body);
      const result = await s.call('list_files', { query: 'i' });
      expect(result).toEqual({
        truncated: false,
        files: paths.map((path, i) => ({
          path,
          bytes: Buffer.byteLength(body),
          ...(i < 20 ? { match: { line: 2, offset: 3 } } : {}),
        })),
      });
      await expect(s.call('write_file', { path: paths[0], text: 'unread' })).rejects.toThrow(
        /read/,
      );
    } finally {
      await s.service.dispose();
      s.db.close();
    }
  });
  it('paged file reads do not authorize replacing unread content', async () => {
    const s = await setup();
    try {
      const root = s.service.copyOf('session_1')!.worktree;
      const text = '한글🙂'.repeat(5000);
      writeFileSync(join(root, 'large.txt'), text);
      const first = await s.call('read_file', { path: 'large.txt' });
      expect(Array.from(String(first.text)).length).toBeLessThanOrEqual(8192);
      expect(first).toMatchObject({ complete: false, nextOffset: 8192 });
      await expect(
        s.call('write_file', { path: 'large.txt', text: 'unread overwrite' }),
      ).rejects.toThrow(/read/);
      const second = await s.call('read_file', { path: 'large.txt', offset: first.nextOffset });
      expect(String(first.text) + String(second.text)).toBe(text);
      await s.call('write_file', { path: 'large.txt', text: 'reviewed replacement' });
    } finally {
      await s.service.dispose();
      s.db.close();
    }
  });
  it('read gives the worker a whole large file, and that is enough to edit it', async () => {
    const s = await setup();
    try {
      const root = s.service.copyOf('session_1')!.worktree;
      const text = `${'first\n'.repeat(4000)}last\n`;
      writeFileSync(join(root, 'large.txt'), text);
      expect((await s.call('read', { path: 'large.txt' })).text).toBe(text);
      const edit = (oldText: string, newText: string) =>
        s.call('edit', { path: 'large.txt', edits: [{ oldText, newText }] });
      await edit('last', 'final');
      await edit('final', 'end');
      expect(readFileSync(join(root, 'large.txt'), 'utf8')).toBe(`${'first\n'.repeat(4000)}end\n`);
    } finally {
      await s.service.dispose();
      s.db.close();
    }
  });
  it('read and edit do not authorize replacing content the worker was not shown', async () => {
    const s = await setup();
    try {
      const root = s.service.copyOf('session_1')!.worktree;
      writeFileSync(join(root, 'large.txt'), `${'first\n'.repeat(4000)}last\n`);
      await s.call('read', { path: 'large.txt' });
      await expect(s.call('write', { path: 'large.txt', content: 'overwrite' })).rejects.toThrow(
        /read/,
      );
      await s.call('edit', { path: 'large.txt', edits: [{ oldText: 'last', newText: 'end' }] });
      await expect(s.call('write', { path: 'large.txt', content: 'overwrite' })).rejects.toThrow(
        /read/,
      );
    } finally {
      await s.service.dispose();
      s.db.close();
    }
  });
  it('a read of part of a file does not outlive a change to it', async () => {
    const s = await setup();
    try {
      const root = s.service.copyOf('session_1')!.worktree;
      writeFileSync(join(root, 'large.txt'), `${'first\n'.repeat(4000)}last\n`);
      await s.call('read', { path: 'large.txt' });
      writeFileSync(join(root, 'large.txt'), `${'second\n'.repeat(4000)}last\n`);
      await expect(
        s.call('edit', { path: 'large.txt', edits: [{ oldText: 'last', newText: 'end' }] }),
      ).rejects.toThrow(/changed since/);
    } finally {
      await s.service.dispose();
      s.db.close();
    }
  });
  it('edit still needs a read of the file', async () => {
    const s = await setup();
    try {
      const root = s.service.copyOf('session_1')!.worktree;
      writeFileSync(join(root, 'large.txt'), 'last\n');
      await expect(
        s.call('edit', { path: 'large.txt', edits: [{ oldText: 'last', newText: 'end' }] }),
      ).rejects.toThrow(/read large.txt/);
    } finally {
      await s.service.dispose();
      s.db.close();
    }
  });
  it('identifies the binding and advances the copy generation after recreation', async () => {
    const s = await setup();
    try {
      const first = s.service.worktreeView('session_1');
      expect(first).toMatchObject({ bindingId: expect.any(String), copyGeneration: 1 });
      await s.service.removeWorktree('session_1');
      const second = await s.service.createWorktree('session_1', 'default');
      expect(second).toMatchObject({ bindingId: first?.bindingId, copyGeneration: 2 });
      s.service.acquireRun('run_1', 'session_1', true);
      expect(
        s.db
          .prepare(
            "SELECT copy_generation FROM workspace_access WHERE owner_kind='run' AND owner_id='run_1'",
          )
          .get(),
      ).toEqual({ copy_generation: 2 });
    } finally {
      await s.service.dispose();
      s.db.close();
    }
  });

  it('protects active and uncertain readers from removal and rejects acquisition during removal', async () => {
    const s = await setup();
    try {
      const copy = s.service.copyOf('session_1');
      if (!copy) throw new Error('working copy missing');
      const path = copy.worktree;
      s.service.acquireRun('run_1', 'session_1', false);
      await expect(s.service.removeWorktree('session_1')).rejects.toThrow(/owner|access/);
      expect(existsSync(path)).toBe(true);
      s.service.releaseRun('run_1', false);
      await expect(s.service.removeWorktree('session_1')).rejects.toThrow(/owner|access/);
      rmSync(path, { recursive: true, force: true });
      await expect(s.service.removeWorktree('session_1')).rejects.toThrow(/owner|access/);
      s.service.confirmWorkerRecovery();
      const removal = s.service.removeWorktree('session_1');
      expect(() => s.service.acquireRun('late_reader', 'session_1', false)).toThrow(ToolRefusal);
      await removal;
      expect(s.service.worktreeView('session_1')).toBeNull();
      expect(existsSync(path)).toBe(false);
    } finally {
      await s.service.dispose();
      s.db.close();
    }
  });

  it('runtime file identity refuses changed, foreign and uncertain trees', async () => {
    const s = await setup();
    const root = s.service.copyOf('session_1')!.worktree;
    try {
      const reference = await s.service.captureRuntimeFiles('run_1', 'runtime_files');
      if (!reference) throw new Error('a working copy run has runtime files');
      await s.service.captureRuntimeFiles('run_1', 'runtime_files_second');
      expect(await s.service.verifyRuntimeFiles('run_1', reference)).toBe(true);
      expect(await s.service.verifyRuntimeFiles('run_missing', reference)).toBe(false);
      expect(
        await s.service.verifyRuntimeFiles('run_1', { ...reference, manifestHash: '0'.repeat(64) }),
      ).toBe(false);
      writeFileSync(join(root, 'a.txt'), 'Changed after boundary');
      expect(await s.service.verifyRuntimeFiles('run_1', reference)).toBe(false);
      s.db
        .prepare(
          "INSERT INTO work_sessions (id,project_id,title,objective,pinned,revision,created_at,updated_at,archived_at,entries_json) VALUES ('session_branch','default','Branch','',0,1,'x','x',NULL,'[]')",
        )
        .run();
      expect(
        await s.service.branchFromCopy(
          'session_1',
          'session_branch',
          'Branch',
          await s.service.runStartPoint('run_1', reference),
        ),
      ).toBe(reference.tree);
      const branchRoot = s.service.copyOf('session_branch')!.worktree;
      expect(readFileSync(join(branchRoot, 'a.txt'), 'utf8')).toBe('one\n');
      expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('Changed after boundary');
      expect(
        await s.service.branchFromCopy(
          'session_1',
          'session_branch',
          'Branch',
          await s.service.runStartPoint('run_1', reference),
        ),
      ).toBe(reference.tree);
      expect(
        (await s.service.changes('session_branch', { kind: 'session' }, () => true)).files,
      ).toEqual([]);
      writeFileSync(join(root, 'a.txt'), 'one\n');
      s.db
        .prepare(
          'INSERT INTO checkpoint_restores (id,session_id,request_hash,result_json) VALUES (?,?,?,?)',
        )
        .run(
          'restore_uncertain',
          'session_1',
          'a'.repeat(64),
          JSON.stringify({ state: 'uncertain' }),
        );
      expect(await s.service.verifyRuntimeFiles('run_1', reference)).toBe(false);
    } finally {
      s.db.close();
    }
  });
  it('selected hunks preserve other changes and the index, checkpoint the correct target and reject stale edits', async () => {
    const s = await setup();
    const root = s.service.copyOf('session_1')!.worktree;
    try {
      const lines = Array.from({ length: 24 }, (_, i) => `line ${i + 1}\n`);
      const baseline = lines.join('');
      writeFileSync(join(root, 'a.txt'), baseline);
      writeFileSync(join(s.original, 'a.txt'), baseline);
      writeFileSync(join(s.original, 'unrelated.txt'), 'keep');
      const indexBefore = readFileSync(join(s.original, '.git/index'));
      // The managed copy has its own index; hunk work must not stage into it.
      const copyIndex = () => execFileSync('git', ['ls-files', '--stage', '-z'], { cwd: root });
      const copyIndexBefore = copyIndex();
      const before = await s.service.captureCheckpoint('session_1', {
        checkpointId: 'before_hunks',
        label: 'Before hunks',
      });
      lines[1] = 'first change\n';
      lines[21] = 'second change\n';
      writeFileSync(join(root, 'a.txt'), lines.join(''));
      const after = await s.service.captureCheckpoint('session_1', {
        checkpointId: 'after_hunks',
        label: 'After hunks',
      });
      const request = { from: before.tree!, to: after.tree!, path: 'a.txt' };
      const hunks = await s.service.hunks('session_1', request);
      expect(hunks.hunks).toHaveLength(2);
      const planInput = {
        ...request,
        planId: 'hunk_original',
        patchHash: hunks.patchHash,
        hunkIds: [hunks.hunks[0]!.id],
        action: 'apply_original' as const,
      };
      const plan = await s.service.planHunks('session_1', planInput);
      expect(plan.target).toBe('original');
      const restore = {
        operationId: 'apply_hunk',
        checkpointId: plan.checkpointId,
        manifestHash: plan.manifestHash,
        expectedTree: plan.expectedTree,
      };
      writeFileSync(join(s.original, 'a.txt'), 'user edit');
      await expect(s.service.restoreCheckpoint('session_1', restore)).rejects.toThrow(/changed/);
      expect(readFileSync(join(s.original, 'a.txt'), 'utf8')).toBe('user edit');
      writeFileSync(join(s.original, 'a.txt'), baseline);
      const applied = await s.service.restoreCheckpoint('session_1', restore);
      expect(applied.state).toBe('applied');
      expect(await s.service.restoreCheckpoint('session_1', restore)).toEqual(applied);
      expect(readFileSync(join(s.original, 'a.txt'), 'utf8')).toBe(
        baseline.replace('line 2\n', 'first change\n'),
      );
      expect(readFileSync(join(s.original, 'unrelated.txt'), 'utf8')).toBe('keep');
      expect(readFileSync(join(s.original, '.git/index'))).toEqual(indexBefore);
      expect(
        s.service
          .checkpoints('session_1')
          .find((item) => item.checkpointId === applied.beforeCheckpointId),
      ).toMatchObject({ target: 'original', state: 'ready', pinned: true });
      await expect(
        s.service.planHunks('session_1', {
          ...planInput,
          planId: 'bad_hunk',
          patchHash: 'f'.repeat(64),
        }),
      ).rejects.toThrow();
      const reverse = await s.service.planHunks('session_1', {
        ...planInput,
        planId: 'hunk_reverse',
        action: 'revert_working_copy',
        hunkIds: [hunks.hunks[1]!.id],
      });
      expect(
        (
          await s.service.restoreCheckpoint('session_1', {
            operationId: 'revert_hunk',
            checkpointId: reverse.checkpointId,
            manifestHash: reverse.manifestHash,
            expectedTree: reverse.expectedTree,
          })
        ).state,
      ).toBe('applied');
      expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe(
        baseline.replace('line 2\n', 'first change\n'),
      );
      expect(copyIndex()).toEqual(copyIndexBefore);
      await expect(
        s.service.planHunks('session_1', { ...planInput, hunkIds: [hunks.hunks[1]!.id] }),
      ).rejects.toThrow(/identity/);
      await expect(s.service.hunks('session_other', request)).rejects.toThrow();
      rmSync(join(s.original, 'a.txt'));
      const outside = join(temp(), 'protected');
      writeFileSync(outside, 'protected');
      symlinkSync(outside, join(s.original, 'a.txt'));
      await expect(
        s.service.planHunks('session_1', { ...planInput, planId: 'hunk_symlink' }),
      ).rejects.toThrow();
      expect(readFileSync(outside, 'utf8')).toBe('protected');
    } finally {
      s.db.close();
    }
  });

  it('checkpoints preserve a recovery copy and refuse stale, foreign and incomplete restores', async () => {
    const s = await setup();
    const root = s.service.copyOf('session_1')!.worktree;
    try {
      writeFileSync(join(root, 'image.bin'), Buffer.from([0, 1, 2, 255]));
      const checkpoint = await s.service.captureCheckpoint('session_1', {
        checkpointId: 'checkpoint_one',
        label: 'Before edit',
      });
      expect(checkpoint.state).toBe('ready');
      expect(
        await s.service.captureCheckpoint('session_1', {
          checkpointId: 'checkpoint_one',
          label: 'Before edit',
        }),
      ).toEqual(checkpoint);
      writeFileSync(join(root, 'a.txt'), 'user changes\n');
      const expectedTree = await s.service.currentTree('session_1');
      writeFileSync(join(root, 'a.txt'), 'newer user changes\n');
      await expect(
        s.service.restoreCheckpoint('session_1', {
          operationId: 'restore_stale',
          checkpointId: checkpoint.checkpointId,
          manifestHash: checkpoint.manifestHash,
          expectedTree,
        }),
      ).rejects.toThrow(/changed/);
      expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('newer user changes\n');
      const restore = await s.service.restoreCheckpoint('session_1', {
        operationId: 'restore_one',
        checkpointId: checkpoint.checkpointId,
        manifestHash: checkpoint.manifestHash,
        expectedTree: await s.service.currentTree('session_1'),
      });
      expect(restore.state).toBe('applied');
      expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('one\n');
      expect(readFileSync(join(root, 'image.bin'))).toEqual(Buffer.from([0, 1, 2, 255]));
      expect(
        s.service
          .checkpoints('session_1')
          .find((item) => item.checkpointId === restore.beforeCheckpointId),
      ).toMatchObject({ state: 'ready', pinned: true, kind: 'before_restore' });
      expect(readFileSync(join(s.original, 'a.txt'), 'utf8')).toBe('one\n');
      await expect(
        s.service.restoreCheckpoint('different_session', {
          operationId: 'restore_other',
          checkpointId: checkpoint.checkpointId,
          manifestHash: checkpoint.manifestHash,
          expectedTree: checkpoint.tree,
        }),
      ).rejects.toThrow();
      rmSync(join(root, 'a.txt'));
      symlinkSync(join(s.original, 'a.txt'), join(root, 'a.txt'));
      await expect(
        s.service.restoreCheckpoint('session_1', {
          operationId: 'restore_link',
          checkpointId: checkpoint.checkpointId,
          manifestHash: checkpoint.manifestHash,
          expectedTree: await s.service.currentTree('session_1'),
        }),
      ).rejects.toThrow();
      expect(readFileSync(join(s.original, 'a.txt'), 'utf8')).toBe('one\n');
      rmSync(join(root, 'a.txt'));
      writeFileSync(join(root, 'a.txt'), 'one\n');
      for (let i = 0; i < 52; i++) {
        await s.service.captureCheckpoint('session_1', {
          checkpointId: `checkpoint_gc${i}`,
          label: `GC ${i}`,
        });
        if (i > 0) s.service.pinCheckpoint('session_1', `checkpoint_gc${i}`, false);
        s.clock.advance(1);
      }
      s.clock.advance(31 * 86400_000);
      const ref = s.service.checkpointRef('session_1', 'checkpoint_gc1');
      const lock = join(s.original, '.git', ref + '.lock');
      writeFileSync(lock, 'busy');
      await expect(s.service.pruneCheckpoints('session_1')).rejects.toThrow();
      expect(
        s.service.checkpoints('session_1').find((p) => p.checkpointId === 'checkpoint_gc1')?.state,
      ).toBe('ready');
      rmSync(lock);
      expect((await s.service.pruneCheckpoints('session_1')).expired).toEqual(['checkpoint_gc1']);
      expect(existsSync(join(s.original, '.git', ref))).toBe(false);
      expect(
        s.service.checkpoints('session_1').find((item) => item.checkpointId === 'checkpoint_gc0')
          ?.state,
      ).toBe('ready');
      const pending = { ...restore, operationId: 'restore_crashed', state: 'applying' };
      s.db
        .prepare(
          'INSERT INTO checkpoint_restores (id,session_id,request_hash,result_json) VALUES (?,?,?,?)',
        )
        .run(pending.operationId, 'session_1', 'fixture', JSON.stringify(pending));
      const recovered = new WorkspaceService({
        db: s.db,
        clock: s.clock,
        worktreeRoot: join(temp(), 'recovery'),
        forbidden: [],
      });
      expect(
        recovered
          .checkpointRestores('session_1')
          .find((item) => item.operationId === pending.operationId)?.state,
      ).toBe('uncertain');
      s.db
        .prepare("UPDATE file_checkpoints SET state='incomplete' WHERE id=?")
        .run(checkpoint.checkpointId);
      await expect(
        s.service.restoreCheckpoint('session_1', {
          operationId: 'restore_incomplete',
          checkpointId: checkpoint.checkpointId,
          manifestHash: checkpoint.manifestHash,
          expectedTree: checkpoint.tree,
        }),
      ).rejects.toThrow(/complete/);
    } finally {
      s.db.close();
    }
  });
  it('reading a finished run never invents its missing end tree from later user changes', async () => {
    const s = await setup();
    try {
      await s.service.snapshotRun('run_1', 'session_1', 'start');
      const snapshots = s.service.runSnapshots('session_1');
      writeFileSync(join(s.service.copyOf('session_1')!.worktree, 'a.txt'), 'later user edit');
      const changes = await s.service.changes(
        'session_1',
        { kind: 'run', runId: 'run_1' },
        () => true,
      );
      expect(changes.to).toBeNull();
      expect(changes.unavailable).toBeTruthy();
      expect(s.service.runSnapshots('session_1')).toEqual(snapshots);
    } finally {
      s.db.close();
    }
  });
  it('MCP launch trust is tied to pinned configuration, working copy code and authentication scope', async () => {
    const s = await setup();
    try {
      const local = {
        id: 'local',
        name: 'Local',
        transport: 'stdio' as const,
        argv: [process.execPath, 'a.txt'],
        exposure: 'direct' as const,
        timeoutMs: 10000,
      };
      const remote = {
        id: 'docs',
        name: 'Docs',
        transport: 'http' as const,
        url: 'https://example.invalid/mcp',
        exposure: 'direct' as const,
        timeoutMs: 10000,
        auth: { kind: 'oauth' as const, credentialRef: 'docs_login', scope: 'read:docs' },
      };
      const config = s.service.configureProjectTools('default', 0, {
        checks: [],
        lspServers: [],
        mcpServers: [local, remote],
      });
      const selection = {
        projectId: 'default',
        revision: config.revision,
        hash: config.hash,
        checkIds: [],
        lspServerIds: [],
        mcpServerIds: ['local', 'docs'],
      };
      await expect(s.service.runtimeMcp('run_1', selection)).rejects.toMatchObject({
        code: 'CAPABILITY_DENIED',
      });
      const inspected = await s.service.inspectMcpServer('default', 'docs');
      await s.service.trustMcpServer('default', 'docs', inspected.fingerprint, true);
      const ids = async () =>
        (await s.service.runtimeMcp('run_1', selection)).servers.map((row) => row.server.id);
      expect(await ids()).toEqual(['docs']);
      const review = s.service.sharedConfig.status('default', s.original);
      s.service.sharedConfig.trust('default', s.original, review.diskHash!);
      const runtime = await s.service.runtimeMcp('run_1', selection);
      expect(runtime.servers.map((row) => row.server.id)).toEqual(['local', 'docs']);
      expect(runtime.cwd).toBe(s.service.copyOf('session_1')!.worktree);
      await expect(
        s.service.runtimeMcp('run_1', { ...selection, projectId: 'other' }),
      ).rejects.toThrow();
      const oldRemote = await s.service.inspectMcpServer('default', 'docs');
      s.service.configureProjectTools('default', 1, {
        checks: [],
        lspServers: [],
        mcpServers: [local, { ...remote, auth: { ...remote.auth, scope: 'write:docs' } }],
      });
      expect((await s.service.inspectMcpServer('default', 'docs')).fingerprint).not.toBe(
        oldRemote.fingerprint,
      );
      expect((await s.service.runtimeMcp('run_1', selection)).servers[1]!.server).toEqual(remote);
      writeFileSync(join(runtime.cwd, 'a.txt'), 'changed server code');
      expect(await ids()).toEqual(['docs']);
    } finally {
      s.db.close();
    }
  });
  it('changing legacy check settings retains MCP definitions', async () => {
    const s = await setup();
    try {
      const mcp = {
        id: 'docs',
        name: 'Docs',
        transport: 'http' as const,
        url: 'https://example.invalid/mcp',
        exposure: 'direct' as const,
        timeoutMs: 10000,
        auth: { kind: 'none' as const },
      };
      s.service.configureProjectTools('default', 0, {
        checks: [],
        lspServers: [],
        mcpServers: [mcp],
      });
      await s.service.configure('default', {
        ...checkVersion(await s.service.view('default')),
        verifyCommands: [],
      });
      expect(s.service.projectTools.latest('default')?.mcpServers).toEqual([mcp]);
    } finally {
      s.db.close();
    }
  });
  it('creates comparison copies from the exact requested commit even after the source HEAD moves', async () => {
    const s = await setup();
    try {
      const first = s.service.worktreeView('session_1')!.baseCommit;
      writeFileSync(join(s.original, 'a.txt'), 'new source\n');
      execFileSync(
        'git',
        ['-c', 'user.name=t', '-c', 'user.email=t@e', 'commit', '-qam', 'second'],
        { cwd: s.original },
      );
      s.db
        .prepare(
          "INSERT INTO work_sessions (id, project_id, title, objective, pinned, revision, created_at, updated_at, archived_at, entries_json) VALUES ('session_2', 'default', 't', '', 0, 1, 'x', 'x', NULL, '[]')",
        )
        .run();
      const second = await s.service.createWorktree('session_2', 'default', first);
      expect(second.baseCommit).toBe(first);
      expect(readFileSync(join(s.service.copyOf('session_2')!.worktree, 'a.txt'), 'utf8')).toBe(
        'one\n',
      );
      expect(readFileSync(join(s.original, 'a.txt'), 'utf8')).toBe('new source\n');
    } finally {
      s.db.close();
    }
  });
  it('limits structural queries to admitted sources, rejects changed files and grants no edit evidence', async () => {
    const calls: string[][] = [];
    const s = await setup(undefined, undefined, undefined, undefined, {
      available: true,
      close: async () => {},
      async query(_binding, request, grant) {
        grant();
        calls.push(request.files.map((f) => f.path));
        if (request.query === 'stale') writeFileSync(join(root, 'a.ts'), 'changed on disk');
        return {
          id: 1,
          rules: [],
          items: [{ file: 'a.ts', line: 1, name: 'total', kind: 'function' }],
          summary: { files: 1, matches: 1, errors: [] },
          truncated: false,
          unsupported: [],
        };
      },
    });
    const root = s.service.copyOf('session_1')!.worktree;
    writeFileSync(join(root, 'a.ts'), 'function total(){}');
    writeFileSync(join(root, '.env'), 'secret');
    const grant = vi.fn();
    const query = (paths: string[], term?: string) =>
      s.service.codeGraph(
        { runId: 'run_1', query: { op: 'outline', paths, ...(term ? { query: term } : {}) } },
        { aborted: false, onCancel: () => () => {} },
        grant,
      );
    try {
      for (const path of ['.env', '../elsewhere.ts', '.git/config', 'skills/test/x.ts'])
        await expect(query(['a.ts', path])).rejects.toThrow();
      expect(calls).toEqual([]);
      expect(await query(['a.ts'])).toMatchObject({
        provenance: 'structural',
        items: [{ name: 'total' }],
      });
      expect(calls).toEqual([['a.ts']]);
      expect(grant).toHaveBeenCalledOnce();
      await expect(s.call('write_file', { path: 'a.ts', text: 'no' })).rejects.toThrow(/read/i);
      await expect(query(['a.ts'], 'stale')).rejects.toThrow(/changed/i);
    } finally {
      await s.service.dispose();
      s.db.close();
    }
  });

  it('distinguishes a missing LSP executable from a denied or untrusted launch', async () => {
    const s = await lspSetup('uninstalled');
    const input = {
      ...s.input,
      query: { operation: 'symbols' as const, serverId: 'fixture', path: 'a.txt' },
    };
    try {
      await expect(s.service.planLsp(input, s.cancellation)).rejects.toMatchObject({
        name: 'LanguageServerMissing',
      });
      await expect(
        s.service.planLsp(
          { ...input, selection: { ...input.selection, lspServerIds: [] } },
          s.cancellation,
        ),
      ).rejects.toThrow(/not selected/);
      s.service.sharedConfig.revokeScope(s.service.sharedConfig.sessionScope('session_1'));
      await expect(s.service.planLsp(input, s.cancellation)).rejects.not.toMatchObject({
        name: 'LanguageServerMissing',
      });
    } finally {
      await s.service.dispose();
      s.db.close();
    }
  });
  async function lspSetup(
    mode = 'normal',
    lsp?: ConstructorParameters<typeof WorkspaceService>[0]['lsp'],
    io?: ConstructorParameters<typeof WorkspaceService>[0]['io'],
  ) {
    const s = await setup(undefined, io, lsp);
    const root = s.service.copyOf('session_1')?.worktree;
    if (!root) throw new Error('missing copy');
    const fixture = readFileSync(
      new URL('./fixtures/lsp-server.mjs', import.meta.url),
      'utf8',
    ).replace(
      "'vscode-languageserver-protocol/node'",
      JSON.stringify(import.meta.resolve('vscode-languageserver-protocol/node')),
    );
    writeFileSync(join(root, 'server.mjs'), fixture);
    writeFileSync(join(root, 'b.txt'), 'target\n');
    const config = s.service.configureProjectTools('default', 0, {
      checks: [],
      lspServers: [
        {
          id: 'fixture',
          name: 'Fixture LSP',
          argv:
            mode === 'uninstalled'
              ? [join(temp(), 'node'), 'server.mjs']
              : [process.execPath, 'server.mjs', mode],
          // The owned Windows transport starts its native Job helper before
          // the real LSP server. These cases test URI scope and read evidence,
          // rather than intentionally timing out during transport startup.
          timeoutMs: process.platform === 'win32' ? 10000 : 1000,
          languageIds: ['plaintext'],
          fileExtensions: ['.txt'],
        },
      ],
    });
    const scope = s.service.sharedConfig.sessionScope('session_1');
    s.service.sharedConfig.trustScope(scope, s.service.sharedConfig.view(scope).diskHash!);
    const input = {
      runId: 'run_1',
      executionId: 'exec_1',
      attemptNo: 1,
      effectId: 'effect_lsp',
      selection: {
        projectId: 'default',
        revision: config.revision,
        hash: config.hash,
        checkIds: [],
        lspServerIds: ['fixture'],
      },
      query: {
        serverId: 'fixture',
        path: 'a.txt',
        operation: 'definition' as const,
        position: { line: 0, character: 0 },
      },
    };
    return { ...s, root, input, cancellation: { aborted: false, onCancel: () => () => {} } };
  }
  async function proposalSetup(io?: ConstructorParameters<typeof WorkspaceService>[0]['io']) {
    const s = await lspSetup(
      'normal',
      {
        query: async (input) => ({
          kind: 'edits',
          actions: [
            {
              title: 'Update names',
              edit: {
                documentChanges: [
                  {
                    textDocument: { uri: input.document.uri, version: 1 },
                    edits: [
                      {
                        range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } },
                        newText: 'updated',
                      },
                    ],
                  },
                  {
                    textDocument: {
                      uri: new URL('./b.txt', input.document.uri).href,
                      version: null,
                    },
                    edits: [
                      {
                        range: { start: { line: 0, character: 0 }, end: { line: 0, character: 6 } },
                        newText: 'changed',
                      },
                    ],
                  },
                ],
              },
            },
          ],
          durationMs: 1,
          truncated: false,
        }),
      },
      io,
    );
    const input = {
      ...s.input,
      query: { ...s.input.query, operation: 'rename' as const, newName: 'updated' },
    };
    const plan = await s.service.planLsp(input, s.cancellation);
    const result = await s.service.runLsp(input, plan, plan.fingerprint, s.cancellation);
    if (result.result.kind !== 'proposals' || !result.result.proposals[0])
      throw new Error('proposal missing');
    const proposal = s.service.lspProposal('session_1', result.result.proposals[0].proposalId);
    return { ...s, input, proposal };
  }
  it.each(['ignored-target', 'ignored-source', 'filtered-target'])(
    'refuses LSP changes whose original bytes are outside the fixed tree (%s)',
    async (kind) => {
      const s = await lspSetup('normal', {
        query: async (input) => {
          if (kind === 'ignored-target') writeFileSync(join(s.root, 'b.txt'), 'external\n');
          return {
            kind: 'edits',
            actions: [
              {
                title: 'Old rename',
                edit: {
                  changes: {
                    [new URL('./b.txt', input.document.uri).href]: [
                      {
                        range: { start: { line: 0, character: 0 }, end: { line: 0, character: 6 } },
                        newText: 'changed',
                      },
                    ],
                  },
                },
              },
            ],
            durationMs: 1,
            truncated: false,
          };
        },
      });
      if (kind === 'filtered-target') {
        writeFileSync(join(s.root, '.gitattributes'), 'b.txt text eol=lf\n');
        writeFileSync(join(s.root, 'b.txt'), 'target\r\n');
      } else writeFileSync(join(s.root, '.gitignore'), 'b.txt\n');
      const input = {
        ...s.input,
        query: {
          ...s.input.query,
          path: kind === 'ignored-source' ? 'b.txt' : 'a.txt',
          operation: 'rename' as const,
          newName: 'changed',
        },
      };
      const plan = await s.service.planLsp(input, s.cancellation);
      try {
        await expect(
          s.service.runLsp(input, plan, plan.fingerprint, s.cancellation),
        ).rejects.toThrow(/snapshot|fixed tree/);
        expect(s.service.lspProposals('session_1')).toEqual([]);
        expect(readFileSync(join(s.root, 'b.txt'), 'utf8')).toBe(
          kind === 'ignored-target'
            ? 'external\n'
            : kind === 'filtered-target'
              ? 'target\r\n'
              : 'target\n',
        );
      } finally {
        s.db.close();
      }
    },
  );
  it('keeps a pending language-server proposal on its originating Run without a person-call', async () => {
    const s = await proposalSetup();
    try {
      expect(s.service.lspProposals('session_1')).toMatchObject([
        { proposalId: s.proposal.proposalId, runId: 'run_1', state: 'pending' },
      ]);
      expect(readInbox(s.db, { sessionId: 'session_1' })).toEqual([]);
      s.service.dismissLspProposal('session_1', s.proposal.proposalId, s.proposal.hash);
      expect(s.service.lspProposals('session_1')).toMatchObject([{ state: 'dismissed' }]);
      expect(readInbox(s.db, { sessionId: 'session_1' })).toEqual([]);
    } finally {
      s.db.close();
    }
  });
  it('persists a pinned proposal, waits for explicit idle-session apply and never writes twice', async () => {
    const s = await proposalSetup();
    expect(s.proposal.state).toBe('pending');
    expect(s.service.lspProposals('session_1')).toHaveLength(1);
    expect(readFileSync(join(s.root, 'a.txt'), 'utf8')).toBe('one\n');
    expect(readFileSync(join(s.root, 'b.txt'), 'utf8')).toBe('target\n');
    await expect(
      s.service.applyLspProposal('session_1', s.proposal.proposalId, s.proposal.hash),
    ).rejects.toThrow(/run|Run/);
    s.db.prepare("UPDATE runs SET status='succeeded' WHERE id='run_1'").run();
    const access = new WorkspaceAccessStore(s.db);
    const owner = { kind: 'user', id: 'human_save' } as const;
    access.acquire(owner, 'session_1', s.root, true, 1);
    await expect(
      s.service.applyLspProposal('session_1', s.proposal.proposalId, s.proposal.hash),
    ).rejects.toThrow(/writer|ownership/);
    expect(s.service.lspProposal('session_1', s.proposal.proposalId).state).toBe('pending');
    access.release(owner, true);
    await expect(
      s.service.applyLspProposal('session_1', s.proposal.proposalId, '0'.repeat(64)),
    ).rejects.toThrow(/hash|changed/);
    expect(
      (await s.service.applyLspProposal('session_1', s.proposal.proposalId, s.proposal.hash)).state,
    ).toBe('applied');
    expect(readFileSync(join(s.root, 'a.txt'), 'utf8')).toBe('updated\n');
    expect(readFileSync(join(s.root, 'b.txt'), 'utf8')).toBe('changed\n');
    expect(
      (await s.service.applyLspProposal('session_1', s.proposal.proposalId, s.proposal.hash)).state,
    ).toBe('applied');
    expect(s.db.prepare('SELECT * FROM file_operations').all()).toHaveLength(2);
    expect(() => s.service.lspProposal('different_session', s.proposal.proposalId)).toThrow();
    s.db.close();
  });
  it('preflights every file before the first write and rejects a stale proposal', async () => {
    const s = await proposalSetup();
    s.db.prepare("UPDATE runs SET status='succeeded' WHERE id='run_1'").run();
    writeFileSync(join(s.root, 'b.txt'), 'external change\n');
    const result = await s.service.applyLspProposal(
      'session_1',
      s.proposal.proposalId,
      s.proposal.hash,
    );
    expect(result.state).toBe('stale');
    expect(readFileSync(join(s.root, 'a.txt'), 'utf8')).toBe('one\n');
    expect(s.db.prepare('SELECT * FROM file_operations').all()).toHaveLength(0);
    s.db.close();
  });
  it('rechecks working-copy identity after waiting for its lease', async () => {
    const s = await proposalSetup();
    s.db.prepare("UPDATE runs SET status='succeeded' WHERE id='run_1'").run();
    const entered = new Gate(),
      release = new Gate();
    const target = s.service as unknown as {
      lease<T>(path: string, work: () => Promise<T>): Promise<T>;
    };
    const lease = target.lease.bind(target);
    const spy = vi.spyOn(target, 'lease').mockImplementationOnce(async (path, work) => {
      entered.open();
      await release.wait();
      return lease(path, work);
    });
    const applying = s.service.applyLspProposal(
      'session_1',
      s.proposal.proposalId,
      s.proposal.hash,
    );
    await entered.wait();
    s.db
      .prepare(
        "UPDATE session_worktrees SET created_at='2026-10-18T01:00:00Z' WHERE session_id='session_1'",
      )
      .run();
    release.open();
    try {
      expect((await applying).state).toBe('stale');
      expect(readFileSync(join(s.root, 'a.txt'), 'utf8')).toBe('one\n');
      expect(s.db.prepare('SELECT * FROM file_operations').all()).toHaveLength(0);
    } finally {
      spy.mockRestore();
      s.db.close();
    }
  });
  it('dismissing during asynchronous preflight cannot apply or overwrite the dismissal', async () => {
    for (const stale of [false, true]) {
      const s = await proposalSetup();
      s.db.prepare("UPDATE runs SET status='succeeded' WHERE id='run_1'").run();
      const entered = new Gate(),
        release = new Gate();
      const target = s.service as unknown as { snapshotTree(path: string): Promise<string> };
      const snapshot = target.snapshotTree.bind(target);
      const spy = vi.spyOn(target, 'snapshotTree').mockImplementationOnce(async (path) => {
        entered.open();
        await release.wait();
        return stale ? '0'.repeat(40) : snapshot(path);
      });
      const applying = s.service.applyLspProposal(
        'session_1',
        s.proposal.proposalId,
        s.proposal.hash,
      );
      await entered.wait();
      expect(
        s.service.dismissLspProposal('session_1', s.proposal.proposalId, s.proposal.hash).state,
      ).toBe('dismissed');
      release.open();
      try {
        expect((await applying).state).toBe('dismissed');
        expect(readFileSync(join(s.root, 'a.txt'), 'utf8')).toBe('one\n');
        expect(s.db.prepare('SELECT * FROM file_operations').all()).toHaveLength(0);
      } finally {
        spy.mockRestore();
        s.db.close();
      }
    }
  });
  it('preserves partial writes and recovers uncertain files without replaying them', async () => {
    const s = await proposalSetup({
      rename: async (from, to) => {
        if (basename(String(to)) === 'b.txt') throw new Error('injected IO failure');
        await rename(from, to);
      },
    });
    s.db.prepare("UPDATE runs SET status='succeeded' WHERE id='run_1'").run();
    const result = await s.service.applyLspProposal(
      'session_1',
      s.proposal.proposalId,
      s.proposal.hash,
    );
    expect(result.state).toBe('partial');
    expect(result.outcomes).toEqual([
      { path: 'a.txt', state: 'applied' },
      { path: 'b.txt', state: 'failed' },
    ]);
    expect(readFileSync(join(s.root, 'a.txt'), 'utf8')).toBe('updated\n');
    expect(readFileSync(join(s.root, 'b.txt'), 'utf8')).toBe('target\n');
    s.db.prepare("UPDATE lsp_proposals SET state='applying' WHERE id=?").run(s.proposal.proposalId);
    s.db.prepare("UPDATE file_operations SET state='planned' WHERE path='b.txt'").run();
    const recovered = new WorkspaceService({
      db: s.db,
      clock: new FakeClock(),
      worktreeRoot: dirname(s.root),
      forbidden: [],
    });
    const restored = recovered.lspProposal('session_1', s.proposal.proposalId);
    expect(restored.state).toBe('partial');
    expect(restored.outcomes).toEqual([
      { path: 'a.txt', state: 'applied' },
      { path: 'b.txt', state: 'uncertain' },
    ]);
    await recovered.applyLspProposal('session_1', s.proposal.proposalId, s.proposal.hash);
    expect(s.db.prepare('SELECT * FROM file_operations').all()).toHaveLength(2);
    s.db.close();
  });
  it('a cancelled server reply cannot create a late proposal', async () => {
    let aborted = false;
    const s = await lspSetup('normal', {
      query: async (input) => {
        aborted = true;
        return {
          kind: 'edits',
          actions: [
            {
              title: 'Late',
              edit: {
                changes: {
                  [input.document.uri]: [
                    {
                      range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } },
                      newText: 'late',
                    },
                  ],
                },
              },
            },
          ],
          durationMs: 1,
          truncated: false,
        };
      },
    });
    const input = {
      ...s.input,
      query: { ...s.input.query, operation: 'rename' as const, newName: 'late' },
    };
    const cancellation = {
      get aborted() {
        return aborted;
      },
      onCancel: () => () => {},
    };
    const plan = await s.service.planLsp(input, cancellation);
    await expect(s.service.runLsp(input, plan, plan.fingerprint, cancellation)).rejects.toThrow(
      /cancelled/,
    );
    expect(s.service.lspProposals('session_1')).toEqual([]);
    expect(readFileSync(join(s.root, 'a.txt'), 'utf8')).toBe('one\n');
    s.db.close();
  });
  it('uses the selected language server for symbols, then addresses the actual source without granting writes', async () => {
    const s = await lspSetup();
    try {
      const text = '\ufeff//🙂\r\nclass Cart {\r\n  total() { return 1 }\r\n}\r\n';
      writeFileSync(join(s.root, 'a.txt'), text);
      const input = {
        ...s.input,
        query: { operation: 'symbols' as const, path: 'a.txt', serverId: 'fixture', query: 'TOT' },
      };
      const plan = await s.service.planLsp(input, s.cancellation);
      const report = await s.service.runLsp(input, plan, plan.fingerprint, s.cancellation);
      expect(report).toMatchObject({
        operation: 'symbols',
        source: { path: 'a.txt', sha256: createHash('sha256').update(text).digest('hex') },
        result: {
          kind: 'symbols',
          symbols: [
            {
              name: 'total',
              kind: 'Method',
              container: 'Cart',
              position: { line: 2, character: 2 },
              offset: 21,
              endOffset: 41,
            },
          ],
        },
        truncated: false,
      });
      await expect(s.call('write_file', { path: 'a.txt', text: 'unread' })).rejects.toThrow(/read/);
      if (report.result.kind !== 'symbols') throw Error('missing symbols');
      const target = report.result.symbols[0]!;
      const page = await s.call('read_file', {
        path: 'a.txt',
        offset: target.offset,
        limit: target.endOffset - target.offset,
      });
      expect(page.text).toBe('total() { return 1 }');
      await expect(s.call('write_file', { path: 'a.txt', text: 'partial' })).rejects.toThrow(
        /read/,
      );
      await expect(
        s.service.planLsp(
          { ...input, query: { ...input.query, serverId: 'not-selected' } },
          s.cancellation,
        ),
      ).rejects.toThrow(/selected|registered/);
    } finally {
      await s.service.dispose();
      s.db.close();
    }
  });
  it('rejects a symbol selection outside the declared range', async () => {
    const s = await lspSetup('bad_symbols');
    try {
      writeFileSync(join(s.root, 'a.txt'), 'header\nclass\nvalue\nother\n');
      const input = {
        ...s.input,
        query: { operation: 'symbols' as const, path: 'a.txt', serverId: 'fixture' },
      };
      const plan = await s.service.planLsp(input, s.cancellation);
      await expect(s.service.runLsp(input, plan, plan.fingerprint, s.cancellation)).rejects.toThrow(
        /selection/,
      );
    } finally {
      await s.service.dispose();
      s.db.close();
    }
  });
  it('LSP results are relative, pinned and do not create agent write evidence for returned locations', async () => {
    const s = await lspSetup('other_file');
    const scope = s.service.sharedConfig.sessionScope('session_1');
    const plan = await s.service.planLsp(s.input, s.cancellation);
    const grant = vi.fn();
    s.service.sharedConfig.revokeScope(scope);
    await expect(
      s.service.runLsp(s.input, plan, plan.fingerprint, s.cancellation, grant),
    ).rejects.toMatchObject({ code: 'REPOSITORY_TRUST_REQUIRED' });
    expect(grant).not.toHaveBeenCalled();
    s.service.sharedConfig.trustScope(scope, s.service.sharedConfig.view(scope).diskHash!);
    const current = await s.service.planLsp(s.input, s.cancellation);
    const result = await s.service.runLsp(s.input, current, null, s.cancellation, grant);
    expect(grant).toHaveBeenCalledOnce();
    expect(result).toMatchObject({
      serverId: 'fixture',
      configRevision: 1,
      source: { path: 'a.txt', version: 1 },
      result: {
        kind: 'locations',
        locations: [
          {
            path: 'b.txt',
            range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
          },
        ],
      },
    });
    expect(JSON.stringify(result)).not.toContain(s.root);
    await expect(s.call('write_file', { path: 'b.txt', text: 'must read first' })).rejects.toThrow(
      /read.*before/,
    );
    await expect(s.call('write_file', { path: 'a.txt', text: 'must read first' })).rejects.toThrow(
      /read.*before/,
    );
    await expect(
      s.service.planLsp(
        { ...s.input, query: { ...s.input.query, serverId: 'unbound' } },
        s.cancellation,
      ),
    ).rejects.toThrow(/selected|registered/);
  });
  it('LSP cannot return a file URI outside the managed worktree', async () => {
    const s = await lspSetup('out_of_scope');
    const plan = await s.service.planLsp(s.input, s.cancellation);
    await expect(s.service.runLsp(s.input, plan, plan.fingerprint, s.cancellation)).rejects.toThrow(
      /scope|outside/,
    );
  });
  it('a file change during an LSP query invalidates the result', async () => {
    const entered = new Gate(),
      release = new Gate();
    const s = await lspSetup('normal', {
      query: async (input) => {
        entered.open();
        await release.wait();
        return {
          kind: 'locations' as const,
          locations: [
            {
              uri: input.document.uri,
              range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
            },
          ],
          durationMs: 1,
          truncated: false,
        };
      },
    });
    const plan = await s.service.planLsp(s.input, s.cancellation);
    const pending = s.service.runLsp(s.input, plan, plan.fingerprint, s.cancellation);
    const rejected = expect(pending).rejects.toThrow(/changed|stale/);
    await entered.wait();
    writeFileSync(join(s.root, 'a.txt'), 'changed');
    release.open();
    await rejected;
  });
  it('an edit cannot resurrect a deleted original or replace its frozen hash with a later read', async () => {
    for (const kind of ['deleted', 'reread']) {
      const entered = new Gate(),
        release = new Gate();
      const { service, call } = await setup(async () => {
        entered.open();
        await release.wait();
        return { text: 'edited', result: { content: [], details: { diff: '', patch: '' } } };
      });
      const root = service.copyOf('session_1')?.worktree;
      if (!root) throw new Error('no copy');
      await call('read_file', { path: 'a.txt' });
      const pending = call('edit', {
        path: 'a.txt',
        edits: [{ oldText: 'one', newText: 'edited' }],
      });
      const rejected = expect(pending).rejects.toThrow(/changed|missing|precondition/);
      await entered.wait();
      if (kind === 'deleted') rmSync(join(root, 'a.txt'));
      else {
        writeFileSync(join(root, 'a.txt'), 'external');
        await call('read_file', { path: 'a.txt' });
      }
      release.open();
      await rejected;
      if (kind === 'deleted') expect(existsSync(join(root, 'a.txt'))).toBe(false);
      else expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('external');
    }
  });
  it('broker edit preserves BOM and CRLF bytes through the public Pi transformer', async () => {
    const { service, call } = await setup();
    const root = service.copyOf('session_1')?.worktree;
    if (!root) throw new Error('no copy');
    writeFileSync(join(root, 'a.txt'), '\ufeffone\r\ntwo\r\n');
    await call('read_file', { path: 'a.txt' });
    await call('edit', { path: 'a.txt', edits: [{ oldText: 'one', newText: 'ONE' }] });
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('\ufeffONE\r\ntwo\r\n');
  });
  it('cancellation or destination creation after staging cannot be overwritten and temporary files are removed', async () => {
    for (const reason of ['cancel', 'created']) {
      let aborted = false,
        root = '';
      const { service, call } = await setup(undefined, {
        writeFile: async (...args: Parameters<typeof writeFile>) => {
          await writeFile(...args);
          if (reason === 'cancel') aborted = true;
          else writeFileSync(join(root, 'new.txt'), 'external');
        },
      });
      root = service.copyOf('session_1')?.worktree ?? '';
      await call('read_file', { path: 'a.txt' });
      const path = reason === 'cancel' ? 'a.txt' : 'new.txt';
      await expect(
        service.execute(
          {
            name: 'write_file',
            args: { path, text: 'agent' },
            runId: 'run_1',
            executionId: 'exec_1',
            toolCallId: 'write_guard',
          },
          {
            get aborted() {
              return aborted;
            },
            onCancel: () => () => {},
          },
        ),
      ).rejects.toThrow();
      expect(readFileSync(join(root, path), 'utf8')).toBe(
        reason === 'cancel' ? 'one\n' : 'external',
      );
      expect(
        (await service.listFiles({ kind: 'session', id: 'session_1' })).files.some((file) =>
          file.path.includes('.corral-'),
        ),
      ).toBe(false);
    }
  });
  it('a successful file replacement with failed bookkeeping stays uncertain, not failed', async () => {
    const { service, call, db } = await setup();
    await call('read_file', { path: 'a.txt' });
    db.exec(
      "CREATE TRIGGER reject_applied BEFORE UPDATE ON file_operations WHEN NEW.state = 'applied' BEGIN SELECT RAISE(ABORT, 'test recording failed'); END;",
    );
    await expect(
      call('write_file', { path: 'a.txt', text: 'physically changed' }),
    ).rejects.toThrow();
    expect((db.prepare('SELECT state FROM file_operations').get() as { state: string }).state).toBe(
      'uncertain',
    );
    expect(readFileSync(join(service.copyOf('session_1')?.worktree ?? '', 'a.txt'), 'utf8')).toBe(
      'physically changed',
    );
  });
  it.each(['capacity', 'callback', 'declined', 'stale', 'verdict'] as const)(
    'settles a registered check in Run events when its outcome is %s',
    async (scenario) => {
      const spawn = ownedProcesses.spawnOwnedProcess;
      let launches = 0;
      const realSpawn = vi
        .spyOn(ownedProcesses, 'spawnOwnedProcess')
        .mockImplementation((...args) => {
          if (scenario === 'capacity') throw new ownedProcesses.HostProcessCapacityError();
          launches++;
          return spawn(...args);
        });
      const { service, db, clock } = await withCheck('process.exit(7)');
      const done = new Gate(),
        ready = new Gate();
      try {
        await service.configure('default', {
          ...checkVersion(await service.view('default')),
          verifyCommands: [
            {
              id: 'checked',
              name: 'Check',
              argv: [process.execPath, 'check.cjs'],
              timeoutMs: 10000,
            },
          ],
        });
        const config = service.projectTools.latest('default')!;
        const selection = {
          projectId: 'default',
          revision: config.revision,
          hash: config.hash,
          checkIds: ['checked'],
          lspServerIds: [],
        };
        reviewLocalCheck(service);
        const waitsForApproval = scenario === 'declined' || scenario === 'stale';
        db.prepare("DELETE FROM runs WHERE id='run_1'").run();
        if (scenario === 'callback') {
          const broker = service.runCheck.bind(service);
          vi.spyOn(service, 'runCheck').mockImplementation((input, plan, approval, cancel) =>
            broker(input, plan, approval, cancel, () => {
              throw new ToolRefusal('CAPABILITY_DENIED', 'private callback detail');
            }),
          );
        }
        const descriptor: ToolDescriptor = {
          name: 'run_check',
          source: 'corral',
          schemaHash: 'a'.repeat(64),
          exposure: 'direct',
          sideEffect: 'external',
        };
        const harness: EffectiveHarnessSnapshot = {
          binding: { profileId: 'checks', revision: 1 },
          snapshotHash: 'a'.repeat(64),
          piVersion: '1.3.0',
          policyRevision: 1,
          policy: 'trusted-native',
          resources: [],
          allowedTools: ['run_check'],
          tools: [],
          diagnostics: [],
          projectTools: selection,
          ...(waitsForApproval
            ? {
                permissionPolicies: [
                  { default: 'deny', rules: [{ tool: 'run_check', action: 'ask' }] },
                ],
              }
            : {}),
        };
        let host!: AgentHost;
        const store = new SqliteRunStore(db);
        const coordinator = new Coordinator({
          clock,
          timers: clock,
          ids: new SequentialIdFactory(),
          store,
          files: service,
          harnesses: { resolve: () => harness },
          agents: {
            start: async (_input, h) => {
              host = h;
              ready.open();
              return {
                cancel: async () => done.open(),
                waitForSettlement: async () => {
                  await done.wait();
                  return { outcome: 'cancelled' };
                },
              };
            },
          },
        });
        const main = agentConfig({ harness: harness.binding });
        const start = coordinator.startRun(
          runRequest({
            commandId: 'run_registered_check',
            sessionId: 'session_1',
            permissionMode: waitsForApproval ? 'accept_checks' : 'auto',
            main,
          }),
        );
        if (!start.runId) throw new Error(start.receipt.error?.message);
        await ready.wait();
        await host.reportHarness!({
          ok: true,
          snapshotHash: harness.snapshotHash,
          tools: [descriptor],
          diagnostics: [],
        });
        const pending = host.invokeTool({ name: 'run_check', args: { commandId: 'checked' } });
        if (waitsForApproval) {
          const runId = start.runId;
          const approval = await vi.waitFor(
            () => {
              const event = store.readEvents(runId, 0).find((e) => e.type === 'approval.requested');
              if (!event) throw new Error('awaiting check approval');
              return event.payload;
            },
            { timeout: 10000 },
          );
          expect(approval.tool?.purpose).toBe('check');
          if (scenario === 'stale')
            writeFileSync(
              join(service.copyOf('session_1')!.worktree, 'a.txt'),
              'updated while awaiting approval',
            );
          expect(
            coordinator.submit({
              schemaVersion: '0.1',
              commandId: 'resolve_check',
              runId,
              type: 'resolve_approval',
              expectedControlRevision: coordinator.getSnapshot(runId).projection.controlRevision,
              payload: {
                approvalId: approval.approvalId,
                subjectVersionId: approval.subjectVersionIds[0]!,
                decision: scenario === 'declined' ? 'reject' : 'approve',
              },
            }).status,
          ).toBe('applied');
        }
        const result = await pending;
        const ev = store.readEvents(start.runId, 0);
        const call = ev.find(
          (e) => e.type === 'tool.started' && e.payload.toolCallId === result.toolCallId,
        );
        if (call?.type !== 'tool.started')
          throw new Error('missing check planning ' + JSON.stringify(result));
        const finished = ev.find(
          (e) => e.type === 'tool.finished' && e.payload.toolCallId === result.toolCallId,
        );
        const settled = ev.find(
          (e) => e.type === 'effect.settled' && e.payload.effectId === call.payload.effectId,
        );
        expect(
          ev.filter(
            (e) => e.type === 'tool.authorized' && e.payload.toolCallId === result.toolCallId,
          ),
        ).toHaveLength(scenario === 'capacity' || scenario === 'verdict' ? 1 : 0);
        expect(launches).toBe(scenario === 'verdict' ? 1 : 0);
        expect(finished?.payload).toMatchObject({
          error:
            scenario === 'verdict'
              ? null
              : scenario === 'capacity'
                ? 'check_capacity'
                : 'check_not_started',
        });
        if (waitsForApproval) {
          expect(finished?.payload).toMatchObject({
            errorCode: scenario === 'stale' ? 'REVISION_CONFLICT' : 'CAPABILITY_DENIED',
            resultRef: null,
          });
        }
        expect(settled?.payload).toMatchObject({
          outcome: scenario === 'verdict' ? 'succeeded' : 'failed',
        });
        if (scenario === 'verdict')
          expect(result).toMatchObject({ ok: true, result: { verdict: 'fail', exitCode: 7 } });
        else expect(result.ok).toBe(false);
      } finally {
        done.open();
        realSpawn.mockRestore();
        await service.dispose();
        db.close();
      }
    },
  );
  it.each(process.platform === 'linux' ? [undefined, 'linux-bwrap' as const] : [undefined])(
    'a saved check runs as saved; a wrong approval, an unknown check, a duplicate effect, a changed revision and a stale tree are refused (%s)',
    async (isolation) => {
      const { service, call, db } = await setup();
      await service.configure('default', {
        ...checkVersion(await service.view('default')),
        verifyCommands: [
          {
            id: 'ok',
            name: 'OK',
            argv: [process.execPath, '--version'],
            timeoutMs: 10000,
          },
        ],
      });
      const config = service.projectTools.latest('default');
      if (!config) throw new Error('missing config');
      const selection = {
        projectId: 'default',
        revision: config.revision,
        hash: config.hash,
        checkIds: ['ok'],
        lspServerIds: [],
      };
      const context = {
        runId: 'run_1',
        executionId: 'exec_1',
        attemptNo: 1,
        effectId: 'effect_check',
        ...(isolation ? { isolation } : {}),
        selection,
        commandId: 'ok',
      };
      const cancellation = { aborted: false, onCancel: () => () => {} };
      const plan = await service.planCheck(context, cancellation);
      if (isolation) {
        const plain = await service.planCheck({ ...context, isolation: undefined }, cancellation);
        expect(plain.fingerprint).not.toBe(plan.fingerprint);
      }
      await expect(
        service.planCheck({ ...context, commandId: 'unknown' }, cancellation),
      ).rejects.toThrow(/selected|registered/);
      await expect(service.runCheck(context, plan, 'f'.repeat(64), cancellation)).rejects.toThrow(
        /approval|fingerprint/,
      );
      const grant = vi.fn();
      await expect(
        service.runCheck(
          { ...context, effectId: 'effect_failed_grant' },
          plan,
          plan.fingerprint,
          cancellation,
          () => {
            throw new Error('grant failed');
          },
        ),
      ).rejects.toMatchObject({ reason: 'check_not_started' });
      const saved = db
        .prepare(
          "SELECT report_json FROM verifications WHERE json_extract(report_json,'$.owner.effectId')='effect_failed_grant'",
        )
        .pluck()
        .get() as string;
      const refused = JSON.parse(saved);
      expect(refused.exitCode).toBeNull();
      expect(refused).toMatchObject({ state: 'error', verdict: 'inconclusive' });
      const report = await service.runCheck(context, plan, plan.fingerprint, cancellation, grant);
      expect(grant).toHaveBeenCalledOnce();
      expect(report).toMatchObject({
        owner: {
          kind: 'execution',
          runId: 'run_1',
          executionId: 'exec_1',
          attemptNo: 1,
          effectId: 'effect_check',
        },
        state: 'completed',
        verdict: 'pass',
        stale: false,
        ...(isolation ? { isolation } : {}),
      });
      await expect(service.runCheck(context, plan, plan.fingerprint, cancellation)).rejects.toThrow(
        /already|duplicate/,
      );
      service.acquireRun(context.runId, 'session_1', true);
      await service.prepareRun(context.runId);
      const targetLease = service.ownedWorktree(context.runId);
      if (!targetLease) throw new Error('no worktree lease');
      const runOwned = (effectId: string) =>
        service.runCheck({ ...context, effectId, targetLease }, plan, null, cancellation);
      expect(await runOwned('owned_effect')).toMatchObject({
        verdict: 'pass',
        tree: plan.tree,
        configRevision: config.revision,
      });
      const { checks, lspServers } = config;
      service.configureProjectTools(selection.projectId, config.revision, { checks, lspServers });
      expect(await runOwned('changed_revision')).toMatchObject({
        state: 'error',
        verdict: 'inconclusive',
        exitCode: null,
      });
      await call('read_file', { path: 'a.txt' });
      await call('write_file', { path: 'a.txt', text: 'new tree' });
      await expect(service.runCheck(context, plan, plan.fingerprint, cancellation)).rejects.toThrow(
        /tree|changed/,
      );
    },
    120_000,
  );
  it('manual checks use owned frozen copies and retain separate state and verdict', async () => {
    const { service, call, db } = await withCheck(
      "require('fs').writeFileSync('a.txt','changed only by check'); console.log('checked');",
    );
    await service.configure('default', {
      ...checkVersion(await service.view('default')),
      verifyCommands: [
        {
          id: 'copy',
          name: 'Copy check',
          argv: [process.execPath, 'check.cjs'],
          timeoutMs: 10000,
        },
      ],
    });
    reviewLocalCheck(service);
    const access = new WorkspaceAccessStore(db);
    const owner = { kind: 'user', id: 'human_save' } as const;
    const copy = service.copyOf('session_1');
    if (!copy) throw new Error('working copy missing');
    access.acquire(owner, 'session_1', copy.worktree, true, 1);
    await expect(service.verify('session_1', 'default', 'copy')).rejects.toThrow(
      /writer|ownership/,
    );
    expect(db.prepare('SELECT id FROM verifications').all()).toEqual([]);
    access.release(owner, true);
    const id = await service.verify('session_1', 'default', 'copy');
    const report = await service.waitVerification(id);
    expect(report).toMatchObject({
      owner: { kind: 'manual', sessionId: 'session_1' },
      state: 'completed',
      verdict: 'inconclusive',
      targetUnchanged: false,
      cleanupConfirmed: true,
    });
    expect(await call('read_file', { path: 'a.txt' })).toMatchObject({ text: 'one\n' });
    const before = service.verifications('session_1', await service.currentTree('session_1'))[0];
    expect(before).toMatchObject({ state: 'error', stale: false, report });
    await call('write_file', { path: 'a.txt', text: 'changed after check' });
    expect(
      service.verifications('session_1', await service.currentTree('session_1'))[0],
    ).toMatchObject({ stale: true });
    expect(db.prepare('SELECT report_json FROM verifications WHERE id = ?').get(id)).toBeTruthy();
  });
  it('manual cancellation is session scoped and shutdown drains owned checks', async () => {
    const { service } = await withCheck('setInterval(()=>{},1000)');
    await service.configure('default', {
      ...checkVersion(await service.view('default')),
      verifyCommands: [
        {
          id: 'wait',
          name: 'Wait',
          argv: [process.execPath, 'check.cjs'],
          timeoutMs: 10000,
        },
      ],
    });
    reviewLocalCheck(service);
    const id = await service.verify('session_1', 'default', 'wait');
    expect(() => service.cancelVerification('other_session', id)).toThrow();
    service.cancelVerification('session_1', id);
    expect(await service.waitVerification(id)).toMatchObject({
      state: 'cancelled',
      verdict: 'not_evaluated',
    });
    const next = await service.verify('session_1', 'default', 'wait');
    await service.dispose();
    expect(await service.waitVerification(next)).toMatchObject({
      state: 'cancelled',
      verdict: 'not_evaluated',
    });
  });
  it('existing workspace settings write immutable check revisions and read their authority', async () => {
    const { service, db } = await setup();
    const check = { id: 'types', name: 'Types', argv: ['node', 'check.mjs'], timeoutMs: 10000 };
    await service.configure('default', {
      ...checkVersion(await service.view('default')),
      verifyCommands: [check],
    });
    const store = new SqliteProjectToolStore(db, new FakeClock());
    const first = store.latest('default');
    expect(first).toMatchObject({ checks: [check] });
    await service.configure('default', {
      ...checkVersion(await service.view('default')),
      verifyCommands: [],
    });
    expect(store.latest('default')?.revision).toBe((first?.revision ?? 0) + 1);
    expect(store.get('default', first?.revision ?? 0)?.checks).toEqual([check]);
    db.prepare('UPDATE workspace_bindings SET verify_json = ?').run(JSON.stringify([check]));
    expect((await service.view('default'))?.verifyCommands).toEqual([]);
    await expect(
      service.configure('default', {
        ...checkVersion(await service.view('default')),
        verifyCommands: [{ ...check, argv: [] }],
      }),
    ).rejects.toThrow();
    expect(store.latest('default')?.checks).toEqual([]);
  });
  it('cancellation or an external change during edit calculation leaves the file untouched', async () => {
    for (const cause of ['cancel', 'changed']) {
      const entered = new Gate();
      const release = new Gate();
      let aborted = false;
      const { service, call, db } = await setup(async () => {
        entered.open();
        await release.wait();
        return {
          text: 'two\n',
          result: {
            content: [{ type: 'text', text: 'Changed.' }],
            details: { diff: 'diff', patch: 'patch', firstChangedLine: 1 },
          },
        };
      });
      await call('read_file', { path: 'a.txt' });
      const root = (
        service as unknown as { worktree(id: string): { worktree_path: string } }
      ).worktree('session_1').worktree_path;
      const pending = service.execute(
        {
          name: 'edit',
          args: { path: 'a.txt', edits: [{ oldText: 'one', newText: 'two' }] },
          runId: 'run_1',
          executionId: 'exec_1',
          toolCallId: 'tool_edit',
        },
        {
          get aborted() {
            return aborted;
          },
          onCancel: () => () => {},
        },
      );
      const rejected = expect(pending).rejects.toThrow(
        cause === 'cancel' ? /cancelled/ : /changed since/,
      );
      await entered.wait();
      if (cause === 'cancel') aborted = true;
      else writeFileSync(join(root, 'a.txt'), 'external\n');
      release.open();
      await rejected;
      expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe(
        cause === 'cancel' ? 'one\n' : 'external\n',
      );
      expect(db.prepare('SELECT COUNT(*) AS n FROM file_operations').get()).toEqual({ n: 0 });
    }
  });
  it('keeps adjacent and same-line text out of Pi edit results after a partial read', async () => {
    const { call, service } = await setup();
    const file = join(service.copyOf('session_1')!.worktree, 'a.txt');
    const text = 'unread above\nother field, old value\nunread below\n';
    writeFileSync(file, text);
    await expect(
      call('read_file', { path: 'a.txt', offset: text.indexOf('old'), limit: 9 }),
    ).resolves.toMatchObject({ text: 'old value', complete: false });
    const edit = await call('edit', {
      path: 'a.txt',
      edits: [{ oldText: 'old value', newText: 'new value' }],
    });
    expect(readFileSync(file, 'utf8')).toBe(text.replace('old', 'new'));
    expect(JSON.stringify(edit)).not.toMatch(/unread above|other field|unread below/);
    expect(edit).toMatchObject({
      piResult: { details: { firstChangedLine: 2, diff: '', patch: '' } },
    });
    const next = await call('edit', {
      path: 'a.txt',
      edits: [{ oldText: 'new value', newText: '다음 값' }],
    });
    expect(next).toMatchObject({
      piResult: { details: { firstChangedLine: 2, diff: '', patch: '' } },
    });
    expect(readFileSync(file, 'utf8')).toBe(text.replace('old value', '다음 값'));
    await expect(call('write', { path: 'a.txt', content: 'overwrite' })).rejects.toThrow(/read/);
  });
  it('Pi edit and write use the same read evidence and recorded atomic write path', async () => {
    const { call, db } = await setup();
    await call('read_file', { path: 'a.txt' });
    const edit = await call('edit', { path: 'a.txt', edits: [{ oldText: 'one', newText: 'two' }] });
    expect(edit).toMatchObject({
      path: 'a.txt',
      piResult: {
        content: [{ type: 'text', text: 'Successfully replaced 1 block(s) in a.txt.' }],
        details: {
          firstChangedLine: 1,
          diff: expect.stringContaining('two'),
          patch: expect.stringContaining('two'),
        },
      },
    });
    expect(await call('read_file', { path: 'a.txt' })).toMatchObject({ text: 'two\n' });
    await call('write', { path: 'new.txt', content: 'A new file.' });
    expect(await call('read_file', { path: 'new.txt' })).toMatchObject({ text: 'A new file.' });
    expect(
      db.prepare("SELECT COUNT(*) AS n FROM file_operations WHERE state = 'applied'").get(),
    ).toEqual({ n: 2 });
  });
  it('all edit blocks must validate before any bytes are changed', async () => {
    const { call, db } = await setup();
    await call('read_file', { path: 'a.txt' });
    await expect(
      call('edit', {
        path: 'a.txt',
        edits: [
          { oldText: 'one', newText: 'two' },
          { oldText: 'missing', newText: 'three' },
        ],
      }),
    ).rejects.toMatchObject({ code: 'SCHEMA_INVALID', message: expect.stringContaining('a.txt') });
    expect(await call('read_file', { path: 'a.txt' })).toMatchObject({ text: 'one\n' });
    expect(db.prepare('SELECT COUNT(*) AS n FROM file_operations').get()).toEqual({ n: 0 });
  });
  it('a different execution or restarted attempt cannot borrow another execution’s read', async () => {
    const { call } = await setup();
    await call('read_file', { path: 'a.txt' }, 'exec_a');
    await expect(
      call('write_file', { path: 'a.txt', text: 'unread overwrite' }, 'exec_b'),
    ).rejects.toThrow(/read a.txt/);
    await expect(call('delete_file', { path: 'a.txt' }, 'exec_a_retry')).rejects.toThrow(
      /read a.txt/,
    );
  });
  it('B writing after A reads does not refresh A’s evidence', async () => {
    const { call } = await setup();
    await call('read_file', { path: 'a.txt' }, 'exec_a');
    await call('read_file', { path: 'a.txt' }, 'exec_b');
    await call('write_file', { path: 'a.txt', text: 'B changed this\n' }, 'exec_b');
    await expect(
      call('write_file', { path: 'a.txt', text: 'A stale change\n' }, 'exec_a'),
    ).rejects.toThrow(/changed since/);
    await call('read_file', { path: 'a.txt' }, 'exec_a');
    await expect(
      call('write_file', { path: 'a.txt', text: 'A reviewed change\n' }, 'exec_a'),
    ).resolves.toMatchObject({ created: false });
  });
  it('browsing stays inside its project or session and does not grant an agent a read', async () => {
    const { service, call, original } = await setup();
    const scope = { kind: 'project' as const, id: 'default' };
    mkdirSync(join(original, 'nested'));
    writeFileSync(join(original, 'nested', 'plain.txt'), 'hello');
    writeFileSync(join(original, 'binary.dat'), Buffer.from([0, 1, 2]));
    writeFileSync(join(original, 'large.txt'), 'x'.repeat(1024 * 1024 + 1));
    symlinkSync('/etc', join(original, 'outside'));
    const listed = await service.listFiles(scope);
    expect(listed.files.map((f) => f.path)).toEqual(
      expect.arrayContaining(['a.txt', 'nested/plain.txt']),
    );
    expect(
      listed.files.some((f) => f.path.startsWith('.git/') || f.path.startsWith('outside/')),
    ).toBe(false);
    await expect(service.readFile(scope, 'nested/plain.txt')).resolves.toMatchObject({
      content: { kind: 'text', text: 'hello' },
    });
    await expect(service.readFile(scope, 'binary.dat')).resolves.toMatchObject({
      content: { kind: 'binary' },
    });
    await expect(service.readFile(scope, 'large.txt')).resolves.toMatchObject({
      content: { kind: 'too_large' },
    });
    for (const bad of ['../a.txt', '/etc/passwd', '.git/config', 'outside/passwd']) {
      await expect(service.readFile(scope, bad)).rejects.toThrow();
    }
    await expect(service.listFiles(scope, 'outside')).rejects.toThrow();
    await expect(
      service.readFile({ kind: 'session', id: 'session_1' }, 'a.txt'),
    ).resolves.toMatchObject({ content: { kind: 'text', text: 'one\n' } });
    await expect(call('write_file', { path: 'a.txt', text: 'two' })).rejects.toThrow(/read a.txt/);
    await expect(service.readFile({ kind: 'project', id: 'missing' }, 'a.txt')).rejects.toThrow();
    rmSync(original, { recursive: true });
    await expect(service.listFiles(scope)).rejects.toThrow();
  });

  it('refuses paths that leave the copy, reach .git or .corral, or are absolute', () => {
    for (const bad of [
      '../x',
      'a/../../x',
      '/etc/passwd',
      '.git/config',
      'sub/.GIT/x',
      '.corral/corral.db',
      '.corral-state/corral.db',
      'project/.corral-state/corral.db',
      '.CORRAL-STATE/config.json',
      'a\\b',
    ]) {
      expect(() => safeRelative(bad)).toThrow();
    }
    expect(safeRelative('./src//a.ts')).toBe('src/a.ts');
  });

  it('[WB-WSP-004] changes an existing file only as this run read it', async () => {
    const { service, call } = await setup();
    await expect(call('write_file', { path: 'a.txt', text: 'two\n' })).rejects.toThrow(
      /read a.txt/,
    );
    await call('read_file', { path: 'a.txt' });
    const root = (
      service as unknown as { worktree(id: string): { worktree_path: string } }
    ).worktree('session_1').worktree_path;
    writeFileSync(join(root, 'a.txt'), 'edited by someone else\n');
    await expect(call('write_file', { path: 'a.txt', text: 'two\n' })).rejects.toThrow(
      /changed since/,
    );
    await call('read_file', { path: 'a.txt' });
    await expect(call('write_file', { path: 'a.txt', text: 'two\n' })).resolves.toMatchObject({
      created: false,
    });
    await expect(call('write_file', { path: 'new/b.txt', text: 'b' })).resolves.toMatchObject({
      created: true,
    });
    symlinkSync('/etc', join(root, 'link'));
    await expect(call('write_file', { path: 'link/x', text: 'x' })).rejects.toThrow(
      /symbolic link/,
    );
  });

  it('[WB-WSP-005] a write planned before a stop is uncertain afterwards, never redone', async () => {
    const { db } = await setup();
    db.prepare(
      `INSERT INTO file_operations (id,session_id,run_id,execution_id,tool_call_id,kind,path,to_path,before_hash,after_hash,state,detail,created_at,updated_at) VALUES ('op_1', 'session_1', 'run_1', 'exec_1', 'tool_1', 'write',
         'a.txt', NULL, NULL, 'h', 'planned', NULL, 'x', 'x')`,
    ).run();
    new WorkspaceService({ db, clock: new FakeClock(), worktreeRoot: temp(), forbidden: [] });
    expect(db.prepare("SELECT state FROM file_operations WHERE id = 'op_1'").get()).toEqual({
      state: 'uncertain',
    });
  });
});

describe('path search for `@` references', () => {
  it('finds files and folders by fuzzy name, file names first, without reading them', async () => {
    const { service, original } = await setup();
    const scope = { kind: 'project' as const, id: 'default' };
    mkdirSync(join(original, 'src', 'pages'), { recursive: true });
    writeFileSync(join(original, 'src', 'pages', 'SessionPage.tsx'), 'x');
    writeFileSync(join(original, 'src', 'session.ts'), 'x');
    mkdirSync(join(original, 'node_modules', 'dep'), { recursive: true });
    writeFileSync(join(original, 'node_modules', 'dep', 'session.js'), 'x');
    writeFileSync(join(original, '.gitignore'), 'node_modules\n');
    symlinkSync('/etc', join(original, 'outside'));
    const found = await service.searchPaths(scope, 'sesspage', 10);
    expect(found.items[0]).toEqual({ path: 'src/pages/SessionPage.tsx', kind: 'file' });
    const folders = await service.searchPaths(scope, 'pages', 10);
    expect(folders.items).toContainEqual({ path: 'src/pages', kind: 'folder' });
    const all = await service.searchPaths(scope, 'session', 50);
    expect(all.items.some((i) => i.path.startsWith('node_modules'))).toBe(false);
    expect(all.items.some((i) => i.path.startsWith('outside') || i.path.startsWith('.git'))).toBe(
      false,
    );
    expect((await service.searchPaths(scope, 'session', 1)).items).toHaveLength(1);
    expect((await service.searchPaths(scope, 'zzzz', 10)).items).toEqual([]);
  });

  it('searches only registered scopes', async () => {
    const { service } = await setup();
    await expect(service.searchPaths({ kind: 'project', id: 'missing' }, 'a', 5)).rejects.toThrow();
    await expect(
      service.searchPaths({ kind: 'session', id: 'session_1' }, 'a', 5),
    ).resolves.toMatchObject({ items: [{ path: 'a.txt', kind: 'file' }] });
  });
});

describe('review, applying and reverting', () => {
  it('[WB-REV-004/005] applies the approved tree, skips or refuses conflicts, and reverts only what is unchanged', async () => {
    const { db, service, call, original } = await setup(undefined, undefined, undefined, (root) => {
      writeFileSync(join(root, 'old file.txt'), 'two\n');
    });
    const { ReviewService } = await import('../src/files/review.ts');
    const review = new ReviewService({ db, clock: new FakeClock(), files: service });
    await call('read_file', { path: 'a.txt' });
    await call('write_file', { path: 'a.txt', text: 'two\n' });
    await call('write_file', { path: 'b.txt', text: 'bee\n' });
    await call('write_file', { path: 'c.txt', text: 'sea\n' });
    await call('read_file', { path: 'old file.txt' });
    await call('delete_file', { path: 'old file.txt' });
    await call('write_file', { path: 'same.txt', text: 'bee\n' });
    const copy = service.copyOf('session_1');
    if (!copy) throw new Error('no copy');
    const to = (await service.latestTree('session_1')) as string;

    // A comment fixed to these trees, sent as a batch.
    const comment = review.addComment('session_1', {
      from: copy.baseTree,
      to,
      path: 'a.txt',
      side: 'after',
      startLine: 1,
      endLine: 1,
      quote: 'two',
      body: 'Say three instead.',
    });
    expect(review.batchText('session_1', [comment.commentId])).toContain('a.txt lines 1–1');
    const discussed = await review.discussionText('session_1', [comment.commentId]);
    expect(discussed).toContain('Say three instead.');
    expect(discussed).toMatch(/^-one$/m);
    expect(discussed).toMatch(/^\+two$/m);
    expect(discussed).not.toContain('b.txt');
    expect(discussed).not.toContain('Change the files');
    review.recordBatch('session_1', {
      commentIds: [comment.commentId],
      intent: 'next',
      runId: 'run_1',
      executionId: null,
      text: 'x',
      sent: true,
      detail: null,
    });
    expect(review.comments('session_1')[0]?.state).toBe('submitted');

    // c.txt already exists in the folder with other content: a conflict, never overwritten.
    writeFileSync(join(original, 'c.txt'), 'mine\n');
    writeFileSync(join(original, 'same.txt'), 'bee\n');
    const decisionId = review.decide('session_1', {
      from: copy.baseTree,
      to,
      decision: 'approved',
      note: '',
    });
    const plan = await review.plan('session_1', decisionId);
    expect(Object.fromEntries(plan.map((p) => [p.path, p.outcome]))).toEqual({
      'a.txt': 'apply',
      'b.txt': 'apply',
      'c.txt': 'conflict',
      'old file.txt': 'apply',
      'same.txt': 'skip',
    });
    expect(plan.find((p) => p.path === 'old file.txt')).toEqual({
      path: 'old file.txt',
      action: 'delete',
      outcome: 'apply',
      reason: null,
    });
    const applied = await review.integrate('session_1', decisionId);
    expect(applied.state).toBe('partial');
    const { readFileSync } = await import('node:fs');
    expect(readFileSync(join(original, 'a.txt'), 'utf8')).toBe('two\n');
    expect(readFileSync(join(original, 'b.txt'), 'utf8')).toBe('bee\n');
    expect(readFileSync(join(original, 'c.txt'), 'utf8')).toBe('mine\n');
    expect(existsSync(join(original, 'old file.txt'))).toBe(false);

    // A person edits b.txt afterwards: reverting leaves it, and undoes a.txt.
    writeFileSync(join(original, 'b.txt'), 'edited\n');
    const reverted = await review.revert('session_1', applied.integrationId);
    expect(Object.fromEntries(reverted.files.map((f) => [f.path, f.outcome]))).toEqual({
      'a.txt': 'reverted',
      'b.txt': 'revert_conflict',
      'c.txt': 'conflict',
      'old file.txt': 'reverted',
      'same.txt': 'skipped',
    });
    expect(readFileSync(join(original, 'old file.txt'), 'utf8')).toBe('two\n');
    expect(readFileSync(join(original, 'same.txt'), 'utf8')).toBe('bee\n');
    expect(readFileSync(join(original, 'a.txt'), 'utf8')).toBe('one\n');
    expect(readFileSync(join(original, 'b.txt'), 'utf8')).toBe('edited\n');

    await call('write_file', { path: 'd.txt', text: 'dee\n' });
    expect(await review.latestDecision('session_1')).toEqual({
      decision: 'approved',
      stale: false,
    });
    expect((await review.decisions('session_1'))[0]?.stale).toBe(true);
    expect(await review.latestDecision('session_1')).toEqual({
      decision: 'approved',
      stale: true,
    });
    db.prepare("UPDATE runs SET status='awaiting_user' WHERE id='run_1'").run();
    db.prepare("UPDATE work_sessions SET entries_json=? WHERE id='session_1'").run(
      JSON.stringify([{ state: 'queued', text: 'next' }]),
    );
    const kinds = (shares = false) =>
      readInbox(db, { sessionId: 'session_1', shares }).map((i) => i.kind);
    expect(kinds()).toEqual(['decision']);
    db.prepare("UPDATE work_sessions SET auto_start=0 WHERE id='session_1'").run();
    expect(kinds()).toEqual(['decision']);
    db.prepare("UPDATE runs SET status='succeeded' WHERE id='run_1'").run();
    expect(kinds()).toEqual([]);
    db.prepare(
      "UPDATE file_operations SET state='uncertain' WHERE rowid=(SELECT max(rowid) FROM file_operations WHERE session_id='session_1')",
    ).run();
    expect(kinds()).toEqual(['uncertain_write']);
    expect(kinds(true)).toEqual([]);
  });
});

describe('change review evidence', () => {
  it('credits Corral only for files still as its last write left them', async () => {
    const { db, service, call } = await setup();
    try {
      await call('read_file', { path: 'a.txt' });
      await call('write_file', { path: 'a.txt', text: 'agent\n' });
      await call('write_file', { path: 'b.txt', text: 'agent bee\n' });
      await call('write_file', { path: 'c.txt', text: 'agent sea\n' });
      await call('read_file', { path: 'c.txt' });
      await call('delete_file', { path: 'c.txt' });
      await call('write_file', { path: 'copy.txt', text: 'agent\n' });
      await call('write_file', { path: 'large.txt', text: 'small\n' });
      const root = service.copyOf('session_1')?.worktree as string;
      // A person (or a task) edits one of the agent's files and adds one of their own.
      writeFileSync(join(root, 'b.txt'), 'agent bee\nand a person\n');
      writeFileSync(join(root, 'd.txt'), 'person\n');
      writeFileSync(join(root, 'large.txt'), 'x'.repeat(2 * 1024 * 1024));
      writeFileSync(join(root, 'same.txt'), 'agent\n');
      const changes = await service.changes('session_1', { kind: 'session' }, () => false);
      const provenance = Object.fromEntries(changes.files.map((f) => [f.path, f.provenance]));
      expect(provenance).toEqual({
        'a.txt': 'managed_agent',
        'b.txt': 'mixed',
        'copy.txt': 'managed_agent',
        'd.txt': 'external_observed',
        'large.txt': 'mixed',
        'same.txt': 'external_observed',
      });
      db.prepare("UPDATE file_operations SET state='uncertain' WHERE path='a.txt'").run();
      const unconfirmed = await service.changes('session_1', { kind: 'session' }, () => false);
      expect(unconfirmed.files.find((f) => f.path === 'a.txt')?.provenance).toBe('unknown');
    } finally {
      await service.dispose();
    }
  });

  it('a check result is outdated by a change to its own command, not to another check', async () => {
    const { service } = await setup();
    try {
      const check = {
        id: 'quick',
        name: 'Quick',
        argv: [process.execPath, '--version'],
        timeoutMs: 10000,
      };
      const other = { ...check, id: 'other', name: 'Other' };
      await service.configure('default', {
        ...checkVersion(await service.view('default')),
        verifyCommands: [check],
      });
      await service.waitVerification(await service.verify('session_1', 'default', 'quick'));
      const read = async () =>
        service.verifications('session_1', await service.currentTree('session_1'))[0];
      expect(await read()).toMatchObject({ stale: false, configChanged: false });
      await service.configure('default', {
        ...checkVersion(await service.view('default')),
        verifyCommands: [check, other],
      });
      expect(await read()).toMatchObject({ stale: false, configChanged: false });
      await service.configure('default', {
        ...checkVersion(await service.view('default')),
        verifyCommands: [{ ...check, argv: [process.execPath, '-v'] }, other],
      });
      expect(await read()).toMatchObject({ stale: false, configChanged: true });
      await service.configure('default', {
        ...checkVersion(await service.view('default')),
        verifyCommands: [other],
      });
      expect(await read()).toMatchObject({ stale: false, configChanged: true });
    } finally {
      await service.dispose();
    }
  });
});

describe('working copy lifecycle', () => {
  it.runIf(process.platform === 'win32')(
    'opens the same working copy when an older stored path uses another Windows spelling',
    async () => {
      const { db, service } = await setup();
      try {
        const row = db
          .prepare('SELECT worktree_path AS path FROM session_worktrees WHERE session_id=?')
          .get('session_1') as { path: string };
        const stored = row.path.slice(0, -'session_1'.length) + 'SESSION_1';
        expect(existsSync(stored)).toBe(true);
        db.prepare('UPDATE session_worktrees SET worktree_path=? WHERE session_id=?').run(
          stored,
          'session_1',
        );
        const status = await service.gitStatus({ kind: 'session', id: 'session_1' });
        expect(status.target).toMatchObject({
          kind: 'session',
          sessionId: 'session_1',
          copyGeneration: 1,
        });
        expect(
          (await service.listFiles({ kind: 'session', id: 'session_1' })).files,
        ).toContainEqual(expect.objectContaining({ path: 'a.txt' }));
        const binding = db
          .prepare('SELECT root_path AS path FROM workspace_bindings WHERE project_id=?')
          .get('default') as { path: string };
        const previousSpelling = binding.path.toUpperCase();
        expect(existsSync(previousSpelling)).toBe(true);
        db.prepare('UPDATE workspace_bindings SET root_path=? WHERE project_id=?').run(
          previousSpelling,
          'default',
        );
        expect((await service.listFiles({ kind: 'project', id: 'default' })).files).toContainEqual(
          expect.objectContaining({ path: 'a.txt' }),
        );
      } finally {
        await service.dispose();
      }
    },
  );

  it('lists what removing the copy would lose before anything is removed', async () => {
    const { db, service, call, clock } = await setup();
    try {
      await call('read_file', { path: 'a.txt' });
      await call('write_file', { path: 'a.txt', text: 'two\n' });
      const root = service.copyOf('session_1')?.worktree as string;
      writeFileSync(join(root, 'new.txt'), 'untracked\n');
      execFileSync('git', ['add', 'a.txt'], { cwd: root });
      writeFileSync(join(root, 'a.txt'), 'three\n');
      const review = new ReviewService({ db, clock, files: service });
      const to = (await service.latestTree('session_1')) as string;
      review.addComment('session_1', {
        from: service.copyOf('session_1')?.baseTree as string,
        to,
        path: 'a.txt',
        side: 'after',
        startLine: 1,
        endLine: 1,
        quote: 'three',
        body: 'not sent yet',
      });
      const plan = await service.removalPlan('session_1');
      expect(plan).toMatchObject({
        sessionId: 'session_1',
        copyGeneration: 1,
        missing: false,
        git: { staged: 1, unstaged: 1, untracked: 1, unmerged: 0 },
        draftComments: 1,
        uncertainWrites: 0,
        openRuns: ['run_1'],
        owners: [],
      });
      expect(existsSync(join(root, 'new.txt'))).toBe(true);
    } finally {
      await service.dispose();
    }
  });

  it('a removal confirmed for one copy generation never removes the copy made after it', async () => {
    const { db, service } = await setup();
    try {
      const access = new WorkspaceAccessStore(db);
      const owner = { kind: 'user', id: 'terminal_op' } as const;
      const copy = service.copyOf('session_1');
      if (!copy) throw new Error('working copy missing');
      access.acquire(owner, 'session_1', copy.worktree, true, 1);
      expect((await service.removalPlan('session_1')).owners).toEqual([
        { kind: 'user', id: 'terminal_op', state: 'active', writer: true },
      ]);
      await expect(service.removeWorktree('session_1', 1)).rejects.toThrow(/owner/);
      access.release(owner, true);
      await service.removeWorktree('session_1', 1);
      await service.createWorktree('session_1', 'default');
      // A dialog opened for generation 1 is late now: generation 2 stays.
      await expect(service.removeWorktree('session_1', 1)).rejects.toThrow(/generation/);
      expect(service.worktreeView('session_1')).toMatchObject({
        copyGeneration: 2,
        removedAt: null,
      });
    } finally {
      await service.dispose();
    }
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'a copy that could not be fully deleted is not recorded as removed',
    async () => {
      const { service } = await setup();
      const root = service.copyOf('session_1')?.worktree as string;
      const locked = join(root, 'locked');
      try {
        mkdirSync(locked);
        writeFileSync(join(locked, 'kept.txt'), 'x');
        chmodSync(locked, 0o555);
        await expect(service.removeWorktree('session_1', 1)).rejects.toThrow();
        expect(service.worktreeView('session_1')).toMatchObject({ removedAt: null });
      } finally {
        chmodSync(locked, 0o755);
        await service.dispose();
      }
    },
  );
});

describe('missing folders', () => {
  it('says when the linked folder or the working copy is gone, instead of failing', async () => {
    const { service, original } = await setup();
    const copy = service.copyOf('session_1');
    if (!copy) throw new Error('no copy');
    rmSync(copy.worktree, { recursive: true, force: true });
    expect(service.worktreeView('session_1')?.missing).toBe(true);
    await service.removeWorktree('session_1');
    expect(service.worktreeView('session_1')).toBeNull();
    rmSync(original, { recursive: true, force: true });
    expect((await service.view('default'))?.missing).toBe(true);
  });
});

describe('the linked folder as Git sees it', () => {
  it('lists tracked changes against HEAD and untracked files, and reads the disk side', async () => {
    const { service, original } = await setup();
    writeFileSync(join(original, 'a.txt'), 'one\nmore\n');
    writeFileSync(join(original, 'new.txt'), 'fresh\n');
    const changes = await service.folderChanges('default');
    expect(changes.files.map((f) => [f.path, f.status])).toEqual([
      ['a.txt', 'modified'],
      ['new.txt', 'added'],
    ]);
    const versions = await service.folderFileVersions('default', 'a.txt');
    expect(versions.before).toEqual({ kind: 'text', text: 'one\n' });
    expect(versions.after).toEqual({ kind: 'text', text: 'one\nmore\n' });
  });
});

// features/review-run-groups.md: the files of the whole-conversation comparison, each with the
// runs it changed during and whether it changed while no run ran.
describe('changes grouped by run', () => {
  const copy = (s: Awaited<ReturnType<typeof setup>>) => s.service.copyOf('session_1')!.worktree;
  const grouped = async (s: Awaited<ReturnType<typeof setup>>, ended: string[] = []) => {
    const set = await s.service.changes(
      'session_1',
      { kind: 'session' },
      (runId) => ended.includes(runId),
      'run',
    );
    return Object.fromEntries(set.files.map((f) => [f.path, [f.runs, f.outsideRuns]]));
  };
  const secondRun = (s: Awaited<ReturnType<typeof setup>>) =>
    s.db
      .prepare(
        `INSERT INTO runs (id, request_id, spec_hash, snapshot_json, status, last_seq,
           projection_json, started_at, project_id, session_id)
         VALUES ('run_2', 'request_run_2', 'h', '{}', 'running', 0, '{}', 'x', 'default', 'session_1')`,
      )
      .run();
  const span = async (
    s: Awaited<ReturnType<typeof setup>>,
    runId: string,
    work: () => void,
  ): Promise<void> => {
    await s.service.snapshotRun(runId, 'session_1', 'start');
    work();
    await s.service.snapshotRun(runId, 'session_1', 'end');
  };

  it('a file changed without the file tools is in the run it changed during; one changed between runs is outside', async () => {
    const s = await setup();
    try {
      secondRun(s);
      writeFileSync(join(copy(s), 'before.txt'), 'before any run\n');
      await span(s, 'run_1', () => writeFileSync(join(copy(s), 'shell.txt'), 'by a command\n'));
      writeFileSync(join(copy(s), 'between.txt'), 'by hand\n');
      await span(s, 'run_2', () => writeFileSync(join(copy(s), 'second.txt'), 'later\n'));
      expect(await grouped(s, ['run_1', 'run_2'])).toEqual({
        'before.txt': [[], true],
        'shell.txt': [['run_1'], false],
        'between.txt': [[], true],
        'second.txt': [['run_2'], false],
      });
    } finally {
      s.db.close();
    }
  });

  it('a file a run changed and someone changed again afterwards is in both', async () => {
    const s = await setup();
    try {
      await span(s, 'run_1', () => writeFileSync(join(copy(s), 'a.txt'), 'two\n'));
      writeFileSync(join(copy(s), 'a.txt'), 'three\n');
      expect(await grouped(s, ['run_1'])).toEqual({ 'a.txt': [['run_1'], true] });
    } finally {
      s.db.close();
    }
  });

  it('runs that overlap both get what changed while both ran, in start order', async () => {
    const s = await setup();
    try {
      secondRun(s);
      await s.service.snapshotRun('run_1', 'session_1', 'start');
      writeFileSync(join(copy(s), 'x.txt'), 'x\n');
      await s.service.snapshotRun('run_2', 'session_1', 'start');
      writeFileSync(join(copy(s), 'y.txt'), 'y\n');
      await s.service.snapshotRun('run_1', 'session_1', 'end');
      writeFileSync(join(copy(s), 'z.txt'), 'z\n');
      await s.service.snapshotRun('run_2', 'session_1', 'end');
      expect(await grouped(s, ['run_1', 'run_2'])).toEqual({
        'x.txt': [['run_1'], false],
        'y.txt': [['run_1', 'run_2'], false],
        'z.txt': [['run_2'], false],
      });
      const answer = await s.service.changes('session_1', { kind: 'session' }, () => true, 'run');
      expect(answer.runs).toEqual(['run_1', 'run_2']);
    } finally {
      s.db.close();
    }
  });

  it('a run without both of its trees has no interval, and what changed during it is outside, never nothing', async () => {
    const s = await setup();
    try {
      secondRun(s);
      await s.service.snapshotRun('run_1', 'session_1', 'start');
      writeFileSync(join(copy(s), 'lost-end.txt'), 'the end tree was never recorded\n');
      expect(await grouped(s, ['run_1'])).toEqual({ 'lost-end.txt': [[], true] });
      writeFileSync(join(copy(s), 'lost-start.txt'), 'no baseline\n');
      await s.service.snapshotRun('run_2', 'session_1', 'end');
      expect(await grouped(s, ['run_1', 'run_2'])).toEqual({
        'lost-end.txt': [[], true],
        'lost-start.txt': [[], true],
      });
      const answer = await s.service.changes('session_1', { kind: 'session' }, () => true, 'run');
      expect(answer.runs).toEqual([]);
    } finally {
      s.db.close();
    }
  });

  it("a running run's interval reaches the tree the answer compares to", async () => {
    const s = await setup();
    try {
      await s.service.snapshotRun('run_1', 'session_1', 'start');
      writeFileSync(join(copy(s), 'live.txt'), 'still running\n');
      expect(await grouped(s)).toEqual({ 'live.txt': [['run_1'], false] });
    } finally {
      s.db.close();
    }
  });

  it('a run that has just ended is read after its end tree is recorded', async () => {
    const s = await setup();
    try {
      await s.service.snapshotRun('run_1', 'session_1', 'start');
      writeFileSync(join(copy(s), 'just.txt'), 'ended a moment ago\n');
      const ending = s.service.snapshotRun('run_1', 'session_1', 'end');
      expect(await grouped(s, ['run_1'])).toEqual({ 'just.txt': [['run_1'], false] });
      await ending;
    } finally {
      s.db.close();
    }
  });

  it('a file a later run put back is not listed, and neither run has it', async () => {
    const s = await setup();
    try {
      secondRun(s);
      await span(s, 'run_1', () => writeFileSync(join(copy(s), 'a.txt'), 'two\n'));
      await span(s, 'run_2', () => writeFileSync(join(copy(s), 'a.txt'), 'one\n'));
      expect(await grouped(s, ['run_1', 'run_2'])).toEqual({});
    } finally {
      s.db.close();
    }
  });

  it('every listed file has a group: added, deleted, binary and both sides of a rename', async () => {
    const s = await setup();
    try {
      writeFileSync(join(copy(s), 'old-name.txt'), 'moved later\n');
      await s.service.snapshotRun('run_1', 'session_1', 'start');
      rmSync(join(copy(s), 'a.txt'));
      writeFileSync(join(copy(s), 'image.bin'), Buffer.from([0, 1, 2, 0, 255]));
      await rename(join(copy(s), 'old-name.txt'), join(copy(s), 'new-name.txt'));
      const set = await s.service.changes('session_1', { kind: 'session' }, () => false, 'run');
      expect(set.files.map((f) => [f.path, f.status, f.binary, f.runs, f.outsideRuns])).toEqual([
        ['a.txt', 'deleted', false, ['run_1'], false],
        ['image.bin', 'added', true, ['run_1'], false],
        ['new-name.txt', 'added', false, ['run_1'], false],
      ]);
      expect(set.files.every((f) => f.runs?.length || f.outsideRuns)).toBe(true);
    } finally {
      s.db.close();
    }
  });

  it('runs from before the current copy was made are not intervals of it', async () => {
    const s = await setup();
    try {
      await span(s, 'run_1', () => writeFileSync(join(copy(s), 'a.txt'), 'two\n'));
      s.clock.advance(1000);
      const plan = await s.service.removalPlan('session_1');
      await s.service.removeWorktree(
        'session_1',
        plan.copyGeneration,
        plan.lossConfirmation ?? undefined,
      );
      await s.service.createWorktree('session_1', 'default');
      writeFileSync(join(copy(s), 'a.txt'), 'three\n');
      expect(await grouped(s, ['run_1'])).toEqual({ 'a.txt': [[], true] });
    } finally {
      s.db.close();
    }
  });

  it('a read that does not ask for groups carries none', async () => {
    const s = await setup();
    try {
      await span(s, 'run_1', () => writeFileSync(join(copy(s), 'a.txt'), 'two\n'));
      const set = await s.service.changes('session_1', { kind: 'session' }, () => true);
      expect(set.files).toHaveLength(1);
      expect(set.files[0]).not.toHaveProperty('runs');
      expect(set.files[0]).not.toHaveProperty('outsideRuns');
      expect(set).not.toHaveProperty('runs');
    } finally {
      s.db.close();
    }
  });
});

describe('pulled-in files', () => {
  type Fixture = Awaited<ReturnType<typeof setup>>;
  const copy = (s: Fixture) => s.service.copyOf('session_1')!.worktree;
  const ahead = (s: Fixture) => s.clock.advance(Date.now() - Date.parse(s.clock.nowIso()) + 60_000);
  const at = (s: Fixture, seconds: number) =>
    `@${Math.floor(Date.parse(s.clock.nowIso()) / 1000) + seconds} +0000`;
  const gitAt = (cwd: string, date: string, args: string[], input?: string) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@e', ...args], {
      cwd,
      env: { ...process.env, GIT_COMMITTER_DATE: date },
      ...(input === undefined ? {} : { input }),
    })
      .toString()
      .trim();
  const upstreamCommit = (cwd: string, date: string, path: string) => {
    const blob = gitAt(cwd, date, ['hash-object', '-w', '--stdin'], 'upstream\n');
    const tree = gitAt(
      cwd,
      date,
      ['mktree'],
      `${gitAt(cwd, date, ['ls-tree', 'HEAD'])}\n100644 blob ${blob}\t${path}\n`,
    );
    return gitAt(cwd, date, ['commit-tree', tree, '-p', 'HEAD', '-m', 'upstream']);
  };
  const origins = (set: { files: { path: string; provenance: string }[] }) =>
    Object.fromEntries(set.files.map((f) => [f.path, f.provenance]));
  const capturedAt = Date.parse('2026-01-01T00:00:00.000Z') / 1000;
  const beforeCapture = `@${capturedAt - 1} +0000`;
  const afterCapture = `@${capturedAt + 1} +0000`;

  it('after a run fast-forwards to fetched commits, only the upstream paths are pulled in', async () => {
    const s = await setup();
    try {
      const root = copy(s);
      ahead(s);
      await s.service.snapshotRun('run_1', 'session_1', 'start');
      const upstream = upstreamCommit(root, at(s, 1), 'upstream.txt');
      gitAt(root, at(s, 2), [
        'update-ref',
        '--create-reflog',
        '-m',
        'fetch origin: fast-forward',
        'refs/remotes/origin/main',
        upstream,
      ]);
      gitAt(root, at(s, 3), ['merge', '-q', '--ff-only', upstream]);
      writeFileSync(join(root, 'committed.txt'), 'by the run\n');
      gitAt(root, at(s, 4), ['add', 'committed.txt']);
      gitAt(root, at(s, 4), ['commit', '-qm', 'local']);
      writeFileSync(join(root, 'loose.txt'), 'by a command\n');
      s.clock.advance(10_000);
      await s.service.snapshotRun('run_1', 'session_1', 'end');
      const run = await s.service.changes('session_1', { kind: 'run', runId: 'run_1' }, () => true);
      expect(origins(run)).toEqual({
        'committed.txt': 'external_observed',
        'loose.txt': 'external_observed',
        'upstream.txt': 'pulled_in',
      });
      const session = await s.service.changes('session_1', { kind: 'session' }, () => true);
      expect(origins(session)).toEqual(origins(run));
    } finally {
      s.db.close();
    }
  });

  it('a commit older than the run that a merge brought in is pulled in without any fetch record', async () => {
    const s = await setup();
    try {
      const root = copy(s);
      ahead(s);
      await s.service.snapshotRun('run_1', 'session_1', 'start');
      const upstream = upstreamCommit(root, '2000-01-01T00:00:00Z', 'upstream.ts');
      gitAt(root, at(s, 2), ['merge', '-q', '--ff-only', upstream]);
      writeFileSync(join(root, 'own.ts'), 'own\n');
      s.clock.advance(10_000);
      await s.service.snapshotRun('run_1', 'session_1', 'end');
      const run = await s.service.changes('session_1', { kind: 'run', runId: 'run_1' }, () => true);
      expect(origins(run)).toEqual({ 'own.ts': 'external_observed', 'upstream.ts': 'pulled_in' });
    } finally {
      s.db.close();
    }
  });

  it('marks nothing as pulled in when HEAD did not move, or when the reflog has no entry for the snapshot time', async () => {
    const s = await setup();
    try {
      const root = copy(s);
      await s.service.snapshotRun('run_1', 'session_1', 'start');
      const upstream = upstreamCommit(root, '2000-01-01T00:00:00Z', 'unknown-time.txt');
      gitAt(root, '2000-01-01T00:00:00Z', ['merge', '-q', '--ff-only', upstream]);
      await s.service.snapshotRun('run_1', 'session_1', 'end');
      expect(
        origins(await s.service.changes('session_1', { kind: 'run', runId: 'run_1' }, () => true)),
      ).toEqual({ 'unknown-time.txt': 'external_observed' });
      s.db
        .prepare(
          `INSERT INTO runs (id, request_id, spec_hash, snapshot_json, status, last_seq,
             projection_json, started_at, project_id, session_id)
           VALUES ('run_2', 'request_run_2', 'h', '{}', 'running', 0, '{}', 'x', 'default', 'session_1')`,
        )
        .run();
      ahead(s);
      await s.service.snapshotRun('run_2', 'session_1', 'start');
      writeFileSync(join(root, 'still.txt'), 'no commit\n');
      s.clock.advance(10_000);
      await s.service.snapshotRun('run_2', 'session_1', 'end');
      expect(
        origins(await s.service.changes('session_1', { kind: 'run', runId: 'run_2' }, () => true)),
      ).toEqual({ 'still.txt': 'external_observed' });
    } finally {
      s.db.close();
    }
  });

  it('counts a fetched commit as imported and a local commit as authored', async () => {
    const { listAuthoredPaths } = await import('../src/files/authored-paths.ts');
    const cwd = temp();
    gitAt(cwd, beforeCapture, ['init', '-q']);
    writeFileSync(join(cwd, 'file.txt'), 'baseline\n');
    gitAt(cwd, beforeCapture, ['add', '.']);
    gitAt(cwd, beforeCapture, ['commit', '-qm', 'baseline']);
    const startHead = gitAt(cwd, beforeCapture, ['rev-parse', 'HEAD']);
    const from = gitAt(cwd, beforeCapture, ['rev-parse', 'HEAD^{tree}']);
    const imported = upstreamCommit(cwd, afterCapture, 'imported.txt');
    gitAt(cwd, afterCapture, [
      'update-ref',
      '--create-reflog',
      '-m',
      'fetch origin: fast-forward',
      'refs/remotes/origin/main',
      imported,
    ]);
    gitAt(cwd, afterCapture, ['reset', '-q', '--hard', imported]);
    writeFileSync(join(cwd, 'local.txt'), 'local\n');
    gitAt(cwd, afterCapture, ['add', '.']);
    gitAt(cwd, afterCapture, ['commit', '-qm', 'local']);
    const range = {
      from,
      to: gitAt(cwd, afterCapture, ['rev-parse', 'HEAD^{tree}']),
      capturedAt,
      startHead,
      endHead: gitAt(cwd, afterCapture, ['rev-parse', 'HEAD']),
    };
    expect(await listAuthoredPaths(cwd, range)).toEqual(new Set(['local.txt']));
    expect(await listAuthoredPaths(cwd, { ...range, endHead: startHead })).toBeNull();
    expect(await listAuthoredPaths(cwd, { ...range, startHead: '' })).toBeNull();
  });

  it('lists authored paths with a git that rejects --diff-merges=remerge', async () => {
    const { listAuthoredPaths } = await import('../src/files/authored-paths.ts');
    const { git } = await import('../src/files/git.ts');
    const cwd = temp();
    gitAt(cwd, beforeCapture, ['init', '-q']);
    writeFileSync(join(cwd, 'file.txt'), 'baseline\n');
    gitAt(cwd, beforeCapture, ['add', '.']);
    gitAt(cwd, beforeCapture, ['commit', '-qm', 'baseline']);
    const startHead = gitAt(cwd, beforeCapture, ['rev-parse', 'HEAD']);
    const from = gitAt(cwd, beforeCapture, ['rev-parse', 'HEAD^{tree}']);
    writeFileSync(join(cwd, 'local.txt'), 'local\n');
    gitAt(cwd, afterCapture, ['add', '.']);
    gitAt(cwd, afterCapture, ['commit', '-qm', 'local']);
    const asked: string[][] = [];
    const oldGit: typeof git = async (directory, args, options) => {
      asked.push(args);
      if (args.at(-1) === 'version')
        return { stdout: Buffer.from('git version 2.34.1\n'), stderr: '' };
      if (args.includes('--diff-merges=remerge'))
        throw new Error('fatal: unknown value for --diff-merges: remerge');
      return git(directory, args, options);
    };
    expect(
      await listAuthoredPaths(
        cwd,
        {
          from,
          to: gitAt(cwd, afterCapture, ['rev-parse', 'HEAD^{tree}']),
          capturedAt,
          startHead,
          endHead: gitAt(cwd, afterCapture, ['rev-parse', 'HEAD']),
        },
        oldGit,
      ),
    ).toEqual(new Set(['local.txt']));
    expect(asked.some((args) => args.includes('--cc'))).toBe(true);
    expect(asked.some((args) => args.includes('--diff-merges=remerge'))).toBe(false);
  });
});

describe('review scopes for a call, another run and Git', () => {
  type Fixture = Awaited<ReturnType<typeof setup>>;
  const copy = (s: Fixture) => s.service.copyOf('session_1')!.worktree;
  const live = { aborted: false, onCancel: () => () => {} };
  const calls = (s: Fixture, list: Record<string, { name: string; effectId?: string }>) =>
    s.db.prepare("UPDATE runs SET projection_json=? WHERE id='run_1'").run(
      JSON.stringify({
        toolCalls: Object.fromEntries(
          Object.entries(list).map(([toolCallId, call]) => [
            toolCallId,
            { toolCallId, executionId: 'exec_1', status: 'requested', reason: null, ...call },
          ]),
        ),
      }),
    );
  const write = (s: Fixture, toolCallId: string, path: string, text: string) =>
    s.service.execute(
      {
        name: 'write_file',
        args: { path, text },
        runId: 'run_1',
        executionId: 'exec_1',
        toolCallId,
      },
      live,
    );
  const sha = (text: string) => createHash('sha256').update(text).digest('hex');

  it('a command call scope compares the command window without claiming authorship, and an unknown call is not found', async () => {
    const s = await setup();
    try {
      s.service.acquireRun('run_1', 'session_1', true);
      await s.service.prepareRun('run_1');
      writeFileSync(join(copy(s), 'earlier.txt'), 'before the command\n');
      const input = {
        runId: 'run_1',
        executionId: 'exec_1',
        attemptNo: 1,
        effectId: 'effect_command',
        request: { command: "printf 'made\\n' > made.txt" },
      };
      const plan = await s.service.planCommand(input, live);
      expect((await s.service.runCommand(input, plan, plan.fingerprint, live)).exitCode).toBe(0);
      writeFileSync(join(copy(s), 'later.txt'), 'after the command\n');
      calls(s, {
        call_command: { name: 'run_command', effectId: 'effect_command' },
        call_read: { name: 'read_file' },
      });
      const set = await s.service.changes(
        'session_1',
        { kind: 'call', runId: 'run_1', toolCallId: 'call_command' },
        () => false,
      );
      expect(set.callEvidence).toEqual({ kind: 'command_window' });
      expect(set.files.map((f) => [f.path, f.status, f.provenance])).toEqual([
        ['made.txt', 'added', 'external_observed'],
      ]);
      expect(await s.service.fileVersions('session_1', set.from!, set.to!, 'made.txt')).toEqual({
        path: 'made.txt',
        before: { kind: 'absent' },
        after: { kind: 'text', text: 'made\n' },
      });
      expect(
        await s.service.changes(
          'session_1',
          { kind: 'call', runId: 'run_1', toolCallId: 'call_read' },
          () => false,
        ),
      ).toMatchObject({ from: null, to: null, unavailable: null, files: [] });
      await expect(
        s.service.changes(
          'session_1',
          { kind: 'call', runId: 'run_1', toolCallId: 'call_unknown' },
          () => false,
        ),
      ).rejects.toMatchObject({ code: 'TARGET_NOT_FOUND' });
    } finally {
      await s.service.dispose();
      s.db.close();
    }
  });

  it('a write call compares the nearest snapshots that hold its before and after content', async () => {
    const s = await setup();
    try {
      await s.service.snapshotRun('run_1', 'session_1', 'start');
      writeFileSync(join(copy(s), 'beside.txt'), 'not this call\n');
      await write(s, 'call_write', 'made.txt', 'written\n');
      await s.service.snapshotRun('run_1', 'session_1', 'end');
      calls(s, { call_write: { name: 'write_file' } });
      const set = await s.service.changes(
        'session_1',
        { kind: 'call', runId: 'run_1', toolCallId: 'call_write' },
        () => true,
      );
      expect(set.callEvidence).toEqual({ kind: 'file_operation', paths: ['made.txt'] });
      expect(set.files.map((f) => [f.path, f.status, f.provenance])).toEqual([
        ['made.txt', 'added', 'managed_agent'],
      ]);
      expect(set).not.toHaveProperty('hashOnly');
      expect(
        (await s.service.fileVersions('session_1', set.from!, set.to!, 'made.txt')).after,
      ).toEqual({ kind: 'text', text: 'written\n' });
    } finally {
      s.db.close();
    }
  });

  it('a write overwritten before the next snapshot uses its recorded arguments only when their hash matches, and otherwise carries only the hash', async () => {
    const s = await setup();
    try {
      await s.service.snapshotRun('run_1', 'session_1', 'start');
      await write(s, 'call_first', 'made.txt', 'first\n');
      await s.service.execute(
        {
          name: 'read_file',
          args: { path: 'made.txt' },
          runId: 'run_1',
          executionId: 'exec_1',
          toolCallId: 'read',
        },
        live,
      );
      await write(s, 'call_second', 'made.txt', 'second\n');
      await s.service.snapshotRun('run_1', 'session_1', 'end');
      calls(s, { call_first: { name: 'write_file' }, call_second: { name: 'write_file' } });
      const first = () =>
        s.service.changes(
          'session_1',
          { kind: 'call', runId: 'run_1', toolCallId: 'call_first' },
          () => true,
        );
      const hashOnly = {
        callEvidence: { kind: 'file_operation', paths: ['made.txt'] },
        from: null,
        to: null,
        files: [],
        hashOnly: [{ path: 'made.txt', beforeHash: null, afterHash: sha('first\n') }],
      };
      expect(await first()).toMatchObject(hashOnly);
      s.db
        .prepare("UPDATE file_operations SET state='uncertain' WHERE tool_call_id='call_second'")
        .run();
      expect((await first()).callEvidence).toEqual({ kind: 'file_operation', paths: [] });
      s.db
        .prepare("UPDATE file_operations SET state='applied' WHERE tool_call_id='call_second'")
        .run();
      const record = s.db.prepare(
        'INSERT OR REPLACE INTO run_tool_args (run_id,tool_call_id,args_json,truncated) VALUES (?,?,?,?)',
      );
      record.run(
        'run_1',
        'call_first',
        JSON.stringify({ path: 'made.txt', text: '[redacted]\n' }),
        0,
      );
      expect(await first()).toMatchObject(hashOnly);
      record.run('run_1', 'call_first', JSON.stringify({ path: 'made.txt', text: 'first\n' }), 0);
      const shown = await first();
      expect(shown.files.map((f) => [f.path, f.status])).toEqual([['made.txt', 'added']]);
      expect(shown).not.toHaveProperty('hashOnly');
      expect(shown.files[0]?.provenance).toBe('mixed');
      expect(shown.callEvidence).toEqual({ kind: 'file_operation', paths: ['made.txt'] });
      expect(await s.service.fileVersions('session_1', shown.from!, shown.to!, 'made.txt')).toEqual(
        {
          path: 'made.txt',
          before: { kind: 'absent' },
          after: { kind: 'text', text: 'first\n' },
        },
      );
    } finally {
      s.db.close();
    }
  });

  it('another run in the same project is compared end tree to end tree, and a run of another project is not', async () => {
    const s = await setup();
    try {
      s.db
        .prepare(
          "INSERT INTO work_sessions (id, project_id, title, objective, pinned, revision, created_at, updated_at, archived_at, entries_json) VALUES ('session_2', 'default', 't', '', 0, 1, 'x', 'x', NULL, '[]')",
        )
        .run();
      s.db
        .prepare(
          "INSERT INTO projects (id, name, description, revision, created_at, updated_at) VALUES ('other', 'o', '', 1, 'x', 'x')",
        )
        .run();
      s.db
        .prepare(
          "INSERT INTO work_sessions (id, project_id, title, objective, pinned, revision, created_at, updated_at, archived_at, entries_json) VALUES ('session_other', 'other', 't', '', 0, 1, 'x', 'x', NULL, '[]')",
        )
        .run();
      const run = s.db.prepare(
        `INSERT INTO runs (id, request_id, spec_hash, snapshot_json, status, last_seq,
           projection_json, started_at, project_id, session_id)
         VALUES (?, ?, 'h', '{}', 'running', 0, '{}', 'x', ?, ?)`,
      );
      run.run('run_2', 'request_2', 'default', 'session_2');
      run.run('run_other', 'request_other', 'other', 'session_other');
      run.run('run_open', 'request_open', 'default', 'session_2');
      await s.service.createWorktree('session_2', 'default');
      await s.service.snapshotRun('run_1', 'session_1', 'start');
      writeFileSync(join(copy(s), 'a.txt'), 'first attempt\n');
      writeFileSync(join(copy(s), 'only-first.txt'), 'first\n');
      await s.service.snapshotRun('run_1', 'session_1', 'end');
      const second = s.service.copyOf('session_2')!.worktree;
      await s.service.snapshotRun('run_2', 'session_2', 'start');
      writeFileSync(join(second, 'a.txt'), 'second attempt\n');
      await s.service.snapshotRun('run_2', 'session_2', 'end');
      await s.service.snapshotRun('run_open', 'session_2', 'start');
      const compare = (otherRunId: string) =>
        s.service.changes('session_1', { kind: 'runs', runId: 'run_1', otherRunId }, () => true);
      const set = await compare('run_2');
      expect(set.unavailable).toBeNull();
      expect(set.files.map((f) => [f.path, f.status])).toEqual([
        ['a.txt', 'modified'],
        ['only-first.txt', 'deleted'],
      ]);
      expect(await s.service.fileVersions('session_1', set.from!, set.to!, 'a.txt')).toEqual({
        path: 'a.txt',
        before: { kind: 'text', text: 'first attempt\n' },
        after: { kind: 'text', text: 'second attempt\n' },
      });
      expect(await compare('run_other')).toMatchObject({ unavailable: 'other_project', files: [] });
      expect(await compare('run_open')).toMatchObject({
        unavailable: 'no_end_snapshot',
        files: [],
      });
      await expect(compare('run_missing')).rejects.toMatchObject({ code: 'TARGET_NOT_FOUND' });
      await expect(
        s.service.changes(
          'session_1',
          { kind: 'runs', runId: 'run_2', otherRunId: 'run_1' },
          () => true,
        ),
      ).rejects.toMatchObject({ code: 'TARGET_NOT_FOUND' });
    } finally {
      s.db.close();
    }
  });

  it('a commit is compared with its first parent and a branch from the common ancestor to the working tree', async () => {
    const s = await setup();
    try {
      const root = copy(s);
      const git = (...args: string[]) =>
        execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@e', ...args], { cwd: root })
          .toString()
          .trim();
      const base = git('rev-parse', 'HEAD');
      git('branch', 'base-branch', base);
      writeFileSync(join(root, 'committed.txt'), 'in a commit\n');
      git('add', 'committed.txt');
      git('commit', '-qm', 'second');
      const commit = git('rev-parse', 'HEAD');
      writeFileSync(join(root, 'working.txt'), 'not committed\n');
      const one = await s.service.changes('session_1', { kind: 'commit', commit }, () => true);
      expect(one.files.map((f) => [f.path, f.status])).toEqual([['committed.txt', 'added']]);
      expect(one.from).toBe(git('rev-parse', `${base}^{tree}`));
      expect(one.to).toBe(git('rev-parse', `${commit}^{tree}`));
      const branch = await s.service.changes(
        'session_1',
        { kind: 'branch', baseRef: 'refs/heads/base-branch' },
        () => true,
      );
      expect(branch.files.map((f) => [f.path, f.status])).toEqual([
        ['committed.txt', 'added'],
        ['working.txt', 'added'],
      ]);
      expect(
        (await s.service.fileVersions('session_1', branch.from!, branch.to!, 'working.txt')).after,
      ).toEqual({ kind: 'text', text: 'not committed\n' });
    } finally {
      s.db.close();
    }
  });
});

it('binds frozen preparation to reviewed input, consumes one grant and refuses a changed or duplicate dispatch', async () => {
  const { service, db } = await setup(undefined, undefined, undefined, writeWorkspace);
  try {
    const command: RegisteredCheck = {
      id: 'ok',
      name: 'Local',
      argv: [process.execPath, '--version'],
      timeoutMs: 2000,
      preparation: 'pnpm_frozen',
    };
    await service.configure('default', {
      ...checkVersion(await service.view('default')),
      verifyCommands: [command],
    });
    const config = service.projectTools.latest('default')!;
    const input = {
      runId: 'run_1',
      executionId: 'exec_1',
      attemptNo: 1,
      effectId: 'prepare_1',
      commandId: 'ok',
      selection: {
        projectId: 'default',
        revision: config.revision,
        hash: config.hash,
        checkIds: ['ok'],
        lspServerIds: [],
      },
    };
    const cancellation = { aborted: false, onCancel: () => () => {} };
    await expect(
      service.planCheck({ ...input, isolation: 'linux-bwrap' }, cancellation),
    ).rejects.toMatchObject({ code: 'CAPABILITY_DENIED' });
    await expect(service.planCheck(input, cancellation)).rejects.toMatchObject({
      code: 'REPOSITORY_TRUST_REQUIRED',
    });
    reviewLocalCheck(service);
    const plan = await service.planCheck(input, cancellation);
    expect(plan.preparation).toEqual({
      method: 'pnpm_frozen',
      timeoutMs: 300000,
      inputDigest: expect.any(String),
    });
    expect(plan.fingerprint).toBe(
      (await service.inspectProjectTool('default', 'check', 'ok')).fingerprint,
    );
    const grant = vi.fn();
    await expect(
      service.runCheck(
        input,
        { ...plan, preparation: undefined },
        plan.fingerprint,
        cancellation,
        grant,
      ),
    ).rejects.toThrow();
    expect(grant).not.toHaveBeenCalled();
    const report = await service.runCheck(input, plan, plan.fingerprint, cancellation, grant);
    expect(report).toMatchObject({
      state: 'completed',
      verdict: 'pass',
      preparation: { state: 'succeeded', inputDigest: plan.preparation!.inputDigest },
    });
    await expect(
      service.runCheck(input, plan, plan.fingerprint, cancellation, grant),
    ).rejects.toThrow(/already|duplicate/);
    expect(grant).toHaveBeenCalledOnce();
    const revokeAfterAdmission = vi.fn(() => service.sharedConfig.revoke('default'));
    const revoked = await service.runCheck(
      { ...input, effectId: 'review_revoked' },
      plan,
      plan.fingerprint,
      cancellation,
      revokeAfterAdmission,
    );
    expect(revokeAfterAdmission).toHaveBeenCalledOnce();
    expect(revoked).toMatchObject({
      state: 'error',
      verdict: 'inconclusive',
      preparation: { state: 'failed' },
      exitCode: null,
      output: { bytes: 0 },
      cleanupConfirmed: true,
    });
    expect(
      (await service.sessionReview('session_1')).executions!.find(
        (entry) => entry.recordId === revoked.verificationId,
      )?.executionTrust.launchedCommand,
    ).toBeNull();
    reviewLocalCheck(service);
    const copy = service.copyOf('session_1')!.worktree;
    writeFileSync(
      join(copy, 'packages/local/package.json'),
      JSON.stringify({ name: 'fixture-local', version: '2.0.0' }),
    );
    await expect(
      service.planCheck({ ...input, effectId: 'prepare_2' }, cancellation),
    ).rejects.toMatchObject({ code: 'REPOSITORY_TRUST_REQUIRED' });
    const review = await service.sessionReview('session_1');
    const head = review.entries!['check:ok']!;
    expect(head.inputs['packages/local/package.json']).toEqual({ hash: expect.any(String) });
    expect(review.entries!['check-base:ok']!.digest).not.toBe(head.digest);
  } finally {
    await service.dispose();
    db.close();
  }
}, 120_000);

it('binds a reusable decision and a restore preview to the original copy generation', async () => {
  const s = await setup();
  try {
    const id = 'session_1';
    const copy = s.service.copyOf(id)!;
    const review = new ReviewService({ db: s.db, clock: s.clock, files: s.service });
    writeFileSync(join(copy.worktree, 'a.txt'), 'approved');
    const point = await s.service.captureCheckpoint(id, {
      checkpointId: 'generation',
      label: 'Generation',
    });
    const request = {
      from: copy.baseTree,
      to: point.tree!,
      decision: 'approved' as const,
      note: '',
      expectedCopyGeneration: copy.copyGeneration,
    };
    const decision = review.decide(id, request);
    expect.soft(review.decide(id, request)).toBe(decision);
    expect(await review.plan(id, decision)).toHaveLength(1);
    writeFileSync(join(copy.worktree, 'a.txt'), 'one\n');
    const plan = await s.service.planCheckpointRestore(id, point.checkpointId, point.manifestHash!);
    await s.service.removeWorktree(id, copy.copyGeneration);
    await s.service.createWorktree(id, 'default');
    await expect(
      s.service.restoreCheckpoint(id, {
        operationId: 'stale_restore',
        checkpointId: point.checkpointId,
        manifestHash: point.manifestHash,
        expectedTree: plan.expectedTree,
      }),
    ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    expect(readFileSync(join(copy.worktree, 'a.txt'), 'utf8')).toBe('one\n');
    await s.service.removeWorktree(id);
    const other = join(s.original, 'unrelated.txt');
    writeFileSync(other, 'my new work');
    execFileSync('git', ['add', '.'], { cwd: s.original });
    execFileSync(
      'git',
      ['-c', 'user.name=t', '-c', 'user.email=t@e', 'commit', '-qm', 'new original'],
      { cwd: s.original },
    );
    await s.service.createWorktree(id, 'default');
    await expect(review.plan(id, decision)).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    await expect(review.integrate(id, decision)).rejects.toMatchObject({
      code: 'REVISION_CONFLICT',
    });
    expect(readFileSync(other, 'utf8')).toBe('my new work');
  } finally {
    await s.service.dispose();
    s.db.close();
  }
});

it('preserves executable permissions through decision apply and revert', async () => {
  const s = await setup(undefined, undefined, undefined, (root) =>
    chmodSync(join(root, 'a.txt'), 0o755),
  );
  try {
    const id = 'session_1';
    const copy = s.service.copyOf(id)!;
    const review = new ReviewService({ db: s.db, clock: s.clock, files: s.service });
    writeFileSync(join(copy.worktree, 'a.txt'), 'approved');
    const decision = review.decide(id, {
      from: copy.baseTree,
      to: (await s.service.latestTree(id))!,
      decision: 'approved',
      note: '',
    });
    const receipt = await review.integrate(id, decision);
    const path = join(s.original, 'a.txt');
    expect(readFileSync(path, 'utf8')).toBe('approved');
    expect.soft(statSync(path).mode & 0o777).toBe(0o755);
    expect((await review.revert(id, receipt.integrationId)).state).toBe('reverted');
    expect(statSync(path).mode & 0o777).toBe(0o755);
  } finally {
    await s.service.dispose();
    s.db.close();
  }
});

it('restores raw CRLF and force-added ignored files without changing the real index', async () => {
  const s = await setup(undefined, undefined, undefined, (root) => {
    writeFileSync(join(root, '.gitattributes'), '*.txt text eol=lf\n');
    writeFileSync(join(root, '.gitignore'), 'added.txt\n');
  });
  try {
    const id = 'session_1';
    const root = s.service.copyOf(id)!.worktree;
    const file = join(root, 'a.txt');
    const added = join(root, 'added.txt');
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
    writeFileSync(file, 'edited\r\n');
    writeFileSync(added, 'forced');
    git('add', '-f', 'added.txt');
    const point = await s.service.captureCheckpoint(id, {
      checkpointId: 'raw',
      label: 'Raw bytes',
    });
    const plan = () => s.service.planCheckpointRestore(id, point.checkpointId, point.manifestHash!);
    const restore = (operationId: string, expectedTree: string) =>
      s.service.restoreCheckpoint(id, {
        operationId,
        checkpointId: point.checkpointId,
        manifestHash: point.manifestHash,
        expectedTree,
      });
    writeFileSync(file, 'later\n');
    writeFileSync(added, 'changed');
    const preview = await plan();
    expect.soft(preview.files.map((f) => f.path)).toContain('added.txt');
    writeFileSync(file, 'later\r\n');
    await expect(restore('expired_preview', preview.expectedTree)).rejects.toMatchObject({
      code: 'REVISION_CONFLICT',
    });
    const result = await restore('current_preview', (await plan()).expectedTree);
    expect(result.state).toBe('applied');
    expect(git('show', result.from + ':a.txt')).toBe('later\r\n');
    expect(readFileSync(file, 'utf8')).toBe('edited\r\n');
    expect(readFileSync(added, 'utf8')).toBe('forced');
    expect(git('show', ':added.txt')).toBe('forced');
  } finally {
    await s.service.dispose();
    s.db.close();
  }
});
