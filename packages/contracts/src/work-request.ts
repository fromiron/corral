import { z } from 'zod';
import { WorkOptions } from './commands.ts';
import { GoalAssessment } from './conversation-goal.ts';
import { RunInput } from './definition.ts';
import { Identifier } from './ids.ts';
import { WorkPhase } from './states.ts';

export const TERMINAL_WORK_PHASES = new Set<WorkPhase>([
  'completed',
  'needs_revision',
  'unverified',
  'cancelled',
  'rejected',
  'failed',
]);

export const WorkTarget = z.strictObject({
  runId: Identifier,
  artifactVersionId: Identifier,
  tree: z
    .string()
    .regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)
    .optional(),
});
export type WorkTarget = z.infer<typeof WorkTarget>;

const References = z.array(Identifier).max(128);
export const ReviewDecision = z.strictObject({
  verdict: z.enum(['pass', 'revise', 'inconclusive']),
  summary: z.string().trim().min(1).max(3000),
  evidenceRefs: References,
  findings: z
    .array(
      z.strictObject({
        criterion: z.int().positive(),
        issue: z.string().trim().min(1).max(1000),
        evidenceRefs: References.min(1),
      }),
    )
    .max(32),
});
const SuggestedAnswer = z.string().trim().min(1).max(24000);
export const AnswerReviewDecision = ReviewDecision.extend({
  suggestedAnswer: SuggestedAnswer.optional(),
});
const submitted = ReviewDecision.extend({
  attemptId: Identifier,
  artifactVersionId: Identifier,
  criteriaVersionId: Identifier,
});
export const ReviewSubmission = z.discriminatedUnion('verdict', [
  submitted.extend({
    verdict: z.literal('revise'),
    findings: submitted.shape.findings.min(1),
    evidenceRefs: References.min(1),
  }),
  submitted.extend({ verdict: z.literal('pass'), evidenceRefs: References.min(1) }),
  submitted.extend({ verdict: z.literal('inconclusive') }),
]);
export type ReviewSubmission = z.infer<typeof ReviewSubmission>;

export const WorkReview = z.strictObject({
  operationId: Identifier.optional(),
  attemptId: Identifier,
  target: WorkTarget,
  criteriaVersionId: Identifier,
  modelProfile: Identifier,
  provider: Identifier.optional(),
  modelId: z.string().optional(),
  sameModel: z.boolean().optional(),
  status: z.enum(['running', 'submitted', 'invalid', 'unavailable', 'cancelled']),
  submission: ReviewSubmission.optional(),
  suggestedAnswer: SuggestedAnswer.optional(),
  reason: z.string().optional(),
  inputTokens: z.int().nonnegative().nullable().optional(),
  outputTokens: z.int().nonnegative().nullable().optional(),
});
export type WorkReview = z.infer<typeof WorkReview>;

export const ReviewOnce = z.strictObject({
  operationId: Identifier,
  profileId: Identifier,
  revision: z.int().nonnegative(),
  target: WorkTarget,
  criteriaVersionId: Identifier,
});
export type ReviewOnce = z.infer<typeof ReviewOnce>;

export const WorkCheck = z.strictObject({
  name: z.string().min(1).max(80).optional(),
  runId: Identifier,
  commandId: Identifier,
  verificationId: Identifier.optional(),
  executionId: Identifier.optional(),
  configRevision: z.int().positive().optional(),
  fingerprint: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  tree: WorkTarget.shape.tree,
  verdict: z.enum(['pass', 'fail', 'unverified']),
  advisory: z.enum(['already_failing', 'baseline_unavailable', 'unavailable']).optional(),
  reason: z
    .string()
    .describe(
      'checked_earlier_tree for a clean earlier snapshot, target_changed for a modified check copy or ambiguous legacy record, setup_changed_tree for preparation changes',
    )
    .optional(),
});
export type WorkCheck = z.infer<typeof WorkCheck>;

const WorkControl = z.strictObject({
  commandId: Identifier,
  requestId: Identifier,
  runId: Identifier,
  revision: z.int().nonnegative(),
});
export const WorkCommand = z.union([
  WorkControl.extend({ action: z.enum(['pause', 'resume', 'stop']) }),
  WorkControl.extend({
    action: z.enum(['adopt', 'reject']),
    attemptId: Identifier,
    target: WorkTarget,
  }),
]);
export type WorkCommand = z.infer<typeof WorkCommand>;

export const WorkRequest = z
  .strictObject({
    requestId: Identifier,
    revision: z.int().nonnegative(),
    sessionId: Identifier.optional(),
    commandId: Identifier,
    input: RunInput,
    options: WorkOptions,
    round: z.int().positive(),
    runIds: z.array(Identifier).min(1),
    currentRunId: Identifier,
    phase: WorkPhase,
    paused: z.boolean(),
    resumePhase: WorkPhase.optional(),
    maxContinuations: z.int().min(0).max(20),
    remainingContinuations: z.int().min(0).max(20),
    priorInvestigations: z.int().min(0).max(2).optional(),
    target: WorkTarget.optional(),
    checks: z.array(WorkCheck).optional(),
    reviews: z.array(WorkReview).optional(),
    judgements: z
      .array(
        z.strictObject({
          runId: Identifier,
          verdict: GoalAssessment.shape.verdict,
          modelCallId: Identifier.nullable(),
          inputTokens: z.int().nonnegative().nullable(),
          outputTokens: z.int().nonnegative().nullable(),
        }),
      )
      .optional(),
    failures: z
      .array(
        z.strictObject({
          runId: Identifier,
          condition: z.enum(['checks', 'review', 'goal']),
          digest: z.string().regex(/^[a-f0-9]{64}$/),
          summary: z.string().min(1).max(20000),
        }),
      )
      .optional(),
    approval: z
      .strictObject({
        attemptId: Identifier,
        decision: z.enum(['adopt', 'reject']).optional(),
        commandId: Identifier.optional(),
      })
      .optional(),
    reason: z.string().optional(),
  })
  .refine(
    ({ round, runIds, currentRunId }) => round === runIds.length && currentRunId === runIds.at(-1),
    { path: ['currentRunId'], message: 'The active round must be the most recent run' },
  )
  .refine(
    ({ remainingContinuations, maxContinuations }) => remainingContinuations <= maxContinuations,
    {
      path: ['remainingContinuations'],
      message: 'The remaining count cannot exceed the request limit',
    },
  );
export type WorkRequest = z.infer<typeof WorkRequest>;

export const ReviewHistory = z.strictObject({
  work: WorkRequest,
  criteriaVersionId: Identifier,
  reviews: z.array(WorkReview),
});
export type ReviewHistory = z.infer<typeof ReviewHistory>;
