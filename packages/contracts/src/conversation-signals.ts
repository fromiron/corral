import { z } from 'zod';
import { Identifier } from './ids.ts';
import type { SessionTriageView } from './session-continuity.ts';

export const SessionReadState = z.strictObject({
  openedAt: z.iso.datetime().nullable(),
  seenRunId: Identifier.nullable(),
  latestRunId: Identifier.nullable(),
  seenRoundId: Identifier.optional(),
  latestRoundId: Identifier.optional(),
  unread: z.boolean(),
});
export type SessionReadState = z.infer<typeof SessionReadState>;
export type CompletionRef = string | { roundId: string };
export function latestCompletion(state?: SessionReadState): CompletionRef | null {
  return state?.latestRunId ?? (state?.latestRoundId ? { roundId: state.latestRoundId } : null);
}
export function completionKey(ref: CompletionRef) {
  return typeof ref === 'string' ? ref : 'round/' + ref.roundId;
}
export type CollaborationStatus =
  'running' | 'cancelling' | 'cancelled' | 'interrupted' | 'failed' | 'succeeded';
export interface SessionSidebarState {
  sessionId: string;
  revision: number;
  readState: SessionReadState;
  checksFailed?: true;
  collaborationStatus?: CollaborationStatus;
}
const ThroughQuestion = z.strictObject({ throughRoundId: Identifier });
export const OpenedSession = z.union([
  z.strictObject({ throughRunId: Identifier.nullable() }),
  ThroughQuestion,
]);
export const MarkSessionUnread = z.union([
  z.strictObject({ throughRunId: Identifier }),
  ThroughQuestion,
]);
export type SettledSession = SessionTriageView & { undoRevision?: number };
export type UndoneSettle = { revision: number; triage: SessionTriageView | null };
export const RunNotificationMode = z.enum([
  'off',
  'notifications',
  'sound',
  'notifications-and-sound',
]);
export type RunNotificationMode = z.infer<typeof RunNotificationMode>;
export const RunNotificationSettings = z.strictObject({
  mode: RunNotificationMode,
  revision: z.int().nonnegative(),
});
export type RunNotificationSettings = z.infer<typeof RunNotificationSettings>;
export const SetRunNotificationMode = z.strictObject({
  mode: RunNotificationMode,
  expectedRevision: z.int().nonnegative(),
});
export const RunCompletionFact = z.union([
  z.strictObject({
    sessionId: Identifier,
    runId: Identifier,
    destination: z.literal('brief').optional(),
    outcome: z.enum(['succeeded', 'failed']),
  }),
  z.strictObject({
    sessionId: Identifier,
    runId: z.null(),
    roundId: Identifier,
    outcome: z.literal('failed'),
  }),
]);
export type RunCompletionFact = z.infer<typeof RunCompletionFact>;
export const RunCompletionPage = z.strictObject({
  mode: RunNotificationMode,
  cursor: z.string().min(1),
  facts: z.array(RunCompletionFact),
  inAppFacts: z.array(RunCompletionFact).optional(),
});
export type RunCompletionPage = z.infer<typeof RunCompletionPage>;
