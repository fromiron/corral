import { z } from 'zod';
import { EvidenceAuthority } from './acp-outcomes.ts';
import { RunStatus } from './states.ts';

const count = z.int().nonnegative();

export const ChecksRollup = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('unconfigured') }),
  z.strictObject({ kind: z.literal('not_run'), unconfirmed: count.optional() }),
  z
    .strictObject({
      kind: z.literal('running'),
      unconfirmed: count.optional(),
      completed: count,
      total: z.int().positive(),
    })
    .refine((checks) => checks.completed <= checks.total, 'completed exceeds total'),
  z
    .strictObject({
      kind: z.literal('evaluated'),
      passed: count,
      evaluatedTotal: z.int().positive(),
      unconfiguredSiblings: count,
      unconfirmed: count.optional(),
    })
    .refine((checks) => checks.passed <= checks.evaluatedTotal, 'passed exceeds evaluatedTotal'),
]);
export type ChecksRollup = z.infer<typeof ChecksRollup>;

export const RunVerdictSummary = z.strictObject({
  runStatus: RunStatus,
  retriedBeforeSuccess: z.boolean(),
  unresolvedToolFailures: count,
  changedFilesCount: count.nullable(),
  checks: ChecksRollup,
  usageCompleteness: z.enum(['complete', 'partial_unreported', 'aggregating', 'simulated']),
  evidenceAuthority: EvidenceAuthority,
  nextAction: z.enum([
    'review_changes',
    'inspect_failure',
    'answer_prompt',
    'apply_changes',
    'none',
  ]),
});
export type RunVerdictSummary = z.infer<typeof RunVerdictSummary>;
