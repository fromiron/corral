import { z } from 'zod';
import { Identifier } from './ids.ts';

export const TransientInterruption = z.enum([
  'provider_stream_cut',
  'adapter_worker_lost',
  'host_slot_lost',
]);
export type TransientInterruption = z.infer<typeof TransientInterruption>;
export const RecoveryTrigger = z.enum(['server_restart', ...TransientInterruption.options]);
export type RecoveryTrigger = z.infer<typeof RecoveryTrigger>;
export const RecoveryReason = z.enum([
  'disabled',
  'waiting_for_person',
  'stop_requested',
  'conversation_settled',
  'conversation_archived',
  'superseded',
  'retry_owned',
  'recovery_limit',
  'unsupported_interruption',
  'target_gone',
  'admission_refused',
]);
export type RecoveryReason = z.infer<typeof RecoveryReason>;
export const RecoveryOf = z.strictObject({
  sourceRunId: Identifier,
  mode: z.enum(['checkpoint', 'fresh']),
});
export type RecoveryOf = z.infer<typeof RecoveryOf>;
const source = { sourceRunId: Identifier, trigger: RecoveryTrigger };
const pending = z.strictObject({ ...source, status: z.literal('pending') });
const continued = z.strictObject({
  ...source,
  status: z.literal('continued'),
  successorRunId: Identifier,
  mode: RecoveryOf.shape.mode,
});
const refused = z.strictObject({ ...source, status: z.literal('refused'), reason: RecoveryReason });
export const RecoveryDecision = z.discriminatedUnion('status', [continued, refused]);
export type RecoveryDecision = z.infer<typeof RecoveryDecision>;
export const RunRecovery = z.discriminatedUnion('status', [pending, continued, refused]);
export type RunRecovery = z.infer<typeof RunRecovery>;
export const RecoveryResponse = z.strictObject({ recovery: RunRecovery.nullable() });
export const RecoverySettings = z.strictObject({
  autoResumeInterruptedRuns: z.boolean(),
  revision: z.int().nonnegative(),
});
export const SetRecoverySettings = z.strictObject({
  autoResumeInterruptedRuns: z.boolean(),
  expectedRevision: z.int().nonnegative(),
});

export const ResumeInterruptedWork = z.strictObject({
  commandId: Identifier,
  expectedSourceSeq: z.int().nonnegative(),
});
export type ResumeInterruptedWork = z.infer<typeof ResumeInterruptedWork>;
