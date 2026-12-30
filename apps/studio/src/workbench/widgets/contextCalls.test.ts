import type { EventOf, ModelProfileSnapshot, RunEvent } from '@corral/contracts';
import type { RunProjection } from '@corral/core';
import { expect, it } from 'vitest';
import { contextCalls, lastTurnTools } from './contextCalls.ts';
import { presentContext } from './selectors.ts';

const initial: ModelProfileSnapshot = {
  profile: 'shared',
  provider: 'test',
  modelId: 'initial',
  auth: 'mock',
  contextWindow: 1000,
};
const rebound: ModelProfileSnapshot = {
  ...initial,
  modelId: 'replacement',
  contextWindow: 8000,
};
const call = (executionId: string, modelCallId: string): RunProjection['modelCalls'][string] => ({
  executionId,
  modelCallId,
  profile: 'shared',
  contextSnapshotId: 'ctx',
  configRevision: 0,
  directiveIds: [],
  inputArtifactVersionIds: [],
  finished: true,
  usage: null,
  rawUsage: null,
  certainty: null,
});
function event<T extends RunEvent['type']>(type: T, payload: EventOf<T>['payload']) {
  return { type, payload, recordedAt: '2026-10-20T00:00:00.000Z' } as EventOf<T>;
}
const request = (modelCallId: string) =>
  event('model.request_recorded', {
    modelCallId,
    purpose: 'turn',
    directiveIds: [],
    contextHash: 'a'.repeat(64),
    contextBytes: 1,
    sections: [],
    contextUsage: {
      version: 1,
      coverage: 'request',
      completeness: 'complete',
      method: 'pi-1.3.0-chars4',
      usedTokens: 400,
      parts: [{ category: 'messages', tokens: 400 }],
    },
  });
const payload = (modelCallId: string) =>
  event('model.payload_recorded', {
    modelCallId,
    payloadHash: 'b'.repeat(64),
    payloadBytes: 1,
    contextUsage: {
      version: 1,
      coverage: 'request',
      completeness: 'complete',
      method: 'pi-1.3.0-chars4',
      usedTokens: 400,
      parts: [{ category: 'messages', tokens: 400 }],
    },
  });

it('takes tool definitions from the last main turn, never a compaction, peer or older measurement', () => {
  const sent = payload('first');
  const measured = sent.payload.contextUsage;
  if (!measured) throw new Error('Expected measured payload');
  measured.parts = [
    { category: 'system_tools', tokens: 240 },
    { category: 'mcp_tools', tokens: 100 },
    { category: 'messages', tokens: 60 },
  ];
  const compact = request('compact');
  compact.payload.purpose = 'compaction';
  const read = (next: RunEvent[] = []) =>
    lastTurnTools(
      contextCalls(
        [
          request('first'),
          sent,
          compact,
          payload('compact'),
          request('peer'),
          payload('peer'),
          ...next,
        ],
        {
          first: call('main', 'first'),
          compact: call('main', 'compact'),
          peer: call('other', 'peer'),
          last: call('main', 'last'),
        },
        { shared: { ...initial, auth: 'api_key' } },
        [],
      ),
      'main',
    );
  expect(read()?.tokens).toBe(340);
  expect(read([request('last')])).toBeNull();
  measured.completeness = 'partial';
  measured.parts[0] = { category: 'system_tools', tokens: 240, omission: 'unmeasured_tool' };
  expect(read()).toBeNull();
  measured.parts[0] = { category: 'system_tools', tokens: 240 };
  measured.parts[2] = { category: 'messages', tokens: 60, omission: 'measurement_error' };
  expect(read()).toBeNull();
});

