import {
  BUILTIN_PLAYBOOKS,
  ImageGenerationProfile,
  LimitReached,
  PatchPayload,
  PlaybookContent,
  RunEvent,
  RunLimits,
  StartRunRequest,
  TaskBrief,
} from '@corral/contracts';
import { FakeClock, runRequest, ScriptedAgentAdapter, SequentialIdFactory } from '@corral/testkit';
import { describe, expect, it } from 'vitest';
import {
  Coordinator,
  InMemoryRunStore,
  InProcessTransport,
  SPEC_HARD_CAPS,
  waitForProjection,
} from '../src/index.ts';

it.each([1, 3, 6])(
  'calls and tokens do not stop a run with %i host model slots',
  async (maxModelConcurrency) => {
    const store = new InMemoryRunStore();
    const coordinator = new Coordinator({
      store,
      clock: new FakeClock(),
      ids: new SequentialIdFactory(),
      agents: new ScriptedAgentAdapter({ turns: 105 }),
      policy: { ...SPEC_HARD_CAPS, maxModelConcurrency },
    });
    const result = coordinator.startRun(runRequest({ commandId: 'start' }));
    expect(result.runId).not.toBeNull();
    // Replies without progress leave a warning; nothing counts calls or tokens against a cap.
    const projection = await waitForProjection(
      new InProcessTransport(coordinator),
      result.runId!,
      (p) => ['succeeded', 'failed', 'awaiting_user'].includes(p.status),
    );
    expect(projection.status).toBe('succeeded');
    expect(Object.keys(projection.modelCalls)).toHaveLength(105);
    const events = store.readEvents(result.runId!, 0);
    expect(
      events.filter((e) => e.type === 'extension.ui_notified' && e.payload.key === 'no_progress'),
    ).toHaveLength(1);
    expect(events.some((e) => e.type === 'limit.reached')).toBe(false);
    expect(events.some((e) => e.type.startsWith('budget.'))).toBe(false);
    expect('budget' in projection).toBe(false);
    expect('usageLimits' in projection).toBe(false);
  },
);

it('usage is recorded on each model call', async () => {
  const coordinator = new Coordinator({
    clock: new FakeClock(),
    ids: new SequentialIdFactory(),
    agents: new ScriptedAgentAdapter({ turns: 2 }),
  });
  const started = coordinator.startRun(runRequest({ commandId: 'start_usage' }));
  const final = await waitForProjection(new InProcessTransport(coordinator), started.runId!, (p) =>
    ['succeeded', 'failed'].includes(p.status),
  );
  expect(final.status).toBe('succeeded');
  const calls = Object.values(final.modelCalls);
  expect(calls).toHaveLength(2);
  for (const call of calls) {
    expect(call.finished).toBe(true);
    expect(call.usage).not.toBeNull();
  }
});

it('a spawn patch still applies', async () => {
  const coordinator = new Coordinator({
    clock: new FakeClock(),
    ids: new SequentialIdFactory(),
    agents: new ScriptedAgentAdapter({ turns: 3 }),
  });
  const started = coordinator.startRun(runRequest({ commandId: 'start_spawn_patch' }));
  const receipt = await coordinator.submit({
    schemaVersion: '0.1',
    commandId: 'spawn_patch',
    runId: started.runId!,
    type: 'patch',
    expectedControlRevision: 0,
    payload: { kind: 'run_limits', changes: { maxSpawns: 1 } },
  });
  expect(receipt.status).toBe('applied');
  const projection = await waitForProjection(
    new InProcessTransport(coordinator),
    started.runId!,
    (p) => ['succeeded', 'failed'].includes(p.status),
  );
  expect(projection.limits?.maxSpawns).toBe(1);
});

