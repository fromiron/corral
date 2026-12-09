import { z } from 'zod';
import { CorralDefinition } from './definition.ts';
import { ContentHash, ResourcePath } from './harness.ts';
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
export const TrustSharedConfig = z
  .strictObject({
    expectedHash: ContentHash,
    reviewRef: Identifier.optional(),
    decision: z.enum(['approve', 'reject']).optional(),
  })
  .refine((value) => !value.decision || !!value.reviewRef);
export type ContentLaunchOwner =
  | { operationId: string; side?: 'base' | 'head' }
  | { runId: string; executionId: string; attemptNo: number; effectId: string };
export interface PendingContentLaunch {
  basisRef: string;
  entryKey: string;
  reviewRef: string;
  commandId: string;
  command: string | string[];
  digest: string;
  tree: string;
  owner: ContentLaunchOwner;
  bindingId: string;
  sessionId: string;
  copyGeneration: number;
}
export interface RegisteredExecutionRecord {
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
  pendingLaunches?: PendingContentLaunch[];
  executions?: {
    recordId: string;
    operationId: string | null;
    executionTrust: RegisteredExecutionRecord;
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
