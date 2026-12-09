import type { ToolBlockedReason, ToolFinishedReason } from '@corral/contracts';

const SENTENCES = {
  policy_denied: 'policy',
  approval_declined: 'declined',
  mode_restricted: 'mode',
  trust_required: 'trust',
  needs_working_copy: 'workingCopy',
  invalid_arguments: 'arguments',
  tool_refused: 'refused',
  tool_target_changed: 'targetChanged',
  tool_capacity: 'capacity',
  check_capacity: 'capacity',
  tool_cancelled: 'cancelled',
  input_cancelled: 'cancelled',
  tool_timeout: 'timeout',
  input_timeout: 'timeout',
  tool_failed: 'failed',
  input_refused: 'inputRefused',
  input_response_failed: 'inputFailed',
  check_not_started: 'checkNotStarted',
  termination_unconfirmed: 'terminationUnconfirmed',
} as const satisfies Record<ToolBlockedReason | ToolFinishedReason, string>;

export type ToolReasonSentence = (typeof SENTENCES)[keyof typeof SENTENCES] | 'other';

export function toolReasonSentence(recorded: string): ToolReasonSentence {
  return Object.hasOwn(SENTENCES, recorded)
    ? SENTENCES[recorded as keyof typeof SENTENCES]
    : 'other';
}
