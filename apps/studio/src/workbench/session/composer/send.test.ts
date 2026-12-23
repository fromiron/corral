import { ApiError } from '@corral/client';
import type { ImageAttachment, TextAttachment } from '@corral/contracts';
import type { RunSummary, WorkSession } from '@corral/core';
import { describe, expect, it, vi } from 'vitest';
import { createPendingSessionCommands } from '../../../pendingCommands.ts';
import {
  cancelPendingStart,
  type PendingCommand,
  type PendingStart,
  type SendDeps,
  type SendInput,
  sendRequest,
} from './send.ts';

// Characterization of the composer's three send paths: the exact arguments each one hands the
// services (a new request, a queued request, an instruction to a running execution).

const session: WorkSession = {
  sessionId: 'session',
  projectId: 'project',
  choice: null,
  title: 'Session',
  objective: '',
  pinned: false,
  revision: 1,
  createdAt: '2026-10-21T00:00:00Z',
  updatedAt: '2026-10-21T00:00:00Z',
  archivedAt: null,
  autoStart: true,
  entries: [],
};
const running: RunSummary = {
  runId: 'run_live',
  status: 'running',
  requestId: 'request_1',
  round: 1,
  projectId: 'project',
  sessionId: 'session',
  startedAt: '2026-10-21T00:00:00Z',
};
const image: ImageAttachment = {
  kind: 'image_attachment',
  imageId: 'image',
  name: 'next.png',
  mime: 'image/png',
  bytes: 1,
  sha256: 'c'.repeat(64),
  width: 1,
  height: 1,
};
const attachment: TextAttachment = {
  kind: 'text_attachment',
  name: 'notes.md',
  mime: 'text/markdown',
  bytes: 5,
  sha256: `sha256:${'a'.repeat(64)}`,
  text: 'notes',
};

const quote: TextAttachment = {
  ...attachment,
  name: 'quote.txt',
  mime: 'text/plain',
  provenance: {
    kind: 'reply',
    runId: 'run_old',
    modelCallId: 'call_1',
    start: 0,
    end: 5,
    prefix: '',
    suffix: ' and more',
  },
};

function harness(overrides: Partial<SendDeps> = {}) {
  const startRun = vi.fn(async (_request: unknown, _signal?: AbortSignal) => ({
    runId: 'run_new',
    receipt: { commandId: 'cmd_fixed', accepted: true },
  }));
  const sendCommand = vi.fn(async (_command: unknown) => ({ commandId: 'cmd_fixed' }));
  const addSessionEntry = vi.fn(
    async (_sessionId: string, _entry: unknown, _signal?: AbortSignal) => ({
      ok: true as const,
      session,
    }),
  );
  const landed: { entries: WorkSession['entries'] } = { entries: [] };
  const getSession = vi.fn(async (_sessionId: string) => ({ ...session, entries: landed.entries }));
  const store = createPendingSessionCommands();
  const pending = { current: null as PendingCommand | null };
  const ids = ['cmd_fixed', 'cmd_second'];
  const deps = {
    services: {
      mode: 'server',
      live: true,
      transport: {
        startRun,
        getReceipt: async () => null,
        prepareRun: vi.fn(async () => ({ ready: true, problems: [] })),
        sendCommand,
      },
      repository: { addSessionEntry, getSession },
    },
    session,
    choice: { modelProfile: 'model-a' },
    throughRunId: 'run_old',
    messages: {
      failed: (message: string) => `failed: ${message}`,
      refreshFailed: 'Could not refresh this conversation.',
    },
    commands: {
      sessionId: 'session',
      pending,
      store,
      newId: () => ids.shift() ?? 'cmd_more',
      sending: { current: false },
    },
    pendingStart: { current: null as PendingStart | null },
    onStarting: vi.fn(),
    onTitleChange: vi.fn(),
    ownActive: null,
    runMode: 'live',
    setBusy: vi.fn(),
    setError: vi.fn(),
    setRefusal: vi.fn(),
    invalidate: vi.fn(async () => {}),
    onChange: vi.fn(),
    clearDraft: vi.fn(),
    ...overrides,
  } as unknown as SendDeps;
  return { deps, startRun, sendCommand, addSessionEntry, getSession, landed, store, pending };
}

const input = (overrides: Partial<SendInput> = {}): SendInput => ({
  body: 'Write the plan',
  intent: 'next',
  steerTarget: '',
  references: [],
  attachments: [],
  images: [],
  permissionMode: undefined,
  revision: 7,
  delivery: null,
  ...overrides,
});

