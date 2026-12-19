import type {
  ArtifactVersionView,
  ExecutionView,
  ModelCallView,
  QuestionView,
  RunProjection,
} from '@corral/core';
import { describe, expect, it } from 'vitest';
import { buildRunAgentGraph } from '../src/run/agent-graph.ts';
import { projectionWith } from '../src/stories/fixtures.tsx';

function execution(
  executionId: string,
  taskId: string,
  change: Partial<ExecutionView> = {},
): ExecutionView {
  return {
    executionId,
    taskId,
    name: taskId,
    purpose: change.parentExecutionId ? 'inspect' : 'main',
    attemptNo: 1,
    parentExecutionId: null,
    previousExecutionId: null,
    depth: 0,
    modelProfile: 'model-a',
    configRevision: 0,
    criteriaVersionId: null,
    status: 'succeeded',
    activity: null,
    waitingOn: null,
    modelCallIds: [],
    error: null,
    ...change,
  };
}

function projection(
  executions: ExecutionView[],
  change: Partial<RunProjection> = {},
): RunProjection {
  return projectionWith({
    executions: Object.fromEntries(executions.map((value) => [value.executionId, value])),
    executionOrder: executions.map((value) => value.executionId),

    ...change,
  });
}

function artifact(id: string, authorExecutionId: string): ArtifactVersionView {
  return {
    artifactVersionId: id,
    artifactId: 'artifact',
    version: 1,
    parentVersionId: null,
    name: id,
    contract: 'draft',
    contentHash: `hash-${id}`,
    byteLength: 10,
    authorExecutionId,
    modelCallId: null,
    contextSnapshotId: null,
    submitted: true,
    configRevision: 0,
    criteriaVersionId: null,
    inputArtifactVersionIds: [],
    bodyAvailable: false,
  };
}

function modelCall(id: string, executionId: string, inputs: string[]): ModelCallView {
  return {
    modelCallId: id,
    executionId,
    contextSnapshotId: `context_${id}`,
    profile: 'model-a',
    configRevision: 0,
    directiveIds: [],
    inputArtifactVersionIds: inputs,
    finished: true,
    usage: null,
    rawUsage: null,
    certainty: null,
  };
}

function question(id: string, change: Partial<QuestionView> = {}): QuestionView {
  return {
    questionId: id,
    taskId: `answer_${id}`,
    senderExecutionId: 'writer',
    targetExecutionId: 'reply',
    body: 'Private question body',
    artifactRefs: [],
    deadline: '2026-11-07T00:00:00.000Z',
    status: 'open',
    answer: null,
    ...change,
  };
}

const sorted = (values: string[]) => [...values].sort();

