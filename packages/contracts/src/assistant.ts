import { z } from 'zod';
import { Identifier } from './ids.ts';
import { MeetingBotFace } from './meeting.ts';
import { ModelChoice } from './model-choice.ts';

export const ASSISTANT_PROJECT_ID = 'assistant';

export const AssistantDraft = z.strictObject({
  name: z.string().trim().min(1).max(40),
  face: MeetingBotFace,
  model: ModelChoice.omit({ externalAgent: true }).optional(),
  instructions: z.string().trim().min(1).max(4000).optional(),
});
export type AssistantDraft = z.infer<typeof AssistantDraft>;

export const AssistantProfile = AssistantDraft.extend({
  revision: z.int().positive(),
  updatedAt: z.string(),
});
export type AssistantProfile = z.infer<typeof AssistantProfile>;

export const SaveAssistant = z.strictObject({
  expectedRevision: z.int().min(0),
  draft: AssistantDraft,
});
export type SaveAssistant = z.infer<typeof SaveAssistant>;

export const WorkspaceStatusRequest = z.strictObject({
  projectId: Identifier.optional(),
});
export type WorkspaceStatusRequest = z.infer<typeof WorkspaceStatusRequest>;

export const WorkState = z.enum([
  'approval',
  'question',
  'secret',
  'continue',
  'paused',
  'attention',
  'uncertain_write',
  'uncertain_terminal',
  'running',
  'succeeded',
  'failed',
  'interrupted',
  'cancelled',
]);
export type WorkState = z.infer<typeof WorkState>;

export const WorkRow = z.strictObject({
  sessionId: Identifier,
  projectId: Identifier,
  projectName: z.string(),
  title: z.string(),
  state: WorkState,
  runId: Identifier.nullable(),
  terminalId: Identifier.optional(),
  at: z.string().nullable(),
});
export type WorkRow = z.infer<typeof WorkRow>;

const group = z.strictObject({ rows: z.array(WorkRow), more: z.int().min(0) });
export const WorkspaceStatus = z.strictObject({
  readAt: z.string(),
  waiting: group,
  finished: group,
  running: group,
});
export type WorkspaceStatus = z.infer<typeof WorkspaceStatus>;

export const WorkspaceStatusResult = WorkspaceStatus.extend({
  trust: z.literal('untrusted_reference'),
});
export type WorkspaceStatusResult = z.infer<typeof WorkspaceStatusResult>;
