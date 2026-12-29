import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MeetingHandoffRequest, Receipt } from '@corral/contracts';
import { emptyProjection } from '@corral/core';
import { openDatabase, SqliteCorralRepository, SqliteRunStore } from '@corral/storage-sqlite';
import { FakeClock, runSnapshot } from '@corral/testkit';
import { afterEach, expect, it, vi } from 'vitest';
import {
  type MeetingHandoffDeps,
  MeetingHandoffService,
  type MeetingHandoffStart,
} from '../src/meeting-handoffs.ts';

const databases: ReturnType<typeof openDatabase>[] = [];
const directories: string[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) if (db.open) db.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true });
});
const config = {
  version: 1 as const,
  participants: ['a', 'b'].map((participantId) => ({
    participantId,
    name: participantId,
    prompt: 'Review',
    modelProfile: 'model-a',
  })),
  secretary: { modelProfile: 'model-a' },
};
const decision = {
  versionId: 'decision_1',
  commandId: 'adopt_1',
  minutesId: 'minutes_1',
  candidateId: 'candidate_1',
  supersedesVersionId: null,
  createdAt: '2026-10-23T00:00:00Z',
  content: {
    goal: 'Ship a readable report',
    scope: ['Report'],
    excludedScope: ['Deployment'],
    acceptanceCriteria: ['Reviewable output'],
    remainingDissent: ['b prefers a smaller scope'],
    evidence: ['Selected source'],
    risks: ['Source is incomplete'],
    actions: ['Write report'],
    rejectedAlternatives: ['Deploy automatically'],
  },
};
const accepted = (id: string): Receipt => ({
  commandId: id,
  runId: 'run_1',
  status: 'applied',
  acceptedSeq: 1,
  target: 'run:run_1',
  requestedBoundary: 'immediate',
  relatedEventIds: [],
});

async function setup(path = ':memory:') {
  const db = openDatabase(path);
  databases.push(db);
  const clock = new FakeClock();
  const repository = new SqliteCorralRepository(db, { clock });
  const source = await repository.createSession({
    projectId: 'default',
    title: 'Meeting',
    meeting: config,
  });
  const target = await repository.createSession({ projectId: 'default', title: 'Work' });
  if (!source.ok || !target.ok) throw new Error('fixture');
  db.prepare('UPDATE work_sessions SET meeting_json=? WHERE id=?').run(
    JSON.stringify({ ...source.session.meeting, decisions: [decision], decisionWithdrawals: [] }),
    source.session.sessionId,
  );
  const starts = new Map<string, { runId: string | null; receipt: Receipt }>();
  const recordStart = (
    input: MeetingHandoffStart,
    result = { runId: 'run_1', receipt: accepted(input.commandId) },
    database = db,
  ) => {
    new SqliteRunStore(database).insertRun({
      runId: result.runId,
      sessionId: input.sessionId,
      snapshot: runSnapshot(),
      projection: { ...emptyProjection(result.runId), status: 'succeeded' },
    });
    starts.set(input.commandId, result);
    return result;
  };
  const start = vi.fn<MeetingHandoffDeps['start']>(async (input) => recordStart(input));
  const activeRun = vi.fn(() => false);
  let cancelled = false;
  const cancelStart = vi.fn(async () => {
    if (starts.size > 0) cancelled = true;
  });
  const discuss = vi.fn<MeetingHandoffDeps['discuss']>(async () => ({
    ok: true as const,
    outcome: 'started' as const,
    roundId: 'round_1',
  }));
  const deps: MeetingHandoffDeps = {
    clock,
    start,
    previous: (id: string) => starts.get(id) ?? null,
    activeRun,
    cancelStart,
    discuss,
    runResult: (runId) => ({
      runId,
      phase: cancelled ? 'cancelled' : cancelStart.mock.calls.length ? 'working' : 'completed',
      status: cancelled ? 'cancelled' : cancelStart.mock.calls.length ? 'running' : 'succeeded',
      repairCount: 0,
      conditions: { options: { choice: { modelProfile: 'model-a' }, mode: 'mock' } },
      artifactVersionId: 'version_1',
      text: 'The report.',
    }),
  };
  const service = new MeetingHandoffService(db, repository, deps);
  const request: MeetingHandoffRequest = {
    commandId: 'handoff_1',
    decisionVersionId: decision.versionId,
    target: { kind: 'existing', sessionId: target.session.sessionId },
    action: 'start',
    execution: { choice: { modelProfile: 'model-a' } },
    mode: 'mock',
    targetHasDraft: false,
  };
  return {
    db,
    repository,
    source: source.session,
    target: target.session,
    service,
    request,
    deps,
    start,
    activeRun,
    cancelStart,
    starts,
    recordStart,
    discuss,
  };
}

