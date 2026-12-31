import {
  Coordinator,
  emptyProjection,
  exportRunArchive,
  InMemoryRunStore,
  InProcessTransport,
  type RuntimeSnapshot,
  type StoredConversationTurn,
  waitForProjection,
} from '@corral/core';
import {
  FakeClock,
  runRequest,
  runSnapshot,
  ScriptedAgentAdapter,
  SequentialIdFactory,
} from '@corral/testkit';
import { expect, it, vi } from 'vitest';
import { readRunView } from './readRunView.ts';

it('shares the row and widget read, reopening with fresh snapshots and private history', async () => {
  const store = new InMemoryRunStore();
  const transport = new InProcessTransport(
    new Coordinator({
      store,
      clock: new FakeClock(),
      ids: new SequentialIdFactory(),
      agents: new ScriptedAgentAdapter({ turns: 1 }),
    }),
  );
  const { runId } = await transport.startRun(runRequest());
  if (!runId) throw new Error('run not started');
  await waitForProjection(transport, runId, (p) => p.status === 'succeeded');
  const snapshot = vi.spyOn(transport, 'getSnapshot');
  const turn = vi.spyOn(transport, 'getConversationTurn');
  const history = vi.fn(async (id: string) =>
    exportRunArchive(store, id, { privateTranscript: true }),
  );
  const open = () =>
    Promise.all([
      readRunView(transport, history, runId, false),
      readRunView(transport, history, runId, true),
    ]);
  const [row, widget] = await open();
  expect(row.events).toHaveLength(0);
  expect(widget.events.length).toBeGreaterThan(0);
  const answer = store.getConversationTurn(runId)?.answer;
  expect(answer).toBeTruthy();
  if (!row.conversationTurn) throw new Error('missing row turn');
  row.conversationTurn.answer = null;
  expect(widget.conversationTurn?.answer).toBe(answer);
  const [again, details] = await open();
  expect(again.conversationTurn?.answer).toBe(answer);
  expect(details.conversationTurn?.answer).toBe(answer);
  expect(history).toHaveBeenCalledTimes(2);
  expect(snapshot).toHaveBeenCalledTimes(2);
  expect(turn).toHaveBeenCalledTimes(1);
});

function keptTurn(runId: string): StoredConversationTurn {
  return {
    runId,
    request: 'Question',
    answer: 'Kept answer',
    status: 'succeeded',
    artifactVersionId: 'released_result',
  };
}

function settledTransport() {
  return {
    getSnapshot: vi.fn(
      async (id: string): Promise<RuntimeSnapshot> => ({
        projection: { ...emptyProjection(id), status: 'succeeded' },
        seq: 10,
      }),
    ),
    getRunSnapshot: vi.fn(async () => runSnapshot()),
    getConversationTurn: vi.fn(
      async (id: string): Promise<StoredConversationTurn | null> => keptTurn(id),
    ),
  };
}

it('reuses only the retained turn and keeps its value independent of either reader', async () => {
  const turn = keptTurn('run_chat');
  const transport = settledTransport();
  transport.getConversationTurn.mockResolvedValue(turn);
  const history = vi.fn(async () => null);
  const view = await readRunView(transport, history, 'run_chat', false);
  expect(view.conversationTurn).toEqual(turn);
  expect(view.artifactTexts).toEqual({});
  turn.answer = 'Changed at source';
  if (!view.conversationTurn) throw new Error('missing turn');
  view.conversationTurn.request = 'Changed by caller';
  const again = await readRunView(transport, history, 'run_chat', false);
  expect(again.conversationTurn).toEqual(keptTurn('run_chat'));
  expect(again.artifactTexts).toEqual({});
  expect(transport.getConversationTurn).toHaveBeenCalledTimes(1);
  expect(transport.getRunSnapshot).toHaveBeenCalledTimes(2);
  expect(history).not.toHaveBeenCalled();
});

it('retries absent, rejected and mismatched turns without keeping them', async () => {
  const turn = keptTurn('run_retry');
  const transport = settledTransport();
  const malformed = { ...turn, artifactTexts: { private: 'unexpected body' } };
  transport.getConversationTurn
    .mockResolvedValueOnce(null)
    .mockRejectedValueOnce(new Error('transient'))
    .mockResolvedValueOnce(keptTurn('other'))
    .mockResolvedValueOnce({ ...turn, status: 'running' })
    .mockResolvedValueOnce(malformed);
  const history = async () => null;
  const read = () => readRunView(transport, history, turn.runId, false);
  expect((await read()).conversationTurn).toBeNull();
  await expect(read()).rejects.toThrow('transient');
  await expect(read()).rejects.toThrow(/match/i);
  await expect(read()).rejects.toThrow(/match/i);
  await expect(read()).rejects.toThrow(/match/i);
  expect((await read()).conversationTurn).toEqual(turn);
});

