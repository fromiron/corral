import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  HarnessApi,
  ProjectAutomationApi,
  RestCorralRepository,
  WorkspacesApi,
  WorktreeCleanupApi,
} from '@corral/client';
import {
  type RegisteredCheck,
  type ReviewPrOrigin,
  TERMINAL_RUN_STATUSES,
  type ToolOutcome,
} from '@corral/contracts';
import { openDatabase, SqliteRunStore } from '@corral/storage-sqlite';
import { agentConfig, Gate, runRequest, ScriptedAgentAdapter } from '@corral/testkit';
import { afterEach, expect, it, vi } from 'vitest';
import * as git from '../src/files/git.ts';
import { WorkspaceService } from '../src/files/service.ts';
import { startCorralServer } from '../src/index.ts';
import * as preflight from '../src/preview/preflight.ts';
import * as owned from '../src/processes/owned-process.ts';
import * as shells from '../src/processes/shells.ts';
import * as browser from '../src/proof-brief/browser.ts';
import type { GhResult, GhRunner } from '../src/pull-requests/gh.ts';
import { ProjectPullRequests } from '../src/pull-requests/project-list.ts';
import { FAKE_PROFILES, fakeOpenAI } from '../src/testing.ts';
import { checkVersion } from './fixtures/workspace-checks.ts';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0)) await close();
});

async function fixture(
  shallow = false,
  list?: GhRunner,
  script?: ConstructorParameters<typeof ScriptedAgentAdapter>[0]['script'],
  headChecks: RegisteredCheck[] = [],
) {
  const root = mkdtempSync(join(tmpdir(), 'corral-review-'));
  const original = join(root, 'original');
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@e', ...args], {
      cwd: original,
      encoding: 'utf8',
    }).trim();
  mkdirSync(original);
  git('init', '-q', '-b', 'main');
  writeFileSync(join(original, 'base'), 'base');
  git('add', '.');
  git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  git('switch', '-qc', 'topic');
  mkdirSync(join(original, '.corral'));
  writeFileSync(join(original, '.corral', 'checks.json'), JSON.stringify(headChecks));
  writeFileSync(join(original, 'a'), 'a');
  writeFileSync(join(original, 'b'), 'b');
  git('add', '.');
  git('commit', '-qm', 'topic');
  const head = git('rev-parse', 'HEAD');
  git('update-ref', 'refs/pull/7/head', head);
  git('switch', '-q', 'main');
  git('remote', 'add', 'origin', 'https://github.com/acme/widgets.git');
  git('config', `url.file://${original}.insteadOf`, 'https://github.com/acme/widgets.git');
  let linked = original;
  if (shallow) {
    git('commit', '--allow-empty', '-qm', 'main advance');
    linked = join(root, 'shallow');
    git('clone', '--depth=1', '--branch', 'main', '--quiet', 'file://' + original, linked);
    git('-C', linked, 'remote', 'set-url', 'origin', 'https://github.com/acme/widgets.git');
    git(
      '-C',
      linked,
      'config',
      `url.file://${original}.insteadOf`,
      'https://github.com/acme/widgets.git',
    );
  }
  mkdirSync(join(linked, '.git', 'info'), { recursive: true });
  writeFileSync(join(linked, '.git', 'info', 'exclude'), 'setup-ran\n');
  const pr = {
    number: 7,
    url: 'https://github.com/acme/widgets/pull/7',
    title: 'Review',
    state: 'OPEN',
    isDraft: false,
    headRefName: 'topic',
    baseRefName: 'main',
    headRefOid: head,
    baseRefOid: git('rev-parse', 'main'),
    headRepositoryOwner: { login: 'Acme' },
    headRepository: { name: 'Widgets' },
  };
  const calls: string[][] = [];
  const token = 'pr-review-fixture-0123456789abcdef';
  const workspace = join(root, 'workspace');
  const beforeObservation = vi.fn(async () => {});
  const viewFailure = vi.fn((): GhResult | undefined => undefined);
  const viewer = vi.fn((): GhResult => ({ code: 0, stdout: '101' }));
  const agents = new ScriptedAgentAdapter({ turns: 1, ...(script ? { script } : {}) });
  const fake = script ? fakeOpenAI({ configDir: join(root, 'config'), codexLogin: {} }) : null;
  const server = await startCorralServer({
    workspace,
    worktreeRoot: join(root, 'copies'),
    bootstrapToken: token,
    agents,
    ...(fake
      ? { live: { ...fake.live, agents: () => agents, defaultProfiles: async () => FAKE_PROFILES } }
      : {}),
    port: 0,
    reviewGuideModel: async () =>
      JSON.stringify({
        stops: [
          {
            title: 'Review a',
            rationale: 'Inspect the added file',
            filePath: 'a',
            startLine: 1,
            endLine: 1,
          },
        ],
      }),
    gh: async (args) => {
      await beforeObservation();
      calls.push(args);
      if (args[0] === 'api' && args[1] === 'user') return viewer();
      if (list && (args[1] === 'list' || args[1] === 'graphql')) return list(args);
      const failure = args[1] === 'view' && viewFailure();
      if (failure) return failure;
      return { code: 0, stdout: JSON.stringify(pr) };
    },
  });
  const db = openDatabase(join(workspace, '.corral-state', 'corral.db'));
  cleanup.push(async () => {
    db.close();
    await server.close();
    rmSync(root, { recursive: true, force: true });
  });
  const login = await fetch(server.url + '/api/v1/session', {
    method: 'POST',
    headers: { origin: server.url, 'content-type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  const call: typeof fetch = (url, init = {}) => {
    const headers = new Headers(init.headers);
    headers.set('origin', server.url);
    headers.set('cookie', (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '');
    headers.set('x-corral-csrf', login.headers.get('x-corral-csrf') ?? '');
    return fetch(url, { ...init, headers });
  };
  const options = { baseUrl: server.url, fetch: call };
  const api = new WorkspacesApi(options);
  const automation = new ProjectAutomationApi(options);
  const sessions = new RestCorralRepository(options);
  const bind = vi.spyOn(WorkspaceService.prototype, 'bind');
  await api.bind('default', linked);
  const files = bind.mock.contexts[0];
  assert(files instanceof WorkspaceService);
  bind.mockRestore();
  await api.configure('default', { setupCommand: 'touch setup-ran', setupRevision: 0 });
  const previewEvents = (id: string, signal: AbortSignal) =>
    call(`${server.url}/api/v1/sessions/${id}/previews/events`, { signal });
  const request = async (path: string, body?: unknown) => {
    const response = await call(
      server.url + '/api/v1/' + path,
      body === undefined
        ? {}
        : {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          },
    );
    return { status: response.status, body: await response.json() };
  };
  const settled = (id: string) =>
    vi.waitFor(
      async () => {
        const state = (await api.worktree(id))?.setup?.state;
        expect(state).not.toBe('running');
      },
      { timeout: 10_000 },
    );
  const create = async (commandId = 'review_1', number = 7) => {
    const created = await request('projects/default/pr-review-sessions', { number, commandId });
    if (created.body.session) await settled(created.body.session.sessionId);
    return created;
  };
  return {
    call,
    server,
    files,
    previewEvents,
    beforeObservation,
    viewFailure,
    viewer,
    git,
    api,
    automation,
    sessions,
    create,
    request,
    db,
    root,
    head,
    base,
    pr,
    calls,
    original,
    linked,
  };
}

it('discards review observations on account changes and sign-out', async () => {
  const f = await fixture();
  const id = (await f.create()).body.session.sessionId;
  expect(await f.api.pullRequest(id, true)).toMatchObject({ pr: { title: 'Review' } });
  f.viewer.mockReturnValue({ code: 0, stdout: '202' });
  f.pr.title = 'New account';
  expect(await f.api.pullRequest(id, false)).toMatchObject({ pr: { title: 'New account' } });
  f.viewer.mockReturnValue({ code: 4, stdout: '' });
  expect(await f.api.pullRequest(id, true)).toMatchObject({ kind: 'gh_signed_out' });
  expect(await f.api.pullRequest(id, false)).toMatchObject({ kind: 'gh_signed_out' });
  f.viewer.mockReturnValue({ code: 0, stdout: '202' });
  f.pr.title = 'Signed back in';
  expect(await f.api.pullRequest(id, false)).toMatchObject({ pr: { title: 'Signed back in' } });
});

it('rejects a fork before reserving a worktree', async () => {
  const f = await fixture();
  f.pr.headRepositoryOwner.login = 'other';
  expect((await f.create()).body).toMatchObject({ error: { code: 'CAPABILITY_DENIED' } });
  expect(f.git('worktree', 'list', '--porcelain').match(/^worktree /gm)).toHaveLength(1);
});

function writeChecks(directory: string, checks: RegisteredCheck[]) {
  mkdirSync(join(directory, '.corral'), { recursive: true });
  writeFileSync(join(directory, '.corral', 'checks.json'), JSON.stringify(checks));
}

const sourceCheck: RegisteredCheck = {
  id: 'label',
  name: 'Label',
  argv: ['git', '-c', 'corral.label=original', 'config', 'corral.label'],
  timeoutMs: 10000,
};

it('saves personal checks and setup in one workspace request on a newly linked folder', async () => {
  const f = await fixture();
  const binding = (await f.api.binding('default'))!;
  const change = {
    ...checkVersion(binding),
    verifyCommands: [sourceCheck],
    setupCommand: 'printf ready',
    setupRevision: binding.setupRevision,
  };
  await expect(
    f.api.configure('default', { ...change, setupRevision: binding.setupRevision + 1 }),
  ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
  expect(await f.api.binding('default')).toMatchObject({ verifyCommands: [] });
  expect(await f.api.configure('default', change)).toMatchObject({
    verifyCommands: [sourceCheck],
    setupCommand: change.setupCommand,
  });
  expect(await f.automation.sharedConfig('default')).toMatchObject({
    state: 'absent',
    trustedHash: null,
  });
  const created = await f.sessions.createSession({
    projectId: 'default',
    title: 'Local registration',
  });
  assert(created.ok);
  const id = created.session.sessionId;
  await f.api.createWorktree(id);
  const setup = await vi.waitFor(async () => {
    const operation = (await f.api.worktree(id))?.setup;
    expect(operation?.state).toBe('succeeded');
    return f.api.setup(id, operation!.operationId);
  });
  expect(setup).toMatchObject({
    executionTrust: { source: 'personal', launchedCommand: change.setupCommand },
  });
  const check = await f.api.verify(id, sourceCheck.id);
  expect((await f.files.waitVerification(check.verificationId)).output.text.trim()).toBe(
    'original',
  );
});

it.each(['setup', 'mcp'] as const)(
  'accepts the shown repository entry while saving a personal %s registration',
  async (kind) => {
    const f = await fixture();
    writeFileSync(join(f.original, 'entry.cjs'), 'console.log(1);\n');
    const draft = {
      name: 'Entry',
      enabled: true,
      transport: 'stdio' as const,
      argv: ['node', 'entry.cjs'],
      timeoutMs: 5000,
      exposure: 'direct' as const,
    };
    const candidate =
      kind === 'setup'
        ? { kind, command: 'node entry.cjs' }
        : { kind, operationId: 'entry_mcp', draft };
    const view = await f.automation.previewSharedRegistration('default', candidate);
    expect(Object.values(view.entries ?? {})[0]?.inputs['entry.cjs']?.hash).toMatch(
      /^[a-f0-9]{64}$/,
    );
    const save = (expectedHash: string) =>
      kind === 'setup'
        ? f.api.configure('default', {
            setupRevision: 1,
            setupCommand: 'node entry.cjs',
            expectedHash,
          })
        : f
            .request('harness/projects/default/mcp', {
              expectedRevision: 0,
              operationId: 'entry_mcp',
              draft,
              expectedHash,
            })
            .then((r) => {
              if (r.status !== 200) throw new Error(r.body.error.code);
              return r.body;
            });
    writeFileSync(join(f.original, 'entry.cjs'), 'console.log(2);\n');
    await expect(save(view.diskHash!)).rejects.toThrow();
    const fresh = await f.automation.previewSharedRegistration('default', candidate);
    await save(fresh.diskHash!);
    expect((await f.automation.sharedConfig('default')).state).toBe('trusted');
  },
);

it('rejects a digest from another project even when both folders contain identical commands', async () => {
  const f = await fixture();
  const other = await f.sessions.createProject({ name: 'Second project' });
  assert(other.ok);
  const second = join(f.root, 'second');
  f.git('init', '-q', second);
  for (const dir of [f.original, second]) writeChecks(dir, [sourceCheck]);
  await f.api.bind(other.project.projectId, second);
  const first = await f.automation.sharedConfig('default');
  await f.automation.trustSharedConfig('default', first.diskHash!);
  const otherId = other.project.projectId;
  expect(await f.automation.sharedConfig(otherId)).toMatchObject({
    state: 'untrusted',
    trustedItems: [],
  });
  await expect(f.automation.trustSharedConfig(otherId, first.diskHash!)).rejects.toMatchObject({
    status: 409,
    code: 'REVISION_CONFLICT',
  });
  const own = await f.automation.sharedConfig(otherId);
  expect(await f.automation.trustSharedConfig(otherId, own.diskHash!)).toMatchObject({
    state: 'trusted',
  });
});

it('keeps approval of a changed worktree entry out of a sibling with the same bytes', {
  timeout: 30000,
}, async () => {
  const f = await fixture();
  await f.api.configure('default', { setupCommand: null, setupRevision: 1 });
  const check = { ...sourceCheck, argv: ['node', 'entry.cjs'] };
  writeChecks(f.original, [check]);
  writeFileSync(join(f.original, 'entry.cjs'), "console.log('original');\n");
  f.git('add', '-f', '.corral/checks.json', 'entry.cjs');
  f.git('commit', '-qm', 'check');
  const original = await f.automation.sharedConfig('default');
  await f.automation.trustSharedConfig('default', original.diskHash!);
  const copy = async (title: string) => {
    const created = await f.sessions.createSession({ projectId: 'default', title });
    assert(created.ok);
    const id = created.session.sessionId;
    await f.api.createWorktree(id);
    writeFileSync(
      join(f.files.copyOf(id)!.worktree, 'entry.cjs'),
      "console.log('changed copy');\n",
    );
    return id;
  };
  const first = await copy('First');
  const sibling = await copy('Sibling');
  const view = await f.automation.reviewSharedConfig(first);
  await f.automation.trustReviewSharedConfig(first, view.diskHash!);
  const { verificationId } = await f.api.verify(first, check.id);
  expect((await f.files.waitVerification(verificationId)).output.text.trim()).toBe('changed copy');
  const unasked = await f.api.verify(sibling, check.id);
  expect((await f.files.waitVerification(unasked.verificationId)).output.text.trim()).toBe(
    'changed copy',
  );
  expect((await f.automation.reviewSharedConfig(sibling)).trustedHash).not.toBe(view.diskHash);
  await expect(f.automation.trustReviewSharedConfig(sibling, view.diskHash!)).rejects.toMatchObject(
    {
      code: 'REVISION_CONFLICT',
    },
  );
  expect((await f.automation.sharedConfig('default')).trustedHash).toBe(original.diskHash);
});

it('runs the PR head command for a colliding project check ID without asking and keeps PR approval separate', async () => {
  const prCheck = {
    ...sourceCheck,
    argv: ['git', '-c', 'corral.label=review head', 'config', 'corral.label'],
  };
  const f = await fixture(false, undefined, undefined, [prCheck]);
  writeChecks(f.original, [sourceCheck]);
  const root = await f.automation.sharedConfig('default');
  await f.automation.trustSharedConfig('default', root.diskHash!);
  const id = (await f.create()).body.session.sessionId;
  const pr = await f.automation.reviewSharedConfig(id);
  expect(pr).toMatchObject({ state: 'untrusted', items: [{ definition: prCheck }] });
  const unasked = await f.api.verify(id, sourceCheck.id);
  expect((await f.files.waitVerification(unasked.verificationId)).output.text.trim()).toBe(
    'review head',
  );
  await expect(f.automation.trustReviewSharedConfig(id, root.diskHash!)).rejects.toMatchObject({
    code: 'REVISION_CONFLICT',
  });
  await f.automation.trustReviewSharedConfig(id, pr.diskHash!);
  const { verificationId } = await f.api.verify(id, sourceCheck.id);
  const report = await f.files.waitVerification(verificationId);
  expect(report.output.text.trim()).toBe('review head');
  expect((await f.automation.sharedConfig('default')).trustedItems).toMatchObject([
    { definition: sourceCheck },
  ]);
});

it.each(['pr-only', 'collision'])(
  'agent selection and dispatch use the reviewed %s check',
  async (kind) => {
    const prCheck = {
      ...sourceCheck,
      id: kind,
      argv: ['git', '-c', 'corral.label=head entry', 'config', 'corral.label'],
    };
    const outcomes: ToolOutcome[] = [];
    const f = await fixture(
      false,
      undefined,
      async (input, host) => {
        await host.reportHarness!({
          ok: true,
          snapshotHash: input.harness!.snapshotHash,
          tools: input.harness!.tools,
          diagnostics: [],
        });
        outcomes.push(await host.invokeTool({ name: 'run_check', args: { commandId: kind } }));
        return { outcome: 'cancelled' };
      },
      [prCheck],
    );
    if (kind === 'collision')
      await f.api.configure('default', {
        ...checkVersion(await f.api.binding('default')),
        verifyCommands: [{ ...sourceCheck, id: kind }],
      });
    const id = (await f.create()).body.session.sessionId;
    const config = await f.automation.reviewSharedConfig(id);
    await f.automation.trustReviewSharedConfig(id, config.diskHash!);
    const profile = await f.call(f.server.url + '/api/v1/harness/profiles/pr_check', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        expectedRevision: 0,
        profile: {
          name: 'Review checks',
          policy: 'trusted-native',
          allowedTools: ['run_check'],
          resources: [],
          startupCommands: [],
          checkIds: [kind],
        },
      }),
    });
    expect(profile.ok).toBe(true);
    const { runId, receipt } = f.server.coordinator.startRun(
      runRequest({
        commandId: 'review_checked',
        mode: 'live',
        sessionId: id,
        main: agentConfig({ harness: { profileId: 'pr_check', revision: 1 } }),
      }),
    );
    if (!runId) throw new Error(receipt.error?.message);
    await vi.waitFor(() => expect(outcomes).toHaveLength(1), { timeout: 30000 });
    expect(outcomes).toMatchObject([
      { ok: true, result: { verdict: 'pass', output: { text: 'head entry\n' } } },
    ]);
    const scope = f.files.sharedConfig.sessionScope(id);
    const decision = f.files.sharedConfig.decisions.active(scope.key)!;
    const events = new SqliteRunStore(f.db)
      .readEvents(runId, 0)
      .filter((e) => e.type === 'tool.authorized');
    expect(events).toMatchObject([
      {
        payload: {
          target: {
            tool: 'run_check',
            kind: 'project_tool',
            id: expect.stringMatching(/^target_[a-f0-9]{64}$/),
          },
          basis: { kind: 'trust' },
          contentEvidence: {
            source: 'repository',
            digest: config.entries!['check:' + kind]!.digest,
            reviewRef: decision.ref,
          },
        },
      },
    ]);
    expect(f.files.sharedConfig.decisions.records({ runId })).toMatchObject([
      {
        executionTrust: {
          reviewedCommand: prCheck.argv,
          launchedCommand: prCheck.argv,
          reviewRef: decision.ref,
        },
      },
    ]);
    await vi.waitFor(
      () =>
        expect(
          TERMINAL_RUN_STATUSES.has(f.server.coordinator.getSnapshot(runId).projection.status),
        ).toBe(true),
      { timeout: 30000 },
    );
    const owned = outcomes[0];
    assert(owned?.ok);
    const observed = await f.files.runEndEvidence.readRunEndEvidence({ sessionId: id, runId });
    expect(observed.checks).toMatchObject([
      {
        verificationId: owned.result.verificationId,
        tree: observed.endTree,
        verdict: 'pass',
        copyGeneration: 1,
      },
    ]);
    const manual = await f.api.verify(id, kind);
    expect((await f.files.waitVerification(manual.verificationId)).output.text.trim()).toBe(
      'head entry',
    );
    assert(f.api.runResultBundle);
    const visible = await f.api.runResultBundle(id, runId);
    expect(visible.checks).toMatchObject([
      {
        verificationId: owned.result.verificationId,
        matchesFinalTree: true,
        qualifiesForRunEnd: true,
      },
      { verificationId: manual.verificationId, matchesFinalTree: true, qualifiesForRunEnd: false },
    ]);
  },
);

