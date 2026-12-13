import type {
  CorralDefinition,
  Receipt,
  RunCommand,
  RunEvent,
  SecretResponseSubmission,
  StreamFrame,
} from '@corral/contracts';
import {
  type ApprovalView,
  applyEvent,
  Coordinator,
  emptyProjection,
  InProcessTransport,
  type RuntimeSnapshot,
  type TransportHandlers,
} from '@corral/core';
import {
  FakeClock,
  Gate,
  linearCorral,
  ScriptedAgentAdapter,
  SequentialIdFactory,
} from '@corral/testkit';
import { describe, expect, it, vi } from 'vitest';
import { createRunSession, type RunSessionState } from '../src/run/session.ts';

function session(gates: Gate[] = []) {
  let reply = 0;
  const transport = new InProcessTransport(
    new Coordinator({
      clock: new FakeClock(),
      ids: new SequentialIdFactory(),
      agents: new ScriptedAgentAdapter({
        turns: 2,
        beforeReply: () => gates[reply++]?.wait() ?? Promise.resolve(),
      }),
    }),
  );
  let n = 0;
  return createRunSession(transport, () => `cmd_test_${++n}`);
}

function until(store: ReturnType<typeof session>, check: (s: RunSessionState) => boolean) {
  return new Promise<RunSessionState>((resolve) => {
    if (check(store.getState())) return resolve(store.getState());
    const stop = store.subscribe((state) => {
      if (check(state)) {
        stop();
        resolve(state);
      }
    });
  });
}

function replayEvent(runId: string, sequence: number): RunEvent {
  return {
    schemaVersion: '0.1',
    eventId: `event_${sequence}`,
    runId,
    runSeq: sequence,
    recordedAt: '2026-11-07T00:00:00.000Z',
    actor: { kind: 'runtime', id: 'runtime' },
    causedByEventIds: [],
    type: 'task.created',
    payload: {
      taskId: `task_${sequence}`,
      nodeId: 'writer',
      roleId: 'writer_role',
      contract: 'text',
      dependsOnTaskIds: [],
    },
  } as RunEvent;
}

const replaySnapshot = (runId: string, seq: number): RuntimeSnapshot => ({
  projection: { ...emptyProjection(runId), lastSeq: seq },
  seq,
});

describe('initial run replay readiness', () => {
  it('waits for the snapshot target and every event in its initial prefix', async () => {
    let handlers!: TransportHandlers;
    let finish!: (snapshot: RuntimeSnapshot) => void;
    const snapshot = new Promise<RuntimeSnapshot>((resolve) => {
      finish = resolve;
    });
    const subscribe = vi.fn((_runId: string, _after: number, next: TransportHandlers) => {
      handlers = next;
      return () => {};
    });
    const store = createRunSession({
      getRunDefinition: async () => linearCorral(['writer']),
      getSnapshot: () => snapshot,
      subscribe,
    } as never);
    const opening = store.getState().open('run_replay');
    await vi.waitFor(() => expect(subscribe).toHaveBeenCalledOnce());
    expect(store.getState().initialLoadSeq).toBeNull();
    handlers.onEvent(replayEvent('run_replay', 1));
    await Promise.resolve();
    expect(store.getState().projection?.lastSeq).toBe(1);
    expect(store.getState().initialLoadSeq).toBeNull();
    finish(replaySnapshot('run_replay', 3));
    await opening;
    expect(store.getState().initialLoadSeq).toBe(3);
    handlers.onEvent(replayEvent('run_replay', 2));
    await Promise.resolve();
    expect(store.getState().projection?.lastSeq).toBe(2);
    expect(store.getState().initialLoadSeq).toBe(3);
    handlers.onEvent(replayEvent('run_replay', 3));
    await Promise.resolve();
    expect(store.getState().projection?.lastSeq).toBe(3);
    expect(store.getState().initialLoadSeq).toBeUndefined();
    store.getState().dispose();
  });

  it('is ready immediately when replay already passed the snapshot target', async () => {
    let handlers!: TransportHandlers;
    let finish!: (snapshot: RuntimeSnapshot) => void;
    const snapshot = new Promise<RuntimeSnapshot>((resolve) => {
      finish = resolve;
    });
    const subscribe = vi.fn((_runId: string, _after: number, next: TransportHandlers) => {
      handlers = next;
      return () => {};
    });
    const store = createRunSession({
      getRunDefinition: async () => linearCorral(['writer']),
      getSnapshot: () => snapshot,
      subscribe,
    } as never);
    const opening = store.getState().open('run_caught_up');
    await vi.waitFor(() => expect(subscribe).toHaveBeenCalledOnce());
    handlers.onEvent(replayEvent('run_caught_up', 1));
    handlers.onEvent(replayEvent('run_caught_up', 2));
    await Promise.resolve();
    expect(store.getState().projection?.lastSeq).toBe(2);
    expect(store.getState().initialLoadSeq).toBeNull();
    finish(replaySnapshot('run_caught_up', 2));
    await opening;
    expect(store.getState().initialLoadSeq).toBeUndefined();
    store.getState().dispose();
  });

  it('ignores a previous run snapshot and replay after switching to another run', async () => {
    const handlers = new Map<string, TransportHandlers>();
    const resolvers = new Map<string, (snapshot: RuntimeSnapshot) => void>();
    const store = createRunSession({
      getRunDefinition: async () => linearCorral(['writer']),
      getSnapshot: (id: string) =>
        new Promise<RuntimeSnapshot>((resolve) => resolvers.set(id, resolve)),
      subscribe: (id: string, _after: number, next: TransportHandlers) => {
        handlers.set(id, next);
        return () => {};
      },
    } as never);
    const old = store.getState().open('run_old');
    await vi.waitFor(() => expect(handlers.has('run_old')).toBe(true));
    const current = store.getState().open('run_current');
    await vi.waitFor(() => expect(handlers.has('run_current')).toBe(true));
    expect(store.getState().initialLoadSeq).toBeNull();
    resolvers.get('run_current')?.(replaySnapshot('run_current', 2));
    await current;
    expect(store.getState().initialLoadSeq).toBe(2);
    handlers.get('run_old')?.onEvent(replayEvent('run_old', 1));
    handlers.get('run_old')?.onError?.(new Error('obsolete replay failure'));
    resolvers.get('run_old')?.(replaySnapshot('run_old', 0));
    await old;
    await Promise.resolve();
    expect(store.getState().runId).toBe('run_current');
    expect(store.getState().initialLoadSeq).toBe(2);
    expect(store.getState().streamError).toBeNull();
    expect(store.getState().projection?.lastSeq).toBe(0);
    handlers.get('run_current')?.onEvent(replayEvent('run_current', 1));
    handlers.get('run_current')?.onEvent(replayEvent('run_current', 2));
    await Promise.resolve();
    expect(store.getState().initialLoadSeq).toBeUndefined();
    store.getState().dispose();
  });

  it('unblocks after snapshot failure and continues displaying later stream events', async () => {
    let handlers!: TransportHandlers;
    const store = createRunSession({
      getRunDefinition: async () => linearCorral(['writer']),
      getSnapshot: async () => {
        throw new Error('snapshot unavailable');
      },
      subscribe: (_id: string, _after: number, next: TransportHandlers) => {
        handlers = next;
        return () => {};
      },
    } as never);
    await store.getState().open('run_error');
    expect(store.getState().initialLoadSeq).toBeUndefined();
    expect(store.getState().streamError).toContain('snapshot unavailable');
    handlers.onEvent(replayEvent('run_error', 1));
    await Promise.resolve();
    expect(store.getState().projection?.lastSeq).toBe(1);
    store.getState().dispose();
  });

  it('unblocks after a replay stream error before reaching the snapshot target', async () => {
    let handlers!: TransportHandlers;
    const store = createRunSession({
      getRunDefinition: async () => linearCorral(['writer']),
      getSnapshot: async () => replaySnapshot('run_error', 2),
      subscribe: (_id: string, _after: number, next: TransportHandlers) => {
        handlers = next;
        return () => {};
      },
    } as never);
    await store.getState().open('run_error');
    expect(store.getState().initialLoadSeq).toBe(2);
    handlers.onError?.(new Error('replay disconnected'));
    expect(store.getState().initialLoadSeq).toBeUndefined();
    expect(store.getState().streamError).toContain('replay disconnected');
    store.getState().dispose();
  });

  it('does not re-block when a delayed snapshot arrives after the replay stream fails', async () => {
    let handlers!: TransportHandlers;
    let finish!: (snapshot: RuntimeSnapshot) => void;
    const snapshot = new Promise<RuntimeSnapshot>((resolve) => {
      finish = resolve;
    });
    const subscribe = vi.fn((_runId: string, _after: number, next: TransportHandlers) => {
      handlers = next;
      return () => {};
    });
    const store = createRunSession({
      getRunDefinition: async () => linearCorral(['writer']),
      getSnapshot: () => snapshot,
      subscribe,
    } as never);
    const opening = store.getState().open('run_error');
    await vi.waitFor(() => expect(subscribe).toHaveBeenCalledOnce());
    expect(store.getState().initialLoadSeq).toBeNull();
    handlers.onError?.(new Error('replay disconnected'));
    expect(store.getState().initialLoadSeq).toBeUndefined();
    finish(replaySnapshot('run_error', 2));
    await opening;
    expect(store.getState().initialLoadSeq).toBeUndefined();
    expect(store.getState().streamError).toContain('replay disconnected');
    store.getState().dispose();
  });

  it('is ready without waiting when the transport has no snapshot API', async () => {
    const store = createRunSession({
      getRunDefinition: async () => linearCorral(['writer']),
      subscribe: () => () => {},
    } as never);
    await store.getState().open('run_no_snapshot');
    expect(store.getState().initialLoadSeq).toBeUndefined();
    store.getState().dispose();
  });
});

