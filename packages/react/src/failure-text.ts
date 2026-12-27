import type { ErrorCode } from '@corral/contracts';
import { useCallback, useRef } from 'react';
import { useTranslations } from 'use-intl';

const BY_CODE = {
  SCHEMA_INVALID: 'invalid',
  ARCHIVE_FORMAT_RETIRED: 'archiveRetired',
  CAPABILITY_DENIED: 'denied',
  REPOSITORY_TRUST_REQUIRED: 'trust',
  MCP_TRUSTED_NATIVE_REQUIRED: 'mcpPolicy',
  GIT_AUTHOR_REQUIRED: 'gitAuthor',
  PULL_REQUEST_READ_FAILED: 'prRead',
  GIT_NOT_INSTALLED: 'gitMissing',
  CHECK_COMMAND_NOT_FOUND: 'checkCommandNotFound',
  GIT_CLONE_AUTH_REQUIRED: 'cloneAuth',
  GIT_CLONE_REPOSITORY_NOT_FOUND: 'cloneNotFound',
  GIT_CLONE_NETWORK_FAILED: 'cloneNetwork',
  GIT_CLONE_DESTINATION_EXISTS: 'cloneExists',
  GIT_CLONE_DESTINATION_UNWRITABLE: 'cloneUnwritable',
  GIT_CLONE_CANCELLED: 'cloneCancelled',
  GIT_CLONE_TIMEOUT: 'cloneTimeout',
  GIT_CLONE_FAILED: 'cloneFailed',
  STALE_CONTROL_REVISION: 'changed',
  REVISION_CONFLICT: 'changed',
  APPROVAL_STALE: 'changed',
  IDEMPOTENCY_CONFLICT: 'duplicate',
  COMMAND_NOT_SUPPORTED: 'unsupported',
  TARGET_NOT_FOUND: 'notFound',
  TARGET_TERMINAL: 'ended',
  RUN_ALREADY_ACTIVE: 'busy',
  RESOURCE_CAPACITY: 'capacity',
  CRITERIA_CHANGE_REQUIRES_NEW_RUN: 'criteria',
  LIMIT_REACHED: 'limit',
  STORAGE_UNAVAILABLE: 'storage',
  SESSION_INVALID: 'session',
  ORIGIN_REJECTED: 'origin',
  POLICY_ERROR: 'policy',
  MODEL_UNAVAILABLE: 'model',
  REQUEST_OUTCOME_UNKNOWN: 'outcomeUnknown',
  SHARED_CONFIG_READ_ONLY: 'sharedConfig',
  WORKTREE_REQUIRED: 'worktree',
} as const satisfies Record<
  ErrorCode | 'CHECK_COMMAND_NOT_FOUND' | 'SHARED_CONFIG_READ_ONLY' | 'WORKTREE_REQUIRED',
  string
>;

const BY_REASON = {
  gh_missing: 'ghMissing',
  gh_signed_out: 'ghSignedOut',
  read_failed: 'prRead',
  terminal_active: 'terminalActive',
  terminal_cleanup_unconfirmed: 'terminalUnconfirmed',
  server_required: 'serverRequired',
  local_rate_limit: 'rate',
} as const;

const BY_RESULT = {
  not_found: 'notFound',
  revision_conflict: 'changed',
  invalid: 'invalid',
  storage_unavailable: 'storage',
} as const;

export const FAILURE_CODES = Object.keys(BY_CODE) as (keyof typeof BY_CODE)[];
export const FAILURE_REASONS = Object.keys(BY_REASON) as (keyof typeof BY_REASON)[];

export type FailureSentence =
  | (typeof BY_CODE)[keyof typeof BY_CODE]
  | (typeof BY_REASON)[keyof typeof BY_REASON]
  | 'unreachable'
  | 'other';

export function failureSentence(failure: unknown): FailureSentence {
  if (typeof failure !== 'object' || failure === null) return 'other';
  const { code, reason, status, name, error } = failure as Record<string, unknown>;
  if (typeof reason === 'string' && Object.hasOwn(BY_REASON, reason))
    return BY_REASON[reason as keyof typeof BY_REASON];
  if (code === 'LIMIT_REACHED' && status === 429) return 'rate';
  if (typeof code === 'string' && Object.hasOwn(BY_CODE, code))
    return BY_CODE[code as keyof typeof BY_CODE];
  if (typeof error === 'string' && Object.hasOwn(BY_RESULT, error))
    return BY_RESULT[error as keyof typeof BY_RESULT];
  if (status === 429) return 'rate';
  if (status === 0 || status === 502 || status === 503 || status === 504) return 'unreachable';
  if (name === 'ServerUnreachable' || failure instanceof TypeError) return 'unreachable';
  return 'other';
}

export function useFailureText(): (failure: unknown, unnamed?: string) => string {
  const t = useTranslations('Errors');
  const say = useRef(t);
  say.current = t;
  return useCallback((failure, unnamed) => {
    const sentence = failureSentence(failure);
    if (sentence === 'checkCommandNotFound') {
      const command =
        failure instanceof Error
          ? /^Command not found: ([^\\/\r\n]+)$/.exec(failure.message)?.[1]
          : undefined;
      return command ? say.current(sentence, { command }) : say.current('checkCommandMissing');
    }
    return sentence === 'other' && unnamed
      ? unnamed
      : say.current(sentence, { command: 'gh auth login' });
  }, []);
}