it('hands off only the adopted brief and preserves session execution defaults', async () => {
  const f = await setup();
  const receipt = await f.service.send(f.source.sessionId, {
    ...f.request,
    permissionMode: 'accept_checks',
  });
  expect(receipt.permissionMode).toBe('accept_checks');
  expect(f.start.mock.calls[0]?.[0].permissionMode).toBe('accept_checks');
  expect(receipt).toMatchObject({
    state: 'started',
    runId: 'run_1',
    targetSessionId: f.target.sessionId,
  });
  expect(receipt.brief).toContain('b prefers a smaller scope');
  expect(receipt.brief).toContain('Rejected background');
  expect(receipt.criteria).toEqual(['Reviewable output']);
  expect(receipt.sourceTitle).toBe(f.source.title);
  expect(receipt.targetTitle).toBe(f.target.title);
  const target = await f.repository.getSession(f.target.sessionId);
  expect(target).toMatchObject({ choice: null });
  expect(target?.entries).toHaveLength(1);
  expect(target?.entries[0]).toMatchObject({
    state: 'started',
    runId: 'run_1',
    commandId: receipt.startCommandId,
    permissionMode: 'accept_checks',
  });
  expect(target?.entries[0]?.meetingHandoff).toMatchObject({
    sourceSessionId: f.source.sessionId,
    commandId: f.request.commandId,
    decisionVersionId: decision.versionId,
  });
  expect(f.service.list(f.source.sessionId)).toEqual(f.service.list(f.target.sessionId));
  expect(f.start).toHaveBeenCalledTimes(1);
});

it('refuses candidates, withdrawn decisions, other projects, meetings and archives before any start', async () => {
  const f = await setup();
  await expect(
    f.service.send(f.source.sessionId, { ...f.request, decisionVersionId: 'candidate_1' }),
  ).rejects.toThrow('adopted');
  for (const sessionId of [f.source.sessionId, 'missing']) {
    await expect(
      f.service.send(f.source.sessionId, { ...f.request, target: { kind: 'existing', sessionId } }),
    ).rejects.toThrow();
  }
  const project = await f.repository.createProject({ name: 'Other' });
  if (!project.ok) throw new Error('fixture');
  const other = await f.repository.createSession({
    projectId: project.project.projectId,
    title: 'Other',
  });
  if (!other.ok) throw new Error('fixture');
  await expect(
    f.service.send(f.source.sessionId, {
      ...f.request,
      target: { kind: 'existing', sessionId: other.session.sessionId },
    }),
  ).rejects.toThrow();
  await f.repository.updateSession(f.target.sessionId, {
    expectedRevision: f.target.revision,
    archived: true,
  });
  await expect(f.service.send(f.source.sessionId, f.request)).rejects.toThrow();
  const meeting = (await f.repository.getSession(f.source.sessionId))?.meeting;
  f.db.prepare('UPDATE work_sessions SET meeting_json=? WHERE id=?').run(
    JSON.stringify({
      ...meeting,
      decisionWithdrawals: [
        {
          commandId: 'withdraw_1',
          versionId: decision.versionId,
          reason: 'Changed',
          createdAt: decision.createdAt,
        },
      ],
    }),
    f.source.sessionId,
  );
  await expect(
    f.service.send(f.source.sessionId, { ...f.request, target: { kind: 'new', title: 'New' } }),
  ).rejects.toThrow('adopted');
  expect(f.start).not.toHaveBeenCalled();
});