describe('run agent relationship graph', () => {
  it('is empty without observations', () => {
    expect(buildRunAgentGraph(null)).toEqual({ nodes: [], relations: [] });
    expect(buildRunAgentGraph(projection([]))).toEqual({ nodes: [], relations: [] });
  });

  it('groups retries by task without merging investigations using the same agent', () => {
    const p = projection([
      execution('root', 'research', { status: 'active' }),
      execution('first', 'write', {
        taskId: 'draft',
        parentExecutionId: 'root',
        status: 'failed',
      }),
      execution('retry', 'write', {
        taskId: 'draft',
        parentExecutionId: 'root',
        previousExecutionId: 'first',
        attemptNo: 2,
        status: 'succeeded',
      }),
      execution('responder', 'respond', { parentExecutionId: 'root', name: 'write' }),
    ]);
    const graph = buildRunAgentGraph(p);
    expect(sorted(graph.nodes.map((node) => node.id))).toEqual(['draft', 'research', 'respond']);
    const writer = graph.nodes.find((node) => node.id === 'draft');
    expect(writer).toMatchObject({
      label: 'write',
      summary: { status: 'done', previousFailures: 1 },
      lead: false,
    });
    expect(sorted(writer?.executionIds ?? [])).toEqual(['first', 'retry']);
    expect(graph.nodes.find((node) => node.id === 'research')?.lead).toBe(true);
    expect(graph.nodes.find((node) => node.id === 'respond')?.executionIds).toEqual(['responder']);
    expect(graph.nodes.filter((n) => n.label === 'write')).toHaveLength(2);
  });

  it('counts each delegation once across attempts, preserving every participating execution', () => {
    const p = projection([
      execution('root', 'research', { status: 'active' }),
      execution('first', 'helper', { taskId: 'work', parentExecutionId: 'root', status: 'failed' }),
      execution('retry', 'helper', {
        taskId: 'work',
        parentExecutionId: 'root',
        previousExecutionId: 'first',
        attemptNo: 2,
        status: 'active',
      }),
      execution('other', 'helper', {
        taskId: 'other',
        parentExecutionId: 'root',
        status: 'cancelled',
      }),
    ]);
    const relations = buildRunAgentGraph(p).relations;
    expect(relations).toHaveLength(2);
    expect(relations[0]).toMatchObject({
      kind: 'delegate',
      source: 'research',
      target: 'work',
      count: 1,
      activeCount: 1,
      artifactVersionIds: [],
    });
    expect(sorted(relations[0]?.executionIds ?? [])).toEqual(['first', 'retry', 'root']);
    expect(relations[1]).toMatchObject({
      kind: 'delegate',
      source: 'research',
      target: 'other',
      count: 1,
      activeCount: 0,
    });
    expect(sorted(relations[1]?.executionIds ?? [])).toEqual(['other', 'root']);
    expect(relations[0]?.id).not.toEqual(relations[1]?.id);
  });

  it('does not fabricate a responder before a target execution is observed', () => {
    const p = projection([execution('writer', 'write', { status: 'waiting_message' })], {
      questions: { q: question('q') },
    });
    const graph = buildRunAgentGraph(p);
    expect(graph.nodes.map((n) => n.id)).toEqual(['write']);
    expect(graph.relations).toEqual([]);
  });

  it('counts questions and answers in opposite directions without counting answer tasks as delegation', () => {
    const p = projection(
      [
        execution('writer', 'write', { status: 'waiting_message' }),
        execution('reply_old', 'respond', {
          taskId: 'respond',
          purpose: 'reply',
          parentExecutionId: 'writer',
          status: 'failed',
        }),
        execution('reply', 'respond', {
          taskId: 'respond',
          purpose: 'reply',
          parentExecutionId: 'writer',
          previousExecutionId: 'reply_old',
          attemptNo: 2,
        }),
      ],
      {
        questions: {
          q1: question('q1', {
            taskId: 'respond',
            status: 'answered',
            answer: { responderExecutionId: 'reply', body: 'Private answer', evidenceRefs: [] },
          }),
          q2: question('q2', { taskId: 'respond' }),
        },
      },
    );
    const relations = buildRunAgentGraph(p).relations;
    expect(relations).toHaveLength(2);
    const asked = relations.find((relation) => relation.kind === 'question');
    const answered = relations.find((relation) => relation.kind === 'answer');
    expect(asked).toMatchObject({ source: 'write', target: 'respond', count: 2, activeCount: 1 });
    expect(answered).toMatchObject({
      source: 'respond',
      target: 'write',
      count: 1,
      activeCount: 0,
    });
    expect(sorted(asked?.executionIds ?? [])).toEqual(['reply', 'reply_old', 'writer']);
    expect(sorted(answered?.executionIds ?? [])).toEqual(['reply', 'writer']);
    expect(new Set(relations.map((relation) => relation.id)).size).toBe(2);
  });

  it('keeps parent-directed questions and the actual parent answer without suppressing its delegation', () => {
    const p = projection(
      [
        execution('parent', 'research', { status: 'active' }),
        execution('child', 'helper', { parentExecutionId: 'parent', status: 'active' }),
      ],
      {
        questions: {
          parent_question: question('parent_question', {
            delivery: 'parent',
            senderExecutionId: 'child',

            targetExecutionId: 'parent',
            taskId: 'research',
            status: 'answered',
            answer: { responderExecutionId: 'parent', body: 'Answer', evidenceRefs: [] },
          }),
        },
      },
    );
    const relations = buildRunAgentGraph(p).relations;
    expect(relations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'delegate',
          source: 'research',
          target: 'helper',
          count: 1,
        }),
        expect.objectContaining({
          kind: 'question',
          source: 'helper',
          target: 'research',
          count: 1,
        }),
        expect.objectContaining({ kind: 'answer', source: 'research', target: 'helper', count: 1 }),
      ]),
    );
    for (const relation of relations)
      expect(sorted(relation.executionIds)).toEqual(['child', 'parent']);
  });

  it('retains a recorded question but does not invent an answer endpoint for a missing execution', () => {
    const p = projection(
      [execution('writer', 'write'), execution('reply', 'respond', { purpose: 'reply' })],
      {
        questions: {
          q: question('q', {
            status: 'answered',
            answer: { responderExecutionId: 'missing', body: 'Answer', evidenceRefs: [] },
          }),
        },
      },
    );
    const graph = buildRunAgentGraph(p);
    expect(sorted(graph.nodes.map((node) => node.id))).toEqual(['respond', 'write']);
    expect(graph.relations).toHaveLength(1);
    expect(graph.relations[0]).toMatchObject({
      kind: 'question',
      source: 'write',
      target: 'respond',
      count: 1,
      activeCount: 0,
      executionIds: ['writer', 'reply'],
    });
  });

  it('deduplicates reads and model inputs separately per pair and artifact version, preserving participants', () => {
    const p = projection(
      [
        execution('author', 'research'),
        execution('reader1', 'write'),
        execution('reader2', 'write'),
      ],
      {
        artifacts: { v1: artifact('v1', 'author'), v2: artifact('v2', 'author') },
        artifactReads: { reader1: ['v1', 'v1', 'v2'], reader2: ['v1'] },
        modelCalls: {
          call1: modelCall('call1', 'reader1', ['v1', 'v1']),
          call2: modelCall('call2', 'reader2', ['v1', 'v2']),
        },
      },
    );
    const relations = buildRunAgentGraph(p).relations;
    expect(relations).toHaveLength(2);
    for (const kind of ['read', 'input'] as const) {
      const relation = relations.find((value) => value.kind === kind);
      expect(relation).toMatchObject({
        source: 'research',
        target: 'write',
        count: 2,
        activeCount: 0,
      });
      expect(sorted(relation?.artifactVersionIds ?? [])).toEqual(['v1', 'v2']);
      expect(sorted(relation?.executionIds ?? [])).toEqual(['author', 'reader1', 'reader2']);
    }
    expect(new Set(relations.map((relation) => relation.id)).size).toBe(2);
  });

  it('keeps a delivery in progress only while its consuming model call or reader is unfinished', () => {
    const changes = {
      artifacts: { v1: artifact('v1', 'author'), v2: artifact('v2', 'author') },
      artifactReads: { reader: ['v1'] },
      modelCalls: { call: { ...modelCall('call', 'consumer', ['v2']), finished: false } },
    };
    const live = projection(
      [
        execution('author', 'research'),
        execution('reader', 'write', { status: 'active' }),
        execution('consumer', 'review', { status: 'active' }),
      ],
      changes,
    );
    const relation = (value: RunProjection, kind: string) =>
      buildRunAgentGraph(value).relations.find((item) => item.kind === kind);
    expect(relation(live, 'read')).toMatchObject({ target: 'write', activeCount: 1 });
    expect(relation(live, 'input')).toMatchObject({ target: 'review', activeCount: 1 });
    const settled = projection(
      [
        execution('author', 'research'),
        execution('reader', 'write'),
        execution('consumer', 'review', { status: 'active' }),
      ],
      { ...changes, modelCalls: { call: modelCall('call', 'consumer', ['v2']) } },
    );
    expect(relation(settled, 'read')).toMatchObject({ activeCount: 0 });
    expect(relation(settled, 'input')).toMatchObject({ activeCount: 0 });
    expect(relation({ ...live, status: 'cancelled' }, 'read')).toMatchObject({ activeCount: 0 });
    expect(relation({ ...live, status: 'cancelled' }, 'input')).toMatchObject({ activeCount: 0 });
  });

  it('marks a delegation failed only while its current attempt failed', () => {
    const failed = projection([
      execution('root', 'research'),
      execution('child1', 'write', { parentExecutionId: 'root', taskId: 'task', status: 'failed' }),
    ]);
    const delegation = (value: RunProjection) =>
      buildRunAgentGraph(value).relations.find((item) => item.kind === 'delegate');
    expect(delegation(failed)).toMatchObject({ failedCount: 1 });
    const retried = projection([
      execution('root', 'research'),
      execution('child1', 'write', { parentExecutionId: 'root', taskId: 'task', status: 'failed' }),
      execution('child2', 'write', {
        parentExecutionId: 'root',
        taskId: 'task',
        attemptNo: 2,
        previousExecutionId: 'child1',
      }),
    ]);
    expect(delegation(retried)).toMatchObject({ failedCount: 0 });
  });

  it('retains reads and inputs between attempts of one task', () => {
    const p = projection(
      [
        execution('earlier', 'write', { status: 'failed' }),
        execution('later', 'write', { previousExecutionId: 'earlier', attemptNo: 2 }),
      ],
      {
        artifacts: { v1: artifact('v1', 'earlier') },
        artifactReads: { later: ['v1'] },
        modelCalls: { call: modelCall('call', 'later', ['v1']) },
      },
    );
    const relations = buildRunAgentGraph(p).relations;
    expect(relations.map((r) => r.kind).sort()).toEqual(['input', 'read']);
    for (const relation of relations) {
      expect(relation).toMatchObject({ source: 'write', target: 'write', count: 1 });
      expect(sorted(relation.executionIds)).toEqual(['earlier', 'later']);
    }
  });

  it('does not infer delivery from artifact creation, success or missing endpoints', () => {
    const p = projection(
      [
        execution('author', 'research'),
        execution('writer', 'write'),
        execution('orphan_child', 'helper', { parentExecutionId: 'missing' }),
      ],
      {
        artifacts: {
          created: artifact('created', 'author'),
          orphan: artifact('orphan', 'missing'),
        },
        artifactReads: { writer: ['orphan', 'missing_artifact'], missing: ['created'] },
        modelCalls: { missing: modelCall('missing', 'missing', ['created']) },
        questions: {
          missing_sender: question('missing_sender', { senderExecutionId: 'missing' }),
          missing_target: question('missing_target', { targetExecutionId: 'missing' }),
        },
      },
    );
    const graph = buildRunAgentGraph(p);
    expect(sorted(graph.nodes.map((node) => node.id))).toEqual(['helper', 'research', 'write']);
    expect(graph.relations).toEqual([]);
  });

  it.each(['succeeded', 'failed', 'cancelled'] as const)(
    'keeps unsettled relation metadata but clears progress when the run is %s',
    (status) => {
      const p = projection(
        [
          execution('root', 'research', { status: 'active' }),
          execution('helper', 'helper', { parentExecutionId: 'root', status: 'active' }),
        ],
        {
          status,
          questions: {
            q: question('q', { senderExecutionId: 'root', targetExecutionId: 'helper' }),
          },
        },
      );
      const relations = buildRunAgentGraph(p).relations;
      expect(relations).toHaveLength(2);
      expect(relations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: 'delegate', count: 1, activeCount: 0 }),
          expect.objectContaining({ kind: 'question', count: 1, activeCount: 0 }),
        ]),
      );
      expect(relations.flatMap((relation) => relation.executionIds)).toContain('root');
    },
  );
});
