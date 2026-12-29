import { z } from 'zod';
import { WorkOptions } from './commands.ts';
import { ErrorCode } from './errors.ts';
import { PermissionMode } from './harness.ts';
import { Identifier } from './ids.ts';
import { DECISION_LINE_MAX, MeetingAnswerReference } from './meeting.ts';
import { ModelChoice } from './model-choice.ts';
import { PlanExecutionOptions } from './plan-options.ts';
import { SESSION_TITLE_MAX } from './session-continuity.ts';
import { RunStatus, WorkPhase } from './states.ts';

export const MeetingHandoffExecution = WorkOptions.pick({
  choice: true,
  harness: true,
  reviewer: true,
  checkIds: true,
  userApproval: true,
  maxContinuations: true,
}).extend({
  advisor: ModelChoice.pick({ modelProfile: true, reasoning: true }).optional(),
});
export type MeetingHandoffExecution = z.infer<typeof MeetingHandoffExecution>;

const Lineage = {
  automaticChecks: z.literal(true).optional(),
  criteriaItemMap: z
    .array(
      z.strictObject({
        position: z.int().min(1).max(100),
        itemId: Identifier,
        cardId: Identifier.optional(),
        sourceRefs: z.array(MeetingAnswerReference).optional(),
        dissentCardIds: z.array(Identifier).optional(),
      }),
    )
    .max(100)
    .optional(),
  leftOutCriteria: z
    .array(
      z.strictObject({
        itemId: Identifier.optional(),
        text: z.string().min(1).max(DECISION_LINE_MAX),
      }),
    )
    .max(100)
    .optional(),
};
export const MeetingHandoffOrigin = z.strictObject({
  ...Lineage,
  sourceSessionId: Identifier,
  targetSessionId: Identifier,
  commandId: Identifier,
  decisionVersionId: Identifier,
});
export type MeetingHandoffOrigin = z.infer<typeof MeetingHandoffOrigin>;

export const MeetingHandoffStartRequest = z.strictObject({
  commandId: Identifier,
  targetHasDraft: z.boolean(),
});
export type MeetingHandoffStartRequest = z.infer<typeof MeetingHandoffStartRequest>;

export const MeetingRediscussRequest = z.strictObject({
  commandId: Identifier,
  mode: z.enum(['mock', 'live']),
  question: z.string().trim().min(1).max(1000).optional(),
  ask: z
    .strictObject({ participantId: Identifier, question: z.string().trim().min(1).max(1000) })
    .optional(),
});
export type MeetingRediscussRequest = z.infer<typeof MeetingRediscussRequest>;

export const MeetingHandoffRequest = z.strictObject({
  commandId: Identifier,
  decisionVersionId: Identifier,
  target: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('existing'), sessionId: Identifier }),
    z.strictObject({
      kind: z.literal('new'),
      title: z.string().trim().min(1).max(SESSION_TITLE_MAX),
    }),
  ]),
  action: z.enum(['draft', 'start']),
  execution: MeetingHandoffExecution,
  planOptions: PlanExecutionOptions.optional(),
  permissionMode: PermissionMode.optional(),
  mode: z.enum(['mock', 'live']),
  /** The requesting client must check the target's local composer before requesting a start. */
  targetHasDraft: z.boolean(),
});
export type MeetingHandoffRequest = z.infer<typeof MeetingHandoffRequest>;

export const MeetingHandoffReason = z.enum([
  'draft_open',
  'active_run',
  'pending_requests',
  'target_busy',
  'worktree_failed',
  'setup_failed',
  'unconfirmed',
  'cancelling',
  'cancelled',
]);
export type MeetingHandoffReason = z.infer<typeof MeetingHandoffReason>;

export const MeetingHandoffReceipt = z.strictObject({
  ...Lineage,
  commandId: Identifier,
  startCommandId: Identifier,
  sourceSessionId: Identifier,
  decisionVersionId: Identifier,
  targetSessionId: Identifier,
  entryId: Identifier,
  action: z.enum(['draft', 'start']),
  execution: MeetingHandoffExecution,
  planOptions: PlanExecutionOptions.optional(),
  requestId: Identifier.optional(),
  permissionMode: PermissionMode.optional(),
  mode: z.enum(['mock', 'live']),
  brief: z.string().min(1),
  criteria: z.array(z.string()).max(100).optional(),
  state: z.enum(['drafted', 'starting', 'started', 'refused', 'cancelled', 'uncertain']),
  preparingCopy: z.literal(true).optional(),
  detail: z.string().nullable(),
  reason: z.union([MeetingHandoffReason, ErrorCode]).optional(),
  runId: Identifier.nullable(),
  createdAt: z.string(),
  /** Set when that side of the handoff has been deleted; the other session keeps this receipt. */
  sourceDeleted: z.boolean().optional(),
  targetDeleted: z.boolean().optional(),
  sourceTitle: z.string().max(200).optional(),
  targetTitle: z.string().max(200).optional(),
  result: z
    .strictObject({
      runId: Identifier,
      phase: WorkPhase,
      repairCount: z.int().nonnegative(),
      status: RunStatus,
      artifactVersionId: Identifier.nullable(),
    })
    .nullable(),
});
export type MeetingHandoffReceipt = z.infer<typeof MeetingHandoffReceipt>;
