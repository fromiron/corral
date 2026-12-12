import type { EventPayload, ExecutionStatus, RunEvent, WaitingOn } from '@corral/contracts';
import { describe, expect, it } from 'vitest';
import { criticalPath, traceTiming } from '../src/run/critical-path.ts';

const origin = Date.parse('2026-01-01T00:00:00.000Z');
const at = (ms: number) => new Date(origin + ms).toISOString();

function history() {
  const events: RunEvent[] = [];
  const record = <Type extends RunEvent['type']>(
    type: Type,
    ms: number,
    payload: EventPayload<Type>,
  ) => {
    const runSeq = events.length + 1;
    events.push({
      schemaVersion: '0.1',
      eventId: `evt_${runSeq}`,
      runId: 'run_critical',
      runSeq,
      recordedAt: at(ms),
      actor: { kind: 'runtime', id: 'fixture' },
      causedByEventIds: [],
      type,
      payload,
    } as RunEvent);
  };
  const create = (
    executionId: string,
    ms: number,
    input: Partial<EventPayload<'execution.created'>> = {},
  ) =>
    record('execution.created', ms, {
      executionId,
      parentExecutionId: null,
      nodeId: executionId,
      taskId: `task_${executionId}`,
      attemptNo: 1,
      depth: 0,
      iterationId: null,
      modelProfile: 'model_a',
      ...input,
    });
  const state = (
    executionId: string,
    from: ExecutionStatus,
    to: ExecutionStatus,
    ms: number,
    waitingOn: WaitingOn | null = null,
  ) => record('execution.state_changed', ms, { executionId, from, to, activity: null, waitingOn });
  const start = (executionId: string, ms: number) => state(executionId, 'queued', 'active', ms);
  const end = (executionId: string, ms: number) =>
    record('execution.settled', ms, {
      executionId,
      outcome: 'succeeded',
      terminationMode: 'normal',
    });
  const publish = (authorExecutionId: string, ms: number) =>
    record('artifact.version_created', ms, {
      artifactId: 'artifact_notes',
      artifactVersionId: 'notes_v1',
      version: 1,
      parentVersionId: null,
      authorExecutionId,
      name: 'Notes',
      contract: 'text',
      contentHash: '0'.repeat(64),
      byteLength: 0,
      modelCallId: null,
      contextSnapshotId: null,
    });
  return { events, record, create, state, start, end, publish };
}

