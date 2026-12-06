import { z } from 'zod';
import { Identifier } from './ids.ts';

// API-Contract §3. Added in implementation: TARGET_NOT_FOUND (unknown target),
// COMMAND_NOT_SUPPORTED (valid command whose runtime support arrives in a later phase) and
// RUN_ALREADY_ACTIVE (a workspace runs one Run at a time) and
// REVISION_CONFLICT (a Corral save based on an older definition revision, PUT /corrals/:id).
export const ErrorCode = z.enum([
  'SCHEMA_INVALID',
  'GRAPH_INVALID',
  'CAPABILITY_DENIED',
  'STALE_CONTROL_REVISION',
  'IDEMPOTENCY_CONFLICT',
  'COMMAND_NOT_SUPPORTED',
  'TARGET_NOT_FOUND',
  'TARGET_TERMINAL',
  'RUN_ALREADY_ACTIVE',
  'REVISION_CONFLICT',
  'RESOURCE_CAPACITY',
  'CRITERIA_CHANGE_REQUIRES_NEW_RUN',
  'RESTART_NOT_ALLOWED',
  'APPROVAL_STALE',
  'LIMIT_REACHED',
  'STORAGE_UNAVAILABLE',
  'SESSION_INVALID',
  'ORIGIN_REJECTED',
  /** An admission gate failed; the call is refused, never let through. */
  'POLICY_ERROR',
  /** A model request outside a Run failed, or its answer did not fit the contract. */
  'MODEL_UNAVAILABLE',
  'REQUEST_OUTCOME_UNKNOWN',
]);
export type ErrorCode = z.infer<typeof ErrorCode>;

export const CommandError = z.strictObject({
  code: ErrorCode,
  reason: z
    .string()
    .regex(/^[a-z0-9_]{1,64}$/)
    .optional(),
  forkReason: z.enum(['round_start_missing', 'files_unavailable', 'input_unavailable']).optional(),
  message: z.string().min(1),
  /**
   * What holds the working copy, when that is why the effect was refused: another run, a task, a
   * terminal, or another person operation, whose kind `operationKind` carries.
   */
  owner: z
    .strictObject({
      kind: z.enum(['run', 'task', 'terminal', 'operation']),
      id: Identifier,
      sessionId: Identifier,
      state: z.enum(['active', 'uncertain']),
      operationKind: z.string().min(1).max(64).optional(),
    })
    .refine((owner) => (owner.kind === 'operation') === (owner.operationKind !== undefined), {
      message: 'operationKind names an operation holder only',
    })
    .optional(),
});
export type CommandError = z.infer<typeof CommandError>;
