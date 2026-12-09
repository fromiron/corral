import { z } from 'zod';
import { Identifier } from './ids.ts';

export const GitCloneErrorCode = z.enum([
  'GIT_NOT_INSTALLED',
  'GIT_CLONE_AUTH_REQUIRED',
  'GIT_CLONE_REPOSITORY_NOT_FOUND',
  'GIT_CLONE_NETWORK_FAILED',
  'GIT_CLONE_DESTINATION_EXISTS',
  'GIT_CLONE_DESTINATION_UNWRITABLE',
  'GIT_CLONE_CANCELLED',
  'GIT_CLONE_TIMEOUT',
  'GIT_CLONE_FAILED',
]);
export type GitCloneErrorCode = z.infer<typeof GitCloneErrorCode>;
export interface GitCloneFailure {
  code: GitCloneErrorCode;
  detail?: { phase: 'clone' | 'inspect' | 'checkout'; exitCode: number | null; diagnostic: string };
}

export const ErrorCode = z.enum([
  'SCHEMA_INVALID',
  'ARCHIVE_FORMAT_RETIRED',
  'GRAPH_INVALID',
  'CAPABILITY_DENIED',
  'REPOSITORY_TRUST_REQUIRED',
  'MCP_TRUSTED_NATIVE_REQUIRED',
  'GIT_AUTHOR_REQUIRED',
  'PULL_REQUEST_READ_FAILED',
  ...GitCloneErrorCode.options,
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
  recovery: z
    .discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('review_repository_trust') }),
      z.strictObject({
        kind: z.literal('change_harness_policy'),
        policy: z.literal('trusted-native'),
      }),
    ])
    .optional(),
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