it('retries a missing turn even when an earlier record read has not finished', async () => {
  const record = Promise.withResolvers<ReturnType<typeof runSnapshot>>();
  const missing = Promise.withResolvers<void>();
  const transport = settledTransport();
  transport.getRunSnapshot.mockReturnValueOnce(record.promise);
  transport.getConversationTurn.mockImplementationOnce(async () => {
    missing.resolve();
    return null;
  });
  const history = async () => null;
  const read = () => readRunView(transport, history, 'run_chat', false);
  const first = read();
  await missing.promise;
  const later = await read();
  record.resolve(runSnapshot());
  expect((await first).conversationTurn).toBeNull();
  expect(later.conversationTurn?.answer).toBe('Kept answer');
});

it('requires a fresh, matching terminal snapshot even with a remembered turn', async () => {
  const transport = settledTransport();
  const history = async () => null;
  const read = () => readRunView(transport, history, 'run_chat', false);
  expect((await read()).conversationTurn?.answer).toBe('Kept answer');
  transport.getSnapshot.mockResolvedValueOnce({
    projection: { ...emptyProjection('run_chat'), status: 'running' },
    seq: 9,
  });
  expect((await read()).conversationTurn).toBeNull();
  transport.getSnapshot.mockRejectedValueOnce(new Error('gone'));
  await expect(read()).rejects.toThrow('gone');
  transport.getSnapshot.mockResolvedValueOnce({
    projection: { ...emptyProjection('other'), status: 'succeeded' },
    seq: 10,
  });
  await expect(read()).rejects.toThrow(/unavailable/i);
  expect(transport.getConversationTurn).toHaveBeenCalledTimes(1);
  transport.getConversationTurn.mockResolvedValueOnce({
    ...keptTurn('run_chat'),
    answer: 'Read again',
  });
  expect((await read()).conversationTurn?.answer).toBe('Read again');
});

it('rechecks a later snapshot while an earlier turn read is still pending', async () => {
  const pending = Promise.withResolvers<StoredConversationTurn>();
  const started = Promise.withResolvers<void>();
  const transport = settledTransport();
  transport.getConversationTurn.mockImplementationOnce(async () => {
    started.resolve();
    return pending.promise;
  });
  const history = async () => null;
  const read = () => readRunView(transport, history, 'run_chat', false);
  const first = read();
  await started.promise;
  transport.getSnapshot.mockRejectedValueOnce(new Error('gone'));
  const later = read();
  pending.resolve(keptTurn('run_chat'));
  await expect(later).rejects.toThrow('gone');
  expect((await first).conversationTurn?.answer).toBe('Kept answer');
  transport.getConversationTurn.mockResolvedValueOnce({ ...keptTurn('run_chat'), answer: null });
  expect((await read()).conversationTurn?.answer).toBeNull();
});

it.each([false, true])(
  'does not ask for the conversation turn of a run that has not ended (details=%s)',
  async (details) => {
    // The turn is stored when the run settles; asking earlier only answers 404.
    const projection = { ...emptyProjection('run_live'), status: 'running' as const };
    const transport = {
      getSnapshot: async () => ({ projection, seq: 0 }),
      getRunSnapshot: async () => runSnapshot(),
      getConversationTurn: vi.fn(async () => null),
    };
    const history = vi.fn(async () => ({}));
    const view = await readRunView(transport, history, 'run_live', details).catch(() => null);
    expect(transport.getConversationTurn).not.toHaveBeenCalled();
    if (!details) expect(view?.conversationTurn).toBeNull();
  },
);

