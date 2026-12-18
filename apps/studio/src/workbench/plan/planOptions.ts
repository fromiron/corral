import type { PlanCriterion, PlanExecutionOptions } from '@corral/contracts';

export const selectedIds = (
  criteria: readonly PlanCriterion[],
  options: PlanExecutionOptions,
): readonly string[] => options.selectedCriterionIds ?? criteria.map((c) => c.itemId);

export const criterionText = (criterion: PlanCriterion, options: PlanExecutionOptions) =>
  options.editedCriteria?.find((edit) => edit.itemId === criterion.itemId)?.text ?? criterion.text;

export function withCriterionChosen(
  criteria: readonly PlanCriterion[],
  options: PlanExecutionOptions,
  itemId: string,
  chosen: boolean,
): PlanExecutionOptions {
  const current = new Set(selectedIds(criteria, options));
  if (chosen) current.add(itemId);
  else current.delete(itemId);
  const ids = criteria.map((c) => c.itemId).filter((id) => current.has(id));
  const edits = options.editedCriteria?.filter((edit) => ids.includes(edit.itemId));
  const { editedCriteria: _edits, ...rest } = options;
  return {
    ...rest,
    selectedCriterionIds: ids,
    ...(edits?.length ? { editedCriteria: edits } : {}),
  };
}

export function withCriterionText(
  criteria: readonly PlanCriterion[],
  options: PlanExecutionOptions,
  itemId: string,
  text: string,
): PlanExecutionOptions {
  const source = criteria.find((c) => c.itemId === itemId);
  const others = (options.editedCriteria ?? []).filter((edit) => edit.itemId !== itemId);
  const edits = source && source.text !== text ? [...others, { itemId, text }] : others;
  const ids = selectedIds(criteria, options);
  const { editedCriteria: _edits, ...rest } = options;
  return {
    ...rest,
    selectedCriterionIds: ids.includes(itemId) ? [...ids] : [...ids, itemId],
    ...(edits.length ? { editedCriteria: edits } : {}),
  };
}
