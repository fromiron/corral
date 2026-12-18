import { TERMINAL_EXECUTION_STATUSES, TERMINAL_RUN_STATUSES } from '@corral/contracts';
import type { RunProjection } from '@corral/core';
import { executionWatching } from './presence.ts';
import { currentAttempts, type NodeRunSummary, taskRunSummary } from './selectors.ts';

export interface RunAgentGraphNode {
  id: string;
  label: string;
  executionIds: string[];
  summary: NodeRunSummary;
  lead: boolean;
  /** An advisor resting between reviews (presence `watching`), not waiting for an answer. */
  watching?: true;
  /** The advisor a conversation's session setting added: the screen calls it "advisor". */
  sessionAdvisor?: true;
}

export interface RunAgentGraphRelation {
  id: string;
  source: string;
  target: string;
  kind: 'delegate' | 'question' | 'answer' | 'read' | 'input' | 'advice';
  count: number;
  activeCount: number;
  /** Delegations whose current attempt failed. */
  failedCount: number;
  executionIds: string[];
  artifactVersionIds: string[];
}

export interface RunAgentGraph {
  nodes: RunAgentGraphNode[];
  relations: RunAgentGraphRelation[];
}

/** Observed agent relationships across the run; no snapshot paths or artifact bodies. */
export function buildRunAgentGraph(projection: RunProjection | null): RunAgentGraph {
  if (!projection) return { nodes: [], relations: [] };
  const executions = projection.executionOrder.flatMap((id) => projection.executions[id] ?? []);
  const attempts = Map.groupBy(executions, (e) => e.taskId);
  const questions = Object.values(projection.questions);
  const responders = new Set(
    questions
      .filter((question) => question.delivery !== 'parent')
      .map((question) => question.taskId),
  );
  const running = !TERMINAL_RUN_STATUSES.has(projection.status);
  const nodes = new Map<string, RunAgentGraphNode>();
  const addNode = (id: string): string | null => {
    if (!nodes.has(id)) {
      const instances = attempts.get(id) ?? [];
      const first = instances[0];
      if (!first) return null;
      nodes.set(id, {
        id,
        label: projection.tasks[id]?.label || first.name,
        executionIds: instances.map((execution) => execution.executionId),
        summary: taskRunSummary(projection, instances),
        ...(executionWatching(instances.at(-1)) ? { watching: true as const } : {}),
        ...(first.purpose === 'advisor' ? { sessionAdvisor: true as const } : {}),
        lead: instances.some(
          (execution) =>
            !execution.parentExecutionId &&
            !responders.has(execution.taskId) &&
            execution.purpose !== 'advisor',
        ),
      });
    }
    return id;
  };
  // An advisor appears only once it has given an advice (execution-monitor.md).
  const advice = Object.values(projection.advice ?? {});
  const advised = new Set(advice.map((value) => value.observerExecutionId));
  const agent = (executionId: string): string | null => {
    const execution = projection.executions[executionId];
    if (!execution || (execution.purpose === 'advisor' && !advised.has(executionId))) return null;
    return addNode(execution.taskId);
  };
  for (const execution of executions) agent(execution.executionId);
  const relations = new Map<string, RunAgentGraphRelation>();
  const counted = new Map<string, Set<string>>();
  const active = new Map<string, Set<string>>();
  const failing = new Map<string, Set<string>>();
  const add = (
    kind: RunAgentGraphRelation['kind'],
    source: string | null,
    target: string | null,
    recordId: string,
    inProgress: boolean,
    executionIds: string[],
    artifactVersionIds: string[] = [],
    failed = false,
  ) => {
    if (!source || !target) return;
    const id = JSON.stringify([kind, source, target]);
    const relation = relations.get(id) ?? {
      id,
      source,
      target,
      kind,
      count: 0,
      activeCount: 0,
      failedCount: 0,
      executionIds: [],
      artifactVersionIds: [],
    };
    const records = counted.get(id) ?? new Set<string>();
    records.add(recordId);
    counted.set(id, records);
    const progressing = active.get(id) ?? new Set<string>();
    if (running && inProgress) progressing.add(recordId);
    active.set(id, progressing);
    const failures = failing.get(id) ?? new Set<string>();
    if (failed) failures.add(recordId);
    failing.set(id, failures);
    relation.count = records.size;
    relation.activeCount = progressing.size;
    relation.failedCount = failures.size;
    relation.executionIds = [
      ...new Set([
        ...relation.executionIds,
        ...executionIds.filter((value) => projection.executions[value]),
      ]),
    ];
    relation.artifactVersionIds = [
      ...new Set([...relation.artifactVersionIds, ...artifactVersionIds]),
    ];
    relations.set(id, relation);
  };
  const current = new Set(
    currentAttempts(projection, executions).map((execution) => execution.executionId),
  );
  for (const execution of executions) {
    if (
      !execution.parentExecutionId ||
      responders.has(execution.taskId) ||
      execution.purpose !== 'inspect'
    )
      continue;
    add(
      'delegate',
      agent(execution.parentExecutionId),
      agent(execution.executionId),
      execution.taskId,
      current.has(execution.executionId) && !TERMINAL_EXECUTION_STATUSES.has(execution.status),
      [execution.parentExecutionId, execution.executionId],
      [],
      current.has(execution.executionId) && execution.status === 'failed',
    );
  }
  for (const question of questions) {
    const source = agent(question.senderExecutionId);
    if (!source) continue;
    const target = agent(question.targetExecutionId);
    add(
      'question',
      source,
      target,
      question.questionId,
      question.status === 'open',
      [
        question.senderExecutionId,
        question.targetExecutionId,
        ...(target === question.taskId ? (attempts.get(target) ?? []) : []).map(
          (execution) => execution.executionId,
        ),
      ],
      question.artifactRefs,
    );
    if (question.answer)
      add(
        'answer',
        agent(question.answer.responderExecutionId),
        source,
        question.questionId,
        false,
        [question.answer.responderExecutionId, question.senderExecutionId],
        question.answer.evidenceRefs,
      );
  }
  // A delivery is in progress while the receiver still works with it: the model call that
  // included it has not finished, or the execution that read it has not ended.
  const delivery = (
    kind: 'read' | 'input',
    executionId: string,
    versionId: string,
    inProgress: boolean,
  ) => {
    const artifact = projection.artifacts[versionId];
    if (!artifact) return;
    add(
      kind,
      agent(artifact.authorExecutionId),
      agent(executionId),
      versionId,
      inProgress,
      [artifact.authorExecutionId, executionId],
      [versionId],
    );
  };
  for (const [executionId, versions] of Object.entries(projection.artifactReads))
    for (const versionId of versions)
      delivery(
        'read',
        executionId,
        versionId,
        !!projection.executions[executionId] &&
          !TERMINAL_EXECUTION_STATUSES.has(
            (projection.executions[executionId] as (typeof executions)[number]).status,
          ),
      );
  for (const call of Object.values(projection.modelCalls))
    for (const versionId of call.inputArtifactVersionIds)
      delivery('input', call.executionId, versionId, !call.finished);
  // An advice has no progress of its own: it was given, and the target decides what to do.
  for (const value of advice)
    add(
      'advice',
      agent(value.observerExecutionId),
      agent(value.targetExecutionId),
      value.adviceId,
      false,
      [value.observerExecutionId, value.targetExecutionId],
    );
  return { nodes: [...nodes.values()], relations: [...relations.values()] };
}