it('reading more than sixteen finished turns opens no event streams or commands', async () => {
  const transport = {
    ...settledTransport(),
    subscribe: vi.fn(() => {
      throw new Error('history must not subscribe');
    }),
    sendCommand: vi.fn(() => {
      throw new Error('history must not command');
    }),
  };
  const history = vi.fn(async () => {
    throw new Error('closed work log must not load transcript');
  });
  const opening = Array.from({ length: 24 }, (_, i) =>
    readRunView(transport, history, `run_${i}`, false),
  );
  const duplicate = readRunView(transport, history, 'run_0', false);
  const views = await Promise.all(opening);
  expect((await duplicate).conversationTurn?.runId).toBe('run_0');
  expect(transport.getSnapshot).toHaveBeenCalledTimes(24);
  expect(views.map((v) => v.runId)).toEqual(Array.from({ length: 24 }, (_, i) => `run_${i}`));
  expect((await readRunView(transport, history, 'run_23', false)).conversationTurn?.runId).toBe(
    'run_23',
  );
  expect(transport.getConversationTurn).toHaveBeenCalledTimes(24);
  expect((await readRunView(transport, history, 'run_0', false)).conversationTurn?.runId).toBe(
    'run_0',
  );
  expect(transport.getConversationTurn).toHaveBeenCalledTimes(25);
  expect(transport.subscribe).not.toHaveBeenCalled();
  expect(transport.sendCommand).not.toHaveBeenCalled();
  expect(history).not.toHaveBeenCalled();
});

it('PERF-01 shares in-flight reads within the same transport and history boundary', async () => {
  const transport = settledTransport();
  const history = vi.fn(async () => null);
  await Promise.all([
    readRunView(transport, history, 'run_same', false),
    readRunView(transport, history, 'run_same', false),
  ]);
  expect(transport.getSnapshot).toHaveBeenCalledTimes(1);
  expect(transport.getRunSnapshot).toHaveBeenCalledTimes(1);
  await readRunView(transport, history, 'run_same', false);
  expect(transport.getSnapshot).toHaveBeenCalledTimes(2);
  expect(transport.getConversationTurn).toHaveBeenCalledTimes(1);
  await readRunView({ ...transport }, history, 'run_same', false);
  expect(transport.getSnapshot).toHaveBeenCalledTimes(3);
  await readRunView(
    transport,
    vi.fn(async () => null),
    'run_same',
    false,
  );
  expect(transport.getSnapshot).toHaveBeenCalledTimes(4);
  expect(transport.getConversationTurn).toHaveBeenCalledTimes(3);
});

it('PERF-01 rereads late settlement facts after terminal status', async () => {
  let lastSeq = 10;
  const transport = {
    ...settledTransport(),
    getSnapshot: vi.fn(async (id: string) => ({
      projection: { ...emptyProjection(id), lastSeq, status: 'succeeded' as const },
      seq: lastSeq,
    })),
  };
  const history = vi.fn(async () => null);
  expect((await readRunView(transport, history, 'run_late', false)).projection.lastSeq).toBe(10);
  lastSeq = 12;
  expect((await readRunView(transport, history, 'run_late', false)).projection.lastSeq).toBe(12);
  expect(transport.getConversationTurn).toHaveBeenCalledTimes(1);
});

it('PLAN-04 retries failed reads and never caches an active run as final', async () => {
  const transport = {
    getSnapshot: vi
      .fn()
      .mockRejectedValueOnce(new Error('transient'))
      .mockImplementation(async (id: string) => ({
        projection: { ...emptyProjection(id), status: 'running' as const },
        seq: 0,
      })),
    getRunSnapshot: vi.fn(async () => runSnapshot()),
  };
  const history = vi.fn(async () => null);
  await expect(readRunView(transport, history, 'run_retry', false)).rejects.toThrow('transient');
  await readRunView(transport, history, 'run_retry', false);
  await readRunView(transport, history, 'run_retry', false);
  expect(transport.getSnapshot).toHaveBeenCalledTimes(3);
});

it('restores interrupted partial output from a finished summary without loading an archive', async () => {
  const projection = { ...emptyProjection('run_partial'), status: 'interrupted' as const };
  const transport = {
    getSnapshot: vi.fn(async () => ({
      projection,
      seq: 0,
      partialOutputs: { call: { text: 'Saved prefix', next: 2, truncated: false } },
    })),
    getRunSnapshot: vi.fn(async () => runSnapshot()),
  };
  const history = vi.fn(async () => null);
  const view = await readRunView(transport, history, 'run_partial', false);
  expect(view.streams).toMatchObject({
    call: { text: 'Saved prefix', next: 2, broken: false, partial: true },
  });
  expect(history).not.toHaveBeenCalled();
});
