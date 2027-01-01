import type { RunEvent, RunEvidence } from '@corral/contracts';
import type { TraceCall } from '@corral/react';
import { describe, expect, it } from 'vitest';
import {
  type ApprovalWait,
  actsNext,
  approvalWaits,
  foldQuiet,
  mixTotals,
  recordTurns,
  recoveredCommand,
  timeMix,
  workedSpan,
} from './runRecord.ts';

const call = (
  callId: string,
  kind: TraceCall['kind'],
  startMs: number,
  endMs: number,
  over: Partial<TraceCall> = {},
): TraceCall => ({
  callId,
  executionId: 'e',
  kind,
  name: kind === 'tool' ? 'read' : null,
  status: 'succeeded',
  failed: false,
  startMs,
  endMs,
  durationMs: endMs - startMs,
  eventId: null,
  ...over,
});
const wait = (toolCallId: string, startMs: number, endMs: number | null): ApprovalWait => ({
  kind: 'wait',
  approvalId: `approval_${toolCallId}`,
  toolCallId,
  startMs,
  endMs,
  outcome: endMs === null ? null : 'allowed',
});
const shape = (turns: ReturnType<typeof recordTurns>) =>
  turns.map((turn) => [
    turn.model?.callId ?? null,
    ...turn.rows.map((row) => (row.kind === 'wait' ? `wait:${row.toolCallId}` : row.callId)),
  ]);

describe('the turns of a record', () => {
  it('puts each request with the tools it called, in the order they began', () => {
    const calls = [
      call('ask', 'model', 0, 10),
      call('read', 'tool', 10, 12),
      call('again', 'model', 12, 20),
      call('test', 'tool', 20, 30),
    ];
    expect(shape(recordTurns({ calls }))).toEqual([
      ['ask', 'read'],
      ['again', 'test'],
    ]);
  });

  it('keeps tools recorded before any request', () => {
    expect(shape(recordTurns({ calls: [call('read', 'tool', 5, 6)] }))).toEqual([[null, 'read']]);
  });

  it('puts an approval wait before its own call, also when the call opened before it asked', () => {
    const calls = [
      call('ask', 'model', 0, 10),
      call('edit', 'tool', 30, 31),
      call('test', 'tool', 40, 90),
    ];
    const waits = [wait('edit', 10, 30), wait('test', 41, 80)];
    expect(shape(recordTurns({ calls }, waits))).toEqual([
      ['ask', 'wait:edit', 'edit', 'wait:test', 'test'],
    ]);
  });

  it('takes a request that only hands over its result for an answer', () => {
    const turn = (...names: string[]) => ({
      startMs: 0,
      model: call('ask', 'model', 0, 1),
      rows: names.map((name, at) => call(`${at}`, 'tool', 1, 2, { name })),
    });
    expect(actsNext(turn())).toBe(false);
    expect(actsNext(turn('write_artifact', 'submit_result'))).toBe(false);
    expect(actsNext(turn('write_artifact', 'bash'))).toBe(true);
    expect(actsNext({ ...turn(), rows: [wait('test', 0, null)] })).toBe(true);
  });
});

describe('where the time went', () => {
  const step = {
    calls: [
      call('ask', 'model', 0, 10),
      call('test', 'tool', 10, 50, { failed: true }),
      call('question', 'tool', 50, 60, { name: 'ask_user' }),
    ],
  };

  it('counts each moment once: waiting for a person over the call that waits', () => {
    const parts = timeMix(step, [wait('test', 12, 42)], 60);
    expect(parts.map(({ kind, startMs, endMs }) => [kind, startMs, endMs])).toEqual([
      ['model', 0, 10],
      ['failed', 10, 12],
      ['wait', 12, 42],
      ['failed', 42, 50],
      ['wait', 50, 60],
    ]);
    expect(mixTotals(parts)).toEqual({ model: 10, tool: 10, wait: 40 });
  });

  it('runs an open call and an open wait up to now', () => {
    const open = { calls: [call('test', 'tool', 10, 10, { status: 'running', durationMs: null })] };
    expect(mixTotals(timeMix(open, [wait('test', 15, null)], 40))).toEqual({
      model: 0,
      tool: 5,
      wait: 25,
    });
  });

  it('leaves the wait out of the time a call took', () => {
    const test = call('test', 'tool', 10, 50);
    expect(workedSpan(test, [wait('test', 12, 42), wait('other', 0, 50)], 99)).toEqual({
      startMs: 42,
      endMs: 50,
      durationMs: 10,
    });
    expect(workedSpan(test, [wait('test', 0, 10)], 99)).toEqual({
      startMs: 10,
      endMs: 50,
      durationMs: 40,
    });
  });
});

