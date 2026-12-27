import { z } from 'zod';
import { ExecutionContentEvidence } from './events.ts';
import type { EffectiveHarnessSnapshot } from './harness.ts';
import { ContentHash } from './harness.ts';
import { Identifier } from './ids.ts';
import { LspQuery } from './lsp.ts';

export const VerificationOwner = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('manual'), sessionId: Identifier }),
  z.strictObject({
    kind: z.literal('execution'),
    runId: Identifier,
    executionId: Identifier,
    attemptNo: z.int().min(1),
    effectId: Identifier,
  }),
  z.strictObject({
    kind: z.literal('background'),
    runId: Identifier,
    base: z.literal(true).optional(),
  }),
]);
export type VerificationOwner = z.infer<typeof VerificationOwner>;
export const CheckPreparationRefusalReason = z.enum([
  'runtime_unavailable',
  'preparation_inputs_unsupported',
  'preparation_isolation_unsupported',
]);
export type CheckPreparationRefusalReason = z.infer<typeof CheckPreparationRefusalReason>;

export const VerificationReason = z.enum([
  'runtime_unavailable',
  'setup_failed',
  'setup_changed_tree',
  'start_failed',
  'timed_out',
  'signal',
  'target_changed',
  'target_unconfirmed',
  'isolation_unconfirmed',
  'cleanup_unconfirmed',
]);
export type VerificationReason = z.infer<typeof VerificationReason>;
export const CheckComparisonChange = z.enum([
  'newly_failing',
  'fixed',
  'unchanged',
  'only_on_head',
  'not_run',
  'comparison_unavailable',
]);
export const CheckComparisonReason = z.literal('configuration_changed');
export const CheckPlan = z
  .strictObject({
    preparation: z
      .strictObject({
        method: z.literal('pnpm_frozen'),
        inputDigest: ContentHash,
        timeoutMs: z.literal(300000),
      })
      .optional(),
    purpose: z.literal('lsp').optional(),
    query: LspQuery.optional(),
    commandId: Identifier,
    name: z.string().min(1).max(80),
    argv: z.array(z.string()).min(1).max(30),
    timeoutMs: z
      .int()
      .min(1000)
      .max(30 * 60000),
    configRevision: z.int().min(1),
    fingerprint: ContentHash,
    tree: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
    contentReview: ExecutionContentEvidence.optional(),
  })
  .refine(
    (plan) =>
      plan.purpose === 'lsp'
        ? !plan.preparation && plan.query?.serverId === plan.commandId
        : plan.query === undefined,
    'invalid launch purpose',
  );
export type CheckPlan = z.infer<typeof CheckPlan>;
export interface CheckExecution {
  workspaceRef?: import('./workspace-ref.ts').WorkspaceRef;
  targetLease?: string;
  /** Host-selected policy; never supplied by model tool arguments. */
  isolation?: 'linux-bwrap';
  runId: string;
  executionId: string;
  attemptNo: number;
  effectId: string;
  selection: NonNullable<EffectiveHarnessSnapshot['projectTools']>;
  commandId: string;
}
export const VerificationReport = z.strictObject({
  isolation: z.literal('linux-bwrap').optional(),
  reason: VerificationReason.optional(),
  preparation: z
    .strictObject({
      method: Identifier,
      state: z.enum(['running', 'succeeded', 'failed', 'cancelled']).optional(),
      durationMs: z.int().nonnegative().optional(),
      inputDigest: ContentHash,
    })
    .optional(),
  comparisonFingerprint: ContentHash.optional(),
  verificationId: Identifier,
  owner: VerificationOwner,
  sessionId: Identifier,
  commandId: Identifier,
  configRevision: z.int().min(1),
  fingerprint: ContentHash,
  tree: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
  sourceHead: z
    .string()
    .regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)
    .optional(),
  state: z.enum(['queued', 'running', 'completed', 'error', 'cancelled']),
  verdict: z.enum(['pass', 'fail', 'inconclusive', 'not_evaluated']),
  exitCode: z.int().nullable(),
  signal: z.string().nullable(),
  timedOut: z.boolean(),
  cleanupConfirmed: z.boolean(),
  targetUnchanged: z.boolean().nullable().default(null),
  durationMs: z.number().min(0),
  startedAt: z.iso.datetime(),
  endedAt: z.iso.datetime().nullable(),
  output: z.strictObject({
    text: z.string().max(65536),
    bytes: z.int().min(0),
    hash: ContentHash,
    truncated: z.boolean(),
  }),
});
export type PreparationOutput =
  { available: true; text: string; truncated: boolean } | { available: false };
export type VerificationReport = z.infer<typeof VerificationReport>;
