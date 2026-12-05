import type { AdviceSeverity, CorralDefinition } from '@corral/contracts';
import type { RunProjection } from '@corral/core';

export interface CriteriaVersion {
  criteriaVersionId: string;
  lines: string[];
  numbered: boolean;
}

export type CriterionRef =
  | { kind: 'line'; no: number; text: string }
  | { kind: 'general' }
  | { kind: 'unread' }
  | { kind: 'none'; id: string };

export interface BoardIssue {
  reviewVersionId: string;
  round: number | null;
  severity: 'required' | 'advisory';
  reason: string;
  criterionId: string;
  latest: boolean;
}

export interface BoardAdvice {
  adviceId: string;
  observerExecutionId: string;
  targetExecutionId: string;
  severity: AdviceSeverity;
  text: string;
  criterionId: string;
}

export interface HandoffCriteria {
  sourceSessionId: string;
  sourceTitle?: string | undefined;
  sourceDeleted?: boolean | undefined;
  criteria?: readonly string[] | undefined;
}

export interface CriteriaBoard {
  lines: { no: number; text: string; issues: BoardIssue[]; advice: BoardAdvice[] }[];
  outside: BoardIssue[];
  outsideAdvice: BoardAdvice[];
  last: { reviewVersionId: string; verdict: string; round: number | null } | null;
  earlier: number;
  changed: boolean;
  pending: boolean;
  judged: boolean;
  decision: { sourceSessionId: string; title: string; deleted: boolean } | null;
}

const version = (criteriaVersionId: string, lines: readonly string[]): CriteriaVersion => ({
  criteriaVersionId,
  lines: [...lines],
  numbered: lines.every((line) => !line.includes('\n')),
});

const criteriaPatches = (projection: RunProjection) =>
  Object.values(projection.patches).flatMap((patch) => {
    if (patch.kind !== 'criteria') return [];
    const { criteriaVersionId, criteria } = patch.after;
    return typeof criteriaVersionId === 'string' &&
      Array.isArray(criteria) &&
      criteria.every((line) => typeof line === 'string')
      ? [
          {
            before: patch.before.criteriaVersionId,
            active: patch.iterationIds.length + patch.executionIds.length > 0,
            criteriaVersionId,
            criteria: criteria as string[],
          },
        ]
      : [];
  });

const startCriteriaVersionId = (projection: RunProjection): string | null => {
  const first = criteriaPatches(projection)[0];
  if (!first) return projection.currentCriteriaVersionId;
  return typeof first.before === 'string' ? first.before : null;
};

export function criteriaVersions(
  projection: RunProjection | null,
  definition: CorralDefinition | null,
): Map<string, CriteriaVersion> {
  const versions = new Map<string, CriteriaVersion>();
  if (!projection) return versions;
  const startId = startCriteriaVersionId(projection);
  if (startId && definition) versions.set(startId, version(startId, definition.input.criteria));
  for (const patch of criteriaPatches(projection))
    versions.set(patch.criteriaVersionId, version(patch.criteriaVersionId, patch.criteria));
  return versions;
}

export function criterionRef(
  versions: ReadonlyMap<string, CriteriaVersion>,
  criteriaVersionId: string,
  criterionId: string,
): CriterionRef {
  if (criterionId === 'general') return { kind: 'general' };
  if (criterionId === 'review_format') return { kind: 'unread' };
  const read = versions.get(criteriaVersionId);
  const no = /^c([1-9]\d*)$/.exec(criterionId)?.[1];
  const text = read?.numbered && no ? read.lines[Number(no) - 1] : undefined;
  return text === undefined
    ? { kind: 'none', id: criterionId }
    : { kind: 'line', no: Number(no), text };
}

export function criteriaBoard(
  projection: RunProjection | null,
  definition: CorralDefinition | null,
  handoff: HandoffCriteria | null,
): CriteriaBoard | null {
  if (!projection || !definition) return null;
  const versions = criteriaVersions(projection, definition);
  const startId = startCriteriaVersionId(projection);
  const running =
    criteriaPatches(projection).findLast((patch) => patch.active)?.criteriaVersionId ?? startId;
  const current = versions.get(running ?? '');
  if (!current) return null;
  const start = versions.get(startId ?? '');
  const roundOf = (reviewVersionId: string) => {
    const author = projection.artifacts[reviewVersionId]?.authorExecutionId;
    const iterationId = author ? projection.executions[author]?.iterationId : null;
    return iterationId ? (projection.iterations[iterationId]?.no ?? null) : null;
  };
  const lines = current.lines.map((text, index) => ({
    no: index + 1,
    text,
    issues: [] as BoardIssue[],
    advice: [] as BoardAdvice[],
  }));
  const outside: BoardIssue[] = [];
  const reviews = Object.values(projection.reviews);
  const inForce = reviews.filter(
    (review) => review.criteriaVersionId === current.criteriaVersionId,
  );
  const last = inForce.at(-1);
  for (const review of inForce.toReversed()) {
    const round = roundOf(review.reviewVersionId);
    for (const issue of review.issues) {
      const ref = criterionRef(versions, review.criteriaVersionId, issue.criterionId);
      const placed: BoardIssue = {
        reviewVersionId: review.reviewVersionId,
        round,
        severity: issue.severity,
        reason: issue.reason,
        criterionId: issue.criterionId,
        latest: review === last,
      };
      (ref.kind === 'line' ? (lines[ref.no - 1]?.issues ?? outside) : outside).push(placed);
    }
  }
  const outsideAdvice: BoardAdvice[] = [];
  const given = Object.values(projection.advice ?? {}).sort(
    (a, b) => a.acceptedSeq - b.acceptedSeq,
  );
  for (const item of given) {
    if (item.criterion?.criteriaVersionId !== current.criteriaVersionId) continue;
    const directive = item.directiveId ? projection.directives[item.directiveId] : undefined;
    const text = directive ? (directive.status === 'rejected' ? null : directive.text) : item.note;
    if (text === null) continue;
    const ref = criterionRef(versions, current.criteriaVersionId, item.criterion.criterionId);
    const placed: BoardAdvice = {
      adviceId: item.adviceId,
      observerExecutionId: item.observerExecutionId,
      targetExecutionId: item.targetExecutionId,
      severity: item.severity,
      text,
      criterionId: item.criterion.criterionId,
    };
    (ref.kind === 'line' ? (lines[ref.no - 1]?.advice ?? outsideAdvice) : outsideAdvice).push(
      placed,
    );
  }
  const roles = new Map(definition.roles.map((role) => [role.id, role]));
  const same =
    handoff?.criteria &&
    start &&
    handoff.criteria.length === start.lines.length &&
    handoff.criteria.every((line, index) => line === start.lines[index]);
  return {
    lines,
    outside,
    outsideAdvice,
    last: last
      ? {
          reviewVersionId: last.reviewVersionId,
          verdict: last.verdict,
          round: roundOf(last.reviewVersionId),
        }
      : null,
    earlier: reviews.length - inForce.length,
    changed: current.criteriaVersionId !== startId,
    pending: projection.currentCriteriaVersionId !== current.criteriaVersionId,
    judged: definition.nodes.some(
      (node) =>
        (node.type === 'agent' && roles.get(node.roleId)?.outputContract === 'review') ||
        (node.type === 'loop' && node.reviewRecipe !== undefined),
    ),
    decision:
      handoff && same
        ? {
            sourceSessionId: handoff.sourceSessionId,
            title: handoff.sourceTitle ?? '',
            deleted: handoff.sourceDeleted === true,
          }
        : null,
  };
}