it('reads how each approval was settled from the record', () => {
  let seq = 0;
  const event = (type: string, ms: number, payload: object) =>
    ({
      eventId: `evt_${++seq}`,
      runSeq: seq,
      type,
      recordedAt: new Date(ms).toISOString(),
      payload,
    }) as unknown as RunEvent;
  const asked = (id: string, ms: number) =>
    event('approval.requested', ms, {
      approvalId: id,
      tool: { executionId: 'e', toolCallId: `call_${id}` },
    });
  const settled = (id: string, ms: number, decision: string, reason?: string) =>
    event('approval.resolved', ms, { approvalId: id, decision, reason });
  const waits = approvalWaits([
    event('run.started', 1000, {}),
    asked('yes', 1100),
    settled('yes', 1600, 'approve'),
    asked('no', 2000),
    settled('no', 2500, 'reject'),
    asked('late', 2600),
    settled('late', 2900, 'reject', 'timeout'),
    asked('open', 3000),
    event('approval.requested', 3100, { approvalId: 'plan' }),
  ]).get('e');
  expect(waits?.map(({ startMs, endMs, outcome }) => [startMs, endMs, outcome])).toEqual([
    [100, 600, 'allowed'],
    [1000, 1500, 'declined'],
    [1600, 1900, 'unanswered'],
    [2000, null, null],
  ]);
});

describe('a command that failed and then passed', () => {
  const evidence = (...runs: [string, number | null][]) =>
    ({
      commands: runs.map(([program, exitCode]) => ({ program, action: 'test', exitCode })),
    }) as unknown as RunEvidence;

  it('names it only when its last run passed after a failure', () => {
    expect(recoveredCommand(evidence(['npm', 1], ['npm', 0]))).toBe('npm test');
    expect(recoveredCommand(evidence(['npm', 0]))).toBeNull();
    expect(recoveredCommand(evidence(['npm', 1], ['pnpm', 0]))).toBeNull();
    expect(recoveredCommand(evidence(['npm', 1], ['npm', 0], ['npm', 1]))).toBeNull();
    expect(recoveredCommand(null)).toBeNull();
  });

  it('does not take a search that found nothing for a failure', () => {
    const found = (exitCode: number, noMatch?: true) => ({ program: 'rg', exitCode, noMatch });
    const searched = { commands: [found(1, true), found(0)] } as unknown as RunEvidence;
    expect(recoveredCommand(searched)).toBeNull();
  });
});

describe('the quiet calls of a record', () => {
  const quiet = (one: TraceCall, asked: boolean) =>
    !one.failed && (one.kind === 'tool' || !(asked && one.callId.startsWith('says')));
  const folded = (calls: TraceCall[], waits: ApprovalWait[] = []) =>
    foldQuiet(recordTurns({ calls }, waits), quiet).map((item) =>
      'calls' in item
        ? { fold: item.calls.map((one) => one.callId) }
        : [
            item.model?.callId ?? null,
            ...item.rows.map((row) => ('callId' in row ? row.callId : 'wait')),
          ],
    );

  it('folds work across wordless requests and stops at words, failures and waits', () => {
    expect(
      folded(
        [
          call('says1', 'model', 0, 1),
          call('read1', 'tool', 1, 2),
          call('m2', 'model', 2, 3),
          call('read2', 'tool', 3, 4),
          call('m3', 'model', 4, 5),
          call('broke', 'tool', 5, 6, { failed: true }),
          call('read3', 'tool', 6, 7),
          call('says2', 'model', 8, 9),
          call('read4', 'tool', 9, 10),
          call('asked', 'tool', 12, 20),
        ],
        [wait('asked', 12, 15)],
      ),
    ).toEqual([
      ['says1'],
      { fold: ['read1', 'm2', 'read2', 'm3'] },
      [null, 'broke', 'read3'],
      ['says2', 'read4', 'wait', 'asked'],
    ]);
  });

  it('leaves a few tools of one request, and a request alone, as their own rows', () => {
    expect(
      folded([call('says', 'model', 0, 1), call('a', 'tool', 1, 2), call('b', 'tool', 2, 3)]),
    ).toEqual([['says', 'a', 'b']]);
    expect(folded([call('m', 'model', 0, 1)])).toEqual([['m']]);
  });
});
