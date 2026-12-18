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
import { builtinPlaybooks, emptyProjection, playbookRef, playbookSnapshot } from '@corral/core';
import { openDatabase, SqliteRunStore } from '@corral/storage-sqlite';
import { runSnapshot, ScriptedAgentAdapter } from '@corral/testkit';
import { expect, onTestFinished, test, vi } from 'vitest';
import { startCorralServer } from '../src/app.ts';
import { readPlaybook, writePlaybook } from '../src/playbooks/markdown.ts';
import { FAKE_PROFILES, fakeOpenAI } from '../src/testing.ts';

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

const loginMethod = {
  ...builtinPlaybooks()[0]!.content,
  id: 'sign-in',
  name: '로그인',
  instructions: 'Check the signed-in state.',
};

test('model suggestions use exactly the two text fields, the chosen model and one operation, without saving', async () => {
  const configDir = mkdtempSync(join(tmpdir(), 'suggestion-'));
  onTestFinished(() => rmSync(configDir, { recursive: true, force: true }));
  const fake = fakeOpenAI({ configDir, codexLogin: {} });
  const { options, session, copy } = await harnessFixture(fake);
  const client = new HttpSseTransport(options);
  const input = {
    operationId: 'first_suggestion',
    profileId: 'model-b',
    instructions: 'Test sign in.',
    feedback: 'Include logging out.',
  };
  await expect(
    client.suggestPlaybook({ ...input, sessionId: session } as typeof input),
  ).rejects.toMatchObject({ status: 400 });
  await expect(
    client.suggestPlaybook({ ...input, operationId: 'no_profile', profileId: 'missing' }),
  ).rejects.toMatchObject({ status: 403 });
  expect(fake.seen.hostRequests).toHaveLength(0);
  fake.replyText('Test sign in and sign out.');
  const response = await client.suggestPlaybook(input);
  expect(response).toEqual({ instructions: 'Test sign in and sign out.' });
  expect(await client.suggestPlaybook(input)).toEqual(response);
  await expect(
    client.suggestPlaybook({ ...input, feedback: 'Other feedback.' }),
  ).rejects.toMatchObject({ status: 409 });
  expect(fake.seen.hostRequests).toHaveLength(1);
  const request = fake.seen.hostRequests[0]!;
  expect(request.model).toBe('gpt-test-b');
  expect(request.text).toContain(input.instructions);
  expect(request.text).toContain(input.feedback);
  for (const value of [copy, session, 'Check the source.', input.operationId])
    expect(request.text).not.toContain(value);
  expect((await client.playbookCatalog('default', session)).files).toEqual([]);
});

