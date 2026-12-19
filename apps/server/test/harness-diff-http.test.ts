import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  HarnessApi,
  HttpSseTransport,
  ProjectAutomationApi,
  RestCorralRepository,
  WorkspacesApi,
} from '@corral/client';
import { emptyProjection } from '@corral/core';
import { openDatabase, SqliteRunStore } from '@corral/storage-sqlite';
import { runSnapshot, ScriptedAgentAdapter } from '@corral/testkit';
import { expect, onTestFinished, test, vi } from 'vitest';
import { startCorralServer } from '../src/app.ts';
import { FAKE_PROFILES, type fakeOpenAI } from '../src/testing.ts';

const content = '---\nname: source-check\ndescription: Read the source.\n---\nKeep citations.';

async function harnessFixture(fake?: ReturnType<typeof fakeOpenAI>) {
  const root = mkdtempSync(join(tmpdir(), 'corral-harness-http-')),
    sourceDir = join(root, 'source'),
    workspace = join(root, 'workspace');
  vi.stubEnv('CORRAL_CONFIG_DIR', join(root, 'private'));
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const token = 'phase-two-fixture-bootstrap-token';
  const server = await startCorralServer({
    workspace,
    worktreeRoot: join(root, 'copies'),
    bootstrapToken: token,
    ...(fake ? { live: { ...fake.live, defaultProfiles: async () => FAKE_PROFILES } } : {}),
    agents: new ScriptedAgentAdapter({ turns: 1 }),
    externalAgentProber: async () => ({ probeState: 'ready', detectedVersion: '1.0.0' }),
  });
  const db = openDatabase(join(workspace, '.corral-state/corral.db'));
  onTestFinished(async () => {
    db.close();
    await server.close();
    rmSync(root, { recursive: true, force: true });
  });
  const login = await fetch(server.url + '/api/v1/session', {
    method: 'POST',
    headers: { origin: server.url, 'content-type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  const cookie = login.headers.get('set-cookie')?.split(';')[0] ?? '';
  const options = {
    baseUrl: server.url,
    fetch: ((url, init) => {
      const headers = new Headers(init?.headers);
      headers.set('origin', server.url);
      headers.set('cookie', cookie);
      return fetch(url, { ...init, headers });
    }) as typeof fetch,
  };
  const api = new ProjectAutomationApi(options),
    files = new WorkspacesApi(options),
    library = new HarnessApi(options),
    repo = new RestCorralRepository(options);
  execFileSync('git', ['init', '-q', sourceDir]);
  mkdirSync(join(sourceDir, '.corral'));
  const check = { id: 'test', name: 'Test', argv: ['pwd'], timeoutMs: 3000 };
  const checksFile = join(sourceDir, '.corral/checks.json');
  writeFileSync(checksFile, JSON.stringify([check]));
  execFileSync('git', ['-C', sourceDir, 'add', '.']);
  execFileSync('git', [
    '-C',
    sourceDir,
    '-c',
    'user.name=test',
    '-c',
    'user.email=test@local',
    'commit',
    '-qm',
    'seed',
  ]);
  await files.bind('default', sourceDir);
  const created = await repo.createSession({
    projectId: 'default',
    title: 'Fixture',
  });
  if (!created.ok) throw new Error(created.message);
  const session = created.session.sessionId;
  await files.createWorktree(session);
  const store = new SqliteRunStore(db),
    projection = emptyProjection('run_fixture');
  projection.status = 'succeeded';
  const snapshot = runSnapshot({ criteriaVersionId: 'criteria' });
  projection.requestId = snapshot.requestId;
  projection.output = { artifactVersionIds: ['artifact'] };
  projection.currentCriteriaVersionId = snapshot.criteriaVersionId;
  store.insertRun({ runId: projection.runId, sessionId: session, projection, snapshot });
  store.putWorkRequest({
    requestId: snapshot.requestId,
    sessionId: session,
    commandId: 'cmd',
    input: snapshot.input,
    options: { mode: 'mock', choice: { modelProfile: snapshot.main.modelProfile } },
    round: 1,
    revision: 1,
    phase: 'needs_revision',
    paused: false,
    runIds: [projection.runId],
    currentRunId: projection.runId,
    maxContinuations: 0,
    remainingContinuations: 0,
    reviews: [
      {
        attemptId: 'review',
        criteriaVersionId: 'criteria',
        modelProfile: 'model-a',
        target: { runId: projection.runId, artifactVersionId: 'artifact' },
        status: 'submitted',
        submission: {
          attemptId: 'review',
          artifactVersionId: 'artifact',
          criteriaVersionId: 'criteria',
          verdict: 'revise',
          summary: 'Review references.',
          evidenceRefs: ['artifact'],
          findings: [{ criterion: 1, issue: 'Check the source.', evidenceRefs: ['artifact'] }],
        },
      },
    ],
  });
  const original = store.getRun(projection.runId);
  const target = { kind: 'worktree', path: 'guidance.md' } as const;
  const copy = db
    .prepare('SELECT worktree_path FROM session_worktrees WHERE session_id=?')
    .pluck()
    .get(session) as string;

  if (!original) throw new Error('Missing source run');
  return {
    repo,
    api,
    files,
    library,
    options,
    server,
    db,
    sourceDir,
    check,
    checksFile,
    projection,
    session,
    store,
    original,
    target,
    copy,
  };
}
test('authenticated SDK trusts only reviewed bytes, creates new Paddock and library revisions and retains original run', async () => {
  const {
    repo,
    api,
    library,
    check,
    checksFile,
    projection,
    session,
    store,
    original,
    target,
    copy,
    sourceDir,
  } = await harnessFixture();
  const agent = await api.registerExternalAgent({
    name: 'Fixture',
    preset: 'custom',
    command: ['fixture'],
  });
  expect((await api.externalAgents()).agents).toEqual([agent]);
  expect((await api.checkExternalAgent(agent.agentId)).probeState).toBe('ready');
  expect((await api.updateExternalAgent(agent.agentId, ['changed'])).probeState).toBe(
    'not_checked',
  );
  await api.removeExternalAgent(agent.agentId);
  const inspected = await api.sharedConfig('default');
  expect(inspected.state).toBe('untrusted');
  await api.trustSharedConfig('default', inspected.diskHash!);
  expect((await library.inspectProjectTool('default', 'check', 'test')).trustedAt).toEqual(
    expect.any(String),
  );
  writeFileSync(checksFile, JSON.stringify([{ ...check, argv: ['date'] }]));
  await expect(api.trustSharedConfig('default', inspected.diskHash!)).rejects.toMatchObject({
    status: 409,
    code: 'REVISION_CONFLICT',
  });
  expect((await api.sharedConfig('default')).trustedItems).toMatchObject([
    { kind: 'check', definition: check },
  ]);
  await api.revokeSharedConfig('default');
  expect((await library.projectTools('default'))?.checks).toEqual([]);
  const source = {
    kind: 'finding',
    runId: projection.runId,
    attemptId: 'review',
    criterion: 1,
  } as const;
  await expect(
    api.createHarnessProposal(session, { source: { ...source, attemptId: 'another' }, target }),
  ).rejects.toMatchObject({ status: 404 });
  await expect(
    api.createHarnessProposal(session, { source: { ...source, criterion: 2 }, target }),
  ).rejects.toMatchObject({ status: 404 });
  const first = await api.createHarnessProposal(session, { source, target }),
    stale = await api.createHarnessProposal(session, { source, target });
  await api.editHarnessProposal(session, first.proposalId, 'Always cite the source.');
  const applied = await api.applyHarnessProposal(session, first.proposalId, 'request_guidance');
  expect(readFileSync(join(copy, target.path), 'utf8')).toBe('Always cite the source.');
  expect(await api.applyHarnessProposal(session, first.proposalId, 'request_guidance')).toEqual(
    applied,
  );
  await expect(
    api.applyHarnessProposal(session, stale.proposalId, 'request_stale'),
  ).rejects.toMatchObject({ status: 409 });
  expect((await api.dismissHarnessProposal(session, stale.proposalId)).status).toBe('dismissed');
  const reviewed = await library.reviewDocument({ kind: 'skill', name: 'Source check', content });
  const installed = await library.install(reviewed.reviewId);
  const key = { kind: 'skill', entry: 'skills/SKILL.md', resourceHash: installed.hash } as const;
  const skill = await api.createHarnessProposal(session, {
    source,
    target: { kind: 'skill', key },
  });
  const changed = await api.applyHarnessProposal(session, skill.proposalId, 'request_skill');
  expect((await library.readEntry(key)).content).toBe(content);
  expect(
    (await library.readEntry({ ...key, resourceHash: String(changed.resultRevision) })).content,
  ).toBe(skill.text);
  const edit = await api.createHarnessProposal(session, {
    source,
    target: { kind: 'worktree', path: '.corral/skills/fix/SKILL.md' },
  });
  await api.applyHarnessProposal(session, edit.proposalId, 'request_worktree');
  expect((await api.harnessProposals(session)).length).toBe(4);
  const fixture = {
    id: 'source-check',
    name: 'Check sources',
    whatWentWrong: 'No citation.',
    passesWhen: 'Contains a source.',
  };
  await expect(
    api.createRegressionEval(session, {
      ...fixture,
      source: { runId: projection.runId, stepId: 'missing_execution' },
    }),
  ).rejects.toMatchObject({ status: 404 });
  const evalCase = await api.createRegressionEval(session, {
    ...fixture,
    source: { runId: projection.runId },
  });
  expect(evalCase.status).toBe('not_run');
  expect(await api.regressionEvals(session)).toEqual([evalCase]);
  expect(readFileSync(join(copy, '.corral/skills/fix/SKILL.md'), 'utf8')).toBe(edit.text);
  expect(execFileSync('git', ['-C', copy, 'rev-parse', 'HEAD'], { encoding: 'utf8' })).toBe(
    execFileSync('git', ['-C', sourceDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }),
  );
  expect(store.getRun(projection.runId)).toEqual(original);
}, 60000);

test('project experience requires distinct matching sessions, stays private and uses the existing proposal safeguards', async () => {
  const {
    repo,
    api,
    files,
    library,
    options,
    server,
    db,
    sourceDir,
    check,
    projection,
    session,
    store,
    original,
    target,
    copy,
  } = await harnessFixture();
  const { binding, identity } = db
    .prepare<[string], { binding: string; identity: string }>(
      'SELECT binding_id binding, original_id identity FROM result_copy_lineage WHERE session_id=?',
    )
    .get(session)!;
  const projectB = await repo.createProject({ name: 'Other' });
  if (!projectB.ok) throw new Error(projectB.message);
  const other = projectB.project.projectId;
  await files.bind(other, sourceDir);
  const peer = async (projectId: string, runId: string) => {
    const result = await repo.createSession({ projectId, title: runId });
    if (!result.ok) throw new Error(result.message);
    const sessionId = result.session.sessionId;
    const projection = emptyProjection(runId);
    projection.status = 'succeeded';
    store.insertRun({
      sessionId,
      runId,
      projection,
      snapshot: { ...original.snapshot, requestId: `request_${runId}` },
    });
    return sessionId;
  };
  const secondSession = await peer('default', 'run_second');
  await files.createWorktree(secondSession);
  const outside = await peer(other, 'run_other');
  for (const [sessionId, runId] of [
    [session, projection.runId],
    [secondSession, 'run_second'],
  ] as const)
    db.prepare(`INSERT INTO result_run_targets(run_id,session_id,source,target_json,lineage_json,project_id,observation_id,original_id)
        VALUES(?,?,'worktree',?,'[]','default',?,?)`).run(
      runId,
      sessionId,
      JSON.stringify({ projectId: 'default', sessionId, bindingId: binding, copyGeneration: 1 }),
      'end_' + runId,
      identity,
    );
  const unsafe = 'sk-secret Bearer private /home/user C:\\Users\\test';
  const originalCheck = { ...check, name: unsafe, argv: ['node', unsafe] };
  let tick = 0;
  const time = () => new Date(1000 * ++tick).toISOString();
  const observe = (
    sessionId: string,
    runId: string,
    pass: boolean,
    fp = 'a',
    command = originalCheck,
  ) => {
    const verificationId = 'check_' + tick;
    const started = time(),
      ended = time();
    const report = {
      verificationId,
      sessionId,
      owner: { kind: 'background', runId },
      commandId: command.id,
      fingerprint: fp.repeat(64),
      configRevision: 1,
      state: 'completed',
      cleanupConfirmed: true,
      verdict: pass ? 'pass' : 'fail',
      output: { text: 'UNTRUSTED STDOUT ' + unsafe },
    };
    db.prepare(`INSERT INTO verifications(id,session_id,command_id,command_json,tree,timed_out,output_tail,state,started_at,ended_at,report_json)
        VALUES(?,?,?,?,'tree',0,?,?,?,?,?)`).run(
      verificationId,
      sessionId,
      command.id,
      JSON.stringify(command),
      unsafe,
      pass ? 'passed' : 'failed',
      started,
      ended,
      JSON.stringify(report),
    );
    return verificationId;
  };
  const firstFailure = observe(session, projection.runId, false);
  observe(session, projection.runId, true);
  const list = () => api.listExperienceCandidates('default');
  const response = await options.fetch(
    server.url + '/api/v1/projects/default/experience-candidates',
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual([]);
  observe(secondSession, 'run_second', false, 'b');
  observe(secondSession, 'run_second', true, 'b');
  observe(secondSession, 'run_second', false, 'a', { ...originalCheck, argv: ['different'] });
  observe(secondSession, 'run_second', true, 'a', { ...originalCheck, argv: ['different'] });
  expect(await list()).toEqual([]);
  observe(secondSession, 'run_second', false);
  db.prepare(
    `INSERT INTO command_operations VALUES('cmd',?,'run_second','hash','{}',?,'completed',?,'before','after',?,?)`,
  ).run(
    secondSession,
    JSON.stringify({
      workspaceBindingId: binding,
      executable: '/home/user/bin/pnpm',
      command: unsafe,
    }),
    JSON.stringify({ cleanupConfirmed: true, output: { text: unsafe } }),
    time(),
    time(),
  );
  const success = observe(secondSession, 'run_second', true);
  const [candidate] = await list();
  expect(candidate).toMatchObject({
    commandId: 'test',
    recoveryCount: 2,
    disconfirmCount: 0,
    evidence: [
      { sessionId: session, failure: { verificationId: firstFailure } },
      {
        sessionId: secondSession,
        recovery: { runId: 'run_second', verificationId: success },
        programs: ['pnpm'],
      },
    ],
  });
  if (!candidate) throw new Error('Missing experience candidate');
  const candidateId = candidate.candidateId;
  const forbidden = /sk-secret|Bearer|private|home|Users|UNTRUSTED|STDOUT/;
  expect(JSON.stringify(candidate)).not.toMatch(forbidden);
  observe(secondSession, 'run_second', false);
  observe(secondSession, 'run_second', false);
  expect(await list()).toMatchObject([{ candidateId, recoveryCount: 2, disconfirmCount: 2 }]);
  expect(await api.listExperienceCandidates(other, true)).toEqual([]);
  const experience = { kind: 'experience', candidateId, runId: projection.runId } as const;
  const input = { source: experience, target: { kind: 'worktree', path: 'AGENTS.md' } } as const;
  await expect(
    api.createHarnessProposal(outside, {
      ...input,
      source: { ...experience, runId: 'run_other' },
    }),
  ).rejects.toMatchObject({ status: 404 });
  await expect(api.dismissExperienceCandidate(other, candidateId)).rejects.toMatchObject({
    status: 404,
  });
  const beforeDismiss = await api.createHarnessProposal(session, input);
  await api.dismissExperienceCandidate('default', candidateId);
  expect(await list()).toEqual([]);
  expect(await api.listExperienceCandidates('default', true)).toMatchObject([
    { candidateId, dismissed: true },
  ]);
  await expect(api.createHarnessProposal(session, input)).rejects.toMatchObject({ status: 404 });
  await expect(
    api.applyHarnessProposal(session, beforeDismiss.proposalId, 'blocked'),
  ).rejects.toMatchObject({ status: 404 });
  await api.restoreExperienceCandidate('default', candidateId);
  expect(await list()).toMatchObject([{ candidateId, dismissed: false }]);
  const draft = await api.createHarnessProposal(session, input);
  expect(draft.text).toContain('test');
  expect(draft.text).toContain('pnpm');
  expect(draft.text).not.toMatch(forbidden);
  const edited = await api.editHarnessProposal(
    session,
    draft.proposalId,
    'Check dependencies first.',
  );
  const result = await api.applyHarnessProposal(session, draft.proposalId, 'apply_experience');
  await api.dismissExperienceCandidate('default', candidateId);
  expect(await api.applyHarnessProposal(session, draft.proposalId, 'apply_experience')).toEqual(
    result,
  );
  await api.restoreExperienceCandidate('default', candidateId);
  expect(readFileSync(join(copy, 'AGENTS.md'), 'utf8')).toBe(edited.text);
  await expect(
    api.applyHarnessProposal(session, beforeDismiss.proposalId, 'stale_experience'),
  ).rejects.toMatchObject({ status: 409 });
  const guidance = await api.createHarnessProposal(session, { source: experience, target });
  const staleGuidance = await api.createHarnessProposal(session, { source: experience, target });
  await api.applyHarnessProposal(session, guidance.proposalId, 'apply_revision');
  await expect(
    api.applyHarnessProposal(session, staleGuidance.proposalId, 'stale_revision'),
  ).rejects.toMatchObject({ status: 409 });
  const identical = await api.createHarnessProposal(session, { source: experience, target });
  await expect(
    api.applyHarnessProposal(session, identical.proposalId, 'same'),
  ).rejects.toMatchObject({ status: 409 });
  const reviewed = await library.reviewDocument({ kind: 'skill', name: 'Source check', content });
  const installed = await library.install(reviewed.reviewId);
  const key = { kind: 'skill', entry: 'skills/SKILL.md', resourceHash: installed.hash } as const;
  const skill = await api.createHarnessProposal(session, {
    source: experience,
    target: { kind: 'skill', key },
  });
  const applied = await api.applyHarnessProposal(session, skill.proposalId, 'experience_skill');
  expect((await library.readEntry(key)).content).toBe(content);
  expect(
    (await library.readEntry({ ...key, resourceHash: String(applied.resultRevision) })).content,
  ).toBe(skill.text);
  expect((await api.dismissHarnessProposal(session, staleGuidance.proposalId)).status).toBe(
    'dismissed',
  );
  expect(await list()).toMatchObject([{ candidateId, dismissed: false }]);
  mkdirSync(join(sourceDir, '.corral/skills/source-check'), { recursive: true });
  writeFileSync(join(sourceDir, '.corral/skills/source-check/SKILL.md'), content);
  await api.trustSharedConfig('default', (await api.sharedConfig('default')).diskHash!);
  const pinned = await api.createHarnessProposal(session, {
    source: experience,
    target: { kind: 'shared_config', path: 'skills/source-check/SKILL.md' },
  });
  await expect(
    api.applyHarnessProposal(session, pinned.proposalId, 'read_only'),
  ).rejects.toMatchObject({ status: 409, code: 'SHARED_CONFIG_READ_ONLY' });
  expect(store.getRun(projection.runId)).toEqual(original);
  observe(secondSession, 'run_second', true);
  expect(await list()).toMatchObject([{ candidateId, recoveryCount: 3, disconfirmCount: 1 }]);
  const single = await api.createHarnessProposal(session, input);
  expect(single.text).toContain('1 failure without recovery');
  db.prepare(
    "UPDATE result_run_targets SET original_id='different' WHERE run_id='run_second'",
  ).run();
  expect(await list()).toEqual([]);
}, 60000);

test('comparison checks the selected parent tree before setup and accepts the reviewed definition', async () => {
  const { api, files, session, copy, check, repo, sourceDir } = await harnessFixture();
  const marker = join(sourceDir, 'setup-ran');
  await files.configure('default', { setupCommand: `touch '${marker}'`, setupRevision: 0 });
  await api.trustSharedConfig('default', (await api.sharedConfig('default')).diskHash!);
  const request = {
    commandId: 'before_compare',
    prompt: 'Compare.',
    choices: [{ modelProfile: 'a' }, { modelProfile: 'b' }],
    mode: 'mock' as const,
    checkIds: ['test'],
  };
  const path = join(copy, '.corral/checks.json');
  writeFileSync(path, JSON.stringify([{ ...check, argv: ['date'] }]));
  await expect(files.compareLaunch(session, request)).rejects.toMatchObject({
    code: 'REPOSITORY_TRUST_REQUIRED',
  });
  expect(await repo.listSessions('default')).toHaveLength(1);
  expect(existsSync(marker)).toBe(false);
  writeFileSync(path, JSON.stringify([check]));
  const started = await files.compareLaunch(session, request);
  expect(started.sides.map((s) => s.runId)).toEqual([expect.any(String), expect.any(String)]);
  expect(existsSync(marker)).toBe(true);
});
test('preparation rejects a registered check the effective harness does not permit', async () => {
  const { library, api, session, options } = await harnessFixture();
  await api.trustSharedConfig('default', (await api.sharedConfig('default')).diskHash!);
  const client = new HttpSseTransport(options);
  const input = {
    sessionId: session,
    commandId: 'test_permission',
    mode: 'mock' as const,
    schemaVersion: '0.1' as const,
    brief: 'Check.',
    choice: { modelProfile: 'model-a' },
    checkIds: ['test'],
  };
  expect(await client.prepareRun(input)).toEqual({ ready: true, problems: [] });
  await library.save('without_check', 0, {
    name: 'No checks',
    policy: 'strict',
    resources: [],
    startupCommands: [],
    allowedTools: ['read'],
  });
  const blocked = { ...input, harness: { profileId: 'without_check', revision: 1 } };
  expect
    .soft(await client.prepareRun(blocked))
    .toMatchObject({ ready: false, problems: [{ field: 'harness', code: 'CAPABILITY_DENIED' }] });
  expect((await client.startRun(blocked)).receipt.error?.code).toBe('CAPABILITY_DENIED');
});