describe('run session', () => {
  it('retains the authored team of this test run, not the materialized copy or another run', async () => {
    const store = session();
    const team = linearCorral(['writer']);
    team.sharedOutrider = {
      modelProfile: 'critic',
      principles: 'Check facts.',
      targets: { kind: 'all' },
    };
    await store.getState().start(team);
    expect(store.getState().startDefinition?.sharedOutrider).toEqual(team.sharedOutrider);
    expect(store.getState().definition?.sharedOutrider).toBeUndefined();
    await store.getState().open('run_missing');
    expect(store.getState().startDefinition).toBeNull();
    store.getState().dispose();
  });

  it('shares an in-flight same-run open and starts a fresh read after disposal', async () => {
    const reads: ((definition: CorralDefinition | null) => void)[] = [];
    const getRunDefinition = vi.fn(
      () => new Promise<CorralDefinition | null>((resolve) => reads.push(resolve)),
    );
    const unsubscribe = vi.fn();
    const subscribe = vi.fn(() => unsubscribe);
    const store = createRunSession({ getRunDefinition, subscribe } as never);
    const first = store.getState().open('run_current');
    const second = store.getState().open('run_current');
    expect(getRunDefinition).toHaveBeenCalledTimes(1);
    reads[0]?.(linearCorral(['writer']));
    await Promise.all([first, second]);
    expect(subscribe).toHaveBeenCalledTimes(1);
    store.getState().dispose();
    const stale = store.getState().open('run_current');
    store.getState().dispose();
    const current = store.getState().open('run_current');
    expect(getRunDefinition).toHaveBeenCalledTimes(3);
    const definition = linearCorral(['current']);
    reads[2]?.(definition);
    await current;
    reads[1]?.(linearCorral(['stale']));
    await stale;
    expect(store.getState().definition).toEqual(definition);
    expect(subscribe).toHaveBeenCalledTimes(2);
    store.getState().dispose();
    expect(unsubscribe).toHaveBeenCalledTimes(2);
    const missing = store.getState().open('run_missing');
    reads[3]?.(null);
    await missing;
    expect(store.getState().missingRunId).toBe('run_missing');
    const retry = store.getState().open('run_missing');
    reads[4]?.(definition);
    await retry;
    expect(store.getState().missingRunId).toBeNull();
    expect(subscribe).toHaveBeenCalledTimes(3);
    store.getState().dispose();
  });

  it.each(['applied', 'error'] as const)(
    'keeps a late %s command result across leaving and reopening its run',
    async (result) => {
      let finish = (_receipt: Receipt) => {};
      let reject = (_error: Error) => {};
      let sent: RunCommand | undefined;
      const store = createRunSession({
        getRunDefinition: async () => linearCorral(['writer']),
        subscribe: () => () => {},
        sendCommand: (command: RunCommand) => {
          sent = command;
          return new Promise<Receipt>((resolve, fail) => {
            finish = resolve;
            reject = fail;
          });
        },
      } as never);
      await store.getState().open('run_selected');
      store.setState({ artifactTexts: { saved: 'cached text' } });
      const pending = store.getState().sendCommand({
        type: 'cancel',
        payload: { scope: { kind: 'run' }, reason: 'stop selected' },
      });
      const outcome = pending.catch(() => undefined);
      store.getState().dispose();
      if (!sent) throw new Error('command missing');
      const receipt: Receipt = {
        commandId: sent.commandId,
        runId: sent.runId,
        status: 'applied',
        target: `run:${sent.runId}`,
        acceptedSeq: 1,
        requestedBoundary: 'immediate',
        relatedEventIds: [],
      };
      if (result === 'applied') finish(receipt);
      else reject(new Error('response lost'));
      await outcome;
      expect(store.getState().pendingCommandIds).toEqual([]);
      expect(
        result === 'applied'
          ? store.getState().receipts[sent.commandId]
          : store.getState().commandError,
      ).toEqual(result === 'applied' ? receipt : 'response lost');
      await store.getState().open('run_selected');
      expect(store.getState().artifactTexts).toEqual({});
      expect(
        result === 'applied'
          ? store.getState().receipts[sent.commandId]
          : store.getState().commandError,
      ).toEqual(result === 'applied' ? receipt : 'response lost');
      store.getState().dispose();
    },
  );

  it('late commands for another run do not replace its receipt, error or pending command', async () => {
    const pending: {
      command: RunCommand;
      finish: (receipt: Receipt) => void;
      reject: (error: Error) => void;
    }[] = [];
    let sequence = 0;
    const store = createRunSession(
      {
        getRunDefinition: async () => linearCorral(['writer']),
        subscribe: () => () => {},
        sendCommand: (command: RunCommand) =>
          new Promise<Receipt>((finish, reject) => pending.push({ command, finish, reject })),
      } as never,
      () => `command_${++sequence}`,
    );
    const cancel = (reason: string) =>
      store.getState().sendCommand({ type: 'cancel', payload: { scope: { kind: 'run' }, reason } });
    const receipt = (command: RunCommand): Receipt => ({
      commandId: command.commandId,
      runId: command.runId,
      status: 'applied',
      target: `run:${command.runId}`,
      acceptedSeq: 1,
      requestedBoundary: 'immediate',
      relatedEventIds: [],
    });
    await store.getState().open('run_old');
    const oldSuccess = cancel('old success');
    const oldFailure = cancel('old failure').catch(() => undefined);
    await store.getState().open('run_current');
    const current = cancel('current');
    const [first, second, third] = pending;
    if (!first || !second || !third) throw new Error('commands missing');
    first.finish(receipt(first.command));
    second.reject(new Error('old response lost'));
    await Promise.all([oldSuccess, oldFailure]);
    expect(store.getState()).toMatchObject({
      runId: 'run_current',
      receipts: {},
      commandError: null,
      pendingCommandIds: [third.command.commandId],
    });
    third.finish(receipt(third.command));
    await current;
    expect(store.getState().receipts).toEqual({
      [third.command.commandId]: receipt(third.command),
    });
    store.getState().dispose();
  });

  it('failed opening stays scoped to its requested run and ignores old failures', async () => {
    let failOld!: (error: Error) => void;
    const getRunDefinition = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<CorralDefinition>((_resolve, reject) => {
            failOld = reject;
          }),
      )
      .mockRejectedValueOnce(new Error('current definition unavailable'))
      .mockResolvedValue(linearCorral(['writer']));
    const subscribe = vi.fn(() => () => {});
    const store = createRunSession({ getRunDefinition, subscribe } as never);
    const old = store.getState().open('run_old');
    await store.getState().open('run_current');
    expect(store.getState()).toMatchObject({
      runId: 'run_current',
      projection: null,
      streamError: 'Error: current definition unavailable',
    });
    failOld(new Error('obsolete failure'));
    await old;
    expect(store.getState().streamError).toBe('Error: current definition unavailable');
    await store.getState().open('run_current');
    expect(store.getState().runId).toBe('run_current');
    expect(store.getState().streamError).toBeNull();
    expect(subscribe).toHaveBeenCalledTimes(1);
    store.getState().dispose();
  });

  it('retrying a broken current stream replaces its subscription once', async () => {
    let handlers!: TransportHandlers;
    const unsubscribe = vi.fn();
    const subscribe = vi.fn((_runId, _seq, next: TransportHandlers) => {
      handlers = next;
      return unsubscribe;
    });
    const store = createRunSession({
      getRunDefinition: async () => linearCorral(['writer']),
      subscribe,
    } as never);
    await store.getState().open('run_current');
    handlers.onError?.(new Error('stream disconnected'));
    expect(store.getState().streamError).toContain('stream disconnected');
    await store.getState().open('run_current');
    expect(subscribe).toHaveBeenCalledTimes(2);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(store.getState().streamError).toBeNull();
    store.getState().dispose();
  });

  it('explicit artifact retry refreshes only the selected body and excludes late results after navigation', async () => {
    let finishOldRead!: (text: string) => void;
    const getArtifactText = vi
      .fn()
      .mockResolvedValueOnce('invalid cached body')
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce('verified body')
      .mockImplementationOnce(
        () =>
          new Promise<string>((resolve) => {
            finishOldRead = resolve;
          }),
      );
    const store = createRunSession({
      getRunDefinition: async () => linearCorral(['writer']),
      subscribe: () => () => {},
      getArtifactText,
    } as never);
    await store.getState().open('run_1');
    await store.getState().loadArtifact('plan_1');
    await store.getState().loadArtifact('plan_1');
    expect(getArtifactText).toHaveBeenCalledTimes(1);
    await store.getState().loadArtifact('plan_1', { reload: true });
    expect(store.getState().artifactTexts.plan_1).toBeUndefined();
    await store.getState().loadArtifact('plan_1', { reload: true });
    expect(store.getState().artifactTexts.plan_1).toBe('verified body');
    const oldRead = store.getState().loadArtifact('plan_1', { reload: true });
    await store.getState().open('run_2');
    finishOldRead('late body');
    await oldRead;
    expect(store.getState().artifactTexts.plan_1).toBeUndefined();
    expect(getArtifactText.mock.calls).toEqual(Array(4).fill(['run_1', 'plan_1']));
    store.getState().dispose();
  });

  it('follows a run to completion and loads the output text', async () => {
    const store = session();
    await store.getState().start(linearCorral(['writer']));
    const done = await until(store, (s) => s.outputText !== null);
    expect(done.projection?.status).toBe('succeeded');
    expect(done.outputText).toContain('writer (writer) turn 2');
  });

  it('shows a steer as queued from its receipt, then delivered from committed events', async () => {
    const gates = [new Gate(), new Gate()];
    const store = session(gates);
    await store.getState().start(linearCorral(['writer']));
    const running = await until(store, (s) =>
      Object.values(s.projection?.executions ?? {}).some((e) => e.modelCallIds.length === 1),
    );
    const executionId = running.projection?.executionOrder[0] ?? '';

    const sending = store.getState().steer(executionId, 'Primary sources only.');
    expect(store.getState().pendingCommandIds).toHaveLength(1);
    const receipt = await sending;
    expect(receipt.status).toBe('queued');
    expect(store.getState().pendingCommandIds).toHaveLength(0);

    const queued = await until(store, (s) => (s.projection?.directiveOrder.length ?? 0) === 1);
    const directiveId = queued.projection?.directiveOrder[0] ?? '';
    expect(queued.projection?.directives[directiveId]?.status).toBe('queued');

    for (const gate of gates) gate.open();
    const delivered = await until(
      store,
      (s) => s.projection?.directives[directiveId]?.status === 'delivered',
    );
    expect(delivered.projection?.directives[directiveId]?.modelCallId).toBeTruthy();
  });

  it('refreshes a pending pause receipt when the run is cancelled before pausing', async () => {
    const gate = new Gate();
    const store = session([gate]);
    await store.getState().start(linearCorral(['writer']));
    await until(store, (s) => Object.keys(s.projection?.modelCalls ?? {}).length === 1);
    const pause = await store.getState().sendCommand({ type: 'pause', payload: { scope: 'run' } });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(store.getState().receipts[pause.commandId]?.status).toBe('accepted');
    await store.getState().sendCommand({
      type: 'cancel',
      payload: { scope: { kind: 'run' }, reason: 'Stop before pause boundary' },
    });
    gate.open();
    await until(store, (s) => s.projection?.status === 'cancelled');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(store.getState().receipts[pause.commandId]?.status).toBe('cancelled');
    store.getState().dispose();
  });

  it('reopens a finished run from the runtime, with its definition and output', async () => {
    const transport = new InProcessTransport(
      new Coordinator({
        clock: new FakeClock(),
        ids: new SequentialIdFactory(),
        agents: new ScriptedAgentAdapter({ turns: 1 }),
      }),
    );
    const first = createRunSession(transport, () => 'cmd_first');
    await first.getState().start(linearCorral(['writer']));
    const runId = (await until(first, (s) => s.outputText !== null)).runId ?? '';

    // A reloaded page: a new session that only knows the run id.
    const reopened = createRunSession(transport);
    await reopened.getState().open(runId);
    // Opening follows the run's stream; the state arrives as its events replay.
    const state = await until(reopened, (s) => s.outputText !== null);
    expect(state.runId).toBe(runId);
    expect(state.projection?.status).toBe('succeeded');
    expect(state.definition?.id).toBe('linear');
    expect(state.outputText).toContain('writer (writer) turn 1');

    const missing = createRunSession(transport);
    await missing.getState().open('run_gone');
    expect(missing.getState().runId).toBe('run_gone');
    expect(missing.getState().projection).toBeNull();
    expect(missing.getState().missingRunId).toBe('run_gone');
  });

  it.each([true, false])(
    'forwards the human permission mode for a standalone start (saved=%s)',
    async (saved) => {
      const requests: unknown[] = [];
      const inner = new InProcessTransport(
        new Coordinator({
          clock: new FakeClock(),
          ids: new SequentialIdFactory(),
          agents: new ScriptedAgentAdapter({ turns: 1 }),
          corrals: { getDefinition: () => linearCorral(['writer'], 'saved') },
        }),
      );
      const transport = Object.assign(Object.create(inner), {
        startRun: (request: Parameters<typeof inner.startRun>[0]) => {
          requests.push(request);
          return inner.startRun(request);
        },
      }) as typeof inner;
      const store = createRunSession(transport, () => 'cmd_saved');
      await store
        .getState()
        .start(
          linearCorral(['writer'], 'saved'),
          saved ? { corralId: 'saved', definitionRevision: 3 } : undefined,
          'mock',
          undefined,
          undefined,
          undefined,
          undefined,
          'accept_checks',
        );
      expect(requests).toEqual([
        {
          schemaVersion: '0.1',
          commandId: 'cmd_saved',
          ...(saved
            ? { corralId: 'saved', definitionRevision: 3 }
            : { definition: linearCorral(['writer'], 'saved') }),
          permissionMode: 'accept_checks',
          mode: 'mock',
        },
      ]);
      expect(store.getState().runId).toMatch(/^run_/);
    },
  );

  it('keeps every committed event, in order, next to the projection they build', async () => {
    const store = session();
    await store.getState().start(linearCorral(['research', 'writer']));
    const done = await until(store, (s) => s.projection?.status === 'succeeded');
    expect(done.events.map((e) => e.runSeq)).toEqual(done.events.map((_, i) => i + 1));
    expect(done.events.at(-1)?.runSeq).toBe(done.projection?.lastSeq);
    expect(done.events.reduce(applyEvent, emptyProjection(done.runId ?? ''))).toEqual(
      done.projection,
    );
  });

  it('collects streamed text per model call, in order, and stops at a gap', async () => {
    const frames: ((frame: StreamFrame) => void)[] = [];
    const inner = new InProcessTransport(
      new Coordinator({
        clock: new FakeClock(),
        ids: new SequentialIdFactory(),
        agents: new ScriptedAgentAdapter({ turns: 1, beforeReply: () => new Gate().wait() }),
      }),
    );
    const transport = Object.assign(Object.create(inner), {
      subscribe: (runId: string, after: number, handlers: TransportHandlers) => {
        if (handlers.onFrame) frames.push(handlers.onFrame);
        return inner.subscribe(runId, after, handlers);
      },
    }) as typeof inner;
    const store = createRunSession(transport);
    await store.getState().start(linearCorral(['writer']));
    const send = (modelCallId: string, chunkIndex: number, text: string) =>
      frames[0]?.({ runId: store.getState().runId ?? '', modelCallId, chunkIndex, text });
    send('call_a', 0, 'Hel');
    send('call_a', 1, 'lo');
    send('call_a', 1, 'lo');
    send('call_b', 0, 'x');
    send('call_b', 2, 'z');
    send('call_b', 3, 'w');
    await until(store, (s) => s.streams.call_a?.text === 'Hello');
    expect(store.getState().streams).toEqual({
      call_a: { text: 'Hello', next: 2, broken: false },
      call_b: { text: 'x', next: 1, broken: true },
    });
  });

  it('keeps a rejected start visible instead of pretending a run exists', async () => {
    const store = session();
    const definition = linearCorral(['writer']);
    definition.entryNodeId = 'output';
    await store.getState().start(definition);
    expect(store.getState().runId).toBeNull();
    expect(store.getState().startError?.code).toBe('GRAPH_INVALID');
  });
});