test('playbook edits preview only requested changes, reject stale writes and restore as a new project version', async () => {
  const { session, options, repo, copy } = await harnessFixture();
  const client = new HttpSseTransport(options);
  const catalog = await client.playbookCatalog('default', session);
  const target = catalog.locations.find((entry) => entry.scope === 'project')!;
  const input = { sessionId: session, target, content: loginMethod, expected: null };
  const preview = await client.previewPlaybook('default', {
    ...input,
    feedback: 'Also verify logout with npm test.',
  });
  expect(preview.content.instructions).toContain('Also verify logout with npm test.');
  expect(preview.content.checkIds).toEqual([]);
  expect(preview.diff).toContain('+Also verify logout');
  expect((await client.playbookCatalog('default', session)).files).toEqual([]);
  const command = { ...input, content: preview.content, commandId: 'create_login' };
  const first = await client.savePlaybook('default', command);
  expect(first.version.revision).toBe(1);
  expect(first.snapshot.id).toBe('sign-in');
  expect(existsSync(join(copy, '.corral/playbooks/sign-in.md'))).toBe(false);
  const second = await client.savePlaybook('default', {
    ...input,
    expected: first.version,
    commandId: 'edit_login',
  });
  expect(second.version.revision).toBe(2);
  await expect(
    client.savePlaybook('default', {
      ...command,
      commandId: 'competing_edit',
      expected: first.version,
    }),
  ).rejects.toMatchObject({ status: 409 });
  await expect(
    client.savePlaybook('default', { ...command, content: second.snapshot.content }),
  ).rejects.toMatchObject({ status: 409 });
  expect(await client.savePlaybook('default', command)).toEqual(first);
  expect(
    await client.savePlaybook('default', {
      ...command,
      commandId: 'restore_login',
      expected: second.version,
    }),
  ).toMatchObject({ version: { revision: 3 }, snapshot: first.snapshot });
  expect(
    (await client.playbookVersions('default', 'project', 'sign-in', session)).map(
      (entry) => entry.snapshot.content.instructions,
    ),
  ).toEqual([preview.content.instructions, loginMethod.instructions, preview.content.instructions]);
  const created = await repo.createProject({ name: 'Independent project' });
  if (!created.ok) throw new Error(created.message);
  const other = created.project.projectId;
  expect((await client.playbookCatalog(other)).files).toEqual([]);
  await expect(client.playbookCatalog(other, session)).rejects.toMatchObject({ status: 404 });
  await expect(
    client.savePlaybook(other, { ...command, sessionId: undefined, commandId: 'wrong_project' }),
  ).rejects.toMatchObject({ status: 409 });
  const personal = catalog.locations.find((entry) => entry.scope === 'personal')!;
  const shared = await client.savePlaybook('default', {
    ...command,
    commandId: 'save_personal',
    target: personal,
    content: { ...command.content, instructions: 'Check login.\r\nCheck logout.' },
  });
  expect(shared.snapshot.content.instructions).toBe('Check login.\nCheck logout.');
  expect(await client.listPlaybooks(other)).toContainEqual(shared.snapshot);
});

test('unsetting the continuation limit round trips with the same identity, separately from zero', () => {
  const { maxContinuations: _, ...implicit } = { ...loginMethod, maxContinuations: 0 };
  const unset = { ...implicit, maxContinuations: undefined };
  const zero = { ...implicit, maxContinuations: 0 };
  expect(readPlaybook(writePlaybook(unset))).toEqual(implicit);
  expect(playbookSnapshot('project', unset)).toEqual(playbookSnapshot('project', implicit));
  expect(readPlaybook(writePlaybook(zero))).toEqual(zero);
  expect(playbookSnapshot('project', zero).hash).not.toBe(playbookSnapshot('project', unset).hash);
});

