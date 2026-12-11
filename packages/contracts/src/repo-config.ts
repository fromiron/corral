import { z } from 'zod';
import { CorralDefinition } from './definition.ts';
import { ContentHash, ResourcePath } from './harness.ts';
import { McpServerDraft } from './harness-management.ts';
import { Identifier } from './ids.ts';
import { RegisteredCheck } from './project-tools.ts';
import { VisualScenarioConfig } from './proof-brief.ts';
export const SharedItem = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('crew'), path: ResourcePath, definition: CorralDefinition }),
  z.strictObject({
    kind: z.literal('skill'),
    path: ResourcePath,
    name: z.string(),
    description: z.string(),
    content: z.string(),
  }),
  z.strictObject({ kind: z.literal('check'), path: ResourcePath, definition: RegisteredCheck }),
  z.strictObject({
    kind: z.literal('scenario'),
    path: ResourcePath,
    definition: VisualScenarioConfig,
  }),
]);
export type SharedItem = z.infer<typeof SharedItem>;
export const SharedRegistrationPreview = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('setup'), command: z.string().trim().min(1).max(32000) }),
  z.strictObject({
    kind: z.literal('mcp'),
    operationId: Identifier,
    serverId: Identifier.optional(),
    draft: McpServerDraft.options[0],
  }),
]);
export type SharedRegistrationPreview = z.infer<typeof SharedRegistrationPreview>;
export const TrustSharedConfig = z.strictObject({ expectedHash: ContentHash });
export type ContentLaunchOwner =
  | { operationId: string; side?: 'base' | 'head' }
  | { runId: string; executionId: string; attemptNo: number; effectId: string };
export interface ChangedInput {
  path: string;
  previousHash: string | null;
  currentHash: string | null;
  diff?: string;
  truncated?: true;
  noDiff?: 'binary' | 'missing';
}
export interface RegisteredExecutionRecord {
  changedInputs?: ChangedInput[];
  owner?: ContentLaunchOwner;
  executable?: { name: string; identityHash: string };
  tree?: string;
  commandId?: string;
  source: 'repository' | 'personal';
  digest: string;
  reviewRef: string;
  previousDigest: string | null;
  previousCommand: string | string[] | null;
  reviewedCommand: string | string[];
  launchedCommand: string | string[] | null;
}
export type RegisteredLaunchOutcome = 'blocked' | 'skipped_untrusted' | 'skipped';
export type RegisteredLaunchReceipt =
  | RegisteredExecutionRecord
  | (Omit<RegisteredExecutionRecord, 'reviewRef' | 'launchedCommand'> & {
      reviewRef: null;
      launchedCommand: null;
      outcome: RegisteredLaunchOutcome;
    });
export interface SharedExecutionEntry {
  id: string;
  kind: string;
  digest: string;
  command: string | string[];
  inputs: Record<string, { hash: string; text?: string }>;
  dynamic: boolean;
  valid: boolean;
}
export interface SharedConfigStatus {
  state: 'absent' | 'untrusted' | 'trusted' | 'changed' | 'unreadable';
  reason?: string;
  diskHash: string | null;
  versionHash: string | null;
  trustedHash: string | null;
  items: SharedItem[];
  trustedItems: SharedItem[];
  commands: (RegisteredCheck & { trusted: boolean; digest?: string })[];
  arms?: { id: string; label: string }[];
  executions?: {
    recordId: string;
    operationId: string | null;
    executionTrust: RegisteredLaunchReceipt;
  }[];
  entries?: Record<string, SharedExecutionEntry>;
  previousEntries?: Record<string, SharedExecutionEntry>;
  notLoaded: { path: string }[];
  invalid: { kind: string; path: string; reason: string }[];
  diffAgainstTrusted: { added: string[]; modified: string[]; removed: string[] };
}
export interface SharedScenarioLaunch {
  service: z.infer<typeof import('./command-execution.ts').RegisteredPreviewService>;
  target: import('./project-tools.ts').ProjectToolTrustTarget;
  trusted: boolean;
}
