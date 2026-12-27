import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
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
import type {
  MeetingHandoffReceipt,
  MeetingHandoffRequest,
  MeetingView,
  WorkspaceStatus,
} from '@corral/contracts';
import { openDatabase } from '@corral/storage-sqlite';
import { Gate, ScriptedAgentAdapter } from '@corral/testkit';
import { afterEach, expect, it, vi } from 'vitest';
import { WorkspaceService } from '../src/files/service.ts';
import { HarnessService } from '../src/harness/service.ts';
import { startCorralServer } from '../src/index.ts';
import { criteriaMatrix, reviewInputs } from '../src/proof-brief/assemble.ts';

const WAIT = { timeout: 10_000 };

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
    await vi.waitFor(async () => {
      view = (await (await call('GET', path)).json()) as MeetingView;
      expect(view.minutes?.[0]?.document?.candidates).toHaveLength(1);
    }, WAIT);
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
    await vi.waitFor(
      () =>
        expect(server.coordinator.getSnapshot(savedReceipt.runId).projection.status).toBe(
          'succeeded',
        ),
      WAIT,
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
    await vi.waitFor(
      () => expect(server.coordinator.getSnapshot(fork.runId).projection.status).toBe('succeeded'),
      WAIT,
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
    await vi.waitFor(async () => {
      const receipt = (await (await call('GET', `${path}/handoffs/handoff_1`)).json()) as {
        handoff: MeetingHandoffReceipt;
      };
      expect(receipt.handoff.result?.status).toBe('succeeded');
    }, WAIT);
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
    await vi.waitFor(() => expect(prompts.at(-1)).toContain('Work result for discussion'), WAIT);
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

async function gitMeeting(
  setupCommand: string | null,
  trust = false,
  commands = ['unit', 'changed'],
) {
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
  const scripts: Record<string, string> = {
    unit: 'if test -f notes/main.md && ! test -f fixed; then echo "fix missing"; exit 1; fi',
    changed: 'echo old',
    lint: 'echo "existing lint error"; exit 1',
    timeout: 'sleep 3',
    'setup-lint': 'test ! -f ready',
    inconclusive: 'test -f notes/main.md || touch mutation; exit 1',
    broken: 'test ! -f notes/main.md',
  };
  const checks = commands.map((id) => ({
    id,
    name: id,
    argv: id === 'missing' ? ['corral-missing-handoff-check'] : ['sh', id + '.sh'],
    timeoutMs: id === 'timeout' ? 1000 : 5000,
  }));
  writeFileSync(join(original, '.corral', 'checks.json'), JSON.stringify(checks));
  for (const [id, script] of Object.entries(scripts))
    writeFileSync(join(original, id + '.sh'), script);
  git('add', '.');
  git('commit', '-qm', 'base');
  const token = 'test-handoff-token-0123456789abcdef';
  let copy = '';
  const replies: { ready: boolean; writable: boolean; revision: string }[] = [];
  const barriers = new Map<number, Gate>();
  let attempt = 0;
  const pause = (n: number) => {
    const gate = new Gate();
    barriers.set(n, gate);
    cleanups.push(() => gate.open());
    return gate;
  };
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
        beforeReply: async () => barriers.get(++attempt)?.wait(),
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
    writeFileSync(join(original, 'changed.sh'), 'echo changed');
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
  const dbFile = join(root, 'state', '.corral-state', 'corral.db');
  let db = openDatabase(dbFile);
  const interrupt = async (gate: Gate) => {
    const image = join(root, 'interrupted-' + attempt + '.sqlite');
    db.prepare('VACUUM INTO ?').run(image);
    await current.handoffs.cancel(id, request.commandId);
    gate.open();
    await current.server.close();
    db.close();
    copyFileSync(image, dbFile);
    db = openDatabase(dbFile);
    current = await connect();
    return current;
  };
  cleanups.push(() => {
    db.close();
  });
  const waitFor = (state: MeetingHandoffReceipt['state'], commandId = request.commandId) =>
    vi.waitFor(async () => {
      const { handoff } = await current.handoffs.receipt(id, commandId);
      expect(handoff?.state, handoff?.reason).toBe(state);
      return handoff!;
    }, WAIT);
  return {
    server,
    id,
    decision: adopted.decision,
    repo,
    harnesses: new HarnessApi(options),
    options,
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
    get db() {
      return db;
    },
    pause,
    interrupt,
  };
}

it('returns the generated goal marker on adoption and when reopening the meeting', async () => {
  const f = await gitMeeting(null);
  const meetings = new MeetingsApi(f.options);
  const request = {
    commandId: 'generated',
    supersedesVersionId: f.decision.versionId,
    content: f.decision.content,
  };
  const generated = { ...request, generatedGoal: true as const };
  const saved = await meetings.adopt(f.id, generated);
  expect(saved).toMatchObject({ ok: true, decision: { generatedGoal: true } });
  expect(await meetings.adopt(f.id, generated)).toEqual(saved);
  expect(await meetings.adopt(f.id, request)).toMatchObject({ ok: false, error: 'conflict' });
  const view = await meetings.view(f.id);
  expect(view?.decisions?.map((decision) => decision.generatedGoal)).toEqual([undefined, true]);
});

it.each([
  { action: 'draft', failedSetup: false },
  { action: 'start', failedSetup: false },
  { action: 'draft', failedSetup: true },
  { action: 'start', failedSetup: true },
] as const)(
  'prepares the original target for a newer $action when its first draft is superseded (failed setup $failedSetup)',
  async ({ action, failedSetup }) => {
    const f = await gitMeeting(
      failedSetup
        ? 'if test -f tried; then echo ready >> ready; else touch tried; exit 1; fi'
        : 'echo ready >> ready',
    );
    const { handoff: first } = await f.handoffs.send(f.id, {
      ...f.request,
      action: failedSetup ? 'start' : 'draft',
    });
    if (failedSetup) expect((await f.waitFor('drafted')).reason).toBe('setup_failed');
    const copy = f.target(first.targetSessionId);
    const updated = await new MeetingsApi(f.options).adopt(f.id, {
      commandId: 'replacement',
      content: { ...f.decision.content, goal: 'Use the updated plan' },
      supersedesVersionId: first.decisionVersionId,
    });
    if (!updated.ok) throw Error(updated.message);
    const launch = { commandId: 'launch', targetHasDraft: false };
    await expect(f.handoffs.start(f.id, first.commandId, launch)).rejects.toMatchObject({
      status: 400,
      message: expect.stringContaining('current, adopted decision'),
    });
    const { handoff: second } = await f.handoffs.send(f.id, {
      ...f.request,
      commandId: 'second',
      action,
      decisionVersionId: updated.decision.versionId,
      target: { kind: 'existing', sessionId: first.targetSessionId },
    });
    const current = action === 'draft' ? await f.restart() : f;
    const started =
      action === 'draft'
        ? (await current.handoffs.start(f.id, second.commandId, launch)).handoff
        : second;
    expect(started).toMatchObject({ state: 'starting', preparingCopy: true });
    const receipt = await f.waitFor('started', second.commandId);
    await vi.waitFor(
      () =>
        expect(current.server.coordinator.getWorkRequest(receipt.requestId!)?.phase).toBe(
          'completed',
        ),
      WAIT,
    );
    expect(f.replies).toEqual([{ ready: true, writable: true, revision: '' }]);
    expect(readFileSync(join(copy, 'ready'), 'utf8')).toBe('ready\n');
    expect((await f.waitFor('drafted')).runId).toBeNull();
    expect((await current.repo.getSession(first.targetSessionId))?.entries).toMatchObject([
      { entryId: first.entryId, state: 'undelivered', runId: null },
      { entryId: second.entryId, state: 'started', runId: receipt.runId },
    ]);
  },
  15000,
);

it('keeps a request queued while the handoff is checking the target', async () => {
  const f = await gitMeeting(null, true, ['unit']);
  const gate = new Gate();
  afterCheckPreview(() => gate.wait());
  const { handoff } = await f.handoffs.send(f.id, f.request);
  try {
    await vi.waitFor(() => expect(gate.waiting).toBe(1), WAIT);
    const queued = await f.repo.addSessionEntry(handoff.targetSessionId, {
      intent: 'queue',
      state: 'queued',
      text: 'Already queued',
    });
    expect(queued.ok).toBe(true);
  } finally {
    gate.open();
  }
  const receipt = await vi.waitFor(async () => {
    const { handoff } = await f.handoffs.receipt(f.id, f.request.commandId);
    expect(handoff?.state).not.toBe('starting');
    return handoff;
  }, WAIT);
  expect(receipt).toMatchObject({ state: 'drafted', reason: 'target_busy' });
  expect(f.replies).toEqual([]);
}, 15000);

it('starts just one of two saved handoffs racing to set up the same new conversation', async () => {
  const f = await gitMeeting('echo ready >> ready');
  const { handoff: first } = await f.handoffs.send(f.id, { ...f.request, action: 'draft' });
  const copy = f.target(first.targetSessionId);
  const { handoff: second } = await f.handoffs.send(f.id, {
    ...f.request,
    commandId: 'second',
    target: { kind: 'existing', sessionId: first.targetSessionId },
    action: 'draft',
  });
  const gate = f.pause(1);
  const starts = await Promise.all(
    [second, first].map(({ commandId }) =>
      f.handoffs.start(f.id, commandId, { commandId: 'start_' + commandId, targetHasDraft: false }),
    ),
  );
  expect(starts.map(({ handoff }) => handoff.state).sort()).toEqual(['drafted', 'starting']);
  await vi.waitFor(() => expect(gate.waiting).toBe(1), WAIT);
  gate.open();
  await vi.waitFor(
    () => expect(f.server.coordinator.hasPendingWork(first.targetSessionId)).toBe(false),
    WAIT,
  );
  expect(readFileSync(join(copy, 'ready'), 'utf8')).toBe('ready\n');
  expect(f.replies).toEqual([{ ready: true, writable: true, revision: '' }]);
  expect((await f.handoffs.list(f.id)).handoffs.map((h) => h.state).sort()).toEqual([
    'drafted',
    'started',
  ]);
}, 15000);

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
    const verification = work()!.checks!.find((check) => check.runId === runId)!;
    await vi.waitFor(() => {
      expect(
        f.db
          .prepare(
            "SELECT state,verification_id FROM background_checks WHERE run_id=? AND command_id='unit' AND tree=?",
          )
          .get(runId, verification.tree),
      ).toEqual({ state: 'done', verification_id: verification.verificationId });
    }, WAIT);
  }
  expect(
    (await f.workspaces.verifications(draft.targetSessionId)).filter((v) => v.commandId === 'unit'),
  ).toHaveLength(2);
}, 20000);

