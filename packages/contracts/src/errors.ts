import { z } from 'zod';
import { Identifier } from './ids.ts';

export const ErrorCode = z.enum([
  'SCHEMA_INVALID',
  'ARCHIVE_FORMAT_RETIRED',
  'GRAPH_INVALID',
  'CAPABILITY_DENIED',
  'GIT_AUTHOR_REQUIRED',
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
  'POLICY_ERROR',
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