describe('composer send paths', () => {
  it.each(['next', 'queue'] as const)('pins the chosen model on the %s request', async (intent) => {
    const choice = { modelProfile: 'custom-only' };
    const h = harness({ choice });
    const outcome = await sendRequest(h.deps, input({ intent }));
    expect(outcome.sent).toBe(true);
    const entry = h.addSessionEntry.mock.calls[0]?.[1];
    expect(entry).toMatchObject({ start: { choice } });
    if (intent === 'next') expect(h.startRun.mock.calls[0]?.[0]).toMatchObject({ choice });
    else expect(h.startRun).not.toHaveBeenCalled();
  });
  it.each(['next', 'queue'] as const)(
    'keeps one-time tool settings with the %s request',
    async (intent) => {
      const tools = {
        editingMode: 'hashline' as const,
        imageProfile: 'studio-images',
        harness: { profileId: 'local', revision: 2 },
      };
      const h = harness({ tools });
      expect((await sendRequest(h.deps, input({ intent }))).sent).toBe(true);
      expect(h.addSessionEntry.mock.calls[0]?.[1]).toMatchObject({ start: tools });
      if (intent === 'next') expect(h.startRun.mock.calls[0]?.[0]).toMatchObject(tools);
      else expect(h.startRun).not.toHaveBeenCalled();
    },
  );
  it('does not start or clear the draft when a selected condition is unavailable', async () => {
    const h = harness();
    const prepareRun = async () => ({
      ready: false,
      problems: [{ code: 'TARGET_NOT_FOUND', field: 'checkIds', message: 'Check missing' }],
    });
    Object.assign(h.deps.services.transport, { prepareRun });
    const outcome = await sendRequest(h.deps, input());
    expect(outcome.sent).toBe(false);
    expect(h.deps.clearDraft).not.toHaveBeenCalled();
    expect(h.startRun).not.toHaveBeenCalled();
    expect(h.addSessionEntry).not.toHaveBeenCalled();
  });
  it('discards late readiness if stopped while preparing a send', async () => {
    const h = harness();
    const sending = sendRequest(h.deps, input());
    cancelPendingStart(h.deps.services, 'session', h.deps.pendingStart.current, () => 'stop');
    expect((await sending).sent).toBe(false);
    expect(h.startRun).not.toHaveBeenCalled();
    expect(h.deps.clearDraft).not.toHaveBeenCalled();
  });
  it('withdraws a queued save once, ignores late success and preserves the draft', async () => {
    const h = harness();
    const saved = Promise.withResolvers<Awaited<ReturnType<typeof h.addSessionEntry>>>();
    const posted = Promise.withResolvers<void>();
    h.addSessionEntry.mockImplementationOnce(() => {
      posted.resolve();
      return saved.promise;
    });
    const cancelStart = vi.fn(async () => ({
      queue: 'withdrawn',
      start: null,
      cancellation: null,
    }));
    Object.assign(h.deps.services.transport, { cancelStart });
    const sending = sendRequest(h.deps, input({ intent: 'queue' }));
    await posted.promise;
    for (let i = 0; i < 2; i++)
      cancelPendingStart(h.deps.services, 'session', h.deps.pendingStart.current, () => 'stop');
    saved.resolve({ ok: true, session });
    expect((await sending).sent).toBe(false);
    expect(h.addSessionEntry.mock.calls[0]?.[2]?.aborted).toBe(true);
    expect(cancelStart).toHaveBeenCalledExactlyOnceWith({
      commandId: 'cmd_fixed',
      sessionId: 'session',
      cancelCommandId: 'stop',
      queueRevision: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(h.deps.clearDraft).not.toHaveBeenCalled();
    expect(h.store.get('session')).toBeUndefined();
  });
  it.each([
    [409, 'REVISION_CONFLICT'],
    [404, 'TARGET_NOT_FOUND'],
  ] as const)(
    'ends withdrawal on a definitive %i without losing the draft',
    async (status, code) => {
      const h = harness();
      const posted = Promise.withResolvers<void>();
      const saved = Promise.withResolvers<Awaited<ReturnType<typeof h.addSessionEntry>>>();
      h.addSessionEntry.mockImplementationOnce(() => {
        posted.resolve();
        return saved.promise;
      });
      Object.assign(h.deps.services.transport, {
        cancelStart: async () => {
          throw new ApiError(status, code, 'Unavailable');
        },
      });
      const sending = sendRequest(h.deps, input({ intent: 'queue' }));
      await posted.promise;
      cancelPendingStart(h.deps.services, 'session', h.deps.pendingStart.current, () => 'stop');
      saved.resolve({ ok: true, session });
      const result = await sending;
      expect(result.unconfirmedWithdrawal).toBeUndefined();
      expect(result.queueCancellation).toBe('rejected');
      expect(h.pending.current).toBeNull();
      expect(h.store.get('session')).toBeUndefined();
      expect(h.deps.invalidate).toHaveBeenCalledOnce();
      expect(h.deps.clearDraft).not.toHaveBeenCalled();
    },
  );

  it('recognizes the original cancelled start when the cancellation response was lost', async () => {
    const h = harness();
    h.startRun.mockRejectedValueOnce(new Error('cancel response lost'));
    await sendRequest(h.deps, input());
    Object.assign(h.deps.services.transport, {
      getStartReceipt: async () => ({
        sessionId: 'session',
        runId: null,
        receipt: { commandId: 'cmd_fixed', status: 'cancelled' },
      }),
    });
    const result = await sendRequest(h.deps, input());
    expect(result.sent).toBe(false);
    expect(h.startRun).toHaveBeenCalledOnce();
    expect(h.addSessionEntry).not.toHaveBeenCalled();
    expect(h.deps.clearDraft).not.toHaveBeenCalled();
    expect(h.deps.setRefusal).toHaveBeenLastCalledWith(null);
    expect(h.store.get('session')).toBeUndefined();
  });

  it('binds input to the new run if the first POST never reached the server', async () => {
    const onStarted = vi.fn();
    const h = harness({ onStarted });
    h.startRun.mockRejectedValueOnce(new Error('disconnected'));
    await sendRequest(h.deps, input());
    Object.assign(h.deps.services.transport, { getStartReceipt: async () => null });
    await sendRequest(h.deps, input());
    expect(onStarted).toHaveBeenCalledWith('run_new');
    expect(
      h.startRun.mock.calls.map(([body]) => (body as { commandId: string }).commandId),
    ).toEqual(['cmd_fixed', 'cmd_fixed']);
  });

  it('keeps the command when reading a response aborts without a person cancelling', async () => {
    const h = harness();
    h.startRun.mockRejectedValueOnce(new DOMException('Connection interrupted', 'AbortError'));
    const result = await sendRequest(h.deps, input());
    expect(result.sent).toBe(false);
    expect(h.store.get('session')?.commandId).toBe('cmd_fixed');
    expect(h.deps.setRefusal).toHaveBeenLastCalledWith(expect.objectContaining({ network: true }));
    expect(h.deps.clearDraft).not.toHaveBeenCalled();
  });

  it('retains a confirmed save when only the view refresh fails', async () => {
    const h = harness({
      invalidate: async () => {
        throw new Error('refresh disconnected');
      },
    });
    const result = await sendRequest(h.deps, input({ intent: 'queue' }));
    expect(result.sent).toBe(true);
    expect(h.deps.setRefusal).toHaveBeenLastCalledWith(null);
    expect(h.deps.setError).toHaveBeenLastCalledWith('Could not refresh this conversation.');
    expect(h.deps.onChange).toHaveBeenCalledOnce();
    expect(h.deps.clearDraft).toHaveBeenCalledOnce();
  });

  it('reports an unconfirmed save without asserting that storage failed', async () => {
    const h = harness();
    Object.assign(h.deps.services.repository, {
      addSessionEntry: async () => ({
        ok: false,
        error: 'storage_unavailable',
        message: 'The server didn’t respond in time.',
      }),
    });
    await sendRequest(h.deps, input({ intent: 'queue' }));
    expect(h.deps.setRefusal).toHaveBeenLastCalledWith({
      message: 'The server didn’t respond in time.',
      network: true,
    });
    expect(h.deps.clearDraft).not.toHaveBeenCalled();
  });

  it('leaving during a receipt lookup cannot cancel a committed run or drop the missing entry', async () => {
    const h = harness();
    h.startRun.mockRejectedValueOnce(new Error('lost response'));
    await sendRequest(h.deps, input());
    const reading = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const cancelStart = vi.fn(async () => ({ start: null, cancellation: null }));
    Object.assign(h.deps.services.transport, {
      cancelStart,
      getStartReceipt: async (commandId: string, signal?: AbortSignal) => {
        reading.resolve();
        await release.promise;
        signal?.throwIfAborted();
        return { sessionId: 'session', runId: 'run_committed', receipt: { commandId } };
      },
    });
    const retry = sendRequest(h.deps, input());
    await reading.promise;
    cancelPendingStart(h.deps.services, 'session', h.deps.pendingStart.current, () => 'stop');
    release.resolve();
    const outcome = await retry;
    expect(cancelStart).not.toHaveBeenCalled();
    expect(outcome.startedRunId).toBe('run_committed');
    expect(h.addSessionEntry).toHaveBeenCalledWith(
      'session',
      expect.objectContaining({ commandId: 'cmd_fixed', state: 'started', runId: 'run_committed' }),
    );
    expect(h.startRun).toHaveBeenCalledTimes(1);
  });

  it('recovers a start receipt before retrying a missing conversation entry', async () => {
    const h = harness();
    h.startRun.mockRejectedValueOnce(new Error('connection reset'));
    await sendRequest(h.deps, input());
    Object.assign(h.deps.services.transport, {
      getStartReceipt: async () => ({
        runId: 'run_active',
        sessionId: 'session',
        receipt: { commandId: 'cmd_fixed' },
      }),
    });
    const recovered = await sendRequest(h.deps, input());
    expect(recovered.startedRunId).toBe('run_active');
    expect(h.startRun).toHaveBeenCalledTimes(1);
    expect(h.addSessionEntry).toHaveBeenCalledWith(
      'session',
      expect.objectContaining({
        commandId: 'cmd_fixed',
        state: 'started',
        runId: 'run_active',
      }),
    );
  });
  it('sends the typed goal on an explicit new request and keeps it out of replayable entry starts', async () => {
    const h = harness({ session: { ...session, goalRevision: 7 } });
    await sendRequest(h.deps, input({ body: '/goal Finish the report' }));
    expect(h.startRun.mock.calls[0]?.[0]).toMatchObject({
      brief: 'Finish the report',
      goal: { criteria: ['Finish the report'], expectedGoalRevision: 7 },
    });
    expect(h.addSessionEntry.mock.calls[0]?.[1]).toMatchObject({
      text: '/goal Finish the report',
      start: expect.not.objectContaining({ goal: expect.anything() }),
    });
  });
  it('records a recovered answer with its own boundaries and never executes a quoted goal', async () => {
    for (const intent of ['next', 'queue'] as const) {
      const h = harness();
      const question = '/goal Finish the report';
      const body = question + '\nNo';
      const answerLayout: [number, number][] = [[question.length, 2]];
      await sendRequest(h.deps, input({ body, intent, answerLayout }));
      expect(h.addSessionEntry.mock.calls[0]?.[1]).toMatchObject({ text: body, answerLayout });
      if (intent === 'next') {
        expect(h.startRun.mock.calls[0]?.[0]).toMatchObject({ brief: body });
        expect(h.startRun.mock.calls[0]?.[0]).not.toHaveProperty('goal');
        expect(h.startRun.mock.calls[0]?.[0]).not.toHaveProperty('answerLayout');
      } else expect(h.startRun).not.toHaveBeenCalled();
    }
  });
  it('keeps an attached quote and a queued goal-shaped message literal', async () => {
    const attached = harness(),
      queued = harness();
    await sendRequest(attached.deps, input({ body: '/goal clear', attachments: [quote] }));
    expect(attached.startRun.mock.calls[0]?.[0]).toMatchObject({
      brief: '/goal clear',
      references: [quote],
    });
    expect(attached.startRun.mock.calls[0]?.[0]).not.toHaveProperty('goal');
    await sendRequest(queued.deps, input({ body: '/goal clear', intent: 'queue' }));
    expect(queued.startRun).not.toHaveBeenCalled();
    expect(queued.addSessionEntry.mock.calls[0]?.[1]).toMatchObject({
      text: '/goal clear',
      state: 'queued',
    });
  });
  it('reads and clears the displayed goal without recording a request or starting work', async () => {
    const h = harness();
    const controlGoal = vi.fn().mockResolvedValue({});
    h.deps.services.controlGoal = controlGoal;
    const goal: NonNullable<WorkSession['goal']> = {
      goalId: 'work',
      criteria: ['Done'],
      maxContinuations: 5,
      roundNo: 1,
      phase: 'working',
      currentRunId: 'work',
      latestResultRunId: null,
      lastJudgement: null,
      stopReason: null,
      judge: { modelProfile: 'model-a' },
    };
    h.getSession.mockResolvedValue({ ...session, goal, goalRevision: 3 });
    await sendRequest(h.deps, input({ body: '/goal' }));
    expect(h.getSession).toHaveBeenCalledWith('session');
    expect(controlGoal).not.toHaveBeenCalled();
    controlGoal.mockRejectedValueOnce(new TypeError('response lost'));
    expect((await sendRequest(h.deps, input({ body: '/goal clear' }))).sent).toBe(false);
    h.getSession.mockResolvedValue({
      ...session,
      goal: { ...goal, goalId: 'replacement' },
      goalRevision: 5,
    });
    expect((await sendRequest(h.deps, input({ body: '/goal clear' }))).sent).toBe(true);
    expect(controlGoal.mock.calls[1]).toEqual(controlGoal.mock.calls[0]);
    expect(controlGoal).toHaveBeenCalledWith('session', {
      type: 'clear_goal',
      goalId: 'work',
      expectedGoalRevision: 3,
      commandId: 'cmd_fixed',
    });
    expect(h.startRun).not.toHaveBeenCalled();
    expect(h.addSessionEntry).not.toHaveBeenCalled();
  });
  it('starts a new request using the selected model with the conversation so far', async () => {
    const h = harness();
    await sendRequest(h.deps, input());

    expect(h.startRun).toHaveBeenCalledTimes(1);
    expect(h.startRun.mock.calls[0]?.[0]).toEqual({
      schemaVersion: '0.1',
      commandId: 'cmd_fixed',
      brief: 'Write the plan',
      choice: { modelProfile: 'model-a' },
      sessionId: 'session',
      mode: 'live',
      conversation: { throughRunId: 'run_old' },
    });
    expect(h.startRun.mock.calls[0]?.[1]).toBeInstanceOf(AbortSignal);
    expect(h.addSessionEntry).toHaveBeenCalledWith('session', {
      intent: 'next',
      text: 'Write the plan',
      state: 'started',
      runId: 'run_new',
      detail: null,
      refusal: null,
      commandId: 'cmd_fixed',
      start: { choice: { modelProfile: 'model-a' }, mode: 'live' },
    });
    expect(h.sendCommand).not.toHaveBeenCalled();
    expect(h.deps.clearDraft).toHaveBeenCalledWith(7, false, false);
    expect(h.store.get('session')).toBeUndefined();
    expect(h.deps.setBusy).toHaveBeenNthCalledWith(1, true);
    expect(h.deps.setBusy).toHaveBeenLastCalledWith(false);
  });

  it('carries the permission mode and the attachments of a new request', async () => {
    const h = harness();
    await sendRequest(h.deps, input({ attachments: [attachment], permissionMode: 'accept_edits' }));

    expect(h.startRun.mock.calls[0]?.[0]).toEqual({
      schemaVersion: '0.1',
      permissionMode: 'accept_edits',
      commandId: 'cmd_fixed',
      brief: 'Write the plan',
      choice: { modelProfile: 'model-a' },
      references: [attachment],
      sessionId: 'session',
      mode: 'live',
      conversation: { throughRunId: 'run_old' },
    });
    expect(h.addSessionEntry).toHaveBeenCalledWith('session', {
      permissionMode: 'accept_edits',
      intent: 'next',
      text: 'Write the plan',
      state: 'started',
      runId: 'run_new',
      detail: null,
      refusal: null,
      commandId: 'cmd_fixed',
      attachments: [attachment],
      start: {
        permissionMode: 'accept_edits',
        choice: { modelProfile: 'model-a' },
        mode: 'live',
      },
    });
  });

  it('a refused new request is recorded with its reason, and the refusal says so', async () => {
    const h = harness();
    h.startRun.mockResolvedValueOnce({
      runId: null,
      receipt: {
        commandId: 'cmd_fixed',
        accepted: false,
        error: { code: 'TARGET_NOT_FOUND', message: 'no such model profile: writer' },
      },
    } as never);
    await sendRequest(h.deps, input());
    expect(h.addSessionEntry).toHaveBeenCalledWith(
      'session',
      expect.objectContaining({ state: 'refused', detail: 'no such model profile: writer' }),
    );
    expect(h.deps.setRefusal).toHaveBeenLastCalledWith(
      expect.objectContaining({ message: 'no such model profile: writer', recorded: true }),
    );
  });

  it('retries a lost new request with the same command and the same start body', async () => {
    const h = harness();
    h.startRun.mockRejectedValueOnce(new Error('connection reset'));
    await sendRequest(h.deps, input());
    expect(h.deps.setRefusal).toHaveBeenLastCalledWith({
      message: 'connection reset',
      network: true,
    });
    expect(h.addSessionEntry).not.toHaveBeenCalled();
    expect(h.store.get('session')?.commandId).toBe('cmd_fixed');

    await sendRequest({ ...h.deps, throughRunId: 'run_newer' }, input());
    expect(h.startRun).toHaveBeenCalledTimes(2);
    expect(h.startRun.mock.calls[1]?.[0]).toEqual(h.startRun.mock.calls[0]?.[0]);
    expect(h.addSessionEntry).toHaveBeenCalledWith(
      'session',
      expect.objectContaining({ commandId: 'cmd_fixed', state: 'started' }),
    );
  });

  it('names the run a new request started, and none for a queued or refused one', async () => {
    const h = harness();
    expect((await sendRequest(h.deps, input())).startedRunId).toBe('run_new');
    const queued = harness();
    expect((await sendRequest(queued.deps, input({ intent: 'queue' }))).startedRunId).toBeNull();
    const refusedStart = harness();
    refusedStart.startRun.mockResolvedValueOnce({
      runId: null as unknown as string,
      receipt: {
        commandId: 'cmd_fixed',
        accepted: false,
        error: { code: 'NOT_READY', message: 'no model' },
      } as never,
    });
    expect((await sendRequest(refusedStart.deps, input())).startedRunId).toBeNull();
  });

  it('names the same run when a lost answer is recovered, by the retry or by the saved entry', async () => {
    const h = harness();
    h.startRun.mockRejectedValueOnce(new Error('connection reset'));
    expect((await sendRequest(h.deps, input())).startedRunId).toBeNull();
    expect((await sendRequest(h.deps, input())).startedRunId).toBe('run_new');

    const saved = harness();
    saved.startRun.mockRejectedValueOnce(new Error('connection reset'));
    await sendRequest(saved.deps, input());
    saved.landed.entries = [
      {
        entryId: 'entry_1',
        intent: 'next',
        text: 'Write the plan',
        createdAt: 'x',
        state: 'started',
        runId: 'run_first',
        executionId: null,
        detail: null,
        commandId: 'cmd_fixed',
      },
    ];
    const outcome = await sendRequest(saved.deps, input());
    expect(outcome.sent).toBe(true);
    expect(outcome.startedRunId).toBe('run_first');
    expect(saved.startRun).toHaveBeenCalledTimes(1);
  });

  it('a new request refused while the worktree is set up waits for the setup instead', async () => {
    const h = harness();
    h.startRun.mockRejectedValueOnce(
      new ApiError(409, 'RUN_ALREADY_ACTIVE', 'this working copy is being set up', {
        owner: {
          kind: 'operation',
          id: 'setup_1',
          sessionId: 'session',
          state: 'active',
          operationKind: 'setup',
        },
      }),
    );
    const outcome = await sendRequest(
      h.deps,
      input({ attachments: [attachment], images: [image], permissionMode: 'ask' }),
    );
    expect(h.addSessionEntry).toHaveBeenCalledTimes(1);
    expect(h.addSessionEntry).toHaveBeenCalledWith('session', {
      intent: 'queue',
      text: 'Write the plan',
      state: 'queued',
      afterSetup: true,
      // The refused start's own ID: the queue starts it with that ID (features/paddock-setup.md).
      commandId: 'cmd_fixed',
      attachments: [attachment],
      images: [image],
      permissionMode: 'ask',
      start: {
        permissionMode: 'ask',
        choice: { modelProfile: 'model-a' },
        mode: 'live',
      },
    });
    expect(outcome.sent).toBe(true);
    expect(h.deps.setRefusal).not.toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.any(String) }),
    );
    expect(h.deps.clearDraft).toHaveBeenCalledWith(7, false, false);
    expect(h.store.get('session')).toBeUndefined();
  });

  it('a request refused for another holder of the worktree is not saved as waiting', async () => {
    const h = harness();
    h.startRun.mockRejectedValueOnce(
      new ApiError(409, 'RUN_ALREADY_ACTIVE', 'busy', {
        owner: { kind: 'task', id: 'task_1', sessionId: 'session', state: 'active' },
      }),
    );
    await sendRequest(h.deps, input());
    expect(h.addSessionEntry).not.toHaveBeenCalled();
    expect(h.deps.clearDraft).not.toHaveBeenCalled();
  });

  it('queues a request with its references, attachments, images and permission mode, starting nothing', async () => {
    const h = harness();
    const references = [{ kind: 'folder' as const, path: 'docs' }];
    await sendRequest(
      h.deps,
      input({
        intent: 'queue',
        references,
        attachments: [attachment],
        images: [image],
        permissionMode: 'ask',
      }),
    );

    expect(h.addSessionEntry).toHaveBeenCalledTimes(1);
    expect(h.addSessionEntry).toHaveBeenCalledWith(
      'session',
      {
        intent: 'queue',
        text: 'Write the plan',
        state: 'queued',
        commandId: 'cmd_fixed',
        references,
        attachments: [attachment],
        images: [image],
        permissionMode: 'ask',
        // The server starts it with this snapshot when the run ends (features/composer-flow.md).
        start: {
          permissionMode: 'ask',
          choice: { modelProfile: 'model-a' },
          mode: 'live',
        },
      },
      expect.any(AbortSignal),
    );
    expect(h.startRun).not.toHaveBeenCalled();
    expect(h.sendCommand).not.toHaveBeenCalled();
    // Sent with the request, its images leave the box (features/composer-flow.md "합류 대상").
    expect(h.deps.clearDraft).toHaveBeenCalledWith(7, false, false);
  });

  it('a queued request whose save answer was lost is not saved twice when sent again', async () => {
    const h = harness();
    h.addSessionEntry.mockRejectedValueOnce(new Error('connection reset'));
    await sendRequest(h.deps, input({ intent: 'queue' }));
    expect(h.deps.setRefusal).toHaveBeenLastCalledWith({
      message: 'connection reset',
      network: true,
    });
    expect(h.addSessionEntry).toHaveBeenCalledTimes(1);
    // The save had arrived, and the server may have started it since.
    h.landed.entries = [
      {
        entryId: 'entry_1',
        intent: 'queue',
        text: 'Write the plan',
        createdAt: 'x',
        state: 'started',
        runId: 'run_from_queue',
        executionId: null,
        detail: null,
        commandId: 'cmd_fixed',
      },
    ];
    const outcome = await sendRequest(h.deps, input({ intent: 'queue' }));
    expect(h.addSessionEntry).toHaveBeenCalledTimes(1);
    expect(outcome.sent).toBe(true);
    expect(h.deps.clearDraft).toHaveBeenLastCalledWith(7, false, false);
    expect(h.store.get('session')).toBeUndefined();
  });

  it('keeps the draft when a queued start was refused after the save response was lost', async () => {
    const h = harness();
    h.addSessionEntry.mockRejectedValueOnce(new Error('connection reset'));
    await sendRequest(h.deps, input({ intent: 'queue' }));
    h.landed.entries = [
      {
        entryId: 'entry_1',
        intent: 'queue',
        text: 'Write the plan',
        createdAt: 'x',
        state: 'refused',
        runId: null,
        executionId: null,
        detail: 'The selected model is disconnected.',
        commandId: 'cmd_fixed',
      },
    ];
    const result = await sendRequest(h.deps, input({ intent: 'queue' }));
    expect(result.sent).toBe(false);
    expect(h.deps.clearDraft).not.toHaveBeenCalled();
    expect(h.deps.setRefusal).toHaveBeenLastCalledWith(
      expect.objectContaining({ message: 'The selected model is disconnected.', recorded: true }),
    );
    expect(h.addSessionEntry).toHaveBeenCalledTimes(1);
    expect(h.store.get('session')).toBeUndefined();
  });

  it('a request waiting for setup whose save answer was lost is found by its command ID', async () => {
    const h = harness();
    const refusal = () =>
      new ApiError(409, 'RUN_ALREADY_ACTIVE', 'this working copy is being set up', {
        owner: {
          kind: 'operation',
          id: 'setup_1',
          sessionId: 'session',
          state: 'active',
          operationKind: 'setup',
        },
      });
    h.startRun.mockRejectedValueOnce(refusal()).mockRejectedValueOnce(refusal());
    h.addSessionEntry.mockRejectedValueOnce(new Error('connection reset'));
    await sendRequest(h.deps, input());
    expect(h.addSessionEntry).toHaveBeenCalledWith(
      'session',
      expect.objectContaining({ commandId: 'cmd_fixed', afterSetup: true }),
    );
    h.landed.entries = [
      {
        entryId: 'entry_1',
        intent: 'queue',
        text: 'Write the plan',
        createdAt: 'x',
        state: 'queued',
        runId: null,
        executionId: null,
        detail: null,
        commandId: 'cmd_fixed',
        afterSetup: true,
      },
    ];
    const outcome = await sendRequest(h.deps, input());
    expect(outcome.sent).toBe(true);
    expect(outcome.startedRunId).toBeNull();
    expect(h.addSessionEntry).toHaveBeenCalledTimes(1);
    expect(h.startRun).toHaveBeenCalledTimes(1);
  });

  it('sends an instruction to the chosen execution for its next request boundary', async () => {
    const h = harness({ ownActive: running });
    await sendRequest(
      h.deps,
      input({ intent: 'steer', delivery: 'next_request', steerTarget: 'exec_1', body: 'Shorter' }),
    );

    expect(h.sendCommand).toHaveBeenCalledTimes(1);
    expect(h.sendCommand).toHaveBeenCalledWith({
      schemaVersion: '0.1',
      commandId: 'cmd_fixed',
      runId: 'run_live',
      type: 'steer',
      payload: { targetExecutionId: 'exec_1', text: 'Shorter', delivery: 'next_request' },
    });
    expect(h.addSessionEntry).toHaveBeenCalledWith('session', {
      intent: 'steer',
      text: 'Shorter',
      state: 'sent',
      runId: 'run_live',
      executionId: 'exec_1',
      detail: null,
      refusal: null,
      commandId: 'cmd_fixed',
    });
    expect(h.startRun).not.toHaveBeenCalled();
    // Text attachments ride an instruction; images only a new or next request.
    expect(h.deps.clearDraft).toHaveBeenCalledWith(7, false, true);
  });

  it('sends a reply quote the way it sends any text attachment, to a new or a queued request', async () => {
    const fresh = harness();
    await sendRequest(fresh.deps, input({ attachments: [quote] }));
    expect(fresh.startRun.mock.calls[0]?.[0]).toMatchObject({ references: [quote] });
    expect(fresh.addSessionEntry).toHaveBeenCalledWith(
      'session',
      expect.objectContaining({ state: 'started', attachments: [quote] }),
    );
    const queued = harness();
    await sendRequest(queued.deps, input({ intent: 'queue', attachments: [quote] }));
    expect(queued.addSessionEntry).toHaveBeenCalledWith(
      'session',
      expect.objectContaining({ state: 'queued', attachments: [quote] }),
      expect.any(AbortSignal),
    );
  });

  it('records a refused instruction and keeps the draft', async () => {
    const h = harness({ ownActive: running });
    const error = { code: 'TARGET_ENDED', message: 'The execution ended', owner: 'runtime' };
    h.sendCommand.mockResolvedValueOnce({ commandId: 'cmd_fixed', error } as never);
    await sendRequest(
      h.deps,
      input({
        intent: 'steer',
        delivery: 'interrupt',
        steerTarget: 'exec_1',
        body: 'Shorter',
        attachments: [attachment],
      }),
    );

    expect(h.addSessionEntry).toHaveBeenCalledWith(
      'session',
      expect.objectContaining({ state: 'refused', detail: 'The execution ended', refusal: error }),
    );
    // Its message is in the conversation and says why: the composer does not say it again.
    expect(h.deps.setRefusal).toHaveBeenLastCalledWith({
      message: 'The execution ended',
      code: 'TARGET_ENDED',
      owner: 'runtime',
      recorded: true,
    });
    expect(h.deps.clearDraft).not.toHaveBeenCalled();
  });

  it('interrupts with the interrupt delivery and the same attachments, never the images', async () => {
    const h = harness({ ownActive: running });
    h.sendCommand.mockResolvedValueOnce({
      commandId: 'cmd_fixed',
      status: 'queued',
      requestedBoundary: 'immediate',
    } as never);
    const outcome = await sendRequest(
      h.deps,
      input({
        intent: 'steer',
        delivery: 'interrupt',
        steerTarget: 'exec_1',
        body: 'Look at session.ts',
        attachments: [attachment],
        images: [image],
      }),
    );
    expect(h.sendCommand).toHaveBeenCalledWith({
      schemaVersion: '0.1',
      commandId: 'cmd_fixed',
      runId: 'run_live',
      type: 'steer',
      payload: {
        targetExecutionId: 'exec_1',
        text: 'Look at session.ts',
        delivery: 'interrupt',
        attachments: [attachment],
      },
    });
    // The instruction's record keeps the attachments; a session entry of an instruction does not.
    expect(h.addSessionEntry).toHaveBeenCalledWith('session', {
      intent: 'steer',
      text: 'Look at session.ts',
      state: 'sent',
      runId: 'run_live',
      executionId: 'exec_1',
      detail: null,
      refusal: null,
      commandId: 'cmd_fixed',
    });
    expect(outcome).toEqual({ sent: true, lowered: false, startedRunId: null });
    expect(h.deps.clearDraft).toHaveBeenCalledWith(7, false, true);
  });

  it('carries a reply quote on a join', async () => {
    const h = harness({ ownActive: running });
    await sendRequest(
      h.deps,
      input({
        intent: 'steer',
        delivery: 'next_request',
        steerTarget: 'exec_1',
        attachments: [quote],
      }),
    );
    expect(h.sendCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({ delivery: 'next_request', attachments: [quote] }),
      }),
    );
  });

  it('takes an interrupt the runtime lowered to the next request as sent, and says it was lowered', async () => {
    const h = harness({ ownActive: running });
    h.sendCommand.mockResolvedValueOnce({
      commandId: 'cmd_fixed',
      status: 'queued',
      requestedBoundary: 'next_request',
    } as never);
    const outcome = await sendRequest(
      h.deps,
      input({ intent: 'steer', delivery: 'interrupt', steerTarget: 'exec_1' }),
    );
    expect(outcome).toEqual({ sent: true, lowered: true, startedRunId: null });
    expect(h.deps.setRefusal).toHaveBeenLastCalledWith(null);
    expect(h.addSessionEntry).toHaveBeenCalledWith(
      'session',
      expect.objectContaining({ intent: 'steer', state: 'sent' }),
    );
    expect(h.deps.clearDraft).toHaveBeenCalledWith(7, false, true);
  });

  it('keeps the draft and its attachments when an instruction is lost, and resends it under one command', async () => {
    const h = harness({ ownActive: running });
    h.sendCommand.mockRejectedValueOnce(new Error('connection reset'));
    const join = input({
      intent: 'steer',
      delivery: 'next_request',
      steerTarget: 'exec_1',
      attachments: [attachment],
    });
    const outcome = await sendRequest(h.deps, join);
    expect(outcome).toEqual({ sent: false, lowered: false, startedRunId: null });
    expect(h.deps.clearDraft).not.toHaveBeenCalled();
    expect(h.addSessionEntry).not.toHaveBeenCalled();
    expect(h.deps.setRefusal).toHaveBeenLastCalledWith({
      message: 'connection reset',
      network: true,
    });
    await sendRequest(h.deps, join);
    expect(h.sendCommand).toHaveBeenCalledTimes(2);
    expect(h.sendCommand.mock.calls[1]?.[0]).toEqual(h.sendCommand.mock.calls[0]?.[0]);
  });

  it('a join and an interrupt of the same text are two commands', async () => {
    const h = harness({ ownActive: running });
    h.sendCommand.mockRejectedValueOnce(new Error('connection reset'));
    await sendRequest(
      h.deps,
      input({ intent: 'steer', delivery: 'next_request', steerTarget: 'exec_1' }),
    );
    await sendRequest(
      h.deps,
      input({ intent: 'steer', delivery: 'interrupt', steerTarget: 'exec_1' }),
    );
    const ids = h.sendCommand.mock.calls.map(
      (call) => (call[0] as { commandId: string }).commandId,
    );
    expect(ids).toEqual(['cmd_fixed', 'cmd_second']);
  });

  it('a lost join sent again with another attachment is another command', async () => {
    const h = harness({ ownActive: running });
    h.sendCommand.mockRejectedValueOnce(new Error('connection reset'));
    const join = { intent: 'steer', delivery: 'next_request', steerTarget: 'exec_1' } as const;
    await sendRequest(h.deps, input({ ...join, attachments: [attachment] }));
    const other = { ...attachment, text: 'other notes', sha256: `sha256:${'b'.repeat(64)}` };
    await sendRequest(h.deps, input({ ...join, attachments: [other] }));
    const ids = h.sendCommand.mock.calls.map(
      (call) => (call[0] as { commandId: string }).commandId,
    );
    expect(ids).toEqual(['cmd_fixed', 'cmd_second']);
  });

  it('sends one command when the same send is pressed twice', async () => {
    const h = harness({ ownActive: running });
    const join = input({ intent: 'steer', delivery: 'next_request', steerTarget: 'exec_1' });
    await Promise.all([sendRequest(h.deps, join), sendRequest(h.deps, join)]);
    expect(h.sendCommand).toHaveBeenCalledTimes(1);
    expect(h.addSessionEntry).toHaveBeenCalledTimes(1);
  });

  it('never sends an instruction without its delivery', async () => {
    const h = harness({ ownActive: running });
    await sendRequest(h.deps, input({ intent: 'steer', steerTarget: 'exec_1' }));
    expect(h.sendCommand).not.toHaveBeenCalled();
  });
});