it.each([
  { commands: ['lint'], rounds: 1 },
  { commands: ['missing', 'lint', 'unit'], rounds: 2 },
])(
  'repairs only new failures with $commands and keeps other evidence visible',
  async ({ commands, rounds }) => {
    const f = await gitMeeting(null, true, commands);
    const { handoff: pending } = await f.handoffs.send(f.id, f.request);
    f.target(pending.targetSessionId);
    const started = await f.waitFor('started');
    const current = () => f.server.coordinator.getWorkRequest(started.requestId!)!;
    await vi.waitFor(
      () =>
        expect(['completed', 'needs_revision', 'unverified', 'failed']).toContain(current().phase),
      WAIT,
    );
    const work = current();
    expect(work).toMatchObject({ phase: 'completed', round: rounds });
    expect(f.replies).toHaveLength(rounds);
    expect(work.checks?.find((check) => check.commandId === 'lint')).toMatchObject({
      verdict: 'fail',
      advisory: 'already_failing',
    });
    expect(
      f.server.coordinator.getRunSnapshot(started.runId!)?.meetingHandoff?.automaticChecks,
    ).toBe(true);
    const sid = started.targetSessionId;
    const bundle = await f.workspaces.runResultBundle!(sid, work.currentRunId);
    expect(bundle.checks.find((check) => check.commandId === 'lint')).toMatchObject({
      advisory: 'already_failing',
      verdict: 'fail',
    });
    await vi.waitFor(async () => {
      const rows = (await f.workspaces.proofBrief(sid)).checksCompare.rows;
      expect(rows.find((row) => row.commandId === 'lint')).toMatchObject({
        change: 'unchanged',
        head: { verdict: 'fail' },
        base: { verdict: 'fail' },
      });
    }, WAIT);
    if (rounds === 2) {
      expect(f.replies[1]?.revision).toContain('fix missing');
      expect(f.replies[1]?.revision).not.toContain('lint');
      expect(
        work.checks?.filter((check) => check.commandId === 'unit').map((check) => check.verdict),
      ).toEqual(['fail', 'pass']);
      await vi.waitFor(async () => {
        const result = await f.workspaces.runResultBundle!(sid, work.currentRunId);
        expect(result.checkQueue).toContainEqual(
          expect.objectContaining({
            commandId: 'missing',
            state: 'skipped',
            reason: 'command_not_found',
          }),
        );
      }, WAIT);
      expect(work.checks?.some((check) => check.commandId === 'missing')).toBe(false);
      await f.handoffs.rediscuss(f.id, started.commandId, {
        commandId: 'discuss_checks',
        mode: 'mock',
      });
      const meeting = await new MeetingsApi(f.options).view(f.id);
      expect(meeting?.rounds.at(-1)?.workResult).toMatchObject({
        diagnostics: { runId: work.currentRunId },
        phase: 'completed',
        checks: expect.arrayContaining([
          expect.objectContaining({ name: 'unit', verdict: 'pass' }),
          expect.objectContaining({ name: 'lint', verdict: 'fail', reason: 'already_failing' }),
        ]),
        additionalChecks: [
          {
            name: 'missing',
            reason: 'command_not_found',
            missingCommand: 'corral-missing-handoff-check',
          },
        ],
      });
      expect(current().runIds).toEqual(work.runIds);
    }
    const status = await f.options.fetch(f.server.url + '/api/v1/assistant/status');
    const row = ((await status.json()) as WorkspaceStatus).finished.rows.find(
      (item) => item.sessionId === sid,
    );
    expect(row?.result).toBeDefined();
    expect(row!.result!.checks).not.toBe('fail');
  },
  30000,
);