it.each(['draft', 'active', 'composer', 'pending'] as const)(
  'preserves the target and records only a draft for %s',
  async (reason) => {
    const f = await setup();
    if (reason === 'active') f.activeRun.mockReturnValue(true);
    if (reason === 'pending')
      await f.repository.addSessionEntry(f.target.sessionId, {
        intent: 'next',
        text: 'Do not overwrite',
        state: 'undelivered',
      });
    const receipt = await f.service.send(f.source.sessionId, {
      ...f.request,
      action: reason === 'draft' ? 'draft' : 'start',
      targetHasDraft: reason === 'composer',
    });
    expect(receipt.state).toBe('drafted');
    expect(f.start).not.toHaveBeenCalled();
    expect((await f.repository.getSession(f.target.sessionId))?.entries.at(-1)).toMatchObject({
      state: 'undelivered',
      runId: null,
    });
  },
);

it('repeats a new-session command without another session, entry or run, including service recovery', async () => {
  const f = await setup();
  const request = { ...f.request, target: { kind: 'new' as const, title: 'New work' } };
  const [first, second] = await Promise.all([
    f.service.send(f.source.sessionId, request),
    f.service.send(f.source.sessionId, request),
  ]);
  expect(second).toEqual(first);
  const restarted = new MeetingHandoffService(f.db, f.repository, f.deps);
  expect(await restarted.send(f.source.sessionId, request)).toEqual(first);
  expect(restarted.receipt(f.source.sessionId, request.commandId)).toEqual(first);
  expect(await f.repository.listSessions('default')).toHaveLength(3);
  expect((await f.repository.getSession(first.targetSessionId))?.entries).toHaveLength(1);
  expect(f.start).toHaveBeenCalledTimes(1);
  await expect(restarted.send(f.source.sessionId, { ...request, action: 'draft' })).rejects.toThrow(
    'different',
  );
});

it('reconciles a lost start response from its receipt without dispatching again', async () => {
  const f = await setup();
  f.start.mockImplementationOnce(async (input) => {
    f.recordStart(input);
    throw new Error('connection dropped');
  });
  expect(await f.service.send(f.source.sessionId, f.request)).toMatchObject({
    state: 'started',
    runId: 'run_1',
  });
  expect(f.service.receipt(f.source.sessionId, f.request.commandId)).toMatchObject({
    state: 'started',
    runId: 'run_1',
  });
  expect(f.start).toHaveBeenCalledTimes(1);
});

it('cancellation wins a start race and later resends never restart it', async () => {
  const f = await setup();
  let finish!: (value: { runId: string; receipt: Receipt }) => void;
  f.start.mockImplementationOnce(
    (input) =>
      new Promise((resolve) => {
        finish = (result) => {
          f.recordStart(input, result);
          resolve(result);
        };
      }),
  );
  const sending = f.service.send(f.source.sessionId, f.request);
  await vi.waitFor(() => expect(f.start).toHaveBeenCalledTimes(1));
  expect(await f.service.cancel(f.source.sessionId, f.request.commandId)).toMatchObject({
    state: 'cancelled',
  });
  finish({ runId: 'run_1', receipt: accepted('start') });
  expect(await sending).toMatchObject({ state: 'cancelled', runId: 'run_1' });
  expect(await f.service.send(f.source.sessionId, f.request)).toMatchObject({ state: 'cancelled' });
  expect(f.cancelStart).toHaveBeenCalledTimes(2);
  expect(f.start).toHaveBeenCalledTimes(1);
});

it('keeps a multiround cancellation pending until the runtime confirms cleanup', async () => {
  const f = await setup();
  await f.service.send(f.source.sessionId, f.request);
  let stopped = false;
  f.deps.runResult = () => ({
    runId: 'run_2',
    repairCount: 1,
    conditions: { options: { choice: { modelProfile: 'model-a' }, mode: 'mock' } },
    phase: stopped ? 'cancelled' : 'stopping',
    status: stopped ? 'cancelled' : 'cancelling',
    artifactVersionId: null,
    text: null,
  });
  const cancel = await f.service.cancel(f.source.sessionId, f.request.commandId);
  expect(cancel).toMatchObject({
    state: 'uncertain',
    runId: 'run_1',
    result: { phase: 'stopping' },
  });
  expect((await f.repository.getSession(f.target.sessionId))?.entries[0]?.state).toBe('started');
  stopped = true;
  expect(f.service.receipt(f.source.sessionId, f.request.commandId)).toMatchObject({
    state: 'cancelled',
    result: { phase: 'cancelled', runId: 'run_2' },
  });
  expect((await f.repository.getSession(f.target.sessionId))?.entries[0]?.state).toBe('dismissed');
});

