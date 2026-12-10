import type { EventPayload } from '@corral/contracts';
import type { RunProjection } from '@corral/core';

export type DefaultPathRecord = EventPayload<'workflow.default_selected'>;
type Reason = DefaultPathRecord['reasonCode'];

const BY_REASON = {
  router_unresolved: 'router',
  join_applied: 'joinApplied',
  join_conflict: 'joinConflict',
  join_seal_unconfirmed: 'joinSeal',
  join_apply_unconfirmed: 'joinApply',
  check_unverified: 'check',
  review_recheck_once: 'reviewRecheck',
  review_unverified: 'reviewUnverified',
  criteria_recheck_once: 'criteriaRecheck',
  criteria_unverified: 'criteriaUnverified',
  required_child_cancelled: 'childCancelled',
  required_task_stopped: 'taskStopped',
} as const satisfies Record<Reason, string>;

export type DefaultPathSentence = (typeof BY_REASON)[Reason] | 'other';

export const isDefaultPathReason = (code: string): code is Reason => Object.hasOwn(BY_REASON, code);

export function defaultPathSentence(reasonCode: string): DefaultPathSentence {
  return isDefaultPathReason(reasonCode) ? BY_REASON[reasonCode] : 'other';
}

export interface DefaultPath {
  eventId: string;
  record: DefaultPathRecord;
  count: number;
}

export function defaultPaths(
  projection: Pick<RunProjection, 'workflowDefaults' | 'status' | 'statusReason'> | null,
): { said: DefaultPath[]; ending: DefaultPath | null } {
  const recorded = Object.entries(projection?.workflowDefaults ?? {});
  const endedOn =
    projection?.status === 'failed'
      ? recorded.findLast(([, record]) => record.reasonCode === projection.statusReason)
      : undefined;
  const said = new Map<string, DefaultPath>();
  for (const [eventId, record] of recorded) {
    if (eventId === endedOn?.[0]) continue;
    const key = `${record.nodeId}\n${record.reasonCode}`;
    said.set(key, { eventId, record, count: (said.get(key)?.count ?? 0) + 1 });
  }
  return {
    said: [...said.values()],
    ending: endedOn ? { eventId: endedOn[0], record: endedOn[1], count: 1 } : null,
  };
}