it.each([
  { pauseAt: 1, commands: ['lint'], repairs: 0, phase: 'completed' },
  { pauseAt: 1, commands: ['lint', 'unit'], repairs: 1, phase: 'completed' },
  { pauseAt: 2, commands: ['broken'], repairs: 1, phase: 'needs_revision' },
])(
  'follows only the linked handoff after interrupting reply $pauseAt with $commands',
  async ({ pauseAt, commands, repairs, phase }) => {
    const f = await gitMeeting(null, true, commands);
    const gate = f.pause(pauseAt);
    const { handoff } = await f.handoffs.send(f.id, f.request);
    const copy = f.target(handoff.targetSessionId);
    const first = await f.waitFor('started');
    await vi.waitFor(() => expect(gate.waiting).toBe(1), WAIT);
    if (commands.includes('unit')) {
      mkdirSync(join(copy, 'notes'), { recursive: true });
      writeFileSync(join(copy, 'notes/main.md'), 'unfinished');
    }
    const { server, handoffs, options } = await f.interrupt(gate);
    const { coordinator } = server;
    const snapshot = await vi.waitFor(() => {
      const successor = coordinator
        .listRuns()
        .map((r) => coordinator.getRunSnapshot(r.runId))
        .find((run) => run?.recoveryOf);
      expect(successor).toBeDefined();
      expect(coordinator.hasPendingWork(first.targetSessionId)).toBe(false);
      return successor!;
    }, WAIT);
    expect(snapshot.meetingHandoff).toEqual(
      coordinator.getRunSnapshot(first.runId!)!.meetingHandoff,
    );
    const work = coordinator.getWorkRequest(snapshot.requestId)!;
    expect(work).toMatchObject({ phase, remainingContinuations: 1 - repairs });
    expect(f.replies).toHaveLength(1 + repairs);
    if (commands.includes('lint'))
      expect(work.checks).toContainEqual(
        expect.objectContaining({ commandId: 'lint', advisory: 'already_failing' }),
      );
    const later = await handoffs.send(f.id, {
      ...f.request,
      commandId: 'later',
      target: { kind: 'existing', sessionId: first.targetSessionId },
      execution: { ...f.request.execution, checkIds: [] },
    });
    expect(later.handoff.runId).toBeTruthy();
    const result = { runId: work.currentRunId, phase, repairCount: repairs };
    expect((await handoffs.cancel(f.id, first.commandId)).handoff).toMatchObject({
      runId: first.runId,
      result,
    });
    await handoffs.rediscuss(f.id, first.commandId, { commandId: 'discuss', mode: 'mock' });
    const meeting = await new MeetingsApi(options).view(f.id);
    expect(meeting?.rounds.at(-1)?.workResult).toMatchObject({
      diagnostics: { runId: work.currentRunId },
      phase,
      round: repairs + 1,
    });
    await vi.waitFor(
      () =>
        expect(coordinator.getSnapshot(later.handoff.runId!).projection.status).toBe('succeeded'),
      WAIT,
    );
  },
  20000,
);