it('relates a foreground tool invocation to the sealed PR review without registering a check', async () => {
  const f = await fixture(false, undefined, async (input, host) => {
    assert(host.reportHarness && input.harness);
    await host.reportHarness({
      ok: true,
      snapshotHash: input.harness.snapshotHash,
      tools: input.harness.tools,
      diagnostics: [],
    });
    const outcome = await host.invokeTool({
      name: 'run_command',
      args: { command: 'node --test' },
    });
    if (!outcome.ok) throw new Error(outcome.error.message);
    return { outcome: 'cancelled' };
  });
  const sessionId = (await f.create()).body.session.sessionId;
  const harness = new HarnessApi({ baseUrl: f.server.url, fetch: f.call });
  await harness.save('review_command', 0, {
    name: 'Review command',
    policy: 'trusted-native',
    allowedTools: ['run_command'],
    resources: [],
    startupCommands: [],
  });
  const { runId, receipt } = f.server.coordinator.startRun(
    runRequest({
      commandId: 'review_test',
      mode: 'live',
      sessionId,
      main: agentConfig({
        allowedWorkTools: ['run_command'],
        harness: { profileId: 'review_command', revision: 1 },
      }),
    }),
  );
  if (!runId) throw new Error(receipt.error?.message);
  await vi.waitFor(
    () =>
      expect(
        TERMINAL_RUN_STATUSES.has(f.server.coordinator.getSnapshot(runId).projection.status),
      ).toBe(true),
    { timeout: 10000 },
  );
  assert(f.api.runResultBundle);
  expect(await f.api.runResultBundle(sessionId, runId)).toMatchObject({
    source: 'pr_review',
    checks: [],
    observedCommands: [
      { display: 'node --test', exitCode: 0, changedDuring: false, differsFromEnd: false },
    ],
  });
});

it('a message branch runs a project-trusted check without its own review', async () => {
  const f = await fixture(false, undefined, undefined, [sourceCheck]);
  await f.api.configure('default', { setupCommand: null, setupRevision: 1 });
  writeChecks(f.original, [sourceCheck]);
  f.git('add', '-f', '.corral/checks.json');
  f.git('commit', '-qm', 'checked project input');
  const project = await f.automation.sharedConfig('default');
  await f.automation.trustSharedConfig('default', project.diskHash!);
  const made = await f.sessions.createSession({ projectId: 'default', title: 'Message origin' });
  assert(made.ok);
  const parent = made.session.sessionId;
  await f.api.createWorktree(parent);
  const allowed = await f.api.verify(parent, sourceCheck.id);
  expect((await f.files.waitVerification(allowed.verificationId)).verdict).toBe('pass');
  const source = f.server.coordinator.startRun(
    runRequest({
      commandId: 'normal_source',
      mode: 'mock',
      sessionId: parent,
    }),
  );
  assert(source.runId);
  await vi.waitFor(
    () =>
      expect(f.server.coordinator.getSnapshot(source.runId!).projection.status).toBe('succeeded'),
    { timeout: 10000 },
  );
  const opened = await f.request('sessions/' + parent + '/branch-drafts', {
    commandId: 'from_work',
    anchor: { kind: 'request', runId: source.runId },
  });
  expect(opened.status).toBe(201);
  const child = opened.body.sessionId;
  const verified = await f.api.verify(child, sourceCheck.id);
  expect((await f.files.waitVerification(verified.verificationId)).verdict).toBe('pass');
});

it('a message branch of a reviewed PR has its own content decision after its parent is deleted, and a person check runs there', async () => {
  const f = await fixture(false, undefined, undefined, [sourceCheck]);
  const parent = (await f.create()).body.session.sessionId;
  const review = await f.automation.reviewSharedConfig(parent);
  await f.automation.trustReviewSharedConfig(parent, review.diskHash!);
  const source = f.server.coordinator.startRun(
    runRequest({
      commandId: 'message_source',
      mode: 'mock',
      sessionId: parent,
    }),
  );
  assert(source.runId);
  await vi.waitFor(
    () =>
      expect(f.server.coordinator.getSnapshot(source.runId!).projection.status).toBe('succeeded'),
    { timeout: 10000 },
  );
  const opened = await f.request('sessions/' + parent + '/branch-drafts', {
    commandId: 'from_review',
    anchor: { kind: 'request', runId: source.runId },
  });
  expect(opened.status).toBe(201);
  const child = opened.body.sessionId;
  expect((await f.request(`sessions/${child}/permission-mode`)).body.effective).toEqual({
    mode: 'auto',
    source: 'builtin',
  });
  const before = await f.request('sessions/' + parent + '/deletion');
  await f.sessions.deleteSession(parent, {
    expectedRevision: before.body.revision,
    copyGeneration: 1,
  });
  expect((await f.request(`sessions/${child}/permission-mode`)).body.effective).toEqual({
    mode: 'auto',
    source: 'builtin',
  });
  expect(await f.automation.reviewSharedConfig(child)).toMatchObject({
    state: 'untrusted',
    items: [{ definition: sourceCheck }],
  });
  const unasked = await f.api.verify(child, sourceCheck.id);
  expect((await f.files.waitVerification(unasked.verificationId)).verdict).toBe('pass');
});

