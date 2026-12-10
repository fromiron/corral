import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  HarnessApi,
  ProjectAutomationApi,
  RestCorralRepository,
  WorkspacesApi,
} from '@corral/client';
import { definitionHash, emptyProjection } from '@corral/core';
import { openDatabase, SqliteRunStore } from '@corral/storage-sqlite';
import { linearCorral, ScriptedAgentAdapter } from '@corral/testkit';
import { expect, test } from 'vitest';
import { startCorralServer } from '../src/app.ts';

test('authenticated SDK trusts only reviewed bytes, creates new Paddock and library revisions and retains original run', async () => {
  const root = mkdtempSync(join(tmpdir(), 'corral-harness-http-')),
    sourceDir = join(root, 'source'),
    workspace = join(root, 'workspace');
  const token = 'phase-two-fixture-bootstrap-token';
  const server = await startCorralServer({
    workspace,
    worktreeRoot: join(root, 'copies'),
    bootstrapToken: token,
    agents: new ScriptedAgentAdapter({ turns: 1 }),
    externalAgentProber: async () => ({ probeState: 'ready', detectedVersion: '1.0.0' }),
  });
  const db = openDatabase(join(workspace, '.corral/corral.db'));
  try {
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
    const agent = await api.registerExternalAgent({
      name: 'Fixture',
      preset: 'custom',
      command: ['fixture'],
    });
    expect((await api.externalAgents()).agents).toEqual([agent]);
    expect((await api.checkExternalAgent(agent.agentId)).accessLevel).toBe('read_only');
    expect((await api.updateExternalAgent(agent.agentId, ['changed'])).probeState).toBe(
      'not_checked',
    );
    await api.removeExternalAgent(agent.agentId);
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
    await files.configure('default', { trusted: true });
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
    const definition = linearCorral(['writer']);
    const saved = await repo.save({ definition, expectedDefinitionRevision: null });
    if (!saved.ok) throw new Error(saved.message);
    const crew = saved.record,
      roleId = crew.definition.roles[0]!.id;
    const created = await repo.createSession({
      projectId: 'default',
      title: 'Fixture',
      corralId: crew.corralId,
    });
    if (!created.ok) throw new Error(created.message);
    const session = created.session.sessionId;
    await files.createWorktree(session);
    const store = new SqliteRunStore(db),
      projection = emptyProjection('run_fixture');
    projection.status = 'succeeded';
    projection.reviews.review = {
      reviewVersionId: 'review',
      targetVersionId: 'artifact',
      criteriaVersionId: 'criteria',
      verdict: 'revise',
      issues: [
        {
          criterionId: 'accuracy',
          reason: 'Check the source.',
          severity: 'required',
          evidenceRefs: [],
        },
      ],
      stale: false,
      newCriteriaVersionId: null,
    };
    store.insertRun({
      runId: projection.runId,
      sessionId: session,
      projection,
      snapshot: {
        permissionMode: 'legacy',
        permissionModeSource: 'builtin',
        definition: crew.definition,
        definitionHash: definitionHash(crew.definition),
        source: { corralId: crew.corralId, definitionRevision: 1 },
        criteriaVersionId: 'criteria',
        mode: 'mock',
        models: {},
        startedAt: new Date(0).toISOString(),
      },
    });
    const original = store.getRun(projection.runId);
    const source = {
      kind: 'finding',
      runId: projection.runId,
      reviewVersionId: 'review',
      criterionId: 'accuracy',
    } as const;
    const target = { kind: 'crew', corralId: crew.corralId, roleId } as const;
    const first = await api.createHarnessProposal(session, { source, target }),
      stale = await api.createHarnessProposal(session, { source, target });
    await api.editHarnessProposal(session, first.proposalId, 'Always cite the source.');
    const applied = await api.applyHarnessProposal(session, first.proposalId, 'request_crew');
    expect(applied.resultRevision).toBe(2);
    expect((await repo.get(crew.corralId))?.definition.roles[0]?.prompt).toBe(
      'Always cite the source.',
    );
    expect(await api.applyHarnessProposal(session, first.proposalId, 'request_crew')).toEqual(
      applied,
    );
    await expect(
      api.applyHarnessProposal(session, stale.proposalId, 'request_stale'),
    ).rejects.toMatchObject({ status: 409 });
    expect((await api.dismissHarnessProposal(session, stale.proposalId)).status).toBe('dismissed');
    const content = '---\nname: source-check\ndescription: Read the source.\n---\nKeep citations.';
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
    const evalCase = await api.createRegressionEval(session, {
      id: 'source-check',
      name: 'Check sources',
      source: { runId: projection.runId },
      whatWentWrong: 'No citation.',
      passesWhen: 'Contains a source.',
    });
    expect(evalCase.status).toBe('not_run');
    expect(await api.regressionEvals(session)).toEqual([evalCase]);
    const copy = db
      .prepare('SELECT worktree_path FROM session_worktrees WHERE session_id=?')
      .pluck()
      .get(session) as string;
    expect(readFileSync(join(copy, '.corral/skills/fix/SKILL.md'), 'utf8')).toBe(edit.text);
    expect(execFileSync('git', ['-C', copy, 'rev-parse', 'HEAD'], { encoding: 'utf8' })).toBe(
      execFileSync('git', ['-C', sourceDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }),
    );
    expect(store.getRun(projection.runId)).toEqual(original);
  } finally {
    db.close();
    await server.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 60000);