it.each(['ask', 'accept_edits', 'accept_checks'] as const)(
  'keeps the requested %s permission for the first write after a server restart',
  async (permissionMode) => {
    const f = await gitMeeting(null);
    const before = f.pause(1);
    const { handoff } = await f.handoffs.send(f.id, { ...f.request, permissionMode });
    const copy = f.target(handoff.targetSessionId);
    const first = await f.waitFor('started');
    await vi.waitFor(() => expect(before.waiting).toBe(1), WAIT);
    const { server, handoffs } = await f.interrupt(before);
    const result = await vi.waitFor(async () => {
      const { handoff } = await handoffs.receipt(f.id, first.commandId);
      const result = handoff?.result;
      expect(result?.runId).not.toBe(first.runId);
      expect(['awaiting_user', 'succeeded']).toContain(result?.status);
      return result!;
    }, WAIT);
    expect(existsSync(join(copy, 'notes/main.md'))).toBe(permissionMode !== 'ask');
    expect(server.coordinator.getRunSnapshot(result.runId)).toMatchObject({
      recoveryOf: { sourceRunId: first.runId, mode: 'fresh' },
      permissionMode,
      permissionModeSource: 'request',
    });
    if (permissionMode === 'ask') {
      const { projection } = server.coordinator.getSnapshot(result.runId);
      expect(projection.status).toBe('awaiting_user');
      expect(Object.values(projection.toolCalls).at(-1)?.name).toBe('write_file');
      await handoffs.cancel(f.id, first.commandId);
    }
  },
  15000,
);

it('keeps the failed command and output through repeated restarts during a repair', async () => {
  const f = await gitMeeting(null, true, ['lint', 'unit']);
  const before = f.pause(1);
  const repair = f.pause(3);
  const resumed = f.pause(4);
  const { handoff } = await f.handoffs.send(f.id, f.request);
  f.target(handoff.targetSessionId);
  await vi.waitFor(() => expect(before.waiting).toBe(1), WAIT);
  await f.interrupt(before);
  await vi.waitFor(() => expect(repair.waiting).toBe(1), WAIT);
  await f.interrupt(repair);
  await vi.waitFor(() => expect(resumed.waiting).toBe(1), WAIT);
  const { server } = await f.interrupt(resumed);
  await vi.waitFor(() => expect(f.replies).toHaveLength(2), WAIT);
  expect(f.replies[1]?.revision).toContain('Failed checks: unit');
  expect(f.replies[1]?.revision).toContain('fix missing');
  expect(f.replies[1]?.revision).not.toContain('lint');
  await vi.waitFor(
    () => expect(server.coordinator.hasPendingWork(handoff.targetSessionId)).toBe(false),
    WAIT,
  );
  const { result } = await f.waitFor('started');
  expect(result).toMatchObject({ phase: 'completed', repairCount: 1 });
  const snapshot = server.coordinator.getRunSnapshot(result!.runId)!;
  expect(server.coordinator.getWorkRequest(snapshot.requestId)?.remainingContinuations).toBe(0);
}, 20000);

