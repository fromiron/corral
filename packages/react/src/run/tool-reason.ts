import type { ToolBlockedReason, ToolFinishedReason } from '@corral/contracts';

const PERMISSION = [
  'policy_denied',
  'approval_declined',
  'mode_restricted',
  'trust_required',
  'needs_working_copy',
] as const;

export function isPermissionReason(recorded: string): boolean {
  return (PERMISSION as readonly string[]).includes(recorded);
}

const SENTENCES = {
  invalid_arguments: 'arguments',
  tool_refused: 'refused',
  tool_target_changed: 'targetChanged',
  tool_capacity: 'capacity',
  check_capacity: 'checkCapacity',
  tool_cancelled: 'cancelled',
  input_cancelled: 'cancelled',
  tool_timeout: 'timeout',
  input_timeout: 'timeout',
  tool_failed: 'failed',
  input_refused: 'inputRefused',
  input_response_failed: 'inputFailed',
  check_not_started: 'checkNotStarted',
  termination_unconfirmed: 'terminationUnconfirmed',
} as const satisfies Record<
  Exclude<ToolBlockedReason | ToolFinishedReason, (typeof PERMISSION)[number]>,
  string
>;

export type ToolReasonSentence = (typeof SENTENCES)[keyof typeof SENTENCES] | 'other';

export function toolReasonSentence(recorded: string): ToolReasonSentence {
  return Object.hasOwn(SENTENCES, recorded)
    ? SENTENCES[recorded as keyof typeof SENTENCES]
    : 'other';
}
