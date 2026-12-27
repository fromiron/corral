import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  HarnessApi,
  MeetingHandoffsApi,
  MeetingsApi,
  ProjectAutomationApi,
  RestCorralRepository,
  WorkspacesApi,
} from '@corral/client';
import type { MeetingHandoffReceipt, MeetingHandoffRequest, MeetingView } from '@corral/contracts';
import { openDatabase } from '@corral/storage-sqlite';
import { Gate, ScriptedAgentAdapter } from '@corral/testkit';
import { afterEach, expect, it, vi } from 'vitest';
import { WorkspaceService } from '../src/files/service.ts';
import { HarnessService } from '../src/harness/service.ts';
import { startCorralServer } from '../src/index.ts';
import { criteriaMatrix, reviewInputs } from '../src/proof-brief/assemble.ts';

it('adopts secretary minutes over HTTP, starts one pinned handoff, and explicitly discusses its result', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'corral-meeting-handoff-http-'));
  const token = 'test-bootstrap-token-0123456789abcdef';
  const content = {
    goal: 'Write the report',
    scope: ['Report'],
    excludedScope: ['Deployment'],
    acceptanceCriteria: ['Readable report'],
    remainingDissent: ['The scope is disputed'],
    evidence: ['User selected source'],
    risks: ['Missing data'],
    actions: [],
    rejectedAlternatives: ['Deploy automatically'],
  };
  const minutes = {
    issues: ['Report scope'],
    claims: [],
    agreements: [],
    remainingDissent: [],
    unverifiedFacts: ['Missing data'],
    candidates: [{ candidateId: 'report', content }],
  };
  const prompts: string[] = [];
  const server = await startCorralServer({
    workspace: directory,
    worktreeRoot: join(directory, 'copies'),
    port: 0,
    bootstrapToken: token,
    agents: new ScriptedAgentAdapter({
      turns: 1,
      collaborate: false,
      appendNotes: false,
      reply: (_turn, input) => {
        prompts.push(input.inputs[0]!.text);
        return input.agent.name === 'Secretary'
          ? JSON.stringify(minutes)
          : 'The report is ready with @tanstack/react-router.';
      },
    }),
  });
  try {
    const login = await fetch(`${server.url}/api/v1/session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: server.url },
      body: JSON.stringify({ token }),
    });
    const headers = {
      cookie: (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '',
      'content-type': 'application/json',
      origin: server.url,
      'x-corral-csrf': login.headers.get('x-corral-csrf') ?? '',
    };
    const call = (method: string, path: string, body?: unknown) =>
      fetch(`${server.url}${path}`, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const created = await call('POST', '/api/v1/sessions', {
      projectId: 'default',
      title: 'Meeting',
      meeting: {
        version: 1,
        participants: ['a', 'b'].map((participantId) => ({
          participantId,
          name: participantId,
          prompt: 'Review',
          modelProfile: 'model-a',
        })),
        secretary: { modelProfile: 'model-a' },
      },
    });
    expect(created.status).toBe(201);
    const { session } = (await created.json()) as { session: { sessionId: string } };
    const path = `/api/v1/sessions/${session.sessionId}/meeting`;
    expect(
      (
        await call('POST', `${path}/rounds`, {
          kind: 'message',
          commandId: 'summary_1',
          mode: 'mock',
          text: '@비서 Summarise',
        })
      ).status,
    ).toBe(200);
    let view!: MeetingView;
    await vi.waitFor(
      async () => {
        view = (await (await call('GET', path)).json()) as MeetingView;
        expect(view.minutes?.[0]?.document?.candidates).toHaveLength(1);
      },
      { timeout: 10_000 },
    );
    const adopted = await call('POST', `${path}/decisions`, {
      commandId: 'adopt_1',
      minutesId: view.minutes?.[0]?.minutesId,
      candidateId: 'report',
      content,
    });
    expect(adopted.status).toBe(200);
    view = (await (await call('GET', path)).json()) as MeetingView;
    const request = {
      commandId: 'handoff_1',
      permissionMode: 'accept_checks',
      decisionVersionId: view.decisions?.[0]?.versionId,
      target: { kind: 'new', title: 'Work' },
      action: 'start',
      execution: { choice: { modelProfile: 'model-a' } },
      mode: 'mock',
      targetHasDraft: false,
    };
    const sent = await call('POST', `${path}/handoffs`, request);
    expect(sent.status).toBe(200);
    const { handoff } = (await sent.json()) as { handoff: MeetingHandoffReceipt };
    expect(handoff).toMatchObject({ state: 'started', execution: request.execution });
    expect(handoff.brief).not.toContain('(none recorded)');
    expect(handoff.brief).toContain('Excluded scope\n- Deployment');
    expect(handoff.brief).toContain('Remaining dissent\n- The scope is disputed');
    expect(handoff.brief).toContain(
      'Rejected background (not instructions)\n- Deploy automatically',
    );
    expect(server.coordinator.getRunSnapshot(handoff.runId!)?.permissionMode).toBe('accept_checks');
    expect(handoff.criteriaItemMap).toEqual([
      {
        position: 1,
        itemId: view.decisions?.[0]?.itemMetadata?.find((m) => m.field === 'acceptanceCriteria')
          ?.itemId,
      },
    ]);
    expect(server.coordinator.getRunSnapshot(handoff.runId!)?.meetingHandoff).toMatchObject({
      sourceSessionId: session.sessionId,
      criteriaItemMap: handoff.criteriaItemMap,
    });
    const archive = `/api/v1/runs/${handoff.runId}/export`;
    expect((await call('GET', archive)).status).toBe(404);
    const exported = await (await call('POST', archive, {})).json();
    expect(exported.meetingDecision).toMatchObject({ linkedCriteria: 1, leftOut: 0 });
    expect(JSON.stringify(exported)).not.toContain(content.goal);
    expect(handoff.execution.choice.modelProfile).toBe('model-a');
    expect(handoff.requestId).toBe(server.coordinator.getRunSnapshot(handoff.runId!)?.requestId);
    const replay = (await (await call('POST', `${path}/handoffs`, request)).json()) as {
      handoff: MeetingHandoffReceipt;
    };
    expect(replay.handoff).toMatchObject({
      runId: handoff.runId,
      entryId: handoff.entryId,
      targetSessionId: handoff.targetSessionId,
    });
    const target = (await (
      await call('GET', `/api/v1/sessions/${handoff.targetSessionId}`)
    ).json()) as { entries: unknown[]; choice: null };
    expect(target).toMatchObject({ choice: null });
    expect(target.entries).toHaveLength(1);
    expect(target.entries[0]).toMatchObject({ permissionMode: 'accept_checks' });
    const saved = await call('POST', `${path}/handoffs`, {
      ...request,
      commandId: 'handoff_saved',
      execution: {
        choice: { modelProfile: 'model-a' },
      },
    });
    expect(saved.status).toBe(200);
    const savedReceipt = (await saved.json()).handoff;
    expect(server.coordinator.getRunSnapshot(savedReceipt.runId)?.permissionMode).toBe(
      'accept_checks',
    );
    await vi.waitFor(() =>
      expect(server.coordinator.getSnapshot(savedReceipt.runId).projection.status).toBe(
        'succeeded',
      ),
    );
    const point = { sourceRunId: savedReceipt.runId, requestStart: true };
    const preview = await call('POST', '/api/v1/runs/branch/preview', point);
    expect(preview.status).toBe(200);
    const forkResponse = await call('POST', '/api/v1/runs/branch', {
      ...point,
      commandId: 'fork_handoff',
      expectedHash: (await preview.json()).hash,
    });
    const fork = await forkResponse.json();
    expect(forkResponse.ok, JSON.stringify(fork)).toBe(true);
    const snapshot = server.coordinator.getRunSnapshot(fork.runId)!;
    const projection = server.coordinator.getSnapshot(fork.runId).projection;
    expect(snapshot.meetingHandoff).toMatchObject({
      criteriaItemMap: savedReceipt.criteriaItemMap,
      sourceSessionId: session.sessionId,
    });
    const matrix = reviewInputs(projection, snapshot.input, snapshot.criteriaVersionId, () => null);
    expect(
      criteriaMatrix(matrix.lines, matrix.findings, matrix.verdict, '', [], matrix.itemMap).rows[0],
    ).toMatchObject({
      text: 'Readable report',
      meetingItemId: savedReceipt.criteriaItemMap[0].itemId,
    });
    await vi.waitFor(() =>
      expect(server.coordinator.getSnapshot(fork.runId).projection.status).toBe('succeeded'),
    );
    expect(snapshot.main.modelProfile).toBe('model-a');
    for (const [runId, targetSessionId] of [
      [savedReceipt.runId, savedReceipt.targetSessionId],
      [fork.runId, fork.sessionId],
    ]) {
      const bundle = await (
        await call('GET', `/api/v1/sessions/${targetSessionId}/runs/${runId}/result-bundle`)
      ).json();
      expect(bundle.criteria.source).toEqual({
        sessionId: session.sessionId,
        title: 'Meeting',
        deleted: false,
        items: [{ itemId: savedReceipt.criteriaItemMap[0].itemId }],
      });
      expect(JSON.stringify(bundle.criteria.source)).not.toContain(content.goal);
    }
    const links = (await (
      await call('GET', `/api/v1/sessions/${handoff.targetSessionId}/meeting-handoffs`)
    ).json()) as { handoffs: MeetingHandoffReceipt[] };
    expect(links.handoffs[0]?.sourceSessionId).toBe(session.sessionId);
    await vi.waitFor(
      async () => {
        const receipt = (await (await call('GET', `${path}/handoffs/handoff_1`)).json()) as {
          handoff: MeetingHandoffReceipt;
        };
        expect(receipt.handoff.result?.status).toBe('succeeded');
      },
      { timeout: 10_000 },
    );
    expect(server.coordinator.getConversationTurn(handoff.runId!)?.answer).toEqual(
      'The report is ready with @tanstack/react-router.',
    );
    const released = vi.spyOn(server.coordinator, 'getArtifactText').mockReturnValue(null);
    expect(
      (
        await call('POST', `${path}/handoffs/handoff_1/rediscuss`, {
          commandId: 'discuss_1',
          mode: 'mock',
        })
      ).status,
    ).toBe(200);
    released.mockRestore();
    const discussed = (await (await call('GET', path)).json()) as MeetingView;
    expect(discussed.rounds.at(-1)).toMatchObject({
      message: 'Does this result meet what we agreed on?',
      workResult: {
        text: 'The report is ready with @tanstack/react-router.',
        round: 1,
        diagnostics: { runId: handoff.runId },
      },
    });
    await vi.waitFor(() => expect(prompts.at(-1)).toContain('Work result for discussion'));
    expect(prompts.at(-1)).toContain('The report is ready with @tanstack/react-router.');
    expect(prompts.at(-1)).not.toContain(handoff.runId);
    expect(prompts.at(-1)).not.toContain(handoff.targetSessionId);
  } finally {
    await server.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});

async function gitMeeting(setupCommand: string | null, trust = false) {
  const root = mkdtempSync(join(tmpdir(), 'corral-handoff-copy-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const original = join(root, 'original');
  const copies = join(root, 'copies');
  mkdirSync(join(original, '.corral'), { recursive: true });
  const git = (...args: string[]) =>
    execFileSync('git', [
      '-C',
      original,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.invalid',
      ...args,
    ]);
  git('init', '-q', '-b', 'main');
  const checks = ['unit', 'changed'].map((id) => ({
    id,
    name: id,
    argv: [process.execPath, id + '.cjs'],
    timeoutMs: 5000,
  }));
  writeFileSync(join(original, '.corral', 'checks.json'), JSON.stringify(checks));
  writeFileSync(
    join(original, 'unit.cjs'),
    "if (!require('node:fs').existsSync('fixed')) {console.log('fix missing'); process.exitCode=1;}",
  );
  writeFileSync(join(original, 'changed.cjs'), "console.log('old')");
  git('add', '.');
  git('commit', '-qm', 'base');
  const token = 'test-handoff-token-0123456789abcdef';
  let copy = '';
  const replies: { ready: boolean; writable: boolean; revision: string }[] = [];
  const connect = async () => {
    const server = await startCorralServer({
      workspace: join(root, 'state'),
      worktreeRoot: copies,
      port: 0,
      bootstrapToken: token,
      agents: new ScriptedAgentAdapter({
        turns: 1,
        collaborate: false,
        appendNotes: false,
        reply: (_turn, input) => {
          const revision =
            input.inputs.find((item) => item.name === 'Revision request')?.text ?? '';
          replies.push({
            ready: existsSync(join(copy, 'ready')),
            writable: input.agent.allowedWorkTools.includes('write_file'),
            revision,
          });
          if (revision && copy) writeFileSync(join(copy, 'fixed'), 'yes');
          return 'done';
        },
      }),
    });
    const login = await fetch(server.url + '/api/v1/session', {
      method: 'POST',
      headers: { origin: server.url, 'content-type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    const options = {
      baseUrl: server.url,
      fetch: ((url, init = {}) => {
        const headers = new Headers(init.headers);
        headers.set('origin', server.url);
        headers.set('cookie', login.headers.get('set-cookie')!.split(';')[0]!);
        headers.set('x-corral-csrf', login.headers.get('x-corral-csrf')!);
        return fetch(url, { ...init, headers });
      }) satisfies typeof fetch,
    };
    const repo = new RestCorralRepository(options);
    const workspaces = new WorkspacesApi(options);
    const handoffs = new MeetingHandoffsApi(options);
    const automation = new ProjectAutomationApi(options);
    return { server, repo, workspaces, handoffs, automation, options };
  };
  let current = await connect();
  cleanups.push(() => current.server.close());
  const { server, repo, workspaces, handoffs, automation, options } = current;
  const restart = async () => {
    await current.server.close();
    current = await connect();
    return current;
  };
  const binding = await workspaces.bind('default', original);
  if (setupCommand) await workspaces.configure('default', { setupCommand, setupRevision: 0 });
  if (trust) {
    await automation.trustSharedConfig(
      'default',
      (await automation.sharedConfig('default')).diskHash!,
    );
    writeFileSync(join(original, 'changed.cjs'), "console.log('changed')");
    git('commit', '-am', 'changed', '-q');
  }
  const meeting = await repo.createSession({
    projectId: 'default',
    title: 'Meeting',
    meeting: {
      version: 1,
      participants: [{ participantId: 'p', name: 'A', prompt: '', modelProfile: 'model-a' }],
      secretary: { modelProfile: 'model-a' },
    },
  });
  if (!meeting.ok) throw Error(meeting.message);
  const id = meeting.session.sessionId;
  const adopted = await new MeetingsApi(options).adopt(id, {
    commandId: 'adopt',
    content: {
      goal: 'Make the fix',
      scope: ['Fix'],
      excludedScope: [],
      acceptanceCriteria: ['Works'],
      remainingDissent: [],
      evidence: [],
      risks: [],
      actions: [],
      rejectedAlternatives: [],
    },
  });
  if (!adopted.ok) throw Error(adopted.message);
  const request: MeetingHandoffRequest = {
    commandId: 'handoff',
    decisionVersionId: adopted.decision.versionId,
    target: { kind: 'new', title: 'Fix' },
    action: 'start',
    execution: { choice: { modelProfile: 'model-a' } },
    targetHasDraft: false,
    mode: 'mock',
  };
  const target = (sessionId: string) => (copy = join(copies, binding.bindingId, sessionId));
  const db = openDatabase(join(root, 'state', '.corral-state', 'corral.db'));
  cleanups.push(() => {
    db.close();
  });
  const waitFor = (state: MeetingHandoffReceipt['state']) =>
    vi.waitFor(
      async () => {
        const { handoff } = await current.handoffs.receipt(id, request.commandId);
        expect(handoff?.state, handoff?.reason).toBe(state);
        return handoff!;
      },
      { timeout: 5000 },
    );
  return {
    server,
    id,
    repo,
    harnesses: new HarnessApi(options),
    waitFor,
    workspaces,
    handoffs,
    request,
    target,
    replies,
    original,
    git,
    restart,
    copies,
    db,
  };
}

it('starts a saved handoff in a ready new copy, requires trusted checks and fixes a failure once', async () => {
  const f = await gitMeeting('echo ready >> ready', true);
  const { handoff: draft } = await f.handoffs.send(f.id, { ...f.request, action: 'draft' });
  const copy = f.target(draft.targetSessionId);
  expect(await f.workspaces.worktree(draft.targetSessionId)).toBeNull();
  const launch = () =>
    f.handoffs.start(f.id, draft.commandId, { commandId: 'launch', targetHasDraft: false });
  const [{ handoff: accepted }, { handoff: again }] = await Promise.all([launch(), launch()]);
  expect(accepted).toMatchObject({ state: 'starting', preparingCopy: true, runId: null });
  expect(again).toMatchObject({ state: 'starting', entryId: draft.entryId });
  const started = await f.waitFor('started');
  expect(started.preparingCopy).toBeUndefined();
  expect((await launch()).handoff.runId).toBe(started.runId);
  expect((await f.workspaces.worktree(draft.targetSessionId))?.setup?.state).toBe('succeeded');
  expect(started.execution).toMatchObject({ checkIds: ['unit'], maxContinuations: 1 });
  const work = () => f.server.coordinator.getWorkRequest(started.requestId!);
  await vi.waitFor(() => expect(work()).toMatchObject({ phase: 'completed', round: 2 }), {
    timeout: 12000,
  });
  expect(work()?.checks?.map((c) => [c.commandId, c.verdict])).toEqual([
    ['unit', 'fail'],
    ['unit', 'pass'],
  ]);
  expect(f.replies).toEqual([
    { ready: true, writable: true, revision: '' },
    { ready: true, writable: true, revision: expect.stringContaining('fix missing') },
  ]);
  expect(readFileSync(join(copy, 'ready'), 'utf8')).toBe('ready\n');
  expect(existsSync(join(f.original, 'fixed'))).toBe(false);
  expect((await f.repo.getSession(draft.targetSessionId))?.entries).toHaveLength(1);
  for (const runId of [started.runId!, work()!.currentRunId]) {
    await f.workspaces.runResultBundle!(draft.targetSessionId, runId);
    expect(
      f.db.prepare('SELECT command_id FROM background_checks WHERE run_id=?').pluck().all(runId),
    ).not.toContain('unit');
  }
  expect(
    (await f.workspaces.verifications(draft.targetSessionId)).filter((v) => v.commandId === 'unit'),
  ).toHaveLength(2);
}, 20000);

it('keeps an existing target in its own mode and honors permission and explicit check choices', async () => {
  const f = await gitMeeting(null, true);
  const created = await f.repo.createSession({ projectId: 'default', title: 'Existing' });
  if (!created.ok) throw Error(created.message);
  const { sessionId } = created.session;
  const start = async (commandId: string, overrides: Partial<MeetingHandoffRequest> = {}) => {
    const { handoff } = await f.handoffs.send(f.id, {
      ...f.request,
      commandId,
      target: { kind: 'existing', sessionId },
      ...overrides,
    });
    expect(handoff.state).toBe('started');
    await vi.waitFor(
      () => {
        const { status } = f.server.coordinator.getSnapshot(handoff.runId!).projection;
        expect(status, commandId).toBe('succeeded');
      },
      { timeout: 4000 },
    );
    return handoff.execution;
  };
  expect(await start('direct')).toEqual(f.request.execution);
  expect(await f.workspaces.worktree(sessionId)).toBeNull();
  await f.workspaces.createWorktree(sessionId);
  expect(await start('edits', { permissionMode: 'accept_edits' })).toEqual(f.request.execution);
  const execution = { ...f.request.execution, checkIds: [], maxContinuations: 0 };
  expect(await start('disabled', { execution })).toEqual(execution);
  expect(
    await start('once', {
      execution: { ...f.request.execution, maxContinuations: 0 },
    }),
  ).toMatchObject({ checkIds: ['unit'], maxContinuations: 0 });
  expect((await f.workspaces.worktree(sessionId))?.copyGeneration).toBe(1);
  const { handoff } = await f.handoffs.send(f.id, {
    ...f.request,
    commandId: 'ask',
    permissionMode: 'ask',
    target: { kind: 'existing', sessionId },
  });
  expect(handoff.execution).toEqual(f.request.execution);
  await vi.waitFor(() => {
    const projection = f.server.coordinator.getSnapshot(handoff.runId!).projection;
    expect(projection.status).toBe('awaiting_user');
    expect(Object.values(projection.toolCalls).at(-1)?.name).toBe('write_file');
  });
  await f.handoffs.cancel(f.id, 'ask');
}, 15000);

it('cancels while git creates a new copy without ever starting its setup or agent', async () => {
  const f = await gitMeeting('echo ready >> ready');
  const gate = new Gate();
  const original = WorkspaceService.prototype.createWorktree;
  const paused = vi
    .spyOn(WorkspaceService.prototype, 'createWorktree')
    .mockImplementationOnce(async function (this: WorkspaceService, ...args) {
      await gate.wait();
      return original.apply(this, args);
    });
  const sent = f.handoffs.send(f.id, f.request);
  try {
    await vi.waitFor(() => expect(gate.waiting).toBe(1));
    await f.handoffs.cancel(f.id, 'handoff');
  } finally {
    gate.open();
    paused.mockRestore();
  }
  expect((await sent).handoff.state).toBe('starting');
  const handoff = await f.waitFor('cancelled');
  expect((await f.workspaces.worktree(handoff.targetSessionId))?.setup).toBeFalsy();
  expect(f.replies).toEqual([]);
});

it('does not start an agent on cancellation during setup or run a second setup on replay', async () => {
  const f = await gitMeeting('sleep 15');
  const sent = f.handoffs.send(f.id, f.request);
  const read = async () => (await f.handoffs.receipt(f.id, 'handoff')).handoff!;
  const pending = await vi.waitFor(
    async () => {
      const receipt = await read();
      expect(receipt?.state).toBe('starting');
      expect((await f.workspaces.worktree(receipt.targetSessionId))?.setup?.state).toBe('running');
      return receipt;
    },
    { timeout: 3000 },
  );
  await f.handoffs.cancel(f.id, 'handoff');
  expect((await sent).handoff.state).toBe('starting');
  await f.waitFor('cancelled');
  expect((await f.workspaces.worktree(pending.targetSessionId))?.setup?.state).toBe('cancelled');
  expect((await f.handoffs.send(f.id, f.request)).handoff.state).toBe('cancelled');
  expect(f.replies).toEqual([]);
});

it.each(['folder', 'pin'])(
  'recovers a failed new copy (%s) without leaving another session, entry or run',
  async (failure) => {
    const f = await gitMeeting(null);
    mkdirSync(f.copies, { recursive: true });
    const blocker = join(f.copies, (await f.workspaces.binding('default'))!.bindingId);
    if (failure === 'folder') writeFileSync(blocker, 'occupied');
    else f.git('update-ref', 'refs/corral', 'HEAD');
    const sent = () => f.handoffs.send(f.id, f.request);
    await sent();
    const failed = await f.waitFor('drafted');
    expect(failed).toMatchObject({ reason: 'worktree_failed', runId: null });
    expect(f.replies).toEqual([]);
    expect(await f.workspaces.worktree(failed.targetSessionId)).toBeNull();
    expect(existsSync(f.target(failed.targetSessionId))).toBe(false);
    expect(f.git('branch', '--format=%(refname:short)').toString().trim()).toBe('main');
    if (failure === 'folder') rmSync(blocker);
    else f.git('update-ref', '-d', 'refs/corral');
    await sent();
    const started = await f.waitFor('started');
    expect(started).toMatchObject({ state: 'started', targetSessionId: failed.targetSessionId });
    expect(started.execution.checkIds).toBeUndefined();
    expect(await f.workspaces.worktree(started.targetSessionId)).toMatchObject({
      copyGeneration: 1,
    });
    expect((await f.repo.getSession(started.targetSessionId))?.entries).toHaveLength(1);
    expect(await f.repo.listSessions('default')).toHaveLength(2);
  },
);

it.each(['start', 'draft'] as const)(
  'resumes a %s after a setup failure without repeating setup on replay',
  async (action) => {
    const f = await gitMeeting('echo setup >> tries && test -f ready');
    if (action === 'draft') await f.handoffs.send(f.id, { ...f.request, action });
    const first = () =>
      action === 'start'
        ? f.handoffs.send(f.id, f.request)
        : f.handoffs.start(f.id, f.request.commandId, {
            commandId: 'first',
            targetHasDraft: false,
          });
    await first();
    const failed = await f.waitFor('drafted');
    expect(failed).toMatchObject({ state: 'drafted', reason: 'setup_failed', runId: null });
    const copy = f.target(failed.targetSessionId);
    expect(f.replies).toEqual([]);
    writeFileSync(join(copy, 'ready'), 'ready');
    expect((await first()).handoff.reason).toBe('setup_failed');
    const launch = () =>
      f.handoffs.start(f.id, failed.commandId, { commandId: 'retry', targetHasDraft: false });
    await launch();
    const started = await f.waitFor('started');
    expect(started).toMatchObject({ state: 'started', targetSessionId: failed.targetSessionId });
    expect((await launch()).handoff.runId).toBe(started.runId);
    expect(readFileSync(join(copy, 'tries'), 'utf8')).toBe('setup\nsetup\n');
  },
);

it('reuses a copy and its successful setup when the server restarts before dispatch', async () => {
  const f = await gitMeeting('echo ran >> ready');
  const { handoff: draft } = await f.handoffs.send(f.id, { ...f.request, action: 'draft' });
  const id = draft.targetSessionId;
  const copy = f.target(id);
  await f.workspaces.createWorktree(id);
  await vi.waitFor(async () =>
    expect((await f.workspaces.worktree(id))?.setup?.state).toBe('succeeded'),
  );
  const { handoffs, workspaces, repo } = await f.restart();
  await handoffs.start(f.id, draft.commandId, {
    commandId: 'launch',
    targetHasDraft: false,
  });
  const started = await f.waitFor('started');
  expect(started).toMatchObject({ state: 'started', targetSessionId: id, entryId: draft.entryId });
  expect((await workspaces.worktree(id))?.copyGeneration).toBe(1);
  expect(readFileSync(join(copy, 'ready'), 'utf8')).toBe('ran\n');
  expect((await repo.getSession(id))?.entries).toHaveLength(1);
});

it('keeps an existing goal’s continuation limit without adding a judge or reviewer', async () => {
  const f = await gitMeeting(null, true);
  const created = await f.repo.createSession({ projectId: 'default', title: 'Existing' });
  if (!created.ok) throw Error(created.message);
  const { sessionId } = created.session;
  await f.workspaces.createWorktree(sessionId);
  f.server.coordinator.goals!.started(
    sessionId,
    'goal_run',
    {
      kind: 'set',
      input: { criteria: ['Existing goal'], expectedGoalRevision: 0, maxContinuations: 3 },
    },
    { modelProfile: 'model-a' },
  );
  const { handoff } = await f.handoffs.send(f.id, {
    ...f.request,
    target: { kind: 'existing', sessionId },
  });
  expect(handoff.state).toBe('started');
  expect(handoff.execution).toEqual({
    ...f.request.execution,
    checkIds: ['unit'],
    maxContinuations: 3,
  });
  const work = f.server.coordinator.getWorkRequest(handoff.requestId!)!;
  expect(work.maxContinuations).toBe(3);
  expect(work.options.goal).toBeUndefined();
  expect(work.options.reviewer).toBeUndefined();
  await f.handoffs.cancel(f.id, handoff.commandId);
});

it('acknowledges a slow setup and all replays before the agent starts, then dispatches once', async () => {
  const f = await gitMeeting('echo setup >> tries; while [ ! -f ready ]; do sleep 0.1; done');
  const replies: MeetingHandoffReceipt[] = [];
  const send = async () => replies.push((await f.handoffs.send(f.id, f.request)).handoff);
  const first = send();
  const pending = await f.waitFor('starting');
  const copy = f.target(pending.targetSessionId);
  const second = send();
  try {
    await vi.waitFor(
      async () => {
        expect((await f.workspaces.worktree(pending.targetSessionId))?.setup?.state).toBe(
          'running',
        );
        expect(existsSync(join(copy, 'tries'))).toBe(true);
      },
      { timeout: 4000 },
    );
    await vi.waitFor(() => expect(replies).toHaveLength(2));
    for (const receipt of replies)
      expect(receipt).toMatchObject({
        state: 'starting',
        preparingCopy: true,
        runId: null,
        entryId: pending.entryId,
      });
    expect(f.replies).toEqual([]);
    expect((await f.repo.getSession(pending.targetSessionId))?.entries).toMatchObject([
      { entryId: pending.entryId, state: 'undelivered', text: pending.brief, detail: null },
    ]);
    await expect(f.handoffs.send(f.id, { ...f.request, action: 'draft' })).rejects.toMatchObject({
      status: 409,
    });
  } finally {
    writeFileSync(join(copy, 'ready'), 'ok');
    await Promise.all([first, second]);
  }
  const started = await f.waitFor('started');
  expect((await f.handoffs.send(f.id, f.request)).handoff.runId).toBe(started.runId);
  await vi.waitFor(() => expect(f.replies).toHaveLength(1));
  expect(readFileSync(join(copy, 'tries'), 'utf8')).toBe('setup\n');
  expect(f.server.coordinator.listRuns()).toHaveLength(1);
}, 15000);

it('resumes an accepted draft after shutdown during setup, even with ordinary auto-start off', async () => {
  const f = await gitMeeting(
    'if [ -f once ]; then echo resumed > ready; else touch once; sleep 3; fi',
  );
  const { handoff: draft } = await f.handoffs.send(f.id, { ...f.request, action: 'draft' });
  const copy = f.target(draft.targetSessionId);
  const session = (await f.repo.getSession(draft.targetSessionId))!;
  expect(
    (
      await f.repo.updateSession(session.sessionId, {
        expectedRevision: session.revision,
        autoStart: false,
      })
    ).ok,
  ).toBe(true);
  const launch = { commandId: 'launch', targetHasDraft: false };
  expect((await f.handoffs.start(f.id, draft.commandId, launch)).handoff).toMatchObject({
    state: 'starting',
    preparingCopy: true,
  });
  await vi.waitFor(() => expect(existsSync(join(copy, 'once'))).toBe(true), { timeout: 3000 });
  expect(f.replies).toEqual([]);
  const { server, handoffs, repo } = await f.restart();
  const started = await f.waitFor('started');
  await vi.waitFor(() => expect(f.replies).toHaveLength(1));
  expect(f.replies[0]?.ready).toBe(true);
  expect((await handoffs.start(f.id, draft.commandId, launch)).handoff.runId).toBe(started.runId);
  expect(server.coordinator.listRuns()).toHaveLength(1);
  expect((await repo.getSession(session.sessionId))?.entries).toMatchObject([
    { entryId: draft.entryId, runId: started.runId },
  ]);
}, 15000);

it('reconciles a possible dispatch after restart without sending the start again', async () => {
  const f = await gitMeeting(null);
  let boundary = '';
  vi.spyOn(f.server.coordinator, 'startRun').mockImplementationOnce(() => {
    boundary = f.db.prepare<[], string>('SELECT payload_json FROM meeting_handoffs').pluck().get()!;
    throw new Error('lost start reply');
  });
  await f.handoffs.send(f.id, f.request);
  await f.waitFor('uncertain');
  expect(boundary).toBeTruthy();
  f.db.prepare('UPDATE meeting_handoffs SET payload_json=?').run(boundary);
  const { server, handoffs } = await f.restart();
  const restored = await f.waitFor('uncertain');
  expect(restored.reason).toBe('unconfirmed');
  expect((await handoffs.send(f.id, f.request)).handoff.state).toBe('uncertain');
  const retry = await handoffs.start(f.id, restored.commandId, {
    commandId: 'retry',
    targetHasDraft: false,
  });
  expect(retry.handoff.state).toBe('uncertain');
  expect(server.coordinator.listRuns()).toEqual([]);
  expect(f.replies).toEqual([]);
}, 12000);

it('lets ordinary admission start without automatic checks when the harness preview throws', async () => {
  const f = await gitMeeting(null, true);
  const target = await f.repo.createSession({ projectId: 'default', title: 'Copy' });
  if (!target.ok) throw Error(target.message);
  const sessionId = target.session.sessionId;
  await f.workspaces.createWorktree(sessionId);
  const { profileId, revision } = await f.harnesses.save('work', 0, {
    name: 'Work',
    policy: 'trusted-native',
    allowedTools: ['run_check', 'write_file', 'read_file', 'list_files'],
    resources: [],
    startupCommands: [],
  });
  const preview = vi.spyOn(HarnessService.prototype, 'preview').mockImplementationOnce(() => {
    throw new Error('preview unavailable');
  });
  try {
    const { handoff } = await f.handoffs.send(f.id, {
      ...f.request,
      execution: { ...f.request.execution, harness: { profileId, revision } },
      target: { kind: 'existing', sessionId },
    });
    expect(handoff.state).toBe('started');
    expect(handoff.execution.checkIds).toBeUndefined();
    expect(f.server.coordinator.getRunSnapshot(handoff.runId!)?.checks).toBeUndefined();
  } finally {
    preview.mockRestore();
  }
});
