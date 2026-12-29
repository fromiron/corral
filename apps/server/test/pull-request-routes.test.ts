import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  HttpSseTransport,
  ProjectAutomationApi,
  RestCorralRepository,
  WorkspacesApi,
} from '@corral/client';
import {
  CommandError,
  DEFAULT_PR_BODY_SETTINGS,
  PR_BLOCK_END,
  PR_BLOCK_START,
} from '@corral/contracts';
import { InProcessTransport, waitForProjection } from '@corral/core';
import { openReadOnlyDatabase } from '@corral/storage-sqlite';
import { runRequest, ScriptedAgentAdapter } from '@corral/testkit';
import { afterEach, expect, it, vi } from 'vitest';
import { startCorralServer } from '../src/index.ts';
import type { GhResult } from '../src/pull-requests/gh.ts';

// docs/specs/features/pull-requests.md over HTTP, with an injected gh and no model.

vi.setConfig({ testTimeout: 40_000 });
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanups.splice(0)) await close();
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@e', ...args], {
    cwd,
    encoding: 'utf8',
  }).trim();

it('reads the row, drafts from the commits and opens a PR once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'corral-pr-http-'));
  const original = join(root, 'original');
  execFileSync('git', ['init', '-q', '-b', 'main', original]);
  writeFileSync(join(original, 'a.txt'), 'one\n');
  git(original, 'add', '.');
  git(original, 'commit', '-qm', 'first');
  git(original, 'remote', 'add', 'origin', 'https://github.com/acme/widgets.git');
  git(original, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  git(original, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  const created: string[][] = [];
  let submittedBody = '';
  let bodyEdits = 0;
  let remoteHead: string | null = 'f'.repeat(40);
  let pushedHead = '';
  let open: unknown[] = [];
  let loseCreateResponse = false;
  const ghReads: string[][] = [];
  const gh = async (args: string[]): Promise<GhResult> => {
    if (args[1] === 'user') return { code: 0, stdout: 'viewer' };
    if (args[0] === 'api') ghReads.push(args);
    if (args[0] === 'api' && args.at(-1) === '.sha' && remoteHead)
      return { code: 0, stdout: remoteHead };
    if (args[1] === 'list') return { code: 0, stdout: JSON.stringify(open) };
    if (args[1] === 'view')
      return {
        code: 0,
        stdout: JSON.stringify({
          ...(open[0] as object),
          body: submittedBody,
          headRefOid: pushedHead,
          baseRefOid: git(original, 'rev-parse', 'HEAD'),
          author: { login: 'dev' },
          labels: [],
          reviewRequests: [],
          latestReviews: [],
          changedFiles: 1,
          additions: 1,
          deletions: 0,
        }),
      };
    if (args[1] === 'edit') {
      bodyEdits++;
      submittedBody = readFileSync(args[args.indexOf('--body-file') + 1] ?? '', 'utf8');
      return { code: 0, stdout: '' };
    }
    if (args[1] === 'create') {
      created.push(args);
      submittedBody = readFileSync(args[args.indexOf('--body-file') + 1] ?? '', 'utf8');
      open = [
        {
          number: 21,
          url: 'https://github.com/acme/widgets/pull/21',
          state: 'OPEN',
          isDraft: false,
          title: args[args.indexOf('--title') + 1],
          headRefName: args[args.indexOf('--head') + 1],
          headRefOid: pushedHead,
          baseRefName: 'main',
          headRepositoryOwner: { login: 'acme' },
          headRepository: { name: 'widgets' },
          updatedAt: '2026-11-25T00:00:00Z',
          statusCheckRollup: [],
          reviewDecision: '',
          mergeable: 'MERGEABLE',
        },
      ];
      if (loseCreateResponse) return { code: 'timeout', stdout: '' };
      return { code: 0, stdout: 'https://github.com/acme/widgets/pull/21\n' };
    }
    return { code: 1, stdout: '' };
  };
  const token = 'pull-request-http-fixture-0123456789abcdef';
  const server = await startCorralServer({
    workspace: join(root, 'workspace'),
    worktreeRoot: join(root, 'copies'),
    bootstrapToken: token,
    agents: new ScriptedAgentAdapter({ turns: 1 }),
    port: 0,
    gh,
  });
  cleanups.push(async () => {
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
  const repository = new RestCorralRepository(options);
  const workspaces = new WorkspacesApi(options);
  await workspaces.bind('default', original);
  const automation = new ProjectAutomationApi(options);
  expect(await automation.prImages('default')).toEqual({
    config: { mode: 'off' },
    originRepository: 'acme/widgets',
  });
  expect(ghReads).toEqual([]);
  const bad = await call(server.url + '/api/v1/projects/default/pr-images', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      mode: 'dedicated_repo',
      repository: 'https://example.org/a/b',
      branch: 'assets',
    }),
  });
  expect(bad.status).toBe(400);
  const { error } = await bad.json();
  expect(CommandError.parse(error)).toMatchObject({ reason: 'not_github' });
  expect(CommandError.safeParse({ ...error, reason: 'invalid reason' }).success).toBe(false);
  expect(
    await automation.savePrImages('default', {
      mode: 'dedicated_repo',
      repository: 'https://github.com/acme/images.git',
      branch: 'assets',
    }),
  ).toMatchObject({
    config: { repository: 'acme/images' },
    inspection: { errorReason: 'unreadable' },
  });
  expect(await automation.checkPrImages('default')).toMatchObject({
    inspection: { resolvedRepository: 'acme/images' },
  });
  await automation.savePrImages('default', { mode: 'off' });
  const made = await repository.createSession({ projectId: 'default', title: 'Login fix' });
  assert(made.ok);
  const sessionId = made.session.sessionId;
  await workspaces.createWorktree(sessionId);
  const copy = join(root, 'copies', readdirSync(join(root, 'copies'))[0] ?? '', sessionId);
  writeFileSync(join(copy, 'b.txt'), 'b\n');
  git(copy, 'add', 'b.txt');
  git(copy, 'commit', '-qm', 'Fix the login check');
  const head = git(copy, 'rev-parse', 'HEAD');
  pushedHead = head;
  const branch = git(copy, 'symbolic-ref', '--short', 'HEAD');

  expect(await workspaces.pullRequest(sessionId, true)).toMatchObject({
    kind: 'none',
    branch,
    base: 'main',
    action: 'push_and_open',
  });
  const tools = await call(`${server.url}/api/v1/harness/projects/default/tools`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      expectedRevision: 0,
      config: {
        checks: [{ id: 'types', name: 'Types', argv: ['node', 'check.mjs'], timeoutMs: 10000 }],
        lspServers: [],
      },
    }),
  });
  expect(tools.status).toBe(200);
  const brief = await workspaces.proofBrief(sessionId);
  expect(brief.headTree).toBe(git(copy, 'rev-parse', 'HEAD^{tree}'));
  expect(brief.baseTree).toBe(git(original, 'rev-parse', 'HEAD^{tree}'));
  expect(brief.visualCompare.provenance).toEqual({
    kind: 'unavailable',
    reason: 'scenario_not_configured',
  });
  expect(await workspaces.captureProofBrief(sessionId, 'unknown')).toEqual(brief.visualCompare);
  expect((await call(workspaces.proofCaptureImageUrl(sessionId, 'unknown'))).status).toBe(404);
  const draft = await workspaces.pullRequestDraft(sessionId, { operationId: 'pr_draft_1' });
  expect(draft).toMatchObject({
    title: 'Fix the login check',
    body: `## Summary\n\n- Fix the login check\n\n${PR_BLOCK_START}\nCorral evidence pending · head ${head.slice(0, 7)}\n${PR_BLOCK_END}`,
    summaryOrigin: { source: 'commits', model: null, inputCut: false },
    head: { branch, commit: head },
    source: 'commits',
  });
  expect(draft).toMatchObject({ base: 'main', repository: 'acme/widgets' });
  expect(draft.blockDigest).toMatch(/^[0-9a-f]{64}$/);
  await automation.savePrBody('default', {
    ...DEFAULT_PR_BODY_SETTINGS,
    testing: false,
    proofBrief: false,
    evidence: false,
  });
  const withoutEvidence = await workspaces.pullRequestDraft(sessionId, {
    operationId: 'pr_draft_without_evidence',
    via: 'one_click',
  });
  expect(withoutEvidence.body).toBe('## Summary\n\n- Fix the login check');
  await automation.savePrBody('default', DEFAULT_PR_BODY_SETTINGS);
  await expect(
    workspaces.pullRequestDraft(sessionId, { operationId: 'pr_draft_1', via: 'one_click' }),
  ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
  expect(
    await workspaces.pullRequestDraft(sessionId, { operationId: 'pr_draft_1', via: 'dialog' }),
  ).toEqual(draft);
  const request = {
    operationId: 'pr_open_1',
    title: 'Fix the login check',
    body: draft.body,
    head: { branch, commit: head },
    base: draft.base,
    repository: draft.repository,
    mergeBase: draft.mergeBase,
    ...(draft.blockDigest ? { blockDigest: draft.blockDigest } : {}),
  };
  const comparison = {
    head: request.head,
    base: request.base,
    repository: request.repository,
    mergeBase: request.mergeBase,
  };
  const readsBefore = ghReads.length;
  expect(await workspaces.checkPullRequestPush(sessionId, comparison)).toEqual({ ok: true });
  await expect(
    workspaces.checkPullRequestPush(sessionId, {
      ...comparison,
      head: { branch, commit: '0'.repeat(40) },
    }),
  ).rejects.toMatchObject({ code: 'REVISION_CONFLICT', reason: 'branch_moved' });
  git(original, 'remote', 'set-url', 'origin', 'https://github.com/someone/widgets.git');
  await expect(workspaces.checkPullRequestPush(sessionId, comparison)).rejects.toMatchObject({
    code: 'REVISION_CONFLICT',
    reason: 'repository_changed',
  });
  git(original, 'remote', 'set-url', 'origin', 'https://github.com/acme/widgets.git');
  expect(ghReads).toHaveLength(readsBefore);
  await expect(
    workspaces.openPullRequest(sessionId, {
      ...request,
      operationId: 'pr_open_plain',
      body: '## Summary\n\nNo proof section',
    }),
  ).rejects.toThrow(/remote PR head moved/);
  await expect(workspaces.openPullRequest(sessionId, request)).rejects.toThrow(
    /remote PR head moved/,
  );
  expect(created).toHaveLength(0);
  remoteHead = head;
  loseCreateResponse = true;
  await expect(workspaces.openPullRequest(sessionId, request)).rejects.toMatchObject({
    code: 'REQUEST_OUTCOME_UNKNOWN',
  });
  loseCreateResponse = false;
  const madePr = open;
  open = [];
  await expect(workspaces.openPullRequest(sessionId, request)).rejects.toMatchObject({
    code: 'REQUEST_OUTCOME_UNKNOWN',
  });
  await expect(
    workspaces.openPullRequest(sessionId, { ...request, title: 'Changed' }),
  ).rejects.toMatchObject({
    code: 'REVISION_CONFLICT',
  });
  open = madePr;
  expect(await workspaces.openPullRequest(sessionId, request)).toMatchObject({
    pr: { number: 21, state: 'open' },
  });
  expect(await workspaces.openPullRequest(sessionId, request)).toMatchObject({
    pr: { number: 21 },
  });
  expect(created).toHaveLength(1);
  expect(submittedBody).toBe(draft.body);
  await vi.waitFor(
    async () => {
      const watch = await call(`${server.url}/api/v1/sessions/${sessionId}/pull-request/watch`);
      expect(await watch.json()).toMatchObject({ number: 21 });
    },
    { timeout: 10_000, interval: 100 },
  );
  expect(await workspaces.pullRequest(sessionId, false)).toMatchObject({
    kind: 'open',
    pr: { number: 21 },
  });
  expect(await workspaces.pullRequest(sessionId, true)).toMatchObject({
    kind: 'open',
    pr: { number: 21 },
  });
  expect(await workspaces.pullRequestPassive(sessionId)).toMatchObject({
    kind: 'open',
    head,
    pr: { number: 21, headSha: head },
    wakes: [],
  });
  await expect(
    workspaces.openPullRequest(sessionId, {
      ...request,
      operationId: 'pr_open_2',
      head: { branch, commit: '0'.repeat(40) },
    }),
  ).rejects.toMatchObject({ code: 'REVISION_CONFLICT', reason: 'branch_moved' });
  await expect(
    workspaces.openPullRequest(sessionId, { ...request, operationId: 'pr_open_3' }),
  ).resolves.toMatchObject({ pr: { number: 21 } });
  expect(created).toHaveLength(1);
  const personBody = '## Summary\n\nEdited on GitHub.';
  submittedBody = personBody;
  const addBlock = (number: number) =>
    call(`${server.url}/api/v1/sessions/${sessionId}/pull-request/evidence-block`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ number }),
    });
  expect((await addBlock(99)).status).toBe(409);
  expect(bodyEdits).toBe(0);
  const added = await addBlock(21);
  expect(await added.json()).toEqual({ state: 'written' });
  expect(bodyEdits).toBe(1);
  expect(submittedBody.startsWith(personBody.trimEnd() + '\n\n' + PR_BLOCK_START)).toBe(true);
  expect(await (await addBlock(21)).json()).toEqual({ state: 'written' });
  expect(bodyEdits).toBe(1);
  expect(await workspaces.pullRequest(sessionId, false)).toMatchObject({
    kind: 'open',
    evidenceBlock: { state: 'written', headSha: head },
  });
  const recording = await server.coordinator.startRun(
    runRequest({
      commandId: 'proof_export',
      mode: 'mock',
      sessionId,
    }),
  );
  assert(recording.runId);
  const captured = await workspaces.proofBrief(sessionId);
  const exported = await new HttpSseTransport(options).exportRun(recording.runId);
  if (exported.visibility !== 'public') throw new Error('Expected a redacted public record');
  expect(exported.proofBrief).toMatchObject({
    headTree: captured.headTree,
    baseTree: captured.baseTree,
    overallProvenance: { kind: captured.overallProvenance.kind },
  });
  expect(JSON.stringify(exported.proofBrief)).not.toContain('Cite sources.');

  const comparisonGroup = await workspaces.compareLaunch(sessionId, {
    commandId: 'compare_for_pr',
    prompt: 'Compare this change without publishing the request.',
    choices: ['model-a', 'model-b', 'model-a'].map((modelProfile) => ({ modelProfile })),
    mode: 'mock',
  });
  const comparisonSide = comparisonGroup.sides[2];
  assert(comparisonSide?.runId);
  for (const side of comparisonGroup.sides) {
    assert(side.runId);
    await waitForProjection(new InProcessTransport(server.coordinator), side.runId, (run) =>
      ['succeeded', 'failed', 'cancelled'].includes(run.status),
    );
  }
  const comparisonCopy = join(
    root,
    'copies',
    readdirSync(join(root, 'copies'))[0] ?? '',
    comparisonSide.sessionId,
  );
  git(comparisonCopy, 'add', '.');
  git(comparisonCopy, 'commit', '-qm', 'Apply the selected attempt');
  const comparisonTree = git(comparisonCopy, 'rev-parse', 'HEAD^{tree}');
  await vi.waitFor(
    async () =>
      expect(
        await workspaces.runResultBundle?.(comparisonSide.sessionId, comparisonSide.runId!),
      ).toMatchObject({
        changes: { kind: 'snapshot', to: comparisonTree },
      }),
    { timeout: 10_000 },
  );
  const db = openReadOnlyDatabase(join(root, 'workspace', '.corral-state', 'corral.db'));
  try {
    await vi.waitFor(
      () =>
        expect(
          db
            .prepare('SELECT run_id FROM pr_block_inputs WHERE session_id=? AND end_tree=?')
            .pluck()
            .get(comparisonSide.sessionId, comparisonTree),
        ).toBe(comparisonSide.runId),
      { timeout: 10_000 },
    );
  } finally {
    db.close();
  }
  const comparedDraft = await workspaces.pullRequestDraft(comparisonSide.sessionId, {
    operationId: 'pr_draft_compared',
    via: 'one_click',
  });
  expect(comparedDraft.body).toContain('Attempt C of 3');
  expect(comparedDraft.body).toContain('same start snapshot');
  expect(comparedDraft.body).toContain('| **C** |');
  for (const side of comparisonGroup.sides)
    expect(comparedDraft.body).toContain('`' + side.runId + '`');
  expect(comparedDraft.body).not.toContain('without publishing the request');
  open = [];
  remoteHead = pushedHead = comparedDraft.head.commit;
  const openedComparison = await workspaces.openPullRequest(comparisonSide.sessionId, {
    operationId: 'pr_open_compared',
    title: comparedDraft.title,
    body: comparedDraft.body,
    head: comparedDraft.head,
    base: comparedDraft.base,
    repository: comparedDraft.repository,
    mergeBase: comparedDraft.mergeBase,
    ...(comparedDraft.blockDigest ? { blockDigest: comparedDraft.blockDigest } : {}),
  });
  expect(openedComparison).toMatchObject({ pr: { number: 21 } });
  expect(created).toHaveLength(2);
  expect(submittedBody).toContain('Attempt C of 3');
  expect(submittedBody).toContain('| **C** |');
  expect(submittedBody).not.toContain('without publishing the request');
});

