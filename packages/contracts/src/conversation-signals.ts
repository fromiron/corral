import { z } from 'zod';
import { Identifier } from './ids.ts';
import type { SessionTriageView } from './session-continuity.ts';

export const SessionReadState = z.strictObject({
  openedAt: z.iso.datetime().nullable(),
  seenRunId: Identifier.nullable(),
  latestRunId: Identifier.nullable(),
  unread: z.boolean(),
});
export type SessionReadState = z.infer<typeof SessionReadState>;
export interface SessionSidebarState {
  sessionId: string;
  revision: number;
  readState: SessionReadState;
}
export const OpenedSession = z.strictObject({ throughRunId: Identifier.nullable() });
export const MarkSessionUnread = z.strictObject({ throughRunId: Identifier });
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
export const RunCompletionFact = z.strictObject({
  sessionId: Identifier,
  runId: Identifier,
  outcome: z.enum(['succeeded', 'failed']),
});
export type RunCompletionFact = z.infer<typeof RunCompletionFact>;
export const RunCompletionPage = z.strictObject({
  mode: RunNotificationMode,
  cursor: z.string().min(1),
  facts: z.array(RunCompletionFact),
});
export type RunCompletionPage = z.infer<typeof RunCompletionPage>;
