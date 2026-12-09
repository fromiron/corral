import { z } from 'zod';
import { RunReferences } from './commands.ts';
import { ContentHash } from './harness.ts';
import { Identifier } from './ids.ts';
import { RuntimeFiles } from './runtime-checkpoints.ts';
import { ConversationTurn, SESSION_TITLE_MAX } from './session-continuity.ts';

export const BranchMessageAnchor = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('request'), runId: Identifier }),
  z.strictObject({ kind: z.literal('answer'), runId: Identifier, artifactVersionId: Identifier }),
]);
export type BranchMessageAnchor = z.infer<typeof BranchMessageAnchor>;
const current = z.strictObject({ kind: z.literal('current') });
const checkpoint = z.strictObject({
  kind: z.literal('checkpoint'),
  checkpointId: Identifier,
  manifestHash: ContentHash,
});
export const OpenBranchDraft = z.strictObject({
  commandId: Identifier,
  anchor: BranchMessageAnchor,
  files: z.discriminatedUnion('kind', [current, checkpoint]).optional(),
  title: z.string().trim().min(1).max(SESSION_TITLE_MAX).optional(),
});
export type OpenBranchDraft = z.infer<typeof OpenBranchDraft>;
const point = z.strictObject({
  anchor: BranchMessageAnchor,
  checkpoint: RuntimeFiles.omit({ workspaceRef: true }).nullable(),
});
export const BranchMessagePoints = z.strictObject({
  request: point.nullable(),
  answer: point.nullable(),
});
export type BranchMessagePoints = z.infer<typeof BranchMessagePoints>;
const gitObject = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
const origin = z.union([
  z.strictObject({
    kind: z.literal('current'),
    source: z.literal('none'),
    head: z.null(),
    tree: z.null(),
  }),
  z.strictObject({
    kind: z.literal('current'),
    source: z.enum(['copy', 'direct']),
    head: gitObject,
    tree: gitObject,
  }),
  checkpoint.extend({ source: z.literal('copy'), head: gitObject, tree: gitObject }),
]);
export type BranchDraftFiles = z.infer<typeof origin>;
const inputs = { references: RunReferences, unavailableReferences: RunReferences.optional() };
export const BranchDraftTurn = ConversationTurn.extend({
  artifactVersionId: Identifier.nullable(),
  ...inputs,
});
export type BranchDraftTurn = z.infer<typeof BranchDraftTurn>;
export const ConversationBranchDraft = z.strictObject({
  sessionId: Identifier,
  projectId: Identifier,
  title: z.string().max(SESSION_TITLE_MAX),
  sourceSessionId: Identifier,
  anchor: BranchMessageAnchor,
  inclusive: z.boolean(),
  turns: z.array(BranchDraftTurn),
  composer: z.strictObject({ text: z.string(), ...inputs }).nullable(),
  files: origin,
});
export type ConversationBranchDraft = z.infer<typeof ConversationBranchDraft>;