test('sharing a playbook writes only the selected copy and cannot accept a changed, revoked or different copy', async () => {
  const { session, options, sourceDir, copy, repo, files, api, server } = await harnessFixture();
  const client = new HttpSseTransport(options);
  const catalog = await client.playbookCatalog('default', session);
  const target = catalog.locations.find((entry) => entry.scope === 'repository')!;
  const save = {
    target,
    sessionId: session,
    content: loginMethod,
    expected: null,
    commandId: 'share',
  };
  const first = await client.savePlaybook('default', save);
  const file = join(copy, '.corral/playbooks/sign-in.md');
  expect(readFileSync(file, 'utf8')).toContain('Check the signed-in state.');
  expect(existsSync(join(sourceDir, '.corral/playbooks/sign-in.md'))).toBe(false);
  expect(first.trusted).toBe(false);
  const run = {
    sessionId: session,
    schemaVersion: '0.1' as const,
    commandId: 'check_trust',
    brief: 'Check.',
    choice: { modelProfile: 'model-a' },
    mode: 'mock' as const,
    playbook: { kind: 'saved' as const, ref: playbookRef(first.snapshot) },
  };
  expect(await client.prepareRun(run)).toMatchObject({
    ready: false,
    problems: [{ field: 'playbook', code: 'REPOSITORY_TRUST_REQUIRED' }],
  });
  const trust = {
    sessionId: session,
    id: 'sign-in',
    target,
    expected: first.version,
    decisionRevision: first.decisionRevision,
    commandId: 'trust',
    trusted: true,
  };
  const text = readFileSync(file, 'utf8');
  writeFileSync(file, text + '\n');
  await expect(client.trustPlaybook('default', trust)).rejects.toMatchObject({ status: 409 });
  const current = (await client.playbookCatalog('default', session)).files[0]!;
  expect(current.snapshot.hash).toEqual(first.snapshot.hash);
  expect(current.version.fileHash).not.toEqual(first.version.fileHash);
  const decision = {
    ...trust,
    expected: current.version,
    decisionRevision: current.decisionRevision,
    commandId: 'trust_current',
  };
  await client.trustPlaybook('default', decision);
  expect(await client.prepareRun(run)).toMatchObject({ ready: true });
  expect((await api.sharedConfig('default')).trustedHash).toBeNull();
  const source = await client.startRun({ ...run, commandId: 'run_trusted' });
  expect(source).toMatchObject({ runId: expect.any(String) });
  await vi.waitFor(() =>
    expect(server.coordinator.getSnapshot(source.runId!).projection.status).toBe('succeeded'),
  );
  const point = { sourceRunId: source.runId!, requestStart: true as const };
  const preview = await files.branchPreview(point);
  const other = await repo.createSession({ projectId: 'default', title: 'Second' });
  if (!other.ok) throw new Error(other.message);
  await files.createWorktree(other.session.sessionId);
  await expect(
    client.savePlaybook('default', {
      ...save,
      sessionId: other.session.sessionId,
      commandId: 'cross_copy',
    }),
  ).rejects.toMatchObject({ status: 409 });
  const refresh = async () =>
    (await client.playbookCatalog('default', session)).files.find(
      (f) => f.snapshot.id === decision.id,
    )!;
  const approved = await refresh();
  await client.trustPlaybook('default', {
    ...decision,
    decisionRevision: approved.decisionRevision,
    commandId: 'revoke',
    trusted: false,
  });
  await client.trustPlaybook('default', decision);
  expect((await client.prepareRun(run)).ready).toBe(false);
  await expect(
    files.branchMessage({ ...point, expectedHash: preview.hash, commandId: 'branch_revoked' }),
  ).rejects.toMatchObject({ code: 'REPOSITORY_TRUST_REQUIRED' });
  expect(
    server.coordinator.listRuns().filter((item) => item.playbook?.scope === 'repository'),
  ).toHaveLength(1);
  await expect(
    client.trustPlaybook('default', { ...decision, commandId: 'late_decision' }),
  ).rejects.toMatchObject({ status: 409, code: 'REVISION_CONFLICT' });
  expect((await client.prepareRun(run)).ready).toBe(false);
  const revoked = await refresh();
  expect(revoked.version).toEqual(current.version);
  await client.trustPlaybook('default', {
    ...decision,
    decisionRevision: revoked.decisionRevision,
    commandId: 'reapprove',
  });
  expect((await client.prepareRun(run)).ready).toBe(true);
  writeFileSync(file, text + '\nChanged outside Corral.');
  expect((await client.prepareRun(run)).ready).toBe(false);
  await expect(
    client.savePlaybook('default', {
      ...save,
      expected: current.version,
      commandId: 'external_edit',
    }),
  ).rejects.toMatchObject({ status: 409 });
  expect(readFileSync(file, 'utf8')).toContain('Changed outside Corral.');
});

