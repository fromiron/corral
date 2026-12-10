import { z } from 'zod';
import type { RunLimits } from './definition.ts';
import type { CommandError } from './errors.ts';
import { ContentHash, PermissionMode } from './harness.ts';
import { Identifier } from './ids.ts';
import { RunStatus } from './states.ts';

export const SessionSearchRequest = z.strictObject({
  query: z.string().trim().min(1).max(200),
  includeTranscript: z.boolean().default(false),
  includeArchived: z.boolean().default(false),
  projectId: Identifier.optional(),
  offset: z.int().min(0).max(10000).default(0),
});
export type SessionSearchRequest = z.input<typeof SessionSearchRequest>;

export interface NeedsYouItem {
  projectId: string;
  sessionId: string;
  sessionTitle: string;
  kind: 'decision' | 'queued' | 'uncertain_write' | 'uncertain_terminal';
  runId: string | null;
  detail: string | null;
  terminalId?: string;
}

export type SessionSettleReason = 'manual' | 'pr_merged' | 'proof_approved' | 'parent_merged';
export type SessionResurfaceReason =
  | 'manual'
  | 'activity'
  | 'approval'
  | 'question'
  | 'pr_attention'
  | 'failure'
  | 'uncertain_write'
  | 'uncertain_terminal'
  | 'attention';

export interface SessionTriageView {
  settled: boolean;
  reason?: SessionSettleReason;
  settledAt?: string;
  resurfaced?: { reason: SessionResurfaceReason; at: string };
}

export interface ProjectSessionTriage {
  sessionId: string;
  revision: number;
  updatedAt: string;
  triage: SessionTriageView;
}
export interface SessionSearchSource {
  kind: 'session' | 'entry' | 'artifact' | 'response' | 'interaction';
  runId: string | null;
  entryId: string | null;
  artifactVersionId: string | null;
  sequence: number | null;
}
export interface SessionSearchHit extends SessionSearchSource {
  sessionId: string;
  title: string;
  projectId: string;
  excerpt: string;
  /** UTF-16 ranges in the original excerpt, after normalization-aware matching. */
  excerptMatches?: { start: number; end: number }[];
  runNumber?: number;
  /** Exact targets folded into this one run/body match. */
  sources?: SessionSearchSource[];
  archived: boolean;
  branch?: string;
  pullRequest?: { number: number; url: string };
  triage?: SessionTriageView;
}
export interface SessionSearchResult {
  indexVersion: 1;
  scope: 'metadata' | 'private_transcript';
  total: number;
  hits: SessionSearchHit[];
}

const MessageBranchFields = z.strictObject({
  sourceRunId: Identifier,
  artifactVersionId: Identifier.optional(),
  requestStart: z.literal(true).optional(),
  contextOnly: z.boolean().optional(),
});
const validPoint = (point: z.infer<typeof MessageBranchFields>) =>
  Boolean(point.artifactVersionId) !== Boolean(point.requestStart);
export const MessageBranchPoint = MessageBranchFields.refine(
  validPoint,
  'choose a result or the original request',
);
export type MessageBranchPoint = z.infer<typeof MessageBranchPoint>;
export const SESSION_TITLE_MAX = 120;
export const MessageBranchRequest = MessageBranchFields.extend({
  commandId: Identifier,
  expectedHash: ContentHash,
  title: z.string().min(1).max(SESSION_TITLE_MAX).optional(),
}).refine(validPoint, 'choose a result or the original request');
export type MessageBranchRequest = z.infer<typeof MessageBranchRequest>;
export const DelegationOrigin = z.strictObject({
  sourceRunId: Identifier,
  sourceExecutionId: Identifier,
  sourceTaskId: Identifier,
  sourceAttemptNo: z.int().positive(),
});
export type DelegationOrigin = z.infer<typeof DelegationOrigin>;
export const SubSessionRequest = z.strictObject({
  commandId: Identifier,
  title: z.string().min(1).max(SESSION_TITLE_MAX),
  delegationOrigin: DelegationOrigin.optional(),
});
export type SubSessionRequest = z.infer<typeof SubSessionRequest>;

export const CompareLaunchRequest = z.strictObject({
  commandId: Identifier,
  prompt: z.string().trim().min(1).max(20_000),
  modelProfiles: z
    .tuple([Identifier, Identifier])
    .refine(([a, b]) => a !== b, 'choose two different models'),
  mode: z.enum(['mock', 'live']),
  permissionMode: PermissionMode.optional(),
});
export type CompareLaunchRequest = z.infer<typeof CompareLaunchRequest>;

export interface ComparisonOrigin {
  commandId: string;
  side: 0 | 1;
  modelProfile: string;
  promptHash: string;
}

export type CompareLaunchSide = { sessionId: string; modelProfile: string } & (
  | { runId: string; error?: never; entryError?: CommandError }
  | { runId: null; error: CommandError; entryError?: never }
);
export interface CompareLaunchResult {
  sides: [CompareLaunchSide, CompareLaunchSide];
}
export const BranchedFrom = z.strictObject({
  runId: Identifier,
  artifactVersionId: Identifier.nullable(),
  sourceSeq: z.int().positive(),
  kind: z.enum(['checkpoint', 'context_only']),
  checkpointId: Identifier.nullable(),
  manifestHash: ContentHash.nullable(),
  tree: z.string().nullable(),
  contextRef: Identifier.nullable(),
  contextHash: ContentHash.nullable(),
});
export type BranchedFrom = z.infer<typeof BranchedFrom>;

/** a session follow-up continues the conversation through this ended run. */
export const ConversationSource = z.strictObject({ throughRunId: Identifier });
export type ConversationSource = z.infer<typeof ConversationSource>;
/** One earlier request and its answer, copied from the Coordinator's own records. */
export const ConversationTurn = z.strictObject({
  runId: Identifier,
  request: z.string(),
  /** The final result's text; null when the run ended without one or it was omitted. */
  answer: z.string().nullable(),
  status: RunStatus,
  answerOmitted: z.literal(true).optional(),
});
export type ConversationTurn = z.infer<typeof ConversationTurn>;
export const SessionConversation = z.strictObject({
  turns: z.array(ConversationTurn),
  /** Older turns left out to stay within the artifact cap. */
  omittedTurns: z.int().min(0),
});
export type SessionConversation = z.infer<typeof SessionConversation>;
/** Where a run's copied conversation came from; its text is the run's own record. */
export const ContinuedConversation = z.strictObject({
  throughRunId: Identifier,
  turns: z.array(z.strictObject({ runId: Identifier, artifactVersionId: Identifier.nullable() })),
  omittedTurns: z.int().min(0),
  contextHash: ContentHash,
  handoff: z.strictObject({ runId: Identifier, textHash: ContentHash }).optional(),
});
export type ContinuedConversation = z.infer<typeof ContinuedConversation>;
export interface MessageBranchPreview {
  hash: string;
  sourceRunId: string;
  artifactVersionId: string | null;
  sourceSeq: number;
  kind: 'checkpoint' | 'context_only';
  checkpointId: string | null;
  tree: string | null;
  modelProfile: string;
  limits: z.infer<typeof RunLimits>;
}
