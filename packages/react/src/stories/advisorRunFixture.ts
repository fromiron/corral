import { type EventOf, RunEvent } from '@corral/contracts';
import type { RunSnapshot } from '@corral/core';
import { applyEvent, emptyProjection, type RunProjection } from '@corral/core';
import { agentConfig, runSnapshot } from '@corral/testkit';
import { sessionStore } from './fixtures.tsx';

export const ADVISOR_RUN = 'run_advisor';
export interface AdvisorRunOptions {
  asked?: boolean;
}

export function advisorSnapshot(): RunSnapshot {
  return runSnapshot({
    main: agentConfig({ name: 'Implementer' }),
    advisor: agentConfig({ name: 'Stored observer' }),
  });
}

type Draft = { [K in RunEvent['type']]: [K, EventOf<K>['payload'], string?] }[RunEvent['type']];

const usage = (outputTokens: number) => ({
  inputTokens: outputTokens * 4,
  outputTokens,
  cachedInputTokens: null,
  reasoningTokens: null,
});

/** The run's events; without `advised`, the advisor has reviewed once and said nothing. */
export function advisorRunEvents(options: AdvisorRunOptions = {}): RunEvent[] {
  const { asked = true } = options;
  const created = (executionId: string, purpose: 'main' | 'advisor'): Draft => [
    'execution.created',
    {
      executionId,
      purpose,
      name: purpose === 'main' ? 'Implementer' : 'Advisor',
      taskId: `task_${executionId}`,
      attemptNo: 1,
      parentExecutionId: purpose === 'advisor' ? 'impl_1' : null,
      depth: purpose === 'advisor' ? 1 : 0,
      modelProfile: 'model-a',
    },
  ];
  const request = (executionId: string, modelCallId: string, tokens: number): Draft[] => [
    [
      'model.request_prepared',
      {
        executionId,
        modelCallId,
        contextSnapshotId: `snapshot_${modelCallId}`,
        profile: 'model-a',
        configRevision: 0,
        directiveIds: [],
        inputArtifactVersionIds: [],
      },
    ],
    [
      'model.finished',
      {
        executionId,
        modelCallId,
        responseRef: null,
        rawUsage: null,
        normalizedUsage: usage(tokens),
        certainty: 'reported',
      },
    ],
  ];
  const drafts: Draft[] = [
    created('impl_1', 'main'),
    [
      'execution.state_changed',
      { executionId: 'impl_1', from: 'queued', to: 'active', activity: 'model', waitingOn: null },
    ],
    [
      'directive.accepted',
      {
        directiveId: 'dir_user_1',
        targetExecutionId: 'impl_1',
        text: 'Keep the comparison to one page.',
        delivery: 'next_request',
        origin: 'user',
      },
      'impl_1',
    ],
    ...request('impl_1', 'call_impl_1', 300),
    ...(asked
      ? ([
          created('advisor_1', 'advisor'),
          [
            'execution.state_changed',
            {
              executionId: 'advisor_1',
              from: 'queued',
              to: 'active',
              activity: 'model',
              waitingOn: null,
            },
          ],
          ...request('advisor_1', 'call_advisor_1', 120),
          [
            'execution.state_changed',
            {
              executionId: 'advisor_1',
              from: 'active',
              to: 'succeeded',
              activity: null,
              waitingOn: null,
            },
          ],
        ] satisfies Draft[])
      : []),
  ];
  return drafts.map(([type, payload, executionId], index) =>
    RunEvent.parse({
      schemaVersion: '0.1',
      eventId: `event_${index + 1}`,
      runId: ADVISOR_RUN,
      runSeq: index + 1,
      recordedAt: new Date(Date.UTC(2026, 10, 13, 0, 0, index + 1)).toISOString(),
      actor:
        type === 'directive.accepted' && payload.origin === 'user'
          ? { kind: 'user', id: 'user' }
          : { kind: 'runtime', id: 'runtime' },
      causedByEventIds: [],
      ...(executionId ? { executionId } : {}),
      type,
      payload,
    }),
  );
}

export function advisorRunProjection(events = advisorRunEvents()): RunProjection {
  return {
    ...events.reduce(applyEvent, emptyProjection(ADVISOR_RUN)),
    status: 'running',
  };
}

/** The run ended: its tasks succeeded, and the advisor with them. */
export function endedRun(projection: RunProjection): RunProjection {
  return {
    ...projection,
    status: 'succeeded',
    endedAt: '2026-11-13T00:01:00.000Z',
    executions: Object.fromEntries(
      Object.entries(projection.executions).map(([id, execution]) => [
        id,
        { ...execution, status: 'succeeded' as const, waitingOn: null, activity: null },
      ]),
    ),
  };
}

export function advisorRunSession(options: AdvisorRunOptions = {}) {
  const events = advisorRunEvents(options);
  return sessionStore({
    runId: ADVISOR_RUN,
    snapshot: advisorSnapshot(),
    events,
    projection: advisorRunProjection(events),
  });
}