it('reads never start a round and explicit rediscussion pins the terminal result', async () => {
  const f = await setup();
  const receipt = await f.service.send(f.source.sessionId, f.request);
  f.service.receipt(f.source.sessionId, f.request.commandId);
  f.service.list(f.source.sessionId);
  expect(f.discuss).not.toHaveBeenCalled();
  await f.service.rediscuss(f.source.sessionId, f.request.commandId, {
    commandId: 'discuss_1',
    mode: 'mock',
  });
  expect(f.discuss).toHaveBeenCalledWith(
    f.source.sessionId,
    expect.objectContaining({
      text: 'Does this result meet what we agreed on?',
      commandId: 'discuss_1',
      kind: 'message',
    }),
    expect.objectContaining({ text: 'The report.', round: 1 }),
  );
  expect(receipt.result?.artifactVersionId).toBe('version_1');
});

it('asks only the participant who raised a criterion, with what they raised, and refuses anyone else', async () => {
  const f = await setup();
  const meeting = {
    ...f.source.meeting,
    decisions: [
      {
        ...decision,
        itemMetadata: [
          {
            itemId: 'item_1',
            field: 'acceptanceCriteria',
            index: 0,
            sourceRefs: [{ roundId: 'round_0', participantId: 'b' }],
          },
        ],
      },
    ],
    decisionWithdrawals: [],
  };
  f.db
    .prepare('UPDATE work_sessions SET meeting_json=? WHERE id=?')
    .run(JSON.stringify(meeting), f.source.sessionId);
  await f.service.send(f.source.sessionId, f.request);
  const ask = (participantId: string) =>
    f.service.rediscuss(f.source.sessionId, f.request.commandId, {
      commandId: `ask_${participantId}`,
      mode: 'mock',
      ask: { participantId, question: '이 결과로 풀렸나요?' },
    });
  await expect(ask('a')).rejects.toMatchObject({ status: 400 });
  expect(f.discuss).not.toHaveBeenCalled();
  await ask('b');
  expect(f.discuss).toHaveBeenCalledTimes(1);
  const [, sent] = f.discuss.mock.calls[0] as unknown as [
    string,
    { text: string; mentions: string[] },
  ];
  expect(sent.mentions).toEqual(['b']);
  expect(sent.text).toBe('이 결과로 풀렸나요?');
  expect(f.discuss.mock.calls[0]?.at(2)).toMatchObject({
    points: ['Reviewable output'],
    text: 'The report.',
  });
});

