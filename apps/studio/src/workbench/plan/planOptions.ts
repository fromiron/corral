import {
  hasReviewLoop,
  type PlanCriterion,
  type PlanExecutionOptions,
  TEAM_CRITERIA_MAX_COUNT,
  TEAM_LIMITS,
  TEAM_SLOTS,
  type TeamSlot,
} from '@corral/contracts';
import { compilePlanOptions, type PlanCompilerInput } from '@corral/core';

export type PlanCompile = ReturnType<typeof compilePlanOptions>;
export type PlanCompiled = Extract<PlanCompile, { ok: true }>;
export type PlanConflict = Extract<PlanCompile, { code: 'PLAN_CONFLICT' }>;
export type PlanLimit = Extract<PlanCompile, { code: 'CRITERIA_LIMIT_EXCEEDED' }>;

export const SUGGESTABLE = [
  'pattern',
  'includedSlots',
  'slotModels',
  'reviewRounds',
  'finalApproval',
  'breakpoints',
  'outrider',
  'proofScenarioId',
] as const;
export type PlanControl = (typeof SUGGESTABLE)[number] | 'criteria';

export const CRITERIA_MAX = TEAM_CRITERIA_MAX_COUNT;
export const CRITERION_MAX = TEAM_LIMITS.criterion;

export interface PlanSource {
  corralId: string;
  name: string;
  brief: string;
  criteria: readonly PlanCriterion[];
}

export function controlOf(field: string): PlanControl {
  const head = field.split('.')[0] ?? '';
  if (head === 'selectedCriterionIds' || head === 'editedCriteria' || head === 'criteria')
    return 'criteria';
  return (SUGGESTABLE as readonly string[]).includes(head) ? (head as PlanControl) : 'pattern';
}

export function initialPlanOptions(
  criteria: readonly PlanCriterion[],
  suggested: Partial<PlanExecutionOptions> = {},
): PlanExecutionOptions {
  const pattern = suggested.pattern ?? 'write_review';
  return {
    pattern,
    finalApproval: suggested.finalApproval ?? false,
    ...(suggested.reviewRounds !== undefined
      ? { reviewRounds: suggested.reviewRounds }
      : hasReviewLoop(pattern)
        ? { reviewRounds: 2 as const }
        : {}),
    ...(suggested.includedSlots ? { includedSlots: suggested.includedSlots } : {}),
    ...(suggested.slotModels ? { slotModels: suggested.slotModels } : {}),
    ...(suggested.breakpoints ? { breakpoints: suggested.breakpoints } : {}),
    ...(suggested.outrider ? { outrider: suggested.outrider } : {}),
    ...(suggested.proofScenarioId ? { proofScenarioId: suggested.proofScenarioId } : {}),
    ...(suggested.savedCorral ? { savedCorral: suggested.savedCorral } : {}),
    ...(criteria.length > CRITERIA_MAX ? { selectedCriterionIds: [] } : {}),
  };
}

export const includedSlots = (options: PlanExecutionOptions): readonly TeamSlot[] =>
  options.includedSlots ?? TEAM_SLOTS[options.pattern];

export function withPattern(
  options: PlanExecutionOptions,
  pattern: PlanExecutionOptions['pattern'],
): PlanExecutionOptions {
  const {
    includedSlots: _slots,
    slotModels: _models,
    breakpoints: _breakpoints,
    reviewRounds,
    ...rest
  } = options;
  return {
    ...rest,
    pattern,
    ...(hasReviewLoop(pattern) ? { reviewRounds: reviewRounds ?? 2 } : {}),
  };
}

export function withSlots(
  options: PlanExecutionOptions,
  slots: readonly TeamSlot[],
): PlanExecutionOptions {
  const all = TEAM_SLOTS[options.pattern];
  const ordered = all.filter((slot) => slots.includes(slot));
  const { includedSlots: _slots, ...rest } = options;
  return {
    ...rest,
    ...(ordered.length === all.length ? {} : { includedSlots: ordered }),
    ...(options.breakpoints
      ? { breakpoints: options.breakpoints.filter((id) => ordered.includes(id as TeamSlot)) }
      : {}),
  };
}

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

export function compilePlan(
  source: PlanSource,
  options: PlanExecutionOptions,
  extra: Pick<PlanCompilerInput, 'savedDefinition' | 'registeredScenarioIds'>,
): PlanCompile {
  return compilePlanOptions({
    corralId: source.corralId,
    name: source.name,
    brief: source.brief,
    criteria: [...source.criteria],
    options,
    ...(extra.savedDefinition ? { savedDefinition: extra.savedDefinition } : {}),
    ...(extra.registeredScenarioIds ? { registeredScenarioIds: extra.registeredScenarioIds } : {}),
  });
}