it('compares consecutive complete payloads of the same execution without filling an intervening measurement gap', () => {
  const one = payload('first');
  const two = payload('second');
  two.payload.contextUsage = {
    ...one.payload.contextUsage!,
    usedTokens: 460,
    parts: [
      { category: 'messages', tokens: 300 },
      { category: 'skills', tokens: 160 },
    ],
  };
  const compare = (gap: RunEvent[], profileChanged = false) => {
    const calls = contextCalls(
      [
        request('first'),
        one,
        request('parallel'),
        payload('parallel'),
        ...gap,
        request('second'),
        two,
      ],
      {
        first: call('work', 'first'),
        parallel: call('other', 'parallel'),
        gap: call('work', 'gap'),
        second: { ...call('work', 'second'), configRevision: profileChanged ? 1 : 0 },
      },
      { shared: initial },
      [],
    );
    return presentContext({ calls, compactions: [], selectedExecutionId: 'work' });
  };
  expect(compare([])).toMatchObject({
    tokens: 460,
    percent: 46,
    delta: { tokens: 60, parts: { messages: -100, skills: 160 } },
  });
  expect(compare([request('gap')]).delta).toBeUndefined();
  expect(compare([], true).delta).toBeUndefined();
  const compaction = request('gap');
  compaction.payload.purpose = 'compaction';
  expect(compare([compaction, payload('gap')]).delta).toBeUndefined();
  two.payload.contextUsage.usedTokens = 459;
  expect(compare([]).delta).toBeUndefined();
});
it('CTX-06 binds each request to its activated model snapshot, including inherited prompt patches', () => {
  const events: RunEvent[] = [
    request('call_initial'),
    event('patch.committed', {
      patchId: 'patch_model',
      kind: 'execution_future',
      scope: { purpose: 'main' },
      before: {},
      after: { modelProfile: 'shared', modelSnapshot: rebound },
      controlRevision: 1,
    }),
    event('patch.activated', { patchId: 'patch_model', executionId: 'exec_new' }),
    request('call_new'),
    event('patch.committed', {
      patchId: 'patch_prompt',
      kind: 'execution_future',
      scope: { purpose: 'main' },
      before: {},
      after: { modelProfile: 'shared', prompt: 'Changed instructions' },
      controlRevision: 2,
    }),
    event('patch.activated', { patchId: 'patch_prompt', executionId: 'exec_later' }),
    request('call_later'),
    request('call_still_initial'),
  ];
  const calls = contextCalls(
    events,
    {
      call_initial: call('exec_old', 'call_initial'),
      call_new: call('exec_new', 'call_new'),
      call_later: call('exec_later', 'call_later'),
      call_still_initial: call('exec_old', 'call_still_initial'),
    },
    { shared: initial },
    [],
  );
  expect(calls.map(({ windowTokens, modelLabel }) => ({ windowTokens, modelLabel }))).toEqual([
    { windowTokens: 1000, modelLabel: 'initial' },
    { windowTokens: 8000, modelLabel: 'replacement' },
    { windowTokens: 8000, modelLabel: 'replacement' },
    { windowTokens: 1000, modelLabel: 'initial' },
  ]);
});

it('CTX-06 includes executions before their first request in the unmeasured count', () => {
  const calls = contextCalls(
    [request('call_initial'), payload('call_initial')],
    {
      call_initial: call('exec_old', 'call_initial'),
    },
    { shared: initial },
    [],
  );
  const result = presentContext({
    calls,
    compactions: [],
    selectedExecutionId: null,
    executionIds: ['exec_old', 'exec_waiting'],
  });
  expect(result).toMatchObject({ kind: 'highest', percent: 40, unmeasuredExecutions: 1 });
});

it('CTX-04 does not report a complete window ratio before final payload reconciliation', () => {
  const calls = contextCalls(
    [request('call_initial')],
    {
      call_initial: call('exec_old', 'call_initial'),
    },
    { shared: initial },
    [],
  );
  const result = presentContext({ calls, compactions: [], selectedExecutionId: 'exec_old' });
  expect(result).toMatchObject({
    kind: 'partial',
    tokens: 400,
    percent: null,
    freeTokens: null,
    measurementStage: 'assembled',
  });
});