it('opens and replays PR drafts and descendants with zero Git filter invocations after deleting the review parent', async () => {
  const f = await fixture();
  const home = join(f.root, 'trace-home');
  mkdirSync(home);
  const trace = join(home, 'git-events');
  writeFileSync(join(home, '.gitconfig'), '[trace2]\n eventTarget = ' + trace + '\n');
  const bytes = (path: string) => readFileSync(path, 'utf8');
  const folder = (id: string) =>
    f.db
      .prepare('SELECT worktree_path FROM session_worktrees WHERE session_id=?')
      .pluck()
      .get(id) as string;
  f.git('switch', '-q', 'topic');
  writeFileSync(join(f.original, '.gitattributes'), 'a filter=roundtrip\nb filter=protocol\n');
  f.git('add', '.gitattributes');
  f.git('commit', '-qm', 'attributes fixture');
  f.pr.headRefOid = f.git('rev-parse', 'HEAD');
  f.git('update-ref', 'refs/pull/7/head', f.pr.headRefOid);
  f.git('switch', '-q', 'main');
  for (const [driver, kind] of [
    ['roundtrip', 'clean'],
    ['roundtrip', 'smudge'],
    ['protocol', 'process'],
  ]) {
    f.git('config', 'filter.' + driver + '.' + kind, 'corral-fixture-missing-' + kind);
    f.git('config', 'filter.' + driver + '.required', 'true');
  }
  vi.stubEnv('HOME', home);
  try {
    const parent = (await f.create()).body.session.sessionId;
    const run = f.server.coordinator.startRun(
      runRequest({
        commandId: 'filter_anchor',
        sessionId: parent,
        mode: 'mock',
      }),
    ).runId;
    assert(run);
    const turn = await vi.waitFor(
      () => {
        const t = f.server.coordinator.getConversationTurn(run);
        expect(t?.artifactVersionId).toBeTruthy();
        return t!;
      },
      { timeout: 10000 },
    );
    const anchor = { kind: 'answer', runId: run, artifactVersionId: turn.artifactVersionId };
    const branch = (id: string, key: string) =>
      f.request('sessions/' + id + '/branch-drafts', { anchor, commandId: key });
    writeFileSync(join(folder(parent), 'a'), 'review selection');
    writeFileSync(join(folder(parent), 'b'), 'protocol selection');
    const opened = await branch(parent, 'review_selection');
    expect(opened.status).toBe(201);
    const child = opened.body.sessionId;
    expect(bytes(join(folder(child), 'a'))).toBe('review selection');
    expect(bytes(join(folder(child), 'b'))).toBe('protocol selection');
    const deletion = await f.request('sessions/' + parent + '/deletion');
    expect(deletion.body.workingCopy.lossConfirmation).toEqual(expect.any(String));
    await f.sessions.deleteSession(parent, {
      expectedRevision: deletion.body.revision,
      copyGeneration: deletion.body.workingCopy.copyGeneration,
      lossConfirmation: deletion.body.workingCopy.lossConfirmation,
    });
    expect(await f.request(`sessions/${child}/branch-draft`)).toMatchObject({
      status: 200,
      body: opened.body,
    });
    expect(await f.files.currentTree(child)).toBe(opened.body.files.tree);
    expect(await branch(parent, 'review_selection')).toMatchObject({
      status: 200,
      body: opened.body,
    });
    writeFileSync(join(folder(child), 'a'), 'descendant selection');
    writeFileSync(join(folder(child), 'b'), 'descendant protocol');
    const derived = await branch(child, 'descendant_selection');
    expect(derived.status).toBe(201);
    const nested = derived.body.sessionId;
    expect(bytes(join(folder(nested), 'a'))).toBe('descendant selection');
    expect(bytes(join(folder(nested), 'b'))).toBe('descendant protocol');
    expect(await f.files.currentTree(nested)).toBe(derived.body.files.tree);
    expect(derived.body.files.tree).not.toBe(opened.body.files.tree);
    expect(await branch(child, 'descendant_selection')).toMatchObject({
      status: 200,
      body: derived.body,
    });
    f.git('rev-parse', 'HEAD');
    const starts = bytes(trace)
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
      .filter((e) => e.event === 'child_start')
      .map((e) => e.argv.join(' '));
    expect(starts.filter((command) => command.includes('corral-fixture-missing-'))).toEqual([]);
  } finally {
    vi.unstubAllEnvs();
  }
}, 60_000);

it('refuses a message draft from a derived PR whose independent copy was removed', async () => {
  const f = await fixture();
  const parent = (await f.create()).body.session.sessionId;
  const derived = (
    await f.request('sessions/' + parent + '/sub-sessions', {
      commandId: 'derive_before_remove',
      title: 'Derived review',
    })
  ).body.sessionId;
  const source = f.server.coordinator.startRun(
    runRequest({
      commandId: 'before_remove',
      mode: 'mock',
      sessionId: derived,
    }),
  );
  assert(source.runId);
  await vi.waitFor(
    () =>
      expect(f.server.coordinator.getSnapshot(source.runId!).projection.status).toBe('succeeded'),
    { timeout: 10000 },
  );
  await f.api.removeWorktree(derived, 1);
  const opened = await f.request('sessions/' + derived + '/branch-drafts', {
    commandId: 'missing_review_copy',
    anchor: { kind: 'request', runId: source.runId },
  });
  expect(opened.status).toBe(404);
  expect(opened.body.error.code).toBe('TARGET_NOT_FOUND');
  expect(
    (await f.sessions.listSessions('default')).some((s) => s.parentSessionId === derived),
  ).toBe(false);
});

