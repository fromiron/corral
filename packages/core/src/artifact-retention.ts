import {
  EXTERNAL_DETAIL_PREFIX,
  type RunEvent,
  TERMINAL_EXECUTION_STATUSES,
  TERMINAL_RUN_STATUSES,
  TIER_B_BODY_PREFIXES,
} from '@corral/contracts';
import { questionsLeftOpen } from './interactions.ts';
import type { RunProjection } from './projection.ts';

export { TIER_B_BODY_PREFIXES };

export function isTierBBody(id: string): boolean {
  return TIER_B_BODY_PREFIXES.some((prefix) => id.startsWith(prefix));
}

export function responseIds(projection: RunProjection): string[] {
  return Object.values(projection.modelCalls).flatMap((call) =>
    call.responseRef ? [call.responseRef] : [],
  );
}

export function isAdviceQuestion(projection: RunProjection, id: string): boolean {
  return (
    id.startsWith('advice_') &&
    Object.values(projection.executions).some(
      (execution) => execution.purpose === 'advisor' && execution.consultation?.questionRef === id,
    )
  );
}

export function canReadArtifactBody(
  projection: RunProjection | null,
  id: string,
  events?: readonly RunEvent[],
): boolean {
  if (!projection || id.startsWith(EXTERNAL_DETAIL_PREFIX)) return false;
  const artifact = projection.artifacts[id];
  if (artifact?.bodyAvailable === false) return false;
  if (TERMINAL_RUN_STATUSES.has(projection.status))
    return (
      (!!artifact && !!projection.output?.artifactVersionIds.includes(id)) ||
      stepResultIds(projection).includes(id) ||
      responseIds(projection).includes(id) ||
      projection.planBodyRefs?.includes(id) ||
      isAdviceQuestion(projection, id) ||
      Object.values(projection.modelCalls).some((call) => call.progressRef === id) ||
      Object.values(projection.toolCalls).some((call) => call.resultRef === id) ||
      openQuestionBodies(events ?? [], projection).includes(id)
    );
  if (!artifact) return true; // Caller validates operational refs (criteria, tool payloads, images).
  if (projection.output?.artifactVersionIds.includes(id)) return true;
  if (
    Object.values(projection.approvals).some(
      (a) =>
        a.status === 'pending' &&
        (a.subjectVersionIds.includes(id) || a.criteriaVersionId === id || a.tool?.bodyRef === id),
    )
  )
    return true;
  if (
    Object.values(projection.modelCalls).some(
      (call) =>
        call.inputArtifactVersionIds.includes(id) &&
        !TERMINAL_EXECUTION_STATUSES.has(
          projection.executions[call.executionId]?.status ?? 'succeeded',
        ),
    )
  )
    return true;
  if (
    Object.entries(projection.artifactReads).some(
      ([executionId, ids]) =>
        ids.includes(id) &&
        !TERMINAL_EXECUTION_STATUSES.has(projection.executions[executionId]?.status ?? 'succeeded'),
    )
  )
    return true;
  return !Object.values(projection.artifacts).some(
    (other) => other.artifactId === artifact.artifactId && other.version > artifact.version,
  );
}

export function openQuestionBodies(
  events: readonly RunEvent[],
  projection: RunProjection,
): string[] {
  return questionsLeftOpen(events, projection).map((event) => event.payload.bodyRef);
}

export function canReleaseArtifactBodies(projection: RunProjection): boolean {
  return (
    TERMINAL_RUN_STATUSES.has(projection.status) &&
    Object.values(projection.executions).every((e) => TERMINAL_EXECUTION_STATUSES.has(e.status)) &&
    Object.values(projection.effects).every((e) => e.status === 'settled')
  );
}

export function stepResultIds(projection: RunProjection): string[] {
  return Object.values(projection.tasks).flatMap((task) =>
    task.status === 'completed' ? task.submittedArtifactVersionIds : [],
  );
}