it('discusses the last revision while preserving the handoff start identity', async () => {
  const f = await setup();
  await f.service.send(f.source.sessionId, f.request);
  f.deps.runResult = () => ({
    runId: 'run_2',
    phase: 'needs_revision',
    status: 'succeeded',
    artifactVersionId: 'version_2',
    text: 'Latest report.',
    repairCount: 1,
    conditions: {
      options: { choice: { modelProfile: 'model-a' }, mode: 'mock' },
      reason: 'repeated_failure',
      checks: [
        { runId: 'run_1', commandId: 'build', verdict: 'fail' },
        { runId: 'run_1', commandId: 'lint', verdict: 'unverified', advisory: 'unavailable' },
        {
          runId: 'run_1',
          commandId: 'timeout',
          verdict: 'unverified',
          advisory: 'unavailable',
          verificationId: 'old_timeout',
        },
        { runId: 'run_2', commandId: 'build', verdict: 'pass' },
        { runId: 'run_2', commandId: 'types', verdict: 'unverified', advisory: 'unavailable' },
        {
          runId: 'run_2',
          commandId: 'prepared',
          name: 'Prepared',
          verdict: 'unverified',
          reason: 'setup_failed',
        },
        {
          runId: 'run_2',
          commandId: 'earlier',
          name: 'Earlier',
          verdict: 'unverified',
          reason: 'checked_earlier_tree',
        },
      ],
      judgements: [
        { runId: 'run_2', verdict: 'unmet', modelCallId: 'judge', inputTokens: 1, outputTokens: 1 },
      ],
      reviews: [
        {
          attemptId: 'attempt',
          modelProfile: 'model-a',
          criteriaVersionId: 'v2',
          target: { runId: 'run_2', artifactVersionId: 'version_2' },
          status: 'submitted',
          submission: {
            attemptId: 'attempt',
            criteriaVersionId: 'v2',
            artifactVersionId: 'version_2',
            verdict: 'pass',
            summary: 'OK',
            evidenceRefs: ['version_2'],
            findings: [],
          },
        },
      ],
      approval: { attemptId: 'user' },
    },
  });
  const receipt = f.service.receipt(f.source.sessionId, f.request.commandId);
  expect(receipt).toMatchObject({
    runId: 'run_1',
    result: { runId: 'run_2', phase: 'needs_revision', artifactVersionId: 'version_2' },
  });
  await f.service.rediscuss(f.source.sessionId, f.request.commandId, {
    commandId: 'new_round',
    mode: 'mock',
  });
  expect(f.discuss.mock.calls[0]?.at(2)).toMatchObject({
    diagnostics: { runId: 'run_2', artifactVersionId: 'version_2' },
    phase: 'needs_revision',
    text: 'Latest report.',
    round: 2,
    checks: [
      { name: 'lint', verdict: 'unverified', reason: 'unavailable' },
      { verdict: 'pass' },
      { name: 'types', verdict: 'unverified', reason: 'unavailable' },
      { name: 'Prepared', verdict: 'unverified', reason: 'setup_failed' },
      { name: 'Earlier', verdict: 'unverified', reason: 'checked_earlier_tree' },
    ],
    review: 'pass',
    goal: 'unmet',
    adoption: 'not decided',
    reason: 'repeated_failure',
  });
});

it('shortens long work results separately from the localized question', async () => {
  const f = await setup();
  await f.service.send(f.source.sessionId, f.request);
  const result = f.deps.runResult('run_1')!;
  f.deps.runResult = () => ({ ...result, text: 'start' + 'x'.repeat(22000) + 'end' });
  await f.service.rediscuss(f.source.sessionId, f.request.commandId, {
    commandId: 'discuss',
    mode: 'mock',
    question: '결정한 대로 됐나요?',
  });
  expect(f.discuss.mock.calls[0]?.at(1)).toMatchObject({ text: '결정한 대로 됐나요?' });
  expect(f.discuss.mock.calls[0]?.at(2)).toMatchObject({
    shortened: true,
    text: expect.stringMatching(/^start[\s\S]{0,19990}end$/),
  });
});

it.each(['queued', 'uncertain', 'missing receipt'] as const)(
  'does not bypass %s work when starting a saved handoff',
  async (blocker) => {
    const f = await setup();
    const id = f.source.sessionId;
    const target = f.target.sessionId;
    if (blocker === 'queued') {
      const queued = await f.repository.addSessionEntry(target, {
        intent: 'queue',
        state: 'queued',
        text: 'Keep this first',
      });
      expect(queued.ok).toBe(true);
    } else {
      if (blocker === 'uncertain') f.start.mockRejectedValueOnce(new Error('lost response'));
      const sibling = await f.service.send(id, {
        ...f.request,
        commandId: 'sibling',
        action: blocker === 'uncertain' ? 'start' : 'draft',
      });
      expect(sibling.state).toBe(blocker === 'uncertain' ? 'uncertain' : 'drafted');
      if (blocker === 'missing receipt') f.db.prepare('DELETE FROM meeting_handoffs').run();
    }
    const draft = await f.service.send(id, f.request);
    expect(draft).toMatchObject({ state: 'drafted', reason: 'pending_requests' });
    expect(
      await f.service.startDraft(id, draft.commandId, {
        commandId: 'launch',
        targetHasDraft: false,
      }),
    ).toMatchObject({ state: 'drafted', reason: 'target_busy', runId: null });
    expect(f.starts.size).toBe(0);
  },
);

