import { z } from 'zod';
import { Identifier } from './ids.ts';
import { TEAM_PATTERNS, TeamPlan } from './team-plan.ts';

const Slot = TeamPlan.shape.roles.element.shape.slot;
export const PlanCriterion = z.strictObject({
  itemId: Identifier,
  text: z.string().trim().min(1).max(4000),
});
export type PlanCriterion = z.infer<typeof PlanCriterion>;
export const PlanExecutionOptions = z.strictObject({
  pattern: z.enum(TEAM_PATTERNS),
  includedSlots: z.array(Slot).optional(),
  slotModels: z.partialRecord(Slot, Identifier).optional(),
  reviewRounds: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
  finalApproval: z.boolean(),
  breakpoints: z.array(Identifier).optional(),
  outrider: z
    .strictObject({
      enabled: z.boolean(),
      modelProfile: Identifier,
      mode: z.enum(['consultation', 'artifact_review', 'required_review']),
    })
    .optional(),
  proofScenarioId: Identifier.optional(),
  selectedCriterionIds: z.array(Identifier).max(100).optional(),
  editedCriteria: z.array(PlanCriterion).max(100).optional(),
  savedCorral: z.strictObject({ corralId: Identifier, revision: z.int().positive() }).optional(),
});
export type PlanExecutionOptions = z.infer<typeof PlanExecutionOptions>;
