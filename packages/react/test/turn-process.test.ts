import type { RunEvent } from '@corral/contracts';
import { emptyProjection, type RunProjection } from '@corral/core';
import { describe, expect, it } from 'vitest';
import { buildTurnProcess, turnSummary } from '../src/run/turn-process.ts';

// Observed requests and tools compose one process without copying response text.

let seq = 0;
const at = (second: number) => `2026-10-25T00:00:${String(second).padStart(2, '0')}.000Z`;
function event(
  type: string,
  payload: Record<string, unknown>,
  second: number,
  actor: Record<string, unknown> = { kind: 'agent', id: 'lead' },
): RunEvent {
  seq++;
  return {
    type,
    runSeq: seq,
    recordedAt: at(second),
    actor,
    payload:
      type === 'model.request_prepared'
        ? { directiveIds: [], inputArtifactVersionIds: [], profile: 'model-a', ...payload }
        : payload,
  } as unknown as RunEvent;
}

function projection(status: RunProjection['status'], executions: [string, string, string][]) {
  const p = emptyProjection('run_turn');
  p.status = status;
  p.executionOrder = executions.map(([id]) => id);
  p.executions = Object.fromEntries(
    executions.map(([executionId, name, state]) => [
      executionId,
      {
        executionId,
        name,
        purpose: executionId === 'lead' ? 'main' : 'inspect',
        status: state,
        modelCallIds: [],
      },
    ]),
  ) as unknown as RunProjection['executions'];
  return p;
}