describe('Run controls command session', () => {
  it('sends the reviewed revision and preserves a rejected receipt without changing status', async () => {
    const store = session();
    store.setState({
      runId: 'run_control',
      projection: { ...emptyProjection('run_control'), status: 'paused', controlRevision: 7 },
    });
    const receipt = await store.getState().sendCommand({
      type: 'patch',
      expectedControlRevision: 6,
      payload: { kind: 'run_limits', changes: { maxSpawns: 4 } },
    });
    expect(receipt.status).toBe('rejected');
    expect(store.getState().receipts[receipt.commandId]).toEqual(receipt);
    expect(store.getState().projection?.status).toBe('paused');
    expect(store.getState().pendingCommandIds).toEqual([]);
  });

  it('reports transport failure and clears pending without claiming rejection or application', async () => {
    const transport = {
      sendCommand: vi.fn(async () => {
        throw new Error('connection lost');
      }),
    } as never;
    const store = createRunSession(transport, () => 'cmd_offline');
    store.setState({ runId: 'run_control', projection: emptyProjection('run_control') });
    await expect(
      store.getState().sendCommand({ type: 'pause', payload: { scope: 'run' } }),
    ).rejects.toThrow('connection lost');
    expect(store.getState().commandError).toBe('connection lost');
    expect(store.getState().pendingCommandIds).toEqual([]);
    expect(store.getState().receipts).toEqual({});
  });

  it('recovers a committed command with its original ID instead of duplicating the directive', async () => {
    const gate = new Gate();
    const inner = new InProcessTransport(
      new Coordinator({
        clock: new FakeClock(),
        ids: new SequentialIdFactory(),
        agents: new ScriptedAgentAdapter({ turns: 2, beforeReply: () => gate.wait() }),
      }),
    );
    const sent: RunCommand[] = [];
    let loseResponse = true;
    const transport = Object.assign(Object.create(inner), {
      async sendCommand(command: RunCommand) {
        sent.push(command);
        const receipt = await inner.sendCommand(command);
        if (loseResponse) {
          loseResponse = false;
          throw new Error('response lost');
        }
        return receipt;
      },
    });
    let id = 0;
    const store = createRunSession(transport, () => `cmd_recover_${++id}`);
    await store.getState().start(linearCorral(['writer']));
    const ready = await until(store, (s) => Boolean(s.projection?.executionOrder.length));
    const execution = ready.projection?.executionOrder[0] ?? '';
    await expect(store.getState().steer(execution, 'Use sources')).rejects.toThrow('response lost');
    const first = sent[0];
    const receipt = await store.getState().steer(execution, 'Use sources');
    expect(receipt.commandId).toBe(first?.commandId);
    expect(sent).toHaveLength(1);
    expect(store.getState().projection?.directiveOrder).toHaveLength(1);
    expect(store.getState().unconfirmedCommands).toEqual({});
    gate.open();
    await until(store, (s) => s.projection?.status === 'succeeded');
    store.getState().dispose();
  });

  it('retries an uncommitted command with the same ID and payload, but edits create a new command', async () => {
    const sent: RunCommand[] = [];
    let offline = true;
    const transport = {
      getReceipt: vi.fn(async () => null),
      getRunDefinition: async () => linearCorral(['writer']),
      subscribe: () => () => {},
      async sendCommand(command: RunCommand): Promise<Receipt> {
        sent.push(command);
        if (offline) throw new Error('offline');
        return {
          commandId: command.commandId,
          runId: command.runId,
          status: 'applied',
          target: 'run:run_retry',
          requestedBoundary: 'immediate',
          acceptedSeq: 1,
          relatedEventIds: [],
        };
      },
    } as never;
    let id = 0;
    const store = createRunSession(transport, () => `cmd_retry_${++id}`);
    store.setState({ runId: 'run_retry' });
    await expect(store.getState().steer('exec_a', 'Original')).rejects.toThrow();
    await expect(store.getState().steer('exec_b', 'Edited')).rejects.toThrow();
    expect(sent[0]?.commandId).not.toBe(sent[1]?.commandId);
    offline = false;
    await store.getState().steer('exec_a', 'Original');
    expect(sent[2]).toEqual(sent[0]);
    expect(Object.keys(store.getState().unconfirmedCommands)).toEqual([sent[1]?.commandId]);
    await store.getState().open('run_other');
    await store.getState().open('run_retry');
    await store.getState().retryCommand(sent[1]?.commandId ?? '');
    expect(sent[3]).toEqual(sent[1]);
    expect(store.getState().unconfirmedCommands).toEqual({});
    store.getState().dispose();
  });
});

