import { Identifier, PlanCriterion, PlanExecutionOptions } from '@corral/contracts';
import { z } from 'zod';

const Input = z.strictObject({
  criteria: z.array(PlanCriterion).max(100),
  options: PlanExecutionOptions,
  registeredScenarioIds: z.array(Identifier).optional(),
});
export type MeetingCriteriaInput = z.infer<typeof Input>;
const conflict = (field: string, reason: string) => ({
  ok: false as const,
  code: 'PLAN_CONFLICT' as const,
  field,
  reason,
});
const distinct = (items: readonly string[]) => new Set(items).size === items.length;
export const MEETING_CRITERIA_MAX = 6;
export const MEETING_CRITERION_MAX = 200;
export function planCriteriaLimit(lines: readonly string[]) {
  const maxCount = MEETING_CRITERIA_MAX,
    maxLength = MEETING_CRITERION_MAX;
  const offendingIndices = lines.flatMap((text, i) =>
    i >= maxCount || text.length > maxLength ? [i] : [],
  );
  return offendingIndices.length
    ? {
        ok: false as const,
        code: 'CRITERIA_LIMIT_EXCEEDED' as const,
        total: lines.length,
        maxCount,
        maxLength,
        offendingIndices,
      }
    : null;
}
export function selectMeetingCriteria(input: MeetingCriteriaInput) {
  const parsed = Input.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    return conflict(issue.path.join('.'), 'invalid_input');
  }
  const { options, criteria } = parsed.data;
  if (
    options.proofScenarioId &&
    !parsed.data.registeredScenarioIds?.includes(options.proofScenarioId)
  )
    return conflict('proofScenarioId', 'unknown_scenario');
  if (!distinct(criteria.map((c) => c.itemId))) return conflict('criteria', 'duplicate_item');
  const source = new Map(criteria.map((c) => [c.itemId, c]));
  const ids = options.selectedCriterionIds ?? criteria.map((c) => c.itemId);
  const edited = new Map((options.editedCriteria ?? []).map((c) => [c.itemId, c]));
  if (!distinct(ids) || ids.some((id) => !source.has(id)))
    return conflict('selectedCriterionIds', 'invalid_selection');
  if (
    edited.size !== (options.editedCriteria ?? []).length ||
    [...edited.keys()].some((id) => !ids.includes(id))
  )
    return conflict('editedCriteria', 'invalid_selection');
  const selected = ids.map((id) => edited.get(id) ?? source.get(id)!);
  const limit = planCriteriaLimit(selected.map((c) => c.text));
  if (limit) return limit;
  if (!selected.length) return conflict('selectedCriterionIds', 'at_least_one_required');
  return {
    ok: true as const,
    selectedCriteria: selected,
    leftOutCriteria: criteria.filter((c) => !ids.includes(c.itemId)),
  };
}

import type { MeetingHandoffOrigin } from '@corral/contracts';

export type CriteriaItemMap = NonNullable<MeetingHandoffOrigin['criteriaItemMap']>;
export function revisedMeetingCriteria(
  previous: CriteriaItemMap,
  before: readonly string[],
  after: readonly string[],
  itemIds?: readonly (string | null)[],
): CriteriaItemMap | null {
  if (itemIds) {
    const claimed = itemIds.filter((id): id is string => id !== null);
    if (
      itemIds.length !== after.length ||
      new Set(claimed).size !== claimed.length ||
      claimed.some((id) => !previous.some((m) => m.itemId === id))
    )
      return null;
    return itemIds.flatMap((id, i) => {
      const item = previous.find((m) => m.itemId === id);
      return item ? [{ ...item, position: i + 1 }] : [];
    });
  }
  if (before.length === after.length && before.every((line, i) => line === after[i]))
    return previous;
  return previous.flatMap((item) => {
    const text = before[item.position - 1];
    if (text === undefined || before.indexOf(text) !== before.lastIndexOf(text)) return [];
    const i = after.indexOf(text);
    return i >= 0 && i === after.lastIndexOf(text) ? [{ ...item, position: i + 1 }] : [];
  });
}