it('stops the active repair after a restart through the original handoff', async () => {
  const f = await gitMeeting(null, true, ['unit']);
  const before = f.pause(1);
  const repair = f.pause(3);
  const { handoff } = await f.handoffs.send(f.id, f.request);
  f.target(handoff.targetSessionId);
  const first = await f.waitFor('started');
  await vi.waitFor(() => expect(before.waiting).toBe(1), WAIT);
  const { handoffs } = await f.interrupt(before);
  await vi.waitFor(() => expect(repair.waiting).toBe(1), WAIT);
  const active = (await f.waitFor('started')).result!;
  expect(active).toMatchObject({ phase: 'working', repairCount: 1 });
  expect(active.runId).not.toBe(first.runId);
  await handoffs.cancel(f.id, first.commandId);
  repair.open();
  expect((await f.waitFor('cancelled')).result).toMatchObject({
    runId: active.runId,
    phase: 'cancelled',
  });
}, 20000);

function afterCheckPreview(change: (id: string) => void | Promise<void>) {
  const missing = WorkspaceService.prototype.commandMissing;
  const preview = vi
    .spyOn(WorkspaceService.prototype, 'commandMissing')
    .mockImplementationOnce(async function (this: WorkspaceService, id, program) {
      await change(id);
      return missing.call(this, id, program);
    });
  cleanups.push(() => {
    preview.mockRestore();
  });
}

it.each(['admission', 'admission before a restart', 'repair', 'recovery'])(
  'drops only the check whose script lost trust at %s',
  async (stage) => {
    const f = await gitMeeting(null, true, ['lint', 'unit']);
    const gate = stage === 'admission' ? null : f.pause(1);
    const revoke = (id: string) => writeFileSync(join(f.target(id), 'lint.sh'), 'echo changed');
    if (stage.startsWith('admission')) afterCheckPreview(revoke);
    let current = { server: f.server, handoffs: f.handoffs };
    const { handoff } = await f.handoffs.send(f.id, f.request);
    f.target(handoff.targetSessionId);
    if (gate) {
      await vi.waitFor(() => expect(gate.waiting).toBe(1), WAIT);
      revoke(handoff.targetSessionId);
      if (stage === 'repair') gate.open();
      else current = await f.interrupt(gate);
    }
    const { coordinator } = current.server;
    const receipt = await vi.waitFor(async () => {
      const { handoff } = await current.handoffs.receipt(f.id, f.request.commandId);
      expect(handoff?.state).not.toBe('starting');
      expect(coordinator.hasPendingWork(handoff!.targetSessionId)).toBe(false);
      return handoff!;
    }, WAIT);
    expect(receipt).toMatchObject({
      state: 'started',
      execution: { checkIds: ['unit'] },
      result: { phase: 'completed', repairCount: 1 },
    });
    const snapshot = coordinator.getRunSnapshot(receipt.result!.runId)!;
    expect(snapshot.checks?.checkIds).toEqual(['unit']);
    const work = coordinator.getWorkRequest(snapshot.requestId)!;
    expect(work.options.checkIds).toEqual(['unit']);
    expect(work.checks?.filter((c) => c.commandId === 'unit').map((c) => c.verdict)).toEqual([
      'fail',
      'pass',
    ]);
    expect(work.checks).toContainEqual(
      expect.objectContaining({
        commandId: 'lint',
        runId: stage === 'repair' ? work.currentRunId : work.runIds[0],
        verdict: 'unverified',
        advisory: 'unavailable',
      }),
    );
    expect(f.replies).toHaveLength(2);
    expect(f.replies[1]?.revision).toContain('fix missing');
  },
  20000,
);

