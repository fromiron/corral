import { z } from 'zod';
import type { ErrorCode } from './errors.ts';
import { ContentHash } from './harness.ts';
import { Identifier } from './ids.ts';
import type { DefinedProjectTask } from './project-lifecycle.ts';

export const WorkspaceTarget = z.strictObject({
  hostId: z.string().min(1).max(200),
  projectId: Identifier,
  bindingId: Identifier,
  sessionId: Identifier,
  copyGeneration: z.int().min(1),
});
export type WorkspaceTarget = z.infer<typeof WorkspaceTarget>;

const Path = z.string().min(1).max(4096);
const DocumentCommandBase = z.strictObject({
  operationId: Identifier,
  target: WorkspaceTarget,
  path: Path,
});
export const DocumentCommand = z.discriminatedUnion('kind', [
  DocumentCommandBase.extend({
    kind: z.literal('save'),
    baseHash: ContentHash.nullable(),
    text: z.string().max(1024 * 1024),
    editVersion: z.int().min(0),
  }),
  DocumentCommandBase.extend({
    kind: z.literal('rename'),
    baseHash: ContentHash,
    toPath: Path,
  }),
  DocumentCommandBase.extend({
    kind: z.literal('delete'),
    baseHash: ContentHash,
    confirmed: z.literal(true),
  }),
]);
export type DocumentCommand = z.infer<typeof DocumentCommand>;

export interface DocumentVersion {
  sha256: string;
  bytes: number;
  encoding: 'utf-8';
  bom: boolean;
  eol: 'lf' | 'crlf' | 'cr' | 'mixed' | 'none';
}
export interface FileDocument {
  target: WorkspaceTarget;
  path: string;
  content:
    | { kind: 'text'; text: string }
    | { kind: 'absent' }
    | { kind: 'binary'; bytes: number }
    | { kind: 'too_large'; bytes: number };
  version: DocumentVersion | null;
  writable: boolean;
}

export interface WorkbenchOperation {
  operationId: string;
  target: WorkspaceTarget;
  kind: string;
  requestHash: string;
  state: 'running' | 'succeeded' | 'failed' | 'cancelled' | 'uncertain';
  result: unknown;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentMutationIntent {
  path: string;
  baseHash: string | null;
  submittedHash?: string;
  editVersion?: number;
  toPath?: string;
  checkpointId?: string;
}
export type DocumentMutationResult = (
  | { kind: 'pending' }
  | { kind: 'saved'; path: string; sha256: string; bytes: number; editVersion: number }
  | { kind: 'renamed'; path: string; toPath: string; sha256: string }
  | { kind: 'deleted'; path: string; checkpointId: string }
  | { kind: 'error'; code: ErrorCode; message: string }
) & { intent: DocumentMutationIntent };
export interface DocumentOperation extends WorkbenchOperation {
  kind: 'document.save' | 'document.rename' | 'document.delete';
  result: DocumentMutationResult | null;
}

/** a development task a person starts explicitly from the copy's package scripts. */
export const TaskStart = z.strictObject({
  projectTaskId: Identifier.optional(),
  operationId: Identifier,
  target: WorkspaceTarget,
  script: z.string().min(1).max(200),
});
export type TaskStart = z.infer<typeof TaskStart>;
export interface TaskCandidates {
  projectTasks?: DefinedProjectTask[];
  /** Chosen from the copy's lockfile; null when there is no package.json. */
  packageManager: 'pnpm' | 'yarn' | 'npm' | null;
  scripts: { name: string; command: string }[];
}
export interface UserTaskView {
  projectTaskId?: string;
  operationId: string;
  script: string;
  command: string;
  packageManager: 'pnpm' | 'yarn' | 'npm' | null;
  state: WorkbenchOperation['state'];
  pid?: number;
  exitCode?: number | null;
  cleanupConfirmed?: boolean;
  createdAt: string;
  updatedAt: string;
}
export type WorktreeProtection =
  | { kind: 'missing' | 'read_failed' | 'detached_head' }
  | { kind: 'dirty'; staged: number; unstaged: number; untracked: number; unmerged: number }
  | {
      kind: 'active_writer' | 'active_reader' | 'uncertain_owner';
      ownerKind: 'user' | 'run';
      ownerId: string;
      operation?: string;
    }
  | {
      kind: 'uncertain_write' | 'active_run' | 'retained_checkpoint' | 'draft_comment';
      count: number;
    };

export interface WorktreeCandidate {
  sessionId: string;
  title: string;
  branch: string | null;
  copyGeneration: number;
  status: 'reclaimable' | 'protected';
  reasons: WorktreeProtection[];
}

export const WorktreeCleanupRules = z.strictObject({
  worktreeOnDelete: z.boolean(),
  worktreeOnMerge: z.boolean(),
  worktreeAfterDays: z.int().min(1).max(3650).nullable(),
  worktreeSettledAfterDays: z.int().min(0).max(3650).nullable(),
  worktreeUnchanged: z.boolean(),
});
export type WorktreeCleanupRules = z.infer<typeof WorktreeCleanupRules>;
export const DEFAULT_WORKTREE_CLEANUP: WorktreeCleanupRules = {
  worktreeOnDelete: false,
  worktreeOnMerge: false,
  worktreeAfterDays: null,
  worktreeSettledAfterDays: null,
  worktreeUnchanged: false,
};
export const WorktreeCleanupSettings = z.strictObject({
  revision: z.string().min(1).max(100),
  rules: WorktreeCleanupRules,
});
export type WorktreeCleanupSettings = z.infer<typeof WorktreeCleanupSettings>;
export const ReclaimWorktree = z.strictObject({
  commandId: Identifier,
  copyGeneration: z.int().positive(),
});
export type ReclaimWorktree = z.infer<typeof ReclaimWorktree>;
export type WorktreeCleanupRule =
  | 'candidate'
  | 'conversation_deleted'
  | 'pr_merged'
  | 'inactive'
  | 'settled'
  | 'unchanged';
export type WorktreeCleanupReason =
  | WorktreeProtection
  | {
      kind:
        | 'not_due'
        | 'not_settled'
        | 'not_merged'
        | 'new_commits'
        | 'rule_disabled'
        | 'rule_changed'
        | 'remove_failed';
    };
export interface WorktreeCleanupReceipt {
  commandId: string;
  projectId: string;
  sessionId: string;
  copyGeneration: number;
  recordedAt: string;
  trigger: 'automatic' | 'manual';
  rule: WorktreeCleanupRule | null;
  outcome: 'removed' | 'kept';
  reasons: WorktreeCleanupReason[];
}
