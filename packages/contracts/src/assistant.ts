import { z } from 'zod';
import { PermissionMode } from './harness.ts';
import { Identifier } from './ids.ts';
import { MeetingBotFace, MeetingConfig } from './meeting.ts';
import { MeetingBotDraft } from './meeting-bots.ts';
import { ModelChoice } from './model-choice.ts';

export const ASSISTANT_PROJECT_ID = 'assistant';

export const AssistantDraft = z.strictObject({
  name: z.string().trim().min(1).max(40),
  face: MeetingBotFace,
  model: ModelChoice.optional(),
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
  result: z
    .strictObject({
      changedFiles: z.int().nonnegative().nullable(),
      checks: z.enum(['pass', 'partial', 'fail', 'waiting']).nullable(),
      unapplied: z.boolean().nullable(),
    })
    .optional(),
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
  projects: z.array(z.strictObject({ projectId: Identifier, name: z.string() })),
  bots: z.array(
    z.strictObject({ botId: Identifier, name: z.string(), role: z.string().optional() }),
  ),
});
export type WorkspaceStatusResult = z.infer<typeof WorkspaceStatusResult>;

const words = (max: number) => z.string().trim().min(1).max(max);
const callings = { name: words(40), role: words(40).optional() };

export const ProposeRequest = z
  .strictObject({
    bot: z
      .strictObject({
        ...callings,
        description: words(200).optional(),
        instructions: words(4000),
      })
      .optional(),
    meeting: z
      .strictObject({
        projectId: Identifier,
        title: words(100),
        question: words(20_000),
        participants: z
          .array(
            z
              .strictObject({
                botId: Identifier.optional(),
                name: callings.name.optional(),
                role: callings.role,
                instructions: words(4000).optional(),
              })
              .refine(
                ({ botId, name, instructions }) =>
                  botId ? !name && !instructions : name && instructions,
                'A participant is a saved botId alone, or a name with instructions',
              ),
          )
          .min(1)
          .max(6),
      })
      .optional(),
    work: z
      .strictObject({ projectId: Identifier, title: words(100), request: words(20_000) })
      .optional(),
  })
  .refine(
    ({ bot, meeting, work }) => [bot, meeting, work].filter(Boolean).length === 1,
    'Propose exactly one of bot, meeting or work',
  );
export type ProposeRequest = z.infer<typeof ProposeRequest>;

export const AssistantProposal = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('bot'), draft: MeetingBotDraft }),
  z.strictObject({
    kind: z.literal('meeting'),
    projectId: Identifier,
    title: words(100),
    question: words(20_000),
    meeting: MeetingConfig,
  }),
  z.strictObject({
    kind: z.literal('work'),
    projectId: Identifier,
    title: words(100),
    request: words(20_000),
    choice: ModelChoice,
    workingCopy: z.boolean(),
    permissionMode: PermissionMode.optional(),
  }),
]);
export type AssistantProposal = z.infer<typeof AssistantProposal>;

export const ProposeResult = z.strictObject({
  proposed: AssistantProposal,
  next: z.literal('shown_as_a_card_the_person_may_press'),
});
export type ProposeResult = z.infer<typeof ProposeResult>;

export const AcceptAssistantProposal = z.strictObject({ proposal: AssistantProposal });
export type AcceptAssistantProposal = z.infer<typeof AcceptAssistantProposal>;

export const AssistantProposalView = z.strictObject({
  proposal: AssistantProposal,
  state: z.enum(['open', 'unfinished', 'done']),
  target: z
    .discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('gone') }),
      z.strictObject({
        kind: z.literal('bot'),
        botId: Identifier,
        name: z.string(),
        face: MeetingBotFace,
      }),
      z.strictObject({
        kind: z.literal('conversation'),
        sessionId: Identifier,
        title: z.string(),
        status: WorkState.nullable(),
        runId: Identifier.nullable(),
        answers: z.int().min(0),
        decisions: z.int().min(0),
        said: z.string().nullable(),
      }),
    ])
    .nullable(),
});
export type AssistantProposalView = z.infer<typeof AssistantProposalView>;