describe('observed critical path', () => {
  it('follows the exact artifact version consumed at start and excludes independent overlap', () => {
    const { events, create, start, end, publish } = history();
    create('unrelated', 0);
    start('unrelated', 0);
    create('producer', 0);
    start('producer', 10);
    publish('producer', 40);
    create('consumer', 60, {
      start: {
        inputs: [
          {
            name: 'notes',
            kind: 'task_output',
            sourceNodeId: 'producer',
            artifactVersionIds: ['notes_v1'],
          },
        ],
        files: null,
      },
    });
    start('consumer', 60);
    end('producer', 75);
    end('consumer', 125);
    end('unrelated', 200);

    expect(criticalPath(events)).toEqual({
      executionIds: ['producer', 'consumer'],
      durationMs: 95,
    });
  });

  it('continues through the longer child at a recorded join and counts no parallel sibling time', () => {
    const { events, create, start, state, end } = history();
    create('parent', 0);
    start('parent', 0);
    create('slow', 20, { parentExecutionId: 'parent' });
    start('slow', 20);
    create('fast', 20, { parentExecutionId: 'parent' });
    start('fast', 20);
    state('parent', 'active', 'waiting_children', 30, {
      kind: 'children',
      targetIds: ['slow', 'fast'],
      since: at(30),
      deadline: null,
      reasonCode: 'awaiting_delegated_tasks',
      required: true,
    });
    end('fast', 70);
    end('slow', 80);
    state('parent', 'waiting_children', 'active', 80);
    end('parent', 110);

    expect(criticalPath(events)).toEqual({
      executionIds: ['parent', 'slow', 'parent'],
      durationMs: 110,
    });
  });

  it('shows only observed forks and confirms joins at resumption, not at a sibling’s finish', () => {
    const { events, create, start, state, end } = history();
    create('parent', 0);
    start('parent', 0);
    create('a', 10, { parentExecutionId: 'parent' });
    create('b', 20, { parentExecutionId: 'parent' });
    create('unrelated', 20);
    state('parent', 'active', 'waiting_children', 30, {
      kind: 'children',
      targetIds: ['a', 'task_b', 'a'],
      since: at(30),
      deadline: null,
      reasonCode: 'awaiting_delegated_tasks',
      required: true,
    });
    end('unrelated', 45);
    end('a', 50);
    end('b', 65);
    const forks = [
      { kind: 'fork', from: 'parent', to: 'a', fromAt: origin + 10, toAt: origin + 10 },
      { kind: 'fork', from: 'parent', to: 'b', fromAt: origin + 20, toAt: origin + 20 },
    ];
    expect(traceTiming(events).edges).toEqual(forks);
    state('parent', 'waiting_children', 'active', 70);
    expect(traceTiming(events).edges).toEqual([
      ...forks,
      {
        kind: 'join',
        from: 'a',
        to: 'parent',
        fromAt: origin + 50,
        toAt: origin + 70,
        resumeSeq: events.at(-1)?.runSeq,
      },
      {
        kind: 'join',
        from: 'b',
        to: 'parent',
        fromAt: origin + 65,
        toAt: origin + 70,
        resumeSeq: events.at(-1)?.runSeq,
      },
    ]);
  });

  it('joins three named results at resume even when the last execution settles afterwards', () => {
    const { events, create, start, state, end, record } = history();
    create('parent', 0);
    start('parent', 0);
    for (const id of ['a', 'b', 'c']) create(id, 10, { parentExecutionId: 'parent' });
    state('parent', 'active', 'waiting_children', 20, {
      kind: 'children',
      targetIds: ['a', 'b', 'c'],
      since: at(20),
      deadline: null,
      reasonCode: 'awaiting_delegated_tasks',
      required: true,
    });
    end('a', 30);
    end('b', 40);
    record('task.submitted', 50, { taskId: 'task_c', artifactVersionIds: ['result_c'] });
    const premature = [...events];
    record('task.completed', 51, { taskId: 'task_c', completionEvidence: 'output accepted' });
    state('parent', 'waiting_children', 'active', 52);
    const resume = events.at(-1) as RunEvent;
    expect(
      traceTiming([...premature, resume]).edges.filter((edge) => edge.kind === 'join'),
    ).toEqual([]);
    const links = traceTiming(events).edges.filter((edge) => edge.kind === 'join');
    expect(links.map((edge) => [edge.from, edge.fromAt, edge.toAt])).toEqual([
      ['a', origin + 30, origin + 52],
      ['b', origin + 40, origin + 52],
      ['c', origin + 51, origin + 52],
    ]);
    end('c', 55);
    expect(traceTiming(events).edges.filter((edge) => edge.kind === 'join')).toEqual(links);
  });

  it('does not claim a join for a missing, foreign, still-running or optional target', () => {
    for (const [targets, required] of [
      [['a', 'missing'], true],
      [['a', 'foreign'], true],
      [['a', 'open'], true],
      [['a'], false],
    ] as const) {
      const { events, create, start, state, end } = history();
      create('parent', 0);
      start('parent', 0);
      create('a', 10, { parentExecutionId: 'parent' });
      create('open', 10, { parentExecutionId: 'parent' });
      create('foreign', 10);
      state('parent', 'active', 'waiting_children', 15, {
        kind: 'children',
        targetIds: [...targets],
        since: at(15),
        deadline: null,
        reasonCode: 'awaiting_delegated_tasks',
        required,
      });
      end('a', 20);
      end('foreign', 20);
      state('parent', 'waiting_children', 'active', 25);
      expect(traceTiming(events).edges.filter((edge) => edge.kind === 'join')).toEqual([]);
    }
  });

  it('omits the path when the prefix contains no timed dependency evidence', () => {
    const { events, create, start, end } = history();
    create('first', 0);
    start('first', 0);
    end('first', 10);
    create('second', 10);
    start('second', 10);
    end('second', 20);
    expect(criticalPath(events)).toBeNull();
  });

  it('connects a recorded retry to its exact previous attempt without counting the gap', () => {
    const { events, record, create, start, end } = history();
    create('original', 0);
    start('original', 0);
    record('execution.settled', 30, {
      executionId: 'original',
      outcome: 'failed',
      terminationMode: 'normal',
    });
    create('retry', 50, { previousExecutionId: 'original', taskId: 'task_original', attemptNo: 2 });
    start('retry', 50);
    end('retry', 100);
    expect(criticalPath(events)).toEqual({
      executionIds: ['original', 'retry'],
      durationMs: 80,
    });
  });

  it('omits an artifact link whose recorded publication is later than its recorded use', () => {
    const { events, record, create, start, end, publish } = history();
    create('producer', 0);
    start('producer', 0);
    end('producer', 30);
    publish('producer', 100);
    create('consumer', 90);
    start('consumer', 90);
    record('artifact.read', 95, {
      requestedRef: 'notes_v1',
      resolvedVersionId: 'notes_v1',
      consumerExecutionId: 'consumer',
    });
    end('consumer', 150);
    expect(criticalPath(events)).toBeNull();
  });

  it('uses model artifact provenance only after the matching request dispatches', () => {
    const { events, record, create, start, end, publish } = history();
    const prepare = (call: string, ms: number) => {
      record('model.request_prepared', ms, {
        executionId: 'consumer',
        modelCallId: call,
        contextSnapshotId: 'context_1',
        profile: 'model_a',
        configRevision: 0,
        directiveIds: [],
        inputArtifactVersionIds: ['notes_v1'],
      });
      record('effect.admitted', ms, {
        effectId: `effect_${call}`,
        kind: 'model_request',
        scope: 'consumer',
        epoch: 1,
        modelCallId: call,
      });
    };
    create('producer', 0);
    start('producer', 0);
    publish('producer', 35);
    end('producer', 40);
    create('consumer', 50);
    start('consumer', 50);
    prepare('cancelled', 60);
    record('effect.settled', 65, { effectId: 'effect_cancelled', outcome: 'cancelled' });
    prepare('dispatched', 70);
    expect(criticalPath(events)).toBeNull();
    record('effect.dispatch_observed', 80, {
      effectId: 'effect_dispatched',
      providerRequestId: null,
    });
    end('consumer', 110);
    expect(criticalPath(events)).toEqual({
      executionIds: ['producer', 'consumer'],
      durationMs: 65,
    });
  });
});
