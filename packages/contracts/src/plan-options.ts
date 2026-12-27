import { z } from 'zod';
import { Identifier } from './ids.ts';
import { DECISION_LINE_MAX } from './meeting.ts';

export const PlanCriterion = z.strictObject({
  itemId: Identifier,
  text: z.string().trim().min(1).max(DECISION_LINE_MAX),
});
export type PlanCriterion = z.infer<typeof PlanCriterion>;
export const PlanExecutionOptions = z.strictObject({
  proofScenarioId: Identifier.optional(),
  selectedCriterionIds: z.array(Identifier).max(100).optional(),
  editedCriteria: z.array(PlanCriterion).max(100).optional(),
});
export type PlanExecutionOptions = z.infer<typeof PlanExecutionOptions>;
