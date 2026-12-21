import { ApiError } from '@corral/client';
import type { DirectiveView, SessionEntry, WorkSession } from '@corral/core';
import {
  createTextAttachment,
  emptyProjection,
  planSessionEntryUpdate,
  queuedSessionCommandId,
} from '@corral/core';
import { describe, expect, it, vi } from 'vitest';
import { createPendingSessionCommands } from '../../../pendingCommands.ts';
import * as queue from './queue.ts';
import { type QueueDeps, startQueued } from './queue.ts';
import type { PendingCommand, PendingStart } from './send.ts';

// features/composer-flow.md "대기 요청과 넘겨받기": the server starts queued requests. A person
// can still start one now; that start is the same command with the same body as the server's,
// so the two reach one run.

const entry: SessionEntry = {
  entryId: 'entry_1',
  intent: 'queue',
  text: 'Run the tests too',
  createdAt: '2026-11-13T00:00:00Z',
  state: 'queued',
  runId: null,
  executionId: null,
  detail: null,
  permissionMode: 'accept_checks',
  start: {
    permissionMode: 'accept_checks',
    choice: { modelProfile: 'model-a' },
    mode: 'live',
  },
};
const session: WorkSession = {
  sessionId: 'session',
  projectId: 'project',
  choice: null,
  title: 'Session',
  objective: '',
  pinned: false,
  revision: 1,
  createdAt: '2026-11-13T00:00:00Z',
  updatedAt: '2026-11-13T00:00:00Z',
  archivedAt: null,
  autoStart: true,
  entries: [entry],
};

function deps(overrides: Partial<QueueDeps> = {}) {
  const startRun = vi.fn(async (_request: unknown, _signal?: AbortSignal) => ({
    runId: 'run_new',
    receipt: { commandId: 'x', accepted: true },
  }));
  const value = {
    services: {
      mode: 'server',
      live: true,
      transport: { startRun, prepareRun: async () => ({ ready: true, problems: [] }) },
      repository: {
        getSession: vi.fn(async () => session),
        updateSessionEntry: vi.fn(async () => ({ ok: true, session })),
        addSessionEntry: vi.fn(async () => ({ ok: true, session })),
      },
    },
    session,
    // The person changed the model after queuing; the saved snapshot still wins.
    choice: { modelProfile: 'model-b' },
    throughRunId: 'run_old',
    messages: {
      failed: (message: string) => message,
      settingUp: 'being set up',
    },
    commands: {
      sessionId: 'session',
      pending: { current: null as PendingCommand | null },
      store: createPendingSessionCommands(),
      newId: () => 'cmd_new',
      sending: { current: false },
    },
    pendingStart: { current: null as PendingStart | null },
    onStarting: vi.fn(),
    busy: false,
    active: false,
    settingsSaving: { current: false },
    setBusy: vi.fn(),
    setError: vi.fn(),
    invalidate: vi.fn(async () => {}),
    onChange: vi.fn(),
    ...overrides,
  } as unknown as QueueDeps;
  return { deps: value, startRun };
}