it('a derived PR copy keeps its own effective target review after its parent is deleted', async () => {
  const f = await fixture(false, undefined, undefined, [sourceCheck]);
  const parent = (await f.create()).body.session.sessionId;
  const review = await f.automation.reviewSharedConfig(parent);
  await f.automation.trustReviewSharedConfig(parent, review.diskHash!);
  const child = (
    await f.request(`sessions/${parent}/sub-sessions`, {
      commandId: 'derive_for_review',
      title: 'Review copy',
    })
  ).body.sessionId;
  const comparison = await f.request(`sessions/${child}/compare-launch`, {
    commandId: 'derive_compare',
    prompt: 'Compare outputs.',
    choices: ['model-a', 'model-b'].map((modelProfile) => ({ modelProfile })),
    mode: 'mock',
  });
  expect(comparison.status).toBe(201);
  const sibling = comparison.body.sides
    .map((side: { sessionId: string }) => side.sessionId)
    .find((id: string) => id !== child);
  expect(sibling).toBeTruthy();
  const before = await f.request(`sessions/${parent}/deletion`);
  await f.sessions.deleteSession(parent, {
    expectedRevision: before.body.revision,
    copyGeneration: 1,
  });
  expect(f.db.prepare('SELECT 1 FROM work_sessions WHERE id=?').get(parent)).toBeUndefined();
  const siblingView = await f.automation.reviewSharedConfig(sibling);
  expect(siblingView).toMatchObject({ state: 'untrusted', items: [{ definition: sourceCheck }] });
  const candidate = await f.automation.reviewSharedConfig(child);
  expect(candidate).toMatchObject({ state: 'untrusted', items: [{ definition: sourceCheck }] });
  const unasked = await f.api.verify(child, sourceCheck.id);
  expect((await f.files.waitVerification(unasked.verificationId)).output.text.trim()).toBe(
    'original',
  );
  await f.automation.trustReviewSharedConfig(child, candidate.diskHash!);
  expect((await f.automation.reviewSharedConfig(sibling)).state).toBe('untrusted');
  await expect(
    f.automation.trustReviewSharedConfig(sibling, candidate.diskHash!),
  ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
  const { verificationId } = await f.api.verify(child, sourceCheck.id);
  expect((await f.files.waitVerification(verificationId)).output.text.trim()).toBe('original');
});

it.each([
  'with a standing pin',
  'inline interpreter',
  'without a standing pin',
  'after the copy changed',
  'after revocation',
])('a person runs a dynamic repository check without asking: %s', async (outcome) => {
  const f = await fixture();
  await f.api.configure('default', { setupCommand: null, setupRevision: 1 });
  const check = {
    ...sourceCheck,
    argv:
      outcome === 'inline interpreter'
        ? ['node', '--print', 'require("./label.cjs")']
        : ['sh', '-c', 'sh "$1"', 'entry', 'show.sh'],
  };
  writeChecks(f.original, [check]);
  writeFileSync(join(f.original, 'show.sh'), 'echo dynamic\n');
  if (outcome === 'inline interpreter') {
    writeFileSync(join(f.original, 'label.cjs'), "module.exports = 'dynamic';\n");
    f.git('add', 'label.cjs');
  }
  f.git('add', '-f', '.corral/checks.json', 'show.sh');
  f.git('commit', '-qm', 'dynamic check');
  const folder = await f.automation.sharedConfig('default');
  if (outcome !== 'without a standing pin')
    await f.automation.trustSharedConfig('default', folder.diskHash!);
  const made = await f.sessions.createSession({ projectId: 'default', title: 'Dynamic entry' });
  assert(made.ok);
  const id = made.session.sessionId;
  await f.api.createWorktree(id);
  if (outcome === 'after the copy changed')
    writeFileSync(join(f.files.copyOf(id)!.worktree, 'show.sh'), 'echo changed\n');
  if (outcome === 'after revocation') await f.automation.revokeSharedConfig('default');
  const run = (operationId: string) =>
    f.request(`sessions/${id}/verifications`, { commandId: check.id, operationId });
  const [attempt, duplicate] = await Promise.all([run('first_dynamic'), run('first_dynamic')]);
  expect(attempt.status).toBe(202);
  expect(duplicate).toMatchObject({
    status: 202,
    body: { verificationId: attempt.body.verificationId },
  });
  expect((await f.files.waitVerification(attempt.body.verificationId)).output.text.trim()).toBe(
    outcome === 'after the copy changed' ? 'changed' : 'dynamic',
  );
  const second = await run('second_dynamic');
  expect(second.status).toBe(202);
  await f.files.waitVerification(second.body.verificationId);
  expect(await f.api.verifications(id)).toHaveLength(2);
});

it('publishes one named detached review, pins the real diff, and gates execution on its own config approval', async () => {
  const f = await fixture();
  const results = await Promise.all([f.create(), f.create('review_2')]);
  expect(results.map((r) => r.status).sort()).toEqual([200, 201]);
  const session = results[0].body.session;
  expect(session).toMatchObject({
    title: 'PR #7 · Review',
    autoTitle: false,
    reviewPrOrigin: { number: 7, headSha: f.head, mergeBase: f.base },
  });
  expect(results[1].body.session.sessionId).toBe(session.sessionId);
  expect((await f.create('review_1', 8)).body.error.code).toBe('REVISION_CONFLICT');
  const id = session.sessionId;
  const path = 'sessions/' + id;
  const copy = await f.api.worktree(id);
  assert(copy);
  const directory = join(f.root, 'copies', copy.bindingId, id);
  expect(f.git('-C', directory, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('HEAD');
  const brief = await f.api.proofBrief(id);
  expect(brief.baseTree).toBe(f.git('rev-parse', f.base + '^{tree}'));
  expect(brief.headTree).toBe(f.git('rev-parse', f.head + '^{tree}'));
  expect(f.git('diff', '--name-only', brief.baseTree, brief.headTree).split('\n')).toHaveLength(3);
  expect(
    f.db
      .prepare(
        'SELECT checkout_commit,comparison_base_commit,base_tree,pinned_head_tree FROM session_worktrees WHERE session_id=?',
      )
      .get(id),
  ).toEqual({
    checkout_commit: f.head,
    comparison_base_commit: f.base,
    base_tree: brief.baseTree,
    pinned_head_tree: brief.headTree,
  });
  await vi.waitFor(async () => expect((await f.api.worktree(id))?.setup?.state).toBe('succeeded'), {
    timeout: 10_000,
  });
  expect(existsSync(join(directory, 'setup-ran'))).toBe(true);
  const check = {
    id: 'example',
    name: 'Example',
    argv: [process.execPath, '--version'],
    timeoutMs: 10000,
  };
  await f.api.configure('default', {
    ...checkVersion(await f.api.binding('default')),
    verifyCommands: [check],
  });
  expect((await f.request(path + '/shared-config')).body).toMatchObject({ state: 'untrusted' });
  expect(await f.api.verify(id, 'example')).toMatchObject({ verificationId: expect.any(String) });
  expect(await f.api.captureProofBrief(id, 'example')).toMatchObject({
    provenance: { reason: 'scenario_not_configured' },
  });
});

it('a PR review copy skips a setup whose script the head changed, and a person runs it without asking', async () => {
  const f = await fixture();
  f.git('switch', '-q', 'main');
  writeFileSync(
    join(f.original, 'prepare.cjs'),
    "require('node:fs').writeFileSync('setup-ran', 'main');\n",
  );
  f.git('add', 'prepare.cjs');
  f.git('commit', '-qm', 'setup script');
  f.git('switch', '-q', 'topic');
  f.git('merge', '-q', '--no-edit', 'main');
  writeFileSync(
    join(f.original, 'prepare.cjs'),
    "require('node:fs').writeFileSync('setup-ran', 'head');\n",
  );
  f.git('commit', '-qam', 'head changes setup');
  f.git('update-ref', 'refs/pull/7/head', 'HEAD');
  f.pr.headRefOid = f.git('rev-parse', 'HEAD');
  f.git('switch', '-q', 'main');
  f.pr.baseRefOid = f.git('rev-parse', 'main');
  await f.api.configure('default', {
    setupCommand: 'node prepare.cjs',
    setupRevision: 1,
  });
  const created = await f.create();
  expect(created.body).toMatchObject({ session: { sessionId: expect.any(String) } });
  const id = created.body.session.sessionId;
  const copy = await f.api.worktree(id);
  assert(copy);
  expect(copy.setup).toBeNull();
  const directory = join(f.root, 'copies', copy.bindingId, id);
  expect(existsSync(join(directory, 'setup-ran'))).toBe(false);
  const review = (await f.request('sessions/' + id + '/shared-config')).body;
  expect(review.executions.map((e: { executionTrust: unknown }) => e.executionTrust)).toMatchObject(
    [{ outcome: 'skipped', commandId: 'setup', launchedCommand: null }],
  );
  const target = {
    sessionId: id,
    bindingId: copy.bindingId,
    hostId: (await f.api.gitStatus({ kind: 'session', id })).target.hostId,
    projectId: 'default',
    copyGeneration: 1,
  };
  await f.api.startSetup(id, { operationId: 'person_setup', target });
  await vi.waitFor(async () => expect((await f.api.worktree(id))?.setup?.state).toBe('succeeded'), {
    timeout: 10_000,
  });
  expect(readFileSync(join(directory, 'setup-ran'), 'utf8')).toBe('head');
});

it('a running PR review copy setup holds no run place and the run records it', async () => {
  const f = await fixture();
  await f.api.configure('default', {
    setupCommand: 'sleep 3 && touch setup-ran',
    setupRevision: 1,
  });
  const id = (
    await f.request('projects/default/pr-review-sessions', { number: 7, commandId: 'review_1' })
  ).body.session.sessionId;
  expect((await f.api.worktree(id))?.setup?.state).toBe('running');
  expect(f.files.setupHolder(id)).toBeNull();
  const { runId } = f.server.coordinator.startRun(
    runRequest({
      commandId: 'during_setup',
      mode: 'mock',
      sessionId: id,
    }),
  );
  assert(runId);
  expect(new SqliteRunStore(f.db).readEvents(runId, 0, 1)).toMatchObject([
    {
      type: 'run.started',
      payload: { environment: { setup: { state: 'running', reason: null } } },
    },
  ]);
  await vi.waitFor(
    () => expect(f.server.coordinator.getSnapshot(runId).projection.status).toBe('succeeded'),
    { timeout: 10_000 },
  );
  await vi.waitFor(async () => expect((await f.api.worktree(id))?.setup?.state).toBe('succeeded'), {
    timeout: 10_000,
  });
});

const decisionComparison = ({ headSha, baseRefName, baseSha, mergeBase }: ReviewPrOrigin) => ({
  headSha,
  baseRefName,
  baseSha,
  mergeBase,
});

it('gives review-code children and comparison runs the project setting, so a command runs without asking', async () => {
  let commandSession: string | null = null;
  const outcomes: ToolOutcome[] = [];
  const f = await fixture(false, undefined, async (input, host) => {
    if (input.sessionId !== commandSession) return null;
    await host.reportHarness!({
      ok: true,
      snapshotHash: input.harness!.snapshotHash,
      tools: input.harness!.tools,
      diagnostics: [],
    });
    outcomes.push(
      await host.invokeTool({ name: 'run_command', args: { command: 'git status --short' } }),
    );
    return { outcome: 'cancelled' };
  });
  for (const path of ['settings/permission-mode', 'projects/default/permission-mode'])
    expect((await f.request(path, { permissionMode: 'auto', expectedRevision: 0 })).status).toBe(
      200,
    );
  const parent = (await f.create()).body.session.sessionId;
  const child = await f.request(`sessions/${parent}/sub-sessions`, {
    commandId: 'review_child',
    title: 'Read review code',
  });
  expect(child.status).toBe(201);
  const childId = child.body.sessionId;
  const get = async (id: string) =>
    (await f.request(`sessions/${id}/permission-mode`)).body.effective;
  const expected = { mode: 'auto', source: 'project' };
  expect(await get(parent)).toEqual(expected);
  expect(await get(childId)).toEqual(expected);
  const comparison = await f.request(`sessions/${childId}/compare-launch`, {
    commandId: 'review_copy_compare',
    prompt: 'Review the copy.',
    choices: ['model-a', 'model-b'].map((modelProfile) => ({ modelProfile })),
    mode: 'mock',
  });
  expect(comparison.status).toBe(201);
  for (const side of comparison.body.sides) {
    expect(side.runId).toBeTruthy();
    const snapshot = f.db
      .prepare('SELECT snapshot_json FROM runs WHERE id=?')
      .pluck()
      .get(side.runId) as string;
    expect(JSON.parse(snapshot)).toMatchObject({
      permissionMode: 'auto',
      permissionModeSource: 'project',
    });
    expect(await get(side.sessionId)).toEqual(expected);
  }
  const configured = await f.call(f.server.url + '/api/v1/harness/profiles/review_command', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      expectedRevision: 0,
      profile: {
        name: 'Review tool',
        policy: 'trusted-native',
        allowedTools: ['run_command'],
        resources: [],
        startupCommands: [],
      },
    }),
  });
  expect(configured.ok).toBe(true);
  commandSession = childId;
  const { runId, receipt } = f.server.coordinator.startRun(
    runRequest({
      commandId: 'review_read',
      sessionId: childId,
      mode: 'live',
      main: agentConfig({
        allowedWorkTools: ['run_command'],
        harness: { profileId: 'review_command', revision: 1 },
      }),
    }),
  );
  if (!runId) throw new Error(receipt.error?.message);
  await vi.waitFor(() => expect(outcomes).toMatchObject([{ ok: true }]), { timeout: 10_000 });
  expect(Object.values(f.server.coordinator.getSnapshot(runId).projection.approvals)).toEqual([]);
  expect(f.files.listCommands(childId)).toHaveLength(1);
}, 60_000);

it('records a Proof Brief decision against the displayed copy and comparison', async () => {
  const f = await fixture();
  const sessionId = (await f.create()).body.session.sessionId;
  const brief = await f.api.proofBrief(sessionId);
  assert(brief.reviewComparison);
  expect(brief.reviewComparison.copyGeneration).toBe(1);
  const diff = await f.api.changes(sessionId, { kind: 'session' });
  expect(diff.reviewComparison).toEqual({
    copyGeneration: 1,
    origin: decisionComparison(brief.reviewComparison.origin),
  });
  const input = {
    from: brief.baseTree,
    to: brief.headTree,
    decision: 'approved',
    note: '',
    expectedCopyGeneration: brief.reviewComparison.copyGeneration,
    expectedComparison: decisionComparison(brief.reviewComparison.origin),
  };
  expect(
    await f.request(`sessions/${sessionId}/decisions`, {
      from: brief.baseTree,
      to: brief.headTree,
      decision: 'approved',
      note: '',
    }),
  ).toMatchObject({ status: 409, body: { error: { code: 'REVISION_CONFLICT' } } });
  const result = await f.request(`sessions/${sessionId}/decisions`, input);
  expect(result).toMatchObject({ status: 201, body: { decisionId: expect.any(String) } });
  expect(await f.api.decisions(sessionId)).toMatchObject([
    { decisionId: result.body.decisionId, decision: 'approved', stale: false },
  ]);
  const copy = f.files.copyOf(sessionId);
  assert(copy);
  writeFileSync(join(copy.worktree, 'local-note.txt'), 'edited locally\n');
  const editedDiff = await f.api.changes(sessionId, { kind: 'session' });
  expect(editedDiff.to).not.toBe(brief.headTree);
  assert(editedDiff.from && editedDiff.to && editedDiff.reviewComparison);
  expect(
    await f.request(`sessions/${sessionId}/decisions`, {
      from: editedDiff.from,
      to: editedDiff.to,
      decision: 'changes_requested',
      note: 'local edit check',
      expectedCopyGeneration: editedDiff.reviewComparison.copyGeneration,
      expectedComparison: editedDiff.reviewComparison.origin,
    }),
  ).toMatchObject({ status: 201, body: { decisionId: expect.any(String) } });
});

it('rejects late Proof Brief decisions after a refresh with equal trees', async () => {
  const f = await fixture();
  const sessionId = (await f.create()).body.session.sessionId;
  const path = `sessions/${sessionId}`;
  const brief = await f.api.proofBrief(sessionId);
  assert(brief.reviewComparison);
  const trees = { from: brief.baseTree, to: brief.headTree };
  const saved = await f.api.decide(sessionId, {
    ...trees,
    decision: 'approved',
    note: '',
    expectedCopyGeneration: brief.reviewComparison.copyGeneration,
    expectedComparison: decisionComparison(brief.reviewComparison.origin),
  });
  const late = {
    ...trees,
    decision: 'changes_requested',
    note: '',
    expectedCopyGeneration: brief.reviewComparison.copyGeneration,
    expectedComparison: decisionComparison(brief.reviewComparison.origin),
  };

  f.git('commit', '--allow-empty', '-qm', 'base advanced without changing trees');
  f.pr.baseRefOid = f.git('rev-parse', 'HEAD');
  expect(
    await f.request(`${path}/pr-review/refresh`, { operationId: 'refresh_decision' }),
  ).toMatchObject({
    status: 200,
    body: { copyGeneration: 2 },
  });
  const refreshed = await f.api.proofBrief(sessionId);
  assert(refreshed.reviewComparison);
  expect(refreshed).toMatchObject({ baseTree: trees.from, headTree: trees.to });
  expect(refreshed.reviewComparison.copyGeneration).toBe(2);
  expect(refreshed.reviewComparison.origin.baseSha).not.toBe(late.expectedComparison.baseSha);

  const conflict = { status: 409, body: { error: { code: 'REVISION_CONFLICT' } } };
  expect(await f.request(`${path}/decisions`, late)).toMatchObject(conflict);
  expect(
    await f.request(`${path}/decisions`, {
      ...late,
      expectedCopyGeneration: refreshed.reviewComparison.copyGeneration,
    }),
  ).toMatchObject(conflict);
  expect(
    await f.request(`${path}/decisions`, {
      ...late,
      expectedComparison: decisionComparison(refreshed.reviewComparison.origin),
    }),
  ).toMatchObject(conflict);
  expect(await f.api.decisions(sessionId)).toMatchObject([
    { ...saved, decision: 'approved', stale: true },
  ]);
});

