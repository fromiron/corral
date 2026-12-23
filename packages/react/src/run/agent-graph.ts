import { TERMINAL_EXECUTION_STATUSES, TERMINAL_RUN_STATUSES } from '@corral/contracts';
import type { ExecutionView, RunProjection } from '@corral/core';
import { currentAttempts, type NodeRunSummary, taskRunSummary } from './selectors.ts';

export interface RunAgentGraphNode {
  reported?: NonNullable<ExecutionView['reportedAgents']>[number] & { executionId: string };
  id: string;
  label: string;
  executionIds: string[];
  summary: NodeRunSummary;
  lead: boolean;
  /** The advisor a conversation's session setting added: the screen calls it "advisor". */
  sessionAdvisor?: true;
}

export interface RunAgentGraphRelation {
  id: string;
  source: string;
  target: string;
  kind: 'delegate' | 'question' | 'answer' | 'read' | 'input' | 'advice' | 'spawn' | 'message';
  count: number;
  activeCount: number;
  failedCount: number;
  returnedCount?: number;
  executionIds: string[];
  artifactVersionIds: string[];
}

export interface RunAgentGraph {
  nodes: RunAgentGraphNode[];
  relations: RunAgentGraphRelation[];
}

export function consultationFor(projection: RunProjection, execution: ExecutionView) {
  const link = execution.consultation;
  if (!link || execution.purpose !== 'advisor') return null;
  const call = projection.toolCalls[link.toolCallId];
  if (call?.name !== 'ask_advisor' || call.executionId !== execution.parentExecutionId) return null;
  const cancelled = execution.status === 'cancelled' || call.reason === 'tool_cancelled';
  return {
    questionRef: link.questionRef,
    cancelled,
    answerRef:
      !cancelled && call.phase === 'finished' && execution.status === 'succeeded'
        ? (call.resultRef ?? null)
        : null,
    error: call.errorCode ?? call.reason,
  };
}

/** Observed agent relationships across the run; no snapshot paths or artifact bodies. */
export function buildRunAgentGraph(projection: RunProjection | null): RunAgentGraph {
  if (!projection) return { nodes: [], relations: [] };
  const executions = projection.executionOrder.flatMap((id) => projection.executions[id] ?? []);
  const advisor = executions.find((e) => e.purpose === 'advisor');
  const nodeId = (e: ExecutionView) =>
    e.purpose === 'advisor' && advisor ? advisor.taskId : e.taskId;
  const attempts = Map.groupBy(executions, nodeId);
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
  const agent = (executionId: string): string | null => {
    const execution = projection.executions[executionId];
    if (!execution) return null;
    return addNode(nodeId(execution));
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
    returned = false,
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
    if (kind === 'advice')
      relation.returnedCount = (relation.returnedCount ?? 0) + Number(returned);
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
    if (!execution.reportedAgents) continue;
    const participant = (number: number) =>
      number === 0 ? execution.taskId : `acp:${execution.executionId}:${number}`;
    const status = {
      unknown: 'idle',
      idle: 'idle',
      running: 'active',
      waiting: 'waiting_message',
      completed: 'done',
      failed: 'failed',
      cancelled: 'cancelled',
    } as const;
    for (const reported of Object.values(execution.reportedAgents)) {
      const id = participant(reported.agent);
      nodes.set(id, {
        id,
        reported: { ...reported, executionId: execution.executionId },
        label: reported.origin,
        lead: false,
        executionIds: [],
        summary: { status: status[reported.state], previousFailures: 0 },
      });
      add(
        'spawn',
        participant(reported.parent),
        id,
        id,
        reported.state === 'running',
        [],
        [],
        reported.state === 'failed',
      );
    }
    for (const { source, target, count } of Object.values(execution.reportedMessages ?? {})) {
      const sender = participant(source);
      const receiver = participant(target);
      const id = JSON.stringify(['message', sender, receiver]);
      relations.set(id, {
        id,
        source: sender,
        target: receiver,
        kind: 'message',
        count,
        activeCount: 0,
        failedCount: 0,
        executionIds: [],
        artifactVersionIds: [],
      });
    }
  }
  for (const execution of executions) {
    if (
      !execution.parentExecutionId ||
      responders.has(execution.taskId) ||
      (execution.purpose !== 'inspect' && execution.purpose !== 'advisor')
    )
      continue;
    const consult = execution.purpose === 'advisor';
    const link = consult ? consultationFor(projection, execution) : null;
    add(
      consult ? 'advice' : 'delegate',
      agent(execution.parentExecutionId),
      agent(execution.executionId),
      consult ? execution.executionId : execution.taskId,
      current.has(execution.executionId) &&
        !link?.cancelled &&
        !TERMINAL_EXECUTION_STATUSES.has(execution.status),
      [execution.parentExecutionId, execution.executionId],
      [],
      current.has(execution.executionId) &&
        !link?.cancelled &&
        (execution.status === 'failed' || !!link?.error),
      !!link?.answerRef,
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
  return { nodes: [...nodes.values()], relations: [...relations.values()] };
}