describe('run selection races', () => {
  it('ignores an old open response and never subscribes it after the current run', async () => {
    const replies = new Map<string, (definition: CorralDefinition) => void>();
    const stopped: string[] = [];
    const subscribe = vi.fn((runId: string) => () => stopped.push(runId));
    const store = createRunSession({
      getRunDefinition: (runId: string) => new Promise((resolve) => replies.set(runId, resolve)),
      subscribe,
    } as never);
    const older = store.getState().open('run_old');
    const current = store.getState().open('run_current');
    replies.get('run_current')?.(linearCorral(['writer']));
    await current;
    replies.get('run_old')?.(linearCorral(['writer']));
    await older;
    expect(store.getState().runId).toBe('run_current');
    expect(subscribe.mock.calls.map(([id]) => id)).toEqual(['run_current']);
    store.getState().dispose();
    expect(stopped).toEqual(['run_current']);
  });

  it('does not follow a start that completes after another open or dispose', async () => {
    let finish: ((value: { runId: string; receipt: Receipt }) => void) | undefined;
    const subscribe = vi.fn(() => () => {});
    const store = createRunSession({
      startRun: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
      getRunDefinition: async () => linearCorral(['writer']),
      subscribe,
    } as never);
    const starting = store.getState().start(linearCorral(['writer']));
    await store.getState().open('run_current');
    finish?.({ runId: 'run_old', receipt: {} as Receipt });
    await starting;
    expect(store.getState().runId).toBe('run_current');
    const late = store.getState().start(linearCorral(['writer']));
    store.getState().dispose();
    finish?.({ runId: 'run_disposed', receipt: {} as Receipt });
    await late;
    expect(subscribe).toHaveBeenCalledTimes(1);
  });

  it('contains stale open failures and ignores callbacks from a disposed same-run subscription', async () => {
    let rejectOld: ((reason: Error) => void) | undefined;
    const handlers: TransportHandlers[] = [];
    const store = createRunSession({
      getRunDefinition: (id: string) =>
        id === 'old'
          ? new Promise((_resolve, reject) => {
              rejectOld = reject;
            })
          : Promise.resolve(linearCorral(['writer'])),
      subscribe: (_run: string, _after: number, next: TransportHandlers) => {
        handlers.push(next);
        return () => {};
      },
    } as never);
    const old = store.getState().open('old');
    await store.getState().open('current');
    rejectOld?.(new Error('old unavailable'));
    await expect(old).resolves.toBeUndefined();
    expect(store.getState().streamError).toBeNull();
    store.getState().dispose();
    await store.getState().open('current');
    handlers[0]?.onError?.(new Error('disposed failure'));
    expect(store.getState().streamError).toBeNull();
    store.getState().dispose();
  });
});

