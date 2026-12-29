import { z } from 'zod';
import { RunReferences, WorkOptions } from './commands.ts';
import { ErrorCode } from './errors.ts';
import { PermissionMode, PermissionModeSource } from './harness.ts';
import { Identifier } from './ids.ts';

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const ScheduleRule = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('once'), at: z.iso.datetime() }),
  z.strictObject({ kind: z.literal('interval'), everyMs: z.int().min(60_000) }),
  z.strictObject({ kind: z.literal('daily'), time }),
  z.strictObject({
    kind: z.literal('weekly'),
    time,
    weekdays: z
      .array(z.int().min(0).max(6))
      .min(1)
      .max(7)
      .refine((days) => new Set(days).size === days.length),
  }),
]);
export type ScheduleRule = z.infer<typeof ScheduleRule>;

export const ScheduleCondition = z.enum(['always', 'files_changed', 'pull_requests_changed']);
export type ScheduleCondition = z.infer<typeof ScheduleCondition>;

export const ScheduleTarget = z.enum(['worktree', 'direct']);
export type ScheduleTarget = z.infer<typeof ScheduleTarget>;
export const ScheduleDestination = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('new'), target: ScheduleTarget }),
  z.strictObject({ kind: z.literal('existing'), sessionId: Identifier }),
]);
const definition = z.strictObject({
  title: z.string().trim().min(1).max(120),
  projectId: Identifier,
  destination: ScheduleDestination.default({ kind: 'new', target: 'worktree' }),
  timezone: z
    .string()
    .min(1)
    .max(100)
    .refine((zone) => {
      try {
        new Intl.DateTimeFormat('en', { timeZone: zone });
        return true;
      } catch {
        return false;
      }
    }),
  rule: ScheduleRule,
  condition: ScheduleCondition.default('always'),
  request: WorkOptions.omit({ goal: true, startFrom: true, permissionMode: true }).extend({
    brief: z.string().trim().min(1).max(20_000),
    references: RunReferences.optional(),
  }),
});
export const ScheduleDraft = definition.refine(
  ({ rule, timezone }) =>
    (rule.kind !== 'daily' && rule.kind !== 'weekly') || !/^[+\u2212-]/.test(timezone),
  { path: ['timezone'], message: 'Use an IANA time zone for local times.' },
);
export type ScheduleDraft = z.infer<typeof ScheduleDraft>;
export const CreateScheduleRequest = ScheduleDraft.safeExtend({ commandId: Identifier.optional() });
export type CreateScheduleRequest = z.infer<typeof CreateScheduleRequest>;
export const Schedule = definition.extend({
  id: Identifier,
  revision: z.int().positive(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  enabled: z.boolean(),
  nextAt: z.iso.datetime().nullable(),
  deletedAt: z.iso.datetime().nullable(),
});
export type Schedule = z.infer<typeof Schedule>;

export const ScheduleReason = z.enum([
  'missed_window',
  'previous_running',
  'conversation_busy',
  'unchanged',
  'schedule_paused',
  'schedule_edited',
  'schedule_deleted',
  'project_missing',
  'session_missing',
  'session_unavailable',
  'folder_unavailable',
  'condition_unreadable',
  'content_review_required',
  'setup_failed',
  'model_unavailable',
  'admission_refused',
  'host_interrupted',
  'start_failed',
]);
export type ScheduleReason = z.infer<typeof ScheduleReason>;
export const ScheduledRunOrigin = z.strictObject({
  occurrenceId: Identifier,
  scheduleId: Identifier,
  dueAt: z.iso.datetime(),
});
export type ScheduledRunOrigin = z.infer<typeof ScheduledRunOrigin>;
export const ScheduledOccurrence = z.strictObject({
  id: Identifier,
  scheduleId: Identifier,
  revision: z.int().positive(),
  commandId: Identifier,
  manual: z.boolean(),
  dueAt: z.iso.datetime(),
  firedAt: z.iso.datetime(),
  missedThrough: z.iso.datetime().nullable(),
  outcome: z.enum(['started', 'skipped', 'blocked', 'failed_to_start']).nullable(),
  reason: ScheduleReason.nullable(),
  errorCode: ErrorCode.nullable(),
  runId: Identifier.nullable(),
  sessionId: Identifier.nullable(),
  permissionMode: PermissionMode.nullable(),
  permissionModeSource: PermissionModeSource.nullable(),
  target: ScheduleTarget.nullable(),
  basis: z.string().nullable().default(null),
});
export type ScheduledOccurrence = z.infer<typeof ScheduledOccurrence>;