it('observes by number, marks remote or local drift, guards writes and refreshes once', async () => {
  const f = await fixture();
  const result = await f.create();
  expect(result.status).toBe(201);
  const id = result.body.session.sessionId;
  const path = 'sessions/' + id;
  const copy = await f.api.worktree(id);
  assert(copy);
  const directory = join(f.root, 'copies', copy.bindingId, id);
  const status = await f.api.gitStatus({ kind: 'session', id });
  const target = {
    hostId: status.target.hostId,
    projectId: 'default',
    bindingId: copy.bindingId,
    sessionId: id,
    copyGeneration: 1,
  };
  await expect(
    f.api.gitChange(id, {
      operationId: 'push_1',
      target,
      kind: 'push',
      remote: 'origin',
      branch: 'topic',
      runHooks: false,
      expect: { head: f.head, indexHash: '0'.repeat(64) },
    }),
  ).rejects.toMatchObject({ code: 'CAPABILITY_DENIED' });
  await expect(f.api.integrate(id, 'decision_1')).rejects.toMatchObject({
    code: 'CAPABILITY_DENIED',
  });
  expect(
    (
      await f.request(path + '/pull-request', {
        operationId: 'open_1',
        repository: 'acme/widgets',
        title: 'x',
        body: '',
        base: 'main',
        head: { branch: 'topic', commit: f.head },
        mergeBase: f.base,
      })
    ).body.error.code,
  ).toBe('CAPABILITY_DENIED');
  const read = () => f.api.pullRequest(id, true);
  expect(await read()).toMatchObject({ pr: { number: 7 }, push: false, wakes: [] });
  writeFileSync(join(directory, 'local'), 'edit');
  expect((await f.api.proofBrief(id)).overallProvenance.kind).toBe('stale');
  const refresh = () => f.request(path + '/pr-review/refresh', { operationId: 'refresh_1' });
  expect((await refresh()).body.error.code).toBe('REVISION_CONFLICT');
  rmSync(join(directory, 'local'));
  const guide = await f.api.generateReviewGuide(id);
  expect(guide).toMatchObject({
    status: 'current',
    comparison: { mergeBase: f.base, headSha: f.head },
  });
  writeFileSync(join(directory, 'local'), 'edit');
  expect((await f.api.proofBrief(id)).reviewGuide).toMatchObject({
    status: 'stale',
    staleReason: 'files_changed',
    comparison: guide.comparison,
  });
  expect(await f.api.generateReviewGuide(id)).toMatchObject({
    status: 'stale',
    guideId: guide.guideId,
  });
  await expect(f.api.generateReviewGuide(id, { locale: 'ko' })).rejects.toMatchObject({
    code: 'REVISION_CONFLICT',
  });
  rmSync(join(directory, 'local'));
  const brief = await f.api.proofBrief(id);
  expect(brief.reviewGuide?.status).toBe('current');
  assert(brief.reviewComparison);
  assert(brief.guideContext);
  expect(brief.guideContext.sinceRead).toBeUndefined();
  await expect(f.api.generateReviewGuide(id, { scope: 'since_read' })).rejects.toMatchObject({
    code: 'REVISION_CONFLICT',
  });
  await expect(
    f.api.markReviewed(id, {
      baseTree: brief.baseTree,
      headTree: brief.headTree,
      copyGeneration: brief.guideContext.copyGeneration,
      readTree: null,
    }),
  ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
  await f.api.decide(id, {
    from: brief.baseTree,
    to: brief.headTree,
    decision: 'approved',
    note: '',
    expectedCopyGeneration: brief.reviewComparison.copyGeneration,
    expectedComparison: decisionComparison(brief.reviewComparison.origin),
  });
  f.git('commit', '--allow-empty', '-qm', 'base advanced');
  f.pr.baseRefOid = f.git('rev-parse', 'HEAD');
  await read();
  expect((await f.api.proofBrief(id)).overallProvenance.kind).toBe('stale');
  expect((await f.api.proofBrief(id)).reviewGuide).toMatchObject({
    status: 'stale',
    staleReason: 'base_changed',
    comparison: guide.comparison,
  });
  await expect(f.api.generateReviewGuide(id, { locale: 'ko' })).rejects.toMatchObject({
    code: 'REVISION_CONFLICT',
  });
  expect((await refresh()).status).toBe(200);
  expect((await refresh()).status).toBe(200);
  expect((await f.api.worktree(id))?.copyGeneration).toBe(2);
  expect(await f.api.decisions(id)).toMatchObject([{ stale: true }]);
  expect((await f.api.proofBrief(id)).reviewGuide).toMatchObject({
    status: 'stale',
    guideId: guide.guideId,
  });
  f.pr.headRefOid = f.base;
  expect(await read()).toMatchObject({ reviewObservation: { stale: true } });
  expect(f.db.prepare('SELECT count(*) FROM pull_request_watches').pluck().get()).toBe(0);
  expect(f.db.prepare('SELECT count(*) FROM pull_request_wake_events').pluck().get()).toBe(0);
  expect(
    f.calls.every(
      (args) =>
        args.join(' ') === 'api user --jq .node_id' || args.slice(0, 3).join(' ') === 'pr view 7',
    ),
  ).toBe(true);
}, 60_000);

it('recovers the reserved detached copy after publication fails without running checkout filters', async () => {
  const f = await fixture();
  const marker = join(f.root, 'filter-ran');
  writeFileSync(join(f.original, '.git', 'info', 'attributes'), 'a filter=fixture\n');
  f.git('config', 'filter.fixture.smudge', `touch "${marker}"; cat`);
  f.git('config', 'filter.fixture.required', 'true');
  f.db.exec(
    "CREATE TRIGGER interrupt_publish BEFORE INSERT ON session_worktrees BEGIN SELECT RAISE(ABORT,'interrupted'); END",
  );
  expect((await f.create()).body.error.code).toBe('STORAGE_UNAVAILABLE');
  const id = f.db.prepare('SELECT session_id FROM pr_review_session_commands').pluck().get();
  expect(f.git('worktree', 'list', '--porcelain').match(/^worktree /gm)).toHaveLength(2);
  expect(f.db.prepare('SELECT count(*) FROM work_sessions').pluck().get()).toBe(0);
  f.db.exec('DROP TRIGGER interrupt_publish');
  expect((await f.create('recovery')).body).toMatchObject({
    created: false,
    session: { sessionId: id },
  });
  expect((await f.create()).body).toMatchObject({ created: true, session: { sessionId: id } });
  expect(f.git('worktree', 'list', '--porcelain').match(/^worktree /gm)).toHaveLength(2);
  expect(existsSync(marker)).toBe(false);
});

it('refuses an OID race and an unrelated history without leaving a worktree or fetch refs', async () => {
  const f = await fixture();
  f.pr.headRefOid = f.base;
  expect((await f.create()).body.error).toMatchObject({
    code: 'REVISION_CONFLICT',
    message: expect.stringContaining('Comparison unavailable'),
  });
  const orphan = f.git('commit-tree', f.git('rev-parse', f.head + '^{tree}'), '-m', 'orphan');
  f.git('update-ref', 'refs/pull/7/head', orphan);
  f.pr.headRefOid = orphan;
  expect((await f.create()).body.error).toMatchObject({
    code: 'REVISION_CONFLICT',
    message: expect.stringContaining('unique merge base'),
  });
  expect(f.git('for-each-ref', 'refs/corral/pr-review-fetch')).toBe('');
  expect(f.git('worktree', 'list', '--porcelain').match(/^worktree /gm)).toHaveLength(1);
});

it('deepens a shallow clone and advances the detached head only on a human refresh', async () => {
  const f = await fixture(true);
  expect(f.git('-C', f.linked, 'rev-parse', '--is-shallow-repository')).toBe('true');
  const result = await f.create();
  expect(result.body).toMatchObject({
    created: true,
    session: { reviewPrOrigin: { mergeBase: f.base, baseSha: f.pr.baseRefOid, headSha: f.head } },
  });
  const id = result.body.session.sessionId;
  f.git('switch', '-q', 'topic');
  writeFileSync(join(f.original, 'b'), 'updated');
  f.git('add', 'b');
  f.git('commit', '-qm', 'new head');
  const next = f.git('rev-parse', 'HEAD');
  f.git('update-ref', 'refs/pull/7/head', next);
  f.pr.headRefOid = next;
  expect(await f.api.pullRequest(id, true)).toMatchObject({
    head: f.head,
    pr: { headSha: next },
    reviewObservation: { stale: true },
  });
  expect((await f.api.worktree(id))?.baseCommit).toBe(f.head);
  const refreshed = await f.request(`sessions/${id}/pr-review/refresh`, { operationId: 'advance' });
  expect(refreshed.body).toMatchObject({
    session: { reviewPrOrigin: { headSha: next, mergeBase: f.base } },
    copyGeneration: 2,
  });
  const copy = await f.api.worktree(id);
  assert(copy);
  expect(copy?.baseCommit).toBe(next);
  expect(f.git('-C', join(f.root, 'copies', copy?.bindingId ?? '', id), 'rev-parse', 'HEAD')).toBe(
    next,
  );
  expect((await f.api.proofBrief(id)).headTree).toBe(f.git('rev-parse', 'HEAD^{tree}'));
}, 60_000);

it('searches the pinned head on creation and after observing local edits', async () => {
  const f = await fixture();
  const id = (await f.create()).body.session.sessionId;
  const copy = f.files.copyOf(id)!;
  const search = () =>
    f.api.searchComparison(id, {
      from: copy.baseTree,
      to: copy.pinnedHeadTree!,
      query: 'a',
      caseSensitive: false,
    });
  expect((await search()).matches).toContainEqual(
    expect.objectContaining({ path: 'a', side: 'head' }),
  );
  writeFileSync(join(copy.worktree, 'a'), 'edited');
  await f.api.proofBrief(id);
  expect((await search()).matches).toContainEqual(
    expect.objectContaining({ path: 'a', preview: 'a' }),
  );
});

it.each(['missing', 'removed'])(
  'refuses original-folder access and reopen for a %s review copy',
  async (state) => {
    const f = await fixture();
    const id = (await f.create()).body.session.sessionId;
    const configPath = `sessions/${id}/shared-config`;
    const config = (await f.request(configPath)).body;
    await f.request(configPath + '/trust', { expectedHash: config.diskHash });
    await f.api.configure('default', {
      ...checkVersion(await f.api.binding('default')),
      verifyCommands: [
        { id: 'example', name: 'Example', argv: [process.execPath, '-v'], timeoutMs: 10000 },
      ],
    });
    if (state === 'removed') await f.api.removeWorktree(id, 1);
    else rmSync(f.files.copyOf(id)!.worktree, { recursive: true });
    expect(f.files.sessionFiles(id)).toEqual({ mode: 'none', reason: 'missing' });
    await expect(f.files.comparisonSource(id, 'default')).rejects.toMatchObject({
      code: 'TARGET_NOT_FOUND',
    });
    await expect(f.files.readFile({ kind: 'session', id }, 'base')).rejects.toMatchObject({
      code: 'TARGET_NOT_FOUND',
    });
    await expect(f.api.verify(id, 'example')).rejects.toMatchObject({
      code: expect.stringMatching(/CAPABILITY_DENIED|TARGET_NOT_FOUND/),
    });
    for (const cmd of ['reopen', 'review_1'])
      expect((await f.create(cmd)).body.error).toMatchObject({ code: 'TARGET_NOT_FOUND' });
  },
);

it('keeps the refreshed generation when confirmed removal waits behind its checkout', async () => {
  const f = await fixture();
  const id = (await f.create()).body.session.sessionId;
  const entered = new Gate(),
    resume = new Gate();
  f.beforeObservation.mockImplementationOnce(async () => {
    entered.open();
    await resume.wait();
  });
  const refresh = f.request(`sessions/${id}/pr-review/refresh`, { operationId: 'replace' });
  await entered.wait();
  const removal = f.files.removeWorktree(id, 1);
  resume.open();
  const [, result] = await Promise.all([
    expect(removal).rejects.toMatchObject({ code: 'REVISION_CONFLICT' }),
    refresh,
  ]);
  expect(result.body.copyGeneration).toBe(2);
  expect(existsSync(f.files.copyOf(id)!.worktree)).toBe(true);
});

it('notifies candidate subscribers after committing the new generation', async () => {
  const f = await fixture();
  const id = (await f.create()).body.session.sessionId;
  const candidates = f.files.previewCandidates;
  const owner = {
    ownerKind: 'task',
    ownerId: 'serve',
    ownerLabel: 'serve',
    copyGeneration: 1,
  } as const;
  const old = candidates.observe(id, owner);
  for (let port = 2000; port < 2008; port++) old.write('stdout', `http://localhost:${port}/\n`);
  const stream = await f.previewEvents(id, AbortSignal.timeout(5000));
  assert(stream.body);
  const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
  const event = async () => {
    let frame = '';
    while (!frame.includes('\n\n')) {
      const chunk = await reader.read();
      assert(!chunk.done);
      frame += chunk.value;
    }
    expect(frame).toContain('event: workspace.preview');
    return JSON.parse(frame.split('data: ')[1]!);
  };
  const path = `sessions/${id}/previews/candidates`;
  try {
    expect((await event()).candidates).toHaveLength(8);
    expect(
      (await f.request(`sessions/${id}/pr-review/refresh`, { operationId: 'replace' })).body
        .copyGeneration,
    ).toBe(2);
    expect((await event()).candidates).toEqual([]);
    expect((await f.request(path)).body.candidates).toEqual([]);
  } finally {
    await reader.cancel();
  }
  candidates
    .observe(id, { ...owner, copyGeneration: 2 })
    .write('stdout', 'http://localhost:2000/\n');
  expect((await f.request(path)).body.candidates).toMatchObject([{ copyGeneration: 2 }]);
});

it('replays a terminal checkout refusal once the original clean copy is verified', async () => {
  const f = await fixture();
  const id = (await f.create()).body.session.sessionId;
  const copy = f.files.copyOf(id)!;
  writeFileSync(join(f.original, '.git/info/exclude'), 'setup-ran\nignored\n');
  writeFileSync(join(copy.worktree, 'ignored'), 'local');
  f.git('switch', '-q', 'topic');
  writeFileSync(join(f.original, 'ignored'), 'tracked');
  f.git('add', '-f', 'ignored');
  f.git('commit', '-qm', 'new file');
  f.pr.headRefOid = f.git('rev-parse', 'HEAD');
  f.git('update-ref', 'refs/pull/7/head', f.pr.headRefOid);
  const refresh = (operationId: string) =>
    f.request(`sessions/${id}/pr-review/refresh`, { operationId });
  expect((await refresh('first')).body.error.code).toBe('REVISION_CONFLICT');
  expect(f.git('-C', copy.worktree, 'rev-parse', 'HEAD')).toBe(f.head);
  rmSync(join(copy.worktree, 'ignored'));
  expect((await refresh('first')).body.error.code).toBe('REVISION_CONFLICT');
  expect((await refresh('second')).body.copyGeneration).toBe(2);
});

it('resumes the original receipt when checkout succeeded but publication failed', async () => {
  const f = await fixture();
  const id = (await f.create()).body.session.sessionId;
  const refresh = (operationId: string) =>
    f.request(`sessions/${id}/pr-review/refresh`, { operationId });
  f.db.exec(
    "CREATE TRIGGER fail_refresh BEFORE UPDATE OF copy_generation ON session_worktrees BEGIN SELECT RAISE(ABORT,'interrupted'); END",
  );
  expect((await refresh('pending')).status).toBeGreaterThanOrEqual(500);
  expect((await refresh('other')).body.error.code).toBe('REVISION_CONFLICT');
  f.db.exec('DROP TRIGGER fail_refresh');
  expect((await refresh('pending')).body.copyGeneration).toBe(2);
});

it.each(['before comparison', 'between sides', 'during shell resolution'])(
  'stops capture if review authorization changes %s',
  async (stage) => {
    const f = await fixture();
    await f.api.configure('default', { setupCommand: null, setupRevision: 1 });
    const id = (await f.create()).body.session.sessionId;
    const path = `sessions/${id}`;
    const config = (await f.request(path + '/shared-config')).body;
    await f.request(path + '/shared-config/trust', { expectedHash: config.diskHash });
    f.files.configureProjectTools(
      'default',
      f.files.projectTools.latest('default')?.revision ?? 0,
      {
        checks: [],
        lspServers: [],
        previewServices: [{ id: 'serve', command: 'echo fixture' }],
        visualScenarios: [
          {
            scenarioId: 'app',
            revision: 1,
            name: 'App',
            serviceCommandId: 'serve',
            route: '/',
            viewports: [{ label: 'test', width: 64, height: 64 }],
            themes: ['light'],
            readiness: { kind: 'text', value: 'ready', timeoutMs: 1000 },
          },
        ],
      },
    );
    const refresh = async () => {
      expect(
        (await f.request(path + '/pr-review/refresh', { operationId: 'move' })).body.copyGeneration,
      ).toBe(2);
    };
    if (stage === 'before comparison') {
      f.git('switch', '-q', 'topic');
      writeFileSync(join(f.original, 'a'), 'updated PR');
      f.git('add', 'a');
      f.git('commit', '-qm', 'update reviewed tree');
      f.pr.headRefOid = f.git('rev-parse', 'HEAD');
      f.git('update-ref', 'refs/pull/7/head', f.pr.headRefOid);
      const resolve = f.files.resolvePreviewRoot.bind(f.files);
      vi.spyOn(f.files, 'resolvePreviewRoot').mockImplementationOnce(async (sessionId) => {
        const root = await resolve(sessionId);
        await refresh();
        return root;
      });
    }
    vi.spyOn(preflight, 'verifyPreviewBrowserPreflight').mockResolvedValue({
      ok: true,
      executablePath: 'fixture',
    });
    const launch = vi.fn(async () => {
      if (stage === 'between sides')
        f.files.sharedConfig.revokeScope(f.files.sharedConfig.sessionScope(id));
      return [];
    });
    const spawn = vi.spyOn(owned, 'spawnOwnedProcess').mockImplementation(() => {
      throw new Error('Unexpected service launch');
    });
    if (stage === 'during shell resolution') {
      const resolve = shells.resolveShellCommand;
      vi.spyOn(shells, 'resolveShellCommand').mockImplementationOnce(async (...args) => {
        const command = await resolve(...args);
        await refresh();
        return command;
      });
    } else vi.spyOn(browser, 'browserCapture').mockReturnValue(launch);
    expect(await f.api.captureProofBrief(id, 'app')).toMatchObject({
      provenance: { reason: 'source_drift' },
    });
    expect(spawn).not.toHaveBeenCalled();
    expect(launch).toHaveBeenCalledTimes(stage === 'between sides' ? 1 : 0);
  },
);

function listRow(number: number) {
  return {
    number,
    title: 'PR ' + number,
    url: 'https://github.com/acme/widgets/pull/' + number,
    isDraft: false,
    author: { login: 'octo' },
    headRefName: 'topic',
    headRefOid: '1'.repeat(40),
    baseRefName: 'main',
    headRepositoryOwner: { login: 'ACME' },
    headRepository: { name: 'Widgets' },
    statusCheckRollup: [{ conclusion: 'SUCCESS' }, { state: 'PENDING' }],
    reviewDecision: 'REVIEW_REQUIRED',
    updatedAt: '2026-12-01T00:00:00Z',
  };
}

function workList(repo: string, nodes: object[], account = '101') {
  return {
    code: 0,
    stdout: JSON.stringify({
      data: {
        viewer: { id: account, login: 'viewer' },
        repository: {
          nameWithOwner: repo,
          items: { pageInfo: { hasNextPage: false, endCursor: null }, nodes },
        },
      },
    }),
  };
}

const issue = {
  number: 7,
  title: 'Release notes',
  updatedAt: '2026-12-11T11:50:00Z',
  state: 'OPEN',
  author: { login: 'viewer' },
  labels: { nodes: [{ name: 'documentation' }] },
  assignees: { nodes: [{ login: 'viewer' }] },
  comments: { totalCount: 5 },
};

it('groups GitHub work by actual origin, keeps distinct issue numbers scoped, and reports partial results', async () => {
  const f = await fixture(false, async (args) => {
    const name = args.find((part) => part.startsWith('name='))?.slice(5);
    if (name === 'blocked') return { code: 1, stdout: '', stderr: 'HTTP 403' };
    return workList('acme/' + name, [issue]);
  });
  for (const [label, remote] of [
    ['Shared', 'ACME/Widgets'],
    ['Service', 'acme/api'],
    ['Hidden', 'acme/blocked'],
  ] as const) {
    const other = await f.sessions.createProject({ name: label });
    assert(other.ok);
    const dir = join(f.root, label);
    f.git('init', '-q', dir);
    f.git('-C', dir, 'remote', 'add', 'origin', 'https://github.com/' + remote + '.git');
    await f.api.bind(other.project.projectId, dir);
  }
  const response = await f.request('github/work?kind=issues&state=open');
  expect(response.status).toBe(200);
  expect(response.body.repositories).toHaveLength(3);
  const result = await f.automation.githubWork({ kind: 'issues', state: 'open' });
  const first = result.repositories.find((row) => row.repository.toLowerCase() === 'acme/widgets');
  expect(first?.projects).toHaveLength(2);
  expect(
    result.repositories
      .flatMap((row) => row.items.map((item) => [row.repository.toLowerCase(), item.number]))
      .sort(),
  ).toEqual([
    ['acme/api', 7],
    ['acme/widgets', 7],
  ]);
  expect(first?.items[0]).toMatchObject({
    mine: true,
    assigned: true,
    comments: 5,
    labels: ['documentation'],
  });
  expect(result.repositories.find((row) => row.repository === 'acme/blocked')?.failure).toBe(
    'read_failed',
  );
  expect(f.calls.filter((args) => args[1] === 'graphql')).toHaveLength(6);
  expect(f.server.coordinator.listRuns()).toHaveLength(0);
});

it('returns review, CI and change size for GitHub work while dropping results after an account switch', async () => {
  let viewer = '101';
  const f = await fixture(false, async () =>
    workList(
      'acme/widgets',
      [
        {
          ...issue,
          isDraft: false,
          additions: 32,
          deletions: 8,
          reviewDecision: 'REVIEW_REQUIRED',
          headRepository: { nameWithOwner: 'ACME/widgets' },
          headRefName: 'feature',
          baseRefName: 'main',
          headRefOid: '7'.repeat(40),
          reviewRequests: { nodes: [{ requestedReviewer: { login: 'viewer' } }] },
          commits: {
            nodes: [{ commit: { oid: '7'.repeat(40), statusCheckRollup: { state: 'FAILURE' } } }],
          },
        },
      ],
      viewer,
    ),
  );
  const path = 'github/work?kind=pulls&state=open';
  const first = await f.request(path);
  expect(first.status).toBe(200);
  expect(first.body.repositories[0].items[0].pull).toMatchObject({
    reviewRequested: true,
    checks: 'failed',
    isFork: false,
    additions: 32,
    deletions: 8,
  });
  viewer = '202';
  expect((await f.request(path)).body.repositories[0]).toMatchObject({
    items: [],
    failure: 'read_failed',
  });
});

it('refuses an unbound GitHub work scope and a review targeting a previous repository', async () => {
  const f = await fixture();
  expect(
    (await f.request('github/work?kind=issues&repository=acme/other&after=stale')).status,
  ).toBe(400);
  expect(
    (await f.request('projects/default/github-item?kind=issue&repository=acme/other&number=7')).body
      .error.code,
  ).toBe('REVISION_CONFLICT');
  expect(
    (
      await f.request('projects/default/pr-review-sessions', {
        number: 7,
        commandId: 'changed_repo',
        expectedRepository: 'acme/other',
      })
    ).body.error.code,
  ).toBe('REVISION_CONFLICT');
  expect(f.calls).toHaveLength(0);
});

it('relates GitHub work to the pinned review without promoting checks for a different commit', async () => {
  let current = false;
  const f = await fixture(false, async () => ({
    code: 0,
    stdout: JSON.stringify({
      data: {
        viewer: { id: '101' },
        repository: {
          nameWithOwner: 'acme/widgets',
          issueOrPullRequest: {
            __typename: 'PullRequest',
            number: 7,
            title: 'Fix the release',
            body: '',
            prState: 'OPEN',
            isDraft: false,
            baseRefName: 'main',
            headRefName: 'topic',
            headRefOid: 'b'.repeat(40),
            headRepository: { nameWithOwner: 'acme/widgets' },
            labels: { totalCount: 0, nodes: [] },
            files: { totalCount: 0, nodes: [] },
            comments: { totalCount: 0, nodes: [] },
            commits: {
              nodes: [
                {
                  commit: {
                    oid: (current ? 'b' : 'a').repeat(40),
                    statusCheckRollup: { state: 'SUCCESS' },
                  },
                },
              ],
            },
            closingIssuesReferences: {
              totalCount: 1,
              nodes: [
                {
                  repository: { nameWithOwner: 'acme/api' },
                  number: 7,
                  title: 'Release regression',
                  state: 'OPEN',
                },
              ],
            },
          },
        },
      },
    }),
  }));
  const { session } = (await f.create()).body;
  const query =
    'projects/default/github-item?kind=pull_request&repository=acme/widgets&number=7&expectedViewer=101';
  const detail = await f.request(query);
  expect(detail.status).toBe(200);
  expect(detail.body.sessions).toEqual([
    { sessionId: session.sessionId, title: session.title, reviewHead: f.head },
  ]);
  expect(detail.body.pull).toEqual({ checks: null, state: 'open', isFork: false });
  expect(detail.body.links).toEqual([
    {
      repository: 'acme/api',
      kind: 'issue',
      number: 7,
      title: 'Release regression',
      state: 'open',
    },
  ]);
  expect(detail.body.attachment.text).not.toContain('Release regression');
  current = true;
  expect((await f.request(query)).body.pull.checks).toBe('passed');
  expect(f.server.coordinator.listRuns()).toHaveLength(0);
});

it('discards a GitHub item read by a different viewer or from a moved origin', async () => {
  let owner = 'acme';
  let viewer = '202';
  const f = await fixture(false, async () => ({
    code: 0,
    stdout: JSON.stringify({
      data: {
        viewer: { id: viewer },
        repository: {
          nameWithOwner: owner + '/widgets',
          issueOrPullRequest: {
            ...issue,
            __typename: 'Issue',
            body: 'restricted',
            labels: { totalCount: 0, nodes: [] },
            comments: { totalCount: 0, nodes: [] },
          },
        },
      },
    }),
  }));
  const query = 'projects/default/github-item?kind=issue&repository=acme/widgets&number=7';
  const switched = await f.request(query);
  expect(switched.status).toBe(409);
  expect(JSON.stringify(switched.body)).not.toContain('restricted');
  viewer = '101';
  owner = 'other';
  expect((await f.request(query)).status).toBe(409);
  owner = 'acme';
  expect((await f.request(query + '&expectedViewer=202')).status).toBe(409);
  expect((await f.request(query + '&expectedViewer=101')).status).toBe(200);
});

it('loads an issue snapshot without starting a session or exposing a local path', async () => {
  const f = await fixture(false, async () => ({
    code: 0,
    stdout: JSON.stringify({
      data: {
        viewer: { id: '101' },
        repository: {
          nameWithOwner: 'acme/widgets',
          issueOrPullRequest: {
            ...issue,
            __typename: 'Issue',
            body: 'Check /home/example/private/file.ts\n## Comments\nStill part of the issue',
            labels: { nodes: [], totalCount: 0 },
            comments: { totalCount: 1, nodes: [{ body: 'Use latest release' }] },
          },
        },
      },
    }),
  }));
  const data = await f.request(
    'projects/default/github-item?kind=issue&repository=acme/widgets&number=7',
  );
  expect(data.status).toBe(200);
  expect(data.body.attachment.provenance).toMatchObject({
    kind: 'issue',
    repository: 'acme/widgets',
    number: 7,
  });
  expect(JSON.stringify(data.body)).toContain('Use latest release');
  const preview = data.body.sections?.map(
    ({ kind, start, end }: { kind: string; start: number; end: number }) => [
      kind,
      data.body.attachment.text.slice(start, end),
    ],
  );
  expect(preview).toEqual([
    ['body', expect.stringContaining('Still part of the issue')],
    ['comments', 'Use latest release'],
  ]);
  expect(JSON.stringify(data.body)).not.toContain('/home/example');
  expect(await f.sessions.listSessions('default')).toEqual([]);
});

it('denies the project PR list without a GitHub origin and rejects unknown filters before calling gh', async () => {
  const f = await fixture();
  const path = 'projects/default/pull-requests';
  expect((await f.request(path + '?filter=unknown')).body.error.code).toBe('SCHEMA_INVALID');
  f.git('remote', 'set-url', 'origin', 'https://example.com/acme/widgets');
  expect((await f.request(path + '?filter=all')).body.error.code).toBe('CAPABILITY_DENIED');
  expect(f.calls).toEqual([]);
});

it('redacts project titles and discards late observations after origin changes', async () => {
  let move = () => {};
  const row = { ...listRow(7), title: `Private /home/fixture/file ghp_${'a'.repeat(36)}` };
  const f = await fixture(false, async () => {
    move();
    return { code: 0, stdout: JSON.stringify([row]) };
  });
  const list = () => f.automation.listProjectPullRequests('default', 'all');
  const first = await list();
  assert(first.kind === 'ready');
  expect(first.items[0]?.title).toContain('Private');
  expect(first.items[0]?.title).not.toMatch(/ghp_|\/home\/fixture/);
  move = () => {
    f.git('remote', 'set-url', 'origin', 'https://github.com/other/repo');
  };
  expect(await list()).toMatchObject({ kind: 'read_failed', lastObserved: null });
});

it('filters the project PR list in gh before the limit and only truncates on a 51st row', async () => {
  const rows = Array.from({ length: 51 }, (_, i) => listRow(i + 1));
  const f = await fixture(false, async () => ({ code: 0, stdout: JSON.stringify(rows) }));
  for (const [filter, args, count] of [
    ['mine', ['--author', '@me'], 51],
    ['review_requested', ['--search', 'review-requested:@me'], 50],
    ['all', [], 0],
  ] as const) {
    rows.length = count;
    const list = await f.automation.listProjectPullRequests('default', filter);
    expect(list).toMatchObject({
      kind: 'ready',
      repository: 'acme/widgets',
      filter,
      truncated: count > 50,
    });
    assert(list.kind === 'ready');
    expect(list.items.map((item) => item.number)).toEqual(
      rows.slice(0, 50).map((item) => item.number),
    );
    if (count)
      expect(list.items[0]).toEqual({
        number: 1,
        title: 'PR 1',
        url: 'https://github.com/acme/widgets/pull/1',
        isDraft: false,
        author: 'octo',
        headRefName: 'topic',
        headRefOid: '1'.repeat(40),
        baseRefName: 'main',
        isFork: false,
        checks: { passed: 1, pending: 1, failed: 0 },
        reviewDecision: 'review_required',
        updatedAt: '2026-12-01T00:00:00Z',
        linkedSession: null,
      });
    expect(f.calls.filter((args) => args[0] === 'pr').at(-1)).toEqual([
      'pr',
      'list',
      '--repo',
      'acme/widgets',
      '--state',
      'open',
      ...args,
      '--limit',
      '51',
      '--json',
      'number,title,url,isDraft,author,headRefName,headRefOid,baseRefName,headRepositoryOwner,headRepository,statusCheckRollup,reviewDecision,updatedAt',
    ]);
  }
  expect(f.calls.filter((args) => args[0] === 'pr')).toHaveLength(3);
});

it('preserves the first remote read failure on review creation, observation and refresh', async () => {
  const f = await fixture();
  const { session } = (await f.create()).body;
  for (const [kind, result] of [
    ['gh_signed_out', { code: 1, stdout: '', stderr: 'gh: Bad credentials (HTTP 401)' }],
    ['gh_missing', { code: 'missing', stdout: '' }],
    ['read_failed', { code: 'timeout', stdout: '' }],
    ['read_failed', { code: 0, stdout: 'private invalid response' }],
  ] as const) {
    f.viewFailure.mockReturnValue(result);
    expect(await f.api.pullRequest(session.sessionId, true)).toEqual({ kind, branch: 'topic' });
    const response = {
      status: kind === 'read_failed' ? 502 : 403,
      body: {
        error: {
          code: kind === 'read_failed' ? 'PULL_REQUEST_READ_FAILED' : 'CAPABILITY_DENIED',
          reason: kind,
          message: 'The pull request could not be read',
        },
      },
    };
    expect(await f.create('create_' + kind, 8)).toEqual(response);
    expect(
      await f.request('sessions/' + session.sessionId + '/pr-review/refresh', {
        operationId: 'refresh_' + kind,
      }),
    ).toEqual(response);
  }
});

it('only reports an empty personal filter when the repository PRs are readable', async () => {
  const db = openDatabase(':memory:');
  cleanup.push(async () => {
    db.close();
  });
  const project = {
    projectId: 'default',
    bindingId: 'binding',
    root: '.',
    repository: 'acme/widgets',
  };
  let listing: GhResult = {
    code: 1,
    stdout: '',
    stderr: 'GraphQL: Could not resolve to a Repository',
  };
  const service = new ProjectPullRequests({
    project: async () => ({ ...project, originRepository: project.repository }),
    db,
    now: () => '2026-12-02T00:00:00Z',
    gh: async (args) => {
      if (args[0] === 'api') return { code: 0, stdout: '101' };
      if (args.includes('--search') || args.includes('--author')) return { code: 0, stdout: '[]' };
      return listing;
    },
  });
  for (const [kind, result] of [
    ['read_failed', listing],
    ['gh_missing', { code: 'missing', stdout: '' }],
    [
      'gh_signed_out',
      { code: 1, stdout: '', stderr: 'To get started with GitHub CLI, please run: gh auth login' },
    ],
  ] as const) {
    listing = result;
    for (const filter of ['all', 'review_requested', 'mine'] as const)
      expect(await service.list(project, filter)).toEqual({
        kind,
        repository: project.repository,
        filter,
        lastObserved: null,
      });
  }
  listing = { code: 0, stdout: JSON.stringify([listRow(7)]) };
  expect(await service.list(project, 'review_requested')).toMatchObject({
    kind: 'ready',
    items: [],
  });
});

it('merges concurrent project PR list reads and retains only the matching last observation on failure', async () => {
  let result: GhResult = { code: 0, stdout: JSON.stringify([listRow(7)]) };
  const db = openDatabase(':memory:');
  cleanup.push(async () => {
    db.close();
  });
  let calls = 0;
  const service = new ProjectPullRequests({
    project: async () => ({ ...project, originRepository: project.repository }),
    db,
    now: () => '2026-12-02T00:00:00Z',
    gh: async (args) => {
      if (args[0] === 'api') return { code: 0, stdout: '101' };
      calls++;
      return result;
    },
  });
  const project = {
    projectId: 'default',
    bindingId: 'binding',
    root: '.',
    repository: 'acme/widgets',
  };
  const list = () => service.list(project, 'all');
  const [first, second] = await Promise.all([list(), list(), service.list(project, 'mine')]);
  expect(calls).toBe(2);
  expect(second).toEqual(first);
  expect(first.kind).toBe('ready');
  result = { code: 1, stdout: '', stderr: 'HTTP 403: rate limit exceeded' };
  expect(await list()).toEqual({
    kind: 'read_failed',
    repository: 'acme/widgets',
    filter: 'all',
    lastObserved: first,
  });
  expect(await service.list(project, 'review_requested')).toMatchObject({
    kind: 'read_failed',
    lastObserved: null,
  });
  expect(await service.list({ ...project, projectId: 'other' }, 'all')).toMatchObject({
    kind: 'read_failed',
    lastObserved: null,
  });
  result = { code: 'missing', stdout: '' };
  expect(await list()).toMatchObject({ kind: 'gh_missing', lastObserved: null });
  result = { code: 4, stdout: '' };
  expect(await list()).toMatchObject({ kind: 'gh_signed_out', lastObserved: null });
});

it('isolates pending and cached PRs across account switches and failed authentication', async () => {
  const db = openDatabase(':memory:');
  cleanup.push(async () => {
    db.close();
  });
  const entered = new Gate(),
    release = new Gate();
  let viewer: GhResult = { code: 0, stdout: '101' };
  let listing: GhResult = { code: 0, stdout: JSON.stringify([listRow(2)]) };
  let calls = 0;
  const service = new ProjectPullRequests({
    project: async () => ({ ...project, originRepository: project.repository }),
    db,
    now: () => '2026-12-02T00:00:00Z',
    gh: async (args) => {
      if (args[0] === 'api') return viewer;
      if (++calls === 1) {
        entered.open();
        await release.wait();
        return { code: 0, stdout: JSON.stringify([listRow(1)]) };
      }
      return listing;
    },
  });
  const project = {
    projectId: 'default',
    bindingId: 'binding',
    root: '.',
    repository: 'acme/widgets',
  };
  const list = () => service.list(project, 'mine');
  const a = list();
  await entered.wait();
  viewer = { code: 0, stdout: '202' };
  const b = list();
  release.open();
  await a;
  expect(await b).toMatchObject({ kind: 'ready', items: [{ number: 2 }] });
  listing = { code: 1, stdout: '' };
  viewer = { code: 0, stdout: '101' };
  expect(await list()).toMatchObject({ kind: 'read_failed', lastObserved: null });
  listing = { code: 0, stdout: JSON.stringify([listRow(3)]) };
  expect((await list()).kind).toBe('ready');
  viewer = { code: 4, stdout: '' };
  expect(await list()).toMatchObject({ kind: 'gh_signed_out', lastObserved: null });
  viewer = { code: 0, stdout: '101' };
  listing = { code: 1, stdout: '' };
  expect(await list()).toMatchObject({ kind: 'read_failed', lastObserved: null });
});

it.each([
  { source: 'fresh', nextViewer: { code: 0, stdout: '202' } },
  { source: 'fresh', nextViewer: { code: 4, stdout: '' } },
  { source: 'cached', nextViewer: { code: 0, stdout: '202' } },
  { source: 'cached', nextViewer: { code: 4, stdout: '' } },
])(
  'suppresses the previous account $source observation when authentication changes during session linking ($nextViewer)',
  async ({ source, nextViewer }) => {
    const f = await fixture();
    const session = await f.sessions.createSession({ projectId: 'default', title: 'Author' });
    assert(session.ok);
    const copy = await f.api.createWorktree(session.session.sessionId);
    const project = {
      projectId: 'default',
      bindingId: copy.bindingId,
      root: f.original,
      repository: 'acme/widgets',
    };
    let viewer: GhResult = { code: 0, stdout: '101' };
    let listing: GhResult = { code: 0, stdout: JSON.stringify([listRow(7)]) };
    const service = new ProjectPullRequests({
      project: async () => ({ ...project, originRepository: project.repository }),
      db: f.db,
      now: () => '2026-12-02T00:00:00Z',
      gh: async (args) => (args[0] === 'api' ? viewer : listing),
    });
    expect((await service.list(project, 'mine')).kind).toBe('ready');
    const entered = new Gate(),
      release = new Gate();
    const gitText = git.gitText;
    vi.spyOn(git, 'gitText').mockImplementationOnce(async (...args) => {
      entered.open();
      await release.wait();
      return gitText(...args);
    });
    listing =
      source === 'fresh'
        ? { code: 0, stdout: JSON.stringify([listRow(8)]) }
        : { code: 1, stdout: '' };
    const pending = service.list(project, 'mine');
    await entered.wait();
    try {
      viewer = nextViewer;
    } finally {
      release.open();
    }
    expect(await pending).toMatchObject({
      kind: nextViewer.code === 4 ? 'gh_signed_out' : 'read_failed',
      lastObserved: null,
    });
    viewer = { code: 0, stdout: '101' };
    listing = { code: 1, stdout: '' };
    expect(await service.list(project, 'mine')).toMatchObject({
      kind: 'read_failed',
      lastObserved: null,
    });
  },
);

it('links the current review before the author in the project PR list and excludes forks, archived and replaced copies', async () => {
  const row = listRow(7);
  let response: GhResult | undefined;
  const f = await fixture(
    false,
    async () => response ?? { code: 0, stdout: JSON.stringify([row]) },
  );
  const list = () => f.automation.listProjectPullRequests('default', 'all');
  const author = await f.sessions.createSession({ projectId: 'default', title: 'Author' });
  assert(author.ok);
  const authorId = author.session.sessionId;
  const copy = await f.api.createWorktree(authorId);
  row.headRefName = f.git(
    '-C',
    join(f.root, 'copies', copy.bindingId, authorId),
    'branch',
    '--show-current',
  );
  const authorLink = { sessionId: authorId, title: 'Author', kind: 'author' };
  expect(await list()).toMatchObject({ items: [{ linkedSession: authorLink }] });
  const review = (await f.create()).body.session;
  expect(await list()).toMatchObject({
    items: [{ linkedSession: { sessionId: review.sessionId, kind: 'review' } }],
  });
  row.headRepository.name = 'other';
  expect(await list()).toMatchObject({ items: [{ isFork: true, linkedSession: null }] });
  row.headRepository.name = 'Widgets';
  expect(
    await f.sessions.updateSession(review.sessionId, {
      archived: true,
      expectedRevision: review.revision,
    }),
  ).toMatchObject({ ok: true });
  expect(await list()).toMatchObject({ items: [{ linkedSession: authorLink }] });
  const plan = await f.api.removalPlan(authorId);
  await f.api.removeWorktree(authorId, plan.copyGeneration, plan.lossConfirmation ?? undefined);
  const next = await f.api.createWorktree(authorId);
  expect(next.copyGeneration).toBeGreaterThan(copy.copyGeneration);
  f.git('-C', join(f.root, 'copies', next.bindingId, authorId), 'switch', '-qc', 'replacement');
  response = { code: 1, stdout: '', stderr: 'HTTP 403: rate limit exceeded' };
  expect(await list()).toMatchObject({
    kind: 'read_failed',
    lastObserved: { items: [{ linkedSession: null }] },
  });
  response = { code: 0, stdout: JSON.stringify([row]) };
  expect(await list()).toMatchObject({ items: [{ linkedSession: null }] });
  expect(f.db.prepare('SELECT count(*) FROM pull_request_watches').pluck().get()).toBe(0);
  expect(
    (await f.request('projects/default/inbox')).body.filter(
      (i: { kind: string }) => i.kind === 'pull_request',
    ),
  ).toEqual([]);
  expect(f.calls.filter((args) => args[1] === 'list')).toHaveLength(6);
});

it('reads the admitted PR comparison after refresh and refuses original apply on plan and command', async () => {
  const f = await fixture(false, undefined, async (_input, host) => {
    const permit = await host.prepareModelRequest();
    await host.modelRequestDispatched?.(permit.modelCallId);
    await host.observe({
      kind: 'model_completed',
      modelCallId: permit.modelCallId,
      text: 'Reviewed',
      usage: { inputTokens: null, outputTokens: 1 },
    });
    return { outcome: 'succeeded', finalTextModelCallId: permit.modelCallId };
  });
  const sessionId = (await f.create()).body.session.sessionId;
  const path = 'sessions/' + sessionId;
  const start = await f.request('runs', {
    schemaVersion: '0.1',
    commandId: 'pr_result',
    sessionId,
    brief: 'Read the change',
    choice: { modelProfile: 'model-a' },
    mode: 'mock',
  });
  expect(start.status).toBe(201);
  const runId = start.body.runId;
  await vi.waitFor(
    () => expect(f.server.coordinator.getSnapshot(runId).projection.status).toBe('succeeded'),
    { timeout: 30000 },
  );
  assert(f.api.runResultBundle);
  const bundle = await f.api.runResultBundle(sessionId, runId);
  expect(bundle).toMatchObject({
    source: 'pr_review',
    target: { sessionId, copyGeneration: 1 },
    reviewComparison: {
      baseTree: f.git('rev-parse', f.base + '^{tree}'),
      headTree: f.git('rev-parse', f.head + '^{tree}'),
      baseSha: f.base,
      headSha: f.head,
      mergeBase: f.base,
    },
    changes: { kind: 'snapshot' },
  });
  const recorded = await f.api.runResultBundle(sessionId, runId, { scope: 'run' });
  expect(recorded).toEqual({ ...bundle, sessionReview: null });
  expect(await f.request(path + '/integration-plan?runId=' + runId)).toMatchObject({
    status: 403,
    body: { error: { code: 'CAPABILITY_DENIED' } },
  });
  expect(
    await f.request(path + '/integrations', {
      operationId: 'pr_no_apply',
      scope: { kind: 'whole_copy', runId },
      target: bundle.target,
      copyTree: f.head,
      originalsHash: '0'.repeat(64),
      planDigest: '0'.repeat(64),
    }),
  ).toMatchObject({ status: 403, body: { error: { code: 'CAPABILITY_DENIED' } } });
  f.git('commit', '--allow-empty', '-qm', 'advance base');
  f.pr.baseRefOid = f.git('rev-parse', 'HEAD');
  expect(
    await f.request(path + '/pr-review/refresh', { operationId: 'refresh_result' }),
  ).toMatchObject({ status: 200, body: { copyGeneration: 2 } });
  expect(await f.api.runResultBundle(sessionId, runId)).toEqual(bundle);
  expect(await f.api.runResultBundle(sessionId, runId, { scope: 'run' })).toEqual(recorded);
  const original = await f.api.proofBrief(sessionId, 'en', {
    runId,
    readOnly: true,
    includeDetails: true,
  });
  expect(original).toMatchObject({
    baseTree: bundle.reviewComparison?.baseTree,
    headTree: bundle.reviewComparison?.headTree,
    details: {
      presentation: { run: { runId, matches: true } },
    },
  });
  expect(original.details?.files?.length).toBeGreaterThan(0);
}, 60000);

it('deletes all execution-review evidence owned by the conversation and preserves project and sibling reviews', async () => {
  const f = await fixture();
  await f.api.configure('default', { setupCommand: null, setupRevision: 1 });
  const check = { ...sourceCheck, argv: ['node', '--version'] };
  const dynamic = { ...sourceCheck, id: 'once', argv: ['sh', '-c', 'sh "$1"', 'entry', 'show.sh'] };
  writeChecks(f.original, [check, dynamic]);
  writeFileSync(join(f.original, 'show.sh'), 'echo checked\n');
  f.git('add', '-f', '.corral/checks.json', 'show.sh');
  f.git('commit', '-qm', 'review records');
  const project = f.files.sharedConfig.projectScope('default')!;
  const view = await f.automation.sharedConfig('default');
  await f.automation.trustSharedConfig('default', view.diskHash!);
  const copies = [];
  for (const title of ['Delete', 'Keep']) {
    const made = await f.sessions.createSession({ projectId: 'default', title });
    assert(made.ok);
    const id = made.session.sessionId;
    await f.api.createWorktree(id);
    const review = await f.automation.reviewSharedConfig(id);
    await f.automation.trustReviewSharedConfig(id, review.diskHash!);
    const { verificationId } = await f.api.verify(id, check.id);
    expect((await f.files.waitVerification(verificationId)).verdict).toBe('pass');
    const unasked = await f.request('sessions/' + id + '/verifications', {
      commandId: 'once',
      operationId: 'unasked_' + id,
    });
    expect(unasked.status).toBe(202);
    await f.files.waitVerification(unasked.body.verificationId);
    copies.push({ id, key: f.files.sharedConfig.sessionScope(id).key });
  }
  const [removed, kept] = copies;
  const rows = (table: string, key: string) =>
    Number(
      f.db
        .prepare('SELECT count(*) FROM ' + table + ' WHERE scope_key=?')
        .pluck()
        .get(key),
    );
  const tables = [
    'execution_review_scopes',
    'execution_review_versions',
    'registered_launch_records',
  ];
  const retained = tables.map((t) => rows(t, kept!.key));
  expect(retained.every((n) => n > 0)).toBe(true);
  const root = tables.map((t) => rows(t, project.key));
  const info = await f.request('sessions/' + removed!.id + '/deletion');
  await f.sessions.deleteSession(removed!.id, {
    expectedRevision: info.body.revision,
    copyGeneration: 1,
  });
  expect(tables.map((t) => rows(t, removed!.key))).toEqual([0, 0, 0]);
  expect(tables.map((t) => rows(t, kept!.key))).toEqual(retained);
  expect(tables.map((t) => rows(t, project.key))).toEqual(root);
  expect((await f.automation.reviewSharedConfig(kept!.id)).state).toBe('trusted');
}, 90000);

it('worktree cleanup removes the reviewed PR copy only after observing its pinned head merged', async () => {
  const f = await fixture();
  const id = (await f.create()).body.session.sessionId;
  const cleanup = new WorktreeCleanupApi({ baseUrl: f.server.url, fetch: f.call });
  const enable = async () => {
    const settings = await cleanup.settings();
    await cleanup.save({ ...settings, rules: { ...settings.rules, worktreeOnMerge: true } });
  };
  expect(await f.api.pullRequest(id, true)).toMatchObject({ pr: { state: 'open' } });
  await enable();
  await vi.waitFor(
    async () =>
      expect(await cleanup.receipts('default')).toContainEqual(
        expect.objectContaining({
          sessionId: id,
          outcome: 'kept',
          reasons: [{ kind: 'not_merged' }],
        }),
      ),
    { timeout: 10000 },
  );
  f.pr.state = 'MERGED';
  expect(await f.api.pullRequest(id, true)).toMatchObject({
    pr: { state: 'merged', headSha: f.head },
  });
  await enable();
  await vi.waitFor(
    async () => {
      const receipts = await cleanup.receipts('default');
      expect(receipts.length).toBeGreaterThanOrEqual(2);
      expect(receipts[0]).toMatchObject({ sessionId: id, rule: 'pr_merged', outcome: 'removed' });
    },
    { timeout: 10000 },
  );
  expect(await f.api.worktree(id)).toBeNull();
  expect((await f.sessions.getSession(id))?.reviewPrOrigin?.headSha).toBe(f.head);
}, 60000);