it.each(['permission mode', 'harness'])(
  'admits a handoff without checks when the actual %s no longer allows any',
  async (rule) => {
    const f = await gitMeeting(null, true, ['unit']);
    if (rule === 'harness') {
      const base = {
        name: 'Work',
        policy: 'trusted-native' as const,
        resources: [],
        startupCommands: [],
        allowedTools: ['write_file', 'read_file', 'list_files'],
      };
      const { profileId, revision } = await f.harnesses.save('work', 0, {
        ...base,
        allowedTools: [...base.allowedTools, 'run_check'],
      });
      f.request.execution.harness = { profileId, revision };
      const project = await f.harnesses.save('narrow', 0, base);
      const current = await f.harnesses.default('project', 'default');
      afterCheckPreview(async () => {
        await f.harnesses.setDefault(current, {
          profileId: project.profileId,
          revision: project.revision,
        });
      });
    } else {
      afterCheckPreview(() => {
        f.db.prepare("UPDATE projects SET permission_mode='accept_edits' WHERE id='default'").run();
      });
    }
    await f.handoffs.send(f.id, f.request);
    const started = await f.waitFor('started');
    const snapshot = f.server.coordinator.getRunSnapshot(started.runId!)!;
    if (rule === 'permission mode') expect(snapshot.permissionMode).toBe('accept_edits');
    else expect(snapshot.harnesses?.main?.allowedTools).not.toContain('run_check');
    expect(snapshot.checks).toBeUndefined();
    expect(started.execution.checkIds).toEqual([]);
    await vi.waitFor(
      () =>
        expect(f.server.coordinator.getWorkRequest(started.requestId!)).toMatchObject({
          phase: 'completed',
          options: { checkIds: [] },
          checks: [{ commandId: 'unit', verdict: 'unverified', advisory: 'unavailable' }],
        }),
      WAIT,
    );
  },
  15000,
);

it('refuses the same untrusted script when the person explicitly required it', async () => {
  const f = await gitMeeting(null, true, ['lint', 'unit']);
  const existing = await f.repo.createSession({ projectId: 'default', title: 'Work' });
  if (!existing.ok) throw Error(existing.message);
  const id = existing.session.sessionId;
  await f.workspaces.createWorktree(id);
  writeFileSync(join(f.target(id), 'lint.sh'), 'echo changed');
  const { handoff } = await f.handoffs.send(f.id, {
    ...f.request,
    target: { kind: 'existing', sessionId: id },
    execution: { ...f.request.execution, checkIds: ['lint', 'unit'] },
  });
  expect(handoff).toMatchObject({ state: 'refused', reason: 'REPOSITORY_TRUST_REQUIRED' });
  expect(f.replies).toEqual([]);
});

it('compares with the prepared start tree and treats inconclusive baselines as advisory', async () => {
  const f = await gitMeeting('touch ready', true, ['setup-lint', 'inconclusive']);
  const { handoff } = await f.handoffs.send(f.id, f.request);
  f.target(handoff.targetSessionId);
  const started = await f.waitFor('started');
  await vi.waitFor(
    () =>
      expect(f.server.coordinator.getWorkRequest(started.requestId!)).toMatchObject({
        phase: 'completed',
        round: 1,
        checks: [
          { commandId: 'setup-lint', verdict: 'fail', advisory: 'already_failing' },
          { commandId: 'inconclusive', verdict: 'fail', advisory: 'baseline_unavailable' },
        ],
      }),
    WAIT,
  );
  expect(f.replies).toHaveLength(1);
}, 15000);

it('never repairs a failure against a different baseline toolchain', async () => {
  const f = await gitMeeting(null, true, ['broken']);
  f.db.exec(`CREATE TRIGGER changed_toolchain AFTER UPDATE OF report_json ON verifications
    WHEN json_extract(NEW.report_json,'$.owner.base')=1 AND json_extract(NEW.report_json,'$.state')='completed'
    BEGIN
      UPDATE verifications SET report_json=json_set(report_json,'$.comparisonFingerprint','${'f'.repeat(64)}') WHERE id=NEW.id;
    END`);
  const { handoff } = await f.handoffs.send(f.id, f.request);
  f.target(handoff.targetSessionId);
  const started = await f.waitFor('started');
  const work = await vi.waitFor(() => {
    const work = f.server.coordinator.getWorkRequest(started.requestId!);
    expect(work?.phase).toMatch(/^(completed|needs_revision)$/);
    return work;
  }, WAIT);
  expect(work).toMatchObject({
    phase: 'completed',
    round: 1,
    checks: [{ commandId: 'broken', verdict: 'fail', advisory: 'baseline_unavailable' }],
  });
  expect(f.replies).toHaveLength(1);
  expect((await f.workspaces.proofBrief(handoff.targetSessionId)).checksCompare.rows).toMatchObject(
    [
      {
        commandId: 'broken',
        change: 'comparison_unavailable',
        comparisonReason: 'configuration_changed',
      },
    ],
  );
}, 15000);

it('still gates an unfixed regression after the repair round', async () => {
  const f = await gitMeeting(null, true, ['broken']);
  const { handoff } = await f.handoffs.send(f.id, f.request);
  f.target(handoff.targetSessionId);
  const started = await f.waitFor('started');
  await vi.waitFor(
    () =>
      expect(f.server.coordinator.getWorkRequest(started.requestId!)).toMatchObject({
        phase: 'needs_revision',
        round: 2,
      }),
    WAIT,
  );
  expect(f.replies).toHaveLength(2);
  expect((await f.workspaces.proofBrief(handoff.targetSessionId)).checksCompare.rows).toMatchObject(
    [{ commandId: 'broken', change: 'newly_failing' }],
  );
}, 15000);