it('excludes pinned PR reviews when selecting a target and launching a saved draft', async () => {
  const f = await setup();
  const id = f.source.sessionId;
  const draft = await f.service.send(id, { ...f.request, action: 'draft' });
  f.db.prepare('UPDATE work_sessions SET review_pr_origin_json=? WHERE id=?').run(
    JSON.stringify({
      repository: 'acme/widgets',
      number: 12,
      baseRefName: 'main',
      headRefName: 'topic',
      baseSha: 'a'.repeat(40),
      headSha: 'b'.repeat(40),
      mergeBase: 'a'.repeat(40),
      observedAt: decision.createdAt,
    }),
    f.target.sessionId,
  );
  await expect(f.service.send(id, { ...f.request, commandId: 'other' })).rejects.toMatchObject({
    status: 400,
  });
  expect(
    await f.service.startDraft(id, draft.commandId, { commandId: 'launch', targetHasDraft: false }),
  ).toMatchObject({ state: 'drafted', runId: null });
  expect(f.start).not.toHaveBeenCalled();
  expect(f.repository.session(f.target.sessionId)?.entries).toHaveLength(1);
});

it('updates the handoff and its entry when a draft replaces pending work as the blocker', async () => {
  const f = await setup();
  const target = f.target.sessionId;
  const saved = await f.repository.addSessionEntry(target, {
    intent: 'next',
    state: 'undelivered',
    text: 'First',
  });
  if (!saved.ok) throw new Error(saved.message);
  const held = await f.service.send(f.source.sessionId, f.request);
  expect(held.reason).toBe('pending_requests');
  const pending = saved.session.entries[0];
  if (!pending) throw new Error('Missing pending request');
  await f.repository.updateSessionEntry(target, pending.entryId, {
    state: 'dismissed',
  });
  const retry = await f.service.startDraft(f.source.sessionId, held.commandId, {
    commandId: 'launch',
    targetHasDraft: true,
  });
  expect(retry).toMatchObject({ state: 'drafted', reason: 'draft_open' });
  expect(f.repository.session(target)?.entries.at(-1)).toMatchObject({
    entryId: held.entryId,
    detail: retry.detail,
  });
  expect(f.start).not.toHaveBeenCalled();
});

it('explicitly launches a draft once using its pinned request and original entry', async () => {
  const f = await setup();
  const drafted = await f.service.send(f.source.sessionId, { ...f.request, action: 'draft' });
  const request = { commandId: 'launch_1', targetHasDraft: false };
  const started = await f.service.startDraft(f.source.sessionId, f.request.commandId, request);
  expect(started).not.toHaveProperty('permissionMode');
  expect(f.start.mock.calls[0]?.[0]).not.toHaveProperty('permissionMode');
  expect(started).toMatchObject({
    state: 'started',
    entryId: drafted.entryId,
    startCommandId: drafted.startCommandId,
    execution: drafted.execution,
  });
  expect(await f.service.startDraft(f.source.sessionId, f.request.commandId, request)).toEqual(
    started,
  );
  expect((await f.repository.getSession(f.target.sessionId))?.entries).toHaveLength(1);
  expect(f.start).toHaveBeenCalledTimes(1);
});

it('pins the chosen advisor when handing off a meeting draft', async () => {
  const f = await setup();
  const execution = {
    choice: { modelProfile: 'model-a' },
    advisor: { modelProfile: 'model-b', reasoning: { mode: 'fixed', level: 'high' } as const },
  };
  const drafted = await f.service.send(f.source.sessionId, {
    ...f.request,
    action: 'draft',
    execution,
  });
  expect(drafted.execution).toEqual(execution);
  await f.service.startDraft(f.source.sessionId, f.request.commandId, {
    commandId: 'launch_1',
    targetHasDraft: false,
  });
  expect(f.start).toHaveBeenCalledTimes(1);
  expect(f.start.mock.calls[0]?.[0].execution).toEqual(execution);
  await expect(
    f.service.send(f.source.sessionId, {
      ...f.request,
      action: 'draft',
      execution: { ...execution, advisor: { modelProfile: 'model-a' } },
    }),
  ).rejects.toMatchObject({ status: 409 });
});