describe('buildTurnProcess', () => {
  it('identifies the exact artifact version for a read without replacing unknown targets', () => {
    const p = projection('succeeded', [['lead', 'assistant', 'succeeded']]);
    const version = {
      artifactVersionId: 'artv_original',
      artifactId: 'artifact_report',
      version: 2,
      parentVersionId: null,
      name: 'Security report',
      contract: 'text',
      contentHash: 'a'.repeat(64),
      byteLength: 12,
      authorExecutionId: 'lead',
      modelCallId: null,
      contextSnapshotId: null,
      submitted: true,
      configRevision: 1,
      criteriaVersionId: null,
      inputArtifactVersionIds: [],
    } satisfies RunProjection['artifacts'][string];
    p.artifacts.artv_original = version;
    p.artifacts.artv_latest = { ...version, artifactVersionId: 'artv_latest', version: 3 };
    const events = ['artv_original', 'artv_missing'].map((artifactVersionId) =>
      event(
        'tool.requested',
        {
          executionId: 'lead',
          toolCallId: artifactVersionId,
          name: 'read_artifact',
          validatedArgs: { artifactVersionId },
        },
        1,
      ),
    );
    const process = buildTurnProcess(events, p, {}, (id) => id);
    expect(process.rows).toMatchObject([
      {
        kind: 'tool',
        id: 'artv_original',
        name: 'read_artifact',
        target: 'artv_original',
        artifact: { name: 'Security report', version: 2 },
        status: 'requested',
      },
      {
        kind: 'tool',
        id: 'artv_missing',
        name: 'read_artifact',
        target: 'artv_missing',
        status: 'requested',
      },
    ]);
    expect(process.rows[1]).not.toHaveProperty('artifact');
    expect(p.artifacts.artv_original.version).toBe(2);
  });

  it('uses confirmed tool cancellation while preserving a failure before run cancellation', () => {
    const p = projection('cancelled', [['lead', 'assistant', 'cancelled']]);
    const events = ['stopped', 'failed'].flatMap((id) => {
      p.toolCalls[id] = {
        toolCallId: id,
        executionId: 'lead',
        name: 'await_tasks',
        status: 'requested',
        phase: 'failed',
        effectId: id,
        reason: id === 'stopped' ? 'scope cancelled' : 'tool failed',
      };
      p.effects[id] = {
        effectId: id,
        kind: 'tool',
        scope: 'lead',
        epoch: 1,
        dispatched: true,
        modelCallId: null,
        status: 'settled',
        outcome: id === 'stopped' ? 'cancelled' : 'failed',
      };
      return [
        event(
          'tool.requested',
          { executionId: 'lead', toolCallId: id, name: 'await_tasks', validatedArgs: {} },
          1,
        ),
        event(
          'tool.finished',
          { executionId: 'lead', toolCallId: id, error: p.toolCalls[id].reason },
          2,
        ),
      ];
    });
    expect(buildTurnProcess(events, p, {}, (id) => id).rows).toMatchObject([
      { id: 'stopped', status: 'cancelled' },
      { id: 'failed', status: 'failed' },
    ]);
  });

  it('lists request facts and tools with their targets, without reclassifying the answer', () => {
    seq = 0;
    const events = [
      event('run.started', {}, 0),
      event('model.request_prepared', { executionId: 'lead', modelCallId: 'c1' }, 1),
      event(
        'tool.requested',
        {
          executionId: 'lead',
          toolCallId: 't1',
          name: 'read_file',
          validatedArgs: { path: 'src/app.ts' },
        },
        2,
      ),
      event('tool.finished', { executionId: 'lead', toolCallId: 't1', error: null }, 3),
      event('model.request_prepared', { executionId: 'lead', modelCallId: 'c2' }, 4),
      // The Coordinator publishes the final reply; those calls are not process.
      event(
        'tool.requested',
        { executionId: 'lead', toolCallId: 't2', name: 'write_artifact', validatedArgs: {} },
        5,
        { kind: 'runtime', id: 'coordinator' },
      ),
      event('run.state_changed', { to: 'succeeded' }, 9),
    ];
    const streams = {
      c1: { text: 'Let me read the app first.\nThen fix it.', completed: true, broken: false },
      c2: { text: 'The bug is fixed.', completed: true, broken: false },
    };
    const process = buildTurnProcess(
      events,
      projection('succeeded', [['lead', 'assistant', 'succeeded']]),
      streams as never,
      (id) => id,
    );
    expect(process.rows).toMatchObject([
      { kind: 'model', id: 'c1', active: false },
      { kind: 'tool', id: 't1', name: 'read_file', target: 'src/app.ts', status: 'finished' },
      { kind: 'model', id: 'c2', active: false },
    ]);
    expect(JSON.stringify(process.rows)).not.toContain('Let me read');
    expect(JSON.stringify(process.rows)).not.toContain('The bug is fixed');
    expect(process.steps).toBe(1);
    expect(process.running).toBe(false);
    expect(process.startedAt).toBe(at(0));
    expect(process.endedAt).toBe(at(9));
  });

  it('a request stays open only while it can still record what it sent', () => {
    seq = 0;
    const events = [
      event('run.started', {}, 0),
      event('model.request_prepared', { executionId: 'lead', modelCallId: 'c1' }, 1),
      event('model.request_prepared', { executionId: 'lead', modelCallId: 'c2' }, 2),
      event('model.request_prepared', { executionId: 'lead', modelCallId: 'c3' }, 3),
    ];
    const calls = {
      c1: { modelCallId: 'c1', executionId: 'lead', finished: true },
      // A retry replaced c2 without it finishing; only the latest request records a payload.
      c2: { modelCallId: 'c2', executionId: 'lead', finished: false },
      c3: { modelCallId: 'c3', executionId: 'lead', finished: false },
    } as unknown as RunProjection['modelCalls'];
    const running = projection('running', [['lead', 'assistant', 'active']]);
    running.modelCalls = calls;
    running.executions.lead!.modelCallIds = ['c1', 'c2', 'c3'];
    expect(buildTurnProcess(events, running, {}, (id) => id).rows).toMatchObject([
      { kind: 'model', id: 'c1', open: false },
      { kind: 'model', id: 'c2', open: false },
      { kind: 'model', id: 'c3', open: true },
    ]);
    // A cancelled execution sends nothing more, so its unfinished request has ended too.
    const cancelled = projection('cancelled', [['lead', 'assistant', 'cancelled']]);
    cancelled.modelCalls = calls;
    cancelled.executions.lead!.modelCallIds = ['c1', 'c2', 'c3'];
    expect(buildTurnProcess(events, cancelled, {}, (id) => id).rows).toMatchObject([
      { kind: 'model', id: 'c1', open: false },
      { kind: 'model', id: 'c2', open: false },
      { kind: 'model', id: 'c3', open: false },
    ]);
  });

  it('an answer-only turn keeps request metadata, and other agents are one row each', () => {
    seq = 0;
    const answerOnly = buildTurnProcess(
      [
        event('run.started', {}, 0),
        event('model.request_prepared', { executionId: 'lead', modelCallId: 'c1' }, 1),
        event('run.state_changed', { to: 'succeeded' }, 2),
      ],
      projection('succeeded', [['lead', 'assistant', 'succeeded']]),
      { c1: { text: '안녕하세요!', completed: true, broken: false } } as never,
      (id) => id,
    );
    expect(answerOnly.rows).toMatchObject([
      { kind: 'model', id: 'c1', phase: 'unconfirmed', active: false },
    ]);
    expect(JSON.stringify(answerOnly.rows)).not.toContain('안녕하세요');

    seq = 0;
    const team = buildTurnProcess(
      [event('run.started', {}, 0)],
      projection('running', [
        ['lead', 'assistant', 'waiting_children'],
        ['child', 'helper', 'active'],
      ]),
      {} as never,
      (purpose, name) => (name === 'helper' ? 'Helper' : purpose),
    );
    expect(team.rows).toMatchObject([
      { kind: 'agent', id: 'child', label: 'Helper', status: 'active', active: true },
    ]);
    expect(team.running).toBe(true);
    expect(team.endedAt).toBeNull();
    // Without loaded events, the folded header counts the same steps from the projection.
    expect(
      turnSummary(
        projection('running', [
          ['lead', 'a', 'active'],
          ['child', 'helper', 'active'],
        ]),
      ).steps,
    ).toBe(1);
  });

  it('a blocked tool keeps its row with the blocked status', () => {
    seq = 0;
    const process = buildTurnProcess(
      [
        event('model.request_prepared', { executionId: 'lead', modelCallId: 'c1' }, 1),
        event(
          'tool.requested',
          {
            executionId: 'lead',
            toolCallId: 't1',
            name: 'run_command',
            validatedArgs: { command: 'rm -rf build' },
          },
          2,
        ),
        event('tool.blocked', { executionId: 'lead', toolCallId: 't1', reason: 'denied' }, 3),
        event('run.state_changed', { to: 'failed' }, 4),
      ],
      projection('failed', [['lead', 'assistant', 'failed']]),
      {} as never,
      (id) => id,
    );
    expect(process.rows).toMatchObject([
      { kind: 'model', id: 'c1', phase: 'failed', active: false },
      { kind: 'tool', id: 't1', name: 'run_command', target: 'rm -rf build', status: 'blocked' },
    ]);
  });
});
