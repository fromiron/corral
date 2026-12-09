import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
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
  FakeClock,
  Gate,
  linearCorral,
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
import { stdioProgram } from './fixtures/stdio-mcp.ts';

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
    "INSERT INTO work_sessions (id, project_id, corral_id, title, objective, pinned, revision, created_at, updated_at, archived_at, entries_json) VALUES ('session_1', 'default', NULL, 't', '', 0, 1, 'x', 'x', NULL, '[]')",
  ).run();
  db.prepare(
    `INSERT INTO runs (id, corral_id, definition_hash, snapshot_json, status, last_seq,
       projection_json, started_at, project_id, session_id)
     VALUES ('run_1', 'c', 'h', '{}', 'running', 0, '{}', 'x', 'default', 'session_1')`,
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
  });
  await service.bind('default', original);
  await service.configure('default', { trusted: true });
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
      title: 'a named role ask still waits when the repository content is trusted',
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
      if (ask) expect((await s.service.planCheck(s.input, cancel)).trusted).toBe(true);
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
      const definition = linearCorral(['reviewer']);
      definition.roles[0]!.harness = { profileId: profile.profileId, revision: profile.revision };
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
      const { runId, receipt } = await transport.startRun({
        schemaVersion: '0.1',
        commandId: 'reviewed_checks',
        sessionId: 'session_1',
        mode: 'mock',
        permissionMode: grant ? 'ask' : 'accept_checks',
        definition,
      });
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

  it('requires a new content review before a manual check can run a changed declaration', async () => {
    const spawned = vi.spyOn(ownedProcesses, 'spawnOwnedProcess');
    const s = await fixture();
    spawned.mockClear();
    try {
      const oldHash = s.review().diskHash!;
      const next = { ...check, argv: ['node', 'greeting.cjs', 'second'] };
      writeCheck(s.original, next);
      writeCheck(s.copy, next);
      expect(s.review()).toMatchObject({
        state: 'changed',
        items: [{ definition: next }],
        trustedItems: [{ definition: check }],
      });
      expect(() => s.shared.trust('default', s.original, oldHash)).toThrow(/changed/i);
      await expect(s.manual()).rejects.toMatchObject({ code: 'REPOSITORY_TRUST_REQUIRED' });
      expect(spawned).not.toHaveBeenCalled();
      s.accept();
      expect(await s.manual()).toMatchObject({
        verdict: 'pass',
        output: { text: expect.stringContaining('second') },
      });
    } finally {
      spawned.mockRestore();
      await s.service.dispose();
      s.db.close();
    }
  });

  it('a one-call approval cannot run a repository entry the agent edited after review', async () => {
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
        outcome: 'blocked',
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
      expect((await s.call('read_file', { path: 'greeting.cjs' })).text).toContain('edited');
    } finally {
      spawned.mockRestore();
      await s.service.dispose();
      s.db.close();
    }
  });

  it('counts content reviews for agent edits and branch changes at registered use', async () => {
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
      expect([await run(), await run()]).toEqual([1, 0]);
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
      expect([await run(), await run()]).toEqual([1, 0]);
    } finally {
      await s.service.dispose();
      s.db.close();
    }
  });

  it('records cancellation while a registered check waits for content review before spawn', async () => {
    const s = await fixture();
    const spawn = vi.spyOn(ownedProcesses, 'spawnOwnedProcess');
    const store = new SqliteRunStore(s.db);
    let result: ToolOutcome | undefined;
    try {
      const command = { ...check, argv: ['sh', '-c', 'sh "$1"', 'entry', 'hello.sh'] };
      writeCheck(s.original, command);
      writeCheck(s.copy, command);
      s.accept();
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
      const definition = linearCorral(['writer']);
      definition.roles[0]!.harness = { profileId: profile.profileId, revision: profile.revision };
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
      const started = await transport.startRun({
        schemaVersion: '0.1',
        commandId: 'cancel_waiting_check',
        sessionId: 'session_1',
        mode: 'mock',
        permissionMode: 'auto',
        definition,
      });
      if (!started.runId) throw new Error(started.receipt.error?.message);
      const runId = started.runId;
      await vi.waitFor(
        async () =>
          expect((await s.service.sessionReview('session_1')).pendingLaunches).toHaveLength(1),
        { timeout: 10_000 },
      );
      expect(
        coordinator.submit({
          schemaVersion: '0.1',
          commandId: 'cancel_review',
          runId,
          type: 'cancel',
          payload: { scope: { kind: 'run' }, reason: 'stop' },
        }).status,
      ).toBe('accepted');
      await waitForProjection(transport, runId, (p) => TERMINAL_RUN_STATUSES.has(p.status));
      const facts = store
        .readEvents(runId, 0)
        .filter((e) => 'toolCallId' in e.payload && e.payload.toolCallId === result?.toolCallId);
      expect(facts.filter((e) => e.type === 'tool.started')).toHaveLength(1);
      expect(facts.filter((e) => e.type === 'tool.authorized')).toHaveLength(0);
      expect(spawn).not.toHaveBeenCalled();
      expect(facts.filter((e) => e.type === 'tool.finished').map((e) => e.payload)).toMatchObject([
        { error: 'tool_cancelled', errorCode: 'TARGET_TERMINAL', resultRef: null },
      ]);
    } finally {
      spawn.mockRestore();
      await s.service.dispose();
      s.db.close();
    }
  });

  it('an ended agent attempt cannot accept or dispatch a late pending content review', async () => {
    const s = await fixture();
    try {
      const command = { ...check, argv: ['sh', '-c', 'sh "$1"', 'entry', 'hello.sh'] };
      writeCheck(s.original, command);
      writeCheck(s.copy, command);
      s.accept();
      const config = s.service.projectTools.latest('default')!;
      const input = {
        ...s.input,
        selection: { ...s.input.selection, hash: config.hash, revision: config.revision },
      };
      const owner = (n: number) =>
        s.db.prepare("UPDATE runs SET projection_json=? WHERE id='run_1'").run(
          JSON.stringify({
            executions: { exec_1: { status: 'active', attemptNo: n, taskId: 'task' } },
            tasks: { task: { activeExecutionId: 'exec_1' } },
          }),
        );
      owner(1);
      const controller = new AbortController();
      const planning = s.service.planCheck(input, {
        get aborted() {
          return controller.signal.aborted;
        },
        onCancel(f) {
          controller.signal.addEventListener('abort', f);
          return () => controller.signal.removeEventListener('abort', f);
        },
      });
      const outcome = planning.then(
        () => null,
        (e) => e,
      );
      try {
        const request = await vi.waitFor(async () => {
          const view = await s.service.sessionReview('session_1');
          expect(view.pendingLaunches?.length).toBe(1);
          return view;
        });
        owner(2);
        await expect(
          s.service.sessionReview('session_1', {
            expectedHash: request.diskHash!,
            reviewRef: request.pendingLaunches![0]!.reviewRef,
          }),
        ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
        expect(await outcome).toMatchObject({ code: 'REVISION_CONFLICT' });
        expect(s.service.verifications('session_1', null)).toHaveLength(0);
      } finally {
        controller.abort();
        await outcome;
      }
    } finally {
      await s.service.dispose();
      s.db.close();
    }
  });

  it('a reviewed working copy declaration runs its edited argv without changing the original registration', async () => {
    const s = await fixture();
    try {
      const changed = { ...check, argv: ['node', 'greeting.cjs', 'copy-only'] };
      writeCheck(s.copy, changed);
      await expect(s.manual()).rejects.toMatchObject({ code: 'REPOSITORY_TRUST_REQUIRED' });
      const reviewed = await s.service.sessionReview('session_1');
      await s.service.sessionReview('session_1', { expectedHash: reviewed.diskHash! });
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
      s.service.projectTools.setTrust(
        { projectId: 'default', kind: 'check', id: check.id, fingerprint: plan.fingerprint },
        true,
      );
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
      expect((await s.service.sessionReview('session_1')).pendingLaunches).toEqual([]);
    } finally {
      await s.service.dispose();
      s.db.close();
    }
  });
  it('a second native MCP connection in the same attempt needs a fresh one-shot review', async () => {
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
      const open = async () => {
        const prior = pids();
        const cancel = new AbortController();
        const ready = probeMcp({
          server,
          cwd: s.copy,
          leaseDirectory: temp(),
          signal: cancel.signal,
          authorization: (id) => mcp.authorization(input, id),
          dispatched: () => mcp.dispatched(input, server.id),
        });
        void ready.catch(() => {});
        try {
          const view = await vi.waitFor(
            async () => {
              const v = await s.service.sessionReview('session_1');
              expect(v.pendingLaunches).toHaveLength(1);
              return v;
            },
            { timeout: 30000 },
          );
          expect(pids()).toEqual(prior);
          const ref = view.pendingLaunches![0]!.reviewRef;
          await s.service.sessionReview('session_1', {
            expectedHash: view.diskHash!,
            reviewRef: ref,
          });
          expect(await ready).toMatchObject([{ name: tool }]);
          const after = pids();
          expect(after).toHaveLength(prior.length + 1);
          expect(prior).not.toContain(after.at(-1));
          expect((await mcp.checkTool(input, tool, {}))?.reviewRef).toBe(ref);
          return ref;
        } finally {
          s.service.cancelPendingContent({ runId: input.runId });
          cancel.abort();
          await ready.catch(() => {});
        }
      };
      const first = await open();
      expect(await open()).not.toBe(first);
    } finally {
      await s.service.dispose();
      s.db.close();
    }
  }, 90000);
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
      const definition = linearCorral(['editor']);
      Object.assign(definition.roles[0]!, {
        harness: harness.binding,
        allowedWorkTools: ['read_file', 'write_file'],
      });
      const start = coordinator.startRun({
        schemaVersion: '0.1',
        commandId: 'edit_deadline',
        sessionId: 'session_1',
        mode: 'mock',
        permissionMode: 'auto',
        definition,
      });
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
      const definition = linearCorral(['editor']);
      definition.roles[0]!.allowedWorkTools = ['read_file', 'delete_file'];
      const start = coordinator.startRun({
        schemaVersion: '0.1',
        commandId: 'delete',
        sessionId: 'session_1',
        mode: 'mock',
        permissionMode: 'auto',
        definition,
      });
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
          "INSERT INTO work_sessions (id,project_id,corral_id,title,objective,pinned,revision,created_at,updated_at,archived_at,entries_json) VALUES ('session_branch','default',NULL,'Branch','',0,1,'x','x',NULL,'[]')",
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
      expect((await s.service.pruneCheckpoints('session_1')).expired).toEqual(['checkpoint_gc1']);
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
  it('concurrent criteria pinning cannot replace the first immutable set', async () => {
    const s = await setup();
    const file = await s.call('read_file', { path: 'a.txt' });
    const results = await Promise.allSettled([
      s.service.pinCriteria('run_1', [{ path: 'a.txt', sha256: String(file.sha256) }]),
      s.service.pinCriteria('run_1', []),
    ]);
    expect(results.map((result) => result.status)).toEqual(['fulfilled', 'rejected']);
    await expect(s.call('write_file', { path: 'a.txt', text: 'changed' })).rejects.toThrow(
      /criteria/,
    );
    s.db.close();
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
        code: 'REPOSITORY_TRUST_REQUIRED',
      });
      const review = s.service.sharedConfig.status('default', s.original);
      s.service.sharedConfig.trust('default', s.original, review.diskHash!);
      const inspected = await s.service.inspectMcpServer('default', 'docs');
      await s.service.trustMcpServer('default', 'docs', inspected.fingerprint, true);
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
      await expect(s.service.runtimeMcp('run_1', selection)).rejects.toMatchObject({
        code: 'REPOSITORY_TRUST_REQUIRED',
      });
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
      await s.service.configure('default', { verifyCommands: [] });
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
          "INSERT INTO work_sessions (id, project_id, corral_id, title, objective, pinned, revision, created_at, updated_at, archived_at, entries_json) VALUES ('session_2', 'default', NULL, 't', '', 0, 1, 'x', 'x', NULL, '[]')",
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
  it('pins recipe criteria without lending read evidence and rejects changes or a new baseline', async () => {
    const s = await setup();
    try {
      const source = { sha256: createHash('sha256').update('one\n').digest('hex') };
      await s.service.pinCriteria('run_1', [{ path: 'a.txt', sha256: source.sha256 }]);
      expect(await s.service.validateCriteria('run_1')).toBe(true);
      await expect(s.call('write_file', { path: 'a.txt', text: 'weaker' })).rejects.toThrow(
        /criteria/,
      );
      await s.call('read_file', { path: 'a.txt' });
      for (const [name, args] of [
        ['write_file', { path: 'a.txt', text: 'weaker' }],
        ['delete_file', { path: 'a.txt' }],
        ['move_file', { from: 'a.txt', to: 'b.txt' }],
      ] as const)
        await expect(s.call(name, args)).rejects.toThrow(/criteria/);
      await expect(
        s.service.pinCriteria('run_1', [{ path: 'a.txt', sha256: 'a'.repeat(64) }]),
      ).rejects.toThrow(/criteria/);
      const root = s.service.copyOf('session_1')?.worktree;
      if (!root) throw new Error('no copy');
      writeFileSync(join(root, 'a.txt'), 'native mutation');
      expect(await s.service.validateCriteria('run_1')).toBe(false);
    } finally {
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
          argv: [process.execPath, 'server.mjs', mode],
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
  it('surfaces pending language-server proposals in the session inbox until reviewed', async () => {
    const s = await proposalSetup();
    const review = new ReviewService({ db: s.db, clock: new FakeClock(), files: s.service });
    const sessions = [{ sessionId: 'session_1', title: 'Proposal session', entries: [] }];
    expect(review.inbox(sessions, [])).toContainEqual({
      kind: 'lsp_proposal',
      sessionId: 'session_1',
      sessionTitle: 'Proposal session',
      runId: null,
      detail: '1',
    });
    s.service.dismissLspProposal('session_1', s.proposal.proposalId, s.proposal.hash);
    expect(review.inbox(sessions, []).some((item) => item.kind === 'lsp_proposal')).toBe(false);
    s.db.close();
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
        const definition = linearCorral(['writer']);
        definition.roles[0]!.harness = harness.binding;
        const start = coordinator.startRun({
          schemaVersion: '0.1',
          commandId: 'run_registered_check',
          sessionId: 'session_1',
          mode: 'mock',
          permissionMode: waitsForApproval ? 'accept_checks' : 'auto',
          definition,
        });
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
    'automatic checks enforce pinned selection, exact fingerprint approval, owner and stale-tree rejection (%s)',
    async (isolation) => {
      const { service, call, db } = await setup();
      await service.configure('default', {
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
      expect(plan.trusted).toBe(false);
      if (isolation) {
        const plain = await service.planCheck({ ...context, isolation: undefined }, cancellation);
        expect(plain.fingerprint).not.toBe(plan.fingerprint);
      }
      await expect(service.runCheck(context, plan, null, cancellation)).rejects.toThrow(
        /approval|trust/,
      );
      await expect(
        service.planCheck({ ...context, commandId: 'unknown' }, cancellation),
      ).rejects.toThrow(/selected|registered/);
      await expect(service.runCheck(context, plan, 'f'.repeat(64), cancellation)).rejects.toThrow(
        /approval|fingerprint/,
      );
      const grant = vi.fn();
      await expect(service.runCheck(context, plan, null, cancellation, grant)).rejects.toThrow(
        /approval|trust/,
      );
      expect(grant).not.toHaveBeenCalled();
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
      service.projectTools.setTrust(
        { projectId: 'default', kind: 'check', id: 'ok', fingerprint: plan.fingerprint },
        true,
      );
      const trusted = await service.planCheck(context, cancellation);
      expect(trusted.trusted).toBe(true);
      service.acquireRun(context.runId, 'session_1', true);
      await service.prepareRun(context.runId);
      const targetLease = service.ownedWorktree(context.runId);
      if (!targetLease) throw new Error('no worktree lease');
      expect(service.trustedCheckFingerprints(selection)).toContain(trusted.fingerprint);
      const runTrusted = (effectId: string) =>
        service.runCheck({ ...context, effectId, targetLease }, trusted, null, cancellation);
      expect(await runTrusted('trusted_effect')).toMatchObject({
        verdict: 'pass',
        tree: trusted.tree,
        configRevision: config.revision,
      });
      const { checks, lspServers } = config;
      service.configureProjectTools(selection.projectId, config.revision, { checks, lspServers });
      expect(await runTrusted('changed_revision')).toMatchObject({
        state: 'error',
        verdict: 'inconclusive',
        exitCode: null,
      });
      service.projectTools.setTrust(
        { projectId: 'default', kind: 'check', id: 'ok', fingerprint: plan.fingerprint },
        false,
      );
      await expect(service.runCheck(context, trusted, null, cancellation)).rejects.toThrow(
        /trust|approval/,
      );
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
    await service.configure('default', { verifyCommands: [check] });
    const store = new SqliteProjectToolStore(db, new FakeClock());
    const first = store.latest('default');
    expect(first).toMatchObject({ checks: [check] });
    await service.configure('default', { verifyCommands: [] });
    expect(store.latest('default')?.revision).toBe((first?.revision ?? 0) + 1);
    expect(store.get('default', first?.revision ?? 0)?.checks).toEqual([check]);
    db.prepare('UPDATE workspace_bindings SET verify_json = ?').run(JSON.stringify([check]));
    expect((await service.view('default'))?.verifyCommands).toEqual([]);
    await expect(
      service.configure('default', { verifyCommands: [{ ...check, argv: [] }] }),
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
  it('Pi edit and write use the same read evidence and recorded atomic write path', async () => {
    const { call, db } = await setup();
    await call('read_file', { path: 'a.txt' });
    const edit = await call('edit', { path: 'a.txt', edits: [{ oldText: 'one', newText: 'two' }] });
    expect(edit).toMatchObject({
      path: 'a.txt',
      piResult: {
        content: [{ type: 'text', text: 'Successfully replaced 1 block(s) in a.txt.' }],
        details: { firstChangedLine: 1 },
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
  it('[DW-05] browsing stays inside its project or session and does not grant an agent a read', async () => {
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
    const { db, service, call, original } = await setup();
    const { ReviewService } = await import('../src/files/review.ts');
    const review = new ReviewService({ db, clock: new FakeClock(), files: service });
    await call('read_file', { path: 'a.txt' });
    await call('write_file', { path: 'a.txt', text: 'two\n' });
    await call('write_file', { path: 'b.txt', text: 'bee\n' });
    await call('write_file', { path: 'c.txt', text: 'sea\n' });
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
    review.recordBatch('session_1', {
      commentIds: [comment.commentId],
      intent: 'next',
      runId: 'run_2',
      executionId: null,
      text: 'x',
      sent: true,
      detail: null,
    });
    expect(review.comments('session_1')[0]?.state).toBe('submitted');

    // c.txt already exists in the folder with other content: a conflict, never overwritten.
    writeFileSync(join(original, 'c.txt'), 'mine\n');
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
    });
    const applied = await review.integrate('session_1', decisionId);
    expect(applied.state).toBe('partial');
    const { readFileSync } = await import('node:fs');
    expect(readFileSync(join(original, 'a.txt'), 'utf8')).toBe('two\n');
    expect(readFileSync(join(original, 'b.txt'), 'utf8')).toBe('bee\n');
    expect(readFileSync(join(original, 'c.txt'), 'utf8')).toBe('mine\n');

    // A person edits b.txt afterwards: reverting leaves it, and undoes a.txt.
    writeFileSync(join(original, 'b.txt'), 'edited\n');
    const reverted = await review.revert('session_1', applied.integrationId);
    expect(Object.fromEntries(reverted.files.map((f) => [f.path, f.outcome]))).toEqual({
      'a.txt': 'reverted',
      'b.txt': 'revert_conflict',
      'c.txt': 'conflict',
    });
    expect(readFileSync(join(original, 'a.txt'), 'utf8')).toBe('one\n');
    expect(readFileSync(join(original, 'b.txt'), 'utf8')).toBe('edited\n');

    // Decisions go stale when the copy changes; unreviewed writes show in the inbox.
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
    const inbox = review.inbox(
      [{ sessionId: 'session_1', title: 't', entries: [{ state: 'queued', text: 'next' }] }],
      [{ runId: 'run_1', status: 'awaiting_user', sessionId: 'session_1' }],
    );
    expect(inbox.map((i) => i.kind).sort()).toEqual([
      'decision',
      'integration',
      'queued',
      'unreviewed',
    ]);
    db.prepare(
      "UPDATE runs SET projection_json = json_object('statusReason','review_recipe:attempt_limit') WHERE id = 'run_1'",
    ).run();
    expect(
      review.inbox(
        [{ sessionId: 'session_1', title: 't', entries: [] }],
        [{ runId: 'run_1', status: 'failed', sessionId: 'session_1' }],
      ),
    ).toContainEqual({
      kind: 'recipe_stopped',
      sessionId: 'session_1',
      sessionTitle: 't',
      runId: 'run_1',
      detail: 'attempt_limit',
    });
    expect(
      review
        .inbox(
          [{ sessionId: 'session_1', title: 't', entries: [] }],
          [
            { runId: 'newer', status: 'succeeded', sessionId: 'session_1' },
            { runId: 'run_1', status: 'failed', sessionId: 'session_1' },
          ],
        )
        .some((item) => item.kind === 'recipe_stopped'),
    ).toBe(false);
  });
});

describe('change review evidence', () => {
  it('credits Corral only for files still as its last write left them', async () => {
    const { service, call } = await setup();
    try {
      await call('read_file', { path: 'a.txt' });
      await call('write_file', { path: 'a.txt', text: 'agent\n' });
      await call('write_file', { path: 'b.txt', text: 'agent bee\n' });
      await call('write_file', { path: 'c.txt', text: 'agent sea\n' });
      await call('read_file', { path: 'c.txt' });
      await call('delete_file', { path: 'c.txt' });
      const root = service.copyOf('session_1')?.worktree as string;
      // A person (or a task) edits one of the agent's files and adds one of their own.
      writeFileSync(join(root, 'b.txt'), 'agent bee\nand a person\n');
      writeFileSync(join(root, 'd.txt'), 'person\n');
      const changes = await service.changes('session_1', { kind: 'session' }, () => false);
      const provenance = Object.fromEntries(changes.files.map((f) => [f.path, f.provenance]));
      expect(provenance).toEqual({
        'a.txt': 'managed_agent',
        'b.txt': 'mixed',
        'd.txt': 'external_observed',
      });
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
      await service.configure('default', { verifyCommands: [check] });
      await service.waitVerification(await service.verify('session_1', 'default', 'quick'));
      const read = async () =>
        service.verifications('session_1', await service.currentTree('session_1'))[0];
      expect(await read()).toMatchObject({ stale: false, configChanged: false });
      await service.configure('default', { verifyCommands: [check, other] });
      expect(await read()).toMatchObject({ stale: false, configChanged: false });
      await service.configure('default', {
        verifyCommands: [{ ...check, argv: [process.execPath, '-v'] }, other],
      });
      expect(await read()).toMatchObject({ stale: false, configChanged: true });
      await service.configure('default', { verifyCommands: [other] });
      expect(await read()).toMatchObject({ stale: false, configChanged: true });
    } finally {
      await service.dispose();
    }
  });
});

describe('working copy lifecycle', () => {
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
        `INSERT INTO runs (id, corral_id, definition_hash, snapshot_json, status, last_seq,
           projection_json, started_at, project_id, session_id)
         VALUES ('run_2', 'c', 'h', '{}', 'running', 0, '{}', 'x', 'default', 'session_1')`,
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
      await s.service.removeWorktree('session_1');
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
