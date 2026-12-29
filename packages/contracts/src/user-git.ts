import { z } from 'zod';
import type { ErrorCode } from './errors.ts';
import { ContentHash } from './harness.ts';
import { Identifier } from './ids.ts';
import { isGitBranchName } from './pull-requests.ts';
import { type WorkbenchOperation, WorkspaceTarget } from './workbench.ts';

export const GitOid = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
export type GitOid = z.infer<typeof GitOid>;

export const GitBranchRef = z
  .string()
  .max(1024)
  .refine((ref) => {
    if (ref.startsWith('refs/heads/')) return isGitBranchName(ref.slice('refs/heads/'.length));
    if (!ref.startsWith('refs/remotes/')) return false;
    const name = ref.slice('refs/remotes/'.length);
    return name.includes('/') && isGitBranchName(name);
  });
export const GitRefPageQuery = z.strictObject({
  offset: z.coerce.number().int().min(0).max(10000).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type GitRefPageQuery = z.infer<typeof GitRefPageQuery>;
export interface GitRefTip {
  ref: string;
  commit: string;
}
export interface GitRefPage {
  refs: GitRefTip[];
  nextOffset: number | null;
  truncated: boolean;
}
export const GitCommitPageQuery = z.strictObject({
  head: GitOid.optional(),
  offset: z.coerce.number().int().min(0).max(99).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
export type GitCommitPageQuery = z.infer<typeof GitCommitPageQuery>;
export interface GitCommitPage {
  head: string | null;
  commits: { sha: string; subject: string; committedAt: string }[];
  nextOffset: number | null;
  truncated: boolean;
}
export const GitComparisonQuery = z
  .strictObject({
    commit: GitOid.optional(),
    baseRef: GitBranchRef.optional(),
    from: GitOid.optional(),
    to: GitOid.optional(),
    path: z.string().min(1).max(4096).optional(),
    ignoreWhitespace: z.enum(['0', '1']).default('0'),
    offset: z.coerce.number().int().min(0).max(2147483647).default(0),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .refine(
    (q) =>
      Number(!!q.commit) + Number(!!q.baseRef) === 1 &&
      !!q.from === !!q.to &&
      (!q.offset || (!!q.from && !q.path)),
  );
export type GitComparisonQuery = z.infer<typeof GitComparisonQuery>;
export type GitComparisonInput = Omit<
  z.input<typeof GitComparisonQuery>,
  'ignoreWhitespace' | 'offset' | 'limit'
> & {
  ignoreWhitespace?: boolean;
  offset?: number;
  limit?: number;
};
export interface GitComparisonFile {
  path: string;
  status: 'added' | 'modified' | 'deleted' | 'type_changed';
  additions: number | null;
  deletions: number | null;
  binary: boolean;
}
export type GitComparisonView = { from: string; to: string } & (
  | { kind: 'files'; files: GitComparisonFile[]; nextOffset: number | null }
  | { kind: 'patch'; path: string; patch: string; binary: boolean; truncated: boolean }
);
export const WorktreeSourceReason = z.enum([
  'source_head',
  'source_changed',
  'intent_to_add',
  'nested_repository',
  'dirty_submodule',
  'git_filter',
  'git_operation',
  'hidden_index',
  'snapshot_limit',
  'unsupported_path',
]);
export type WorktreeSourceReason = z.infer<typeof WorktreeSourceReason>;
export const CreateSessionWorktree = z
  .strictObject({
    baseRef: GitBranchRef.optional(),
    source: z.enum(['commit', 'working_tree']).optional(),
  })
  .default({});
export type CreateSessionWorktree = z.infer<typeof CreateSessionWorktree>;
export const UserGitTarget = z.discriminatedUnion('kind', [
  WorkspaceTarget.extend({ kind: z.literal('session') }),
  WorkspaceTarget.pick({ hostId: true, projectId: true, bindingId: true }).extend({
    kind: z.literal('project'),
  }),
]);
export type UserGitTarget = z.infer<typeof UserGitTarget>;

export const GitDiffRequest = z.strictObject({
  target: UserGitTarget,
  side: z.enum(['staged', 'unstaged', 'untracked']),
  path: z.string().min(1).max(4096),
  head: GitOid.nullable(),
  indexHash: ContentHash,
});
export type GitDiffRequest = z.infer<typeof GitDiffRequest>;

export interface GitHead {
  oid: GitOid | null;
  branch: string | null;
  detached: boolean;
  unborn: boolean;
  shallow: boolean;
  upstream: { name: string; ahead: number | null; behind: number | null } | null;
}

export interface GitStatusEntry {
  workingHash?: string | null;
  kind: 'ordinary' | 'renamed' | 'unmerged' | 'untracked';
  path: string;
  originalPath?: string;
  indexStatus: string;
  worktreeStatus: string;
  submodule: boolean;
}

const GitPushLease = z.strictObject({ expectedRemoteOid: GitOid, submittedHead: GitOid });
type GitPushLease = z.infer<typeof GitPushLease>;

export const RewrittenPush = GitPushLease.extend({
  eligible: z.boolean(),
  remoteCommitCount: z.number().int().nonnegative(),
  reason: z.string().optional(),
});
export type RewrittenPush = z.infer<typeof RewrittenPush>;

export interface GitPushRemote {
  remote: string;
  defaultBranch: string | null;
  firstPushCommitCount: number | null;
}

export interface GitStatus {
  rewrittenPush?: RewrittenPush | null;
  target: UserGitTarget;
  head: GitHead;
  indexHash: string;
  entries: GitStatusEntry[];
  truncated: boolean;
  filtersDisabled: boolean;
  branches?: string[];
  remotes?: string[];
  pushRemotes?: GitPushRemote[];
  commitMessageModelReady?: boolean;
}

export type GitFileSide =
  | { kind: 'text'; text: string }
  | { kind: 'binary'; bytes: number }
  | { kind: 'too_large'; bytes: number }
  | { kind: 'absent' };

export type GitDiff = GitDiffRequest & {
  originalPath?: string;
  filtersDisabled: boolean;
} & (
    | { kind: 'diff'; before: GitFileSide; after: GitFileSide }
    | { kind: 'unsupported'; reason: 'symlink' | 'gitlink' | 'unmerged' }
  );

const GitPaths = z.array(z.string().min(1).max(4096)).min(1).max(2000);
const GitWriteBase = z.strictObject({
  operationId: Identifier,
  target: WorkspaceTarget,
  expect: z.strictObject({ head: GitOid.nullable(), indexHash: ContentHash }),
});
export const GitCommitMessageProposalRequest = GitWriteBase;
export type GitCommitMessageProposalRequest = z.infer<typeof GitCommitMessageProposalRequest>;
export interface GitCommitMessageProposal extends GitCommitMessageProposalRequest {
  message: string;
}
export const GitAuthor = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .regex(/^[^<>\p{Cc}]+$/u),
  email: z
    .string()
    .trim()
    .min(3)
    .max(320)
    .regex(/^[^<>\p{Cc}]+$/u),
});
export type GitAuthor = z.infer<typeof GitAuthor>;
export type ProjectGitAuthor =
  { source: 'remembered' | 'git'; author: GitAuthor } | { source: 'none'; author: null };
export type GitOperationAuthor = GitAuthor & { source: 'provided' | 'remembered' | 'git' };
const RefName = z
  .string()
  .min(1)
  .max(250)
  .regex(/^[^-\s][^\s]*$/);
const RemoteName = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);
export const GitWriteCommand = z.discriminatedUnion('kind', [
  GitWriteBase.extend({
    kind: z.literal('stage'),
    paths: GitPaths,
    workingHashes: z.array(ContentHash.nullable()).min(1).max(2000).optional(),
  }),
  GitWriteBase.extend({ kind: z.literal('unstage'), paths: GitPaths }),
  GitWriteBase.extend({
    kind: z.literal('commit'),
    message: z
      .string()
      .trim()
      .min(1)
      .max(64 * 1024),
    staged: GitPaths,
    runHooks: z.boolean(),
    author: GitAuthor.optional(),
  }),
  GitWriteBase.extend({ kind: z.literal('branch'), name: RefName }),
  GitWriteBase.extend({ kind: z.literal('switch'), branch: RefName }),
  GitWriteBase.extend({ kind: z.literal('fetch'), remote: RemoteName }),
  GitWriteBase.extend({ kind: z.literal('pull'), remote: RemoteName, branch: RefName }),
  GitWriteBase.extend({
    kind: z.literal('push'),
    lease: GitPushLease.optional(),
    remote: RemoteName,
    branch: RefName,
    runHooks: z.boolean(),
  }),
]);
export type GitWriteCommand = z.infer<typeof GitWriteCommand>;

export type GitWriteFailure =
  | 'locked'
  | 'hook_failed'
  | 'signing_unavailable'
  | 'author_missing'
  | 'branch_in_use'
  | 'dirty_tree'
  | 'remote_ahead_unincorporated'
  | 'non_fast_forward'
  | 'remote_unavailable';
export interface GitWriteIntent {
  kind: GitWriteCommand['kind'];
  author?: GitOperationAuthor;
  expect: GitWriteCommand['expect'];
  paths: string[];
  tree?: GitOid;
  hooks?: boolean;
  branch?: string;
  fromBranch?: string | null;
  remote?: string;
  remoteBefore?: GitOid | null;
  lease?: GitPushLease;
  pushDestinationHash?: string;
}
export type GitWriteResult = (
  | { kind: 'pending' }
  | {
      kind: 'applied';
      head: GitOid | null;
      indexHash: string;
      commit?: GitOid;
      pushed?: { repository: string; branch: string; commit: GitOid };
      signed?: boolean;
      hooksRan?: boolean;
    }
  | {
      kind: 'error';
      code: ErrorCode;
      message: string;
      reason?: GitWriteFailure;
      rebaseTarget?: GitRefTip;
    }
) & { intent: GitWriteIntent };
export interface GitOperation extends WorkbenchOperation {
  kind: `git.${GitWriteCommand['kind']}`;
  result: GitWriteResult | null;
}

export const GitShipQuery = z.strictObject({
  commitId: Identifier,
  pushId: Identifier,
  prId: Identifier.optional(),
});
export type GitShipQuery = z.infer<typeof GitShipQuery>;
export interface GitShipStep {
  operationId: string;
  state: WorkbenchOperation['state'];
  copyGeneration: number;
  head: string | null;
  number: number | null;
  url: string | null;
  code: ErrorCode | null;
  reason: string | null;
}
export interface GitShipProgress {
  commit: GitShipStep | null;
  push: GitShipStep | null;
  pr: GitShipStep | null;
}

export const GIT_IDENTITY_KEYS = [
  'user.name',
  'user.email',
  'commit.gpgsign',
  'gpg.format',
  'user.signingkey',
  'gpg.program',
  'gpg.ssh.program',
] as const;