it('keeps a timed-out automatic check advisory without a second execution in the queue', async () => {
  const f = await gitMeeting(null, true, ['timeout']);
  const { handoff } = await f.handoffs.send(f.id, f.request);
  f.target(handoff.targetSessionId);
  const started = await f.waitFor('started');
  await vi.waitFor(
    () =>
      expect(f.server.coordinator.getWorkRequest(started.requestId!)).toMatchObject({
        phase: 'completed',
        round: 1,
        checks: [
          {
            commandId: 'timeout',
            verdict: 'unverified',
            advisory: 'unavailable',
            reason: 'timed_out',
          },
        ],
      }),
    WAIT,
  );
  await vi.waitFor(async () => {
    const result = await f.workspaces.runResultBundle!(handoff.targetSessionId, started.runId!);
    expect(result.checkQueue).toEqual([]);
    expect(result.checks).toHaveLength(1);
  }, WAIT);
  const work = f.server.coordinator.getWorkRequest(started.requestId!)!;
  const report = { verificationId: work.checks![0]!.verificationId, reason: 'timed_out' };
  const result = await f.workspaces.runResultBundle!(handoff.targetSessionId, started.runId!);
  expect(result.checks).toMatchObject([
    { ...report, verdict: 'inconclusive', qualifiesForRunEnd: false },
  ]);
  expect((await f.workspaces.proofBrief(handoff.targetSessionId)).checksCompare.rows).toMatchObject(
    [
      {
        change: 'comparison_unavailable',
        head: {
          verdict: 'inconclusive',
          reason: report.reason,
          provenance: { sourceId: report.verificationId },
        },
      },
    ],
  );
}, 15000);

it('stops before a repair even when a passing baseline arrives after cancellation', async () => {
  const f = await gitMeeting(null, true, ['unit']);
  const gate = new Gate();
  const plan = WorkspaceService.prototype.planBackgroundCheck;
  const paused = vi
    .spyOn(WorkspaceService.prototype, 'planBackgroundCheck')
    .mockImplementation(async function (this: WorkspaceService, entry) {
      if (entry.baseFor) await gate.wait();
      return plan.call(this, entry);
    });
  try {
    const { handoff } = await f.handoffs.send(f.id, f.request);
    f.target(handoff.targetSessionId);
    await vi.waitFor(() => expect(gate.waiting).toBe(1), WAIT);
    await f.handoffs.cancel(f.id, handoff.commandId);
    await f.waitFor('cancelled');
  } finally {
    gate.open();
    paused.mockRestore();
  }
  await vi.waitFor(() => {
    expect(
      f.db.prepare("SELECT count(*) FROM background_checks WHERE state='done'").pluck().get(),
    ).toBe(2);
  }, WAIT);
  expect(f.replies).toHaveLength(1);
  expect(f.server.coordinator.listRuns()).toHaveLength(1);
}, 15000);

it('still requires explicit checks even when the initial tree already fails', async () => {
  const f = await gitMeeting(null, true, ['lint']);
  const { handoff } = await f.handoffs.send(f.id, {
    ...f.request,
    execution: { ...f.request.execution, checkIds: ['lint'], maxContinuations: 0 },
  });
  f.target(handoff.targetSessionId);
  const started = await f.waitFor('started');
  await vi.waitFor(
    () =>
      expect(f.server.coordinator.getWorkRequest(started.requestId!)).toMatchObject({
        phase: 'needs_revision',
        round: 1,
        checks: [{ commandId: 'lint', verdict: 'fail' }],
      }),
    WAIT,
  );
}, 15000);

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
    await vi.waitFor(() => {
      const { status } = f.server.coordinator.getSnapshot(handoff.runId!).projection;
      expect(status, commandId).toBe('succeeded');
      expect(f.server.coordinator.hasPendingWork(sessionId), commandId).toBe(false);
    }, WAIT);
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
  }, WAIT);
  await f.handoffs.cancel(f.id, 'ask');
}, 15000);

function pauseCopyCreation(afterCreation: boolean) {
  const gate = new Gate();
  const original = WorkspaceService.prototype.createWorktree;
  const paused = vi
    .spyOn(WorkspaceService.prototype, 'createWorktree')
    .mockImplementationOnce(async function (this: WorkspaceService, ...args) {
      if (!afterCreation) await gate.wait();
      const copy = await original.apply(this, args);
      if (afterCreation) await gate.wait();
      return copy;
    });
  cleanups.push(() => {
    paused.mockRestore();
  });
  return gate;
}