describe('starting a queued request', () => {
  it('claims a queue action before the session read so two rapid starts only launch it once', async () => {
    const h = deps();
    await Promise.all([startQueued(h.deps, entry), startQueued(h.deps, entry)]);
    expect(h.startRun).toHaveBeenCalledOnce();
    expect(h.deps.services.repository.updateSessionEntry).toHaveBeenCalledOnce();
    expect(h.deps.commands.sending.current).toBe(false);
  });
  it('leaves the queue untouched while another action owns the item', async () => {
    const h = deps();
    h.deps.commands.sending.current = true;
    await startQueued(h.deps, entry);
    expect(h.startRun).not.toHaveBeenCalled();
    expect(h.deps.commands.sending.current).toBe(true);
  });

  it('starts it now with the snapshot it was saved with, as the server would', async () => {
    const h = deps();
    await startQueued(h.deps, entry);
    expect(h.startRun).toHaveBeenCalledTimes(1);
    expect(h.startRun.mock.calls[0]?.[0]).toEqual({
      schemaVersion: '0.1',
      permissionMode: 'accept_checks',
      choice: { modelProfile: 'model-a' },
      mode: 'live',
      commandId: queuedSessionCommandId('session', entry),
      sessionId: 'session',
      brief: 'Run the tests too',
      conversation: { throughRunId: 'run_old' },
    });
  });

  it('started now while the worktree is set up, it stays queued and says why', async () => {
    const h = deps();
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
    await startQueued(h.deps, entry);
    expect(h.deps.services.repository.updateSessionEntry).not.toHaveBeenCalled();
    expect(h.deps.setError).toHaveBeenLastCalledWith('being set up');
  });

  it('does not start one while a run goes', async () => {
    const h = deps({ active: true });
    await startQueued(h.deps, entry);
    expect(h.startRun).not.toHaveBeenCalled();
  });

  it('keeps the agent quote separate when retrying an interrupted answer unchanged', async () => {
    const h = deps();
    const answerLayout: [number, number][] = [[5, 3]];
    const text = 'Keep?\nYes';
    await startQueued(h.deps, { ...entry, text, answerLayout }, true);
    expect(h.deps.services.repository.addSessionEntry).toHaveBeenCalledWith(
      'session',
      expect.objectContaining({ intent: 'next', text, answerLayout }),
    );
    expect(h.startRun.mock.calls[0]?.[0]).not.toHaveProperty('answerLayout');
  });

  it('sent again after a failed run, it is a new request with today’s choices, and records them', async () => {
    const h = deps();
    await startQueued(h.deps, entry, true);
    expect(h.startRun).toHaveBeenCalledTimes(1);
    expect(h.startRun.mock.calls[0]?.[0]).toMatchObject({
      permissionMode: 'accept_checks',
      choice: { modelProfile: 'model-b' },
      brief: 'Run the tests too',
    });
    expect(h.deps.services.repository.addSessionEntry).toHaveBeenCalledWith(
      'session',
      expect.objectContaining({
        intent: 'next',
        start: {
          permissionMode: 'accept_checks',
          choice: { modelProfile: 'model-b' },
          mode: 'live',
        },
      }),
    );
  });

  it('has no client auto-start: the server starts the queue when a run ends', () => {
    expect('useAutoStart' in queue).toBe(false);
    expect('autoStartEntry' in queue).toBe(false);
  });
});

// features/composer-flow.md "보낸 메시지의 메타 줄": "다시 보내기" sends the message's words and
// its text attachments. A join's attachments live in its directive, in the run's record.
describe('sending a join again', () => {
  it('takes the attachments the join carried', async () => {
    const notes = createTextAttachment('notes.txt', 'text/plain', 'Look at the cache first.');
    const join: SessionEntry = {
      entryId: 'entry_join',
      intent: 'steer',
      text: 'Run the tests too',
      createdAt: '2026-11-13T00:00:00Z',
      state: 'sent',
      runId: 'run_old',
      executionId: 'exec',
      commandId: 'cmd_join',
      detail: null,
    };
    const projection = emptyProjection('run_old');
    projection.directives.directive_join = {
      directiveId: 'directive_join',
      commandId: 'cmd_join',
      status: 'not_delivered',
      attachments: [notes],
    } as DirectiveView;
    const start = vi.fn(async (_entry: SessionEntry) => {});
    await queue.resendQueued(
      {
        services: { transport: { getSnapshot: async () => ({ projection }) } } as never,
        sessionId: 'session',
        entries: [join],
        runs: [],
        active: false,
        busy: false,
        pendingStart: { current: null },
        pending: { current: null },
        state: { current: { sessionId: 'session', active: false, pending: false } },
        commandKey: () => 'key',
        resolvePendingMessage: '',
        setError: () => {},
        start,
      },
      'entry_join',
    );
    expect(start).toHaveBeenCalledTimes(1);
    expect(start.mock.calls[0]?.[0]).toMatchObject({ text: join.text, attachments: [notes] });
  });
});

it.each([true, false])(
  'checks the queued model, even when its readiness is %s and the current draft is the opposite',
  async (ready) => {
    const h = deps();
    let saved = session;
    h.deps.services.repository.updateSessionEntry = async (id, entryId, change) => {
      const result = planSessionEntryUpdate(saved, id, entryId, change, session.updatedAt);
      if (result.ok) saved = result.session;
      return result;
    };
    const problem = {
      field: 'model',
      code: 'CAPABILITY_DENIED',
      message: 'Reconnect the queued model.',
    } as const;
    h.deps.services.transport.prepareRun = async (request) => ({
      ready: (request.choice.modelProfile === 'model-a') === ready,
      problems: ready ? [] : [problem],
    });
    await startQueued(h.deps, entry);
    expect(h.startRun).toHaveBeenCalledTimes(ready ? 1 : 0);
    expect(saved.entries).toHaveLength(1);
    expect(saved.entries[0]).toMatchObject({
      entryId: entry.entryId,
      start: entry.start,
      ...(ready
        ? { state: 'started', runId: 'run_new' }
        : {
            state: 'refused',
            runId: null,
            detail: problem.message,
            refusal: { code: problem.code, message: problem.message },
          }),
    });
    expect(h.deps.setError).not.toHaveBeenCalled();
    expect(h.deps.commands.pending.current).toBeNull();
  },
);
