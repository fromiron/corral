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
  const addSessionEntry = vi.fn(async (_sessionId: string, _entry: unknown) => ({
    ok: true as const,
    session,
  }));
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
  it.each(['next', 'queue'] as const)(
    'keeps the local reviewer on the %s request without writing it into the playbook',
    async (intent) => {
      const reviewer = { modelProfile: 'review-only' };
      const playbook = {
        kind: 'saved' as const,
        ref: { scope: 'project' as const, id: 'release', hash: 'b'.repeat(64) },
      };
      const h = harness({ playbook: { ...playbook, reviewer } });
      expect((await sendRequest(h.deps, input({ intent }))).sent).toBe(true);
      const entry = h.addSessionEntry.mock.calls[0]?.[1];
      expect(entry).toMatchObject({ start: { reviewer, playbook } });
      expect((entry as { start?: { playbook: unknown } })?.start?.playbook).toEqual(playbook);
      if (intent === 'next')
        expect(h.startRun.mock.calls[0]?.[0]).toMatchObject({ reviewer, playbook });
    },
  );
  it.each(['next', 'queue'] as const)(
    'pins the chosen playbook and model on the %s request',
    async (intent) => {
      const playbook = {
        kind: 'saved' as const,
        ref: { scope: 'builtin' as const, id: 'fix-bug', hash: '1'.repeat(64) },
      };
      const choice = { modelProfile: 'custom-only' };
      const h = harness({ playbook, choice });
      const outcome = await sendRequest(h.deps, input({ intent }));
      expect(outcome.sent).toBe(true);
      const entry = h.addSessionEntry.mock.calls[0]?.[1];
      expect(entry).toMatchObject({ start: { playbook, choice } });
      if (intent === 'next')
        expect(h.startRun.mock.calls[0]?.[0]).toMatchObject({ playbook, choice });
      else expect(h.startRun).not.toHaveBeenCalled();
    },
  );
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

  it('carries the permission mode, a playbook and the attachments of a new request', async () => {
    const playbook = {
      kind: 'saved' as const,
      ref: { scope: 'builtin' as const, id: 'investigate', hash: 'a'.repeat(64) },
    };
    const h = harness({ playbook });
    await sendRequest(h.deps, input({ attachments: [attachment], permissionMode: 'accept_edits' }));

    expect(h.startRun.mock.calls[0]?.[0]).toEqual({
      schemaVersion: '0.1',
      permissionMode: 'accept_edits',
      commandId: 'cmd_fixed',
      brief: 'Write the plan',
      choice: { modelProfile: 'model-a' },
      references: [attachment],
      sessionId: 'session',
      playbook,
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
        playbook,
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
    expect(h.addSessionEntry).toHaveBeenCalledWith('session', {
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
    });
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