it.each(['before creation', 'before setup', 'during setup'])(
  'prepares the copy for the second saved handoff when the first is cancelled %s',
  async (stage) => {
    const f = await gitMeeting(
      stage === 'during setup'
        ? 'if test -f once; then echo ready >> ready; else touch once; sleep 15; fi'
        : 'echo ready >> ready',
    );
    const { handoff: first } = await f.handoffs.send(f.id, { ...f.request, action: 'draft' });
    const copy = f.target(first.targetSessionId);
    const { handoff: second } = await f.handoffs.send(f.id, {
      ...f.request,
      commandId: 'second',
      action: 'draft',
      target: { kind: 'existing', sessionId: first.targetSessionId },
    });
    const gate = stage === 'during setup' ? null : pauseCopyCreation(stage === 'before setup');
    try {
      await f.handoffs.start(f.id, first.commandId, { commandId: 'start1', targetHasDraft: false });
      await vi.waitFor(
        () => expect(gate ? gate.waiting === 1 : existsSync(join(copy, 'once'))).toBe(true),
        WAIT,
      );
      await f.handoffs.cancel(f.id, first.commandId);
    } finally {
      gate?.open();
    }
    expect((await f.waitFor('cancelled')).runId).toBeNull();
    const { handoffs, server, workspaces } = await f.restart();
    await handoffs.start(f.id, second.commandId, { commandId: 'start2', targetHasDraft: false });
    const started = await f.waitFor('started', second.commandId);
    await vi.waitFor(
      () => expect(server.coordinator.hasPendingWork(started.targetSessionId)).toBe(false),
      WAIT,
    );
    expect(f.replies).toEqual([{ ready: true, writable: true, revision: '' }]);
    expect((await workspaces.worktree(started.targetSessionId))?.setup?.state).toBe('succeeded');
    expect(readFileSync(join(copy, 'ready'), 'utf8')).toBe('ready\n');
  },
  15000,
);

it('cancels while git creates a new copy without ever starting its setup or agent', async () => {
  const f = await gitMeeting('echo ready >> ready');
  const gate = pauseCopyCreation(false);
  const sent = f.handoffs.send(f.id, f.request);
  try {
    await vi.waitFor(() => expect(gate.waiting).toBe(1), WAIT);
    await f.handoffs.cancel(f.id, 'handoff');
  } finally {
    gate.open();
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
  const pending = await vi.waitFor(async () => {
    const receipt = await read();
    expect(receipt?.state).toBe('starting');
    expect((await f.workspaces.worktree(receipt.targetSessionId))?.setup?.state).toBe('running');
    return receipt;
  }, WAIT);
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

it.each([
  { action: 'start', restart: false },
  { action: 'draft', restart: true },
] as const)(
  'resumes a $action after a setup failure without repeating setup on replay (restart $restart)',
  async ({ action, restart }) => {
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
    const api = restart ? (await f.restart()).handoffs : f.handoffs;
    const launch = () =>
      api.start(f.id, failed.commandId, { commandId: 'retry', targetHasDraft: false });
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
  await vi.waitFor(
    async () => expect((await f.workspaces.worktree(id))?.setup?.state).toBe('succeeded'),
    WAIT,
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
    await vi.waitFor(async () => {
      expect((await f.workspaces.worktree(pending.targetSessionId))?.setup?.state).toBe('running');
      expect(existsSync(join(copy, 'tries'))).toBe(true);
    }, WAIT);
    await vi.waitFor(() => expect(replies).toHaveLength(2), WAIT);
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
  await vi.waitFor(() => expect(f.replies).toHaveLength(1), WAIT);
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
  await vi.waitFor(() => expect(existsSync(join(copy, 'once'))).toBe(true), WAIT);
  expect(f.replies).toEqual([]);
  const { server, handoffs, repo } = await f.restart();
  const started = await f.waitFor('started');
  await vi.waitFor(() => expect(f.replies).toHaveLength(1), WAIT);
  expect(f.replies[0]?.ready).toBe(true);
  expect((await handoffs.start(f.id, draft.commandId, launch)).handoff.runId).toBe(started.runId);
  expect(server.coordinator.listRuns()).toHaveLength(1);
  expect((await repo.getSession(session.sessionId))?.entries).toMatchObject([
    { entryId: draft.entryId, runId: started.runId },
  ]);
}, 15000);

it('retries an unrecorded start after restart and reconciles the recorded start on later replays', async () => {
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
  const restored = await f.waitFor('started');
  expect((await handoffs.send(f.id, f.request)).handoff.runId).toBe(restored.runId);
  const retry = await handoffs.start(f.id, restored.commandId, {
    commandId: 'retry',
    targetHasDraft: false,
  });
  expect(retry.handoff.runId).toBe(restored.runId);
  expect(server.coordinator.listRuns()).toHaveLength(1);
  await vi.waitFor(
    () => expect(server.coordinator.getWorkRequest(restored.requestId!)?.phase).toBe('completed'),
    WAIT,
  );
  expect(f.replies).toHaveLength(1);
  f.db.prepare('UPDATE meeting_handoffs SET payload_json=?').run(boundary);
  const again = await f.restart();
  expect((await f.waitFor('started')).runId).toBe(restored.runId);
  expect(again.server.coordinator.listRuns()).toHaveLength(1);
  expect(f.replies).toHaveLength(1);
}, 20000);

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