describe('the schemas carry no usage budget', () => {
  const definition = () => runRequest();

  it.each([
    ['maxModelCalls', 40],
    ['maxOutputTokens', 64000],
    ['maxOutputTokensPerCall', 4096],
    ['modelTimeoutMs', 180000],
    ['runDeadlineMs', 3600000],
  ])('run limits refuse %s', (key, value) => {
    expect(RunLimits.safeParse({ ...definition().limits, [key]: value }).success).toBe(false);
    expect(
      StartRunRequest.safeParse({
        ...definition(),
        limits: { ...definition().limits, [key]: value },
      }).success,
    ).toBe(false);
  });

  it('a request refuses an execution policy', () => {
    expect(
      StartRunRequest.safeParse({ ...definition(), executionPolicy: { version: 2 } }).success,
    ).toBe(false);
  });

  it('a run_limits patch takes only spawns', () => {
    expect(PatchPayload.safeParse({ kind: 'run_limits', changes: { maxSpawns: 20 } }).success).toBe(
      true,
    );
    for (const key of ['maxModelCalls', 'maxOutputTokens'])
      expect(PatchPayload.safeParse({ kind: 'run_limits', changes: { [key]: 2 } }).success).toBe(
        false,
      );
  });

  it('a playbook accepts an explicit revision count and refuses usage caps', () => {
    const content = { ...BUILTIN_PLAYBOOKS[0]!, maxContinuations: 2 };
    expect(PlaybookContent.safeParse(content).success).toBe(true);
    for (const key of ['maxWallMs', 'maxModelCalls', 'maxOutputTokens']) {
      expect(PlaybookContent.safeParse({ ...content, [key]: 10 }).success).toBe(false);
    }
  });

  it('an image profile has no call or price cap', () => {
    const profile = {
      profileId: 'images',
      modelProfileId: 'model-a',
      modelId: 'gpt-image-1',
      api: 'openai-images',
      timeoutMs: 60000,
    };
    expect(ImageGenerationProfile.safeParse(profile).success).toBe(true);
    expect(ImageGenerationProfile.safeParse({ ...profile, maxCallsPerRun: 4 }).success).toBe(false);
    expect(ImageGenerationProfile.safeParse({ ...profile, maxCostUsdPerCall: 1 }).success).toBe(
      false,
    );
  });

  it('events have no budget ledger, budget limit or budget stop', () => {
    const envelope = {
      schemaVersion: '0.1',
      eventId: 'event_1',
      runId: 'run_1',
      runSeq: 1,
      recordedAt: '2026-11-08T00:00:00.000Z',
      actor: { kind: 'runtime', id: 'coordinator' },
      causedByEventIds: [],
    };
    expect(
      RunEvent.safeParse({
        ...envelope,
        type: 'budget.reserved',
        payload: {
          reservationId: 'r',
          modelCallId: null,
          scope: 'run',
          amount: { outputTokens: 1, modelCalls: 1 },
        },
      }).success,
    ).toBe(false);
    for (const limitKind of ['model_calls', 'output_tokens', 'deadline'])
      expect(LimitReached.shape.payload.safeParse({ limitKind, used: 1, max: 1 }).success).toBe(
        false,
      );
    expect(
      LimitReached.shape.payload.safeParse({ limitKind: 'spawns', used: 1, max: 1 }).success,
    ).toBe(true);
  });

  it('usage outside model calls is one usage record', () => {
    const envelope = {
      schemaVersion: '0.1',
      eventId: 'event_1',
      runId: 'run_1',
      runSeq: 1,
      recordedAt: '2026-11-08T00:00:00.000Z',
      actor: { kind: 'runtime', id: 'coordinator' },
      causedByEventIds: [],
    };
    expect(
      RunEvent.safeParse({
        ...envelope,
        type: 'usage.recorded',
        payload: {
          usageId: 'image_1',
          kind: 'image',
          profileId: 'model-a',
          inputTokens: null,
          outputTokens: 12,
          costMicros: null,
        },
      }).success,
    ).toBe(true);
  });

  it('a task brief has no unlimited marker', () => {
    expect('usageLimits' in TaskBrief.shape).toBe(false);
  });
});