it('drafts a sub-session PR from where its copy forked from the parent, and forgets the parent once the copy is made again', async () => {
  const root = mkdtempSync(join(tmpdir(), 'corral-pr-fork-'));
  const original = join(root, 'original');
  execFileSync('git', ['init', '-q', '-b', 'main', original]);
  writeFileSync(join(original, 'a.txt'), 'one\n');
  git(original, 'add', '.');
  git(original, 'commit', '-qm', 'first');
  git(original, 'remote', 'add', 'origin', 'https://github.com/acme/widgets.git');
  git(original, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  git(original, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  const gh = async (args: string[]): Promise<GhResult> =>
    args[1] === 'list' ? { code: 0, stdout: '[]' } : { code: 1, stdout: '' };
  const token = 'pull-request-fork-fixture-0123456789abcdef';
  const server = await startCorralServer({
    workspace: join(root, 'workspace'),
    worktreeRoot: join(root, 'copies'),
    bootstrapToken: token,
    agents: new ScriptedAgentAdapter({ turns: 1 }),
    port: 0,
    gh,
  });
  cleanups.push(async () => {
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
  const repository = new RestCorralRepository(options);
  const workspaces = new WorkspacesApi(options);
  await workspaces.bind('default', original);
  const made = await repository.createSession({ projectId: 'default', title: 'Login rework' });
  assert(made.ok);
  const parentId = made.session.sessionId;
  await workspaces.createWorktree(parentId);
  const copyOf = (sessionId: string) =>
    join(root, 'copies', readdirSync(join(root, 'copies'))[0] ?? '', sessionId);
  const parentCopy = copyOf(parentId);
  writeFileSync(join(parentCopy, 'p.txt'), 'parent\n');
  git(parentCopy, 'add', 'p.txt');
  git(parentCopy, 'commit', '-qm', 'Parent change');
  const forkCommit = git(parentCopy, 'rev-parse', 'HEAD');
  writeFileSync(join(parentCopy, 'draft.txt'), 'not committed\n');
  const { sessionId } = await workspaces.openSubSession(parentId, {
    commandId: 'sub_fork_1',
    title: 'Login rework child',
  });
  const childCopy = copyOf(sessionId);
  writeFileSync(join(childCopy, 'c.txt'), 'child\n');
  git(childCopy, 'add', 'c.txt');
  git(childCopy, 'commit', '-qm', 'Child change');
  const brief = await workspaces.proofBrief(sessionId);
  const draft = await workspaces.pullRequestDraft(sessionId, { operationId: 'pr_draft_fork' });
  expect(draft.inheritedFromParent).toEqual({
    commits: 1,
    parentSessionId: parentId,
    parentTitle: 'Login rework',
    forkCommit,
    baseTree: brief.baseTree,
  });
  expect(brief.baseTree).not.toBe(git(parentCopy, 'rev-parse', `${forkCommit}^{tree}`));
  const parentBranch = git(parentCopy, 'symbolic-ref', '--short', 'HEAD');
  git(original, 'update-ref', `refs/remotes/origin/${parentBranch}`, forkCommit);
  const parentObserved = () =>
    execFileSync(
      'git',
      ['for-each-ref', '--format=%(objectname)', `refs/corral/${parentId}/latest`],
      {
        cwd: parentCopy,
        encoding: 'utf8',
      },
    ).trim();
  const observed = parentObserved();
  writeFileSync(join(parentCopy, 'later.txt'), 'later\n');
  expect(await workspaces.pullRequest(sessionId, true)).toMatchObject({
    baseOptions: [
      { branch: 'main', parent: null },
      { branch: parentBranch, parent: { sessionId: parentId, title: 'Login rework' } },
    ],
  });
  expect(parentObserved()).toBe(observed);
  for (const base of ['--upload-pack=touch', 'HEAD']) {
    const badBase = await call(`${server.url}/api/v1/sessions/${sessionId}/pull-request/draft`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ operationId: 'pr_draft_bad', base }),
    });
    expect(badBase.status).toBe(400);
    expect((await badBase.json()).error).toMatchObject({ code: 'SCHEMA_INVALID' });
  }
  expect(
    await workspaces.pullRequestDraft(sessionId, {
      operationId: 'pr_draft_parent',
      base: parentBranch,
    }),
  ).toMatchObject({
    base: parentBranch,
    mergeBase: forkCommit,
    inheritedFromParent: { commits: 0, forkCommit },
  });
  const removal = await workspaces.removalPlan(sessionId);
  await workspaces.removeWorktree(
    sessionId,
    removal.copyGeneration,
    removal.lossConfirmation ?? undefined,
  );
  await workspaces.createWorktree(sessionId);
  writeFileSync(join(copyOf(sessionId), 'd.txt'), 'again\n');
  git(copyOf(sessionId), 'add', 'd.txt');
  git(copyOf(sessionId), 'commit', '-qm', 'Child again');
  expect(
    await workspaces.pullRequestDraft(sessionId, { operationId: 'pr_draft_again' }),
  ).not.toHaveProperty('inheritedFromParent');
});

it('forgets the parent for a copy made again on the very tree the sub-session started from', async () => {
  const root = mkdtempSync(join(tmpdir(), 'corral-pr-again-'));
  const original = join(root, 'original');
  execFileSync('git', ['init', '-q', '-b', 'main', original]);
  writeFileSync(join(original, 'a.txt'), 'one\n');
  git(original, 'add', '.');
  git(original, 'commit', '-qm', 'first');
  git(original, 'remote', 'add', 'origin', 'https://github.com/acme/widgets.git');
  git(original, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  git(original, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  const token = 'pull-request-again-fixture-0123456789abcdef';
  const server = await startCorralServer({
    workspace: join(root, 'workspace'),
    worktreeRoot: join(root, 'copies'),
    bootstrapToken: token,
    agents: new ScriptedAgentAdapter({ turns: 1 }),
    port: 0,
    gh: async (args: string[]): Promise<GhResult> =>
      args[1] === 'list' ? { code: 0, stdout: '[]' } : { code: 1, stdout: '' },
  });
  cleanups.push(async () => {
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
  const repository = new RestCorralRepository(options);
  const workspaces = new WorkspacesApi(options);
  await workspaces.bind('default', original);
  const made = await repository.createSession({ projectId: 'default', title: 'Login rework' });
  assert(made.ok);
  await workspaces.createWorktree(made.session.sessionId);
  const { sessionId } = await workspaces.openSubSession(made.session.sessionId, {
    commandId: 'sub_again_1',
    title: 'Login rework child',
  });
  const copyOf = () => join(root, 'copies', readdirSync(join(root, 'copies'))[0] ?? '', sessionId);
  const commit = (name: string) => {
    writeFileSync(join(copyOf(), name), `${name}\n`);
    git(copyOf(), 'add', name);
    git(copyOf(), 'commit', '-qm', `Add ${name}`);
  };
  commit('c.txt');
  const first = await workspaces.pullRequestDraft(sessionId, { operationId: 'pr_draft_first' });
  expect(first.inheritedFromParent).toMatchObject({ commits: 0, parentTitle: 'Login rework' });
  const baseTree = (await workspaces.proofBrief(sessionId)).baseTree;
  const removal = await workspaces.removalPlan(sessionId);
  await workspaces.removeWorktree(
    sessionId,
    removal.copyGeneration,
    removal.lossConfirmation ?? undefined,
  );
  await workspaces.createWorktree(sessionId);
  expect((await workspaces.proofBrief(sessionId)).baseTree).toBe(baseTree);
  commit('d.txt');
  expect(
    await workspaces.pullRequestDraft(sessionId, { operationId: 'pr_draft_again' }),
  ).not.toHaveProperty('inheritedFromParent');
});

it('keeps one set of PR body switches per project and never calls gh for them', async () => {
  const root = mkdtempSync(join(tmpdir(), 'corral-pr-body-'));
  const ghCalls: string[][] = [];
  const token = 'pull-request-body-fixture-0123456789abcdef';
  const server = await startCorralServer({
    workspace: join(root, 'workspace'),
    worktreeRoot: join(root, 'copies'),
    bootstrapToken: token,
    agents: new ScriptedAgentAdapter({ turns: 1 }),
    port: 0,
    gh: async (args: string[]): Promise<GhResult> => {
      ghCalls.push(args);
      return { code: 1, stdout: '' };
    },
  });
  cleanups.push(async () => {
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
  const made = await new RestCorralRepository(options).createProject({ name: 'Other' });
  assert(made.ok);
  const other = made.project.projectId;
  const automation = new ProjectAutomationApi(options);
  expect(await automation.prBody('default')).toEqual({ settings: DEFAULT_PR_BODY_SETTINGS });

  const changed = { ...DEFAULT_PR_BODY_SETTINGS, attempts: false, decisionOnOneClick: true };
  expect(await automation.savePrBody('default', changed)).toEqual({ settings: changed });
  expect(await automation.prBody('default')).toEqual({ settings: changed });
  expect(await automation.prBody(other)).toEqual({ settings: DEFAULT_PR_BODY_SETTINGS });

  const again = { ...changed, attempts: true };
  expect(await automation.savePrBody('default', again)).toEqual({ settings: again });
  expect(await automation.prBody('default')).toEqual({ settings: again });

  const put = (projectId: string, body: unknown) =>
    call(`${server.url}/api/v1/projects/${projectId}/pr-body`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const { attempts: _attempts, ...partial } = changed;
  for (const body of [partial, { ...changed, extra: true }, { ...changed, testing: 'yes' }]) {
    const refused = await put('default', body);
    expect(refused.status).toBe(400);
    expect(CommandError.parse((await refused.json()).error).code).toBe('SCHEMA_INVALID');
  }
  expect(await automation.prBody('default')).toEqual({ settings: again });

  const missingRead = await call(`${server.url}/api/v1/projects/no-such-project/pr-body`);
  expect(missingRead.status).toBe(404);
  expect(CommandError.parse((await missingRead.json()).error).code).toBe('TARGET_NOT_FOUND');
  const missingWrite = await put('no-such-project', changed);
  expect(missingWrite.status).toBe(404);
  expect(CommandError.parse((await missingWrite.json()).error).code).toBe('TARGET_NOT_FOUND');
  expect(ghCalls).toEqual([]);
});