describe('receipt refresh boundaries', () => {
  const queued = (id: string): Receipt => ({
    commandId: id,
    runId: 'run_receipts',
    status: 'queued',
    acceptedSeq: 1,
    target: 'execution:exec_writer',
    requestedBoundary: 'next_request',
    relatedEventIds: [],
  });
  async function setup(
    getReceipt = vi.fn(async (_run: string, id: string) => queued(id)),
    sendCommand = vi.fn(async (command: RunCommand) => queued(command.commandId)),
  ) {
    let handlers: TransportHandlers | undefined;
    let sequence = 0;
    const store = createRunSession({
      getRunDefinition: async () => linearCorral(['writer']),
      getReceipt,
      sendCommand,
      subscribe: (_run: string, _after: number, next: TransportHandlers) => {
        handlers = next;
        return () => {};
      },
    } as never);
    await store.getState().open('run_receipts');
    store.setState({
      receipts: Object.fromEntries(
        Array.from({ length: 100 }, (_, i) => [`cmd_${i}`, queued(`cmd_${i}`)]),
      ),
    });
    const emit = async (event: Pick<RunEvent, 'type' | 'payload'> & { commandId?: string }) => {
      handlers?.onEvent({
        schemaVersion: '0.1',
        runId: 'run_receipts',
        eventId: `event_${++sequence}`,
        runSeq: sequence,
        recordedAt: '2026-10-15T00:00:00.000Z',
        actor: { kind: 'runtime', id: 'runtime' },
        causedByEventIds: [],
        ...event,
      } as RunEvent);
      await new Promise((resolve) => setTimeout(resolve, 0));
    };
    return { store, emit, getReceipt };
  }

  it('does not query queued steers for unrelated model events or another accepted instruction', async () => {
    const { store, emit, getReceipt } = await setup();
    await emit({
      type: 'model.request_prepared',
      payload: {
        executionId: 'exec_writer',
        modelCallId: 'call_1',
        contextSnapshotId: 'ctx_1',
        profile: 'model-a',
        configRevision: 0,
        directiveIds: [],
        inputArtifactVersionIds: [],
      },
    });
    await emit({
      type: 'directive.accepted',
      commandId: 'cmd_0',
      payload: {
        directiveId: 'dir_0',
        targetExecutionId: 'exec_writer',
        text: 'First',
        delivery: 'next_request',
        origin: 'user',
      },
    });
    expect(getReceipt).not.toHaveBeenCalled();
    await emit({
      type: 'directive.attached',
      payload: { directiveId: 'dir_0', contextSnapshotId: 'ctx_1', modelCallId: 'call_1' },
    });
    expect(getReceipt.mock.calls).toEqual([['run_receipts', 'cmd_0']]);
    store.getState().dispose();
  });

  it('refreshes only safe-boundary commands at pause/resume and the confirmed cancel command', async () => {
    const { store, emit, getReceipt } = await setup();
    getReceipt.mockImplementation(async (_run, id) =>
      id === 'cmd_pause'
        ? {
            ...queued(id),
            status: 'accepted',
            requestedBoundary: 'safe_boundary',
          }
        : queued(id),
    );
    store.setState({
      receipts: {
        ...store.getState().receipts,
        cmd_pause: {
          ...queued('cmd_pause'),
          status: 'accepted',
          requestedBoundary: 'safe_boundary',
          target: 'run:run_receipts',
        },
      },
    });
    await emit({
      type: 'run.state_changed',
      payload: { from: 'pausing', to: 'paused', reasonCode: 'drained' },
    });
    await emit({
      type: 'run.state_changed',
      payload: { from: 'paused', to: 'running', reasonCode: 'resumed' },
    });
    await emit({
      type: 'cancel.confirmed',
      commandId: 'cmd_1',
      payload: {
        scope: { kind: 'execution', executionId: 'exec_writer' },
        settlementRefs: [],
        forced: false,
      },
    });
    expect(getReceipt.mock.calls.map(([, id]) => id)).toEqual(['cmd_pause', 'cmd_pause', 'cmd_1']);
    store.getState().dispose();
  });

  it('coalesces a refresh in flight and reads once more if a directive advances before the response', async () => {
    const replies: ((value: Receipt) => void)[] = [];
    const getReceipt = vi.fn(
      (_run: string, _id: string) => new Promise<Receipt>((resolve) => replies.push(resolve)),
    );
    const { store, emit } = await setup(getReceipt);
    await emit({
      type: 'directive.accepted',
      commandId: 'cmd_0',
      payload: {
        directiveId: 'dir_0',
        targetExecutionId: 'exec_writer',
        text: 'First',
        delivery: 'next_request',
        origin: 'user',
      },
    });
    const refresh = store.getState().refreshReceipt('cmd_0');
    await emit({
      type: 'directive.attached',
      payload: { directiveId: 'dir_0', contextSnapshotId: 'ctx_1', modelCallId: 'call_1' },
    });
    await emit({
      type: 'directive.dispatched',
      payload: { directiveId: 'dir_0', modelCallId: 'call_1', executionEpoch: 1 },
    });
    expect(getReceipt).toHaveBeenCalledTimes(1);
    replies[0]?.(queued('cmd_0'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(getReceipt).toHaveBeenCalledTimes(2);
    replies[1]?.({ ...queued('cmd_0'), status: 'applied' });
    await refresh;
    expect(store.getState().receipts.cmd_0?.status).toBe('applied');
    store.getState().dispose();
  });

  it('reads back once when delivery arrives before the original HTTP receipt', async () => {
    let respond: ((receipt: Receipt) => void) | undefined;
    const sendCommand = vi.fn(
      (_command: RunCommand) =>
        new Promise<Receipt>((resolve) => {
          respond = resolve;
        }),
    );
    const getReceipt = vi.fn(
      async (_run: string, id: string): Promise<Receipt> => ({ ...queued(id), status: 'applied' }),
    );
    const { store, emit } = await setup(getReceipt, sendCommand);
    const sending = store.getState().steer('exec_writer', 'Already delivered');
    const commandId = sendCommand.mock.calls[0]?.[0].commandId ?? '';
    await emit({
      type: 'directive.accepted',
      commandId,
      payload: {
        directiveId: 'dir_race',
        targetExecutionId: 'exec_writer',
        text: 'Already delivered',
        delivery: 'next_request',
        origin: 'user',
      },
    });
    await emit({
      type: 'directive.dispatched',
      payload: { directiveId: 'dir_race', modelCallId: 'call_race', executionEpoch: 1 },
    });
    expect(getReceipt).not.toHaveBeenCalled();
    respond?.(queued(commandId));
    await sending;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(getReceipt).toHaveBeenCalledTimes(1);
    expect(store.getState().receipts[commandId]?.status).toBe('applied');
    store.getState().dispose();
  });
});

describe('secret decision recovery', () => {
  const runId = 'run_secret';
  const requestId = 'secret_first';
  const input = (value: string) => ({ decision: 'provide' as const, values: { API_TOKEN: value } });

  function setup() {
    const receipt = (submission: SecretResponseSubmission): Receipt => ({
      commandId: submission.commandId,
      runId,
      status: 'accepted',
      acceptedSeq: 1,
      target: `approval:${submission.requestId}`,
      requestedBoundary: 'immediate',
      relatedEventIds: [],
      secretResponse: {
        requestId: submission.requestId,
        envSlots: ['API_TOKEN'],
        outcome: submission.decision === 'provide' ? 'provided' : 'declined',
        injected: false,
      },
    });
    const send = vi.fn(async (_runId: string, submission: SecretResponseSubmission) =>
      receipt(submission),
    );
    const getReceipt = vi.fn(async (_runId: string, _id: string): Promise<Receipt | null> => null);
    let count = 0;
    const store = createRunSession(
      { sendSecretResponse: send, getReceipt } as never,
      () => `cmd_secret_${++count}`,
    );
    const show = (id: string, attemptNo: number) => {
      const approval: ApprovalView = {
        approvalId: id,
        kind: 'user_action',
        subjectVersionIds: ['secret_subj'],
        criteriaVersionId: null,
        status: 'pending',
        secretRequest: {
          requestId: id,
          hostId: 'host',
          runId,
          executionId: 'exec_secret',
          attemptNo,
          effectId: 'effect_secret',
          operationId: 'op_secret',
          workspaceRef: { kind: 'session_paddock', sessionId: 'session_secret' },
          copyGeneration: 1,
          planFingerprint: 'a'.repeat(64),
          commandPreview: 'tool check',
          shell: 'sh',
          cwd: '.',
          envSlots: ['API_TOKEN'],
          reason: 'Tool needs a token for the check',
          revision: 1,
        },
      };
      store.setState({
        runId,
        projection: { ...emptyProjection(runId), approvals: { [id]: approval } },
      });
    };
    show(requestId, 1);
    return { store, show, send, getReceipt, receipt };
  }

  it.each([
    new Error('response lost'),
    Object.assign(new Error('outcome unknown'), { status: 409, code: 'REQUEST_OUTCOME_UNKNOWN' }),
  ])('reuses the ID after %s and only sends the newly entered value', async (error) => {
    const { store, send, getReceipt } = setup();
    const previousValue = 'previous-test-value';
    send.mockRejectedValueOnce(error);
    await expect(store.getState().respondToSecret(requestId, input(previousValue))).rejects.toBe(
      error,
    );
    expect(store.getState().unconfirmedCommands).toEqual({});
    expect(JSON.stringify(store.getState())).not.toContain(previousValue);

    const retry = input('new-test-value');
    const result = await store.getState().respondToSecret(requestId, retry);
    expect(result.commandId).toBe('cmd_secret_1');
    expect(getReceipt.mock.calls).toEqual([[runId, 'cmd_secret_1']]);
    expect(send.mock.calls[1]).toEqual([
      runId,
      { commandId: 'cmd_secret_1', requestId, expectedRevision: 1, ...retry },
    ]);
    expect(JSON.stringify(store.getState())).not.toContain(retry.values.API_TOKEN);
  });

  it('returns a committed receipt without posting the replacement input', async () => {
    const { store, send, getReceipt, receipt } = setup();
    send.mockImplementationOnce(async (_runId, submission) => {
      getReceipt.mockResolvedValueOnce(receipt(submission));
      throw new Error('response lost after commit');
    });
    await expect(
      store.getState().respondToSecret(requestId, input('first-test-value')),
    ).rejects.toThrow('response lost after commit');
    expect(
      await store.getState().respondToSecret(requestId, input('other-test-value')),
    ).toMatchObject({
      commandId: 'cmd_secret_1',
      secretResponse: { requestId, outcome: 'provided' },
    });
    expect(send).toHaveBeenCalledOnce();
  });

  it('issues a fresh ID for another request and after a definitive refusal', async () => {
    const { store, show, send, getReceipt, receipt } = setup();
    send.mockRejectedValueOnce(new Error('response lost'));
    await expect(
      store.getState().respondToSecret(requestId, { decision: 'decline' }),
    ).rejects.toThrow('response lost');
    const next = 'secret_next';
    show(next, 2);
    send.mockImplementationOnce(async (_runId, submission) => {
      const refused = receipt(submission);
      delete refused.secretResponse;
      return {
        ...refused,
        status: 'rejected',
        acceptedSeq: null,
        error: { code: 'SCHEMA_INVALID', message: 'Values must match the requested slots' },
      };
    });
    expect(await store.getState().respondToSecret(next, input('test-value'))).toMatchObject({
      commandId: 'cmd_secret_2',
      status: 'rejected',
    });
    expect(
      await store.getState().respondToSecret(next, input('corrected-test-value')),
    ).toMatchObject({
      commandId: 'cmd_secret_3',
      status: 'accepted',
    });
    expect(getReceipt).not.toHaveBeenCalled();
  });
});

it('repairs a broken stream from a committed completed response on replay', async () => {
  let handlers: TransportHandlers | undefined;
  const transport = {
    getRunDefinition: async () => linearCorral(['writer']),
    subscribe: (_runId: string, _after: number, next: TransportHandlers) => {
      handlers = next;
      return () => {};
    },
    getArtifactText: async (_runId: string, ref: string) =>
      ref === 'response_1' ? 'The complete response' : null,
  } as never;
  const store = createRunSession(transport);
  await store.getState().open('run_recovery');
  handlers?.onFrame?.({
    runId: 'run_recovery',
    modelCallId: 'call_1',
    chunkIndex: 0,
    text: 'The ',
  });
  handlers?.onFrame?.({
    runId: 'run_recovery',
    modelCallId: 'call_1',
    chunkIndex: 2,
    text: 'response',
  });
  await until(store, (s) => Boolean(s.streams.call_1?.broken));
  handlers?.onEvent({
    schemaVersion: '0.1',
    eventId: 'event_1',
    runId: 'run_recovery',
    runSeq: 1,
    type: 'model.finished',
    at: '2026-10-15T00:00:00.000Z',
    actor: { kind: 'runtime', id: 'runtime' },
    payload: {
      executionId: 'exec_1',
      modelCallId: 'call_1',
      responseRef: 'response_1',
      rawUsage: null,
      normalizedUsage: {
        inputTokens: null,
        outputTokens: null,
        cachedInputTokens: null,
        reasoningTokens: null,
      },
      certainty: 'unknown',
    },
  } as never);
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect(store.getState().streams.call_1).toMatchObject({
    text: 'The complete response',
    broken: false,
    completed: true,
  });
  store.getState().dispose();
});

describe('a run’s output and its success, one commit', () => {
  const event = (runSeq: number, type: string, payload: unknown) =>
    ({
      schemaVersion: '0.1',
      eventId: `event_${runSeq}`,
      runId: 'run_output',
      runSeq,
      recordedAt: '2026-11-14T00:00:00.000Z',
      actor: { kind: 'runtime', id: 'runtime' },
      causedByEventIds: [],
      type,
      payload,
    }) as RunEvent;
  const started = event(1, 'run.state_changed', {
    from: 'created',
    to: 'running',
    reasonCode: 'started',
  });
  const output = event(2, 'output.finalized', {
    nodeId: 'output',
    artifactVersionIds: ['answer'],
    approvalId: null,
  });
  const succeeded = event(3, 'run.state_changed', {
    from: 'running',
    to: 'succeeded',
    reasonCode: 'output_finalized',
  });
  async function following() {
    let handlers!: TransportHandlers;
    const store = createRunSession({
      getRunDefinition: async () => linearCorral(['writer']),
      getArtifactText: async () => 'The answer',
      subscribe: (_id: string, _after: number, value: TransportHandlers) => {
        handlers = value;
        return () => {};
      },
    } as never);
    await store.getState().open('run_output');
    // Every state the page could draw, from here on.
    const seen: RunSessionState[] = [];
    store.subscribe((state) => {
      seen.push(state);
    });
    const read = async (...events: RunEvent[]) => {
      for (const next of events) handlers.onEvent(next);
      await new Promise((resolve) => setTimeout(resolve, 0));
    };
    return { store, seen, read };
  }
  const apart = (seen: RunSessionState[]) =>
    seen.filter((state) => state.projection?.output && state.projection.status !== 'succeeded');

  it('read apart, the output waits for its success and both are applied at once', async () => {
    const { store, seen, read } = await following();
    await read(started);
    await read(output);
    expect(store.getState().projection?.output).toBeNull();
    expect(store.getState().projection?.status).toBe('running');
    await read(succeeded);
    expect(store.getState().projection).toMatchObject({
      status: 'succeeded',
      output: { artifactVersionIds: ['answer'] },
    });
    expect(store.getState().events.map((e) => e.runSeq)).toEqual([1, 2, 3]);
    expect(apart(seen)).toEqual([]);
    store.getState().dispose();
  });

  it('read together, they are applied together, with the events before them', async () => {
    const { store, seen, read } = await following();
    await read(started, output, succeeded);
    expect(store.getState().projection?.status).toBe('succeeded');
    expect(store.getState().events.map((e) => e.runSeq)).toEqual([1, 2, 3]);
    expect(apart(seen)).toEqual([]);
    store.getState().dispose();
  });
});

it('a failed effective-definition read never disconnects an accepted run', async () => {
  const gate = new Gate();
  const transport = new InProcessTransport(
    new Coordinator({
      clock: new FakeClock(),
      ids: new SequentialIdFactory(),
      agents: new ScriptedAgentAdapter({ turns: 1, beforeReply: () => gate.wait() }),
    }),
  );
  const read = vi
    .spyOn(transport, 'getRunDefinition')
    .mockRejectedValueOnce(new Error('metadata unavailable'));
  const start = vi.spyOn(transport, 'startRun');
  const subscribe = vi.spyOn(transport, 'subscribe');
  const store = createRunSession(transport);
  try {
    await store.getState().start(linearCorral(['writer']));
    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(store.getState().projection).not.toBeNull();
    const runId = store.getState().runId!;
    await store.getState().open(runId);
    expect(read).toHaveBeenCalledTimes(2);
    expect(start).toHaveBeenCalledTimes(1);
    expect(store.getState().definition).not.toBeNull();
  } finally {
    gate.open();
    store.getState().dispose();
  }
});

it('restores a private prefix before merging raced frames and ignores frames after cancellation', async () => {
  let handlers!: TransportHandlers;
  let resolve!: (snapshot: unknown) => void;
  const snapshot = new Promise((done) => {
    resolve = done;
  });
  const store = createRunSession({
    getRunDefinition: async () => linearCorral(['writer']),
    getSnapshot: () => snapshot,
    subscribe: (_id: string, _after: number, value: TransportHandlers) => {
      handlers = value;
      return () => {};
    },
  } as never);
  const opening = store.getState().open('run_prefix');
  for (let i = 0; i < 10; i++) await Promise.resolve();
  const frame = (chunkIndex: number, text: string) =>
    handlers.onFrame?.({ runId: 'run_prefix', modelCallId: 'call', chunkIndex, text });
  frame(0, 'duplicate');
  frame(1, 'continued');
  store.setState({ projection: { ...emptyProjection('run_prefix'), status: 'cancelled' } });
  frame(2, 'late during restore');
  resolve({
    projection: emptyProjection('run_prefix'),
    seq: 0,
    partialOutputs: { call: { text: 'Saved ', next: 1, truncated: false } },
  });
  await opening;
  await Promise.resolve();
  expect(store.getState().streams.call?.text).toBe('Saved continued');
  store.setState({ projection: { ...emptyProjection('run_prefix'), status: 'cancelled' } });
  frame(2, 'late');
  await Promise.resolve();
  expect(store.getState().streams.call?.text).toBe('Saved continued');
  store.getState().dispose();
});

it('refreshes the bounded prefix marker when the run stops in the current view', async () => {
  let handlers!: TransportHandlers;
  const getSnapshot = vi
    .fn()
    .mockResolvedValueOnce({ projection: emptyProjection('run_limit'), seq: 0 })
    .mockResolvedValue({
      projection: emptyProjection('run_limit'),
      seq: 1,
      partialOutputs: { call: { text: 'prefix', next: 1, truncated: true } },
    });
  const store = createRunSession({
    getRunDefinition: async () => linearCorral(['writer']),
    getSnapshot,
    subscribe: (_id: string, _after: number, value: TransportHandlers) => {
      handlers = value;
      return () => {};
    },
  } as never);
  await store.getState().open('run_limit');
  handlers.onFrame?.({ runId: 'run_limit', modelCallId: 'call', chunkIndex: 0, text: 'prefix' });
  await Promise.resolve();
  handlers.onEvent({
    schemaVersion: '0.1',
    eventId: 'stop',
    runId: 'run_limit',
    runSeq: 1,
    recordedAt: '2026-10-29T00:00:00Z',
    actor: { kind: 'runtime', id: 'runtime' },
    causedByEventIds: [],
    type: 'run.state_changed',
    payload: { from: 'running', to: 'cancelled', reasonCode: 'user_cancelled' },
  } as never);
  for (let i = 0; i < 10; i++) await Promise.resolve();
  expect(store.getState().streams.call).toMatchObject({ text: 'prefix', truncated: true });
  store.getState().dispose();
});