test.each(['missing', 'invalid', 'different'])(
  'an observed %s shared playbook cannot silently regain trust on restore',
  async (change) => {
    const { session, options, copy } = await harnessFixture();
    const client = new HttpSseTransport(options);
    const catalog = () => client.playbookCatalog('default', session);
    const target = (await catalog()).locations.find((loc) => loc.scope === 'repository')!;
    const first = await client.savePlaybook('default', {
      target,
      sessionId: session,
      content: loginMethod,
      expected: null,
      commandId: 'share',
    });
    const file = join(copy, first.path);
    const text = readFileSync(file, 'utf8');
    const trust = {
      target,
      sessionId: session,
      id: first.snapshot.id,
      expected: first.version,
      decisionRevision: first.decisionRevision,
      commandId: 'trust',
      trusted: true,
    };
    await client.trustPlaybook('default', trust);
    const run = {
      sessionId: session,
      schemaVersion: '0.1' as const,
      commandId: 'test_read',
      brief: 'Check.',
      choice: { modelProfile: 'model-a' },
      mode: 'mock' as const,
      playbook: { kind: 'saved' as const, ref: playbookRef(first.snapshot) },
    };
    expect((await client.prepareRun(run)).ready).toBe(true);
    if (change === 'missing') rmSync(file);
    else writeFileSync(file, change === 'invalid' ? 'invalid' : text + '\n');
    if (change === 'invalid') expect((await catalog()).issues).not.toHaveLength(0);
    else expect((await client.prepareRun(run)).ready).toBe(false);
    writeFileSync(file, text);
    expect(await client.prepareRun(run)).toMatchObject({
      ready: false,
      problems: [{ code: 'REPOSITORY_TRUST_REQUIRED' }],
    });
    const restored = (await catalog()).files[0]!;
    expect(restored.trusted).toBe(false);
    await expect(
      client.trustPlaybook('default', { ...trust, commandId: 'late' }),
    ).rejects.toMatchObject({ status: 409 });
    await client.trustPlaybook('default', {
      ...trust,
      expected: restored.version,
      decisionRevision: restored.decisionRevision,
      commandId: 'new_decision',
    });
    expect((await client.prepareRun(run)).ready).toBe(true);
  },
);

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
    playbook: { kind: 'draft' as const, content: { ...loginMethod, checkIds: ['test'] } },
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
    playbook: { kind: 'draft' as const, content: { ...loginMethod, checkIds: ['test'] } },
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

test('playbook discovery distinguishes archived pinned skills from disabled and untrusted packages', async () => {
  const { library, session, options } = await harnessFixture();
  const client = new HttpSseTransport(options);
  const reviewed = await library.reviewDocument({ kind: 'skill', name: 'Source check', content });
  const { hash } = await library.install(reviewed.reviewId);
  const ref = { resourceHash: hash, entry: 'skills/SKILL.md' };
  const catalog = () => client.playbookCatalog('default', session);
  const target = (await catalog()).locations.find((l) => l.scope === 'project')!;
  await client.savePlaybook('default', {
    target,
    content: { ...loginMethod, skills: [ref] },
    expected: null,
    sessionId: session,
    commandId: 'add_skill',
  });
  const missing = async () =>
    (await catalog()).files.find((f) => f.snapshot.id === loginMethod.id)!.missing.skills;
  expect(await missing()).toEqual([]);
  const pinned = (await library.entries()).find((p) => p.resourceHash === hash)!;
  await library.archiveEntry(
    { ...ref, kind: 'skill' },
    pinned.managementRevision,
    true,
    'archive_skill',
  );
  expect(await missing()).toEqual([]);
  await library.trust(hash, false);
  expect.soft(await missing()).toEqual([ref]);
  await library.trust(hash, true);
  const pkg = (await library.packages()).find((p) => p.resource.hash === hash)!;
  await library.managePackage(hash, pkg.managementRevision, 'disabled', 'disable_package');
  expect(await missing()).toEqual([ref]);
});
test('playbook discovery reports individual unsafe paths, duplicate definitions and missing references without hiding siblings', async () => {
  const { session, options, sourceDir, copy } = await harnessFixture();
  const dir = join(copy, '.corral/playbooks');
  mkdirSync(dir);
  const markdown = (id: string, extra = '') =>
    '---\nversion: 1\nid: ' + id + '\nname: Login\n' + extra + '---\nCheck logout.\n';
  writeFileSync(join(dir, 'ok.md'), markdown('ok'));
  writeFileSync(join(dir, 'bad.md'), markdown('bad', 'command: curl unsafe\n'));
  writeFileSync(join(dir, 'dupe.md'), markdown('dupe'));
  writeFileSync(join(dir, 'copy.md'), markdown('dupe'));
  writeFileSync(join(dir, 'missing.md'), markdown('missing', 'checkIds: ["absent"]\n'));
  writeFileSync(join(dir, 'wrong.md'), markdown('wrong', 'version: 2\n'));
  symlinkSync(join(sourceDir, '.corral/checks.json'), join(dir, 'escaped.md'));
  const client = new HttpSseTransport(options);
  const catalog = await client.playbookCatalog('default', session);
  expect(catalog.files.map((item) => item.snapshot.id).sort()).toEqual(['missing', 'ok']);
  expect(catalog.files.find((item) => item.snapshot.id === 'missing')?.missing.checkIds).toEqual([
    'absent',
  ]);
  expect(catalog.issues.map((item) => item.path.split('/').at(-1)).sort()).toEqual([
    'bad.md',
    'copy.md',
    'dupe.md',
    'escaped.md',
    'wrong.md',
  ]);
  const target = catalog.locations.find((place) => place.scope === 'repository')!;
  await expect(
    client.savePlaybook('default', {
      target,
      sessionId: session,
      commandId: 'write_link',
      content: { ...loginMethod, id: 'escaped' },
      expected: null,
    }),
  ).rejects.toMatchObject({ status: 409 });
  expect(JSON.parse(readFileSync(join(sourceDir, '.corral/checks.json'), 'utf8'))[0].id).toBe(
    'test',
  );
});