it('explicit draft launch still preserves active work and unsent inputs', async () => {
  const f = await setup();
  await f.service.send(f.source.sessionId, { ...f.request, action: 'draft' });
  expect(
    await f.service.startDraft(f.source.sessionId, f.request.commandId, {
      commandId: 'launch_1',
      targetHasDraft: true,
    }),
  ).toMatchObject({ state: 'drafted', reason: 'draft_open' });
  expect(f.service.receipt(f.source.sessionId, f.request.commandId)?.reason).toBe('draft_open');
  f.activeRun.mockReturnValue(true);
  expect(
    await f.service.startDraft(f.source.sessionId, f.request.commandId, {
      commandId: 'launch_2',
      targetHasDraft: false,
    }),
  ).toMatchObject({ state: 'drafted' });
  expect(f.start).not.toHaveBeenCalled();
});

it('freezes the chosen model and explicit permissions before a draft starts', async () => {
  const f = await setup();
  const execution = { choice: { modelProfile: 'model-a' } };
  const draft = await f.service.send(f.source.sessionId, {
    ...f.request,
    action: 'draft',
    execution,
    permissionMode: 'accept_checks',
  });
  execution.choice.modelProfile = 'model-b';
  await f.service.startDraft(f.source.sessionId, f.request.commandId, {
    commandId: 'launch_1',
    targetHasDraft: false,
  });
  expect(f.start).toHaveBeenCalledWith(
    expect.objectContaining({
      execution: {
        choice: { modelProfile: 'model-a' },
      },
      permissionMode: 'accept_checks',
    }),
  );
  expect(draft.execution.choice).toEqual({ modelProfile: 'model-a' });
});

it('an active run appearing during preparation falls back to a draft', async () => {
  const f = await setup();
  f.start.mockImplementationOnce(async (input) => ({
    runId: null,
    receipt: {
      ...accepted(input.commandId),
      status: 'rejected',
      error: { code: 'RUN_ALREADY_ACTIVE', message: 'The target session is already running.' },
    },
  }));
  expect(await f.service.send(f.source.sessionId, f.request)).toMatchObject({
    state: 'drafted',
    runId: null,
    reason: 'RUN_ALREADY_ACTIVE',
  });
  expect((await f.repository.getSession(f.target.sessionId))?.entries[0]).toMatchObject({
    state: 'undelivered',
  });
});

it('a cancelled start whose response is lost still cancels the committed run', async () => {
  const f = await setup();
  let finish!: () => void;
  f.start.mockImplementationOnce(async (input) => {
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    f.recordStart(input);
    throw new Error('lost response');
  });
  const sending = f.service.send(f.source.sessionId, f.request);
  await vi.waitFor(() => expect(f.start).toHaveBeenCalledTimes(1));
  await f.service.cancel(f.source.sessionId, f.request.commandId);
  finish();
  expect(await sending).toMatchObject({ state: 'cancelled', runId: 'run_1' });
  expect(f.cancelStart).toHaveBeenCalledTimes(2);
});

it('reopens a persisted draft receipt and starts the original target and entry', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'corral-handoff-'));
  directories.push(directory);
  const file = join(directory, 'workspace.sqlite');
  const f = await setup(file);
  const draft = await f.service.send(f.source.sessionId, {
    ...f.request,
    action: 'draft',
    target: { kind: 'new', title: 'New' },
  });
  f.db.close();
  const reopened = openDatabase(file);
  databases.push(reopened);
  const repository = new SqliteCorralRepository(reopened, {
    clock: f.deps.clock,
  });
  f.start.mockImplementationOnce(async (input) => f.recordStart(input, undefined, reopened));
  const service = new MeetingHandoffService(reopened, repository, f.deps);
  expect(service.receipt(f.source.sessionId, f.request.commandId)).toEqual(draft);
  expect(
    await service.startDraft(f.source.sessionId, f.request.commandId, {
      commandId: 'launch_1',
      targetHasDraft: false,
    }),
  ).toMatchObject({
    state: 'started',
    targetSessionId: draft.targetSessionId,
    entryId: draft.entryId,
  });
  expect((await repository.getSession(draft.targetSessionId))?.entries).toHaveLength(1);
});

it('starts a registered proof scenario without criteria while guarding explicit selections', async () => {
  const f = await setup();
  f.deps.registeredScenarioIds = () => ['proof'];
  const session = f.repository.session(f.source.sessionId)!;
  await f.repository.updateSession(session.sessionId, {
    expectedRevision: session.revision,
    meeting: {
      ...session.meeting!,
      decisions: [{ ...decision, content: { ...decision.content, acceptanceCriteria: [] } }],
    },
  });
  const request = { ...f.request, planOptions: { proofScenarioId: 'proof' } };
  await expect(
    f.service.send(session.sessionId, {
      ...request,
      planOptions: { ...request.planOptions, selectedCriterionIds: [] },
    }),
  ).rejects.toThrow('PLAN_CONFLICT');
  expect(await f.service.send(session.sessionId, request)).toMatchObject({
    state: 'started',
    planOptions: request.planOptions,
    criteria: [],
  });
});

it('keeps all full criteria even when together they exceed the normal composer limit', async () => {
  const f = await setup();
  const all = Array.from({ length: 7 }, (_, i) => 'criterion ' + i + 'x'.repeat(3100));
  const session = f.repository.session(f.source.sessionId)!;
  await f.repository.updateSession(session.sessionId, {
    expectedRevision: session.revision,
    meeting: {
      ...session.meeting!,
      decisions: [{ ...decision, content: { ...decision.content, acceptanceCriteria: all } }],
    },
  });
  const receipt = await f.service.send(session.sessionId, f.request);
  expect(receipt.state).toBe('started');
  expect(receipt.leftOutCriteria?.map((item) => item.text)).toEqual(all);
  for (const line of all) expect(f.start.mock.calls[0]?.[0].brief).toContain(line);
});

it('compiles explicitly edited criteria and carries only selected links into the run', async () => {
  const f = await setup();
  const session = await f.repository.getSession(f.source.sessionId);
  const all = Array.from({ length: 7 }, (_, i) => `criterion ${i}`);
  all[0] = 'x'.repeat(240);
  const meta = all.map((_, index) => ({
    itemId: `item_${index}`,
    index,
    field: 'acceptanceCriteria' as const,
  }));
  const stored = {
    ...decision,
    content: { ...decision.content, acceptanceCriteria: all },
    itemMetadata: meta,
  };
  expect(
    await f.repository.updateSession(f.source.sessionId, {
      expectedRevision: session!.revision,
      meeting: { ...session!.meeting!, decisions: [stored] },
    }),
  ).toMatchObject({ ok: true });
  const options = {};
  for (const action of ['start', 'draft'] as const) {
    const automatic = await f.service.send(f.source.sessionId, {
      ...f.request,
      commandId: 'overflow_' + action,
      action,
      target: { kind: 'new', title: 'Overflow' },
      ...(action === 'draft' ? { planOptions: options } : {}),
    });
    expect(automatic.state).toBe(action === 'draft' ? 'drafted' : 'started');
    expect(automatic.criteria).toEqual([all[0]!.slice(0, 199) + '…', ...all.slice(1, 6)]);
    expect(automatic.leftOutCriteria).toEqual([
      { itemId: 'item_0', text: all[0] },
      { itemId: 'item_6', text: all[6] },
    ]);
    for (const line of all) expect(automatic.brief).toContain('- ' + line);
  }
  const result = await f.service.send(f.source.sessionId, {
    ...f.request,
    planOptions: {
      ...options,
      selectedCriterionIds: ['item_4'],
      editedCriteria: [{ itemId: 'item_4', text: 'Edited' }],
    },
    execution: { choice: { modelProfile: 'custom' } },
  });
  expect(result).toMatchObject({
    criteria: ['Edited'],
    criteriaItemMap: [{ position: 1, itemId: 'item_4' }],
  });
  expect(result.leftOutCriteria?.map((item) => item.text)).toEqual(all.filter((_, i) => i !== 4));
  expect(result.brief).not.toContain(all[0]!);
  expect(f.start.mock.calls.at(-1)?.[0]).toMatchObject({
    meetingHandoff: {
      criteriaItemMap: result.criteriaItemMap,
      leftOutCriteria: result.leftOutCriteria,
    },
    execution: { choice: { modelProfile: 'custom' } },
  });
});