test('a reviewed Playbook proposal adds only explicit guidance and cannot overwrite a later edit or create a command', async () => {
  const { session, options, api, projection } = await harnessFixture();
  const client = new HttpSseTransport(options);
  const catalog = await client.playbookCatalog('default', session);
  const target = catalog.locations.find((loc) => loc.scope === 'project')!;
  const first = await client.savePlaybook('default', {
    sessionId: session,
    commandId: 'initial',
    target,
    expected: null,
    content: loginMethod,
  });
  const input = {
    source: {
      kind: 'feedback' as const,
      runId: projection.runId,
      instruction: 'Also check the error message.',
    },
    target: {
      kind: 'playbook' as const,
      location: target,
      id: loginMethod.id,
      expected: first.version,
    },
  };
  const draft = await api.createHarnessProposal(session, input);
  expect(draft.diff).toContain('+Also check the error message.');
  expect(draft.diff).not.toContain('Check the source.');
  const competing = await api.createHarnessProposal(session, input);
  await expect(
    api.editHarnessProposal(
      session,
      draft.proposalId,
      draft.text.replace('version: 1', 'version: 1\nshell: ls'),
    ),
  ).rejects.toMatchObject({ status: 400 });
  const accepted = await api.applyHarnessProposal(session, draft.proposalId, 'accept_edit');
  expect(accepted.status).toBe('applied');
  expect(await api.applyHarnessProposal(session, draft.proposalId, 'accept_edit')).toEqual(
    accepted,
  );
  await expect(
    api.applyHarnessProposal(session, competing.proposalId, 'accept_competitor'),
  ).rejects.toMatchObject({ status: 409 });
  const current = (await client.playbookCatalog('default', session)).files[0]!;
  expect(current.version.revision).toBe(2);
  expect(current.snapshot.content.instructions).toBe(
    'Check the signed-in state.\nAlso check the error message.',
  );
  expect(current.snapshot.content.checkIds).toEqual([]);
  await expect(
    client.savePlaybook('default', {
      sessionId: session,
      commandId: 'invalid_text',
      target,
      expected: current.version,
      content: { ...loginMethod, instructions: 'bad\0text' },
    }),
  ).rejects.toMatchObject({ status: 400 });
  expect((await client.playbookCatalog('default', session)).files[0]).toEqual(current);
});
