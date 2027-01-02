import { createHash, randomUUID } from 'node:crypto';
import { constants, existsSync, lstatSync, realpathSync, statSync } from 'node:fs';
import {
  chmod,
  link,
  lstat,
  mkdir,
  open,
  opendir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { editText, PiEditError } from '@corral/adapter-pi';
import {
  type HostProcessReservation,
  restoreHostProcessGroupReservation,
} from '@corral/adapter-pi/processes';
import {
  CodeEngine,
  type CodeFile,
  type ContentBatch,
  scanVerdict,
} from '@corral/code-intelligence';
import {
  type BranchDraftFiles,
  type BranchMessageAnchor,
  type BrokerFileToolName,
  type CallChangeEvidence,
  CaptureCheckpoint,
  type CheckExecution,
  CheckPlan,
  CheckpointManifest,
  type CheckpointRestore,
  type CheckpointRestorePlan,
  type CheckQueueReason,
  type Clock,
  CodeGraphQuery,
  type CodeResponse,
  type CommandError,
  type CommandExecution,
  CommandPlan,
  CommandReport,
  ComparisonSearch,
  type ComparisonSearchResult,
  type ContentLaunchOwner,
  ContentSearch,
  type ContentSearchResult,
  type CreateSessionWorktree,
  canonicalJson,
  type DeploymentAction,
  type DeploymentInspect,
  type DeploymentStart,
  DocumentCommand,
  type DocumentMutationIntent,
  type DocumentOperation,
  type EditTextRequest,
  type EditTextResult,
  type EvidenceCommand,
  type EvidenceSink,
  type ExternalTerminalExecution,
  type ExternalTerminalExit,
  type ExternalTerminalHandle,
  ExternalTerminalRequest,
  type FileBrowseScope,
  type FileCheckpoint,
  type FileDocument,
  FileEditApply,
  FileEditDecision,
  FileEditInverse,
  type FileEditOperation,
  FileEditPreview,
  type FileEditPreviewResult,
  type FileEditProposal,
  FileEditProposalContent,
  type FileEditProposalSummary,
  FileEditReconcile,
  type GitAdvancedCommand,
  type GitAdvancedOperation,
  GitAdvancedReconcile,
  type GitCommitMessageProposalRequest,
  type GitCommitPageQuery,
  type GitComparisonQuery,
  type GitComparisonView,
  type GitConflict,
  GitConflictRequest,
  type GitDiff,
  type GitDiffRequest,
  type GitFileSide,
  type GitHunks,
  GitHunksRequest,
  GitHunkWrite,
  type GitOperation,
  type GitRefPageQuery,
  type GitSequence,
  GitSequenceCommand,
  type GitSequenceState,
  type GitStatus,
  GitWriteCommand,
  type GitWriteIntent,
  type GitWriteResult,
  HashlineEditInput,
  HunkPlanRequest,
  HunkRequest,
  type HunkSet,
  type LspExecution,
  LspProposal,
  LspProposalContent,
  LspProposalSummary,
  LspQuery,
  LspReport,
  type MarkBriefRead,
  type OpenBranchDraft,
  PiEditInput,
  PiWriteInput,
  type PortCandidate,
  type PreparationOutput,
  type PreviewServiceRegistration,
  type ProjectCheckCandidates,
  ProjectToolConfig,
  type RegisteredCheck,
  type RegisteredExecutionRecord,
  type RegisteredMcpServer,
  RestoreCheckpoint,
  type ReviewPrOrigin,
  RunCommandArgs,
  type ScheduleDraft,
  type Scheduler,
  type SharedRegistrationPreview,
  type SnapshotVerifications,
  type StartSnapshotVerification,
  type TaskCandidates,
  TaskStart,
  TERMINAL_RUN_STATUSES,
  type TerminalCreate,
  type UserGitTarget,
  type UserTaskView,
  type VerificationOwner,
  VerificationReport,
  type WorkbenchOperation,
  type WorkspaceConfiguration,
  type WorkspaceRef,
  type WorkspaceTarget,
  type WorktreeCandidate,
  type WorktreeCleanupReason,
} from '@corral/contracts';
import {
  type FileTools,
  isSecretName,
  LanguageServerMissing,
  type OneShotCommandEnvironment,
  type RegisteredDispatch,
  rankFuzzy,
  type SessionFiles,
  type ToolCancellation,
  ToolExecutionError,
  ToolRefusal,
  ToolTerminationUnconfirmed,
} from '@corral/core';
import {
  type Db,
  directCheckpointDirectory,
  hasReviewOrigin,
  SqliteHarnessStore,
  SqliteProjectToolStore,
} from '@corral/storage-sqlite';
import { SHOWN_VERIFICATION } from '../background-checks/queue-read.ts';
import { type ScanTarget, scanTrees, structuralPath } from '../background-checks/scan-trees.ts';
import { commandOperationId, evidenceCommands } from '../evidence/observed-commands.ts';
import { PreviewCandidates } from '../preview/candidates.ts';
import {
  backgroundProcessSlotsFree,
  confirmOwnedProcessCleanup,
} from '../processes/owned-process.ts';
import { PtyRuntime, type PtyRuntimeOptions } from '../processes/pty.ts';
import {
  capturePtySession,
  cleanupPtySession,
  type PtySessionIdentity,
} from '../processes/pty-session.ts';
import { CommandCapacityError, CommandRuntime, type UserTaskOwner } from '../processes/runtime.ts';
import { commandEnvironment, listShells, resolveShellCommand } from '../processes/shells.ts';
import { projectTasks } from '../project-lifecycle.ts';
import { enqueueCapture } from '../proof-brief/auto-queue.ts';
import {
  ContentReviewRequired,
  type ContentScope,
  type ExecutionDecisions,
} from '../repo-config/decisions.ts';
import { FeatureError } from '../repo-config/routes.ts';
import { type ReviewRequest, SharedConfig } from '../repo-config/service.ts';
import { systemTimers } from '../runtime.ts';
import { headAt, isGitImport, listAuthoredPaths, unixSeconds } from './authored-paths.ts';
import { discoverChecks } from './check-candidates.ts';
import { isolatedChecksAvailable } from './check-isolation.ts';
import { PreparationDiagnostics, redactToolText } from './check-output.ts';
import { PreparationRuntimeUnavailable } from './check-preparation.ts';
import { searchComparison } from './comparison-search.ts';
import { DeploymentTasks } from './deployment-tasks.ts';
import {
  canonicalEditorWorktree,
  type DesktopEditorRefusal,
  type DesktopEditorTarget,
  registeredEditorWorktree,
} from './desktop-editor-target.ts';
import { DirectCheckpointStore, type DirectCommandChanges } from './direct-checkpoints.ts';
import { FileEditProposals } from './file-edit-proposals.ts';
import { blobSizes, checkGitEnvironment, GitError, git, gitText, readBlobBatch } from './git.ts';
import { assertGitLoginCommand, gitCommandLine } from './git-login.ts';
import {
  applyHashline,
  HashlineError,
  type HashlineEvidence,
  type HashlineScope,
  mergeHashlineEvidence,
  readHashline,
} from './hashline.ts';
import { observeOriginal, treeEnv } from './integration-files.ts';
import {
  checkLaunchFingerprint,
  ExecutableMissing,
  executablePath,
  launchFingerprint,
  treeLaunchFingerprint,
} from './launch-fingerprint.ts';
import { LspRunner } from './lsp.ts';
import { stageLspEdit } from './lsp-edits.ts';
import { lspResults, validateLspPosition } from './lsp-results.ts';
import { freeBranch, paddockBranch } from './paddock-branch.ts';
import {
  PaddockSetups,
  type SetupDetail,
  type SetupOptions,
  type SetupSummary,
} from './paddock-setup.ts';
import type { FffPathEngine, PathEngineStatus } from './path-engine.ts';
import { characterPage, firstMatch, piLineRange } from './read-range.ts';
import { type CopyRemovalPlan, inspectCopyRemoval } from './removal-confirmation.ts';
import { applyRestorePaths, type RestorePath, RestorePathChanged } from './restore-paths.ts';
import { RunAccessStore } from './run-access.ts';
import {
  RunEndEvidence,
  type RunEvidenceRow,
  readDirectObservations,
  readDirectRunSnapshot,
  type TargetValidation,
} from './run-end-evidence.ts';
import {
  privateSnapshot,
  requireOutsideFolder,
  snapshotOperation,
  snapshotRecords,
} from './snapshot-verifications.ts';
import { copySource, WorktreeSourceError } from './source-snapshot.ts';
import { discardPreparingCopy } from './unpublished-draft.ts';
import {
  assertGitRevision,
  readUserGitDiff,
  readUserGitStatus,
  readUserGitSummary,
} from './user-git.ts';
import { ProjectGitAuthors } from './user-git-author.ts';
import { stagedCommitPrompt } from './user-git-commit-message.ts';
import { comparisonPatch, comparisonTrees, gitCommits } from './user-git-history.ts';
import { applyGitHunks, readGitHunks } from './user-git-hunks.ts';
import { prepareGitIndex } from './user-git-index.ts';
import {
  type LastCorralRebase,
  leaseDenied,
  pushDestination,
  type RebaseStart,
  rebaseStart,
  rewrittenPush,
} from './user-git-lease.ts';
import { fetchedRebaseTarget, readGitRefs, resolveGitBranch } from './user-git-refs.ts';
import {
  planGitSequence,
  readGitConflict,
  readGitSequence,
  startGitSequence,
} from './user-git-sequence.ts';
import {
  GitWriteError,
  type GitWriteRun,
  githubPushRepository,
  gitLoginEnvironment,
  gitWriteFailure,
  indexLocked,
  lockFailure,
  planGitWrite,
  readAttributedCommit,
  remoteBranch,
  setCommitReflogAction,
  startGitWrite,
} from './user-git-write.ts';
import { queuedVerification, type VerificationInput, VerificationRunner } from './verification.ts';
import { windowsPathSpelling } from './windows-path-spelling.ts';
import { WorkbenchOperations } from './workbench-operations.ts';
import { WorkspaceAccessStore } from './workspace-access.ts';

const retiredLanguageReservations = new Map<string, HostProcessReservation>();
type WorkspaceCode = Pick<CodeEngine, 'available' | 'query' | 'close'> &
  Partial<Pick<CodeEngine, 'openContentScan' | 'scanning'>>;

export const MAX_TEXT = 1024 * 1024;
const LARGE_SEARCH_REPLY = 48 * 1024;
const ADVANCED_GIT_KINDS = [
  'git.stage_hunks',
  'git.unstage_hunks',
  'git.merge',
  'git.rebase',
  'git.continue',
  'git.abort',
];
type GitProcessEvidence = {
  processIdentity?: PtySessionIdentity;
  cleanupConfirmed?: boolean;
};
type PushEvidence = GitProcessEvidence & { destinationUrl?: string };
type GitAdvancedPrivateResult = GitAdvancedOperation['result'] &
  GitProcessEvidence & {
    rebaseStart?: RebaseStart;
  };

export type VerifyCommand = RegisteredCheck;

export interface BindingView {
  bindingId: string;
  projectId: string;
  /** The folder's name and its parent, never the whole path in lists (shown in full on request). */
  path: string;
  isGit: boolean;
  verifyCommands: VerifyCommand[];
  checksRevision: number;
  setupCommand: string | null;
  setupRevision: number;
  lastSetupMs: number | null;
  status: { branch: string | null; head: string | null; changed: number } | null;
  /** The folder is no longer where it was linked. */
  missing: boolean;
}

export interface WorktreeView {
  sessionId: string;
  bindingId: string;
  copyGeneration: number;
  baseCommit: string;
  createdAt: string;
  removedAt: string | null;
  reviewed: boolean;
  /** The working copy's folder is gone (deleted outside Corral). */
  missing: boolean;
  setup: SetupSummary | null;
}

export type ChangeScope =
  | { kind: 'session' }
  | { kind: 'review' }
  | { kind: 'run'; runId: string }
  | { kind: 'call'; runId: string; toolCallId: string }
  | { kind: 'runs'; runId: string; otherRunId: string }
  | { kind: 'commit'; commit: string }
  | { kind: 'branch'; baseRef: string };
export type { FileBrowseScope } from '@corral/contracts';

interface ManagedWrite {
  hash: string | null;
  runId: string;
  at: string;
}

type GitObjectDirectories = {
  GIT_OBJECT_DIRECTORY: string;
  GIT_ALTERNATE_OBJECT_DIRECTORIES: string;
};

export interface FileChange {
  commandWindow?: true;
  path: string;
  status: 'added' | 'modified' | 'deleted' | 'type_changed';
  additions: number | null;
  deletions: number | null;
  binary: boolean;
  /**
   * Who the observed result can be credited to: `managed_agent` as Corral's last applied write or
   * delete left it, `mixed` when something else changed it afterwards, `external_observed` when no
   * file tool of Corral's wrote it, `unknown` when an unconfirmed write or owner may have written it.
   */
  provenance: 'managed_agent' | 'mixed' | 'external_observed' | 'pulled_in' | 'unknown';
  /** Git blob ids of the two sides (null when absent): a file's identity for "reviewed". */
  beforeBlob: string | null;
  afterBlob: string | null;
  runs?: string[];
  outsideRuns?: boolean;
}

interface RunTimeline {
  points: { runId: string; phase: 'start' | 'end'; tree: string }[];
  ended: Set<string>;
}

interface HeadMove {
  capturedAt: string;
  startHead: string | null;
  endHead: string | null;
}

interface ComparedTrees {
  from: string | null;
  to: string | null;
  unavailable: string | null;
  directory: string;
  direct?: true;
  moved?: () => Promise<HeadMove>;
  reviewComparison?: ChangeSet['reviewComparison'];
}

export interface HashOnlyChange {
  path: string;
  beforeHash: string | null;
  afterHash: string | null;
}

export interface ChangeSet {
  callEvidence?: CallChangeEvidence;
  scope: ChangeScope;
  from: string | null;
  to: string | null;
  /** Why there is nothing to compare, when there is not (no baseline recorded). */
  unavailable: string | null;
  files: FileChange[];
  hashOnly?: HashOnlyChange[];
  runs?: string[];
  reviewComparison?: {
    copyGeneration: number;
    origin: {
      headSha: string;
      baseRefName: string;
      baseSha: string;
      mergeBase: string;
    };
  };
}

export interface FileVersions {
  path: string;
  before: FileSide;
  after: FileSide;
}
export type FileSide =
  | { kind: 'absent' }
  | { kind: 'text'; text: string }
  | { kind: 'binary'; bytes: number }
  | { kind: 'too_large'; bytes: number };

export interface VerificationView {
  executionTrust?: RegisteredExecutionRecord;
  verificationId: string;
  commandId: string;
  name: string;
  argv: string[];
  tree: string;
  state: 'running' | 'passed' | 'failed' | 'error';
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  durationMs: number | null;
  output: string;
  startedAt: string;
  endedAt: string | null;
  /** The worktree has changed since it ran. */
  stale: boolean;
  /** The project's registered command with this id is no longer the one that ran. */
  configChanged: boolean;
  report: VerificationReport | null;
}

export type { CopyRemovalPlan } from './removal-confirmation.ts';

export class WorkspaceError extends Error {
  readonly code: 'TARGET_NOT_FOUND' | 'SCHEMA_INVALID' | 'CAPABILITY_DENIED' | 'REVISION_CONFLICT';
  constructor(code: WorkspaceError['code'], message: string) {
    super(message);
    this.code = code;
  }
}

const sha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');

function* changedEntries(raw: string[]) {
  const blob = (sha: string | undefined) => (sha && !/^0+$/.test(sha) ? sha : null);
  for (let i = 0; i < raw.length - 1; i += 2) {
    const meta = raw[i];
    if (!meta) continue;
    const fields = meta.trim().split(' ');
    const status = fields.at(-1)?.[0];
    const path = raw[i + 1];
    if (status && path)
      yield {
        path,
        status,
        beforeBlob: blob(fields[2]),
        afterBlob: blob(fields[3]),
        sameMode: fields[0]?.slice(1) === fields[1],
      };
  }
}

async function blobHashes(
  directory: string,
  blobs: Set<string>,
  { env, maxBuffer }: { env?: Record<string, string>; maxBuffer?: number } = {},
  bodies?: ReadonlyMap<string, Buffer>,
) {
  const hashes = new Map<string, string>();
  const readOne = async (id: string) => {
    const result = await git(directory, ['cat-file', 'blob', id], {
      env,
      maxBuffer,
    }).catch(() => null);
    if (result) hashes.set(id, sha256(result.stdout));
  };
  const ids: string[] = [];
  for (const id of blobs) {
    const body = bodies?.get(id);
    if (body) hashes.set(id, sha256(body));
    else ids.push(id);
  }
  for (let i = 0; i < ids.length; i += 512) {
    const page = ids.slice(i, i + 512);
    const sizes =
      page.length > 1 ? await blobSizes(directory, page, { env }).catch(() => null) : null;
    if (!sizes) {
      for (const id of page) await readOne(id);
      continue;
    }
    const batch = new Map<string, number>();
    let bytes = 0;
    const flush = async () => {
      const bodies = await readBlobBatch(directory, batch, { env }).catch(() => null);
      if (bodies) {
        for (const [id, body] of bodies) hashes.set(id, sha256(body));
      } else {
        for (const id of batch.keys()) await readOne(id);
      }
      batch.clear();
      bytes = 0;
    };
    for (const [id, size] of sizes) {
      if (maxBuffer !== undefined && size > maxBuffer) continue;
      if (size > 8 * MAX_TEXT) {
        await readOne(id);
        continue;
      }
      if (bytes + size > 8 * MAX_TEXT) await flush();
      batch.set(id, size);
      bytes += size;
    }
    await flush();
  }
  return hashes;
}

/** The key a durable workspace reservation is held under: the folder's real path. */
const accessKey = (path: string) => {
  const real = realpathSync.native(path);
  return process.platform === 'win32' ? real.toLowerCase() : real;
};

/** A relative path inside the worktree, or a refusal. Never `..`, absolute, or into `.git`. */
const GIT_KINDS = [
  'git.stage',
  'git.unstage',
  'git.commit',
  'git.branch',
  'git.switch',
  'git.fetch',
  'git.pull',
  'git.push',
];

function structuralFallback(query: LspQuery, text: string): CodeGraphQuery | undefined {
  const paths = [query.path];
  if (query.operation === 'symbols')
    return { op: 'outline', paths, ...(query.query ? { query: query.query } : {}) };
  if (query.operation !== 'definition' && query.operation !== 'references') return;
  const line = text.split(/\r\n?|\n/)[query.position.line] ?? '';
  const at = query.position.character;
  const identifier = [...line.matchAll(/[\p{ID_Start}_$][\p{ID_Continue}$]*/gu)].find(
    (match) => match.index <= at && at < match.index + match[0].length,
  )?.[0];
  if (!identifier || identifier.length > 512) return;
  return {
    op: query.operation === 'definition' ? 'outline' : 'references',
    paths,
    query: identifier,
  };
}

export function safeRelative(input: string): string {
  if (!input || input.includes('\0') || input.includes('\\') || isAbsolute(input))
    throw new ToolRefusal('SCHEMA_INVALID', 'use a relative path with / separators');
  const parts = input.split('/').filter((p) => p !== '' && p !== '.');
  if (parts.length === 0) throw new ToolRefusal('SCHEMA_INVALID', 'the path names no file');
  if (parts.some((p) => p === '..'))
    throw new ToolRefusal('CAPABILITY_DENIED', 'paths may not leave the working copy');
  if (parts.some((p) => p.toLowerCase() === '.git'))
    throw new ToolRefusal('CAPABILITY_DENIED', '.git is not part of the working copy');
  if (
    parts.some((part) => part.toLowerCase() === '.corral-state') ||
    parts[0]?.toLowerCase() === '.corral'
  )
    throw new ToolRefusal(
      'CAPABILITY_DENIED',
      'Corral’s private files are unavailable to file tools',
    );
  return parts.join('/');
}

/** A folder to list: one that names the root (`.`, `./`, empty) is the root; others as `safeRelative`. */
export function safeFolder(input: string): string {
  if (!isAbsolute(input) && input.split('/').every((p) => p === '' || p === '.')) return '';
  return safeRelative(input);
}

/** Refuses a path whose existing components include a symbolic link. */
/** Paths considered by one `@` search; larger folders say they were cut. */
const SEARCH_CAP = 50_000;

const LIST_LIMIT = 500;
const FOLDER_VISIT_LIMIT = 2000;

function listingPage<T extends string | { path: string }>(entries: T[], folder: string) {
  if (entries.length <= LIST_LIMIT) return entries;
  const rounds: T[][] = [];
  const counts = new Map<string, number>();
  const start = folder ? folder.length + 1 : 0;
  for (const entry of entries) {
    const path = typeof entry === 'string' ? entry : entry.path;
    const slash = path.indexOf('/', start);
    let round = 0;
    if (slash >= 0) {
      const child = path.slice(start, slash);
      round = (counts.get(child) ?? 0) + 1;
      if (round > LIST_LIMIT) continue;
      counts.set(child, round);
    }
    const row = rounds[round];
    if (row) row.push(entry);
    else rounds[round] = [entry];
  }
  return rounds.flat().slice(0, LIST_LIMIT);
}

function fileSearchResult(
  files: { path: string }[],
  page: { path: string }[],
  truncated: boolean,
  query: string,
) {
  if (files.length || !page.length) return { files, truncated };
  const samplePaths: string[] = [];
  const terms = new Set(query.toLowerCase().match(/[\p{L}\p{N}]+/gu));
  const relevant = (path: string) =>
    path
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .some((part) => terms.has(part));
  const ranked = page.map(({ path }) => ({ path, score: Number(relevant(path)) }));
  for (const { path } of ranked.sort((a, b) => b.score - a.score)) {
    if (path.length > 500) continue;
    try {
      samplePaths.push(safeRelative(path));
    } catch {
      continue;
    }
    if (samplePaths.length === 8) break;
  }
  return {
    files,
    truncated,
    samplePaths,
    hint: 'No literal content match. Quotes count. Try a shorter query or inspect a relevant sample path.',
  };
}

async function plainFileSize(root: string, rel: string): Promise<number | 'missing' | 'other'> {
  const parts = rel.split('/');
  let current = root;
  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    let info: Awaited<ReturnType<typeof lstat>>;
    try {
      info = await lstat(current);
    } catch {
      return 'missing';
    }
    if (info.isSymbolicLink())
      throw new ToolRefusal('CAPABILITY_DENIED', `${rel} goes through a symbolic link`);
    if (index < parts.length - 1 && !info.isDirectory()) return 'other';
    if (index === parts.length - 1) return info.isFile() ? Number(info.size) : 'other';
  }
  return 'missing';
}

async function assertPlainPath(root: string, rel: string) {
  const size = await plainFileSize(root, rel);
  return typeof size === 'number' ? 'file' : size;
}

async function gitWorkingHash(root: string, path: string, submodule: boolean) {
  const file = join(root, safeRelative(path));
  const info = await lstat(file, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw error;
  });
  if (!info) return null;
  if ((await realpath(dirname(file))) !== dirname(file))
    throw new ToolRefusal('REVISION_CONFLICT', 'The working file moved');
  if (info.isSymbolicLink()) return sha256('link\0' + (await readlink(file)));
  if (info.isDirectory() && submodule)
    return sha256(await gitText(file, ['rev-parse', '--verify', 'HEAD']));
  if (!info.isFile())
    throw new ToolRefusal('CAPABILITY_DENIED', 'Select individual files to stage');
  if (info.size > MAX_TEXT)
    return sha256([info.dev, info.ino, info.mode, info.size, info.mtimeNs, info.ctimeNs].join(':'));
  const { bytes } = await boundedFile(root, path);
  if (!bytes) throw new ToolRefusal('REVISION_CONFLICT', 'The working file changed');
  return sha256(bytes);
}

export function decodeText(bytes: Buffer, preserveBom = false): string | null {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: preserveBom }).decode(bytes);
  } catch {
    return null;
  }
}

/** Bounded bytes only; human reads never update an execution's evidence ledger. */
async function boundedFile(
  root: string,
  rel: string,
  maxBytes = MAX_TEXT,
): Promise<{ bytes: Buffer | null; size: number }> {
  if ((await assertPlainPath(root, rel)) !== 'file')
    throw new ToolRefusal('TARGET_NOT_FOUND', `${rel} is not a file`);
  const handle = await open(join(root, rel), constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = await handle.stat();
    if (!info.isFile() || (await realpath(join(root, rel))) !== resolve(root, rel))
      throw new ToolRefusal(
        'CAPABILITY_DENIED',
        'only plain files in the working copy can be read',
      );
    const current = await lstat(join(root, rel));
    if (current.ino !== info.ino || current.dev !== info.dev)
      throw new ToolRefusal('REVISION_CONFLICT', `${rel} changed while opening`);
    if (info.size > maxBytes) return { bytes: null, size: info.size };
    const buffer = Buffer.alloc(info.size + 1);
    let size = 0;
    while (size < buffer.length) {
      const { bytesRead } = await handle.read(buffer, size, buffer.length - size, size);
      if (!bytesRead) break;
      size += bytesRead;
    }
    const after = await handle.stat();
    if (
      size > info.size ||
      after.size !== info.size ||
      after.mtimeMs !== info.mtimeMs ||
      after.ctimeMs !== info.ctimeMs
    )
      throw new ToolRefusal('REVISION_CONFLICT', `${rel} changed while reading`);
    return { bytes: size > maxBytes ? null : buffer.subarray(0, size), size };
  } finally {
    await handle.close();
  }
}

async function readPackageManifest(root: string, purpose: 'checks' | 'tasks') {
  const { bytes } = await boundedFile(
    root,
    'package.json',
    purpose === 'checks' ? 512 * 1024 : MAX_TEXT,
  );
  if (!bytes) return null;
  const text = purpose === 'checks' ? decodeText(bytes) : bytes.toString('utf8');
  if (!text) return null;
  try {
    const manifest: unknown = JSON.parse(text);
    return manifest && typeof manifest === 'object' && !Array.isArray(manifest)
      ? (manifest as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

async function readContentFile(
  root: string,
  file: { path: string; bytes: number },
  remaining: number,
  tool: boolean,
): Promise<ContentBatch> {
  const skipped = { scannedFiles: 0, skippedFiles: 1, readBytes: 0, truncated: false };
  if (!tool && file.bytes > MAX_TEXT) return skipped;
  if (!tool && file.bytes > remaining) return { ...skipped, skippedFiles: 0, truncated: true };
  const read = await boundedFile(
    root,
    file.path,
    Math.min(MAX_TEXT, tool ? file.bytes : remaining),
  ).catch(() => null);
  if (!read) return skipped;
  if (!read.bytes) return { ...skipped, truncated: !tool && read.size <= MAX_TEXT };
  const candidate = decodeText(read.bytes, true);
  if (candidate === null) return { ...skipped, readBytes: read.size };
  return { scannedFiles: 1, skippedFiles: 0, readBytes: read.size, truncated: false, candidate };
}

async function textBytes(root: string, rel: string) {
  const { bytes } = await boundedFile(root, rel);
  if (!bytes) throw new ToolRefusal('LIMIT_REACHED', `${rel} is larger than 1 MiB`);
  return bytes;
}

async function expectFile(root: string, rel: string, expected: string | null) {
  const kind = await assertPlainPath(root, rel);
  if (
    expected === null
      ? kind === 'missing'
      : kind === 'file' && sha256(await textBytes(root, rel)) === expected
  )
    return;
  throw new ToolRefusal('REVISION_CONFLICT', `${rel} changed since the operation was prepared`);
}

type MutationIo = {
  writeFile: typeof writeFile;
  rename: typeof rename;
  unlink: typeof unlink;
  link: typeof link;
};

interface BindingRow {
  id: string;
  project_id: string;
  root_path: string;
  is_git: number;
  verify_json: string;
  setup_command: string | null;
  setup_revision: number;
}
export interface PreparedScheduleCopy {
  sessionId: string;
  projectId: string;
  bindingId: string;
  original: string;
  path: string;
  head: string;
  tree: string;
  branch: string;
  setupRevision: number;
}
type CopyOptions = CreateSessionWorktree & {
  branchTitle?: string;
  draft?: boolean;
  beforeAdd?: (copy: PreparedScheduleCopy) => void;
};
interface WorktreeRow {
  session_id: string;
  binding_id: string;
  copy_generation: number;
  worktree_path: string;
  base_commit: string;
  base_tree: string;
  pinned_head_tree: string | null;
  last_corral_rebase_json: string | null;
  comparison_base_commit: string | null;
  created_branch: string | null;
  reviewed_tree: string | null;
  created_at: string;
  removed_at: string | null;
}

export interface BackgroundCheckEntry {
  id: string;
  baseFor: string | null;
  attempt: number;
  sessionId: string;
  runId: string;
  tree: string;
  commandId: string;
  revision: number;
}
export interface BackgroundCheckEnd {
  report: VerificationReport | null;
  skip: CheckQueueReason | null;
  missingCommand?: string;
}
export type BackgroundCheckPlan =
  | { skip: CheckQueueReason; missingCommand?: string }
  | { fingerprint: string; reuse: string }
  | {
      fingerprint: string;
      start: () => { id: string; completion: Promise<BackgroundCheckEnd> };
    };
export interface AutomaticChecks {
  structural?: ScanTarget;
  sessionId: string;
  tree: string | null;
  revision: number;
  commandIds: string[];
}

export class WorkspaceService implements FileTools {
  private readonly scheduleCopies = new Map<string, PreparedScheduleCopy>();
  readonly terminals: PtyRuntime;
  readonly previewCandidates: PreviewCandidates;
  private readonly commandRuntime = new CommandRuntime();
  /** Development tasks people start; the host process cap is still shared. */
  private readonly taskRuntime = new CommandRuntime<UserTaskOwner>();
  private readonly pendingCommands = new Map<string, Promise<CommandReport>>();
  private readonly pendingCommandHashes = new Map<string, string>();
  private readonly commandServices = new Map<
    string,
    { runId: string; started: Promise<boolean>; completion: Promise<CommandReport> }
  >();
  private readonly commandEpochs = new Map<string, number>();
  private readonly pendingCommandRuns = new Map<string, string>();
  /** Runs admitted in direct mode, and the linked folder each one started with. */
  private readonly directRuns = new Map<
    string,
    { sessionId: string; bindingId: string; key: string }
  >();
  private disposing = false;
  private readonly runAccess: RunAccessStore;
  private readonly workspaceAccess: WorkspaceAccessStore;
  private readonly workbenchOperations: WorkbenchOperations;
  private readonly removingWorktrees = new Set<string>();
  private readonly preparingRuns = new Map<string, Promise<void>>();
  private readonly code: WorkspaceCode;
  private readonly lsp: Pick<LspRunner, 'query'> &
    Partial<Pick<LspRunner, 'dispose' | 'closeIdle' | 'closeRoot'>>;
  private readonly deploymentTasks: DeploymentTasks;
  private readonly setups: PaddockSetups;
  private readonly fileEdits: FileEditProposals;
  private readonly io: MutationIo;
  readonly projectTools: SqliteProjectToolStore;
  readonly sharedConfig: SharedConfig;
  cancelCaptures?: (scope: { sessionId: string } | { projectId: string }) => Promise<void>;
  private readonly preparationDiagnostics = new PreparationDiagnostics();
  private readonly verificationRunner: VerificationRunner;
  private readonly backgroundRunner: VerificationRunner;
  private readonly backgroundChecks = new Map<
    string,
    { cancel: () => void; reserved: boolean; completion: Promise<BackgroundCheckEnd> }
  >();
  private readonly newVerificationId: () => string;
  private readonly newLspProposalId: () => string;
  private readonly checks = new Map<
    string,
    { sessionId: string; cancel: () => void; completion: Promise<VerificationReport> }
  >();
  readonly runEndEvidence: RunEndEvidence;
  private readonly db: Db;
  readonly gitAuthors: ProjectGitAuthors;
  private readonly clock: Clock;
  private readonly timers: Scheduler;
  /** Git writes in flight on this host, so a person can cancel one (hooks included). */
  private readonly liveGit = new Map<string, GitWriteRun>();
  private readonly advancedCancels = new Map<string, AbortController>();
  private readonly advancedReservations = new Map<string, HostProcessReservation>();
  private readonly worktreeRoot: string;
  private readonly hostId: string;
  private readonly allowSharedDevelopment: boolean;
  /** Folders that may never be linked: Corral's own data and credentials. */
  private readonly forbidden: string[];
  private readonly beforeBindFolder?: (root: string) => void;
  /** Per-worktree write lease: one Corral write at a time. */
  private readonly leases = new Map<string, Promise<unknown>>();
  private readonly endCaptures = new Map<string, Promise<string | null>>();
  private readonly pendingSnapshots = new Map<string, Promise<string | null>>();
  private readonly pathsBetweenTrees = new Map<string, string[]>();
  private readonly authoredPaths = new Map<string, Set<string>>();
  /** Run → execution → path hash: another attempt's read never authorizes an overwrite. */
  private readonly reads = new Map<string, Map<string, Map<string, string>>>();
  private readonly readRanges = new WeakMap<
    Map<string, string>,
    Map<string, { hash: string; spans: [number, number][] }>
  >();
  private readonly hashlineReads = new Map<string, Map<string, HashlineEvidence>>();
  /** FFF's path ranking; without it path search uses only the built-in engine. */
  private readonly pathEngine: FffPathEngine | null;
  private readonly evidence: Pick<EvidenceSink, 'push'> | undefined;
  private readonly commandChanges = new Map<string, number>();
  private readonly edit: (
    request: EditTextRequest,
    cancellation: ToolCancellation,
  ) => Promise<EditTextResult>;

  constructor(options: {
    db: Db;
    clock: Clock;
    worktreeRoot: string;
    gitAuthors?: ProjectGitAuthors;
    forbidden: string[];
    beforeBindFolder?: (root: string) => void;
    hostId?: string;
    allowSharedDevelopment?: boolean;
    timers?: Scheduler;
    newVerificationId?: () => string;
    newLspProposalId?: () => string;
    io?: Partial<MutationIo>;
    pty?: Pick<PtyRuntimeOptions, 'spawn' | 'capture' | 'cleanup' | 'shells' | 'newGeneration'>;
    code?: WorkspaceCode;
    lsp?: Pick<LspRunner, 'query'> &
      Partial<Pick<LspRunner, 'dispose' | 'closeIdle' | 'closeRoot'>>;
    edit?: (request: EditTextRequest, cancellation: ToolCancellation) => Promise<EditTextResult>;
    pathEngine?: FffPathEngine;
    setup?: SetupOptions;
    evidence?: Pick<EvidenceSink, 'push'>;
  }) {
    this.db = options.db;
    this.beforeBindFolder = options.beforeBindFolder;
    this.runEndEvidence = new RunEndEvidence(options.db, this, options.worktreeRoot);
    this.gitAuthors = options.gitAuthors ?? new ProjectGitAuthors(options.db);
    this.pathEngine = options.pathEngine ?? null;
    this.evidence = options.evidence;
    this.hostId = options.hostId ?? 'local';
    this.allowSharedDevelopment = options.allowSharedDevelopment === true;
    this.runAccess = new RunAccessStore(this.db, this.allowSharedDevelopment);
    this.workspaceAccess = new WorkspaceAccessStore(this.db, this.allowSharedDevelopment);
    this.workbenchOperations = new WorkbenchOperations(
      this.db,
      options.clock,
      this.allowSharedDevelopment,
    );
    this.workbenchOperations.recover();
    for (const kind of ['git.merge', 'git.rebase', 'git.continue', 'git.abort']) {
      for (const operation of this.workbenchOperations.list(kind)) {
        if (
          operation.state === 'uncertain' &&
          (operation.result as GitAdvancedPrivateResult)?.cleanupConfirmed !== true
        )
          this.advancedReservations.set(
            operation.operationId,
            restoreHostProcessGroupReservation(),
          );
      }
    }
    this.db
      .prepare(`UPDATE checkpoint_restores SET result_json=json_set(result_json, '$.state', 'uncertain')
      WHERE json_extract(result_json, '$.state')='applying'`)
      .run();
    this.io = { writeFile, rename, unlink, link, ...options.io };
    this.clock = options.clock;
    this.timers = options.timers ?? systemTimers;
    this.db
      .prepare("UPDATE command_operations SET state='uncertain',updated_at=? WHERE state='running'")
      .run(this.clock.nowIso());
    this.projectTools = new SqliteProjectToolStore(options.db, options.clock);
    this.sharedConfig = new SharedConfig(options.db, this.projectTools, {
      folderIdentity: (root) => this.folderIdentity(root),
      now: () => this.clock.nowIso(),
    });
    this.fileEdits = new FileEditProposals(options.db);
    this.code = options.code ?? new CodeEngine({ timers: options.timers ?? systemTimers });
    this.lsp =
      options.lsp ??
      new LspRunner({ clock: options.clock, timers: options.timers ?? systemTimers });
    this.deploymentTasks = new DeploymentTasks({
      db: this.db,
      operations: this.workbenchOperations,
      runtime: this.taskRuntime,
      resolveTarget: (sessionId, target) =>
        this.documentTarget(sessionId, target, true).row.worktree_path,
      config: (projectId) => this.projectTools.latest(projectId),
      snapshot: (root) => this.snapshotTree(root, 'linux-bwrap'),
      lease: (root, work) => this.lease(root, work),
    });
    this.setups = new PaddockSetups({
      db: this.db,
      clock: options.clock,
      operations: this.workbenchOperations,
      runtime: this.taskRuntime,
      hostId: this.hostId,
      shares: this.allowSharedDevelopment,
      copy: (sessionId) => {
        const pending = this.scheduleCopies.get(sessionId);
        const row = pending
          ? { binding_id: pending.bindingId, worktree_path: pending.path, copy_generation: 1 }
          : this.worktree(sessionId);
        const binding = row
          ? (this.db.prepare('SELECT * FROM workspace_bindings WHERE id = ?').get(row.binding_id) as
              | BindingRow
              | undefined)
          : undefined;
        if (!row || !binding || !existsSync(row.worktree_path)) return null;
        return {
          path: row.worktree_path,
          target: {
            hostId: this.hostId,
            projectId: binding.project_id,
            bindingId: binding.id,
            sessionId,
            copyGeneration: row.copy_generation,
          },
          sourceDir: binding.root_path,
          command: binding.setup_command,
        };
      },
      content: async (sessionId, copy, operationId, automatic) => {
        const pending = this.scheduleCopies.get(sessionId);
        const scope = pending
          ? this.sharedConfig.projectScope(pending.projectId)
          : await this.contentScope(sessionId, copy.path);
        if (!scope)
          throw new WorkspaceError('TARGET_NOT_FOUND', 'The setup binding no longer exists.');
        const tree = await this.snapshotTree(copy.path);
        const verify = () =>
          this.sharedConfig.execution(scope, 'setup', 'setup', copy.command, copy.command!, {
            tree,
            owner: { operationId },
            ...(pending ? { launchRoot: copy.path } : {}),
            automatic,
          });
        const evidence = verify();
        return {
          evidence,
          dispatch: async () => {
            if (evidence && (await this.snapshotTree(copy.path)) !== tree)
              throw new ToolRefusal('REVISION_CONFLICT', 'The reviewed setup tree changed');
            return () => {
              if (verify()?.reviewRef !== evidence?.reviewRef) throw new ContentReviewRequired();
            };
          },
        };
      },
      ...(options.setup ? { options: options.setup } : {}),
    });
    this.verificationRunner = new VerificationRunner({
      clock: options.clock,
      timers: options.timers ?? systemTimers,
    });
    this.backgroundRunner = new VerificationRunner({
      clock: options.clock,
      timers: options.timers ?? systemTimers,
      slots: 'background',
    });
    this.newVerificationId =
      options.newVerificationId ?? (() => `verify_${randomUUID().replaceAll('-', '')}`);
    this.newLspProposalId =
      options.newLspProposalId ?? (() => `lsp_${randomUUID().replaceAll('-', '')}`);
    this.edit = options.edit ?? ((request, cancellation) => editText(request, { cancellation }));
    this.worktreeRoot = windowsPathSpelling(resolve(options.worktreeRoot));
    this.forbidden = [
      ...new Set(
        [...options.forbidden, this.worktreeRoot].flatMap((p) => {
          const path = resolve(p);
          return existsSync(path) ? [path, realpathSync.native(path)] : [path];
        }),
      ),
    ];
    this.previewCandidates = new PreviewCandidates(
      (sessionId) => this.worktree(sessionId)?.copy_generation,
      () => this.clock.nowIso(),
    );
    this.terminals = new PtyRuntime({
      observeCandidates: (view) => {
        const list = this.workbenchOperations.list('terminal', view.target.sessionId);
        const number = list.findIndex((receipt) => receipt.operationId === view.terminalId) + 1;
        return this.previewCandidates.observe(view.target.sessionId, {
          ownerKind: 'terminal',
          ownerId: view.terminalId,
          ownerLabel: `Terminal ${number}`,
          copyGeneration: view.target.copyGeneration,
        });
      },
      ...options.pty,
      operations: this.workbenchOperations,
      timers: options.timers,
      target: (sessionId, expected) => {
        const current = this.documentTarget(sessionId, expected, Boolean(expected));
        return {
          target: current.target,
          path: current.row.worktree_path,
          writable: !this.disposing && !this.removingWorktrees.has(sessionId),
        };
      },
      prepare: (input) => this.prepareTerminal(input),
    });
    // A write planned before the last stop has an unknown outcome; it is never redone.
    this.db
      .prepare(
        `UPDATE file_operations SET state = 'uncertain', updated_at = ?,
           detail = 'the server stopped between planning and finishing this write'
         WHERE state = 'planned'`,
      )
      .run(this.clock.nowIso());
    const interrupted = this.db
      .prepare("SELECT id,session_id FROM lsp_proposals WHERE state='applying'")
      .all() as { id: string; session_id: string }[];
    for (const row of interrupted) {
      const proposal = this.lspProposal(row.session_id, row.id);
      const outcomes = proposal.files.map((file) => {
        const operation = this.db
          .prepare('SELECT state FROM file_operations WHERE tool_call_id=? AND path=?')
          .get(row.id, file.path) as { state: string } | undefined;
        const state =
          operation?.state === 'applied'
            ? ('applied' as const)
            : operation?.state === 'failed'
              ? ('failed' as const)
              : operation
                ? ('uncertain' as const)
                : ('pending' as const);
        return { path: file.path, state };
      });
      this.settleLspProposal(proposal, 'partial', outcomes);
    }
    this.db
      .prepare(
        `UPDATE verifications SET state = 'error', ended_at = ?,
           output_tail = output_tail || '\n[the server stopped during this check]',
           report_json = CASE WHEN report_json IS NULL THEN NULL ELSE json_set(
             CASE WHEN json_extract(report_json,'$.preparation.state')='running'
              THEN json_set(report_json,'$.preparation.state','failed','$.reason','setup_failed')
              WHEN json_extract(report_json,'$.owner.kind')='direct_snapshot'
              THEN json_set(report_json,'$.reason','cleanup_unconfirmed')
              ELSE report_json END,
             '$.state', 'error', '$.verdict', 'inconclusive', '$.cleanupConfirmed', json('false'), '$.endedAt', ?) END
         WHERE state = 'running'`,
      )
      .run(this.clock.nowIso(), this.clock.nowIso());
  }

  // ── folder links ────────────────────────────────────────────────────────────

  private binding(projectId: string): BindingRow | null {
    const row = this.db
      .prepare('SELECT * FROM workspace_bindings WHERE project_id = ?')
      .get(projectId) as BindingRow | undefined;
    return row ? { ...row, root_path: windowsPathSpelling(row.root_path) } : null;
  }

  async view(projectId: string): Promise<BindingView | null> {
    const row = this.binding(projectId);
    if (!row) return null;
    let status: BindingView['status'] = null;
    // A folder moved or deleted since it was linked: said, not guessed around.
    const missing = !(await stat(row.root_path).then(
      (info) => info.isDirectory(),
      () => false,
    ));
    if (row.is_git && !missing) {
      try {
        const branch = await gitText(row.root_path, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(
          () => null,
        );
        const head = await gitText(row.root_path, ['rev-parse', '--short', 'HEAD']).catch(
          () => null,
        );
        const porcelain = await git(row.root_path, ['status', '--porcelain=v1', '-z'], {
          env: { ...(await checkGitEnvironment(row.root_path)), GIT_OPTIONAL_LOCKS: '0' },
        });
        const changed = porcelain.stdout.toString('utf8').split('\0').filter(Boolean).length;
        status = { branch, head, changed };
      } catch {
        status = null;
      }
    }
    const tools = this.projectTools.latest(projectId);
    return {
      bindingId: row.id,
      projectId: row.project_id,
      path: row.root_path,
      isGit: row.is_git === 1,
      verifyCommands: tools?.checks ?? [],
      checksRevision: tools?.revision ?? 0,
      setupCommand: row.setup_command,
      setupRevision: row.setup_revision,
      lastSetupMs: this.setups.lastDuration(row.id, row.setup_command),
      status,
      missing,
    };
  }

  async bind(projectId: string, path: string): Promise<BindingView> {
    if (this.binding(projectId))
      throw new WorkspaceError('REVISION_CONFLICT', 'this project already has a folder');
    if (!isAbsolute(path))
      throw new WorkspaceError('SCHEMA_INVALID', 'the folder path must be absolute');
    let root: string;
    try {
      root = await realpath(path);
    } catch {
      throw new WorkspaceError('TARGET_NOT_FOUND', 'that folder does not exist');
    }
    if (!(await stat(root)).isDirectory())
      throw new WorkspaceError('TARGET_NOT_FOUND', 'that path is not a folder');
    try {
      await (await opendir(root)).close();
    } catch {
      throw new WorkspaceError('CAPABILITY_DENIED', 'Corral cannot read that folder');
    }
    if (root === sep || root === resolve(process.env.HOME ?? '/nonexistent'))
      throw new WorkspaceError(
        'SCHEMA_INVALID',
        'choose a project folder, not a whole drive or home',
      );
    // A folder holding Corral's data may be linked (its .corral stays out of reach of the file
    // tools); a folder inside Corral's data, credentials or working copies may not.
    for (const blocked of this.forbidden) {
      const inside = relative(blocked, root);
      if (inside === '' || (!inside.startsWith('..') && !isAbsolute(inside)))
        throw new WorkspaceError('CAPABILITY_DENIED', 'Corral’s own data cannot be a work folder');
    }
    this.beforeBindFolder?.(root);
    let isGit = false;
    try {
      const top = await gitText(root, ['rev-parse', '--show-toplevel']);
      isGit = (await realpath(top)) === root;
    } catch {
      isGit = false;
    }
    const now = this.clock.nowIso();
    this.db
      .prepare(
        `INSERT INTO workspace_bindings (id, project_id, root_path, is_git, verify_json,
           created_at, updated_at) VALUES (?, ?, ?, ?, '[]', ?, ?)`,
      )
      .run(`binding_${randomUUID().slice(0, 8)}`, projectId, root, isGit ? 1 : 0, now, now);
    return (await this.view(projectId)) as BindingView;
  }

  async unbind(projectId: string) {
    const row = this.binding(projectId);
    if (!row) return;
    const active = this.db
      .prepare('SELECT 1 FROM session_worktrees WHERE binding_id = ? AND removed_at IS NULL')
      .get(row.id);
    if (active)
      throw new WorkspaceError('REVISION_CONFLICT', 'remove the sessions’ working copies first');
    await this.cancelCaptures?.({ projectId });
    const scope = this.sharedConfig.projectScope(projectId);
    if (scope) this.sharedConfig.revokeBinding(scope);
    this.pathEngine?.close(`source:${row.id}`);
    this.db.prepare('DELETE FROM session_worktrees WHERE binding_id = ?').run(row.id);
    this.db.prepare('DELETE FROM workspace_bindings WHERE id = ?').run(row.id);
  }

  async checkCandidates(projectId: string): Promise<ProjectCheckCandidates> {
    const binding = this.binding(projectId);
    if (!binding)
      throw new WorkspaceError('TARGET_NOT_FOUND', 'This project has no linked folder.');
    const checksRevision = this.projectTools.latest(projectId)?.revision ?? 0;
    const manifest = await readPackageManifest(binding.root_path, 'checks').catch(() => null);
    const result = await discoverChecks(
      manifest,
      async (name) => (await assertPlainPath(binding.root_path, name)) === 'file',
    );
    return { bindingId: binding.id, checksRevision, ...result };
  }

  async configure(projectId: string, change: WorkspaceConfiguration): Promise<BindingView> {
    if (change.expectedHash && !change.setupCommand)
      throw new WorkspaceError(
        'SCHEMA_INVALID',
        'A content decision needs the reviewed setup command',
      );
    if (change.setupCommand !== undefined) {
      if (change.setupRevision === undefined)
        throw new WorkspaceError('SCHEMA_INVALID', 'a setup command is saved with its revision');
      if (change.setupCommand !== null && !change.setupCommand.trim())
        throw new WorkspaceError('SCHEMA_INVALID', 'a setup command needs some text');
    }
    this.db.transaction(() => {
      const row = this.binding(projectId);
      const checks = change.verifyCommands !== undefined ? change : null;
      const previous = checks ? this.projectTools.latest(projectId) : null;
      if (
        checks &&
        (row?.id !== checks.expectedBindingId ||
          (previous?.revision ?? 0) !== checks.expectedChecksRevision)
      )
        throw new WorkspaceError(
          'REVISION_CONFLICT',
          'The linked folder or registered checks changed while you were editing.',
        );
      if (change.expectedBindingId !== undefined && row?.id !== change.expectedBindingId)
        throw new WorkspaceError(
          'REVISION_CONFLICT',
          'The linked folder changed while you were editing.',
        );
      if (!row) throw new WorkspaceError('TARGET_NOT_FOUND', 'This project has no linked folder.');
      this.db
        .prepare('UPDATE workspace_bindings SET verify_json = ?, updated_at = ? WHERE id = ?')
        .run(
          checks ? JSON.stringify(checks.verifyCommands) : row.verify_json,
          this.clock.nowIso(),
          row.id,
        );
      if (change.setupCommand !== undefined) {
        const saved = this.db
          .prepare(
            'UPDATE workspace_bindings SET setup_command = ?, setup_revision = setup_revision + 1 WHERE id = ? AND setup_revision = ?',
          )
          .run(change.setupCommand, row.id, change.setupRevision);
        if (saved.changes !== 1)
          throw new WorkspaceError(
            'REVISION_CONFLICT',
            'the setup command changed since it was read',
          );
        if (change.setupCommand) {
          const scope = this.sharedConfig.projectScope(projectId);
          if (scope)
            this.sharedConfig.decisions.registerPersonal(
              scope,
              'setup',
              'setup',
              change.setupCommand,
              change.setupCommand,
            );
        }
      }
      if (checks) {
        this.sharedConfig.registerLocalChecks(
          projectId,
          checks.verifyCommands,
          previous?.checks ?? [],
          true,
        );
        this.projectTools.save(projectId, checks.expectedChecksRevision, {
          checks: checks.verifyCommands,
          lspServers: previous?.lspServers ?? [],
          ...(previous?.mcpServers ? { mcpServers: previous.mcpServers } : {}),
          ...(previous?.visualScenarios ? { visualScenarios: previous.visualScenarios } : {}),
          ...(previous?.allowedSecretEnvVars
            ? { allowedSecretEnvVars: previous.allowedSecretEnvVars }
            : {}),
          ...(previous?.previewServices ? { previewServices: previous.previewServices } : {}),
          ...(previous?.deployments ? { deployments: previous.deployments } : {}),
        });
      }
      if (change.expectedHash) this.sharedConfig.trust(projectId, null, change.expectedHash);
    })();
    return (await this.view(projectId)) as BindingView;
  }

  // ── session worktrees ───────────────────────────────────────────────────────

  validateProjectTools(projectId: string, expectedRevision: number, raw: ProjectToolConfig) {
    if (!this.binding(projectId))
      throw new WorkspaceError('CAPABILITY_DENIED', 'link a folder before configuring tools');
    const config = ProjectToolConfig.parse(raw);
    const prior = this.projectTools.latest(projectId);
    if ((prior?.revision ?? 0) !== expectedRevision)
      throw new WorkspaceError('REVISION_CONFLICT', 'project tool revision changed');
    for (const scenario of config.visualScenarios ?? []) {
      const previous = this.projectTools
        .history(projectId)
        .find((rev) => rev.visualScenarios?.some((s) => s.scenarioId === scenario.scenarioId));
      const old = previous?.visualScenarios?.find((s) => s.scenarioId === scenario.scenarioId);
      if (!old) continue;
      const service = config.previewServices?.find((s) => s.id === scenario.serviceCommandId);
      const oldService = previous?.previewServices?.find((s) => s.id === old.serviceCommandId);
      if (
        scenario.revision < old.revision ||
        (scenario.revision === old.revision &&
          (canonicalJson(old) !== canonicalJson(scenario) ||
            canonicalJson(oldService) !== canonicalJson(service)))
      ) {
        throw new WorkspaceError(
          'REVISION_CONFLICT',
          'Update the visual scenario revision when changing its capture configuration',
        );
      }
    }
    const removed = (prior?.mcpServers ?? []).filter(
      (server) => !config.mcpServers?.some((next) => next.id === server.id),
    );
    if (removed.some((server) => this.mcpUsages(projectId, server.id).length))
      throw new WorkspaceError(
        'CAPABILITY_DENIED',
        'Remove this MCP server from the settings that use it first.',
      );
    for (const server of config.mcpServers ?? []) {
      const old = prior?.mcpServers?.find((item) => item.id === server.id);
      if (!old) {
        const historic = this.projectTools
          .history(projectId)
          .flatMap((revision) => revision.mcpServers ?? [])
          .find((item) => item.id === server.id);
        if (
          historic &&
          canonicalJson({ ...historic, enabled: false }) !==
            canonicalJson({ ...server, enabled: false })
        )
          throw new WorkspaceError(
            'SCHEMA_INVALID',
            'MCP server ID was already used; create a new server.',
          );
      }
      if (
        server.transport === 'http' &&
        server.auth.kind !== 'none' &&
        old?.transport === 'http' &&
        old.auth.kind !== 'none'
      ) {
        const { credentialRef: _oldRef, ...oldAuth } = old.auth;
        const { credentialRef: _newRef, ...newAuth } = server.auth;
        if (
          old.auth.credentialRef === server.auth.credentialRef &&
          (old.url !== server.url || canonicalJson(oldAuth) !== canonicalJson(newAuth))
        )
          server.auth.credentialRef = `credential_${randomUUID()}`;
      }
    }
    return config;
  }

  configureProjectTools(projectId: string, expectedRevision: number, raw: ProjectToolConfig) {
    return this.db.transaction(() => {
      const config = this.validateProjectTools(projectId, expectedRevision, raw);
      const binding = this.binding(projectId);
      if (!binding) throw new WorkspaceError('TARGET_NOT_FOUND', 'workspace binding missing');
      const before = this.projectTools.latest(projectId);
      const saved = this.projectTools.save(projectId, expectedRevision, config);
      this.sharedConfig.registerLocalChecks(projectId, config.checks, before?.checks ?? [], false);
      const scope = this.sharedConfig.projectScope(projectId);
      if (scope)
        for (const scenario of config.visualScenarios ?? []) {
          if (this.sharedConfig.decisions.source(scope, 'scenario', scenario.scenarioId, scenario))
            continue;
          const previous = before?.visualScenarios?.find(
            (s) => s.scenarioId === scenario.scenarioId,
          );
          if (previous && canonicalJson(previous) === canonicalJson(scenario)) continue;
          const source = previous
            ? this.sharedConfig.decisions.source(scope, 'scenario', scenario.scenarioId, previous)
                ?.source
            : undefined;
          this.sharedConfig.decisions.source(
            scope,
            'scenario',
            scenario.scenarioId,
            scenario,
            source === 'repository' ? 'repository' : 'local',
          );
        }
      if (scope)
        for (const previous of before?.mcpServers ?? []) {
          if (
            config.mcpServers?.some(
              (m) => m.id === previous.id && canonicalJson(m) === canonicalJson(previous),
            )
          )
            continue;
          const origin = this.sharedConfig.decisions.source(scope, 'mcp', previous.id, previous);
          if (origin)
            this.sharedConfig.decisions.source(
              scope,
              'mcp',
              previous.id,
              previous,
              origin.source,
              null,
            );
        }
      this.db
        .prepare('UPDATE workspace_bindings SET verify_json = ?, updated_at = ? WHERE id = ?')
        .run(JSON.stringify(saved.checks), this.clock.nowIso(), binding.id);
      return saved;
    })();
  }

  mcpUsages(projectId: string, serverId: string) {
    const harnesses = new SqliteHarnessStore(this.db, this.clock);
    return harnesses
      .currentBindings(projectId, 'mcp')
      .filter((item) => harnesses.getProfile(item.binding)?.mcpServerIds?.includes(serverId));
  }

  async inspectProjectTool(projectId: string, kind: 'check' | 'lsp', commandId: string) {
    const binding = this.binding(projectId);
    if (!binding) throw new WorkspaceError('TARGET_NOT_FOUND', 'this project has no folder');
    const config = this.projectTools.latest(projectId);
    const command = (kind === 'check' ? config?.checks : config?.lspServers)?.find(
      (tool) => tool.id === commandId,
    );
    if (!config || !command)
      throw new WorkspaceError('TARGET_NOT_FOUND', 'no such registered tool');
    const { fingerprint } =
      kind === 'check'
        ? await checkLaunchFingerprint(binding.root_path, config.revision, command)
        : await launchFingerprint(binding.root_path, config.revision, command);
    const scope = this.sharedConfig.projectScope(projectId)!;
    let reviewedAt: string | null = null;
    try {
      const content = this.sharedConfig.execution(scope, kind, commandId, command, command.argv);
      if (content)
        reviewedAt = this.sharedConfig.decisions.version(content.reviewRef)?.reviewedAt ?? null;
      else reviewedAt = config.createdAt;
    } catch (error) {
      if (!(error instanceof ContentReviewRequired)) throw error;
    }
    return {
      command,
      configRevision: config.revision,
      fingerprint,
      trustedAt: reviewedAt,
    };
  }

  registerPersonalMcp(projectId: string, server: RegisteredMcpServer) {
    const scope = this.sharedConfig.projectScope(projectId);
    if (!scope) throw new ContentReviewRequired();
    this.sharedConfig.decisions.registerPersonal(
      scope,
      'mcp',
      server.id,
      server,
      server.transport === 'stdio' ? server.argv : server.id,
      server.sourcePackageHash ? 'package' : 'personal',
    );
  }

  private async reviewTree(scope: ContentScope) {
    if (scope.copyGeneration === 0 && scope.sessionId) {
      const capture = await this.directStore(scope.sessionId).capture(
        scope.root,
        this.binding(scope.projectId)?.is_git === 1,
        boundedFile,
      );
      return capture.tree;
    }
    return this.snapshotTree(scope.root);
  }

  async mcpContent(
    projectId: string,
    server: RegisteredMcpServer,
    fingerprint: string,
    sessionId?: string,
    options: { owner?: ContentLaunchOwner; candidate?: SharedRegistrationPreview } = {},
  ) {
    const binding = this.sharedConfig.projectScope(projectId);
    if (!binding) throw new ContentReviewRequired();
    const source = this.sharedConfig.decisions.source(binding, 'mcp', server.id, server);
    if (source && (source.scope_key !== binding.key || !source.trusted_at))
      throw new ToolRefusal('CAPABILITY_DENIED', 'MCP registration was revoked');
    const scope = sessionId ? await this.reviewTarget(sessionId) : binding;
    if (scope.projectId !== projectId)
      throw new ToolRefusal('CAPABILITY_DENIED', 'MCP project changed');
    const needsTree =
      server.transport === 'stdio' &&
      options.owner &&
      (scope.copyGeneration !== 0 ||
        this.sharedConfig.view(scope, options.candidate).entries['mcp:' + server.id]?.dynamic);
    const tree = needsTree && scope.sessionId ? await this.reviewTree(scope) : undefined;
    const complete = this.sharedConfig.execution(
      scope,
      'mcp',
      server.id,
      server,
      server.transport === 'stdio' ? server.argv : server.id,
      { ...options, tree },
    );
    if (complete) return complete;
    const exact = this.sharedConfig.decisions.source(binding, 'mcp-launch', server.id, fingerprint);
    if (exact?.scope_key !== binding.key || !exact.trusted_at)
      throw new ToolRefusal('CAPABILITY_DENIED', 'MCP launch requires current fingerprint trust');
    return null;
  }

  private async mcpTrustAt(
    projectId: string,
    server: RegisteredMcpServer,
    fingerprint: string,
    sessionId?: string,
  ) {
    try {
      const evidence = await this.mcpContent(projectId, server, fingerprint, sessionId);
      const scope = this.sharedConfig.projectScope(projectId)!;
      if (evidence?.source === 'repository')
        return this.sharedConfig.decisions.version(evidence.reviewRef)?.reviewedAt ?? null;
      return (
        this.sharedConfig.decisions.source(
          scope,
          evidence ? 'mcp' : 'mcp-launch',
          server.id,
          evidence ? server : fingerprint,
        )?.trusted_at ?? null
      );
    } catch (error) {
      if (error instanceof ToolRefusal) return null;
      throw error;
    }
  }

  async mcpFingerprint(root: string, revision: number, server: RegisteredMcpServer) {
    return server.transport === 'stdio'
      ? (
          await launchFingerprint(
            root,
            revision,
            server,
            server.browser ? [server.browser.executablePath] : [],
          )
        ).fingerprint
      : sha256(Buffer.from(canonicalJson({ revision, server })));
  }

  async inspectMcpServer(projectId: string, serverId: string, revision?: number) {
    const binding = this.binding(projectId);
    if (!binding) throw new WorkspaceError('TARGET_NOT_FOUND', 'this project has no folder');
    const config =
      revision === undefined
        ? this.projectTools.latest(projectId)
        : this.projectTools.get(projectId, revision);
    const server = config?.mcpServers?.find((server) => server.id === serverId);
    if (!config || !server) throw new WorkspaceError('TARGET_NOT_FOUND', 'no such registered tool');
    const fingerprint = await this.mcpFingerprint(binding.root_path, config.revision, server);
    return {
      server,
      configRevision: config.revision,
      fingerprint,
      trustedAt: await this.mcpTrustAt(projectId, server, fingerprint),
    };
  }

  async mcpProbeContext(projectId: string, serverId: string, revision: number, sessionId?: string) {
    const inspected = await this.inspectMcpServer(projectId, serverId, revision);
    if (this.projectTools.latest(projectId)?.revision !== revision)
      throw new WorkspaceError('REVISION_CONFLICT', 'project tool revision changed');
    if (inspected.server.transport === 'http')
      return { ...inspected, cwd: undefined, workspaceIdentity: null };
    const scope = this.sharedConfig.workspaceScope(projectId, sessionId);
    const identity = await stat(scope.root);
    const fingerprint = await this.mcpFingerprint(scope.root, revision, inspected.server);
    return {
      ...inspected,
      fingerprint,
      trustedAt: await this.mcpTrustAt(projectId, inspected.server, fingerprint, sessionId),
      cwd: scope.root,
      workspaceIdentity: sha256(
        Buffer.from(
          canonicalJson({
            sessionId: sessionId ?? null,
            binding: scope.bindingId,
            dev: identity.dev,
            ino: identity.ino,
          }),
        ),
      ),
    };
  }

  async trustMcpServer(
    projectId: string,
    serverId: string,
    fingerprint: string,
    trusted: boolean,
    sessionId?: string,
  ) {
    if (trusted) {
      const inspected = sessionId
        ? await this.mcpProbeContext(
            projectId,
            serverId,
            this.projectTools.latest(projectId)?.revision ?? 0,
            sessionId,
          )
        : await this.inspectMcpServer(projectId, serverId);
      if (
        inspected.fingerprint !== fingerprint ||
        this.projectTools.latest(projectId)?.revision !== inspected.configRevision
      )
        throw new WorkspaceError('REVISION_CONFLICT', 'launch fingerprint changed');
    }
    const scope = this.sharedConfig.projectScope(projectId);
    if (!scope) throw new ContentReviewRequired();
    const server = this.projectTools.latest(projectId)?.mcpServers?.find((s) => s.id === serverId);
    if (!server) throw new WorkspaceError('TARGET_NOT_FOUND', 'No registered MCP server');
    const source = this.sharedConfig.decisions.source(scope, 'mcp', serverId, server);
    const trustedAt = trusted ? this.clock.nowIso() : null;
    if (source)
      this.sharedConfig.decisions.source(scope, 'mcp', serverId, server, source.source, trustedAt);
    else
      this.sharedConfig.decisions.source(
        scope,
        'mcp-launch',
        serverId,
        fingerprint,
        'reviewed',
        trustedAt,
      );
    return { fingerprint, trustedAt };
  }

  async runtimeMcp(
    runId: string,
    selection: CheckExecution['selection'],
    request?: { serverId?: string; owner?: ContentLaunchOwner },
  ) {
    const folder = this.runFolder(runId);
    if (!folder)
      throw new ToolRefusal('CAPABILITY_DENIED', 'The project workspace is unavailable.');
    const { root, sessionId } = folder;
    const { config, scope } =
      folder.mode === 'copy'
        ? this.projectToolContext({ runId, selection })
        : this.selectedProjectTools(
            this.sharedConfig.workspaceScope(selection.projectId, sessionId),
            selection,
          );
    const servers: {
      server: RegisteredMcpServer;
      fingerprint: string;
      content: RegisteredExecutionRecord | null;
    }[] = [];
    for (const id of selection.mcpServerIds ?? []) {
      const server = config.mcpServers?.find((server) => server.id === id);
      if (!server || server.enabled === false)
        throw new ToolRefusal('CAPABILITY_DENIED', 'MCP server is not selected');
      const fingerprint = await this.mcpFingerprint(root, config.revision, server);
      const requested = request?.serverId === id;
      const content = await this.mcpContent(
        selection.projectId,
        server,
        fingerprint,
        sessionId,
        requested && request?.owner ? { owner: request.owner } : {},
      ).catch(async (error: unknown) => {
        if (requested || !(error instanceof ContentReviewRequired)) throw error;
        if (request?.owner && !request.serverId)
          await this.mcpContent(selection.projectId, server, fingerprint, sessionId, {
            owner: request.owner,
          }).catch(() => null);
        return undefined;
      });
      if (content === undefined) continue;
      servers.push({ server, fingerprint, content });
    }
    return { cwd: root, servers, scopeKey: scope.key };
  }

  async skipRepositorySkills(
    owner: Extract<ContentLaunchOwner, { runId: string }>,
    workspaceRef?: WorkspaceRef,
  ) {
    const folder = this.runFolder(owner.runId, workspaceRef);
    if (folder)
      this.sharedConfig.skippedSkills(
        this.sharedConfig.sessionScope(folder.sessionId, undefined, undefined, true),
        owner,
      );
  }

  workingDirectoryForRun(runId: string, workspaceRef?: WorkspaceRef): string | null {
    const found = this.worktreeOfRun(runId, workspaceRef);
    if (!found) return null;
    const session = this.db
      .prepare('SELECT project_id FROM work_sessions WHERE id = ?')
      .get(found.sessionId) as { project_id: string } | undefined;
    const binding = session ? this.binding(session.project_id) : null;
    if (!binding || binding.id !== found.row.binding_id || !existsSync(found.row.worktree_path))
      throw new ToolRefusal('CAPABILITY_DENIED', 'working copy unavailable');
    return found.row.worktree_path;
  }

  private worktree(sessionId: string): WorktreeRow | null {
    const row = this.db
      .prepare('SELECT * FROM session_worktrees WHERE session_id = ? AND removed_at IS NULL')
      .get(sessionId) as WorktreeRow | undefined;
    if (!row || row.worktree_path === join(this.worktreeRoot, row.binding_id, sessionId))
      return row ?? null;
    return { ...row, worktree_path: windowsPathSpelling(row.worktree_path) };
  }

  private availableWorktree(sessionId: string) {
    const row = this.worktree(sessionId);
    if (row?.pinned_head_tree && !canonicalEditorWorktree(this.worktreeRoot, row.worktree_path))
      return null;
    return row;
  }

  worktreeView(sessionId: string): WorktreeView | null {
    const row = this.worktree(sessionId);
    return row
      ? {
          sessionId,
          bindingId: row.binding_id,
          copyGeneration: row.copy_generation,
          baseCommit: row.base_commit,
          createdAt: row.created_at,
          removedAt: row.removed_at,
          reviewed: row.reviewed_tree !== null,
          missing: !existsSync(row.worktree_path),
          setup: this.setups.latest(sessionId, row.copy_generation),
        }
      : null;
  }

  private isReviewSession(sessionId: string) {
    return Boolean(
      this.db
        .prepare('SELECT 1 FROM work_sessions WHERE id=? AND review_pr_origin_json IS NOT NULL')
        .get(sessionId),
    );
  }

  assertReviewWritable(sessionId: string) {
    if (this.isReviewSession(sessionId))
      throw new WorkspaceError(
        'CAPABILITY_DENIED',
        'This action is unavailable in a PR review session',
      );
  }

  withReviewCopy<T>(sessionId: string, work: () => Promise<T>) {
    const row = this.worktree(sessionId);
    if (!row?.pinned_head_tree)
      throw new WorkspaceError('TARGET_NOT_FOUND', 'No pinned review copy');
    return this.lease(row.worktree_path, work);
  }

  async setupNewCopy(sessionId: string): Promise<SetupSummary | null> {
    try {
      return await this.setups.startForNewCopy(sessionId, hasReviewOrigin(this.db, sessionId));
    } catch {
      return null;
    }
  }

  requireSetup(sessionId: string, signal: AbortSignal) {
    return this.setups.requireReady(sessionId, signal);
  }

  async startSetup(sessionId: string, input: { operationId: string; target: WorkspaceTarget }) {
    return this.setups.start(sessionId, input);
  }

  stopSetup(sessionId: string, operationId: string, target: WorkspaceTarget) {
    return this.setups.stop(sessionId, operationId, target);
  }

  setupDetail(sessionId: string, operationId: string): SetupDetail {
    return this.setups.detail(sessionId, operationId);
  }

  setupRunning(sessionId: string): boolean {
    return this.setups.running(sessionId);
  }

  setupEnvironment(sessionId: string) {
    if (!hasReviewOrigin(this.db, sessionId)) return undefined;
    const setup = this.worktreeView(sessionId)?.setup;
    if (setup?.state === 'running') return { setup: { state: 'running' as const, reason: null } };
    if (setup && setup.state !== 'succeeded')
      return { setup: { state: 'failed' as const, reason: setup.reason ?? setup.state } };
    return undefined;
  }

  setupHolder(sessionId: string) {
    return hasReviewOrigin(this.db, sessionId) ? null : this.setups.holder(sessionId);
  }

  async resolvePreviewRoot(
    sessionId: string,
    runId?: string,
    workspaceRef?: WorkspaceRef,
  ): Promise<string> {
    const row =
      workspaceRef && runId
        ? this.worktreeOfRun(runId, workspaceRef)?.row
        : this.availableWorktree(sessionId);
    if (!row) throw new WorkspaceError('TARGET_NOT_FOUND', 'this session has no working copy');
    if (!this.db.prepare('SELECT 1 FROM workspace_bindings WHERE id=?').get(row.binding_id))
      throw new WorkspaceError('CAPABILITY_DENIED', 'the project folder is no longer linked');
    const root = await realpath(row.worktree_path);
    if ((await lstat(row.worktree_path)).isSymbolicLink() || root !== resolve(row.worktree_path))
      throw new WorkspaceError('CAPABILITY_DENIED', 'the working copy identity changed');
    const relativeRoot = relative(this.worktreeRoot, root);
    if (!relativeRoot || relativeRoot.startsWith('..') || isAbsolute(relativeRoot))
      throw new WorkspaceError('CAPABILITY_DENIED', 'the working copy identity changed');
    return root;
  }

  async desktopEditorTarget(
    sessionId: string,
    expectedGeneration: number,
    expectedBindingId: string,
  ): Promise<DesktopEditorTarget> {
    const missing = { ok: false, reason: 'worktree_missing' } as const;
    const current = (): DesktopEditorRefusal | { ok: true; path: string; original: string } => {
      const row = this.worktree(sessionId);
      if (!row || this.disposing || this.removingWorktrees.has(sessionId)) return missing;
      const binding = this.bindingOfSession(sessionId);
      if (!binding || binding.id !== row.binding_id) return missing;
      if (row.binding_id !== expectedBindingId || row.copy_generation !== expectedGeneration)
        return { ok: false, reason: 'generation_mismatch' };
      const path = join(this.worktreeRoot, binding.id, row.session_id);
      return path === row.worktree_path ? { ok: true, path, original: binding.root_path } : missing;
    };
    const copy = current();
    if (!copy.ok) return copy;
    const path = canonicalEditorWorktree(this.worktreeRoot, copy.path);
    if (!path) return missing;
    const registered = await registeredEditorWorktree(path, copy.original);
    const checked = current();
    if (!checked.ok) return checked;
    return registered &&
      checked.original === copy.original &&
      canonicalEditorWorktree(this.worktreeRoot, checked.path) === path
      ? { ok: true, path }
      : missing;
  }

  async createWorktree(
    sessionId: string,
    projectId: string,
    baseCommit?: string,
    options: CopyOptions = {},
  ): Promise<WorktreeView> {
    await this.prepareWorktree(sessionId, projectId, baseCommit, options);
    return this.worktreeView(sessionId) as WorktreeView;
  }

  private async prepareWorktree(
    sessionId: string,
    projectId: string,
    baseCommit: string | undefined,
    options: CopyOptions & { checkIds?: string[] },
    remember?: (copy: PreparedScheduleCopy) => void,
  ) {
    this.assertReviewWritable(sessionId);
    if (baseCommit !== undefined && !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(baseCommit))
      throw new WorkspaceError('SCHEMA_INVALID', 'a full commit hash is required');
    const binding = this.binding(projectId);
    if (!binding)
      throw new WorkspaceError('TARGET_NOT_FOUND', 'link a folder to the project first');
    if (!binding.is_git)
      throw new WorkspaceError('CAPABILITY_DENIED', 'working copies need a Git repository');
    if (this.worktree(sessionId))
      throw new WorkspaceError('REVISION_CONFLICT', 'this session already has a working copy');
    const carry = options.source === 'working_tree';
    if (
      carry &&
      (options.draft || remember || baseCommit !== undefined || hasReviewOrigin(this.db, sessionId))
    )
      throw new WorktreeSourceError('source_head');
    const protectedCheckout = carry || options.draft || hasReviewOrigin(this.db, sessionId);
    const env = protectedCheckout ? await this.draftGitEnvironment(binding.root_path) : undefined;
    if (options.baseRef) baseCommit = await resolveGitBranch(binding.root_path, options.baseRef);
    let head: string;
    try {
      head = await gitText(
        binding.root_path,
        ['rev-parse', '--verify', `${baseCommit ?? 'HEAD'}^{commit}`],
        env,
      );
    } catch {
      throw new WorkspaceError(
        'SCHEMA_INVALID',
        'the repository does not contain the requested commit',
      );
    }
    const path = join(this.worktreeRoot, binding.id, sessionId);
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    if ((options.draft || options.beforeAdd) && existsSync(path))
      throw new WorkspaceError('REVISION_CONFLICT', 'REVISION_CONFLICT');
    const title =
      options.branchTitle ??
      (
        this.db.prepare('SELECT title FROM work_sessions WHERE id=?').get(sessionId) as
          | { title: string }
          | undefined
      )?.title ??
      '';
    const branch = await freeBranch(binding.root_path, paddockBranch(title, sessionId));
    const tree = await gitText(binding.root_path, ['rev-parse', `${head}^{tree}`], env);
    if (options.checkIds?.length)
      await this.sharedConfig.previewCopyChecks(projectId, tree, options.checkIds);
    const copy: PreparedScheduleCopy = {
      sessionId,
      projectId,
      bindingId: binding.id,
      original: binding.root_path,
      path,
      head,
      tree,
      branch,
      setupRevision: binding.setup_revision,
    };
    if (carry && env) {
      const identity = this.folderIdentity(binding.root_path);
      return this.lease(binding.root_path, () =>
        this.workspaceAccess.captureDraft(
          accessKey(binding.root_path),
          sessionId,
          'worktree_' + sessionId,
          async () => {
            const current = () => {
              const currentBinding = this.bindingOfSession(sessionId);
              if (
                this.disposing ||
                this.worktree(sessionId) ||
                !currentBinding ||
                currentBinding.id !== binding.id ||
                this.folderIdentity(currentBinding.root_path) !== identity
              )
                throw new WorktreeSourceError('source_changed');
            };
            const generation =
              (this.db
                .prepare<[string], { copy_generation: number }>(
                  'SELECT copy_generation FROM session_worktrees WHERE session_id=?',
                )
                .get(sessionId)?.copy_generation ?? 0) + 1;
            const snapshot = await copySource(
              { ...copy, generation },
              env,
              this.forbidden,
              current,
            );
            const seeded = { ...copy, tree: snapshot.tree };
            current();
            this.db
              .transaction(() => {
                this.registerWorktree(seeded);
                this.saveCopyLineage(
                  sessionId,
                  this.worktree(sessionId)!,
                  identity,
                  snapshot.tree,
                  snapshot.tree,
                  [],
                );
              })
              .immediate();
            this.previewCandidates.refresh(sessionId);
            return seeded;
          },
        ),
      );
    }
    options.beforeAdd?.(copy);
    remember?.(copy);
    if (options.draft) this.registerWorktree(copy);
    await git(
      binding.root_path,
      ['worktree', 'add', ...(options.draft ? ['--no-checkout'] : []), '-b', branch, path, head],
      { env },
    );
    if (!options.draft) {
      await this.pin(path, `refs/corral/${sessionId}/base`, tree);
      if (remember) {
        await this.pin(path, `refs/corral/${sessionId}/generations/1/common`, tree);
      } else {
        this.registerWorktree(copy);
        await this.recordCopyLineage(sessionId, binding.root_path, head);
        this.previewCandidates.refresh(sessionId);
      }
    }
    return copy;
  }

  private registerWorktree({
    sessionId,
    bindingId,
    path,
    head,
    tree,
    branch,
  }: PreparedScheduleCopy) {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO session_worktrees (session_id, binding_id, worktree_path,
           base_commit, base_tree, reviewed_tree, created_at, removed_at, copy_generation,
           last_observed_branch, created_branch)
         VALUES (?, ?, ?, ?, ?, NULL, ?, NULL,
           COALESCE((SELECT copy_generation+1 FROM session_worktrees WHERE session_id=?),1), ?, ?)`,
      )
      .run(sessionId, bindingId, path, head, tree, this.clock.nowIso(), sessionId, branch, branch);
  }

  async prepareScheduledCopy(
    sessionId: string,
    projectId: string,
    title: string,
    signal: AbortSignal,
    remember: (copy: PreparedScheduleCopy) => void,
    checkIds: string[] = [],
  ) {
    const copy = await this.prepareWorktree(
      sessionId,
      projectId,
      undefined,
      { branchTitle: title, checkIds },
      (value) => {
        signal.throwIfAborted();
        remember(value);
        this.scheduleCopies.set(sessionId, value);
      },
    );
    signal.throwIfAborted();
    await this.setups.startForNewCopy(sessionId);
    await this.setups.requireReady(sessionId, signal);
    signal.throwIfAborted();
    const startTree = await this.lease(copy.path, () => this.snapshotTree(copy.path));
    return { copy, startTree };
  }

  publishScheduledCopy(copy: PreparedScheduleCopy) {
    const current = this.binding(copy.projectId);
    if (
      !current ||
      current.id !== copy.bindingId ||
      current.root_path !== copy.original ||
      current.setup_revision !== copy.setupRevision ||
      !canonicalEditorWorktree(this.worktreeRoot, copy.path)
    )
      throw new WorkspaceError('REVISION_CONFLICT', 'The scheduled working copy changed.');
    this.registerWorktree(copy);
    this.saveCopyLineage(
      copy.sessionId,
      this.worktree(copy.sessionId)!,
      this.folderIdentity(copy.original),
      copy.tree,
      copy.tree,
      [],
    );
    this.previewCandidates.refresh(copy.sessionId);
    this.scheduleCopies.delete(copy.sessionId);
  }

  async discardScheduledCopy(copy: PreparedScheduleCopy) {
    this.scheduleCopies.delete(copy.sessionId);
    if (
      this.worktree(copy.sessionId) ||
      join(this.worktreeRoot, copy.bindingId, copy.sessionId) !== copy.path
    )
      return;
    const setup = this.setups.latest(copy.sessionId, 1);
    if (setup && ['running', 'uncertain'].includes(setup.state)) {
      const stopped = await this.setups.stop(copy.sessionId, setup.operationId, {
        hostId: this.hostId,
        projectId: copy.projectId,
        bindingId: copy.bindingId,
        sessionId: copy.sessionId,
        copyGeneration: 1,
      });
      if (stopped.state === 'uncertain' || stopped.state === 'running') return false;
    }
    return this.discardUnregisteredCopy(copy, true);
  }

  async discardUnregisteredCopy(copy: PreparedScheduleCopy, force = false) {
    if (
      this.worktree(copy.sessionId) ||
      join(this.worktreeRoot, copy.bindingId, copy.sessionId) !== copy.path
    )
      return false;
    if (!existsSync(copy.path)) return;
    if (
      !canonicalEditorWorktree(this.worktreeRoot, copy.path) ||
      !(await registeredEditorWorktree(copy.path, copy.original))
    )
      return false;
    const branch = await gitText(copy.path, ['symbolic-ref', '--short', '-q', 'HEAD']).catch(
      () => '',
    );
    if (branch !== copy.branch) return false;
    await git(copy.original, ['worktree', 'remove', ...(force ? ['--force'] : []), copy.path]);
    await git(copy.original, [
      'update-ref',
      '-d',
      `refs/corral/${copy.sessionId}/base`,
      copy.tree,
    ]).catch(() => undefined);
    await git(copy.original, [
      'update-ref',
      '-d',
      `refs/corral/${copy.sessionId}/generations/1/common`,
      copy.tree,
    ]).catch(() => undefined);
    await git(copy.original, ['update-ref', '-d', `refs/heads/${copy.branch}`, copy.head]).catch(
      () => undefined,
    );
  }

  folderIdentity(root: string) {
    const canonical = realpathSync.native(root);
    const { dev, ino, birthtimeMs } = statSync(canonical);
    return sha256(Buffer.from(canonicalJson({ root: canonical, dev, ino, birthtimeMs })));
  }

  private async recordCopyLineage(
    sessionId: string,
    original: string,
    head: string,
    parentId?: string,
    seed?: { tree: string; checkpointId?: string },
  ) {
    const row = this.worktree(sessionId);
    if (!row) return;
    const originalId = this.folderIdentity(original);
    const point =
      parentId && seed?.checkpointId
        ? this.db
            .prepare<
              [string, string, string],
              { generation: number; observation: number; baseline_seq: number }
            >(`SELECT t.generation,s.rowid AS observation,t.baseline_seq
      FROM result_checkpoint_targets t JOIN file_checkpoints p ON p.id=t.checkpoint_id
      JOIN run_snapshots s ON s.run_id=p.run_id AND s.session_id=p.session_id AND s.phase=CASE p.kind WHEN 'before_run' THEN 'start' WHEN 'after_run' THEN 'end' END
      WHERE p.id=? AND p.session_id=? AND s.tree=? AND json_extract(p.manifest_json,'$.tree')=s.tree`)
            .get(seed.checkpointId, parentId, seed.tree)
        : null;
    const parent =
      point && parentId
        ? { session_id: parentId, copy_generation: point.generation }
        : parentId && !seed?.checkpointId
          ? this.availableWorktree(parentId)
          : null;
    const ancestor =
      parent &&
      this.db
        .prepare<
          [string, number, string, string],
          { common_tree: string | null; lineage_json: string }
        >(
          'SELECT common_tree,lineage_json FROM result_copy_lineage WHERE session_id=? AND generation=? AND binding_id=? AND original_id=?',
        )
        .get(parent.session_id, parent.copy_generation, row.binding_id, originalId);
    const lineage: import('@corral/contracts').BundleLineage[] = ancestor
      ? JSON.parse(ancestor.lineage_json)
      : [];
    if (parent) {
      const throughObservation =
        point?.observation ??
        this.db
          .prepare<[string], { n: number }>(
            'SELECT COALESCE(MAX(rowid),0) n FROM run_snapshots WHERE session_id=?',
          )
          .get(parent.session_id)!.n;
      lineage.push({
        sessionId: parent.session_id,
        copyGeneration: parent.copy_generation,
        throughObservation,
        throughBaseline:
          point?.baseline_seq ??
          this.db
            .prepare<[], { n: number }>(
              'SELECT COALESCE(MAX(seq),0) n FROM run_integration_baselines',
            )
            .get()!.n,
      });
    }
    const base = parentId
      ? (ancestor?.common_tree ?? null)
      : await gitText(original, ['merge-base', 'HEAD', head]).then(
          (commit) => gitText(original, ['rev-parse', commit + '^{tree}']),
          () => null,
        );
    if (base)
      await this.pin(
        original,
        `refs/corral/${sessionId}/generations/${row.copy_generation}/common`,
        base,
      );
    this.saveCopyLineage(sessionId, row, originalId, base, seed?.tree ?? row.base_tree, lineage);
  }

  private saveCopyLineage(
    sessionId: string,
    row: WorktreeRow,
    originalId: string,
    base: string | null,
    seedTree: string,
    lineage: import('@corral/contracts').BundleLineage[],
  ) {
    this.db
      .prepare('INSERT OR REPLACE INTO result_copy_lineage VALUES(?,?,?,?,?,?,?)')
      .run(
        sessionId,
        row.copy_generation,
        row.binding_id,
        originalId,
        base,
        seedTree,
        canonicalJson(lineage),
      );
  }

  recordRunTarget(runId: string, sessionId: string) {
    if (!this.db.prepare('SELECT 1 FROM runs WHERE id=?').get(runId)) return;
    const access = this.runAccess.get(runId);
    const direct = this.directRuns.get(runId);
    const row = access ? this.availableWorktree(sessionId) : null;
    const binding = this.bindingOfSession(sessionId);
    const projectId = this.db
      .prepare<[string], { project_id: string }>('SELECT project_id FROM work_sessions WHERE id=?')
      .get(sessionId)?.project_id;
    if (!projectId) return;
    const target = row
      ? this.documentTarget(sessionId).target
      : direct && binding
        ? {
            kind: 'original',
            sessionId,
            projectId: binding.project_id,
            hostId: this.hostId,
            bindingId: binding.id,
            identity: this.folderIdentity(binding.root_path),
          }
        : null;
    const review = hasReviewOrigin(this.db, sessionId);
    const source = review && row ? 'pr_review' : row ? 'worktree' : direct ? 'direct' : 'none';
    const lineage = row
      ? this.db
          .prepare<[string, number], { lineage_json: string }>(
            'SELECT lineage_json FROM result_copy_lineage WHERE session_id=? AND generation=?',
          )
          .get(sessionId, row.copy_generation)
      : undefined;
    const copy = row ? this.copyOf(sessionId) : null;
    const origin = copy?.reviewPrOrigin;
    const comparison = origin
      ? {
          baseTree: copy.baseTree,
          headTree: copy.pinnedHeadTree,
          headSha: origin.headSha,
          baseSha: origin.baseSha,
          mergeBase: origin.mergeBase,
        }
      : null;
    const unconfirmed = this.ownerUnconfirmed(
      runId,
      sessionId,
      access?.worktree_key ?? direct?.key ?? null,
    );
    this.db
      .prepare(
        'INSERT INTO result_run_targets(run_id,session_id,source,target_json,lineage_json,comparison_json,original_id,copy_identity,project_id,observation_id,owner_unconfirmed) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
      )
      .run(
        runId,
        sessionId,
        source,
        target ? canonicalJson(target) : null,
        lineage?.lineage_json ?? '[]',
        comparison ? canonicalJson(comparison) : null,
        binding && (row || direct) ? this.folderIdentity(binding.root_path) : null,
        row ? this.folderIdentity(row.worktree_path) : null,
        projectId,
        'end_' + sha256(Buffer.from(canonicalJson([sessionId, runId]))),
        Number(unconfirmed),
      );
  }

  private ownerUnconfirmed(runId: string, sessionId: string, key: string | null) {
    return (
      (key !== null &&
        this.workspaceAccess
          .ownersAt(key)
          .some(
            (owner) =>
              owner.state === 'uncertain' &&
              !(owner.owner_kind === 'run' && owner.owner_id === runId),
          )) ||
      this.db
        .prepare("SELECT 1 FROM file_operations WHERE session_id=? AND state='uncertain' LIMIT 1")
        .get(sessionId) !== undefined
    );
  }

  private markOwnerUnconfirmed(runId: string, sessionId: string, key: string | null) {
    if (this.ownerUnconfirmed(runId, sessionId, key))
      this.db
        .prepare('UPDATE result_run_targets SET owner_unconfirmed=1 WHERE run_id=?')
        .run(runId);
  }
  private ownsResultCopy(runId: string, row: WorktreeRow) {
    const admitted = this.db
      .prepare<
        [string, string, number],
        { copy_identity: string }
      >(`SELECT copy_identity FROM result_run_targets
      WHERE run_id=? AND session_id=? AND json_extract(target_json,'$.copyGeneration')=?`)
      .get(runId, row.session_id, row.copy_generation);
    if (!admitted?.copy_identity) return false;
    try {
      return admitted.copy_identity === this.folderIdentity(row.worktree_path);
    } catch {
      return false;
    }
  }
  captureRunEnd(runId: string) {
    const access = this.runAccess.get(runId);
    if (!access || access.state !== 'active') return undefined;
    const row = this.availableWorktree(access.session_id);
    if (!row || row.copy_generation !== access.copy_generation || !this.ownsResultCopy(runId, row))
      return undefined;
    const capture = this.snapshotRun(runId, access.session_id, 'end');
    this.endCaptures.set(runId, capture);
    return capture;
  }
  waitRunEnd(runId: string) {
    return this.endCaptures.get(runId);
  }
  recordRunEnd(runId: string, tree: string | null) {
    const row = this.db
      .prepare<[string], RunEvidenceRow>('SELECT * FROM result_run_targets WHERE run_id=?')
      .get(runId);
    if (!row) return;
    const binding = row.source === 'direct' ? this.bindingOfSession(row.session_id) : null;
    this.markOwnerUnconfirmed(
      runId,
      row.session_id,
      this.runAccess.get(runId)?.worktree_key ??
        (binding && existsSync(binding.root_path) ? accessKey(binding.root_path) : null),
    );
    const direct = row.source === 'direct' ? readDirectObservations(this.db, row) : null;
    this.db
      .prepare(`UPDATE result_run_targets SET end_confirmed=1,direct_json=?,
      end_tree=CASE WHEN start_tree IS NOT NULL AND EXISTS(SELECT 1 FROM run_snapshots s WHERE s.run_id=result_run_targets.run_id AND s.session_id=result_run_targets.session_id AND s.phase='end' AND s.tree=?) THEN ? END WHERE run_id=?`)
      .run(direct ? canonicalJson(direct) : null, tree, tree, runId);
    if (tree && row.source === 'worktree') enqueueCapture(this.db, runId, this.clock.nowIso());
  }
  async retainedRunIntervals(rows: readonly RunEvidenceRow[]) {
    const first = rows[0];
    if (!first) return null;
    for (const row of rows) {
      if (row.session_id !== first.session_id || row.original_id !== first.original_id) return null;
      const pending = this.waitRunEnd(row.run_id);
      if (pending) await pending.catch(() => null);
    }
    const root = this.retainedDirectory(first.session_id, first.original_id);
    if (!root) return null;
    const saved = this.db.prepare(
      `SELECT 1 FROM result_run_targets r
       JOIN run_snapshots b ON b.run_id=r.run_id AND b.session_id=r.session_id
         AND b.phase='start' AND b.tree=r.start_tree
       JOIN run_snapshots e ON e.run_id=r.run_id AND e.session_id=r.session_id
         AND e.phase='end' AND e.tree=r.end_tree
       WHERE r.session_id=? AND r.run_id=? AND r.end_confirmed=1 AND r.source IN ('worktree','pr_review')
         AND r.start_tree=? AND r.end_tree=? AND r.original_id=? AND r.source=?
         AND r.target_json IS ? AND r.owner_unconfirmed=?`,
    );
    const batchSize = 32;
    for (let offset = 0; offset < rows.length; offset += batchSize) {
      const refs: string[] = [];
      const expected: string[] = [];
      for (const row of rows.slice(offset, offset + batchSize)) {
        if (
          !row.start_tree ||
          !row.end_tree ||
          !saved.get(
            row.session_id,
            row.run_id,
            row.start_tree,
            row.end_tree,
            row.original_id,
            row.source,
            row.target_json,
            row.owner_unconfirmed,
          )
        )
          return null;
        const ref = `refs/corral/${row.session_id}/runs/${row.run_id}`;
        refs.push(`${ref}/start^{tree}`, `${ref}/end^{tree}`);
        expected.push(row.start_tree, row.end_tree);
      }
      const retained = await gitText(
        root,
        ['rev-parse', '--revs-only', ...refs, '--'],
        treeEnv,
      ).catch(() => null);
      if (retained !== expected.join('\n')) return null;
    }
    return root;
  }
  async sealedRunEnd(
    sessionId: string,
    runId: string,
    { checkpoint: includeCheckpoint = true }: { checkpoint?: boolean } = {},
  ): Promise<{
    target: WorkspaceTarget;
    tree: string;
    checkpointId: string | null;
    manifestHash: string | null;
  } | null> {
    await this.waitRunEnd(runId)?.catch(() => null);
    const saved = this.db
      .prepare<[string, string], { tree: string; target_json: string; original_id: string }>(
        `SELECT r.end_tree tree,r.target_json,r.original_id FROM result_run_targets r JOIN run_snapshots s ON s.run_id=r.run_id AND s.session_id=r.session_id AND s.phase='end' AND s.tree=r.end_tree WHERE r.session_id=? AND r.run_id=? AND r.end_confirmed=1 AND r.source IN ('worktree','pr_review')`,
      )
      .get(sessionId, runId);
    if (!saved) return null;
    const root = this.retainedDirectory(sessionId, saved.original_id);
    if (!root) return null;
    const retained = (ref: string) =>
      gitText(root, ['--no-replace-objects', 'rev-parse', '--verify', ref + '^{tree}'], {
        GIT_NO_LAZY_FETCH: '1',
      }).catch(() => null);
    if ((await retained(`refs/corral/${sessionId}/runs/${runId}/end`)) !== saved.tree) return null;
    const point =
      includeCheckpoint &&
      this.checkpoints(sessionId).find(
        (p) =>
          p.runId === runId &&
          p.kind === 'after_run' &&
          p.state === 'ready' &&
          p.tree === saved.tree &&
          p.manifestHash,
      );
    let checkpoint: FileCheckpoint | null = null;
    if (point) {
      const { state: _state, pinned: _pinned, manifestHash, ...manifest } = point;
      if (
        sha256(Buffer.from(canonicalJson(manifest))) === manifestHash &&
        (await retained(this.checkpointRef(sessionId, point.checkpointId))) === saved.tree
      )
        checkpoint = point;
    }
    return {
      target: JSON.parse(saved.target_json),
      tree: saved.tree,
      checkpointId: checkpoint?.checkpointId ?? null,
      manifestHash: checkpoint?.manifestHash ?? null,
    };
  }
  async guardRunEndTarget<T>(
    row: RunEvidenceRow,
    observed: import('./restore-paths.ts').RestorePath[],
    commit: (db: Db) => T,
  ): Promise<TargetValidation<T>> {
    const sid = row.session_id;
    const expected = row.target_json ? JSON.parse(row.target_json) : null;
    const current = () => {
      if (
        !this.db
          .prepare(
            'SELECT 1 FROM result_run_targets r JOIN work_sessions s ON s.id=r.session_id AND s.project_id=r.project_id WHERE r.observation_id=? AND r.end_confirmed=1',
          )
          .get(row.observation_id)
      )
        return false;
      const mode = this.sessionFiles(sid).mode;
      if (row.source === 'none') return mode === 'none';
      const binding = this.bindingOfSession(sid);
      if (
        !binding ||
        binding.id !== expected?.bindingId ||
        this.hostId !== expected.hostId ||
        binding.project_id !== row.project_id ||
        this.folderIdentity(binding.root_path) !== row.original_id
      )
        return false;
      if (row.source === 'direct') return mode === 'direct';
      const copy = this.availableWorktree(sid);
      if (
        mode !== 'copy' ||
        !copy ||
        copy.copy_generation !== expected.copyGeneration ||
        this.folderIdentity(copy.worktree_path) !== row.copy_identity
      )
        return false;
      if (row.comparison_json) {
        const pr = this.copyOf(sid)?.reviewPrOrigin,
          comparison = JSON.parse(row.comparison_json);
        return (
          !!pr &&
          pr.headSha === comparison.headSha &&
          pr.baseSha === comparison.baseSha &&
          pr.mergeBase === comparison.mergeBase
        );
      }
      return true;
    };
    const write = (): TargetValidation<T> => {
      if (!current()) return { status: 'target_changed' };
      const value = commit(this.db);
      if (value instanceof Promise) throw new TypeError('Synchronous Run end commit required');
      return { status: 'current', value };
    };
    try {
      if (!current()) return { status: 'target_changed' };
    } catch {
      return { status: 'unavailable' };
    }
    if (row.source === 'none') return this.db.transaction(write).immediate();
    const root =
      row.source === 'direct'
        ? this.bindingOfSession(sid)!.root_path
        : this.availableWorktree(sid)!.worktree_path;
    const owner = { kind: 'user' as const, id: '@run-end/' + randomUUID() };
    try {
      this.workspaceAccess.acquire(owner, sid, root, true, expected.copyGeneration ?? 1);
    } catch {
      return { status: 'unavailable' };
    }
    const release = () =>
      this.db
        .prepare("DELETE FROM workspace_access WHERE owner_kind='user' AND owner_id=?")
        .run(owner.id);
    try {
      return await this.lease(root, async (): Promise<TargetValidation<T>> => {
        try {
          if (!current()) return { status: 'target_changed' };
          if (row.source === 'direct') {
            for (const path of observed) {
              const { image, bytes } = await observeOriginal(root, path.path);
              if (image.kind === 'unsupported') return { status: 'unavailable' };
              if (!path.after) {
                if (image.kind !== 'absent') return { status: 'target_changed' };
                continue;
              }
              if (
                !bytes ||
                image.mode !== path.after.mode ||
                createHash(path.after.oid.length === 64 ? 'sha256' : 'sha1')
                  .update('blob ' + bytes.length + '\0')
                  .update(bytes)
                  .digest('hex') !== path.after.oid
              )
                return { status: 'target_changed' };
            }
          } else if ((await this.snapshotTree(root)) !== row.end_tree)
            return { status: 'target_changed' };
        } catch {
          return { status: 'unavailable' };
        }
        return this.db
          .transaction(() => {
            release();
            return write();
          })
          .immediate();
      });
    } finally {
      release();
    }
  }
  retainedDirectory(sessionId: string, identity: string | null) {
    const binding = this.bindingOfSession(sessionId);
    if (!binding || !identity) return null;
    try {
      return this.folderIdentity(binding.root_path) === identity ? binding.root_path : null;
    } catch {
      return null;
    }
  }

  /** Removes the working copy (its files only); the original folder is not touched. */
  /**
   * What removing this copy would lose, read without changing anything: Git
   * changes in it, owners still holding it, unsent review comments, writes of unknown outcome and
   * runs not yet finished. Unsaved editor buffers and recovery drafts live in the client and are
   * added there. Removal is then confirmed for this exact copy generation.
   */
  async removalPlan(
    sessionId: string,
    checkDetachedHead = false,
  ): Promise<CopyRemovalPlan & { detachedHeadUnretained?: boolean }> {
    const row = this.worktree(sessionId);
    if (!row) throw new WorkspaceError('TARGET_NOT_FOUND', 'this session has no working copy');
    return this.lease(row.worktree_path, () => this.inspectRemoval(row, checkDetachedHead));
  }

  private inspectRemoval(row: WorktreeRow, checkDetachedHead: boolean) {
    return inspectCopyRemoval(
      row,
      checkDetachedHead,
      this.db,
      this.workspaceAccess,
      this.workbenchOperations,
      this.worktreeRoot,
    );
  }

  async worktreeCandidates(projectId: string): Promise<WorktreeCandidate[]> {
    const copies = this.db
      .prepare(`
      SELECT w.session_id, w.copy_generation, w.last_observed_branch, s.title
      FROM session_worktrees w JOIN work_sessions s ON s.id=w.session_id
      WHERE s.project_id=? AND w.removed_at IS NULL ORDER BY s.updated_at DESC, s.id
    `)
      .all(projectId) as {
      session_id: string;
      copy_generation: number;
      last_observed_branch: string | null;
      title: string;
    }[];
    const result: WorktreeCandidate[] = [];
    for (const copy of copies) {
      const id = copy.session_id;
      const plan = await this.removalPlan(id, true).catch(() => null);
      const current = this.worktree(id);
      if (!current || current.copy_generation !== copy.copy_generation) continue;

      const reasons = this.candidateProtections(id, current, plan);
      result.push({
        sessionId: id,
        title: copy.title,
        branch: plan?.git ? plan.branch : copy.last_observed_branch,
        copyGeneration: copy.copy_generation,
        status: reasons.length ? 'protected' : 'reclaimable',
        reasons,
      });
    }
    return result;
  }

  private candidateProtections(
    id: string,
    row: WorktreeRow,
    plan: Awaited<ReturnType<WorkspaceService['removalPlan']>> | null,
  ) {
    const reasons: WorktreeCandidate['reasons'] = [];
    if (plan) {
      for (const owner of plan.owners)
        reasons.push({
          kind:
            owner.state === 'uncertain'
              ? 'uncertain_owner'
              : owner.writer
                ? 'active_writer'
                : 'active_reader',
          ownerKind: owner.kind,
          ownerId: owner.id,
          ...(owner.operation ? { operation: owner.operation } : {}),
        });
      if (plan.missing) reasons.push({ kind: 'missing' });
      else if (!plan.git) reasons.push({ kind: 'read_failed' });
      else if (Object.values(plan.git).some((count) => count > 0))
        reasons.push({ kind: 'dirty', ...plan.git });
      if (plan.detachedHeadUnretained) reasons.push({ kind: 'detached_head' });
      if (plan.uncertainWrites)
        reasons.push({ kind: 'uncertain_write', count: plan.uncertainWrites });
      if (plan.openRuns.length) reasons.push({ kind: 'active_run', count: plan.openRuns.length });
      if (plan.draftComments) reasons.push({ kind: 'draft_comment', count: plan.draftComments });
    } else reasons.push({ kind: 'read_failed' });

    const retained = this.db
      .prepare(`
      SELECT count(*) AS n FROM file_checkpoints
      WHERE session_id=? AND state='ready' AND created_at>=?
        AND coalesce(json_extract(manifest_json, '$.target'),'working_copy')='working_copy'
    `)
      .get(id, row.created_at) as { n: number };
    if (retained.n) reasons.push({ kind: 'retained_checkpoint', count: retained.n });
    return reasons;
  }

  async removeWorktree(
    sessionId: string,
    expectedGeneration?: number,
    lossConfirmation?: string,
    cleanup?: {
      decide: (copy: string, original: string) => Promise<WorktreeCleanupReason[]>;
      confirm: () => WorktreeCleanupReason | null;
      record: (reasons: WorktreeCleanupReason[]) => void;
    },
  ) {
    const row = this.worktree(sessionId);
    if (!row) {
      if (cleanup)
        throw new WorkspaceError('REVISION_CONFLICT', 'The working copy is no longer current');
      return;
    }
    if (expectedGeneration !== undefined && row.copy_generation !== expectedGeneration)
      throw new WorkspaceError(
        'REVISION_CONFLICT',
        'the working copy was made again since removal was confirmed (copy generation changed)',
      );
    if (this.removingWorktrees.has(sessionId))
      throw new WorkspaceError('REVISION_CONFLICT', 'the working copy is being removed');
    let reserved = !cleanup;
    if (reserved) this.removingWorktrees.add(sessionId);
    try {
      await this.lease(row.worktree_path, async () => {
        const current = this.worktree(sessionId);
        if (
          current?.copy_generation !== row.copy_generation ||
          current.binding_id !== row.binding_id ||
          current.worktree_path !== row.worktree_path
        )
          throw new WorkspaceError('REVISION_CONFLICT', 'The confirmed working copy changed');
        const binding = this.db
          .prepare('SELECT * FROM workspace_bindings WHERE id = ?')
          .get(current.binding_id) as BindingRow | undefined;
        if (cleanup) {
          const eligibility = binding
            ? await cleanup.decide(row.worktree_path, binding.root_path)
            : [{ kind: 'read_failed' } as const];
          const plan = await this.inspectRemoval(current, true).catch(() => null);
          const reasons = [...this.candidateProtections(sessionId, current, plan), ...eligibility];
          const changed = cleanup.confirm();
          if (changed) reasons.push(changed);
          if (reasons.length) {
            cleanup.record(reasons);
            return;
          }
          this.removingWorktrees.add(sessionId);
          reserved = true;
        }
        const path = existsSync(row.worktree_path)
          ? realpathSync.native(row.worktree_path)
          : resolve(row.worktree_path);
        const key = process.platform === 'win32' ? path.toLowerCase() : path;
        if (this.workspaceAccess.ownersAt(key).length)
          throw new WorkspaceError(
            'REVISION_CONFLICT',
            'working copy access has active or uncertain owners',
          );
        if (
          !cleanup &&
          (await this.inspectRemoval(current, false)).lossConfirmation !== lossConfirmation
        )
          throw new WorkspaceError(
            'REVISION_CONFLICT',
            'Review the current working copy changes before removing it',
          );
        await this.cancelCaptures?.({ sessionId });
        await this.lsp.closeRoot?.(row.worktree_path);
        this.pathEngine?.close(`copy:${sessionId}:${current.copy_generation}`);
        if (binding) {
          if (cleanup) {
            try {
              await git(binding.root_path, ['worktree', 'remove', row.worktree_path]);
            } catch {
              const latest = await this.inspectRemoval(current, true).catch(() => null);
              const reasons = this.candidateProtections(sessionId, current, latest);
              cleanup.record(reasons.length ? reasons : [{ kind: 'remove_failed' }]);
              return;
            }
          } else if (existsSync(row.worktree_path)) {
            await git(binding.root_path, [
              'worktree',
              'remove',
              ...(lossConfirmation ? ['--force'] : []),
              row.worktree_path,
            ]);
          } else {
            const records = await git(binding.root_path, ['worktree', 'list', '--porcelain', '-z']);
            if (
              records.stdout
                .toString()
                .split('\0')
                .includes('worktree ' + row.worktree_path)
            )
              await git(binding.root_path, ['worktree', 'remove', row.worktree_path]);
          }
        }
        // A partly deleted copy is not recorded as removed; the person sees it as missing.
        if (existsSync(row.worktree_path))
          throw new WorkspaceError(
            'REVISION_CONFLICT',
            'the working copy folder could not be fully deleted',
          );
        this.db.transaction(() => {
          this.db
            .prepare('UPDATE session_worktrees SET removed_at = ? WHERE session_id = ?')
            .run(this.clock.nowIso(), sessionId);
          cleanup?.record([]);
        })();
        this.previewCandidates.refresh(sessionId);
      });
    } finally {
      if (reserved) this.removingWorktrees.delete(sessionId);
    }
  }

  private documentTarget(sessionId: string, expected?: WorkspaceTarget, write = false) {
    const row = this.availableWorktree(sessionId);
    const session = this.db
      .prepare('SELECT project_id FROM work_sessions WHERE id=?')
      .get(sessionId) as { project_id: string } | undefined;
    if (!row || !session)
      throw new WorkspaceError('TARGET_NOT_FOUND', 'the working copy is unavailable');
    const binding = this.binding(session.project_id);
    if (!binding || binding.id !== row.binding_id)
      throw new WorkspaceError('REVISION_CONFLICT', 'the working copy binding changed');
    const target: WorkspaceTarget = {
      hostId: this.hostId,
      projectId: session.project_id,
      bindingId: row.binding_id,
      sessionId,
      copyGeneration: row.copy_generation,
    };
    if (expected && canonicalJson(expected) !== canonicalJson(target))
      throw new WorkspaceError('REVISION_CONFLICT', 'the document target changed');
    if (write && (this.disposing || this.removingWorktrees.has(sessionId)))
      throw new ToolRefusal('TARGET_TERMINAL', 'the working copy is closing or being removed');
    return { row, binding, target };
  }

  inspectDeployment(sessionId: string, input: DeploymentInspect) {
    return this.deploymentTasks.inspect(sessionId, input);
  }
  startDeployment(sessionId: string, input: DeploymentStart) {
    return this.deploymentTasks.start(sessionId, input);
  }
  deployments(sessionId: string) {
    return this.deploymentTasks.list(sessionId, this.documentTarget(sessionId).target.projectId);
  }
  deployment(sessionId: string, operationId: string) {
    return this.deploymentTasks.get(sessionId, operationId);
  }
  checkDeployment(sessionId: string, operationId: string, input: DeploymentAction) {
    return this.deploymentTasks.check(sessionId, operationId, input);
  }
  stopDeployment(sessionId: string, operationId: string, input: DeploymentAction) {
    return this.deploymentTasks.stop(sessionId, operationId, input);
  }

  /** The session copy's current identity, as a person's effect names it. */
  workspaceTarget(sessionId: string): WorkspaceTarget {
    return this.documentTarget(sessionId).target;
  }

  /** Whether this host shares the Paddock (workbench.md 공유 개발 모드): a local host does. */
  get sharedDevelopment(): boolean {
    return this.allowSharedDevelopment;
  }

  private async prepareTerminal(input: TerminalCreate): Promise<string> {
    const { row } = this.documentTarget(input.target.sessionId, input.target, true);
    return this.lease(row.worktree_path, async () => {
      this.documentTarget(input.target.sessionId, input.target, true);
      const directory = await realpath(row.worktree_path);
      if (directory !== resolve(row.worktree_path))
        throw new WorkspaceError('REVISION_CONFLICT', 'the working copy identity changed');
      const tree = await this.snapshotTree(directory);
      await this.pin(
        directory,
        `refs/corral/${input.target.sessionId}/terminals/${input.operationId}/start`,
        tree,
      );
      this.workspaceAccess.pin(
        { kind: 'user', id: input.operationId, operation: 'terminal' },
        tree,
      );
      return directory;
    });
  }

  async readDocument(sessionId: string, input: string): Promise<FileDocument> {
    const path = safeRelative(input);
    const { row, target } = this.documentTarget(sessionId);
    return this.lease(row.worktree_path, async () => {
      const current = this.documentTarget(sessionId, target);
      if ((await realpath(row.worktree_path)) !== resolve(row.worktree_path))
        throw new WorkspaceError('REVISION_CONFLICT', 'the working copy identity changed');
      const writable =
        !this.disposing &&
        !this.removingWorktrees.has(sessionId) &&
        !this.workspaceAccess.userWriteBlocker(accessKey(row.worktree_path));
      const kind = await assertPlainPath(row.worktree_path, path);
      if (kind === 'missing')
        return { target, path, content: { kind: 'absent' }, version: null, writable };
      if (kind !== 'file')
        throw new WorkspaceError('CAPABILITY_DENIED', 'documents must be plain files');
      const { bytes, size } = await boundedFile(row.worktree_path, path);
      if (!bytes)
        return {
          target,
          path,
          content: { kind: 'too_large', bytes: size },
          version: null,
          writable: false,
        };
      const text = decodeText(bytes, true);
      if (text === null)
        return {
          target,
          path,
          content: { kind: 'binary', bytes: size },
          version: null,
          writable: false,
        };
      const endings = new Set(
        (text.match(/\r\n|\r|\n/g) ?? []).map((ending) =>
          ending === '\r\n'
            ? ('crlf' as const)
            : ending === '\r'
              ? ('cr' as const)
              : ('lf' as const),
        ),
      );
      return {
        target,
        path,
        content: { kind: 'text', text },
        writable,
        version: {
          sha256: sha256(bytes),
          bytes: size,
          encoding: 'utf-8',
          bom: text.startsWith('\ufeff'),
          eol: endings.size > 1 ? 'mixed' : (endings.values().next().value ?? 'none'),
        },
      };
    });
  }

  documentOperation(sessionId: string, operationId: string): DocumentOperation {
    const receipt = this.workbenchOperations.get(operationId);
    if (
      !receipt ||
      receipt.target.sessionId !== sessionId ||
      !['document.save', 'document.rename', 'document.delete'].includes(receipt.kind)
    )
      throw new WorkspaceError('TARGET_NOT_FOUND', 'the document operation is unavailable');
    const owner = this.workspaceAccess.get({ kind: 'user', id: operationId });
    return {
      ...receipt,
      ...(owner?.state === 'uncertain' ? { state: 'uncertain' as const } : {}),
    } as DocumentOperation;
  }

  async changeDocument(sessionId: string, raw: DocumentCommand): Promise<DocumentOperation> {
    const command = DocumentCommand.parse(raw);
    command.path = safeRelative(command.path);
    if (command.kind === 'rename') command.toPath = safeRelative(command.toPath);
    const request =
      command.kind === 'save'
        ? { ...command, text: sha256(Buffer.from(command.text, 'utf8')) }
        : command;
    const requestHash = sha256(Buffer.from(canonicalJson(request)));
    const kind = `document.${command.kind}` as DocumentOperation['kind'];
    const checkpointId = `checkpoint_${sha256(Buffer.from(command.operationId)).slice(0, 32)}`;
    const intent: DocumentMutationIntent = {
      path: command.path,
      baseHash: command.baseHash,
      ...(command.kind === 'save'
        ? {
            submittedHash: sha256(Buffer.from(command.text, 'utf8')),
            editVersion: command.editVersion,
          }
        : command.kind === 'rename'
          ? { toPath: command.toPath }
          : {
              checkpointId: `checkpoint_${sha256(Buffer.from(command.operationId)).slice(0, 32)}`,
            }),
    };
    const prior = this.workbenchOperations.get(command.operationId);
    if (prior) {
      if (prior.requestHash !== requestHash || prior.kind !== kind)
        throw new WorkspaceError('REVISION_CONFLICT', 'operation request changed');
      return this.documentOperation(sessionId, command.operationId);
    }
    const { row } = this.documentTarget(sessionId, command.target, true);
    return this.lease(row.worktree_path, async () => {
      if ((await realpath(row.worktree_path)) !== resolve(row.worktree_path))
        throw new WorkspaceError('REVISION_CONFLICT', 'the working copy identity changed');
      this.documentTarget(sessionId, command.target, true);
      const admitted = this.workbenchOperations.admit(
        {
          operationId: command.operationId,
          target: command.target,
          kind,
          requestHash,
        },
        row.worktree_path,
        { kind: 'pending', intent },
      );
      if (!admitted.admitted) return this.documentOperation(sessionId, command.operationId);
      const owner = { kind: 'user', id: command.operationId } as const;
      let attempted = false;
      try {
        await expectFile(row.worktree_path, command.path, command.baseHash);
        if (
          command.baseHash !== null &&
          decodeText(await textBytes(row.worktree_path, command.path), true) === null
        )
          throw new ToolRefusal('CAPABILITY_DENIED', 'documents must be UTF-8 text');
        const tree = await this.snapshotTree(row.worktree_path);
        this.workspaceAccess.pin(owner, tree);
        const source = join(row.worktree_path, command.path);
        let result: DocumentOperation['result'];
        if (command.kind === 'save') {
          const saved = await this.writeDocumentText(
            row.worktree_path,
            command.path,
            command.baseHash,
            command.text,
            () => {
              this.documentTarget(sessionId, command.target, true);
              attempted = true;
            },
          );
          result = {
            kind: 'saved',
            intent,
            path: command.path,
            sha256: sha256(saved),
            bytes: saved.length,
            editVersion: command.editVersion,
          };
        } else if (command.kind === 'rename') {
          await expectFile(row.worktree_path, command.toPath, null);
          const destination = join(row.worktree_path, command.toPath);
          await mkdir(dirname(destination), { recursive: true });
          await expectFile(row.worktree_path, command.path, command.baseHash);
          await expectFile(row.worktree_path, command.toPath, null);
          this.documentTarget(sessionId, command.target, true);
          attempted = true;
          // Hard-link creation refuses a destination that appeared after the preflight.
          await this.io.link(source, destination);
          await expectFile(row.worktree_path, command.path, command.baseHash);
          await expectFile(row.worktree_path, command.toPath, command.baseHash);
          this.documentTarget(sessionId, command.target, true);
          await this.io.unlink(source);
          await expectFile(row.worktree_path, command.path, null);
          await expectFile(row.worktree_path, command.toPath, command.baseHash);
          result = {
            kind: 'renamed',
            intent,
            path: command.path,
            toPath: command.toPath,
            sha256: command.baseHash,
          };
        } else {
          const checkpoint = await this.checkpointAt(row, {
            checkpointId,
            label: 'Before document deletion',
            kind: 'manual',
            tree,
            pinned: true,
          });
          if (!checkpoint.tree)
            throw new ToolRefusal('CAPABILITY_DENIED', 'the recovery checkpoint is incomplete');
          await this.requireLspSnapshot(
            row.worktree_path,
            checkpoint.tree,
            command.path,
            command.baseHash,
          ).catch(() => {
            throw new ToolRefusal(
              'CAPABILITY_DENIED',
              'the recovery checkpoint does not retain the original document bytes',
            );
          });
          await expectFile(row.worktree_path, command.path, command.baseHash);
          this.documentTarget(sessionId, command.target, true);
          attempted = true;
          await this.io.unlink(source);
          await expectFile(row.worktree_path, command.path, null);
          result = {
            kind: 'deleted',
            intent,
            path: command.path,
            checkpointId: checkpoint.checkpointId,
          };
        }
        this.workbenchOperations.finish(command.operationId, 'succeeded', result);
        return this.documentOperation(sessionId, command.operationId);
      } catch (error) {
        let unchanged = !attempted;
        if (attempted) {
          try {
            await expectFile(row.worktree_path, command.path, command.baseHash);
            if (command.kind === 'rename')
              await expectFile(row.worktree_path, command.toPath, null);
            unchanged = true;
          } catch {
            /* A partial or unconfirmed effect retains its writer reservation. */
          }
        }
        const state = unchanged ? 'failed' : 'uncertain';
        const result = {
          kind: 'error' as const,
          intent,
          code:
            error instanceof ToolRefusal || error instanceof WorkspaceError
              ? error.code
              : ('STORAGE_UNAVAILABLE' as const),
          message:
            error instanceof ToolRefusal || error instanceof WorkspaceError
              ? error.message
              : 'The document change could not be confirmed.',
        };
        try {
          this.workbenchOperations.finish(command.operationId, state, result);
        } catch {
          this.workspaceAccess.release(owner, false);
          throw new ToolRefusal(
            'STORAGE_UNAVAILABLE',
            'The document result could not be recorded; read the original operation again.',
          );
        }
        return this.documentOperation(sessionId, command.operationId);
      }
    });
  }

  private assertFileEditContent(files: FileEditProposalContent['files']) {
    let bytes = 0;
    if (!files.length || files.length > 32)
      throw new ToolRefusal('LIMIT_REACHED', 'a proposal requires 1–32 files');
    const paths = new Set<string>();
    for (const file of files) {
      const path = safeRelative(file.path);
      const key = process.platform === 'win32' ? path.toLowerCase() : path;
      if (paths.has(key)) throw new ToolRefusal('SCHEMA_INVALID', 'a proposal repeats a file');
      paths.add(key);
      for (const [text, hash] of [
        [file.before, file.beforeHash],
        [file.after, file.afterHash],
      ]) {
        const content = Buffer.from(text as string, 'utf8');
        bytes += content.length;
        if (content.length > MAX_TEXT || bytes > 8 * 1024 * 1024)
          throw new ToolRefusal('LIMIT_REACHED', 'proposal text exceeds the supported limits');
        if (decodeText(content, true) !== text || sha256(content) !== hash)
          throw new ToolRefusal('SCHEMA_INVALID', 'proposal text or hash is invalid');
      }
    }
  }

  private async assertEditablePaths(root: string, paths: string[]) {
    const listed = (
      await git(root, [
        'ls-files',
        '-z',
        '--cached',
        '--others',
        '--exclude-standard',
        '--',
        ...paths.map((path) => `:(literal)${safeRelative(path)}`),
      ])
    ).stdout
      .toString('utf8')
      .split('\0');
    const allowed = new Set(listed);
    if (paths.some((path) => !allowed.has(path)))
      throw new ToolRefusal(
        'CAPABILITY_DENIED',
        'ignored or unavailable files cannot be changed by this proposal',
      );
  }

  async previewFileEdits(
    sessionId: string,
    raw: FileEditPreview,
    cancellation?: ToolCancellation,
  ): Promise<FileEditPreviewResult> {
    const input = FileEditPreview.parse(raw);
    const { row } = this.documentTarget(sessionId, input.target);
    const cancelled = () => {
      if (cancellation?.aborted)
        throw new ToolRefusal('TARGET_TERMINAL', 'file edit preview cancelled');
    };
    cancelled();
    const requestHash = sha256(Buffer.from(canonicalJson(input)));
    const existing = this.fileEdits.forRequest(sessionId, input.requestId, requestHash);
    if (existing.length) return { proposals: existing, unavailable: [] };
    const replacement = Buffer.from(input.replacement, 'utf8');
    if (decodeText(replacement, true) !== input.replacement || replacement.length > MAX_TEXT)
      throw new ToolRefusal('SCHEMA_INVALID', 'replacement must be bounded UTF-8 text');
    const aborted = new AbortController();
    const off = cancellation?.onCancel(() => aborted.abort());
    let result: ContentSearchResult;
    try {
      result = await this.searchContents(
        sessionId,
        {
          target: input.target,
          queryId: input.requestId,
          query: input.query,
          caseSensitive: input.caseSensitive,
        },
        aborted.signal,
      );
    } finally {
      off?.();
    }
    if (result.truncated)
      throw new ToolRefusal(
        'LIMIT_REACHED',
        'search results are incomplete; narrow the search before replacing all matches',
      );
    const paths = [...new Map(result.matches.map((match) => [match.path, match.sha256])).entries()];
    if (paths.length > 32)
      throw new ToolRefusal('LIMIT_REACHED', 'a proposal changes at most 32 files');
    const matcher = new RegExp(
      input.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
      input.caseSensitive ? 'gu' : 'giu',
    );
    const files: FileEditProposalContent['files'] = [];
    for (const [path, beforeHash] of paths) {
      cancelled();
      const bytes = await textBytes(row.worktree_path, path);
      const before = decodeText(bytes, true);
      if (before === null || sha256(bytes) !== beforeHash)
        throw new ToolRefusal('REVISION_CONFLICT', 'a search result changed before its preview');
      const after = before.replaceAll(matcher, () => input.replacement);
      if (after !== before)
        files.push({ path, before, beforeHash, after, afterHash: sha256(Buffer.from(after)) });
    }
    const source = {
      kind: 'replace' as const,
      query: input.query,
      caseSensitive: input.caseSensitive,
      replacement: input.replacement,
    };
    if (files.length) {
      this.assertFileEditContent(files);
      await this.assertEditablePaths(
        row.worktree_path,
        files.map((file) => file.path),
      );
      for (const file of files) await expectFile(row.worktree_path, file.path, file.beforeHash);
    }
    this.documentTarget(sessionId, input.target);
    cancelled();
    const proposals = this.db
      .transaction(() => {
        const concurrent = this.fileEdits.forRequest(sessionId, input.requestId, requestHash);
        if (concurrent.length) return concurrent;
        if (!files.length) return [];
        return [
          this.fileEdits.put(
            FileEditProposalContent.parse({
              proposalId: `edit_${sha256(Buffer.from(canonicalJson({ target: input.target, requestId: input.requestId, index: 0 }))).slice(0, 32)}`,
              target: input.target,
              title: `Replace “${input.query}”`.slice(0, 400),
              source,
              files,
              createdAt: this.clock.nowIso(),
            }),
            input.requestId,
            requestHash,
          ),
        ];
      })
      .immediate();
    return { proposals, unavailable: [] };
  }

  fileEditProposals(sessionId: string): FileEditProposalSummary[] {
    return this.fileEdits.list(sessionId);
  }
  fileEditProposal(sessionId: string, id: string): FileEditProposal {
    return this.fileEdits.get(sessionId, id);
  }

  private fileEditDecision(sessionId: string, id: string, input: FileEditDecision) {
    const decision = FileEditDecision.parse(input);
    const proposal = this.fileEdits.get(sessionId, id);
    if (
      proposal.hash !== decision.proposalHash ||
      canonicalJson(proposal.target) !== canonicalJson(decision.target)
    )
      throw new ToolRefusal('REVISION_CONFLICT', 'the proposal target or reviewed content changed');
    this.documentTarget(sessionId, decision.target);
    return proposal;
  }
  dismissFileEdits(sessionId: string, id: string, input: FileEditDecision): FileEditProposal {
    this.fileEditDecision(sessionId, id, input);
    return this.fileEdits.dismiss(sessionId, id);
  }
  fileEditOperation(sessionId: string, operationId: string): FileEditOperation {
    const receipt = this.workbenchOperations.get(operationId);
    if (receipt?.kind !== 'document.batch' || receipt.target.sessionId !== sessionId)
      throw new WorkspaceError('TARGET_NOT_FOUND', 'the file edit operation is unavailable');
    const owner = this.workspaceAccess.get({ kind: 'user', id: operationId });
    return {
      ...receipt,
      ...(owner?.state === 'uncertain' ? { state: 'uncertain' as const } : {}),
    } as FileEditOperation;
  }

  async applyFileEdits(
    sessionId: string,
    id: string,
    raw: FileEditApply,
  ): Promise<FileEditOperation> {
    const input = FileEditApply.parse(raw);
    const requestHash = sha256(Buffer.from(canonicalJson({ proposalId: id, ...input })));
    const prior = this.workbenchOperations.get(input.operationId);
    if (prior) {
      if (prior.kind !== 'document.batch' || prior.requestHash !== requestHash)
        throw new ToolRefusal('REVISION_CONFLICT', 'the file edit command changed');
      return this.fileEditOperation(sessionId, input.operationId);
    }
    const proposal = this.fileEditDecision(sessionId, id, {
      target: input.target,
      proposalHash: input.proposalHash,
    });
    if (proposal.source.kind === 'language')
      throw new ToolRefusal(
        'REVISION_CONFLICT',
        'the language session that produced this proposal has ended',
      );
    const { row } = this.documentTarget(sessionId, input.target, true);
    return this.lease(row.worktree_path, async () => {
      this.documentTarget(sessionId, input.target, true);
      if ((await realpath(row.worktree_path)) !== resolve(row.worktree_path))
        throw new ToolRefusal('REVISION_CONFLICT', 'the working copy identity changed');
      const result: FileEditOperation['result'] = {
        proposalId: id,
        proposalHash: proposal.hash,
        outcomes: proposal.files.map((file) => ({ path: file.path, state: 'pending' })),
        error: null,
      };
      const admitted = this.db
        .transaction(() => {
          this.fileEdits.claim(sessionId, id, input.operationId);
          return this.workbenchOperations.admit(
            {
              operationId: input.operationId,
              target: input.target,
              kind: 'document.batch',
              requestHash,
            },
            row.worktree_path,
            result,
          );
        })
        .immediate();
      if (!admitted.admitted) return this.fileEditOperation(sessionId, input.operationId);
      const owner = { kind: 'user' as const, id: input.operationId };
      let completing = false;
      try {
        this.assertFileEditContent(proposal.files);
        await this.assertEditablePaths(
          row.worktree_path,
          proposal.files.map((file) => file.path),
        );
        for (const file of proposal.files)
          await expectFile(row.worktree_path, file.path, file.beforeHash);
        const tree = await this.snapshotTree(row.worktree_path);
        this.workspaceAccess.pin(owner, tree);
        for (const [index, file] of proposal.files.entries()) {
          let attempted = false;
          result.outcomes[index] = { path: file.path, state: 'uncertain' };
          if (!this.workbenchOperations.updateRunning(input.operationId, result))
            throw new ToolRefusal('TARGET_TERMINAL', 'file edit ownership changed');
          try {
            await this.writeDocumentText(
              row.worktree_path,
              file.path,
              file.beforeHash,
              file.after,
              () => {
                this.documentTarget(sessionId, input.target, true);
                attempted = true;
              },
            );
            result.outcomes[index] = { path: file.path, state: 'applied' };
            if (!this.workbenchOperations.updateRunning(input.operationId, result))
              throw new ToolRefusal(
                'STORAGE_UNAVAILABLE',
                'file edit progress could not be recorded',
              );
          } catch (error) {
            let unchanged = !attempted;
            if (attempted) {
              try {
                await expectFile(row.worktree_path, file.path, file.beforeHash);
                unchanged = true;
              } catch {}
            }
            result.outcomes[index] = {
              path: file.path,
              state: unchanged ? 'unchanged' : 'uncertain',
            };
            throw error;
          }
        }
        completing = true;
        this.workbenchOperations.finish(input.operationId, 'succeeded', result);
      } catch (error) {
        result.outcomes = result.outcomes.map((file) =>
          file.state === 'pending' ? { ...file, state: 'unchanged' } : file,
        );
        result.error = {
          code:
            error instanceof ToolRefusal || error instanceof WorkspaceError
              ? error.code
              : 'STORAGE_UNAVAILABLE',
          message:
            error instanceof ToolRefusal || error instanceof WorkspaceError
              ? error.message
              : 'The file changes could not all be confirmed. Review each file outcome.',
        };
        const state =
          completing || result.outcomes.some((file) => file.state === 'uncertain')
            ? 'uncertain'
            : 'failed';
        try {
          this.workbenchOperations.finish(input.operationId, state, result);
        } catch {
          this.workspaceAccess.release(owner, false);
          throw new ToolRefusal(
            'STORAGE_UNAVAILABLE',
            'The file edit receipt could not be saved; check the original operation.',
          );
        }
      }
      return this.fileEditOperation(sessionId, input.operationId);
    });
  }

  async reconcileFileEdits(sessionId: string, raw: FileEditReconcile): Promise<FileEditOperation> {
    const input = FileEditReconcile.parse(raw),
      receipt = this.fileEditOperation(sessionId, input.operationId);
    if (canonicalJson(input.target) !== canonicalJson(receipt.target))
      throw new ToolRefusal('REVISION_CONFLICT', 'file edit target changed');
    const { row } = this.documentTarget(sessionId, input.target, true);
    if (receipt.state !== 'uncertain') return receipt;
    return this.lease(row.worktree_path, async () => {
      this.documentTarget(sessionId, input.target, true);
      const proposal = this.fileEdits.get(sessionId, receipt.result.proposalId);
      const outcomes: FileEditOperation['result']['outcomes'] = [];
      for (const file of proposal.files) {
        let state: FileEditOperation['result']['outcomes'][number]['state'] = 'uncertain';
        try {
          const hash = sha256(await textBytes(row.worktree_path, file.path));
          state =
            hash === file.afterHash
              ? 'applied'
              : hash === file.beforeHash
                ? 'unchanged'
                : 'uncertain';
        } catch {}
        outcomes.push({ path: file.path, state });
      }
      this.documentTarget(sessionId, input.target, true);
      if (outcomes.some((file) => file.state === 'uncertain'))
        return this.fileEditOperation(sessionId, input.operationId);
      const succeeded = outcomes.every((file) => file.state === 'applied');
      this.workbenchOperations.reconcile(
        input.operationId,
        ['document.batch'],
        succeeded ? 'succeeded' : 'failed',
        { ...receipt.result, outcomes, error: succeeded ? null : receipt.result.error },
      );
      return this.fileEditOperation(sessionId, input.operationId);
    });
  }

  async inverseFileEdits(
    sessionId: string,
    id: string,
    raw: FileEditInverse,
  ): Promise<FileEditProposal> {
    const input = FileEditInverse.parse(raw);
    const proposal = this.fileEditDecision(sessionId, id, {
      target: input.target,
      proposalHash: input.proposalHash,
    });
    const receipt = this.fileEditOperation(sessionId, input.operationId);
    if (
      receipt.result.proposalId !== id ||
      receipt.result.proposalHash !== proposal.hash ||
      receipt.state === 'running' ||
      receipt.state === 'uncertain'
    )
      throw new ToolRefusal(
        'REVISION_CONFLICT',
        'confirm the original file edit outcome before preparing its inverse',
      );
    const requestHash = sha256(Buffer.from(canonicalJson({ inverseOf: id, ...input })));
    const prior = this.fileEdits.forRequest(sessionId, input.requestId, requestHash)[0];
    if (prior) return prior;
    const { row } = this.documentTarget(sessionId, input.target);
    const applied = new Set(
      receipt.result.outcomes.filter((file) => file.state === 'applied').map((file) => file.path),
    );
    const files = proposal.files
      .filter((file) => applied.has(file.path))
      .map((file) => ({
        path: file.path,
        before: file.after,
        beforeHash: file.afterHash,
        after: file.before,
        afterHash: file.beforeHash,
      }));
    if (!files.length)
      throw new ToolRefusal('TARGET_TERMINAL', 'this operation has no confirmed changes to undo');
    for (const file of files) await expectFile(row.worktree_path, file.path, file.beforeHash);
    this.documentTarget(sessionId, input.target);
    return this.db
      .transaction(() => {
        const concurrent = this.fileEdits.forRequest(sessionId, input.requestId, requestHash)[0];
        if (concurrent) return concurrent;
        return this.fileEdits.put(
          {
            proposalId: `edit_${sha256(Buffer.from(canonicalJson({ target: input.target, requestId: input.requestId }))).slice(0, 32)}`,
            target: input.target,
            title: `Undo: ${proposal.title}`.slice(0, 400),
            source: { kind: 'inverse', proposalId: id, operationId: input.operationId },
            files,
            createdAt: this.clock.nowIso(),
          },
          input.requestId,
          requestHash,
        );
      })
      .immediate();
  }

  private async writeDocumentText(
    root: string,
    path: string,
    baseHash: string | null,
    text: string,
    beforeReplace: () => void,
  ): Promise<Buffer> {
    const bytes = Buffer.from(text, 'utf8');
    if (bytes.length > MAX_TEXT)
      throw new ToolRefusal('LIMIT_REACHED', 'documents are at most 1 MiB');
    if (decodeText(bytes, true) === null)
      throw new ToolRefusal('CAPABILITY_DENIED', 'documents must be UTF-8 text');
    const source = join(root, path);
    const mode = baseHash === null ? 0o644 : (await stat(source)).mode & 0o777;
    await mkdir(dirname(source), { recursive: true });
    await assertPlainPath(root, path);
    const temporary = join(dirname(source), `.${basename(source)}.corral-${randomUUID()}`);
    try {
      await this.io.writeFile(temporary, bytes, { mode, flag: 'wx', flush: true });
      if (baseHash !== null) await chmod(temporary, mode);
      await expectFile(root, path, baseHash);
      beforeReplace();
      if (baseHash === null) await this.io.link(temporary, source);
      else
        await this.replaceDocument(root, path, temporary, baseHash, sha256(bytes), beforeReplace);
      const saved = await textBytes(root, path);
      if (sha256(saved) !== sha256(bytes))
        throw new ToolRefusal('REVISION_CONFLICT', 'the document changed during save');
      return saved;
    } finally {
      await rm(temporary, { force: true }).catch(() => undefined);
    }
  }

  private async replaceDocument(
    root: string,
    path: string,
    temporary: string,
    baseHash: string,
    submittedHash: string,
    beforeInstall: () => void,
  ) {
    const source = join(root, path);
    const journal = temporary + '.recovery';
    const backup = join(journal, 'before');
    const installed = join(journal, 'installed');
    const conflict = () => new ToolRefusal('REVISION_CONFLICT', 'The document changed during save');
    const matches = (name: string, hash: string) =>
      expectFile(journal, name, hash).then(
        () => true,
        () => false,
      );
    await mkdir(journal, { mode: 0o700 });
    let discard = false;
    try {
      await this.io.rename(source, backup);
      if (!(await matches('before', baseHash))) throw conflict();
      await expectFile(root, path, null);
      beforeInstall();
      await this.io.link(temporary, source);
      if (!(await matches('before', baseHash))) {
        const staged = await lstat(temporary, { bigint: true });
        const ours = async (name: string) => {
          const info = await lstat(name, { bigint: true });
          return info.dev === staged.dev && info.ino === staged.ino;
        };
        if (await ours(source)) {
          await rename(source, installed);
          if (!(await ours(installed)) || !(await matches('installed', submittedHash)))
            await link(installed, source);
        }
        throw conflict();
      }
      discard = true;
    } catch (error) {
      try {
        await link(backup, source);
        discard = true;
      } catch (recovery) {
        discard =
          (recovery as NodeJS.ErrnoException).code === 'EEXIST' &&
          !existsSync(installed) &&
          (await matches('before', baseHash));
      }
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw conflict();
      throw error;
    } finally {
      if (discard) await rm(journal, { recursive: true, force: true });
    }
  }

  /** A restore target is always a session-owned copy or its linked original repository. */
  private async checkpointTarget(
    sessionId: string,
    target: 'working_copy' | 'original' = 'working_copy',
  ) {
    const row = this.worktree(sessionId);
    if (!row) throw new WorkspaceError('TARGET_NOT_FOUND', 'this session has no working copy');
    const binding = this.db
      .prepare('SELECT * FROM workspace_bindings WHERE id=?')
      .get(row.binding_id) as BindingRow | undefined;
    if (!binding)
      throw new WorkspaceError('CAPABILITY_DENIED', 'the project folder is no longer linked');
    if (target === 'working_copy') return row;
    const root = await realpath(binding.root_path);
    const common = async (path: string) =>
      realpath(resolve(path, await gitText(path, ['rev-parse', '--git-common-dir'])));
    if ((await common(root)) !== (await common(row.worktree_path)))
      throw new WorkspaceError('REVISION_CONFLICT', 'the linked Git repository changed');
    return { ...row, worktree_path: root };
  }

  assertOriginalIntegration(sessionId: string) {
    if (hasReviewOrigin(this.db, sessionId))
      throw new WorkspaceError('CAPABILITY_DENIED', 'CAPABILITY_DENIED');
  }
  async integrationWorkspace(sessionId: string) {
    this.assertOriginalIntegration(sessionId);
    const row = await this.checkpointTarget(sessionId, 'original');
    const { target, row: copy } = this.documentTarget(sessionId, undefined, true);
    const root = row.worktree_path;
    return {
      target,
      root,
      sourceIdentity: this.folderIdentity(copy.worktree_path),
      worktree: copy.worktree_path,
      baseTree: copy.base_tree,
      original: {
        hostId: target.hostId,
        projectId: target.projectId,
        bindingId: target.bindingId,
        identity: this.folderIdentity(root),
      },
    };
  }
  async withIntegrationTargets<T>(sessionId: string, id: string, work: () => Promise<T>) {
    const ws = await this.integrationWorkspace(sessionId);
    const owners = [
      { id: '@integration/copy/' + id, root: ws.worktree, generation: ws.target.copyGeneration },
      { id: '@integration/original/' + id, root: ws.root, generation: 1 },
    ];
    this.db
      .transaction(() => {
        for (const owner of owners)
          this.workspaceAccess.acquire(
            { kind: 'user', id: owner.id },
            sessionId,
            owner.root,
            true,
            owner.generation,
          );
      })
      .immediate();
    try {
      return await this.lease(ws.root, work);
    } finally {
      this.db.transaction(() => {
        for (const owner of owners)
          this.db
            .prepare("DELETE FROM workspace_access WHERE owner_kind='user' AND owner_id=?")
            .run(owner.id);
      })();
    }
  }
  retainIntegrationTree(root: string, sessionId: string, id: string, tree: string) {
    return this.pin(
      root,
      'refs/corral/' + sessionId + '/integrations/' + sha256(Buffer.from(id)),
      tree,
    );
  }
  async integrationCheckpoint(sessionId: string, id: string, label: string) {
    const row = await this.checkpointTarget(sessionId, 'original');
    return this.checkpointAt(row, {
      checkpointId: 'checkpoint_' + sha256(Buffer.from(id)).slice(0, 40),
      label,
      kind: 'before_restore',
      target: 'original',
      pinned: true,
    });
  }

  /** Serializes legacy whole-file integration with hunk/restore writes and preserves its target first. */
  async withOriginalCheckpoint<T>(
    sessionId: string,
    label: string,
    work: () => Promise<T>,
  ): Promise<T> {
    const row = await this.checkpointTarget(sessionId, 'original');
    return this.lease(row.worktree_path, async () => {
      await this.checkpointAt(row, {
        checkpointId: `checkpoint_${randomUUID().replaceAll('-', '')}`,
        label,
        kind: 'before_restore',
        target: 'original',
        pinned: true,
      });
      return work();
    });
  }

  private async requireSessionTree(sessionId: string, tree: string) {
    const row = this.worktree(sessionId);
    if (!row) throw new WorkspaceError('TARGET_NOT_FOUND', 'this session has no working copy');
    if (
      [row.base_tree, row.reviewed_tree, row.pinned_head_tree].includes(tree) ||
      this.db
        .prepare('SELECT 1 FROM run_snapshots WHERE session_id=? AND tree=?')
        .get(sessionId, tree) ||
      this.checkpoints(sessionId).some((item) => item.state === 'ready' && item.tree === tree)
    )
      return;
    const latest = await gitText(row.worktree_path, [
      'rev-parse',
      '--verify',
      `refs/corral/${sessionId}/latest`,
    ]).catch(() => null);
    if (latest !== tree)
      throw new WorkspaceError(
        'REVISION_CONFLICT',
        'the diff tree is not retained by this session',
      );
  }

  private async hunkPatch(sessionId: string, raw: unknown) {
    const input = HunkRequest.parse(raw),
      path = safeRelative(input.path);
    if (/[\r\n]/.test(path))
      throw new WorkspaceError('CAPABILITY_DENIED', 'hunk paths cannot contain line breaks');
    const row = this.worktree(sessionId);
    if (!row) throw new WorkspaceError('TARGET_NOT_FOUND', 'this session has no working copy');
    await this.requireSessionTree(sessionId, input.from);
    await this.requireSessionTree(sessionId, input.to);
    const modes: string[] = [];
    for (const tree of [input.from, input.to]) {
      const value = await gitText(row.worktree_path, ['ls-tree', tree, '--', `:(literal)${path}`]);
      if (value && !/^(100644|100755) blob /.test(value))
        throw new WorkspaceError('CAPABILITY_DENIED', 'hunks support plain text files only');
      modes.push(value.split(' ')[0] ?? '');
    }
    if (modes[0] && modes[1] && modes[0] !== modes[1])
      throw new WorkspaceError('CAPABILITY_DENIED', 'file mode changes require whole-file review');
    const sides = await this.fileVersions(sessionId, input.from, input.to, path);
    if ([sides.before, sides.after].some((side) => !['text', 'absent'].includes(side.kind)))
      throw new WorkspaceError('CAPABILITY_DENIED', 'hunks require UTF-8 text up to 1 MiB');
    const patch = (
      await git(
        row.worktree_path,
        [
          'diff',
          '--no-color',
          '--no-ext-diff',
          '--no-textconv',
          '--full-index',
          '--no-renames',
          '--unified=3',
          input.from,
          input.to,
          '--',
          `:(literal)${path}`,
        ],
        { maxBuffer: 3 * MAX_TEXT },
      )
    ).stdout.toString('utf8');
    const chunks = patch.split(/(?=^@@ )/m),
      header = chunks.shift() ?? '';
    if (!chunks.length || chunks.length > 200)
      throw new WorkspaceError(
        'CAPABILITY_DENIED',
        'this diff has no selectable text hunks or exceeds 200 hunks',
      );
    const patchHash = sha256(Buffer.from(patch));
    const hunks = chunks.map((patch, index) => ({
      id: sha256(Buffer.from(`${patchHash}:${index}:${patch}`)),
      patch,
    }));
    return { ...input, path, patchHash, hunks, header, row, sides };
  }

  async hunks(sessionId: string, raw: unknown): Promise<HunkSet> {
    const {
      header: _header,
      row: _row,
      sides: _sides,
      ...view
    } = await this.hunkPatch(sessionId, raw);
    return view;
  }

  async planHunks(sessionId: string, raw: unknown): Promise<CheckpointRestorePlan> {
    const input = HunkPlanRequest.parse(raw);
    const requestHash = sha256(Buffer.from(canonicalJson({ sessionId, ...input })));
    const existing = this.checkpoints(sessionId).find((item) => item.checkpointId === input.planId);
    if (existing) {
      if (existing.state !== 'ready' || existing.hunk?.requestHash !== requestHash)
        throw new WorkspaceError('REVISION_CONFLICT', 'hunk plan identity has different content');
      return {
        checkpointId: existing.checkpointId,
        manifestHash: existing.manifestHash!,
        target: existing.target,
        expectedTree: existing.hunk.expectedTree,
        targetTree: existing.tree!,
        files: [{ path: input.path, status: input.action }],
      };
    }
    const patch = await this.hunkPatch(sessionId, {
      from: input.from,
      to: input.to,
      path: input.path,
    });
    if (
      patch.patchHash !== input.patchHash ||
      input.hunkIds.some((id) => !patch.hunks.some((hunk) => hunk.id === id))
    )
      throw new WorkspaceError('REVISION_CONFLICT', 'selected patch changed');
    if (input.action === 'apply_original') this.assertReviewWritable(sessionId);
    const target = input.action === 'apply_original' ? 'original' : 'working_copy';
    const row = await this.checkpointTarget(sessionId, target);
    return this.lease(row.worktree_path, async () => {
      const expectedSide =
        input.action === 'apply_original' ? patch.sides.before : patch.sides.after;
      const beforeHash =
        expectedSide.kind === 'text' ? sha256(Buffer.from(expectedSide.text)) : null;
      await expectFile(row.worktree_path, patch.path, beforeHash);
      const expectedTree = await this.snapshotTree(row.worktree_path);
      const index = join(tmpdir(), `corral-hunks-${randomUUID()}`),
        env = { GIT_INDEX_FILE: index };
      try {
        await git(row.worktree_path, ['read-tree', expectedTree], { env });
        const selected = Buffer.from(
          patch.header +
            patch.hunks
              .filter((hunk) => input.hunkIds.includes(hunk.id))
              .map((hunk) => hunk.patch)
              .join(''),
        );
        const args = [
          'apply',
          '--cached',
          '--whitespace=nowarn',
          ...(input.action === 'revert_working_copy' ? ['--reverse'] : []),
        ];
        await git(row.worktree_path, [...args, '--check'], { env, input: selected });
        await git(row.worktree_path, args, { env, input: selected });
        const tree = await gitText(row.worktree_path, ['write-tree'], env);
        const after = await this.blob(row.worktree_path, tree, patch.path);
        const hunk = {
          ...input,
          requestHash,
          expectedTree,
          beforeHash,
          afterHash: after ? sha256(after) : null,
        };
        const { planId: _planId, ...evidence } = hunk;
        const checkpoint = await this.checkpointAt(row, {
          checkpointId: input.planId,
          label: 'Selected hunk proposal',
          kind: 'hunk_proposal',
          target,
          hunk: evidence,
          tree,
          pinned: true,
        });
        return {
          checkpointId: checkpoint.checkpointId,
          manifestHash: checkpoint.manifestHash!,
          target,
          expectedTree,
          targetTree: tree,
          files: [{ path: patch.path, status: input.action }],
        };
      } finally {
        await rm(index, { force: true });
      }
    });
  }

  // ── snapshots ───────────────────────────────────────────────────────────────

  checkpoints(sessionId: string): FileCheckpoint[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM file_checkpoints WHERE session_id=? ORDER BY created_at DESC, rowid DESC',
      )
      .all(sessionId) as {
      manifest_json: string;
      manifest_hash: string | null;
      state: FileCheckpoint['state'];
      pinned: number;
    }[];
    return rows.map((row) => ({
      ...JSON.parse(row.manifest_json),
      manifestHash: row.manifest_hash,
      state: row.state,
      pinned: row.pinned === 1,
    }));
  }

  private directStore(sessionId: string) {
    return new DirectCheckpointStore(directCheckpointDirectory(this.worktreeRoot, sessionId));
  }

  private async directCheckpointTarget(
    sessionId: string,
    direct: NonNullable<CheckpointManifest['direct']>,
  ) {
    const binding = this.bindingOfSession(sessionId);
    if (!binding) throw new WorkspaceError('CAPABILITY_DENIED', 'the project folder is not linked');
    if (binding.id !== direct.bindingId)
      throw new WorkspaceError('REVISION_CONFLICT', 'checkpoint binding changed');
    const root = await realpath(binding.root_path);
    const info = await stat(root);
    if (
      sha256(
        Buffer.from(
          canonicalJson({ root, dev: info.dev, ino: info.ino, birthtimeMs: info.birthtimeMs }),
        ),
      ) !== direct.rootIdentity
    )
      throw new WorkspaceError('REVISION_CONFLICT', 'checkpoint folder changed');
    return { session_id: sessionId, worktree_path: root };
  }

  private async directRestorePlan(point: FileCheckpoint, root: string) {
    const direct = point.direct!;
    const store = this.directStore(point.sessionId);
    const isGit = this.bindingOfSession(point.sessionId)!.is_git === 1;
    const capture = await store.capture(root, isGit, boundedFile);
    if (!capture.tree)
      throw new ToolRefusal(
        capture.unavailable === 'capture_limit' ? 'LIMIT_REACHED' : 'GIT_NOT_INSTALLED',
        'folder cannot be captured for restore',
      );
    let commands: DirectCommandChanges[];
    if (direct.restoreOperationId) {
      const receipt = this.checkpointRestores(point.sessionId).find(
        (r) => r.operationId === direct.restoreOperationId,
      );
      commands = [
        receipt?.state === 'applied' ? await store.changes(point.tree!, receipt.to) : null,
      ];
    } else {
      const rows = this.db
        .prepare<[string, string, string], { changes: string | null }>(`
        SELECT json_extract(owner_json,'$.directChanges') AS changes FROM command_operations
        WHERE session_id=? AND run_id=? AND json_extract(owner_json,'$.directCheckpointId')=? ORDER BY rowid`)
        .all(point.sessionId, point.runId!, point.checkpointId);
      commands = rows.map((row) =>
        row.changes === null ? null : (JSON.parse(row.changes) as RestorePath[]),
      );
    }
    return store.plan(root, isGit, point.tree!, capture.tree, commands, assertPlainPath);
  }

  private async checkpointAt(
    row: Pick<WorktreeRow, 'session_id' | 'worktree_path'>,
    input: {
      checkpointId: string;
      label: string;
      kind: CheckpointManifest['kind'];
      target?: CheckpointManifest['target'];
      hunk?: CheckpointManifest['hunk'];
      direct?: CheckpointManifest['direct'];
      runId?: string;
      tree?: string;
      pinned: boolean;
    },
  ): Promise<FileCheckpoint> {
    const existing = this.db
      .prepare('SELECT session_id FROM file_checkpoints WHERE id=?')
      .get(input.checkpointId) as { session_id: string } | undefined;
    if (existing) {
      const found = this.checkpoints(existing.session_id).find(
        (item) => item.checkpointId === input.checkpointId,
      )!;
      if (
        existing.session_id !== row.session_id ||
        found.label !== input.label ||
        found.kind !== input.kind ||
        (found.target ?? 'working_copy') !== (input.target ?? 'working_copy') ||
        canonicalJson(found.direct ?? null) !== canonicalJson(input.direct ?? null) ||
        found.hunk?.requestHash !== input.hunk?.requestHash ||
        (input.tree !== undefined && found.tree !== input.tree)
      )
        throw new WorkspaceError(
          'REVISION_CONFLICT',
          'checkpoint identity already belongs to another request',
        );
      if (found.state !== 'ready')
        throw new WorkspaceError('REVISION_CONFLICT', 'checkpoint is not complete');
      return found;
    }
    const run = input.runId
      ? (this.db.prepare('SELECT session_id,last_seq FROM runs WHERE id=?').get(input.runId) as
          | { session_id: string; last_seq: number }
          | undefined)
      : undefined;
    if (input.runId && run?.session_id !== row.session_id)
      throw new WorkspaceError(
        'TARGET_NOT_FOUND',
        'checkpoint Run does not belong to this session',
      );
    const draft = {
      version: 2 as const,
      target: input.target ?? 'working_copy',
      ...(input.direct ? { direct: input.direct } : {}),
      ...(input.hunk ? { hunk: input.hunk } : {}),
      checkpointId: input.checkpointId,
      sessionId: row.session_id,
      runId: input.runId ?? null,
      runSeq:
        input.kind === 'before_run' ? 0 : (input.direct?.request?.runSeq ?? run?.last_seq ?? null),
      kind: input.kind,
      label: input.label,
      tree: null,
      createdAt: this.clock.nowIso(),
      files: 'tracked_and_unignored' as const,
    };
    this.db
      .prepare(`INSERT INTO file_checkpoints (id,session_id,run_id,kind,manifest_json,manifest_hash,state,pinned,created_at)
      VALUES (?,?,?,?,?,NULL,'incomplete',?,?)`)
      .run(
        input.checkpointId,
        row.session_id,
        draft.runId,
        input.kind,
        canonicalJson(draft),
        Number(input.pinned),
        draft.createdAt,
      );
    const manifest = CheckpointManifest.parse({
      ...draft,
      tree: input.tree ?? (await this.checkpointTree(row.worktree_path)),
    });
    const body = canonicalJson(manifest),
      hash = sha256(Buffer.from(body));
    this.db
      .prepare('UPDATE file_checkpoints SET manifest_json=?,manifest_hash=? WHERE id=?')
      .run(body, hash, input.checkpointId);
    await this.pin(
      input.direct ? this.directStore(row.session_id).directory : row.worktree_path,
      this.checkpointRef(row.session_id, input.checkpointId),
      manifest.tree,
    );
    this.db.prepare("UPDATE file_checkpoints SET state='ready' WHERE id=?").run(input.checkpointId);
    if (manifest.target === 'working_copy') {
      const registered = this.availableWorktree(row.session_id);
      if (registered && registered.worktree_path === row.worktree_path)
        this.db
          .prepare(
            'INSERT INTO result_checkpoint_targets(checkpoint_id,generation,copy_identity,baseline_seq) VALUES(?,?,?,(SELECT COALESCE(MAX(seq),0) FROM run_integration_baselines))',
          )
          .run(
            input.checkpointId,
            registered.copy_generation,
            this.folderIdentity(row.worktree_path),
          );
    }
    return { ...manifest, manifestHash: hash, state: 'ready', pinned: input.pinned };
  }

  async captureCheckpoint(sessionId: string, raw: unknown): Promise<FileCheckpoint> {
    const input = CaptureCheckpoint.parse(raw);
    const row = await this.checkpointTarget(sessionId, input.target);
    return this.lease(row.worktree_path, () =>
      this.checkpointAt(row, { ...input, kind: 'manual', pinned: true }),
    );
  }

  checkpointRef(sessionId: string, checkpointId: string) {
    return `refs/corral/${sessionId}/checkpoints/${sha256(Buffer.from(checkpointId))}`;
  }

  pinCheckpoint(sessionId: string, checkpointId: string, pinned: boolean) {
    const result = this.db
      .prepare("UPDATE file_checkpoints SET pinned=? WHERE id=? AND session_id=? AND state='ready'")
      .run(Number(pinned), checkpointId, sessionId);
    if (!result.changes) throw new WorkspaceError('TARGET_NOT_FOUND', 'no complete checkpoint');
  }

  async pruneCheckpoints(sessionId: string) {
    const copy = this.worktree(sessionId);
    const root = copy?.worktree_path ?? this.bindingOfSession(sessionId)?.root_path;
    if (!root) throw new WorkspaceError('TARGET_NOT_FOUND', 'checkpoint target is unavailable');
    return this.lease(root, async () => {
      const referenced = new Set(
        this.checkpointRestores(sessionId).flatMap((item) => [
          item.checkpointId,
          item.beforeCheckpointId,
        ]),
      );
      const cutoff = Date.parse(this.clock.nowIso()) - 30 * 86400_000;
      const expired: string[] = [];
      for (const checkpoint of this.checkpoints(sessionId)
        .filter((item) => item.state === 'ready')
        .slice(50)) {
        if (
          (!copy && !checkpoint.direct) ||
          checkpoint.pinned ||
          checkpoint.kind === 'runtime' ||
          checkpoint.kind === 'step_start' ||
          referenced.has(checkpoint.checkpointId) ||
          Date.parse(checkpoint.createdAt) >= cutoff
        )
          continue;
        const objects = checkpoint.direct ? this.directStore(sessionId).directory : root;
        await git(objects, [
          'update-ref',
          '-d',
          this.checkpointRef(sessionId, checkpoint.checkpointId),
        ]);
        this.db
          .prepare("UPDATE file_checkpoints SET state='expired' WHERE id=?")
          .run(checkpoint.checkpointId);
        expired.push(checkpoint.checkpointId);
      }
      const objects = this.directStore(sessionId).directory;
      if (existsSync(join(objects, 'HEAD'))) await git(objects, ['prune', '--expire=30.days.ago']);
      return { expired };
    });
  }

  checkpointRestores(sessionId: string): CheckpointRestore[] {
    return (
      this.db
        .prepare(
          'SELECT result_json FROM checkpoint_restores WHERE session_id=? ORDER BY rowid DESC',
        )
        .all(sessionId) as { result_json: string }[]
    ).map((row) => JSON.parse(row.result_json));
  }

  private restoreIdentity(sessionId: string, root: string) {
    const copy = this.availableWorktree(sessionId);
    if (!copy || copy.worktree_path !== root)
      throw new WorkspaceError('REVISION_CONFLICT', 'The working copy changed');
    return { generation: copy.copy_generation, copy_identity: this.folderIdentity(root) };
  }

  private restoreExpectation(sessionId: string, root: string, point: FileCheckpoint, tree: string) {
    if (point.target === 'original') return tree;
    const current = this.restoreIdentity(sessionId, root);
    const captured = this.db
      .prepare<[string], { generation: number; copy_identity: string }>(
        'SELECT generation,copy_identity FROM result_checkpoint_targets WHERE checkpoint_id=?',
      )
      .get(point.checkpointId);
    if (
      captured?.generation === current.generation &&
      captured.copy_identity === current.copy_identity
    )
      return tree;
    if (point.hunk) throw new WorkspaceError('REVISION_CONFLICT', 'The hunk target changed');
    return sha256(canonicalJson({ sessionId, checkpointId: point.checkpointId, tree, ...current }));
  }

  async planCheckpointRestore(
    sessionId: string,
    checkpointId: string,
    manifestHash: string,
  ): Promise<CheckpointRestorePlan> {
    const selected = this.checkpoints(sessionId).find((item) => item.checkpointId === checkpointId);
    const row = selected?.direct
      ? await this.directCheckpointTarget(sessionId, selected.direct)
      : await this.checkpointTarget(sessionId, selected?.target);
    if (!row) throw new WorkspaceError('TARGET_NOT_FOUND', 'this session has no working copy');
    return this.lease(row.worktree_path, async () => {
      const checkpoint = this.checkpoints(sessionId).find(
        (item) => item.checkpointId === checkpointId,
      );
      if (
        !checkpoint ||
        checkpoint.state !== 'ready' ||
        !checkpoint.tree ||
        checkpoint.manifestHash !== manifestHash
      )
        throw new WorkspaceError('REVISION_CONFLICT', 'checkpoint is not complete or has changed');
      if (checkpoint.direct)
        return {
          checkpointId,
          manifestHash,
          target: 'original',
          ...(await this.directRestorePlan(checkpoint, row.worktree_path)),
        };
      const currentTree = await this.checkpointTree(row.worktree_path);
      const expectedTree = this.restoreExpectation(
        sessionId,
        row.worktree_path,
        checkpoint,
        currentTree,
      );
      if (checkpoint.hunk && checkpoint.hunk.expectedTree !== expectedTree)
        throw new WorkspaceError('REVISION_CONFLICT', 'hunk target changed since preview');
      return {
        checkpointId,
        manifestHash,
        target: checkpoint.target ?? 'working_copy',
        expectedTree,
        currentTree,
        targetTree: checkpoint.tree,
        files: await this.changedPaths(row.worktree_path, currentTree, checkpoint.tree),
      };
    });
  }

  async restoreCheckpoint(sessionId: string, raw: unknown): Promise<CheckpointRestore> {
    const request = RestoreCheckpoint.parse(raw);
    const requestHash = sha256(Buffer.from(canonicalJson({ sessionId, ...request })));
    const selected = this.checkpoints(sessionId).find(
      (item) => item.checkpointId === request.checkpointId,
    );
    const row = selected?.direct
      ? await this.directCheckpointTarget(sessionId, selected.direct)
      : await this.checkpointTarget(sessionId, selected?.target);
    if (!row) throw new WorkspaceError('TARGET_NOT_FOUND', 'this session has no working copy');
    return this.lease(row.worktree_path, async () => {
      const previous = this.db
        .prepare('SELECT request_hash,result_json FROM checkpoint_restores WHERE id=?')
        .get(request.operationId) as { request_hash: string; result_json: string } | undefined;
      if (previous) {
        if (previous.request_hash !== requestHash)
          throw new WorkspaceError('REVISION_CONFLICT', 'restore identity has different content');
        return JSON.parse(previous.result_json) as CheckpointRestore;
      }
      const record = this.db
        .prepare('SELECT * FROM file_checkpoints WHERE id=? AND session_id=?')
        .get(request.checkpointId, sessionId) as
        | { state: string; manifest_json: string; manifest_hash: string }
        | undefined;
      if (!record || record.state !== 'ready')
        throw new WorkspaceError('TARGET_NOT_FOUND', 'checkpoint is not complete');
      if (
        record.manifest_hash !== request.manifestHash ||
        sha256(Buffer.from(record.manifest_json)) !== request.manifestHash
      )
        throw new WorkspaceError('REVISION_CONFLICT', 'checkpoint manifest changed');
      const manifest = CheckpointManifest.parse(JSON.parse(record.manifest_json));
      const store = manifest.direct ? this.directStore(sessionId) : undefined;
      const objects = store?.directory ?? row.worktree_path;
      if (store) this.assertFolderFree(accessKey(row.worktree_path), true);
      const refTree = await gitText(objects, [
        'rev-parse',
        '--verify',
        this.checkpointRef(sessionId, request.checkpointId),
      ]);
      if (
        manifest.sessionId !== sessionId ||
        manifest.checkpointId !== request.checkpointId ||
        refTree !== manifest.tree
      )
        throw new WorkspaceError('REVISION_CONFLICT', 'checkpoint retention reference changed');
      const scoped = manifest.direct
        ? await this.directRestorePlan(selected!, row.worktree_path)
        : undefined;
      const currentTree = scoped?.currentTree ?? (await this.checkpointTree(row.worktree_path));
      const targetTree = scoped?.targetTree ?? manifest.tree;
      const snapshot = async () => {
        if (!store) return this.checkpointTree(row.worktree_path);
        const isGit = this.bindingOfSession(sessionId)?.is_git === 1;
        return (await store.capture(row.worktree_path, isGit, boundedFile)).tree;
      };
      if (
        (scoped?.expectedTree ??
          this.restoreExpectation(sessionId, row.worktree_path, selected!, currentTree)) !==
        request.expectedTree
      )
        throw new WorkspaceError(
          'REVISION_CONFLICT',
          'working copy changed since the restore was prepared',
        );
      if (manifest.hunk) {
        if (manifest.hunk.expectedTree !== request.expectedTree)
          throw new WorkspaceError(
            'REVISION_CONFLICT',
            'hunk approval belongs to another target tree',
          );
        await expectFile(row.worktree_path, manifest.hunk.path, manifest.hunk.beforeHash);
      }
      const paths = scoped?.files ?? (await this.changedPaths(objects, currentTree, targetTree));
      if (paths.length > 10000)
        throw new WorkspaceError('CAPABILITY_DENIED', 'restore is limited to 10000 files');
      const restorePaths: RestorePath[] = [];
      for (const file of paths) {
        const change: RestorePath = { path: file.path, before: null, after: null };
        safeRelative(file.path);
        await assertPlainPath(row.worktree_path, file.path);
        for (const side of ['before', 'after'] as const) {
          const tree = side === 'before' ? currentTree : targetTree;
          const entry = await gitText(objects, ['ls-tree', tree, '--', `:(literal)${file.path}`]);
          if (entry) {
            const blob = /^(100644|100755) blob ([0-9a-f]+)\t/.exec(entry);
            if (!blob)
              throw new WorkspaceError('CAPABILITY_DENIED', 'restore supports plain files only');
            change[side] = { mode: blob[1]!, oid: blob[2]! };
          }
        }
        if (store) restorePaths.push(change);
        if (paths.some((other) => other.path.startsWith(`${file.path}/`)))
          throw new WorkspaceError(
            'CAPABILITY_DENIED',
            'file/directory transitions require manual recovery',
          );
      }
      const beforeId = `checkpoint_${requestHash.slice(0, 32)}`;
      const result: CheckpointRestore = {
        operationId: request.operationId,
        target: manifest.target ?? 'working_copy',
        checkpointId: request.checkpointId,
        beforeCheckpointId: beforeId,
        from: currentTree,
        to: targetTree,
        state: 'applying',
        createdAt: this.clock.nowIso(),
      };
      const save = () =>
        this.db
          .prepare('UPDATE checkpoint_restores SET result_json=? WHERE id=?')
          .run(canonicalJson(result), request.operationId);
      this.db
        .prepare(
          'INSERT INTO checkpoint_restores (id,session_id,request_hash,result_json) VALUES (?,?,?,?)',
        )
        .run(request.operationId, sessionId, requestHash, canonicalJson(result));
      if (!manifest.direct) {
        const generation = this.availableWorktree(sessionId)?.copy_generation;
        if (generation)
          this.db
            .prepare('INSERT INTO result_restore_targets VALUES(?,?)')
            .run(request.operationId, generation);
      }
      const index = join(tmpdir(), `corral-restore-${randomUUID()}`);
      const env = {
        ...(store ? {} : await this.checkpointEnvironment(row.worktree_path)),
        GIT_INDEX_FILE: index,
      };
      const writer = { kind: 'user' as const, id: 'restore_' + requestHash };
      let holdsFolder = false;
      try {
        await this.checkpointAt(row, {
          checkpointId: beforeId,
          label: 'Before checkpoint restore',
          kind: 'before_restore',
          target: manifest.target ?? 'working_copy',
          ...(manifest.direct
            ? {
                direct: {
                  bindingId: manifest.direct.bindingId,
                  rootIdentity: manifest.direct.rootIdentity,
                  restoreOperationId: request.operationId,
                },
              }
            : {}),
          tree: currentTree,
          pinned: true,
        });
        if (store)
          await this.pin(objects, this.checkpointRef(sessionId, beforeId) + '-result', targetTree);
        if ((await snapshot()) !== currentTree) throw new Error('changed before restore');
        const currentTarget = manifest.direct
          ? await this.directCheckpointTarget(sessionId, manifest.direct)
          : await this.checkpointTarget(sessionId, manifest.target);
        if (currentTarget.worktree_path !== row.worktree_path)
          throw new Error('restore target changed');
        if (store) {
          this.assertFolderFree(accessKey(row.worktree_path), true);
          this.workspaceAccess.acquire(writer, sessionId, row.worktree_path, true, 1);
          holdsFolder = true;
          const journal = join(row.worktree_path, `.corral-restore-${requestHash}`);
          const applied = await applyRestorePaths(
            row.worktree_path,
            journal,
            restorePaths,
            this.io,
            assertPlainPath,
            async () => (await snapshot()) === targetTree,
            objects,
          );
          result.state = applied ? 'applied' : 'partial';
        } else {
          await git(row.worktree_path, ['read-tree', currentTree], { env });
          await git(row.worktree_path, ['update-index', '--refresh'], { env });
          if (
            this.restoreExpectation(sessionId, row.worktree_path, selected!, currentTree) !==
            request.expectedTree
          )
            throw new Error('restore target changed');
          await git(row.worktree_path, ['read-tree', '-u', '-m', currentTree, manifest.tree], {
            env,
          });
          if (manifest.hunk)
            await expectFile(row.worktree_path, manifest.hunk.path, manifest.hunk.afterHash);
          result.state = (await snapshot()) === manifest.tree ? 'applied' : 'partial';
        }
      } catch (error) {
        const current = await snapshot().catch(() => null);
        result.state =
          error instanceof RestorePathChanged
            ? 'partial'
            : current === currentTree
              ? 'refused'
              : current
                ? 'partial'
                : 'uncertain';
      } finally {
        if (holdsFolder) this.workspaceAccess.release(writer, true);
        await rm(index, { force: true });
      }
      save();
      return result;
    });
  }

  private async pin(worktree: string, ref: string, tree: string) {
    await git(worktree, ['update-ref', ref, tree]);
  }

  /** A command's tree: a Git snapshot of a working copy, or a fingerprint that writes nothing. */
  private async commandTree(root: string, gitSnapshot: boolean): Promise<string> {
    return gitSnapshot ? this.snapshotTree(root) : (await this.folderFingerprint(root)).hash;
  }

  async scheduleContent(
    projectId: string,
    destination: ScheduleDraft['destination'],
  ): Promise<string | null> {
    const copy =
      destination.kind === 'existing' ? this.availableWorktree(destination.sessionId) : null;
    const binding = this.binding(projectId);
    const root = copy?.worktree_path ?? binding?.root_path;
    if (!root) return null;
    if (destination.kind === 'new' && destination.target === 'worktree')
      return gitText(root, ['rev-parse', '--verify', 'HEAD^{tree}']);
    if (!copy && !binding?.is_git) {
      const { hash, complete } = await this.folderFingerprint(root);
      return complete ? hash : null;
    }
    return this.snapshotTree(root, undefined, {
      env: await checkGitEnvironment(root),
      excluded: ['.corral-state'],
    });
  }

  /**
   * Identity of a linked folder's plain files. Symlinks, `.git` and `.corral` are skipped, so the
   * hash is not a checkpoint and does not follow a link out of the folder.
   */
  private async folderFingerprint(root: string): Promise<{ hash: string; complete: boolean }> {
    const pending = [''];
    const parts: string[] = [];
    let visited = 0;
    let truncated = false;
    while (pending.length && parts.length <= 500 && visited < 2000) {
      const rel = pending.shift() ?? '';
      let dir: Awaited<ReturnType<typeof opendir>>;
      try {
        dir = await opendir(join(root, rel));
      } catch {
        continue;
      }
      for await (const entry of dir) {
        if (
          entry.name === 'node_modules' ||
          entry.name === '.git' ||
          entry.name === '.corral' ||
          entry.name === '.corral-state'
        )
          continue;
        if (entry.isSymbolicLink()) continue;
        if (++visited >= 2000) {
          truncated = true;
          break;
        }
        const path = rel ? `${rel}/${entry.name}` : entry.name;
        try {
          safeRelative(path);
        } catch {
          continue;
        }
        if (entry.isDirectory()) pending.push(path);
        else if (entry.isFile()) {
          const info = await lstat(join(root, path));
          parts.push(`${path}\0${info.size}\0${Math.trunc(info.mtimeMs)}`);
        }
        if (parts.length > 500) {
          truncated = true;
          break;
        }
      }
    }
    parts.sort();
    return {
      hash: sha256(Buffer.from(`${truncated ? 'truncated' : 'complete'}\n${parts.join('\n')}`)),
      complete: !truncated && !pending.length,
    };
  }

  private async draftGitEnvironment(path: string, original?: string) {
    const expected = original ? canonicalEditorWorktree(this.worktreeRoot, path) : path;
    if (!expected) throw new WorkspaceError('REVISION_CONFLICT', 'REVISION_CONFLICT');
    const ceiling = { GIT_CEILING_DIRECTORIES: dirname(expected), GIT_NO_REPLACE_OBJECTS: '1' };
    const root = await gitText(path, ['rev-parse', '--show-toplevel'], ceiling).catch(() => null);
    if (
      !root ||
      (await realpath(root).catch(() => null)) !== expected ||
      (original && !(await registeredEditorWorktree(expected, original)))
    )
      throw new WorkspaceError('REVISION_CONFLICT', 'REVISION_CONFLICT');
    return { ...(await checkGitEnvironment(path)), ...ceiling };
  }

  private async checkpointEnvironment(root: string) {
    const env = await checkGitEnvironment(root);
    const count = Number(env.GIT_CONFIG_COUNT);
    env.GIT_CONFIG_COUNT = String(count + 1);
    env['GIT_CONFIG_KEY_' + count] = 'core.autocrlf';
    env['GIT_CONFIG_VALUE_' + count] = 'false';
    env.GIT_ATTR_SOURCE = await gitText(root, ['mktree'], env);
    return env;
  }

  private async checkpointTree(root: string) {
    return this.snapshotTree(root, undefined, {
      env: await this.checkpointEnvironment(root),
      excluded: [],
      raw: true,
    });
  }

  private async snapshotTree(
    worktree: string,
    isolation?: 'linux-bwrap',
    draft?: { env: Record<string, string>; excluded: string[]; raw?: boolean },
  ): Promise<string> {
    const index = join(tmpdir(), `corral-index-${randomUUID()}`);
    const checked = draft?.env ?? (await checkGitEnvironment(worktree));
    const env = {
      ...checked,
      GIT_NO_LAZY_FETCH: '1',
      GIT_NO_REPLACE_OBJECTS: '1',
      GIT_INDEX_FILE: index,
    };
    try {
      if (isolation || draft?.raw) {
        const entries = await git(worktree, ['ls-files', '--stage', '-z'], {
          env: draft?.raw ? await checkGitEnvironment(worktree) : checked,
        });
        await git(worktree, ['update-index', '-z', '--index-info'], { env, input: entries.stdout });
      } else await git(worktree, ['read-tree', 'HEAD'], { env });
      const excluded = draft?.excluded ?? [];
      if (excluded.length)
        await git(
          worktree,
          [
            'rm',
            '--cached',
            '--ignore-unmatch',
            '-rf',
            '--',
            ...excluded.map((path) => ':(top,literal)' + path),
          ],
          { env },
        );
      await git(
        worktree,
        ['add', '-A', '--', '.', ...excluded.map((path) => ':(top,exclude,literal)' + path)],
        { env },
      );
      return await gitText(worktree, ['write-tree'], env);
    } finally {
      await rm(index, { force: true });
    }
  }

  sessionOfRun(runId: string): string | null {
    const row = this.db.prepare('SELECT session_id FROM runs WHERE id = ?').get(runId) as
      | { session_id: string | null }
      | undefined;
    return row?.session_id ?? null;
  }

  /** Records a run's start or end snapshot, inside the write lease so no write is half-seen. */
  async snapshotRun(runId: string, sessionId: string, phase: 'start' | 'end') {
    if (phase === 'end') {
      this.reads.delete(runId);
      this.hashlineReads.delete(runId);
    }
    const row = this.worktree(sessionId);
    if (!row) return null;
    const existing = this.runTree(runId, phase);
    if (existing) return existing;
    const key = `${runId}:${phase}`;
    const pending = this.pendingSnapshots.get(key);
    if (pending) return pending;
    const admitted =
      phase === 'end' &&
      this.db
        .prepare('SELECT 1 FROM result_run_targets WHERE run_id=? AND session_id=?')
        .get(runId, sessionId);
    const work = this.lease(row.worktree_path, async () => {
      if (admitted && !this.ownsResultCopy(runId, row)) return null;
      const access = this.runAccess.get(runId);
      const tree =
        access?.writer === 0 && access.tree
          ? access.tree
          : await this.snapshotTree(row.worktree_path);
      await this.pin(row.worktree_path, `refs/corral/${sessionId}/runs/${runId}/${phase}`, tree);
      await this.checkpointAt(row, {
        checkpointId: `checkpoint_${sha256(Buffer.from(`${runId}:${phase}`)).slice(0, 32)}`,
        label: phase === 'start' ? 'Before Run' : 'After Run',
        kind: phase === 'start' ? 'before_run' : 'after_run',
        runId,
        tree,
        pinned: false,
      });
      if (admitted && !this.ownsResultCopy(runId, row)) return null;
      this.db
        .prepare(
          `INSERT OR IGNORE INTO run_snapshots (run_id, phase, session_id, tree, captured_at)
         VALUES (?, ?, ?, ?, ?)`,
        )
        .run(runId, phase, sessionId, tree, this.clock.nowIso());
      return tree;
    });
    this.pendingSnapshots.set(key, work);
    try {
      return await work;
    } finally {
      this.pendingSnapshots.delete(key);
    }
  }

  /** Each run's start and end trees in this session, for "was this checked?" on run cards. */
  runSnapshots(sessionId: string) {
    return this.db
      .prepare('SELECT run_id AS runId, phase, tree FROM run_snapshots WHERE session_id = ?')
      .all(sessionId) as { runId: string; phase: 'start' | 'end'; tree: string }[];
  }

  /** A run's start snapshot, taken just before the run was started. */
  async recordRunStart(runId: string, sessionId: string, tree: string) {
    const row = this.worktree(sessionId);
    if (!row) return;
    await this.pin(row.worktree_path, `refs/corral/${sessionId}/runs/${runId}/start`, tree);
    this.db
      .prepare(
        `INSERT OR IGNORE INTO run_snapshots (run_id, phase, session_id, tree, captured_at)
         VALUES (?, 'start', ?, ?, ?)`,
      )
      .run(runId, sessionId, tree, this.clock.nowIso());
    await this.lease(row.worktree_path, () =>
      this.checkpointAt(row, {
        checkpointId: `checkpoint_${sha256(Buffer.from(`${runId}:start`)).slice(0, 32)}`,
        label: 'Before Run',
        kind: 'before_run',
        runId,
        tree,
        pinned: false,
      }),
    );
  }

  private runTree(runId: string, phase: 'start' | 'end'): string | null {
    const row = this.db
      .prepare('SELECT tree FROM run_snapshots WHERE run_id = ? AND phase = ?')
      .get(runId, phase) as { tree: string } | undefined;
    return row?.tree ?? null;
  }

  /** Marks what is there now as reviewed: the "since last review" scope starts here. */
  async markReviewed(sessionId: string, expected?: MarkBriefRead) {
    const row = this.worktree(sessionId);
    if (!row) throw new WorkspaceError('TARGET_NOT_FOUND', 'this session has no working copy');
    return this.lease(row.worktree_path, async () => {
      const tree = await this.snapshotTree(row.worktree_path);
      const current = this.worktree(sessionId);
      if (
        !current ||
        current.copy_generation !== row.copy_generation ||
        (expected &&
          (current.pinned_head_tree ||
            current.copy_generation !== expected.copyGeneration ||
            current.base_tree !== expected.baseTree ||
            tree !== expected.headTree ||
            current.reviewed_tree !== expected.readTree ||
            this.hasUnsafeWorktreeOwner(sessionId)))
      )
        throw new WorkspaceError(
          'REVISION_CONFLICT',
          'The working copy changed. Read the brief again.',
        );
      await this.pin(row.worktree_path, `refs/corral/${sessionId}/reviewed`, tree);
      this.db
        .prepare(
          'UPDATE session_worktrees SET reviewed_tree = ?, reviewed_at = ? WHERE session_id = ? AND copy_generation = ?',
        )
        .run(tree, this.clock.nowIso(), sessionId, current.copy_generation);
    });
  }

  // ── comparing ───────────────────────────────────────────────────────────────

  private runPoint(runId: string, phase: 'start' | 'end') {
    return this.db
      .prepare<[string, string], { sessionId: string; capturedAt: string }>(
        'SELECT session_id AS sessionId, captured_at AS capturedAt FROM run_snapshots WHERE run_id=? AND phase=?',
      )
      .get(runId, phase);
  }

  private async runHead(runId: string, phase: 'start' | 'end'): Promise<string | null> {
    const point = this.runPoint(runId, phase);
    const copy = point && this.worktree(point.sessionId);
    return copy ? headAt(copy.worktree_path, point.capturedAt) : null;
  }

  private directTrees(sessionId: string, runId: string | null): ComparedTrees {
    const directory = this.directStore(sessionId).directory;
    const snapshot = readDirectRunSnapshot(this.db, sessionId, runId);
    return snapshot.kind === 'snapshot'
      ? { from: snapshot.from, to: snapshot.to, unavailable: null, directory, direct: true }
      : { from: null, to: null, unavailable: snapshot.reason, directory, direct: true };
  }

  private async trees(
    sessionId: string,
    scope: Extract<ChangeScope, { kind: 'session' | 'review' | 'run' }>,
    runEnded: (runId: string) => boolean,
  ): Promise<ComparedTrees | null> {
    const row = this.worktree(sessionId);
    if (!row) {
      const mode = this.sessionFiles(sessionId).mode;
      if (scope.kind === 'run' && mode === 'none') return null;
      if (scope.kind === 'review' || mode !== 'direct')
        throw new WorkspaceError('TARGET_NOT_FOUND', 'this session has no working copy');
      return this.directTrees(sessionId, scope.kind === 'run' ? scope.runId : null);
    }
    const directory = row.worktree_path;
    const copy = scope.kind === 'session' ? this.copyOf(sessionId) : null;
    const reviewComparison =
      copy?.reviewPrOrigin && copy.pinnedHeadTree && copy.copyGeneration === row.copy_generation
        ? {
            copyGeneration: row.copy_generation,
            origin: {
              headSha: copy.reviewPrOrigin.headSha,
              baseRefName: copy.reviewPrOrigin.baseRefName,
              baseSha: copy.reviewPrOrigin.baseSha,
              mergeBase: copy.reviewPrOrigin.mergeBase,
            },
          }
        : undefined;
    const now = async () => {
      const tree = await this.snapshotTree(directory);
      await this.pin(directory, `refs/corral/${sessionId}/latest`, tree);
      return tree;
    };
    const head = () => gitText(directory, ['rev-parse', '--verify', 'HEAD']).catch(() => null);
    if (scope.kind === 'session')
      return {
        from: row.base_tree,
        to: await now(),
        unavailable: null,
        directory,
        moved: async () => ({
          capturedAt: row.created_at,
          startHead: row.base_commit,
          endHead: await head(),
        }),
        ...(reviewComparison ? { reviewComparison } : {}),
      };
    if (scope.kind === 'review') {
      const reviewedAt = row.reviewed_tree
        ? ((this.db
            .prepare('SELECT reviewed_at FROM session_worktrees WHERE session_id=?')
            .pluck()
            .get(sessionId) as string | null | undefined) ?? null)
        : null;
      return {
        from: row.reviewed_tree ?? row.base_tree,
        to: await now(),
        unavailable: null,
        directory,
        moved: async () => ({
          capturedAt: reviewedAt ?? row.created_at,
          startHead: reviewedAt ? await headAt(directory, reviewedAt) : row.base_commit,
          endHead: await head(),
        }),
      };
    }
    const start = this.runTree(scope.runId, 'start');
    if (!start) {
      const direct = this.directTrees(sessionId, scope.runId);
      return direct.from
        ? direct
        : { from: null, to: null, unavailable: 'no baseline was recorded for this run', directory };
    }
    if (runEnded(scope.runId)) await this.pendingSnapshots.get(`${scope.runId}:end`);
    const saved = runEnded(scope.runId) ? this.runTree(scope.runId, 'end') : null;
    const end = runEnded(scope.runId) ? saved : await now();
    if (!end)
      return {
        from: start,
        to: null,
        unavailable: 'no end tree was recorded for this run',
        directory,
      };
    return {
      from: start,
      to: end,
      unavailable: null,
      directory,
      moved: async () => ({
        capturedAt: this.runPoint(scope.runId, 'start')?.capturedAt ?? '',
        startHead: await this.runHead(scope.runId, 'start'),
        endHead: saved ? await this.runHead(scope.runId, 'end') : await head(),
      }),
    };
  }

  async markPulledIn(
    cwd: string,
    from: string,
    to: string,
    files: FileChange[],
    moved: () => Promise<HeadMove>,
    runGit = git,
  ) {
    if (!files.some((file) => file.provenance === 'external_observed')) return;
    const { capturedAt, startHead, endHead } = await moved();
    const since = unixSeconds(capturedAt);
    if (!startHead || !endHead || startHead === endHead || !Number.isFinite(since)) return;
    const range = { from, to, capturedAt: since, startHead, endHead };
    const key = canonicalJson([cwd, range]);
    let authored = this.authoredPaths.get(key);
    if (!authored) {
      authored = (await listAuthoredPaths(cwd, range, runGit).catch(() => null)) ?? undefined;
      if (!authored) return;
      if (this.authoredPaths.size >= 1000)
        this.authoredPaths.delete(this.authoredPaths.keys().next().value as string);
      this.authoredPaths.set(key, authored);
    }
    for (const file of files)
      if (file.provenance === 'external_observed' && isGitImport(file.path, authored))
        file.provenance = 'pulled_in';
  }

  async markRunPulledIn(runId: string, from: string, to: string, files: FileChange[]) {
    const start = this.runPoint(runId, 'start');
    const copy = start && this.worktree(start.sessionId);
    if (!copy) return;
    await this.markPulledIn(copy.worktree_path, from, to, files, async () => ({
      capturedAt: start.capturedAt,
      startHead: await this.runHead(runId, 'start'),
      endHead: await this.runHead(runId, 'end'),
    }));
  }

  async directRunChanges(sessionId: string, runId: string) {
    const snapshot = readDirectRunSnapshot(this.db, sessionId, runId);
    if (snapshot.kind === 'unavailable') return snapshot;
    const files = await this.recordedTreeChanges(
      sessionId,
      runId,
      this.directStore(sessionId).directory,
      snapshot.from,
      snapshot.to,
    ).catch(() => null);
    return files
      ? { ...snapshot, files }
      : { kind: 'unavailable' as const, reason: 'snapshot_missing' as const };
  }

  private async callChanges(
    sessionId: string,
    scope: Extract<ChangeScope, { kind: 'call' }>,
    runEnded: (runId: string) => boolean,
  ): Promise<ChangeSet> {
    const call = this.db
      .prepare<[string, string, string], { effectId: string | null }>(
        `SELECT json_extract(c.value,'$.effectId') AS effectId
           FROM runs r, json_each(r.projection_json,'$.toolCalls') c
          WHERE r.id=? AND r.session_id=? AND c.key=?`,
      )
      .get(scope.runId, sessionId, scope.toolCallId);
    if (!call) throw new WorkspaceError('TARGET_NOT_FOUND', 'this run has no such tool call');
    const none = (
      unavailable: string | null = null,
      callEvidence?: CallChangeEvidence,
    ): ChangeSet => ({
      scope,
      ...(callEvidence ? { callEvidence } : {}),
      from: null,
      to: null,
      unavailable,
      files: [],
    });
    const row = this.worktree(sessionId);
    const command = call.effectId
      ? this.db
          .prepare<
            [string, string, string],
            {
              beforeTree: string;
              afterTree: string | null;
              createdAt: string;
              updatedAt: string;
              kind: string | null;
              unavailable: string | null;
            }
          >(
            `SELECT before_tree beforeTree, after_tree afterTree, created_at createdAt, updated_at updatedAt,
               json_extract(plan_json,'$.workspaceKind') kind,
               json_extract(plan_json,'$.restorePointUnavailable') unavailable
               FROM command_operations
              WHERE session_id=? AND run_id=? AND json_extract(owner_json,'$.effectId')=?
              ORDER BY rowid DESC LIMIT 1`,
          )
          .get(sessionId, scope.runId, call.effectId)
      : undefined;
    if (command) {
      const direct = command.kind === 'project_folder';
      if (direct && command.unavailable)
        return none(command.unavailable, { kind: 'command_window' });
      if (!command.afterTree) return none('not_confirmed', { kind: 'command_window' });
      const directory = direct ? this.directStore(sessionId).directory : row?.worktree_path;
      if (!directory)
        throw new WorkspaceError('TARGET_NOT_FOUND', 'this session has no working copy');
      const { beforeTree: from, afterTree: to } = command;
      const files = await this.recordedTreeChanges(
        sessionId,
        scope.runId,
        directory,
        from,
        to,
      ).catch(() => null);
      if (!files) return none('snapshot_missing', { kind: 'command_window' });
      if (!direct)
        await this.markPulledIn(directory, from, to, files, async () => ({
          capturedAt: command.createdAt,
          startHead: await headAt(directory, command.createdAt),
          endHead: await headAt(directory, command.updatedAt),
        }));
      return {
        scope,
        from,
        to,
        unavailable: null,
        files,
        callEvidence: { kind: 'command_window' },
      };
    }
    const writes = this.db
      .prepare<
        [string, string, string],
        {
          kind: 'write' | 'delete' | 'move';
          path: string;
          toPath: string | null;
          beforeHash: string | null;
          afterHash: string | null;
          createdAt: string;
          updatedAt: string;
        }
      >(
        `SELECT kind, path, to_path toPath, before_hash beforeHash, after_hash afterHash,
           created_at createdAt, updated_at updatedAt
           FROM file_operations
          WHERE session_id=? AND run_id=? AND tool_call_id=? AND state='applied'
          ORDER BY created_at, rowid`,
      )
      .all(sessionId, scope.runId, scope.toolCallId);
    const first = writes[0],
      last = writes.at(-1);
    if (!row || !first || !last) return none();
    const directory = row.worktree_path;
    const sides = new Map<string, Omit<HashOnlyChange, 'path'>>();
    const touch = (path: string, beforeHash: string | null, afterHash: string | null) => {
      const prior = sides.get(path);
      sides.set(path, { beforeHash: prior ? prior.beforeHash : beforeHash, afterHash });
    };
    for (const write of writes) {
      touch(write.path, write.beforeHash, write.kind === 'write' ? write.afterHash : null);
      if (write.toPath) touch(write.toPath, null, write.afterHash);
    }
    const confirmedCall = (): CallChangeEvidence => {
      const unknown = this.unconfirmedAuthors(sessionId, scope.runId);
      return {
        kind: 'file_operation',
        paths: [...sides]
          .filter(([path, side]) => side.beforeHash !== side.afterHash && !unknown(path))
          .map(([path]) => path),
      };
    };
    const hashOnly = (): ChangeSet => ({
      ...none(null, confirmedCall()),
      hashOnly: [...sides].map(([path, side]) => ({ path, ...side })),
    });
    const points = [
      ...this.db
        .prepare<[string, string], { tree: string; at: string; edge: 'start' | 'end' }>(
          'SELECT tree, captured_at AS at, phase AS edge FROM run_snapshots WHERE run_id=? AND session_id=?',
        )
        .all(scope.runId, sessionId)
        .map((point) => ({ ...point, rank: point.edge === 'start' ? 0 : Number.MAX_SAFE_INTEGER })),
      ...this.db
        .prepare<
          [string, string],
          { beforeTree: string; afterTree: string | null; createdAt: string; updatedAt: string }
        >(
          `SELECT before_tree beforeTree, after_tree afterTree, created_at createdAt, updated_at updatedAt
             FROM command_operations
            WHERE session_id=? AND run_id=? AND json_extract(plan_json,'$.workspaceKind')='worktree'
              AND json_extract(plan_json,'$.workspaceRef.kind')='session_paddock'
            ORDER BY rowid`,
        )
        .all(sessionId, scope.runId)
        .flatMap((made, index) => [
          { tree: made.beforeTree, at: made.createdAt, edge: null, rank: 1 + index * 2 },
          ...(made.afterTree
            ? [{ tree: made.afterTree, at: made.updatedAt, edge: null, rank: 2 + index * 2 }]
            : []),
        ]),
    ];
    if (!runEnded(scope.runId)) {
      const tree = await this.snapshotTree(directory);
      await this.pin(directory, `refs/corral/${sessionId}/latest`, tree);
      points.push({ tree, at: this.clock.nowIso(), edge: 'end', rank: Number.MAX_SAFE_INTEGER });
    }
    points.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.rank - b.rank));
    const nearest = (trees: string[]) => [...new Set(trees)].slice(0, 16);
    const earlier = nearest(
      points
        .filter((point) => point.edge !== 'end' && point.at <= first.createdAt)
        .map((point) => point.tree)
        .reverse(),
    );
    const later = nearest(
      points
        .filter((point) => point.edge !== 'start' && point.at >= last.updatedAt)
        .map((point) => point.tree),
    );
    const hashes = new Map<string, Promise<string | null>>();
    const hashAt = (tree: string, path: string) => {
      const key = `${tree}:${path}`;
      const known = hashes.get(key);
      if (known) return known;
      const read = git(directory, ['cat-file', 'blob', key], {
        maxBuffer: MAX_TEXT + 1,
        allowTruncatedStdout: true,
      }).then(
        (result) => (result.truncated ? 'too_large' : sha256(result.stdout)),
        () => null,
      );
      hashes.set(key, read);
      return read;
    };
    const holding = async (trees: string[], side: 'beforeHash' | 'afterHash') => {
      for (const tree of trees) {
        const held = await Promise.all(
          [...sides].map(async ([path, expected]) => (await hashAt(tree, path)) === expected[side]),
        );
        if (held.every(Boolean)) return tree;
      }
      return null;
    };
    const from = await holding(earlier, 'beforeHash');
    const to =
      from &&
      ((await holding(later, 'afterHash')) ??
        (await this.treeFromRecordedArgs(directory, from, scope, sides)));
    if (!from || !to) return hashOnly();
    const files = await this.recordedTreeChanges(sessionId, scope.runId, directory, from, to).catch(
      () => null,
    );
    if (!files) return hashOnly();
    return {
      scope,
      from,
      to,
      unavailable: null,
      callEvidence: confirmedCall(),
      files: files.filter((file) => sides.has(file.path)),
    };
  }

  private async treeFromRecordedArgs(
    directory: string,
    base: string,
    scope: Extract<ChangeScope, { kind: 'call' }>,
    sides: Map<string, Omit<HashOnlyChange, 'path'>>,
  ): Promise<string | null> {
    const [[path, side] = [], ...others] = [...sides];
    if (!path || !side?.afterHash || others.length) return null;
    const saved = this.db
      .prepare<[string, string], { args: string; truncated: number }>(
        'SELECT args_json AS args, truncated FROM run_tool_args WHERE run_id=? AND tool_call_id=?',
      )
      .get(scope.runId, scope.toolCallId);
    if (!saved || saved.truncated) return null;
    let args: Record<string, unknown> | null;
    try {
      args = JSON.parse(saved.args);
    } catch {
      return null;
    }
    const text = [args?.text, args?.content].find(
      (value): value is string =>
        typeof value === 'string' && sha256(Buffer.from(value)) === side.afterHash,
    );
    if (text === undefined) return null;
    const index = join(tmpdir(), `corral-call-${randomUUID()}`);
    const env = {
      ...(await checkGitEnvironment(directory)),
      GIT_NO_LAZY_FETCH: '1',
      GIT_NO_REPLACE_OBJECTS: '1',
      GIT_LITERAL_PATHSPECS: '1',
      GIT_INDEX_FILE: index,
    };
    try {
      await git(directory, ['read-tree', base], { env });
      const mode = (await gitText(directory, ['ls-files', '--stage', '--', path], env)).split(
        ' ',
      )[0];
      const blob = (
        await git(directory, ['hash-object', '-w', '--stdin'], { env, input: Buffer.from(text) })
      ).stdout
        .toString('utf8')
        .trim();
      await git(
        directory,
        [
          'update-index',
          '--add',
          '--cacheinfo',
          `${mode === '100755' ? mode : '100644'},${blob},${path}`,
        ],
        { env },
      );
      return await gitText(directory, ['write-tree'], env);
    } catch {
      return null;
    } finally {
      await rm(index, { force: true });
    }
  }

  private async otherRunChanges(
    sessionId: string,
    scope: Extract<ChangeScope, { kind: 'runs' }>,
    runEnded: (runId: string) => boolean,
  ): Promise<ChangeSet> {
    const end = async (runId: string) => {
      const run = this.db
        .prepare<[string], { sessionId: string; projectId: string }>(
          `SELECT r.session_id AS sessionId, s.project_id AS projectId
             FROM runs r JOIN work_sessions s ON s.id=r.session_id WHERE r.id=?`,
        )
        .get(runId);
      if (!run) return null;
      if (runEnded(runId)) await this.pendingSnapshots.get(`${runId}:end`);
      const saved = this.runTree(runId, 'end');
      const binding = saved ? this.bindingOfSession(run.sessionId) : null;
      if (saved && binding)
        return { ...run, store: `copy:${binding.id}`, directory: binding.root_path, tree: saved };
      const direct = saved ? null : readDirectRunSnapshot(this.db, run.sessionId, runId);
      return direct?.kind === 'snapshot'
        ? {
            ...run,
            store: `direct:${run.sessionId}`,
            directory: this.directStore(run.sessionId).directory,
            tree: direct.to,
          }
        : { ...run, store: null, directory: null, tree: null };
    };
    const own = await end(scope.runId);
    const other = await end(scope.otherRunId);
    if (!own || own.sessionId !== sessionId || !other)
      throw new WorkspaceError('TARGET_NOT_FOUND', 'this session has no such run to compare');
    const none = (unavailable: string): ChangeSet => ({
      scope,
      from: null,
      to: null,
      unavailable,
      files: [],
    });
    if (own.projectId !== other.projectId) return none('other_project');
    if (!own.tree || !other.tree) return none('no_end_snapshot');
    if (own.store !== other.store) return none('other_store');
    const files = await this.recordedTreeChanges(
      null,
      null,
      own.directory,
      own.tree,
      other.tree,
    ).catch(() => null);
    return files
      ? { scope, from: own.tree, to: other.tree, unavailable: null, files }
      : none('no_end_snapshot');
  }

  private async gitScopeChanges(
    sessionId: string,
    scope: Extract<ChangeScope, { kind: 'commit' | 'branch' }>,
  ): Promise<ChangeSet> {
    const root = await this.userGitRoot({ kind: 'session', id: sessionId });
    const { from, to } = await comparisonTrees(
      root,
      {
        ...(scope.kind === 'commit' ? { commit: scope.commit } : { baseRef: scope.baseRef }),
        ignoreWhitespace: '0',
        offset: 0,
        limit: 50,
      },
      () => this.snapshotTree(root),
    );
    const files = await this.recordedTreeChanges(null, null, root, from, to);
    return { scope, from, to, unavailable: null, files };
  }

  private async runTimeline(
    sessionId: string,
    runEnded: (runId: string) => boolean,
  ): Promise<RunTimeline | null> {
    const copy = this.worktree(sessionId);
    if (!copy) return null;
    const read = () =>
      this.db
        .prepare(
          `SELECT run_id AS runId, phase, tree FROM run_snapshots
             WHERE session_id = ? AND captured_at >= ? ORDER BY captured_at, rowid`,
        )
        .all(sessionId, copy.created_at) as RunTimeline['points'];
    const ended = new Set(
      read()
        .filter((point) => point.phase === 'start' && runEnded(point.runId))
        .map((point) => point.runId),
    );
    await Promise.all([...ended].map((runId) => this.pendingSnapshots.get(`${runId}:end`)));
    return { points: read(), ended };
  }

  private async groupByRun(
    root: string,
    base: string,
    to: string,
    files: FileChange[],
    { points, ended }: RunTimeline,
  ) {
    const has = (phase: 'start' | 'end') =>
      new Set(points.filter((point) => point.phase === phase).map((point) => point.runId));
    const [started, finished] = [has('start'), has('end')];
    const spans = points.filter(
      (point) => started.has(point.runId) && (finished.has(point.runId) || !ended.has(point.runId)),
    );
    const startOrder = spans.filter((point) => point.phase === 'start').map((point) => point.runId);
    const listed = new Map(files.map((file) => [file.path, file]));
    const during = new Map(files.map((file) => [file.path, new Set<string>()]));
    for (const file of files) file.outsideRuns = false;
    const running = new Set<string>();
    let at = base;
    const advance = async (next: string) => {
      if (next === at) return;
      const pair = `${at}\n${next}`;
      const known = this.pathsBetweenTrees.get(pair);
      const changed =
        known ??
        (await git(root, ['diff-tree', '-r', '-z', '--no-renames', '--name-only', at, next])).stdout
          .toString('utf8')
          .split('\0');
      if (!known) {
        if (this.pathsBetweenTrees.size >= 1000)
          this.pathsBetweenTrees.delete(this.pathsBetweenTrees.keys().next().value as string);
        this.pathsBetweenTrees.set(pair, changed);
      }
      at = next;
      for (const path of changed) {
        const file = listed.get(path);
        if (!file) continue;
        if (running.size === 0) file.outsideRuns = true;
        for (const runId of running) during.get(path)?.add(runId);
      }
    };
    for (const point of spans) {
      await advance(point.tree);
      if (point.phase === 'start') running.add(point.runId);
      else running.delete(point.runId);
    }
    await advance(to);
    for (const file of files)
      file.runs = startOrder.filter((runId) => during.get(file.path)?.has(runId));
    return startOrder;
  }

  async changes(
    sessionId: string,
    scope: ChangeScope,
    runEnded: (runId: string) => boolean,
    group?: 'run',
  ): Promise<ChangeSet> {
    if (scope.kind === 'call') return this.callChanges(sessionId, scope, runEnded);
    if (scope.kind === 'runs') return this.otherRunChanges(sessionId, scope, runEnded);
    if (scope.kind === 'commit' || scope.kind === 'branch')
      return this.gitScopeChanges(sessionId, scope);
    if (scope.kind === 'run' && this.sessionOfRun(scope.runId) !== sessionId)
      throw new WorkspaceError('TARGET_NOT_FOUND', 'this session has no such run to compare');
    const timeline =
      group === 'run' && scope.kind === 'session'
        ? await this.runTimeline(sessionId, runEnded)
        : null;
    const trees = await this.trees(sessionId, scope, runEnded);
    if (!trees) return { scope, from: null, to: null, unavailable: 'no_workspace', files: [] };
    const { from, to, unavailable, directory, direct, moved, reviewComparison } = trees;
    if (!from || !to) return { scope, from, to, unavailable, files: [] };
    const listed = this.recordedTreeChanges(
      sessionId,
      scope.kind === 'run' ? scope.runId : null,
      directory,
      from,
      to,
      { commandWindows: !direct && scope.kind !== 'review' },
    );
    const files = await (direct ? listed.catch(() => null) : listed);
    if (!files) return { scope, from: null, to: null, unavailable: 'snapshot_missing', files: [] };
    if (moved) await this.markPulledIn(directory, from, to, files, moved);
    if (!timeline)
      return {
        scope,
        from,
        to,
        unavailable: null,
        files,
        ...(reviewComparison ? { reviewComparison } : {}),
      };
    const runs = await this.groupByRun(directory, from, to, files, timeline);
    const unconfirmed = this.unconfirmedRuns(sessionId);
    for (const file of files)
      if (file.runs?.some((runId) => unconfirmed.has(runId))) {
        file.provenance = 'unknown';
        delete file.commandWindow;
      }
    return {
      scope,
      from,
      to,
      unavailable: null,
      files,
      runs,
      ...(reviewComparison ? { reviewComparison } : {}),
    };
  }

  async recordedTreeChanges(
    sessionId: string | null,
    runId: string | null,
    directory: string,
    from: string,
    to: string,
    options: {
      ignoreWhitespace?: boolean;
      path?: string;
      maxBuffer?: number;
      commandWindows?: boolean;
      objects?: GitObjectDirectories;
      briefBlobs?: Map<string, Buffer>;
    } = {},
  ) {
    const env = {
      ...options.objects,
      GIT_NO_LAZY_FETCH: '1',
      GIT_NO_REPLACE_OBJECTS: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_LITERAL_PATHSPECS: '1',
    };
    const args = [
      'diff-tree',
      '-r',
      '-z',
      '--no-renames',
      '--no-ext-diff',
      '--no-textconv',
      '--no-abbrev',
      ...(options.objects ? ['--ignore-submodules=none'] : []),
      ...(options.ignoreWhitespace ? ['--ignore-all-space'] : []),
    ];
    const read = (...formats: string[]) =>
      git(
        directory,
        [...args, ...formats, from, to, '--', ...(options.path ? [options.path] : [])],
        {
          env,
          maxBuffer: options.maxBuffer,
          allowTruncatedStdout: formats.length > 1 || !!options.maxBuffer,
        },
      );
    const separate = async (format: string) => {
      const result = await read(format);
      if (result.truncated) throw new ToolRefusal('LIMIT_REACHED', 'comparison_metadata_too_large');
      return result.stdout.toString('utf8').split('\0');
    };
    const metadata = async () => {
      const combined =
        (options.objects || runId) && !options.maxBuffer ? await read('--raw', '--numstat') : null;
      if (!combined || combined.truncated)
        return Promise.all([separate('--raw'), separate('--numstat')]);
      const rows = combined.stdout.toString('utf8').split('\0');
      let end = 0;
      while (rows[end]?.startsWith(':')) end += 2;
      return [rows.slice(0, end), rows.slice(end)] as const;
    };
    const [raw, numstat] = await metadata();
    const counts = new Map<string, { add: number | null; del: number | null }>();
    for (const line of numstat) {
      const match = /^(\d+|-)\t(\d+|-)\t(.*)$/s.exec(line);
      if (match)
        counts.set(match[3] as string, {
          add: match[1] === '-' ? null : Number(match[1]),
          del: match[2] === '-' ? null : Number(match[2]),
        });
    }
    const managed = sessionId ? this.managedPaths(sessionId, runId) : null;
    const files: FileChange[] = [];
    for (const { path, status, beforeBlob, afterBlob, sameMode } of changedEntries(raw)) {
      const count = counts.get(path);
      if (options.ignoreWhitespace && !count && status === 'M' && sameMode) continue;
      files.push({
        path,
        status:
          status === 'A'
            ? 'added'
            : status === 'D'
              ? 'deleted'
              : status === 'T'
                ? 'type_changed'
                : 'modified',
        additions: count?.add ?? null,
        deletions: count?.del ?? null,
        binary: count ? count.add === null : false,
        provenance: 'external_observed',
        beforeBlob,
        afterBlob,
      });
    }
    if (managed?.size) {
      const blobs = new Set<string>();
      for (const file of files) {
        if (file.afterBlob && managed.has(file.path)) blobs.add(file.afterBlob);
      }
      const { briefBlobs } = options;
      if (briefBlobs && blobs.size && files.length <= 4) {
        const requested = new Map<string, { maxBytes: number }>();
        for (const file of files) {
          if (
            file.binary ||
            file.status === 'type_changed' ||
            isSecretName(file.path) ||
            !file.afterBlob ||
            !managed.has(file.path)
          )
            continue;
          requested.set(file.afterBlob, { maxBytes: MAX_TEXT });
          if (file.beforeBlob) requested.set(file.beforeBlob, { maxBytes: MAX_TEXT });
        }
        const bodies = await readBlobBatch(directory, requested, { env }).catch(() => null);
        if (bodies) for (const [id, body] of bodies) briefBlobs.set(id, body);
      }
      // Corral writes at most 1 MiB, so a larger result cannot be its write.
      const hashes = await blobHashes(
        directory,
        blobs,
        { env, maxBuffer: MAX_TEXT + 1 },
        briefBlobs,
      );
      for (const file of files) {
        const write = managed.get(file.path);
        if (!write) continue;
        const actual = file.afterBlob ? hashes.get(file.afterBlob) : null;
        file.provenance = actual === write.hash ? 'managed_agent' : 'mixed';
      }
    }
    if (sessionId) {
      const unknown = this.unconfirmedAuthors(sessionId, runId);
      for (const file of files) if (unknown(file.path)) file.provenance = 'unknown';
    }
    if (options.commandWindows && managed && sessionId) {
      const mixed = files.filter(
        (file) => file.provenance === 'mixed' && file.afterBlob && managed.get(file.path)?.hash,
      );
      if (mixed.length) await this.markCommandWindows(directory, sessionId, mixed, managed, env);
    }
    return files;
  }

  private async markCommandWindows(
    directory: string,
    sessionId: string,
    mixed: FileChange[],
    managed: Map<string, ManagedWrite>,
    env: Record<string, string>,
  ) {
    const commands = this.db
      .prepare<[string], { runId: string; at: string; before: string; after: string }>(`
      SELECT c.run_id runId, c.created_at at, c.before_tree AS "before", c.after_tree AS "after"
      FROM command_operations c JOIN session_worktrees w ON w.session_id=c.session_id
      WHERE c.session_id=? AND c.state='completed' AND c.before_tree<>c.after_tree
        AND json_extract(c.plan_json,'$.mode')='foreground'
        AND json_extract(c.plan_json,'$.workspaceRef.kind')='session_paddock'
        AND json_extract(c.plan_json,'$.copyGeneration')=w.copy_generation
      ORDER BY c.created_at DESC,c.rowid DESC`)
      .all(sessionId);
    const remaining = new Map(mixed.map((file) => [file.path, file]));
    for (const command of commands) {
      if (!remaining.size) break;
      const eligible = (write: ManagedWrite | undefined) =>
        write?.runId === command.runId && write.at <= command.at;
      if (!Array.from(remaining.keys()).some((path) => eligible(managed.get(path)))) continue;
      const raw = await git(
        directory,
        [
          'diff-tree',
          '-r',
          '-z',
          '--raw',
          '--no-renames',
          '--no-abbrev',
          command.before,
          command.after,
        ],
        { env },
      ).then(
        (r) => r.stdout.toString('utf8').split('\0'),
        () => [],
      );
      const prior = new Map<FileChange, string>();
      for (let i = 0; i + 1 < raw.length; i += 2) {
        const header = raw[i];
        const path = raw[i + 1];
        if (!header || !path) continue;
        const file = remaining.get(path);
        if (!file) continue;
        const write = managed.get(file.path);
        if (!eligible(write)) continue;
        remaining.delete(file.path);
        const [, , before, after] = header.split(' ');
        if (!before || before === after || after !== file.afterBlob) continue;
        prior.set(file, before);
      }
      const hashes = await blobHashes(directory, new Set(prior.values()), {
        env,
        maxBuffer: MAX_TEXT + 1,
      });
      for (const [file, before] of prior) {
        const hash = hashes.get(before);
        if (hash && hash === managed.get(file.path)?.hash) file.commandWindow = true;
      }
    }
  }

  private unconfirmedAuthors(sessionId: string, runId: string | null) {
    const marked =
      runId !== null &&
      this.db
        .prepare('SELECT 1 FROM result_run_targets WHERE run_id=? AND owner_unconfirmed=1')
        .get(runId) !== undefined;
    const paths = new Set(
      (
        this.db
          .prepare(
            "SELECT path,to_path FROM file_operations WHERE session_id=? AND state='uncertain'",
          )
          .all(sessionId) as { path: string; to_path: string | null }[]
      ).flatMap((op) => (op.to_path ? [op.path, op.to_path] : [op.path])),
    );
    return (path: string) => marked || paths.has(path);
  }

  private unconfirmedRuns(sessionId: string) {
    return new Set(
      this.db
        .prepare('SELECT run_id FROM result_run_targets WHERE session_id=? AND owner_unconfirmed=1')
        .pluck()
        .all(sessionId) as string[],
    );
  }

  /** Each path Corral changed, with the content hash its last applied operation left (null: none). */
  private managedPaths(sessionId: string, runId: string | null): Map<string, ManagedWrite> {
    const rows = this.db
      .prepare(
        `SELECT f.kind, f.path, f.to_path, f.after_hash, f.run_id, f.updated_at FROM file_operations f
           WHERE f.session_id=? AND f.state='applied' AND (? IS NULL OR f.run_id=?)
           ORDER BY f.created_at, f.rowid`,
      )
      .all(sessionId, runId, runId) as {
      kind: 'write' | 'delete' | 'move';
      path: string;
      to_path: string | null;
      after_hash: string | null;
      run_id: string;
      updated_at: string;
    }[];
    const left = new Map<string, ManagedWrite>();
    for (const row of rows) {
      const write = { at: row.updated_at, runId: row.run_id, hash: row.after_hash };
      left.set(row.path, row.kind === 'write' ? write : { ...write, hash: null });
      if (row.kind === 'move' && row.to_path) left.set(row.to_path, write);
    }
    return left;
  }

  private comparisonStores(sessionId: string): string[] {
    const row = this.worktree(sessionId);
    const folder =
      !row && this.sessionFiles(sessionId).mode === 'direct'
        ? this.bindingOfSession(sessionId)
        : null;
    const direct = this.directStore(sessionId).directory;
    const stores = [
      ...(row ? [row.worktree_path] : folder?.is_git ? [folder.root_path] : []),
      ...(existsSync(direct) ? [direct] : []),
    ];
    if (!stores.length)
      throw new WorkspaceError('TARGET_NOT_FOUND', 'this session has no working copy');
    return stores;
  }

  async filePatch(sessionId: string, from: string, to: string, path: string) {
    const rel = safeRelative(path);
    for (const store of this.comparisonStores(sessionId)) {
      const found = await comparisonPatch(store, from, to, rel, false).catch(() => null);
      if (found) return found;
    }
    return null;
  }

  async fileVersions(
    sessionId: string,
    from: string,
    to: string,
    path: string,
  ): Promise<FileVersions> {
    const stores = this.comparisonStores(sessionId);
    const rel = safeRelative(path);
    // One git process per side, both at once (diff display p95 ≤ 500 ms).
    const side = async (tree: string): Promise<FileSide> => {
      let content: Buffer | null = null;
      for (const store of stores) {
        content = await git(store, ['cat-file', 'blob', `${tree}:${rel}`]).then(
          (result) => result.stdout,
          () => null,
        );
        if (content) break;
      }
      if (!content) return { kind: 'absent' };
      if (content.length > MAX_TEXT) return { kind: 'too_large', bytes: content.length };
      const text = decodeText(content);
      return text === null ? { kind: 'binary', bytes: content.length } : { kind: 'text', text };
    };
    const [before, after] = await Promise.all([side(from), side(to)]);
    return { path: rel, before, after };
  }

  async searchComparison(
    sessionId: string,
    raw: ComparisonSearch,
    signal: AbortSignal,
  ): Promise<ComparisonSearchResult> {
    const row = this.availableWorktree(sessionId);
    if (!row) throw new WorkspaceError('TARGET_NOT_FOUND', 'this session has no working copy');
    const input = ComparisonSearch.parse(raw);
    await this.requireSessionTree(sessionId, input.from);
    await this.requireSessionTree(sessionId, input.to);
    try {
      return await searchComparison(row.worktree_path, input, signal);
    } catch (error) {
      if (signal.aborted) throw new ToolRefusal('TARGET_TERMINAL', 'the search was cancelled');
      if (error instanceof GitError)
        throw new WorkspaceError('TARGET_NOT_FOUND', 'the comparison is not in this working copy');
      throw error;
    }
  }

  // ── the linked folder as Git sees it ─────────────

  /**
   * HEAD → the folder's working tree, staged and unstaged together, plus untracked files.
   * Read only: `git diff` without optional locks writes nothing, not even the index.
   */
  async folderChanges(projectId: string): Promise<ChangeSet & { staged: string[] }> {
    const row = this.binding(projectId);
    if (!row) throw new WorkspaceError('TARGET_NOT_FOUND', 'this project has no folder');
    if (!row.is_git)
      throw new WorkspaceError('CAPABILITY_DENIED', 'the folder is not a Git repository');
    const root = row.root_path;
    const head = await gitText(root, ['rev-parse', '--verify', 'HEAD^{tree}']).catch(() => null);
    if (!head)
      return {
        scope: { kind: 'session' },
        from: null,
        to: null,
        unavailable: 'the repository has no commit',
        files: [],
        staged: [],
      };
    const split = async (args: string[]) =>
      (await git(root, args)).stdout.toString('utf8').split('\0');
    const raw = await split(['diff', '--no-renames', '-z', '--raw', 'HEAD']);
    const numstat = await split(['diff', '--no-renames', '-z', '--numstat', 'HEAD']);
    const staged = (
      await split(['diff', '--cached', '--no-renames', '-z', '--name-only', 'HEAD'])
    ).filter(Boolean);
    const untracked = (await split(['ls-files', '-z', '--others', '--exclude-standard'])).filter(
      Boolean,
    );
    const counts = new Map<string, { add: number | null; del: number | null }>();
    for (const line of numstat) {
      const match = /^(\d+|-)\t(\d+|-)\t(.*)$/s.exec(line);
      if (match)
        counts.set(match[3] as string, {
          add: match[1] === '-' ? null : Number(match[1]),
          del: match[2] === '-' ? null : Number(match[2]),
        });
    }
    const files: FileChange[] = [];
    for (let i = 0; i < raw.length - 1; i += 2) {
      const fields = (raw[i] as string).trim().split(' ');
      const path = raw[i + 1] as string;
      const status = fields.at(-1)?.[0];
      if (!status || !path) continue;
      const count = counts.get(path);
      files.push({
        path,
        status:
          status === 'A'
            ? 'added'
            : status === 'D'
              ? 'deleted'
              : status === 'T'
                ? 'type_changed'
                : 'modified',
        additions: count?.add ?? null,
        deletions: count?.del ?? null,
        binary: count ? count.add === null : false,
        provenance: 'external_observed',
        beforeBlob: fields[2] && !/^0+$/.test(fields[2]) ? fields[2] : null,
        afterBlob: null,
      });
    }
    for (const path of untracked.slice(0, 2000))
      files.push({
        path,
        status: 'added',
        additions: null,
        deletions: null,
        binary: false,
        provenance: 'external_observed',
        beforeBlob: null,
        afterBlob: null,
      });
    return { scope: { kind: 'session' }, from: head, to: null, unavailable: null, files, staged };
  }

  /** One file: as committed at HEAD, and as it is on disk now (never written). */
  async folderFileVersions(projectId: string, path: string): Promise<FileVersions> {
    const row = this.binding(projectId);
    if (!row) throw new WorkspaceError('TARGET_NOT_FOUND', 'this project has no folder');
    const rel = safeRelative(path);
    let before: FileSide = { kind: 'absent' };
    try {
      const sha = await gitText(row.root_path, ['rev-parse', '--verify', '--quiet', `HEAD:${rel}`]);
      const bytes = Number(await gitText(row.root_path, ['cat-file', '-s', sha]));
      if (bytes > MAX_TEXT) before = { kind: 'too_large', bytes };
      else {
        const content = (await git(row.root_path, ['cat-file', 'blob', sha])).stdout;
        const text = decodeText(content);
        before = text === null ? { kind: 'binary', bytes } : { kind: 'text', text };
      }
    } catch {
      before = { kind: 'absent' };
    }
    let after: FileSide = { kind: 'absent' };
    if ((await assertPlainPath(row.root_path, rel)) === 'file') {
      const content = await readFile(join(row.root_path, rel));
      if (content.length > MAX_TEXT) after = { kind: 'too_large', bytes: content.length };
      else {
        const text = decodeText(content);
        after = text === null ? { kind: 'binary', bytes: content.length } : { kind: 'text', text };
      }
    }
    return { path: rel, before, after };
  }

  // ── verification commands ───────────────────────────────────────────────────

  /** Human inspection never updates the agent's read-before-write ledger. */
  private async browseRoot(scope: FileBrowseScope) {
    const binding = scope.kind === 'project' ? this.binding(scope.id) : null;
    const copy = scope.kind === 'session' ? this.worktree(scope.id) : null;
    const root = binding?.root_path ?? copy?.worktree_path;
    if (!root || !existsSync(root))
      throw new WorkspaceError('TARGET_NOT_FOUND', 'the linked folder is unavailable');
    if ((await lstat(root)).isSymbolicLink() || (await realpath(root)) !== root)
      throw new WorkspaceError('CAPABILITY_DENIED', 'the linked folder has moved');
    return { root, isGit: binding ? !!binding.is_git : true };
  }

  private userGitTarget(scope: FileBrowseScope, expected?: UserGitTarget): UserGitTarget {
    let target: UserGitTarget;
    if (scope.kind === 'session') {
      target = { kind: 'session', ...this.documentTarget(scope.id).target };
    } else {
      const binding = this.binding(scope.id);
      if (!binding)
        throw new WorkspaceError('TARGET_NOT_FOUND', 'the linked folder is unavailable');
      target = {
        kind: 'project',
        hostId: this.hostId,
        projectId: scope.id,
        bindingId: binding.id,
      };
    }
    if (expected && canonicalJson(expected) !== canonicalJson(target))
      throw new WorkspaceError('REVISION_CONFLICT', 'the Git target changed');
    return target;
  }

  private async userGitRoot(scope: FileBrowseScope) {
    const { root, isGit } = await this.browseRoot(scope);
    if (!isGit)
      throw new WorkspaceError('CAPABILITY_DENIED', 'the linked folder is not a Git repository');
    const { stdout } = await git(root, ['rev-parse', '--show-prefix'], {
      env: { GIT_CONFIG_GLOBAL: '/dev/null', GIT_NO_LAZY_FETCH: '1' },
    });
    // A removed nested repository must not silently discover its parent's index.
    if (!stdout.equals(Buffer.from('\n')))
      throw new WorkspaceError('REVISION_CONFLICT', 'the Git repository root changed');
    return root;
  }

  async assertCommitMessageTarget(sessionId: string, request: GitCommitMessageProposalRequest) {
    this.documentTarget(sessionId, request.target, true);
    const root = await this.userGitRoot({ kind: 'session', id: sessionId });
    await assertGitRevision(root, request.expect);
    this.documentTarget(sessionId, request.target, true);
    return root;
  }

  async commitMessagePrompt(
    sessionId: string,
    request: GitCommitMessageProposalRequest,
    signal: AbortSignal,
  ) {
    const root = await this.assertCommitMessageTarget(sessionId, request);
    return this.lease(root, async () => {
      signal.throwIfAborted();
      const prompt = await stagedCommitPrompt(root, request.expect.head, signal);
      await this.assertCommitMessageTarget(sessionId, request);
      return prompt;
    });
  }

  async gitCommits(scope: FileBrowseScope, input: GitCommitPageQuery) {
    return gitCommits(await this.userGitRoot(scope), input);
  }

  async gitComparison(
    scope: FileBrowseScope,
    input: GitComparisonQuery,
  ): Promise<GitComparisonView> {
    const target = this.userGitTarget(scope);
    const root = await this.userGitRoot(scope);
    const path = input.path === undefined ? undefined : safeRelative(input.path);
    const { from, to } = await comparisonTrees(root, input, () =>
      this.lease(root, () => this.snapshotTree(root)),
    );
    const ignoreWhitespace = input.ignoreWhitespace === '1';
    const files = await this.recordedTreeChanges(null, null, root, from, to, {
      ignoreWhitespace,
      path,
      maxBuffer: 16 * 1024 * 1024,
    });
    this.userGitTarget(scope, target);
    if (path !== undefined) {
      const file = files.find((f) => f.path === path);
      if (!file) throw new ToolRefusal('TARGET_NOT_FOUND', 'change_unavailable');
      const patch = await comparisonPatch(root, from, to, path, ignoreWhitespace);
      return { kind: 'patch', from, to, path, binary: file.binary, ...patch };
    }
    const end = input.offset + input.limit;
    return {
      kind: 'files',
      from,
      to,
      files: files
        .slice(input.offset, end)
        .map(({ path, status, additions, deletions, binary }) => ({
          path,
          status,
          additions,
          deletions,
          binary,
        })),
      nextOffset: files.length > end ? end : null,
    };
  }

  async gitRefs(scope: FileBrowseScope, input: GitRefPageQuery) {
    const root = await this.userGitRoot(scope);
    return readGitRefs(root, input);
  }

  async worktreeSummary(copy: WorktreeView, signal: AbortSignal) {
    const { sessionId } = copy;
    const { target } = this.documentTarget(sessionId);
    if (target.copyGeneration !== copy.copyGeneration || target.bindingId !== copy.bindingId)
      return null;
    const root = await this.userGitRoot({ kind: 'session', id: sessionId });
    return this.lease(root, async () => {
      signal.throwIfAborted();
      this.documentTarget(sessionId, target);
      const summary = await readUserGitSummary(root, signal);
      this.documentTarget(sessionId, target);
      this.observeBranch(sessionId, target, summary.head.branch);
      return summary;
    });
  }

  async gitStatus(scope: FileBrowseScope): Promise<GitStatus> {
    const target = this.userGitTarget(scope);
    const root = await this.userGitRoot(scope);
    const { status, record } = await this.lease(root, async () => {
      this.userGitTarget(scope, target);
      const status = await readUserGitStatus(root, { pushRemotes: true });
      if (target.kind === 'session') {
        const dirty = status.entries.filter((entry) => entry.worktreeStatus !== '.');
        for (let i = 0; i < dirty.length; i += 12)
          await Promise.all(
            dirty.slice(i, i + 12).map(async (entry) => {
              entry.workingHash = await gitWorkingHash(root, entry.path, entry.submodule).catch(
                () => undefined,
              );
            }),
          );
      }
      this.userGitTarget(scope, target);
      if ((await this.userGitRoot(scope)) !== root)
        throw new WorkspaceError('REVISION_CONFLICT', 'the Git folder changed');
      if (target.kind === 'session')
        this.observeBranch(target.sessionId, target, status.head.branch);
      const record = target.kind === 'session' ? this.rebaseRecord(target.sessionId) : null;
      return { status, record };
    });
    const validation = record
      ? await rewrittenPush(root, record, status.head).catch(() => null)
      : null;
    this.userGitTarget(scope, target);
    return { ...status, target, rewrittenPush: validation?.view ?? null };
  }

  private hasUncertainWriter(root: string) {
    const key = process.platform === 'win32' ? root.toLowerCase() : root;
    return this.workspaceAccess
      .ownersAt(key)
      .some((access) => access.writer && access.state === 'uncertain');
  }

  private rebaseRecord(sessionId: string) {
    const { row, binding } = this.documentTarget(sessionId);
    if (!row.last_corral_rebase_json || this.hasUncertainWriter(row.worktree_path)) return null;
    if (this.isReviewSession(sessionId)) return null;
    const record: LastCorralRebase = JSON.parse(row.last_corral_rebase_json);
    return record.copyGeneration === row.copy_generation ? record : null;
  }

  private storeCompletedRebase(
    target: WorkspaceTarget,
    operationId: string,
    result: GitAdvancedPrivateResult,
  ) {
    if (
      result.intent.command.kind === 'abort' ||
      !result.rebaseStart ||
      result.kind !== 'applied' ||
      result.sequence ||
      !result.head
    )
      return;
    const record: LastCorralRebase = {
      ...result.rebaseStart,
      operationId,
      copyGeneration: target.copyGeneration,
      afterHead: result.head,
      completedAt: this.clock.nowIso(),
    };
    this.db
      .prepare(
        'UPDATE session_worktrees SET last_corral_rebase_json=? WHERE session_id=? AND binding_id=? AND copy_generation=? AND removed_at IS NULL',
      )
      .run(JSON.stringify(record), target.sessionId, target.bindingId, target.copyGeneration);
  }

  private observeBranch(sessionId: string, target: WorkspaceTarget, branch: string | null) {
    this.db
      .prepare(`
      UPDATE session_worktrees SET last_observed_branch=?
      WHERE session_id=? AND binding_id=? AND copy_generation=? AND removed_at IS NULL
        AND last_observed_branch IS NOT ?
    `)
      .run(branch, sessionId, target.bindingId, target.copyGeneration, branch);
  }

  async gitDiff(scope: FileBrowseScope, input: GitDiffRequest): Promise<GitDiff> {
    safeRelative(input.path);
    const target = this.userGitTarget(scope, input.target);
    const root = await this.userGitRoot(scope);
    return this.lease(root, async () => {
      this.userGitTarget(scope, target);
      const diff = await readUserGitDiff(root, input, async (path) => {
        const rel = safeRelative(path);
        if ((await assertPlainPath(root, rel)) === 'missing') return { kind: 'absent' };
        const { bytes, size } = await boundedFile(root, rel);
        if (!bytes) return { kind: 'too_large', bytes: size };
        const text = decodeText(bytes, true);
        return text === null ? { kind: 'binary', bytes: size } : { kind: 'text', text };
      });
      if (diff.originalPath) safeRelative(diff.originalPath);
      this.userGitTarget(scope, target);
      if ((await this.userGitRoot(scope)) !== root)
        throw new WorkspaceError('REVISION_CONFLICT', 'the Git folder changed');
      return { ...diff, target };
    });
  }

  private async gitWorkingSide(root: string, input: string): Promise<GitFileSide> {
    const path = safeRelative(input);
    if ((await assertPlainPath(root, path)) === 'missing') return { kind: 'absent' };
    const { bytes, size } = await boundedFile(root, path);
    if (!bytes) return { kind: 'too_large', bytes: size };
    const text = decodeText(bytes, true);
    return text === null ? { kind: 'binary', bytes: size } : { kind: 'text', text };
  }
  async gitHunks(sessionId: string, raw: GitHunksRequest): Promise<GitHunks> {
    const input = GitHunksRequest.parse(raw);
    const { kind: _kind, ...target } = input.target;
    this.documentTarget(sessionId, target);
    const root = await this.userGitRoot({ kind: 'session', id: sessionId });
    return this.lease(root, async () => {
      this.documentTarget(sessionId, target);
      const value = await readGitHunks(root, input, (path) => this.gitWorkingSide(root, path));
      this.documentTarget(sessionId, target);
      if ((await this.userGitRoot({ kind: 'session', id: sessionId })) !== root)
        throw new WorkspaceError('REVISION_CONFLICT', 'the Git folder changed');
      return { ...value, target: input.target };
    });
  }
  private sequenceOwner(
    sessionId: string,
    target: WorkspaceTarget,
    sequence: GitSequence | null,
    excludeOperationId = '',
  ): string | null {
    if (!sequence) return null;
    const row = this.db
      .prepare(
        `SELECT operation_id FROM workbench_operations WHERE kind IN ('git.merge','git.rebase','git.continue','git.abort') AND json_extract(target_json,'$.sessionId')=? AND operation_id<>? AND json_type(result_json,'$.sequence') IS NOT NULL ORDER BY rowid DESC LIMIT 1`,
      )
      .get(sessionId, excludeOperationId) as { operation_id: string } | undefined;
    const prior = row ? this.workbenchOperations.get(row.operation_id) : undefined;
    const observed = (prior?.result as GitAdvancedPrivateResult | undefined)?.sequence;
    return prior &&
      canonicalJson(prior.target) === canonicalJson(target) &&
      observed &&
      observed.kind === sequence.kind &&
      observed.originalHead === sequence.originalHead &&
      observed.onto === sequence.onto &&
      observed.headName === sequence.headName
      ? prior.operationId
      : null;
  }
  async gitSequence(sessionId: string): Promise<GitSequenceState> {
    const { target } = this.documentTarget(sessionId);
    const root = await this.userGitRoot({ kind: 'session', id: sessionId });
    return this.lease(root, async () => {
      this.documentTarget(sessionId, target);
      const state = await readGitSequence(root);
      this.documentTarget(sessionId, target);
      if ((await this.userGitRoot({ kind: 'session', id: sessionId })) !== root)
        throw new WorkspaceError('REVISION_CONFLICT', 'the Git folder changed');
      return {
        ...state,
        target,
        ownerOperationId: this.sequenceOwner(sessionId, target, state.sequence),
      };
    });
  }
  async gitConflict(sessionId: string, raw: GitConflictRequest): Promise<GitConflict> {
    const input = GitConflictRequest.parse(raw);
    safeRelative(input.path);
    this.documentTarget(sessionId, input.target);
    const root = await this.userGitRoot({ kind: 'session', id: sessionId });
    return this.lease(root, async () => {
      this.documentTarget(sessionId, input.target);
      const value = await readGitConflict(root, input, (path) => this.gitWorkingSide(root, path));
      this.documentTarget(sessionId, input.target);
      if ((await this.userGitRoot({ kind: 'session', id: sessionId })) !== root)
        throw new WorkspaceError('REVISION_CONFLICT', 'the Git folder changed');
      return { ...value, target: input.target };
    });
  }
  gitAdvancedOperation(sessionId: string, operationId: string): GitAdvancedOperation {
    const receipt = this.workbenchOperations.get(operationId);
    if (
      !receipt ||
      receipt.target.sessionId !== sessionId ||
      !ADVANCED_GIT_KINDS.includes(receipt.kind)
    )
      throw new WorkspaceError('TARGET_NOT_FOUND', 'the Git operation is unavailable');
    const {
      processIdentity: _private,
      rebaseStart: _rebase,
      ...result
    } = receipt.result as GitAdvancedPrivateResult;
    const owner = this.workspaceAccess.get({ kind: 'user', id: operationId });
    return {
      ...receipt,
      result,
      ...(owner?.state === 'uncertain' ? { state: 'uncertain' as const } : {}),
    } as GitAdvancedOperation;
  }
  cancelGitAdvanced(sessionId: string, operationId: string): GitAdvancedOperation {
    const receipt = this.gitAdvancedOperation(sessionId, operationId);
    this.advancedCancels.get(operationId)?.abort();
    this.liveGit.get(operationId)?.cancel();
    return receipt;
  }
  changeGitHunks(sessionId: string, raw: GitHunkWrite) {
    return this.changeAdvancedGit(sessionId, GitHunkWrite.parse(raw));
  }
  changeGitSequence(sessionId: string, raw: GitSequenceCommand) {
    return this.changeAdvancedGit(sessionId, GitSequenceCommand.parse(raw));
  }

  private async changeAdvancedGit(
    sessionId: string,
    command: GitAdvancedCommand,
  ): Promise<GitAdvancedOperation> {
    const requestHash = sha256(Buffer.from(canonicalJson(command))),
      kind = `git.${command.kind}` as GitAdvancedOperation['kind'];
    const prior = this.workbenchOperations.get(command.operationId);
    if (prior) {
      if (prior.kind !== kind || prior.requestHash !== requestHash)
        throw new ToolRefusal('REVISION_CONFLICT', 'the Git operation request changed');
      return this.gitAdvancedOperation(sessionId, command.operationId);
    }
    const { row } = this.documentTarget(sessionId, command.target, true),
      root = row.worktree_path;
    if ('path' in command) safeRelative(command.path);
    return this.lease(root, async () => {
      this.documentTarget(sessionId, command.target, true);
      if (
        (await realpath(root)) !== resolve(root) ||
        (await this.userGitRoot({ kind: 'session', id: sessionId })) !== root
      )
        throw new ToolRefusal('REVISION_CONFLICT', 'the Git repository root changed');
      const result: GitAdvancedPrivateResult = {
        kind: 'pending',
        intent: { command },
        cleanupConfirmed: true,
      };
      const admitted = this.workbenchOperations.admit(
        { operationId: command.operationId, target: command.target, kind, requestHash },
        root,
        result,
      );
      if (!admitted.admitted) return this.gitAdvancedOperation(sessionId, command.operationId);
      const owner = { kind: 'user' as const, id: command.operationId };
      const cancelled = new AbortController();
      this.advancedCancels.set(command.operationId, cancelled);
      const guard = () => {
        this.documentTarget(sessionId, command.target, true);
        if (cancelled.signal.aborted)
          throw new ToolRefusal('TARGET_TERMINAL', 'the Git operation was cancelled');
      };
      const record = () => {
        if (!this.workbenchOperations.updateRunning(command.operationId, result))
          throw new ToolRefusal(
            'STORAGE_UNAVAILABLE',
            'Git operation progress could not be recorded',
          );
      };
      let attempted = false,
        completing = false,
        readBack = false;
      try {
        if (command.kind === 'stage_hunks' || command.kind === 'unstage_hunks') {
          const applied = await applyGitHunks(
            root,
            {
              ...command.expect,
              path: command.path,
              side: command.kind === 'stage_hunks' ? 'unstaged' : 'staged',
              identity: command.identity,
              hunkIds: command.hunkIds,
            },
            (path) => this.gitWorkingSide(root, path),
            (expectedIndexHash) => {
              guard();
              result.intent.expectedIndexHash = expectedIndexHash;
              record();
              attempted = true;
            },
            cancelled.signal,
          );
          Object.assign(result, {
            kind: 'applied',
            head: applied.head,
            indexHash: applied.indexHash,
            cleanupConfirmed: true,
          });
        } else {
          const resolved =
            command.kind === 'abort'
              ? null
              : await this.gitAuthors.forCommand(command.target.projectId, root, command.author);
          if (resolved) result.intent.author = resolved.author;
          const planned = await planGitSequence(root, command, resolved?.identity ?? {});
          if (command.kind === 'continue' || command.kind === 'abort') {
            const owner = this.sequenceOwner(
              sessionId,
              command.target,
              planned.before.sequence,
              command.operationId,
            );
            if (!owner)
              throw new ToolRefusal(
                'CAPABILITY_DENIED',
                'This Git sequence was not started by Corral; finish it in its original tool.',
              );
            if (planned.before.sequence?.kind === 'rebase')
              result.rebaseStart = (
                this.workbenchOperations.get(owner)?.result as GitAdvancedPrivateResult
              )?.rebaseStart;
          }
          result.intent.sequenceBefore = planned.before.sequence;
          result.intent.branchCommit = planned.branchCommit;
          // Record the preceding state so a failed hook does not lose an existing sequence owner.
          result.sequence = planned.before.sequence;
          record();
          guard();
          // Planning performs IO. Recheck the reviewed state immediately before spawning Git.
          const current = await readGitSequence(root);
          if (
            current.head !== command.expect.head ||
            current.indexHash !== command.expect.indexHash ||
            current.workingTreeHash !== command.workingTreeHash ||
            (current.sequence?.identity ?? null) !== command.sequenceIdentity
          )
            throw new ToolRefusal('REVISION_CONFLICT', 'Git changed while preparing the operation');
          if (
            command.kind === 'rebase' &&
            command.branchSource === 'remote_tracking' &&
            (await resolveGitBranch(root, command.branch).catch(() => null)) !==
              command.branchCommit
          )
            throw new ToolRefusal('REVISION_CONFLICT', 'tracking_ref_changed');
          if (command.kind === 'rebase' && current.head)
            result.rebaseStart = await rebaseStart(root, current.head, command.branchCommit);
          if (command.kind === 'merge') setCommitReflogAction(planned.plan, requestHash);
          guard();
          result.cleanupConfirmed = false;
          record();
          attempted = true;
          const live = startGitSequence(root, planned.plan, this.timers, {
            owner: command.operationId,
            onSpawn: (pid) => {
              if (process.platform === 'linux') {
                try {
                  result.processIdentity = capturePtySession(pid, command.operationId);
                } catch {
                  /* A very short-lived Git process can exit before its identity is captured. */
                }
              }
              record();
            },
          });
          this.liveGit.set(command.operationId, live);
          const outcome = await live.done.finally(() => this.liveGit.delete(command.operationId));
          result.cleanupConfirmed = outcome.cleaned;
          record();
          if (!outcome.cleaned)
            throw new ToolRefusal('STORAGE_UNAVAILABLE', 'Git process termination is unconfirmed');
          const state = await readGitSequence(root);
          readBack = true;
          Object.assign(result, {
            head: state.head,
            indexHash: state.indexHash,
            sequence: state.sequence,
            workingTreeHash: state.workingTreeHash,
          });
          const expectedKind =
            command.kind === 'merge' || command.kind === 'rebase'
              ? command.kind
              : planned.before.sequence?.kind;
          const expectedOriginal =
            command.kind === 'merge' || command.kind === 'rebase'
              ? command.expect.head
              : planned.before.sequence?.originalHead;
          const expectedOnto = planned.branchCommit ?? planned.before.sequence?.onto;
          const paused =
            state.sequence !== null &&
            state.sequence.kind === expectedKind &&
            state.sequence.originalHead === expectedOriginal &&
            state.sequence.onto === expectedOnto;
          const failure = gitWriteFailure(outcome, planned.plan);
          if (failure && !(paused && state.conflicts.length && !outcome.cancelled)) throw failure;
          if (state.sequence && !paused)
            throw new ToolRefusal('REVISION_CONFLICT', 'Git left an unexpected sequence state');
          if (command.kind === 'merge' && !state.sequence && state.head !== command.expect.head) {
            const commit = await readAttributedCommit(
              root,
              requestHash,
              result.intent.author,
              command.expect.head,
              command.branchCommit,
            );
            if (!commit || commit.head !== state.head) {
              readBack = false;
              throw new ToolRefusal('REVISION_CONFLICT', 'REVISION_CONFLICT');
            }
          }
          if (
            command.kind === 'abort' &&
            (state.sequence || !(await this.confirmsGitAbort(root, planned.before.sequence)))
          ) {
            readBack = false;
            throw new ToolRefusal('REVISION_CONFLICT', 'Git abort could not be confirmed');
          }
          result.kind = state.conflicts.length ? 'conflicted' : 'applied';
          record();
        }
        completing = true;
        this.db
          .transaction(() => {
            const receipt = this.workbenchOperations.finish(
              command.operationId,
              'succeeded',
              result,
            );
            if (receipt.state === 'succeeded')
              this.storeCompletedRebase(command.target, command.operationId, result);
          })
          .immediate();
      } catch (caught) {
        const error = lockFailure(caught) ?? caught;
        result.kind = 'error';
        result.error = {
          code:
            error instanceof ToolRefusal || error instanceof WorkspaceError
              ? error.code
              : 'STORAGE_UNAVAILABLE',
          message:
            error instanceof ToolRefusal || error instanceof WorkspaceError
              ? error.message
              : 'The Git operation could not be confirmed.',
        };
        let state: 'failed' | 'cancelled' | 'uncertain' = cancelled.signal.aborted
          ? 'cancelled'
          : 'failed';
        if (attempted) {
          if (command.kind === 'stage_hunks' || command.kind === 'unstage_hunks') {
            const status = await readUserGitStatus(root).catch(() => null);
            if (
              !status ||
              status.head.oid !== command.expect.head ||
              status.indexHash !== command.expect.indexHash
            )
              state = 'uncertain';
            result.cleanupConfirmed = true;
          } else if (result.cleanupConfirmed !== true || !readBack) state = 'uncertain';
        }
        if (completing) state = 'uncertain';
        try {
          this.workbenchOperations.finish(command.operationId, state, result);
        } catch {
          this.workspaceAccess.release(owner, false);
          throw new ToolRefusal(
            'STORAGE_UNAVAILABLE',
            'The Git receipt could not be recorded; inspect the original operation.',
          );
        }
      } finally {
        this.advancedCancels.delete(command.operationId);
      }
      return this.gitAdvancedOperation(sessionId, command.operationId);
    });
  }

  private async confirmsGitAbort(
    root: string,
    before: GitSequence | null | undefined,
  ): Promise<boolean> {
    if (!before?.originalHead || !before.headName?.startsWith('refs/heads/')) return false;
    const status = await readUserGitStatus(root);
    return (
      status.head.oid === before.originalHead &&
      `refs/heads/${status.head.branch}` === before.headName &&
      !status.truncated &&
      status.entries.every((entry) => entry.kind === 'untracked')
    );
  }

  private async confirmGitCleanup(stored: GitProcessEvidence) {
    if (stored.cleanupConfirmed === true) return true;
    if (!stored.processIdentity || !(await cleanupPtySession(stored.processIdentity, this.timers)))
      return false;
    confirmOwnedProcessCleanup(stored.processIdentity.pid);
    stored.cleanupConfirmed = true;
    return true;
  }

  async reconcileGitAdvanced(
    sessionId: string,
    raw: GitAdvancedReconcile,
  ): Promise<GitAdvancedOperation> {
    const input = GitAdvancedReconcile.parse(raw),
      receipt = this.gitAdvancedOperation(sessionId, input.operationId);
    if (canonicalJson(receipt.target) !== canonicalJson(input.target))
      throw new ToolRefusal('REVISION_CONFLICT', 'Git operation target changed');
    const { row } = this.documentTarget(sessionId, input.target, true);
    if (
      receipt.state !== 'uncertain' ||
      this.liveGit.has(input.operationId) ||
      this.advancedCancels.has(input.operationId)
    )
      return receipt;
    return this.lease(row.worktree_path, async () => {
      const stored = this.workbenchOperations.get(input.operationId)
        ?.result as GitAdvancedPrivateResult;
      const command = stored.intent.command;
      if (
        command.kind !== 'stage_hunks' &&
        command.kind !== 'unstage_hunks' &&
        stored.cleanupConfirmed !== true
      ) {
        if (!(await this.confirmGitCleanup(stored)))
          return this.gitAdvancedOperation(sessionId, input.operationId);
        this.advancedReservations.get(input.operationId)?.releaseConfirmed();
        this.advancedReservations.delete(input.operationId);
        this.workbenchOperations.updatePending(input.operationId, stored);
      }
      if (await indexLocked(row.worktree_path))
        return this.gitAdvancedOperation(sessionId, input.operationId);
      this.documentTarget(sessionId, input.target, true);
      const now = await readGitSequence(row.worktree_path);
      let applied = false,
        unchanged = false;
      if (command.kind === 'stage_hunks' || command.kind === 'unstage_hunks') {
        applied =
          now.head === command.expect.head && now.indexHash === stored.intent.expectedIndexHash;
        unchanged = now.head === command.expect.head && now.indexHash === command.expect.indexHash;
      } else {
        unchanged =
          now.head === command.expect.head &&
          now.indexHash === command.expect.indexHash &&
          now.workingTreeHash === command.workingTreeHash &&
          (now.sequence?.identity ?? null) === command.sequenceIdentity;
        applied =
          stored.head !== undefined &&
          now.head === stored.head &&
          now.indexHash === stored.indexHash &&
          (now.sequence?.identity ?? null) === (stored.sequence?.identity ?? null);
        if (command.kind === 'merge' && !now.sequence) {
          const commit =
            stored.intent.branchCommit === command.branchCommit
              ? await readAttributedCommit(
                  row.worktree_path,
                  receipt.requestHash,
                  stored.intent.author,
                  command.expect.head,
                  command.branchCommit,
                )
              : null;
          if (commit || now.head !== command.expect.head) {
            applied = commit?.head === now.head;
            unchanged = false;
          }
        }
        if (
          (command.kind === 'merge' || command.kind === 'rebase') &&
          now.sequence?.kind === command.kind &&
          now.sequence.originalHead === command.expect.head &&
          now.sequence.onto === stored.intent.branchCommit
        )
          applied = true;
        if (command.kind === 'abort')
          applied =
            !now.sequence &&
            (await this.confirmsGitAbort(row.worktree_path, stored.intent.sequenceBefore));
      }
      if (!applied && !unchanged) return this.gitAdvancedOperation(sessionId, input.operationId);
      this.documentTarget(sessionId, input.target, true);
      const result: GitAdvancedPrivateResult = {
        ...stored,
        kind: applied ? (now.conflicts.length ? 'conflicted' : 'applied') : 'error',
        head: now.head,
        indexHash: now.indexHash,
        sequence: now.sequence,
        workingTreeHash: now.workingTreeHash,
        cleanupConfirmed: true,
        ...(applied ? { error: undefined } : {}),
      };
      this.db
        .transaction(() => {
          this.workbenchOperations.reconcile(
            input.operationId,
            ADVANCED_GIT_KINDS,
            applied ? 'succeeded' : 'failed',
            result,
          );
          if (applied) this.storeCompletedRebase(input.target, input.operationId, result);
        })
        .immediate();
      return this.gitAdvancedOperation(sessionId, input.operationId);
    });
  }

  gitOperation(sessionId: string, operationId: string): GitOperation {
    const receipt = this.workbenchOperations.get(operationId);
    if (!receipt || receipt.target.sessionId !== sessionId || !GIT_KINDS.includes(receipt.kind))
      throw new WorkspaceError('TARGET_NOT_FOUND', 'the Git operation is unavailable');
    const owner = this.workspaceAccess.get({ kind: 'user', id: operationId });
    const {
      processIdentity: _identity,
      cleanupConfirmed: _cleaned,
      destinationUrl: _url,
      ...result
    } = (receipt.result ?? {}) as GitWriteResult & PushEvidence;
    return {
      ...receipt,
      result: receipt.result ? result : null,
      ...(owner?.state === 'uncertain' ? { state: 'uncertain' as const } : {}),
    } as GitOperation;
  }

  /**
   * Reads Git back for an unconfirmed receipt (a lost response, a failed receipt write or a
   * restart) and settles it only when HEAD/index prove what happened.
   */
  async resolveGitOperation(sessionId: string, operationId: string): Promise<GitOperation> {
    const receipt = this.gitOperation(sessionId, operationId);
    if (
      (receipt.state !== 'uncertain' && receipt.state !== 'running') ||
      this.liveGit.has(operationId)
    )
      return receipt;
    const intent = (receipt.result as GitWriteResult | null)?.intent;
    const row = this.worktree(sessionId);
    if (
      !intent ||
      !row ||
      ((intent.kind === 'commit' || intent.lease) &&
        (row.copy_generation !== receipt.target.copyGeneration ||
          row.binding_id !== receipt.target.bindingId ||
          !this.binding(receipt.target.projectId)))
    )
      return receipt;
    return this.lease(row.worktree_path, async () => {
      const latest = this.gitOperation(sessionId, operationId);
      if (latest.state !== 'running' && latest.state !== 'uncertain') return latest;
      const stored = this.workbenchOperations.get(operationId)?.result as GitWriteResult &
        PushEvidence;
      if (intent.kind === 'push' && stored.cleanupConfirmed !== true) {
        if (!(await this.confirmGitCleanup(stored))) return latest;
        this.workbenchOperations.updatePending(operationId, stored);
      }
      const outcome = await this.judgeGit(
        row.worktree_path,
        intent,
        receipt.requestHash,
        stored.cleanupConfirmed,
        stored.destinationUrl,
      ).catch(() => ({
        kind: 'unknown' as const,
      }));
      if (outcome.kind === 'unknown') return this.gitOperation(sessionId, operationId);
      if (outcome.kind === 'applied' && intent.kind === 'switch' && intent.branch)
        this.observeBranch(sessionId, receipt.target, intent.branch);
      this.workbenchOperations.reconcile(
        operationId,
        GIT_KINDS,
        outcome.kind === 'applied' ? 'succeeded' : 'failed',
        outcome.kind === 'applied'
          ? outcome.result
          : {
              kind: 'error',
              intent,
              code: 'STORAGE_UNAVAILABLE',
              message: intent.lease
                ? 'The remote branch is still at the confirmed pre-push commit.'
                : 'The Git change did not happen; HEAD and the index are unchanged.',
            },
      );
      return this.gitOperation(sessionId, operationId);
    });
  }

  cancelGitOperation(sessionId: string, operationId: string): GitOperation {
    const receipt = this.gitOperation(sessionId, operationId);
    this.liveGit.get(operationId)?.cancel();
    return receipt;
  }

  private async judgeGit(
    root: string,
    intent: GitWriteIntent,
    requestHash: string,
    ownProcessGone = false,
    destinationUrl?: string,
    exitedSuccessfully = false,
  ): Promise<
    { kind: 'applied'; result: GitWriteResult } | { kind: 'unchanged' } | { kind: 'unknown' }
  > {
    if (intent.kind === 'push' && !ownProcessGone) return { kind: 'unknown' };
    if (intent.kind === 'push' && intent.lease) {
      if (!intent.branch || !destinationUrl) return { kind: 'unknown' };
      const remoteHead = await remoteBranch(root, destinationUrl, intent.branch, true);
      if (remoteHead === intent.lease.submittedHead)
        return {
          kind: 'applied',
          result: {
            kind: 'applied',
            intent,
            head: remoteHead,
            indexHash: intent.expect.indexHash,
          },
        };
      return remoteHead === intent.lease.expectedRemoteOid
        ? { kind: 'unchanged' }
        : { kind: 'unknown' };
    }
    // After a restart a Git process may still hold the index; nothing is concluded yet. Once our
    // own process group is confirmed gone, another holder's lock does not make our attempt open.
    if (!ownProcessGone && (await indexLocked(root))) return { kind: 'unknown' };
    const status = await readUserGitStatus(root);
    const applied = (extra: Partial<Extract<GitWriteResult, { kind: 'applied' }>> = {}) => ({
      kind: 'applied' as const,
      result: {
        kind: 'applied' as const,
        intent,
        head: status.head.oid,
        indexHash: status.indexHash,
        ...extra,
      },
    });
    if (intent.kind === 'commit') {
      const facts = await readAttributedCommit(
        root,
        requestHash,
        intent.author,
        intent.expect.head,
      );
      if (!facts && status.head.oid === intent.expect.head) return { kind: 'unchanged' };
      return facts && facts.head === status.head.oid && (intent.hooks || facts.tree === intent.tree)
        ? applied({
            commit: facts.head,
            signed: facts.signed,
            hooksRan: intent.hooks ?? false,
          })
        : { kind: 'unknown' };
    }
    // A fetch changes no user files; read back later it counts as done, and our own attempt that
    // exited with an error counts as not done.
    if (intent.kind === 'fetch') return ownProcessGone ? { kind: 'unchanged' } : applied();
    if (intent.kind === 'branch' || intent.kind === 'switch') {
      if (status.head.branch === intent.branch) return applied();
      return status.head.oid === intent.expect.head &&
        (intent.kind === 'branch' || status.head.branch === intent.fromBranch)
        ? { kind: 'unchanged' }
        : { kind: 'unknown' };
    }
    if (intent.kind === 'pull') {
      if (status.head.oid === intent.expect.head)
        return exitedSuccessfully ? applied() : { kind: 'unchanged' };
      if (!status.head.oid || !intent.expect.head) return { kind: 'unknown' };
      const ancestor = await git(root, [
        'merge-base',
        '--is-ancestor',
        intent.expect.head,
        status.head.oid,
      ]).then(
        () => true,
        () => false,
      );
      return ancestor ? applied() : { kind: 'unknown' };
    }
    if (intent.kind === 'push') {
      if (!intent.remote || !intent.branch) return { kind: 'unknown' };
      const now = await remoteBranch(root, intent.remote, intent.branch);
      if (now && now === status.head.oid) return applied();
      return now === (intent.remoteBefore ?? null) ? { kind: 'unchanged' } : { kind: 'unknown' };
    }
    if (status.head.oid !== intent.expect.head) return { kind: 'unknown' };
    if (status.indexHash === intent.expect.indexHash) return { kind: 'unchanged' };
    const done = intent.paths.every((path) => {
      const entries = status.entries.filter(
        (entry) => entry.path === path || entry.path.startsWith(`${path}/`),
      );
      return intent.kind === 'stage'
        ? entries.every((entry) => entry.kind !== 'untracked' && entry.worktreeStatus === '.')
        : entries.every((entry) => entry.kind === 'untracked' || entry.indexStatus === '.');
    });
    return done ? applied() : { kind: 'unknown' };
  }

  /** Stage, unstage, commit (P13), branch, switch, fetch, pull or push (P14) in a managed copy. */
  async changeGit(sessionId: string, raw: GitWriteCommand): Promise<GitOperation> {
    const command = GitWriteCommand.parse(raw);
    if (command.kind === 'push') this.assertReviewWritable(sessionId);
    const paths = (
      command.kind === 'commit'
        ? command.staged
        : command.kind === 'stage' || command.kind === 'unstage'
          ? command.paths
          : []
    ).map(safeRelative);
    const requestHash = sha256(Buffer.from(canonicalJson(command)));
    const kind = `git.${command.kind}` as GitOperation['kind'];
    const prior = this.workbenchOperations.get(command.operationId);
    if (prior) {
      if (prior.requestHash !== requestHash || prior.kind !== kind)
        throw new WorkspaceError('REVISION_CONFLICT', 'operation request changed');
      return this.resolveGitOperation(sessionId, command.operationId);
    }
    const { row } = this.documentTarget(sessionId, command.target, true);
    const root = row.worktree_path;
    const intent: GitWriteIntent = {
      kind: command.kind,
      expect: command.expect,
      paths,
      ...(command.kind === 'push' && command.lease ? { lease: command.lease } : {}),
      ...(command.kind === 'commit' || command.kind === 'push' ? { hooks: command.runHooks } : {}),
      ...(command.kind === 'branch' ? { branch: command.name } : {}),
      ...(command.kind === 'switch' || command.kind === 'pull' || command.kind === 'push'
        ? { branch: command.branch }
        : {}),
      ...(command.kind === 'fetch' || command.kind === 'pull' || command.kind === 'push'
        ? { remote: command.remote }
        : {}),
    };
    return this.lease(root, async () => {
      if ((await realpath(root)) !== resolve(root))
        throw new WorkspaceError('REVISION_CONFLICT', 'the working copy identity changed');
      this.documentTarget(sessionId, command.target, true);
      if (command.kind === 'push' && command.lease && this.hasUncertainWriter(root))
        throw leaseDenied();
      const admitted = this.workbenchOperations.admit(
        { operationId: command.operationId, target: command.target, kind, requestHash },
        root,
        { kind: 'pending', intent },
      );
      if (!admitted.admitted) return this.gitOperation(sessionId, command.operationId);
      const owner = { kind: 'user', id: command.operationId } as const;
      const push: PushEvidence = {};
      let pushedRepository: string | null = null;
      const recordPush = () => {
        if (
          !this.workbenchOperations.updateRunning(command.operationId, {
            kind: 'pending',
            intent,
            ...push,
          })
        )
          throw new ToolRefusal('STORAGE_UNAVAILABLE', 'The push intent could not be recorded.');
      };
      let attempted = false;
      let cleaned = true;
      let prepared: Awaited<ReturnType<typeof prepareGitIndex>> | undefined;
      try {
        const status = await readUserGitStatus(root);
        let identity: Record<string, string> = {};
        if (
          status.head.oid !== command.expect.head ||
          status.indexHash !== command.expect.indexHash
        )
          throw new ToolRefusal(
            'REVISION_CONFLICT',
            'Git HEAD or index changed; refresh the Git view',
          );
        const checkWorkingFiles = async () => {
          if (command.kind !== 'stage') return;
          const visible = new Map(
            status.entries
              .filter((entry) => entry.worktreeStatus !== '.')
              .map((entry) => [entry.path, entry]),
          );
          if (command.workingHashes?.length !== paths.length)
            throw new ToolRefusal(
              'REVISION_CONFLICT',
              'Refresh the Git view to confirm the working files before staging',
            );
          for (const [i, path] of paths.entries()) {
            const entry = visible.get(path);
            if (
              !entry ||
              command.workingHashes[i] !== (await gitWorkingHash(root, path, entry.submodule))
            )
              throw new ToolRefusal(
                'REVISION_CONFLICT',
                'A selected working file changed; review it again',
              );
          }
        };
        if (command.kind === 'stage') {
          command.paths = paths;
          await checkWorkingFiles();
        }
        if (command.kind === 'unstage') {
          const selected = new Set(paths);
          for (const entry of status.entries) {
            if (entry.indexStatus === 'R' && entry.originalPath && selected.has(entry.path))
              selected.add(safeRelative(entry.originalPath));
          }
          command.paths = intent.paths = [...selected];
          this.workbenchOperations.updateRunning(command.operationId, { kind: 'pending', intent });
        }
        if (command.kind === 'commit') {
          if (status.truncated)
            throw new ToolRefusal(
              'REVISION_CONFLICT',
              'Review the complete staged selection before committing',
            );
          if (status.entries.some((entry) => entry.kind === 'unmerged'))
            throw new ToolRefusal(
              'CAPABILITY_DENIED',
              'resolve the unmerged files before committing',
            );
          const staged = status.entries
            .filter((entry) => entry.kind !== 'untracked' && entry.indexStatus !== '.')
            .map((entry) => entry.path)
            .sort();
          if (canonicalJson(staged) !== canonicalJson([...paths].sort()))
            throw new ToolRefusal(
              'REVISION_CONFLICT',
              'the staged files changed; review them again',
            );
          const resolved = await this.gitAuthors.forCommand(
            command.target.projectId,
            root,
            command.author,
          );
          intent.author = resolved.author;
          identity = resolved.identity;
          intent.tree = await gitText(root, ['write-tree']);
          this.workbenchOperations.updateRunning(command.operationId, { kind: 'pending', intent });
        }
        if (command.kind === 'branch') {
          try {
            await git(root, ['check-ref-format', '--branch', command.name]);
          } catch {
            throw new ToolRefusal('SCHEMA_INVALID', 'that is not a valid branch name');
          }
          if (status.branches?.includes(command.name))
            throw new ToolRefusal('REVISION_CONFLICT', 'a branch with that name already exists');
        }
        if (command.kind === 'switch') {
          if (status.entries.some((entry) => entry.kind !== 'untracked'))
            throw new GitWriteError(
              'CAPABILITY_DENIED',
              'commit or unstage the tracked changes before switching branch',
              'dirty_tree',
            );
          if (!status.branches?.includes(command.branch))
            throw new ToolRefusal('TARGET_NOT_FOUND', 'that branch does not exist here');
          intent.fromBranch = status.head.branch;
          this.workbenchOperations.updateRunning(command.operationId, { kind: 'pending', intent });
        }
        if (command.kind === 'push') {
          if (status.head.branch !== command.branch)
            throw new ToolRefusal('REVISION_CONFLICT', 'push the branch this copy is on');
          if (command.lease) {
            this.assertReviewWritable(sessionId);
            if (command.remote !== 'origin') throw leaseDenied();
            if (command.lease.submittedHead !== status.head.oid)
              throw new ToolRefusal('REVISION_CONFLICT', 'The confirmed Git HEAD changed.');
            const record = this.rebaseRecord(sessionId);
            if (!record?.canonicalPushDestination) throw leaseDenied();
            const validation = await rewrittenPush(root, record, status.head).catch(() => null);
            if (!validation?.view.eligible || !validation.destinationUrl)
              throw leaseDenied(validation?.view.reason);
            if (validation.view.expectedRemoteOid !== command.lease.expectedRemoteOid)
              throw new ToolRefusal('REVISION_CONFLICT', 'The confirmed remote branch changed.');
            push.destinationUrl = validation.destinationUrl;
            intent.pushDestinationHash = record.canonicalPushDestination;
          } else
            intent.remoteBefore = await remoteBranch(root, command.remote, command.branch).catch(
              (error: unknown) => {
                throw new GitWriteError(
                  'CAPABILITY_DENIED',
                  error instanceof Error ? error.message : 'the remote is unavailable',
                  'remote_unavailable',
                );
              },
            );
          pushedRepository = await githubPushRepository(root, command.remote).catch(() => null);
          push.cleanupConfirmed = false;
          recordPush();
        }
        const plan = planGitWrite(command, identity, status.head, push.destinationUrl);
        if (command.kind === 'commit') {
          setCommitReflogAction(plan, requestHash);
          await assertGitRevision(root, command.expect);
        }
        if (command.kind === 'stage' || command.kind === 'unstage') {
          prepared = await prepareGitIndex(root, command);
          plan.env = { GIT_INDEX_FILE: prepared.path };
        }
        this.documentTarget(sessionId, command.target, true);
        const live = startGitWrite(
          root,
          command,
          plan,
          this.timers,
          command.kind === 'push'
            ? {
                owner: command.operationId,
                onSpawn: (pid) => {
                  if (process.platform === 'linux') {
                    try {
                      push.processIdentity = capturePtySession(pid, command.operationId);
                    } catch {}
                  }
                  recordPush();
                },
              }
            : undefined,
        );
        attempted = !prepared;
        cleaned = false;
        this.liveGit.set(command.operationId, live);
        const outcome = await live.done.finally(() => this.liveGit.delete(command.operationId));
        cleaned = outcome.cleaned;
        if (command.kind === 'push') {
          push.cleanupConfirmed = cleaned;
          recordPush();
        }
        if (
          command.kind === 'push' &&
          command.lease &&
          outcome.cleaned &&
          !outcome.cancelled &&
          outcome.code === 1 &&
          /^ ! \[rejected\].*\(stale info\)$/m.test(outcome.stderr)
        ) {
          attempted = false;
          throw new GitWriteError(
            'REVISION_CONFLICT',
            '확인한 뒤 원격 브랜치가 바뀌었습니다.',
            'non_fast_forward',
          );
        }
        const failure = gitWriteFailure(outcome, plan);
        if (failure) throw failure;
        if (prepared) {
          if (!cleaned)
            throw new ToolRefusal('STORAGE_UNAVAILABLE', 'Git process cleanup is unconfirmed');
          await prepared.publish(checkWorkingFiles, () =>
            this.documentTarget(sessionId, command.target, true),
          );
          attempted = true;
        }
        const judged =
          command.kind === 'fetch'
            ? await this.judgeGit(root, intent, requestHash, false)
            : await this.judgeGit(root, intent, requestHash, cleaned, push.destinationUrl, true);
        if (judged.kind !== 'applied')
          throw new ToolRefusal('REVISION_CONFLICT', 'Git did not record the expected change');
        if (command.kind === 'switch')
          this.observeBranch(sessionId, command.target, command.branch);
        if (
          push.destinationUrl &&
          command.kind === 'push' &&
          command.lease &&
          (await pushDestination(root).catch(() => null))?.hash === intent.pushDestinationHash
        ) {
          await git(root, [
            'update-ref',
            `refs/remotes/origin/${command.branch}`,
            command.lease.submittedHead,
            command.lease.expectedRemoteOid,
          ]).catch(() => {});
        }
        if (
          command.kind === 'push' &&
          cleaned &&
          pushedRepository &&
          judged.result.kind === 'applied' &&
          judged.result.head &&
          judged.result.head === command.expect.head &&
          (command.lease?.expectedRemoteOid ?? intent.remoteBefore) !== judged.result.head &&
          pushedRepository === (await githubPushRepository(root, command.remote).catch(() => null))
        ) {
          judged.result.pushed = {
            repository: pushedRepository,
            branch: command.branch,
            commit: judged.result.head,
          };
        }
        this.workbenchOperations.finish(
          command.operationId,
          cleaned ? 'succeeded' : 'uncertain',
          judged.result,
          { ...judged.result, ...push },
        );
        return this.gitOperation(sessionId, command.operationId);
      } catch (caught) {
        const error = lockFailure(caught) ?? caught;
        let state: 'succeeded' | 'failed' | 'cancelled' | 'uncertain' = 'failed';
        let result: GitWriteResult = {
          kind: 'error',
          intent,
          code:
            error instanceof ToolRefusal || error instanceof WorkspaceError
              ? error.code
              : 'STORAGE_UNAVAILABLE',
          message:
            error instanceof ToolRefusal || error instanceof WorkspaceError
              ? error.message
              : 'The Git change could not be confirmed.',
          ...(error instanceof GitWriteError && error.reason ? { reason: error.reason } : {}),
        };
        if (attempted) {
          const judged = await this.judgeGit(
            root,
            intent,
            requestHash,
            cleaned,
            push.destinationUrl,
          ).catch(() => ({
            kind: 'unknown' as const,
          }));
          if (judged.kind === 'applied' && cleaned) {
            // The change happened; only its confirmation (e.g. the receipt write) failed.
            if (command.kind === 'switch')
              this.observeBranch(sessionId, command.target, command.branch);
            state = 'succeeded';
            result = judged.result;
          } else
            state =
              judged.kind === 'unchanged' && cleaned
                ? error instanceof ToolRefusal && error.code === 'TARGET_TERMINAL'
                  ? 'cancelled'
                  : 'failed'
                : 'uncertain';
        }
        if (
          command.kind === 'pull' &&
          state === 'failed' &&
          result.kind === 'error' &&
          result.reason === 'non_fast_forward'
        ) {
          const target = await fetchedRebaseTarget(root, command.remote, command.branch).catch(
            () => undefined,
          );
          if (target) result.rebaseTarget = target;
        }
        try {
          this.workbenchOperations.finish(command.operationId, state, result, {
            ...result,
            ...push,
          });
        } catch {
          this.workspaceAccess.release(owner, false);
          throw new ToolRefusal(
            'STORAGE_UNAVAILABLE',
            'The Git result could not be recorded; read the original operation again.',
          );
        }
        return this.gitOperation(sessionId, command.operationId);
      } finally {
        await prepared?.cleanup();
      }
    });
  }

  async listFiles(scope: FileBrowseScope, path = '') {
    const { root, isGit } = await this.browseRoot(scope);
    return this.list(root, path, isGit);
  }

  private async *contentBatches(
    root: string,
    files: { path: string; bytes: number }[],
    input: Pick<ContentSearch, 'query' | 'caseSensitive'> & { tool?: boolean },
    checkTarget: () => void,
    signal?: AbortSignal,
    largeMatch?: () => boolean,
  ) {
    const tool = !!input.tool;
    const batchSize = tool ? 8 : 32;
    const minFiles = tool ? 8 : 16;
    let remaining = 8 * MAX_TEXT;
    let scan: ReturnType<CodeEngine['openContentScan']>;
    let index = 0;
    try {
      while (index < files.length) {
        const first = files[index];
        if (!first) break;
        checkTarget();
        let batch: ContentBatch | undefined;
        if (
          scan ||
          (index === 1 &&
            files.length >= minFiles &&
            !(first.bytes > LARGE_SEARCH_REPLY && largeMatch?.()))
        ) {
          try {
            scan ??= this.code.openContentScan?.(root, input, signal);
            batch = await scan?.next(files.slice(index, index + batchSize), remaining);
          } catch {
            await scan?.close();
            scan = undefined;
            checkTarget();
          }
        }
        batch ??= await readContentFile(root, first, remaining, tool);
        checkTarget();
        index += batch.scannedFiles + batch.skippedFiles;
        if (!tool) remaining -= batch.readBytes;
        yield { batch, file: files[index - 1] ?? first };
        if (batch.truncated) return;
        if (
          scan &&
          batch.scannedFiles === 1 &&
          batch.candidate &&
          Buffer.byteLength(batch.candidate) > LARGE_SEARCH_REPLY &&
          (files[index]?.bytes ?? 0) > LARGE_SEARCH_REPLY
        ) {
          await scan.close();
          scan = undefined;
        }
      }
    } finally {
      await scan?.close();
    }
  }

  async searchContents(
    sessionId: string,
    raw: ContentSearch,
    signal?: AbortSignal,
  ): Promise<ContentSearchResult> {
    const input = ContentSearch.parse(raw);
    const checkTarget = () => {
      if (signal?.aborted) throw new ToolRefusal('TARGET_TERMINAL', 'file search was cancelled');
      if (this.disposing || this.removingWorktrees.has(sessionId))
        throw new ToolRefusal('TARGET_TERMINAL', 'the working copy is closing');
      const target = input.target;
      if (!('kind' in target)) {
        const copy = this.documentTarget(sessionId, target);
        return { target: copy.target, root: copy.row.worktree_path, isGit: true };
      }
      const binding = this.bindingOfSession(sessionId);
      if (!binding || binding.project_id !== target.id || binding.id !== target.bindingId)
        throw new WorkspaceError('REVISION_CONFLICT', 'the source folder binding changed');
      const files = this.sessionFiles(sessionId);
      if (this.worktree(sessionId) || files.mode !== 'direct') {
        if (files.mode === 'none' && files.reason === 'missing')
          throw new WorkspaceError('TARGET_NOT_FOUND', 'the search folder is unavailable');
        throw new WorkspaceError(
          'CAPABILITY_DENIED',
          'the conversation cannot search the source folder',
        );
      }
      return { target, root: binding.root_path, isGit: Boolean(binding.is_git) };
    };
    const { target, root, isGit } = checkTarget();
    const verifyRoot = async () => {
      const actual = await realpath(root).catch(() => null);
      if (!actual) throw new WorkspaceError('TARGET_NOT_FOUND', 'the search folder is unavailable');
      if (actual !== resolve(root))
        throw new WorkspaceError('REVISION_CONFLICT', 'the search folder identity changed');
    };
    await verifyRoot();
    let listed: Awaited<ReturnType<WorkspaceService['list']>>;
    try {
      listed = await this.list(root, '', isGit, 'browse', signal);
    } catch {
      checkTarget();
      throw new WorkspaceError('TARGET_NOT_FOUND', 'the search folder could not be read');
    }
    const result: ContentSearchResult = {
      target,
      queryId: input.queryId,
      query: input.query,
      caseSensitive: input.caseSensitive,
      matches: [],
      scannedFiles: 0,
      skippedFiles: 0,
      truncated: listed.truncated,
    };
    const matcher = new RegExp(
      input.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
      input.caseSensitive ? 'gu' : 'giu',
    );
    let matchedLargeLine = false;
    const batches = this.contentBatches(
      root,
      listed.files,
      input,
      checkTarget,
      signal,
      () => matchedLargeLine,
    );
    files: for await (const { batch, file } of batches) {
      result.scannedFiles += batch.scannedFiles;
      result.skippedFiles += batch.skippedFiles;
      if (batch.truncated) {
        result.truncated = true;
        break;
      }
      let sha: string;
      let lines: Iterable<[number, string]>;
      if (batch.selection) {
        sha = batch.selection.sha256;
        lines = batch.selection.lines;
      } else {
        const text = batch.candidate;
        if (text === undefined || !matcher.test(text)) continue;
        matcher.lastIndex = 0;
        sha = sha256(text);
        lines = text.split(/\r\n|\r|\n/).entries();
      }
      for (const [lineIndex, line] of lines) {
        for (const match of line.matchAll(matcher)) {
          if (result.matches.length === 200) {
            result.truncated = true;
            break files;
          }
          const start = match.index;
          if (line.length > LARGE_SEARCH_REPLY) matchedLargeLine = true;
          const previewStart = Math.max(0, start - 120);
          result.matches.push({
            path: file.path,
            sha256: sha,
            range: {
              startLine: lineIndex + 1,
              startColumn: start + 1,
              endLine: lineIndex + 1,
              endColumn: start + match[0].length + 1,
            },
            preview: line.slice(previewStart, previewStart + 400),
          });
        }
      }
    }
    checkTarget();
    await verifyRoot();
    checkTarget();
    return result;
  }

  /** The engine path search answers with now. A status never names a path. */
  async pathEngineStatus(): Promise<PathEngineStatus> {
    if (!this.pathEngine) return { engine: 'builtIn' };
    await this.pathEngine.ready();
    return this.pathEngine.status();
  }

  /** A path index's target: one copy generation, or one linked source folder. */
  private pathIndexKey(scope: FileBrowseScope): string | null {
    if (scope.kind === 'project') {
      const binding = this.binding(scope.id);
      return binding ? `source:${binding.id}` : null;
    }
    const copy = this.worktree(scope.id);
    return copy ? `copy:${scope.id}:${copy.copy_generation}` : null;
  }

  /**
   * files and folders for an `@` reference or quick open, ranked by FFF when it is available and
   * by a fuzzy match of their path otherwise. Only names are read. Either way only the built-in
   * scope is offered: Git's tracked and unignored files (or a folder walk), never `.git`,
   * `.corral` or anything behind a symbolic link.
   */
  async searchPaths(
    scope: FileBrowseScope,
    query: string,
    limit: number,
    signal?: AbortSignal,
  ): Promise<{ items: { path: string; kind: 'file' | 'folder' }[]; truncated: boolean }> {
    const key = this.pathIndexKey(scope);
    const { root, isGit } = await this.browseRoot(scope);
    // A result for a replaced copy generation or folder, or for a cancelled query, is dropped.
    const checkTarget = () => {
      if (signal?.aborted) throw new ToolRefusal('TARGET_TERMINAL', 'file search was cancelled');
      if (this.pathIndexKey(scope) !== key)
        throw new WorkspaceError('REVISION_CONFLICT', 'the search target changed');
    };
    await this.pathEngine?.ready();
    const walk = isGit ? null : await this.folderPaths(root, '');
    const listed =
      walk?.paths ??
      (await git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'])).stdout
        .toString('utf8')
        .split('\0')
        .filter(Boolean);
    checkTarget();
    const paths = [...new Set(listed)].slice(0, SEARCH_CAP).filter((path) => {
      try {
        safeRelative(path);
        return true;
      } catch {
        return false;
      }
    });
    const folders = new Set<string>();
    for (const path of paths) {
      const parts = path.split('/');
      for (let i = 1; i < parts.length; i++) folders.add(parts.slice(0, i).join('/'));
    }
    const truncated = listed.length > SEARCH_CAP || !!walk?.truncated;
    const closing =
      this.disposing || (scope.kind === 'session' && this.removingWorktrees.has(scope.id));
    const ranked =
      key && !closing ? this.pathEngine?.query({ key, root }, query, limit * 3, !truncated) : null;
    const items: { path: string; kind: 'file' | 'folder' }[] = [];
    const seen = new Set<string>();
    const offer = async (item: { path: string; kind: 'file' | 'folder' }) => {
      const id = `${item.kind}:${item.path}`;
      if (seen.has(id)) return;
      seen.add(id);
      try {
        if (item.kind === 'file') {
          if ((await assertPlainPath(root, item.path)) === 'file') items.push(item);
        } else {
          // Throws for a symbolic link anywhere on the way.
          await assertPlainPath(root, item.path);
          if ((await lstat(join(root, item.path))).isDirectory()) items.push(item);
        }
      } catch {
        // A symbolic link or a path that is gone: not offered.
      }
    };
    if (ranked?.length) {
      const files = new Set(paths);
      for (const hit of ranked) {
        if (items.length >= limit || signal?.aborted) break;
        // FFF indexes the folder itself; only paths the built-in scope lists are offered.
        if (hit.kind === 'file' ? !files.has(hit.path) : !folders.has(hit.path)) continue;
        await offer(hit);
      }
    }
    // FFF found fewer (its index may be scanning or behind): the built-in ranking fills the rest.
    if (items.length < limit) {
      const candidates = [
        ...[...folders]
          .sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b))
          .map((path) => ({ path, kind: 'folder' as const })),
        ...paths.map((path) => ({ path, kind: 'file' as const })),
      ];
      const builtIn = rankFuzzy(
        query,
        candidates,
        (item) => (item.kind === 'folder' ? `${item.path}/` : item.path),
        limit * 3 + items.length,
      );
      for (const item of builtIn) {
        if (items.length >= limit || signal?.aborted) break;
        await offer(item);
      }
    }
    checkTarget();
    return { items, truncated };
  }

  async readFile(
    scope: FileBrowseScope,
    path: string,
  ): Promise<{ path: string; content: FileSide }> {
    const { root } = await this.browseRoot(scope);
    const rel = safeRelative(path);
    // A file the folder does not hold is not found; a path that is no plain file stays refused.
    const kind = await assertPlainPath(root, rel);
    if (kind === 'missing') throw new WorkspaceError('TARGET_NOT_FOUND', `${rel} does not exist`);
    if (kind !== 'file')
      throw new WorkspaceError('CAPABILITY_DENIED', `${rel} is not a plain file`);
    const { bytes, size } = await boundedFile(root, rel);
    if (!bytes) return { path: rel, content: { kind: 'too_large', bytes: size } };
    const text = decodeText(bytes);
    return {
      path: rel,
      content: text === null ? { kind: 'binary', bytes: size } : { kind: 'text', text },
    };
  }

  private snapshotTarget(sessionId: string) {
    if (this.sessionFiles(sessionId).mode !== 'direct' || hasReviewOrigin(this.db, sessionId))
      return null;
    const binding = this.bindingOfSession(sessionId);
    const identity = this.grantTargetIdentity(sessionId);
    if (!binding || !identity) return null;
    return { binding, identity };
  }

  snapshotVerifications(sessionId: string): SnapshotVerifications {
    const row = this.db
      .prepare<[string], { project_id: string }>('SELECT project_id FROM work_sessions WHERE id=?')
      .get(sessionId);
    if (!row) throw new WorkspaceError('TARGET_NOT_FOUND', 'This conversation no longer exists.');
    const config = this.projectTools.latest(row.project_id);
    const direct = this.snapshotTarget(sessionId);
    return {
      target: direct
        ? {
            bindingId: direct.binding.id,
            identity: direct.identity,
            checksRevision: config?.revision ?? 0,
          }
        : null,
      records: snapshotRecords(this.db, sessionId, config?.checks ?? []),
    };
  }

  private snapshotSelection(sessionId: string, request: StartSnapshotVerification) {
    if (this.disposing) throw new ToolRefusal('TARGET_TERMINAL', 'Workspace is shutting down.');
    const target = this.snapshotTarget(sessionId);
    if (!target)
      throw new WorkspaceError(
        'CAPABILITY_DENIED',
        'Snapshot checks require a linked folder in direct mode.',
      );
    const { binding, identity } = target;
    const config = this.projectTools.latest(binding.project_id);
    if (
      binding.id !== request.expectedBindingId ||
      identity !== request.expectedIdentity ||
      (config?.revision ?? 0) !== request.expectedChecksRevision
    )
      throw new WorkspaceError(
        'REVISION_CONFLICT',
        'The linked folder or registered checks changed.',
      );
    const command = config?.checks.find((check) => check.id === request.commandId);
    if (!command)
      throw new WorkspaceError('TARGET_NOT_FOUND', 'This check is no longer registered.');
    return { binding, command, identity };
  }

  async startSnapshotVerification(
    sessionId: string,
    request: StartSnapshotVerification,
  ): Promise<string> {
    const reconcile = () => snapshotOperation(this.db, sessionId, request);
    const existing = reconcile();
    if (existing) return existing;
    const { binding, command, identity } = this.snapshotSelection(sessionId, request);
    const root = binding.root_path;
    const writer = this.workspaceAccess.writerAt(accessKey(root));
    if (writer && !(writer.owner_kind === 'user' && writer.owner_id.startsWith('@snapshot/')))
      throw new ToolRefusal(
        'RUN_ALREADY_ACTIVE',
        'Another operation is writing to the linked folder.',
        this.workspaceAccess.holder(writer),
      );
    const revalidate = () => {
      const current = this.snapshotSelection(sessionId, request);
      if (canonicalJson(current.command) !== canonicalJson(command))
        throw new WorkspaceError('REVISION_CONFLICT', 'The registered check changed.');
    };
    return this.lease(root, async () => {
      const previous = reconcile();
      if (previous) return previous;
      revalidate();
      const scope = await this.reviewTarget(sessionId);
      if (scope.copyGeneration !== 0 || scope.bindingId !== binding.id)
        throw new WorkspaceError('REVISION_CONFLICT', 'The linked source folder changed.');
      const reservation = { kind: 'user' as const, id: '@snapshot/' + randomUUID() };
      this.workspaceAccess.acquire(reservation, sessionId, root, true, 1);
      let pending: Awaited<ReturnType<typeof privateSnapshot>> | undefined;
      try {
        const snapshot = await privateSnapshot(root);
        pending = snapshot;
        revalidate();
        const capture = await new DirectCheckpointStore(snapshot.sourceDirectory).capture(
          root,
          binding.is_git === 1,
          boundedFile,
          { excludedRoots: this.forbidden },
        );
        revalidate();
        if (!capture.tree)
          throw new ToolRefusal(
            capture.unavailable === 'capture_limit' ? 'LIMIT_REACHED' : 'GIT_NOT_INSTALLED',
            capture.unavailable === 'capture_limit'
              ? 'The folder exceeds the snapshot capture limits.'
              : 'Git is required to capture a snapshot.',
          );
        const { tree } = capture;
        const capturedAt = this.clock.nowIso();
        const revision = request.expectedChecksRevision;
        const launch = await treeLaunchFingerprint(
          snapshot.sourceDirectory,
          tree,
          revision,
          command,
        ).catch((error) => {
          if (error instanceof ExecutableMissing)
            throw new FeatureError(
              404,
              'CHECK_COMMAND_NOT_FOUND',
              'Command not found: ' + error.command,
            );
          throw error;
        });
        const owner = { operationId: request.operationId };
        const content = (directory?: string) =>
          this.sharedConfig.execution(scope, 'check', command.id, command, command.argv, {
            tree,
            owner,
            directSnapshot: true,
            launchRoot: directory ?? snapshot.sourceDirectory,
            sideTree: tree,
            readTree: !directory,
            preview: !!directory,
          });
        const admitted = this.db
          .transaction((): VerificationInput | string => {
            const duplicate = reconcile();
            if (duplicate) return duplicate;
            revalidate();
            const evidence = content();
            const id = this.newVerificationId();
            const input: VerificationInput = {
              ...snapshot,
              sessionId,
              verificationId: id,
              command,
              configRevision: revision,
              tree,
              fingerprint: launch.fingerprint,
              owner: {
                kind: 'direct_snapshot',
                sessionId,
                ...owner,
                bindingId: binding.id,
                identity,
                capturedAt,
              },
              onPreparationOutput: this.retainPreparationOutput(id, sessionId),
              onSpawn: evidence
                ? (executable) => this.sharedConfig.decisions.started(id, executable)
                : undefined,
              beforeLaunch: async (directory) => {
                const current = await checkLaunchFingerprint(directory, revision, command);
                requireOutsideFolder(root, current.executable);
                if (current.installer) requireOutsideFolder(root, current.installer);
                if (current.fingerprint !== launch.fingerprint)
                  throw new ToolRefusal(
                    'REVISION_CONFLICT',
                    'The snapshot check configuration changed before launch.',
                  );
                return current;
              },
              verifyContent: (directory) => {
                revalidate();
                const current = content(directory);
                if (
                  current?.reviewRef !== evidence?.reviewRef ||
                  current?.digest !== evidence?.digest
                )
                  throw new ContentReviewRequired();
              },
            };
            const report = queuedVerification(input, this.clock.nowIso());
            this.db
              .prepare(`INSERT INTO verifications (id, session_id, command_id, command_json, tree, timed_out, output_tail, state, started_at, report_json)
            VALUES (?, ?, ?, ?, ?, 0, '', 'running', ?, ?)`)
              .run(
                id,
                sessionId,
                command.id,
                JSON.stringify(command),
                tree,
                report.startedAt,
                JSON.stringify(report),
              );
            if (evidence)
              this.sharedConfig.decisions.record(scope, id, request.operationId, {
                ...evidence,
                tree,
                commandId: command.id,
                owner,
              });
            return input;
          })
          .immediate();
        if (typeof admitted === 'string') return admitted;
        pending = undefined;
        return this.trackCheck(admitted);
      } finally {
        this.db
          .prepare("DELETE FROM workspace_access WHERE owner_kind='user' AND owner_id=?")
          .run(reservation.id);
        await pending?.cleanupSnapshot();
      }
    });
  }

  private verificationContent(id: string): { executionTrust?: RegisteredExecutionRecord } {
    const data = this.db
      .prepare('SELECT evidence_json FROM registered_launch_records WHERE record_id=?')
      .pluck()
      .get(id) as string | undefined;
    return data && data !== 'null' ? { executionTrust: JSON.parse(data) } : {};
  }

  verifications(sessionId: string, currentTree: string | null): VerificationView[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM verifications WHERE session_id = ? AND ${SHOWN_VERIFICATION}
          ORDER BY started_at DESC, rowid DESC LIMIT 50`,
      )
      .all(sessionId) as {
      id: string;
      command_id: string;
      command_json: string;
      tree: string;
      exit_code: number | null;
      signal: string | null;
      timed_out: number;
      duration_ms: number | null;
      output_tail: string;
      state: VerificationView['state'];
      report_json: string | null;
      started_at: string;
      ended_at: string | null;
    }[];
    const session = this.db
      .prepare('SELECT project_id FROM work_sessions WHERE id = ?')
      .get(sessionId) as { project_id: string } | undefined;
    const registered = session ? (this.projectTools.latest(session.project_id)?.checks ?? []) : [];
    return rows.map((r) => {
      const command = JSON.parse(r.command_json) as VerifyCommand;
      const now = registered.find((check) => check.id === r.command_id);
      return {
        verificationId: r.id,
        ...this.verificationContent(r.id),
        commandId: r.command_id,
        name: command.name,
        argv: command.argv,
        tree: r.tree,
        state: r.state,
        exitCode: r.exit_code,
        signal: r.signal,
        timedOut: r.timed_out === 1,
        durationMs: r.duration_ms,
        output: r.output_tail,
        startedAt: r.started_at,
        endedAt: r.ended_at,
        stale: currentTree === null || currentTree !== r.tree,
        // Another check's edit bumps the revision too; only this command's definition counts.
        configChanged: !now || canonicalJson(now) !== canonicalJson(command),
        report: r.report_json ? VerificationReport.parse(JSON.parse(r.report_json)) : null,
      };
    });
  }

  /**
   * Where this session's agent works. A working copy wins. Otherwise a linked folder
   * that is still there is direct. The result names no path.
   */
  sessionFiles(sessionId: string): SessionFiles {
    const row = this.availableWorktree(sessionId);
    const session = this.db
      .prepare<[string], { project_id: string; review_pr_origin_json: string | null }>(
        'SELECT project_id, review_pr_origin_json FROM work_sessions WHERE id=?',
      )
      .get(sessionId);
    if (session?.review_pr_origin_json && !row?.pinned_head_tree)
      return { mode: 'none', reason: 'missing' };
    if (row) return { mode: 'copy' };
    const draft = this.db
      .prepare('SELECT binding_id FROM conversation_branch_drafts WHERE session_id=?')
      .get(sessionId) as { binding_id: string | null } | undefined;
    if (draft) return { mode: 'none', reason: draft.binding_id ? 'missing' : 'unlinked' };
    const binding = session ? this.binding(session.project_id) : null;
    if (!binding) return { mode: 'none', reason: 'unlinked' };
    try {
      if (
        !existsSync(binding.root_path) ||
        lstatSync(binding.root_path).isSymbolicLink() ||
        !statSync(binding.root_path).isDirectory()
      )
        return { mode: 'none', reason: 'missing' };
    } catch {
      return { mode: 'none', reason: 'missing' };
    }
    return { mode: 'direct' };
  }

  async commandMissing(sessionId: string, program: string) {
    const row = this.availableWorktree(sessionId);
    return row
      ? executablePath(program, row.worktree_path).then(
          () => false,
          (error) => error instanceof ExecutableMissing,
        )
      : false;
  }

  meetingReadsAllowed(sessionId: string) {
    return this.sessionFiles(sessionId).mode !== 'none';
  }

  sessionLinked(sessionId: string): boolean {
    return !!this.bindingOfSession(sessionId);
  }

  private bindingOfSession(sessionId: string): BindingRow | null {
    const session = this.db
      .prepare('SELECT project_id FROM work_sessions WHERE id=?')
      .get(sessionId) as { project_id: string } | undefined;
    return session ? this.binding(session.project_id) : null;
  }

  /** The worktree's tree now, without pinning it. */
  async currentTree(sessionId: string, isolation?: 'linux-bwrap'): Promise<string | null> {
    const row = this.availableWorktree(sessionId);
    if (!row) return null;
    return this.lease(row.worktree_path, () => this.snapshotTree(row.worktree_path, isolation));
  }

  /** The worktree's tree as it stands, for a read: it does not wait for a command running in it. */
  async treeAsItStands(
    sessionId: string,
    isolation?: 'linux-bwrap',
    objects?: GitObjectDirectories,
  ): Promise<string | null> {
    const row = this.availableWorktree(sessionId);
    if (!row) return null;
    return this.snapshotTree(
      row.worktree_path,
      isolation,
      objects && {
        env: { ...(await checkGitEnvironment(row.worktree_path)), ...objects },
        excluded: [],
      },
    );
  }

  async contentScope(sessionId: string, root?: string, tree?: string) {
    const scope = this.sharedConfig.sessionScope(sessionId, tree, root);
    if (scope.reviewOrigin && !scope.reviewTree)
      scope.reviewTree = await this.snapshotTree(scope.root);
    return scope;
  }

  async reviewTarget(sessionId: string, tree?: string) {
    if (this.sessionFiles(sessionId).mode === 'direct')
      return this.sharedConfig.sessionScope(sessionId, undefined, undefined, true);
    return this.contentScope(sessionId, undefined, tree);
  }

  async sessionReview(sessionId: string, input?: ReviewRequest) {
    const scope = await this.reviewTarget(sessionId);
    return input
      ? this.sharedConfig.trustScope(scope, input.expectedHash)
      : this.sharedConfig.review(scope);
  }

  private checkContent(
    scope: ContentScope,
    command: RegisteredCheck,
    tree: string,
    owner: ContentLaunchOwner,
    launchRoot = scope.root,
    automatic = false,
    preview = false,
  ) {
    return this.sharedConfig.execution(scope, 'check', command.id, command, command.argv, {
      tree,
      owner,
      launchRoot,
      preview,
      ...(automatic ? { automatic, sideTree: tree, readTree: launchRoot === scope.root } : {}),
    });
  }

  async verify(
    sessionId: string,
    projectId: string,
    commandId: string,
    operationId = 'check_' + randomUUID(),
  ): Promise<string> {
    const scope = await this.contentScope(sessionId);
    if (scope.projectId !== projectId)
      throw new ToolRefusal('CAPABILITY_DENIED', 'The project changed');
    const binding = this.binding(projectId);
    const row = this.availableWorktree(sessionId);
    if (!binding || !row || row.binding_id !== binding.id)
      throw new WorkspaceError('TARGET_NOT_FOUND', 'no working copy to check');
    return this.lease(row.worktree_path, async () => {
      const existing = this.db
        .prepare<[string, string], { record_id: string; command_id: string; scope_key: string }>(
          `SELECT record_id,command_id,scope_key FROM registered_launch_records JOIN verifications ON id=record_id WHERE registered_launch_records.session_id=? AND operation_id=?`,
        )
        .get(sessionId, operationId);
      if (existing) {
        if (existing.command_id !== commandId || existing.scope_key !== scope.key)
          throw new ToolRefusal('REVISION_CONFLICT', 'The operation changed');
        return existing.record_id;
      }

      this.sharedConfig.reviewPin(scope);
      const base = this.projectTools.latest(projectId);
      const config = this.sharedConfig.effectiveConfig(scope, base);
      const command = this.sharedConfig.resolveCheck(scope, config, commandId, true);
      const revision = config?.revision ?? 1;
      if (this.writerBlocksCheck(sessionId))
        throw new WorkspaceError(
          'REVISION_CONFLICT',
          'finish the working copy writer before checking',
        );
      const tree = await this.snapshotTree(row.worktree_path);
      const launch = await checkLaunchFingerprint(row.worktree_path, revision, command).catch(
        (error) => {
          if (error instanceof ExecutableMissing)
            throw new FeatureError(
              404,
              'CHECK_COMMAND_NOT_FOUND',
              'Command not found: ' + error.command,
            );
          throw error;
        },
      );
      if (this.writerBlocksCheck(sessionId))
        throw new WorkspaceError(
          'REVISION_CONFLICT',
          'working copy writer ownership changed while preparing the check',
        );
      const evidence = this.checkContent(scope, command, tree, { operationId });
      return this.startCheck(
        sessionId,
        projectId,
        row.worktree_path,
        command,
        revision,
        tree,
        launch.fingerprint,
        { kind: 'manual', sessionId },
        { content: { scope, owner: { operationId }, evidence } },
      );
    });
  }

  private selectedProjectTools(scope: ContentScope, selection: CheckExecution['selection']) {
    const base = this.projectTools.get(scope.projectId, selection.revision);
    const config =
      scope.copyGeneration === 0 ? base : this.sharedConfig.effectiveConfig(scope, base);
    if (!config || config.hash !== selection.hash)
      throw new ToolRefusal(
        'CAPABILITY_DENIED',
        'Project tool is not selected in the pinned configuration',
      );
    return { config, scope };
  }

  private projectToolContext(
    input: Pick<CheckExecution, 'runId' | 'selection' | 'workspaceRef'> & { executionId?: string },
  ) {
    const access = this.runAccess.get(input.runId);
    if (access && (access.state !== 'active' || !access.writer))
      throw new ToolRefusal(
        'CAPABILITY_DENIED',
        'process tools require an active working copy writer',
      );
    const sessionId = this.sessionOfRun(input.runId);
    const row = this.worktreeOfRun(input.runId, input.workspaceRef)?.row;
    const binding = this.binding(input.selection.projectId);
    if (!sessionId || !row || !binding || row.binding_id !== binding.id)
      throw new ToolRefusal('CAPABILITY_DENIED', 'working copy unavailable');
    const scope = this.sharedConfig.sessionScope(sessionId, undefined, row.worktree_path);
    return { sessionId, row, ...this.selectedProjectTools(scope, input.selection) };
  }

  private checkContext(input: CheckExecution) {
    const context = this.projectToolContext(input);

    if (!input.selection.checkIds.includes(input.commandId))
      throw new ToolRefusal('CAPABILITY_DENIED', 'check is not selected');
    const command = this.sharedConfig.resolveCheck(
      context.scope,
      context.config,
      input.commandId,
      true,
    );
    return { ...context, command };
  }

  async codeGraph(
    input: { runId: string; workspaceRef?: WorkspaceRef; query: CodeGraphQuery },
    cancellation: ToolCancellation,
    grant: () => void,
  ) {
    const { runId, workspaceRef } = input;
    const query = CodeGraphQuery.parse(input.query);
    if (!this.code.available)
      throw new ToolRefusal('TARGET_NOT_FOUND', 'structural queries are unavailable on this host');
    const target = () => {
      const folder = this.runFolder(runId, workspaceRef);
      const access = this.runAccess.get(runId);
      if (cancellation.aborted || this.disposing || (access && access.state !== 'active'))
        throw new ToolRefusal('TARGET_TERMINAL', 'structural query cancelled');
      if (!folder) throw new ToolRefusal('CAPABILITY_DENIED', 'no current source folder');
      const workspace = this.grantTargetIdentity(folder.sessionId);
      const generation = this.worktreeOfRun(runId, workspaceRef)?.row.copy_generation ?? 0;
      if (!workspace || (access && access.copy_generation !== generation))
        throw new ToolRefusal('REVISION_CONFLICT', 'source binding changed');
      return { root: folder.root, workspace, generation };
    };
    const binding = target();
    const { root } = binding;
    const access = this.runAccess.get(runId);
    const pinned = access && !access.writer;
    if (pinned) await this.prepareRun(runId);
    const tree = pinned ? this.runAccess.get(runId)?.tree : null;
    if (pinned && !tree) throw new ToolRefusal('TARGET_NOT_FOUND', 'snapshot unavailable');
    const current = () => {
      if (
        canonicalJson(target()) !== canonicalJson(binding) ||
        (tree && this.runAccess.get(runId)?.tree !== tree)
      )
        throw new ToolRefusal('REVISION_CONFLICT', 'source snapshot changed');
    };
    const paths = query.paths.map((path) => {
      const rel = safeRelative(path);
      if (rel !== path || !structuralPath(rel))
        throw new ToolRefusal('CAPABILITY_DENIED', 'this source cannot be inspected');
      return rel;
    });
    const hashes = new Map<string, string>();
    const files: CodeFile[] = [];
    const controller = new AbortController();
    const off = cancellation.onCancel(() => controller.abort());
    try {
      for (const path of paths) {
        current();
        let bytes: Buffer;
        if (tree) {
          const item = (
            await git(root, ['--literal-pathspecs', 'ls-tree', '-lz', tree, '--', path], {
              signal: controller.signal,
              maxBuffer: 4096,
            })
          ).stdout.toString('utf8');
          const entry = /^100(?:644|755) blob ([a-f0-9]+)\s+(\d+)\t([^\0]+)\0$/.exec(item);
          if (!entry || entry[3] !== path || Number(entry[2]) > MAX_TEXT)
            throw new ToolRefusal('CAPABILITY_DENIED', 'source unavailable in snapshot');
          bytes = (
            await git(root, ['cat-file', 'blob', entry[1]!], {
              signal: controller.signal,
              maxBuffer: MAX_TEXT + 1,
            })
          ).stdout;
        } else bytes = await textBytes(root, path);
        const text = decodeText(bytes, true);
        if (text === null)
          throw new ToolRefusal('CAPABILITY_DENIED', 'structural queries require UTF-8 text');
        hashes.set(path, sha256(bytes));
        files.push({ path, text });
      }
      let response: CodeResponse;
      try {
        response = await this.code.query(
          { ...binding, revision: tree ?? sha256(Buffer.from(canonicalJson([...hashes]))) },
          { op: query.op, files, ...(query.query ? { query: query.query } : {}) },
          () => {
            current();
            grant();
          },
          controller.signal,
        );
      } catch (error) {
        current();
        if (error instanceof ToolRefusal) throw error;
        throw new ToolRefusal('TARGET_NOT_FOUND', 'structural query could not be completed');
      }
      if (!tree) for (const [path, hash] of hashes) await expectFile(root, path, hash);
      current();
      const { truncated, unsupported, summary } = response;
      const coverage = {
        provenance: 'structural',
        op: query.op,
        paths,
        truncated,
        unsupported,
        summary,
      };
      if (query.op === 'scan') return { ...coverage, scan: scanVerdict(response, files) };
      let size = 0;
      const items = [];
      for (const item of response.items) {
        const shown = Object.fromEntries(
          Object.entries(item).map(([key, value]) => [
            key,
            typeof value === 'string' && key !== 'file'
              ? redactToolText(value, [root]).slice(0, 500)
              : value,
          ]),
        );
        size += Buffer.byteLength(JSON.stringify(shown));
        if (size > 65536) break;
        items.push(shown);
      }
      return { ...coverage, items, truncated: truncated || items.length !== response.items.length };
    } finally {
      off();
    }
  }

  private lspContext(input: LspExecution) {
    const context = this.projectToolContext(input),
      query = LspQuery.parse(input.query);
    if (!input.selection.lspServerIds.includes(query.serverId))
      throw new ToolRefusal('CAPABILITY_DENIED', 'language server is not selected');
    const server = context.config.lspServers.find((server) => server.id === query.serverId);
    if (!server) throw new ToolRefusal('TARGET_NOT_FOUND', 'language server is not registered');
    if (
      !server.fileExtensions.some((extension) =>
        query.path.toLowerCase().endsWith(extension.toLowerCase()),
      )
    )
      throw new ToolRefusal(
        'CAPABILITY_DENIED',
        'language server does not support this file extension',
      );
    const languageId =
      query.languageId ?? (server.languageIds.length === 1 ? server.languageIds[0] : undefined);
    if (!languageId || !server.languageIds.includes(languageId))
      throw new ToolRefusal(
        'SCHEMA_INVALID',
        `choose a registered language ID: ${server.languageIds.join(', ')}`,
      );
    return { ...context, query, server, languageId };
  }

  async planLsp(input: LspExecution, cancellation: ToolCancellation): Promise<CheckPlan> {
    const { row, config, query, server, sessionId } = this.lspContext(input);
    if (cancellation.aborted)
      throw new ToolRefusal('TARGET_TERMINAL', 'language server query cancelled');
    const prepare = () =>
      this.lease(row.worktree_path, async () => {
        const bytes = await textBytes(row.worktree_path, safeRelative(query.path));
        const text = decodeText(bytes, true);
        if (text === null) throw new ToolRefusal('CAPABILITY_DENIED', 'LSP requires UTF-8 text');
        if ('position' in query) validateLspPosition(query.position, text);
        if ('range' in query) {
          validateLspPosition(query.range.start, text);
          validateLspPosition(query.range.end, text);
        }
        const tree = await this.snapshotTree(row.worktree_path);
        const scope = await this.contentScope(sessionId, row.worktree_path, tree);
        const evidence = this.sharedConfig.execution(scope, 'lsp', server.id, server, server.argv, {
          tree,
          owner: input,
        });
        const launch = await launchFingerprint(row.worktree_path, config.revision, server).catch(
          (error) => {
            if (error instanceof ExecutableMissing && !cancellation.aborted) {
              this.lspContext(input);
              const latest = this.sharedConfig.execution(
                scope,
                'lsp',
                server.id,
                server,
                server.argv,
                { tree, owner: input },
              );
              if (latest?.reviewRef !== evidence?.reviewRef) throw new ContentReviewRequired();
              throw new LanguageServerMissing(structuralFallback(query, text));
            }
            throw error;
          },
        );
        return CheckPlan.parse({
          purpose: 'lsp',
          query,
          commandId: server.id,
          name: server.name,
          argv: server.argv,
          timeoutMs: server.timeoutMs,
          configRevision: config.revision,
          tree,
          fingerprint: launch.fingerprint,
          ...(evidence
            ? {
                contentReview: {
                  source: evidence.source,
                  digest: evidence.digest,
                  reviewRef: evidence.reviewRef,
                },
              }
            : {}),
        });
      });
    if (cancellation.aborted)
      throw new ToolRefusal('TARGET_TERMINAL', 'language server query cancelled');
    return prepare();
  }

  async runLsp(
    input: LspExecution,
    rawPlan: CheckPlan,
    approvedFingerprint: string | null,
    cancellation: ToolCancellation,
    authorizeDispatch?: RegisteredDispatch,
  ): Promise<LspReport> {
    const plan = CheckPlan.parse(rawPlan),
      { sessionId, row, config, query, server, languageId } = this.lspContext(input);
    const now = await this.planLsp(input, cancellation);
    if (
      plan.purpose !== 'lsp' ||
      canonicalJson(plan.query) !== canonicalJson(query) ||
      plan.tree !== now.tree ||
      plan.fingerprint !== now.fingerprint ||
      plan.configRevision !== now.configRevision ||
      plan.contentReview?.reviewRef !== now.contentReview?.reviewRef
    )
      throw new ToolRefusal('REVISION_CONFLICT', 'language server target or launch changed');
    if (approvedFingerprint !== null && approvedFingerprint !== now.fingerprint)
      throw new ToolRefusal('CAPABILITY_DENIED', 'language server approval was for another launch');
    const bytes = await textBytes(row.worktree_path, safeRelative(query.path));
    const text = decodeText(bytes, true);
    if (text === null) throw new ToolRefusal('CAPABILITY_DENIED', 'LSP requires UTF-8 text');
    const proposesChanges = query.operation === 'rename' || query.operation === 'code_actions';
    if (proposesChanges)
      await this.requireLspSnapshot(row.worktree_path, plan.tree, query.path, sha256(bytes));
    const launch = await launchFingerprint(row.worktree_path, config.revision, server);
    if (launch.fingerprint !== plan.fingerprint || !this.binding(config.projectId))
      throw new ToolRefusal('REVISION_CONFLICT', 'language server launch changed');
    if (cancellation.aborted)
      throw new ToolRefusal('TARGET_TERMINAL', 'language server query cancelled');
    const scope = await this.contentScope(sessionId, row.worktree_path, plan.tree);
    const content = () =>
      this.sharedConfig.execution(scope, 'lsp', server.id, server, server.argv, {
        tree: plan.tree,
        owner: input,
      });
    const evidence = content(),
      recordId = 'lsp_' + this.sharedConfig.decisions.id();
    if (evidence)
      this.sharedConfig.decisions.record(scope, recordId, null, {
        ...evidence,
        owner: {
          runId: input.runId,
          executionId: input.executionId,
          attemptNo: input.attemptNo,
          effectId: input.effectId,
        },
        tree: plan.tree,
        commandId: server.id,
      });
    const validateTarget = () => {
      const current = this.lspContext(input);
      if (
        current.row.copy_generation !== row.copy_generation ||
        current.row.binding_id !== row.binding_id ||
        current.row.worktree_path !== row.worktree_path ||
        current.config.hash !== config.hash
      )
        throw new ToolRefusal('REVISION_CONFLICT', 'language server binding changed');
      if (content()?.reviewRef !== evidence?.reviewRef) throw new ContentReviewRequired();
    };
    const raw = await this.lsp.query(
      {
        binding: canonicalJson([
          row.binding_id,
          row.copy_generation,
          config.hash,
          config.revision,
          plan.fingerprint,
          plan.contentReview ?? null,
        ]),
        serverId: server.id,
        beforeSpawn: async () => {
          const current = await launchFingerprint(row.worktree_path, config.revision, server);
          if (current.fingerprint !== plan.fingerprint)
            throw new ToolRefusal('REVISION_CONFLICT', 'language server launch changed');
          await expectFile(row.worktree_path, safeRelative(query.path), sha256(bytes));
          validateTarget();
        },
        ...(evidence
          ? {
              started: () => this.sharedConfig.decisions.started(recordId),
            }
          : {}),
        cwd: row.worktree_path,
        argv: [launch.executable, ...server.argv.slice(1)],
        timeoutMs: server.timeoutMs,
        document: {
          uri: pathToFileURL(join(row.worktree_path, query.path)).href,
          text,
          languageId,
          version: 1,
        },
        operation: query.operation,
        ...('position' in query ? { position: query.position } : {}),
        ...(query.operation === 'symbols' && query.query ? { query: query.query } : {}),
        ...(query.operation === 'rename' ? { newName: query.newName } : {}),
        ...(query.operation === 'code_actions'
          ? { range: query.range, ...(query.only ? { only: query.only } : {}) }
          : {}),
      },
      cancellation,
      () => {
        const current = content();
        if (current?.reviewRef !== evidence?.reviewRef) throw new ContentReviewRequired();
        this.sharedConfig.decisions.admit(current, authorizeDispatch);
      },
    );
    validateTarget();
    const documentVersion = raw.documentVersion ?? 1;
    const source = { path: query.path, sha256: sha256(bytes), text };
    const readUri = async (uri: string) => {
      let path: string;
      try {
        path = safeRelative(relative(row.worktree_path, fileURLToPath(uri)).split(sep).join('/'));
      } catch {
        throw new ToolRefusal(
          'CAPABILITY_DENIED',
          'language server returned a location outside the working copy scope',
        );
      }
      const bytes = await textBytes(row.worktree_path, path),
        text = decodeText(bytes, true);
      if (text === null) throw new ToolRefusal('CAPABILITY_DENIED', 'LSP result is not UTF-8 text');
      if (proposesChanges)
        await this.requireLspSnapshot(row.worktree_path, plan.tree, path, sha256(bytes));
      return { path, text, sha256: sha256(bytes) };
    };
    let result: LspReport['result'];
    if (raw.kind === 'edits') {
      if (raw.truncated)
        throw new ToolRefusal('LIMIT_REACHED', 'incomplete LSP changes cannot be proposed');
      result = await this.lease(row.worktree_path, async () => {
        await expectFile(row.worktree_path, safeRelative(query.path), source.sha256);
        const proposals: LspProposalContent[] = [];
        let proposalBytes = 0;
        const unavailable: Extract<LspReport['result'], { kind: 'proposals' }>['unavailable'] = [];
        for (const action of raw.actions) {
          const title = redactToolText(action.title, [row.worktree_path]).slice(0, 400);
          if (action.unsupported) {
            unavailable.push({ title, reason: action.unsupported });
            continue;
          }
          const files = await stageLspEdit(
            action.edit,
            {
              uri: pathToFileURL(join(row.worktree_path, query.path)).href,
              version: documentVersion,
            },
            readUri,
          );
          if (!files.length) continue;
          proposalBytes += files.reduce(
            (sum, file) => sum + Buffer.byteLength(file.before) + Buffer.byteLength(file.after),
            0,
          );
          if (proposalBytes > 8 * 1024 * 1024)
            throw new ToolRefusal('LIMIT_REACHED', 'LSP proposal batch exceeds text limits');
          proposals.push(
            LspProposalContent.parse({
              proposalId: this.newLspProposalId(),
              sessionId,
              runId: input.runId,
              executionId: input.executionId,
              attemptNo: input.attemptNo,
              effectId: input.effectId,
              serverId: server.id,
              configRevision: config.revision,
              fingerprint: plan.fingerprint,
              tree: plan.tree,
              worktreeHash: this.worktreeHash(row),
              source: { path: query.path, sha256: source.sha256, version: documentVersion },
              title,
              files,
              createdAt: this.clock.nowIso(),
            }),
          );
        }
        if (cancellation.aborted)
          throw new ToolRefusal('TARGET_TERMINAL', 'language server query cancelled');
        if ((await this.snapshotTree(row.worktree_path)) !== plan.tree)
          throw new ToolRefusal(
            'REVISION_CONFLICT',
            'language server result is stale because the working copy changed',
          );
        if (cancellation.aborted)
          throw new ToolRefusal('TARGET_TERMINAL', 'language server query cancelled');
        this.db.transaction(() => {
          for (const proposal of proposals) this.saveLspProposal(proposal);
        })();
        return {
          kind: 'proposals' as const,
          proposals: proposals.map((proposal) => ({
            proposalId: proposal.proposalId,
            title: proposal.title,
            hash: sha256(Buffer.from(canonicalJson(proposal))),
            files: proposal.files.map(({ path, beforeHash, afterHash }) => ({
              path,
              beforeHash,
              afterHash,
            })),
          })),
          unavailable,
        };
      });
    } else result = await lspResults(raw, source, readUri, row.worktree_path);
    if (cancellation.aborted)
      throw new ToolRefusal('TARGET_TERMINAL', 'language server query cancelled');
    if ((await this.currentTree(sessionId)) !== plan.tree)
      throw new ToolRefusal(
        'REVISION_CONFLICT',
        'language server result is stale because the working copy changed',
      );
    return LspReport.parse({
      provenance: 'semantic',
      serverId: server.id,
      operation: query.operation,
      configRevision: config.revision,
      fingerprint: plan.fingerprint,
      tree: plan.tree,
      source: { path: query.path, sha256: source.sha256, version: documentVersion },
      result,
      durationMs: raw.durationMs,
      truncated: raw.truncated,
    });
  }

  private worktreeHash(row: WorktreeRow) {
    return sha256(
      Buffer.from(
        canonicalJson({
          bindingId: row.binding_id,
          path: row.worktree_path,
          createdAt: row.created_at,
          baseCommit: row.base_commit,
        }),
      ),
    );
  }

  private async requireLspSnapshot(worktree: string, tree: string, path: string, hash: string) {
    try {
      const blob = await git(worktree, ['cat-file', 'blob', `${tree}:${safeRelative(path)}`], {
        maxBuffer: MAX_TEXT + 1,
      });
      if (sha256(blob.stdout) === hash) return;
    } catch {
      // Ignored files and Git filters cannot establish the original byte precondition.
    }
    throw new ToolRefusal(
      'REVISION_CONFLICT',
      'LSP changes require identical file bytes in the fixed Git snapshot',
    );
  }

  private saveLspProposal(content: LspProposalContent) {
    const hash = sha256(Buffer.from(canonicalJson(content)));
    const summary = {
      ...content,
      hash,
      files: content.files.map(({ path, beforeHash, afterHash }) => ({
        path,
        beforeHash,
        afterHash,
      })),
    };
    const outcomes = content.files.map((file) => ({ path: file.path, state: 'pending' }));
    this.db
      .prepare(`INSERT INTO lsp_proposals (id,session_id,content_json,summary_json,content_hash,state,outcomes_json,created_at,updated_at)
      VALUES (?,?,?,?,?,'pending',?,?,?)`)
      .run(
        content.proposalId,
        content.sessionId,
        JSON.stringify(content),
        JSON.stringify(summary),
        hash,
        JSON.stringify(outcomes),
        content.createdAt,
        content.createdAt,
      );
  }

  lspProposals(sessionId: string): LspProposalSummary[] {
    const rows = this.db
      .prepare(
        'SELECT summary_json,state,outcomes_json FROM lsp_proposals WHERE session_id=? ORDER BY created_at DESC LIMIT 100',
      )
      .all(sessionId) as { summary_json: string; state: string; outcomes_json: string }[];
    return rows.map((row) =>
      LspProposalSummary.parse({
        ...JSON.parse(row.summary_json),
        state: row.state,
        outcomes: JSON.parse(row.outcomes_json),
      }),
    );
  }

  lspProposal(sessionId: string, id: string): LspProposal {
    const row = this.db
      .prepare(
        'SELECT content_json,content_hash,state,outcomes_json FROM lsp_proposals WHERE session_id=? AND id=?',
      )
      .get(sessionId, id) as
      | { content_json: string; content_hash: string; state: string; outcomes_json: string }
      | undefined;
    if (!row) throw new WorkspaceError('TARGET_NOT_FOUND', 'no such LSP proposal');
    const content = LspProposalContent.parse(JSON.parse(row.content_json));
    if (
      content.sessionId !== sessionId ||
      content.proposalId !== id ||
      sha256(Buffer.from(canonicalJson(content))) !== row.content_hash
    )
      throw new WorkspaceError('REVISION_CONFLICT', 'LSP proposal content hash changed');
    return LspProposal.parse({
      ...content,
      hash: row.content_hash,
      state: row.state,
      outcomes: JSON.parse(row.outcomes_json),
    });
  }

  private settleLspProposal(
    proposal: LspProposal,
    state: LspProposal['state'],
    outcomes = proposal.outcomes,
  ) {
    this.db
      .prepare('UPDATE lsp_proposals SET state=?,outcomes_json=?,updated_at=? WHERE id=?')
      .run(state, JSON.stringify(outcomes), this.clock.nowIso(), proposal.proposalId);
    return this.lspProposal(proposal.sessionId, proposal.proposalId);
  }

  dismissLspProposal(sessionId: string, id: string, hash: string) {
    const proposal = this.lspProposal(sessionId, id);
    if (proposal.hash !== hash)
      throw new WorkspaceError('REVISION_CONFLICT', 'LSP proposal content hash changed');
    if (proposal.state !== 'pending') return proposal;
    return this.settleLspProposal(proposal, 'dismissed');
  }

  async applyLspProposal(sessionId: string, id: string, hash: string): Promise<LspProposal> {
    const found = this.lspProposal(sessionId, id);
    if (found.hash !== hash)
      throw new WorkspaceError('REVISION_CONFLICT', 'LSP proposal content hash changed');
    const row = this.worktree(sessionId);
    if (!row) throw new WorkspaceError('TARGET_NOT_FOUND', 'the working copy is unavailable');
    return this.lease(row.worktree_path, async () => {
      const proposal = this.lspProposal(sessionId, id);
      if (proposal.state !== 'pending') return proposal;
      const settlePending = (state: 'stale' | 'applying') => {
        // Dismissal may win while filesystem preflight is awaiting IO.
        this.db
          .prepare("UPDATE lsp_proposals SET state=?,updated_at=? WHERE id=? AND state='pending'")
          .run(state, this.clock.nowIso(), id);
        return this.lspProposal(sessionId, id);
      };
      const active = () =>
        this.allowSharedDevelopment
          ? this.unsettledOwner(sessionId)
          : this.hasUnsafeWorktreeOwner(sessionId) ||
            !!this.db
              .prepare(
                "SELECT 1 FROM runs WHERE session_id=? AND status NOT IN ('succeeded','failed','cancelled','interrupted') LIMIT 1",
              )
              .get(sessionId);
      if (active())
        throw new WorkspaceError(
          'REVISION_CONFLICT',
          'finish or cancel the session Run or working copy writer before applying this proposal',
        );
      const linked = () =>
        !!this.db.prepare('SELECT 1 FROM workspace_bindings WHERE id=?').get(row.binding_id);
      if (!linked())
        throw new WorkspaceError('CAPABILITY_DENIED', 'the project folder is no longer linked');
      const currentCopy = this.worktree(sessionId);
      if (!currentCopy || this.worktreeHash(currentCopy) !== proposal.worktreeHash)
        return settlePending('stale');
      try {
        if ((await this.snapshotTree(row.worktree_path)) !== proposal.tree)
          return settlePending('stale');
        await this.requireLspSnapshot(
          row.worktree_path,
          proposal.tree,
          proposal.source.path,
          proposal.source.sha256,
        );
        await expectFile(
          row.worktree_path,
          safeRelative(proposal.source.path),
          proposal.source.sha256,
        );
        for (const file of proposal.files) {
          if (
            sha256(Buffer.from(file.before)) !== file.beforeHash ||
            sha256(Buffer.from(file.after)) !== file.afterHash
          )
            throw new Error('proposal hash changed');
          await this.requireLspSnapshot(
            row.worktree_path,
            proposal.tree,
            file.path,
            file.beforeHash,
          );
          await expectFile(row.worktree_path, safeRelative(file.path), file.beforeHash);
        }
      } catch {
        return settlePending('stale');
      }
      if (active())
        throw new WorkspaceError(
          'REVISION_CONFLICT',
          'a Run or working copy writer acquired ownership while the proposal was being checked',
        );
      const cancellation: ToolCancellation = {
        get aborted() {
          return active() || !linked();
        },
        onCancel: () => () => {},
      };
      const outcomes = proposal.outcomes.map((item) => ({ ...item }));
      const claimed = settlePending('applying');
      if (claimed.state !== 'applying') return claimed;
      for (const [index, file] of proposal.files.entries()) {
        try {
          await this.change(
            row.worktree_path,
            sessionId,
            {
              name: 'write_file',
              args: { path: file.path, text: file.after },
              runId: proposal.runId,
              executionId: proposal.executionId,
              toolCallId: proposal.proposalId,
            },
            new Map([[file.path, file.beforeHash]]),
            cancellation,
            file.beforeHash,
          );
          outcomes[index] = { path: file.path, state: 'applied' };
          this.settleLspProposal(proposal, 'applying', outcomes);
        } catch {
          const operation = this.db
            .prepare('SELECT state FROM file_operations WHERE tool_call_id=? AND path=?')
            .get(id, file.path) as { state: string } | undefined;
          const state =
            operation?.state === 'applied'
              ? 'applied'
              : operation?.state === 'planned' || operation?.state === 'uncertain'
                ? 'uncertain'
                : 'failed';
          outcomes[index] = { path: file.path, state };
          return this.settleLspProposal(
            proposal,
            outcomes.some((file) => file.state === 'applied' || file.state === 'uncertain')
              ? 'partial'
              : 'failed',
            outcomes,
          );
        }
      }
      return this.settleLspProposal(proposal, 'applied', outcomes);
    });
  }

  async planCheck(input: CheckExecution, cancellation: ToolCancellation): Promise<CheckPlan> {
    const { row, config, command, sessionId } = this.checkContext(input);
    if (cancellation.aborted) throw new ToolRefusal('TARGET_TERMINAL', 'check cancelled');
    const prepare = () =>
      this.lease(row.worktree_path, async () => {
        const tree = await this.snapshotTree(row.worktree_path, input.isolation);
        const launch = await checkLaunchFingerprint(
          row.worktree_path,
          config.revision,
          command,
          input.isolation,
        );
        const scope = await this.contentScope(sessionId, row.worktree_path, tree);
        const evidence = this.checkContent(scope, command, tree, {
          runId: input.runId,
          executionId: input.executionId,
          attemptNo: input.attemptNo,
          effectId: input.effectId,
        });
        return {
          commandId: command.id,
          name: command.name,
          argv: command.argv,
          timeoutMs: command.timeoutMs,
          configRevision: config.revision,
          tree,
          fingerprint: launch.fingerprint,
          ...(launch.preparation ? { preparation: launch.preparation } : {}),
          ...(evidence
            ? {
                contentReview: {
                  source: evidence.source,
                  digest: evidence.digest,
                  reviewRef: evidence.reviewRef,
                },
              }
            : {}),
        };
      });
    const plan = await prepare();
    if (cancellation.aborted) throw new ToolRefusal('TARGET_TERMINAL', 'check cancelled');
    return CheckPlan.parse(plan);
  }

  isolatedChecksAvailable = isolatedChecksAvailable;

  private checkRevisionCurrent(scope: ContentScope, selection: CheckExecution['selection']) {
    const current = this.sharedConfig.effectiveConfig(
      scope,
      this.projectTools.latest(scope.projectId),
    );
    if (!current || current.revision < selection.revision) return false;
    return (
      current.revision === selection.revision ||
      this.projectTools.revisionBeforeUnselectedMcpAdds(
        scope.projectId,
        current.revision,
        selection.mcpServerIds ?? [],
      ) <= selection.revision
    );
  }

  async runCheck(
    input: CheckExecution,
    rawPlan: CheckPlan,
    approvedFingerprint: string | null,
    cancellation: ToolCancellation,
    authorizeDispatch?: RegisteredDispatch,
  ): Promise<VerificationReport & { stale: boolean }> {
    const plan = CheckPlan.parse(rawPlan);
    const { sessionId, row, config, command, scope: contextScope } = this.checkContext(input);
    const now = await this.planCheck(input, cancellation);
    if (
      canonicalJson(plan.preparation ?? null) !== canonicalJson(now.preparation ?? null) ||
      plan.tree !== now.tree ||
      plan.fingerprint !== now.fingerprint ||
      plan.commandId !== now.commandId ||
      plan.configRevision !== now.configRevision ||
      plan.contentReview?.reviewRef !== now.contentReview?.reviewRef
    )
      throw new ToolRefusal('REVISION_CONFLICT', 'check target tree or launch fingerprint changed');
    if (approvedFingerprint !== null && approvedFingerprint !== now.fingerprint)
      throw new ToolRefusal('CAPABILITY_DENIED', 'check approval was for another launch');
    const owner = {
      kind: 'execution' as const,
      runId: input.runId,
      executionId: input.executionId,
      attemptNo: input.attemptNo,
      effectId: input.effectId,
    };
    const scope = await this.contentScope(sessionId, row.worktree_path, plan.tree);
    const evidence = this.checkContent(scope, command, plan.tree, owner);
    const duplicate = this.db
      .prepare(
        `SELECT 1 FROM verifications WHERE json_extract(report_json, '$.owner.runId') = ? AND json_extract(report_json, '$.owner.executionId') = ? AND json_extract(report_json, '$.owner.attemptNo') = ? AND json_extract(report_json, '$.owner.effectId') = ?`,
      )
      .get(input.runId, input.executionId, input.attemptNo, input.effectId);
    if (duplicate)
      throw new ToolRefusal('CAPABILITY_DENIED', 'This check request has already been executed.');
    const id = this.startCheck(
      sessionId,
      config.projectId,
      row.worktree_path,
      command,
      config.revision,
      plan.tree,
      plan.fingerprint,
      owner,
      {
        parentCancellation: cancellation,
        approvedFingerprint,
        isolation: input.isolation,
        observedWorkspace: input.workspaceRef ?? { kind: 'session_paddock', sessionId },
        observedGeneration: row.copy_generation,
        revalidate: () => {
          const checked = this.checkContext(input);
          if (
            checked.row.copy_generation !== row.copy_generation ||
            checked.config.revision !== plan.configRevision ||
            canonicalJson(checked.command) !== canonicalJson(command) ||
            (input.targetLease &&
              (this.ownedWorktree(input.runId, input.workspaceRef) !== input.targetLease ||
                !this.checkRevisionCurrent(contextScope, input.selection)))
          )
            throw new Error('check target or registration changed');
        },
        authorizeDispatch,
        content: { scope, owner, evidence },
      },
    );
    const report = await this.waitVerification(id);
    return {
      ...report,
      stale:
        (await this.lease(row.worktree_path, () =>
          this.snapshotTree(row.worktree_path, input.isolation),
        )) !== report.tree,
    };
  }

  private startCheck(
    sessionId: string,
    projectId: string,
    sourceDirectory: string,
    command: RegisteredCheck,
    configRevision: number,
    tree: string,
    fingerprint: string,
    owner: VerificationOwner,
    options: {
      parentCancellation?: ToolCancellation;
      approvedFingerprint?: string | null;
      isolation?: 'linux-bwrap';
      observedWorkspace?: WorkspaceRef;
      observedGeneration?: number;
      revalidate?: () => void;
      authorizeDispatch?: RegisteredDispatch;
      content: {
        scope: ContentScope;
        owner: ContentLaunchOwner;
        evidence: RegisteredExecutionRecord | null;
      };
    },
  ): string {
    const {
      parentCancellation,
      approvedFingerprint,
      isolation,
      revalidate,
      authorizeDispatch,
      content,
    } = options;
    const id = this.newVerificationId();
    this.db
      .transaction(() => {
        this.db
          .prepare(
            `INSERT INTO verifications (id, session_id, command_id, command_json, tree, exit_code, signal, timed_out, duration_ms, output_tail, state, started_at, ended_at) VALUES (?, ?, ?, ?, ?, NULL, NULL, 0, NULL, '', 'running', ?, NULL)`,
          )
          .run(id, sessionId, command.id, JSON.stringify(command), tree, this.clock.nowIso());
        if (owner.kind === 'execution' && options.observedWorkspace && options.observedGeneration)
          this.db
            .prepare('INSERT INTO result_check_targets VALUES(?,?,?,?,?)')
            .run(
              id,
              owner.runId,
              canonicalJson(options.observedWorkspace),
              options.observedGeneration,
              this.folderIdentity(sourceDirectory),
            );
        if (content?.evidence)
          this.sharedConfig.decisions.record(
            content.scope,
            id,
            'operationId' in content.owner ? content.owner.operationId : null,
            { ...content.evidence, tree, commandId: command.id, owner: content.owner },
          );
        else if (owner.kind === 'manual' && 'operationId' in content.owner)
          this.db
            .prepare(
              "INSERT INTO registered_launch_records(record_id,session_id,operation_id,scope_key,evidence_json) VALUES(?,?,?,?,'null')",
            )
            .run(id, sessionId, content.owner.operationId, content.scope.key);
      })
      .immediate();
    return this.trackCheck(
      {
        verificationId: id,
        ...(isolation ? { isolation } : {}),
        owner,
        sessionId,
        sourceDirectory,
        copyRoot: join(this.worktreeRoot, 'checks'),
        tree,
        configRevision,
        fingerprint,
        command,
        authorizeDispatch: authorizeDispatch
          ? () => this.sharedConfig.decisions.admit(content.evidence, authorizeDispatch)
          : undefined,
        onPreparationOutput: this.retainPreparationOutput(id, sessionId),
        verifyContent: () => {
          const evidence = this.checkContent(
            content.scope,
            command,
            tree,
            content.owner,
            content.scope.root,
            false,
            true,
          );
          if (
            evidence?.reviewRef !== content.evidence?.reviewRef ||
            evidence?.digest !== content.evidence?.digest
          )
            throw new ContentReviewRequired();
          if (command.preparation) this.assertPreparedRegistration(content.scope, command);
          revalidate?.();
        },
        onSpawn: content?.evidence
          ? (executable) => this.sharedConfig.decisions.started(id, executable)
          : undefined,
        beforeLaunch: async (directory) => {
          if (!this.binding(projectId)) throw new Error('the project folder is no longer linked');
          const current = await checkLaunchFingerprint(
            directory,
            configRevision,
            command,
            isolation,
          );
          if (content) {
            const actualTree = await this.snapshotTree(sourceDirectory, isolation);
            const scope = await this.contentScope(sessionId, sourceDirectory, actualTree);
            if (scope.key !== content.scope.key || (content.evidence && actualTree !== tree))
              throw new ToolRefusal('REVISION_CONFLICT', 'The registered check target changed.');
            const evidence = this.checkContent(
              scope,
              command,
              tree,
              content.owner,
              directory,
              false,
              true,
            );
            if (evidence?.reviewRef !== content.evidence?.reviewRef)
              throw new ContentReviewRequired();
          }
          if (current.fingerprint !== fingerprint) throw new Error('launch fingerprint changed');
          return current;
        },
      },
      parentCancellation,
    );
  }

  private trackCheck(input: VerificationInput, parentCancellation?: ToolCancellation) {
    const { verificationId: id, sessionId } = input;
    const controller = new AbortController();
    const cancellation = {
      get aborted() {
        return controller.signal.aborted;
      },
      onCancel(fn: () => void) {
        controller.signal.addEventListener('abort', fn);
        return () => controller.signal.removeEventListener('abort', fn);
      },
    };
    const off = parentCancellation?.onCancel(() => controller.abort()) ?? (() => {});
    if (parentCancellation?.aborted) controller.abort();
    const completion = this.verificationRunner
      .run(input, cancellation, this.writeVerification(id, sessionId))
      .finally(() => {
        off();
        this.checks.delete(id);
      });
    this.checks.set(id, { sessionId, cancel: () => controller.abort(), completion });
    void completion.catch(() => {});
    return id;
  }

  private assertPreparedRegistration(scope: ContentScope, command: RegisteredCheck) {
    const config = this.sharedConfig.effectiveConfig(
      scope,
      this.projectTools.latest(scope.projectId),
    );
    const current = config?.checks.find((check) => check.id === command.id);
    if (!current || canonicalJson(current) !== canonicalJson(command))
      throw new ToolRefusal('REVISION_CONFLICT', 'The prepared check registration changed.');
  }

  private retainPreparationOutput(id: string, sessionId: string) {
    return ({ text, truncated }: Pick<VerificationReport['output'], 'text' | 'truncated'>) => {
      if (
        this.disposing ||
        !this.db
          .prepare('SELECT 1 FROM verifications WHERE id=? AND session_id=?')
          .get(id, sessionId)
      )
        return;
      this.preparationDiagnostics.retain(sessionId, id, { text, truncated });
    };
  }

  preparationOutput(sessionId: string, id: string): PreparationOutput {
    if (
      !this.db.prepare('SELECT 1 FROM verifications WHERE id=? AND session_id=?').get(id, sessionId)
    )
      throw new WorkspaceError('TARGET_NOT_FOUND', 'This check report is unavailable.');
    return this.preparationDiagnostics.read(sessionId, id);
  }

  clearPreparationOutput(sessionId: string) {
    this.preparationDiagnostics.clear(sessionId);
  }

  private writeVerification(id: string, sessionId: string) {
    return (report: VerificationReport) => {
      const state = ['queued', 'running'].includes(report.state)
        ? 'running'
        : report.verdict === 'pass'
          ? 'passed'
          : report.verdict === 'fail'
            ? 'failed'
            : 'error';
      this.db
        .prepare(
          `UPDATE verifications SET exit_code = ?, signal = ?, timed_out = ?, duration_ms = ?, output_tail = ?, state = ?, ended_at = ?, report_json = ? WHERE id = ? AND session_id = ?`,
        )
        .run(
          report.exitCode,
          report.signal,
          report.timedOut ? 1 : 0,
          report.durationMs,
          report.output.text,
          state,
          report.endedAt,
          JSON.stringify(report),
          id,
          sessionId,
        );
    };
  }

  async automaticChecks(runId: string): Promise<AutomaticChecks | null> {
    const row = this.db
      .prepare<[string], RunEvidenceRow>('SELECT * FROM result_run_targets WHERE run_id=?')
      .get(runId);
    if (!row || row.source === 'none') return null;
    const base = this.projectTools.latest(row.project_id);
    if (row.source === 'direct')
      return base?.checks.length
        ? {
            sessionId: row.session_id,
            tree: null,
            revision: base.revision,
            commandIds: base.checks.map((check) => check.id),
          }
        : null;
    const sealed = await this.sealedRunEnd(row.session_id, runId);
    if (!sealed) return null;
    const config = await this.contentScope(row.session_id, undefined, sealed.tree).then(
      (scope) => this.sharedConfig.effectiveConfig(scope, base),
      () => base,
    );
    const copy = this.code.available ? this.copyOf(row.session_id) : null;
    const structural =
      copy &&
      copy.copyGeneration === sealed.target.copyGeneration &&
      sealed.target.bindingId === this.bindingOfSession(row.session_id)?.id
        ? {
            sessionId: row.session_id,
            runId,
            bindingId: sealed.target.bindingId,
            generation: copy.copyGeneration,
            baseTree: copy.baseTree,
            headTree: copy.pinnedHeadTree ?? sealed.tree,
          }
        : null;
    return {
      sessionId: row.session_id,
      tree: sealed.tree,
      revision: config?.revision ?? 0,
      commandIds: config?.checks.map((check) => check.id) ?? [],
      ...(structural ? { structural } : {}),
    };
  }

  async scanStructural(target: ScanTarget, signal: AbortSignal) {
    const sealed = await this.sealedRunEnd(target.sessionId, target.runId);
    const copy = this.copyOf(target.sessionId);
    if (
      !sealed ||
      !copy ||
      !this.code.available ||
      sealed.target.bindingId !== target.bindingId ||
      sealed.target.copyGeneration !== target.generation ||
      (copy.pinnedHeadTree ?? sealed.tree) !== target.headTree
    )
      return null;
    const current = () => {
      signal.throwIfAborted();
      const live = this.copyOf(target.sessionId);
      if (
        this.disposing ||
        !live ||
        live.copyGeneration !== target.generation ||
        live.worktree !== copy.worktree ||
        live.baseTree !== target.baseTree ||
        this.bindingOfSession(target.sessionId)?.id !== target.bindingId
      )
        throw new ToolRefusal('REVISION_CONFLICT', 'structural check target changed');
    };
    current();
    const pair = await scanTrees(this.code, copy.worktree, target, current, signal);
    current();
    return pair;
  }

  backgroundCheckSlots(): number {
    let starting = 0;
    for (const check of this.backgroundChecks.values()) if (!check.reserved) starting += 1;
    return backgroundProcessSlotsFree() - starting;
  }

  stopBackgroundChecks(): { id: string; completion: Promise<BackgroundCheckEnd> }[] {
    const stopped = [...this.backgroundChecks].map(([id, check]) => ({
      id,
      completion: check.completion,
      cancel: check.cancel,
    }));
    for (const check of stopped) check.cancel();
    return stopped.map(({ id, completion }) => ({ id, completion }));
  }

  async planBackgroundCheck(entry: BackgroundCheckEntry): Promise<BackgroundCheckPlan> {
    const session = this.db
      .prepare<[string], { project_id: string }>('SELECT project_id FROM work_sessions WHERE id=?')
      .get(entry.sessionId);
    const binding = session ? this.binding(session.project_id) : null;
    if (!session || !binding || !existsSync(binding.root_path)) return { skip: 'copy_unavailable' };
    const scope = await this.contentScope(entry.sessionId, undefined, entry.tree).catch(() => null);
    if (!scope || scope.projectId !== session.project_id || scope.bindingId !== binding.id)
      return { skip: 'copy_unavailable' };
    const refused = (error: unknown): BackgroundCheckPlan => ({
      skip: error instanceof ContentReviewRequired ? 'untrusted_content' : 'start_failed',
    });
    let command: RegisteredCheck;
    try {
      this.sharedConfig.reviewPin(scope);
      command = this.sharedConfig.resolveCheck(
        scope,
        this.sharedConfig.effectiveConfig(
          scope,
          this.projectTools.get(session.project_id, entry.revision),
        ),
        entry.commandId,
      );
    } catch (error) {
      return refused(error);
    }
    if (entry.baseFor) {
      const head = this.db
        .prepare<[string, string], { command_json: string }>(
          `SELECT command_json FROM verifications WHERE id=? AND session_id=?
            AND json_extract(report_json,'$.owner.kind') IS NOT 'direct_snapshot'`,
        )
        .get(entry.baseFor, entry.sessionId);
      if (!head || canonicalJson(JSON.parse(head.command_json)) !== canonicalJson(command))
        return { skip: 'untrusted_content' };
    }
    const launch = await treeLaunchFingerprint(
      binding.root_path,
      entry.tree,
      entry.revision,
      command,
    ).catch((error) =>
      error instanceof ExecutableMissing || error instanceof PreparationRuntimeUnavailable
        ? error
        : null,
    );
    if (launch instanceof ExecutableMissing || launch instanceof PreparationRuntimeUnavailable)
      return { skip: 'command_not_found', missingCommand: launch.command };
    if (!launch) return { skip: 'fingerprint_unavailable' };
    const owner = {
      operationId: entry.id + '_' + entry.attempt,
      side: entry.baseFor ? ('base' as const) : ('head' as const),
    };
    let evidence: RegisteredExecutionRecord | null;
    try {
      if (command.preparation) this.assertPreparedRegistration(scope, command);
      evidence = this.checkContent(scope, command, entry.tree, owner, scope.root, true);
    } catch (error) {
      return refused(error);
    }
    const finished = this.db
      .prepare<[string, string, string, string, number, string], { id: string }>(
        `WITH latest AS (
          SELECT id, command_id, report_json FROM verifications WHERE session_id=? AND command_id=? AND tree=?
          AND json_extract(report_json,'$.owner.kind') IS NOT 'direct_snapshot'
          AND json_extract(report_json,'$.fingerprint')=? AND (json_extract(report_json,'$.owner.base') IS NOT 1 OR ?=1)
          AND json_extract(report_json,'$.state') IN ('completed','error')
          ORDER BY started_at DESC, rowid DESC LIMIT 1
        ) SELECT id FROM latest v WHERE json_extract(report_json,'$.state')='completed' OR
            (json_extract(report_json,'$.owner.kind')='execution'
             AND EXISTS (SELECT 1 FROM runs r, json_each(r.snapshot_json,'$.checks.checkIds') c
               WHERE r.id=? AND r.id=json_extract(v.report_json,'$.owner.runId')
                 AND json_type(r.snapshot_json,'$.meetingHandoff')='object' AND c.value=v.command_id))`,
      )
      .get(
        entry.sessionId,
        command.id,
        entry.tree,
        launch.fingerprint,
        Number(Boolean(entry.baseFor)),
        entry.runId,
      );
    if (finished) return { fingerprint: launch.fingerprint, reuse: finished.id };
    return {
      fingerprint: launch.fingerprint,
      start: () =>
        this.startBackgroundCheck(entry, session.project_id, binding.root_path, command, {
          fingerprint: launch.fingerprint,
          scope,
          owner,
          evidence,
        }),
    };
  }

  private startBackgroundCheck(
    entry: BackgroundCheckEntry,
    projectId: string,
    sourceDirectory: string,
    command: RegisteredCheck,
    launch: {
      fingerprint: string;
      scope: ContentScope;
      owner: { operationId: string; side: 'base' | 'head' };
      evidence: RegisteredExecutionRecord | null;
    },
  ) {
    const { sessionId, tree, revision } = entry;
    const { fingerprint, scope, owner, evidence } = launch;
    const id = this.newVerificationId();
    this.db
      .transaction(() => {
        this.db
          .prepare(
            `INSERT INTO verifications (id, session_id, command_id, command_json, tree, exit_code, signal, timed_out, duration_ms, output_tail, state, started_at, ended_at) VALUES (?, ?, ?, ?, ?, NULL, NULL, 0, NULL, '', 'running', ?, NULL)`,
          )
          .run(id, sessionId, command.id, JSON.stringify(command), tree, this.clock.nowIso());
        if (evidence)
          this.sharedConfig.decisions.record(scope, id, owner.operationId, {
            ...evidence,
            tree,
            commandId: command.id,
            owner,
          });
      })
      .immediate();
    const controller = new AbortController();
    const cancellation = {
      get aborted() {
        return controller.signal.aborted;
      },
      onCancel(fn: () => void) {
        controller.signal.addEventListener('abort', fn);
        return () => controller.signal.removeEventListener('abort', fn);
      },
    };
    let skip: CheckQueueReason | null = null;
    let missingCommand: string | undefined;
    let copied = false;
    let started = false;
    const accepted = (launchRoot: string) => {
      try {
        if (command.preparation) this.assertPreparedRegistration(scope, command);
        const now = this.checkContent(scope, command, tree, owner, launchRoot, true, true);
        if (now?.reviewRef !== evidence?.reviewRef || now?.digest !== evidence?.digest)
          throw new ContentReviewRequired();
        return now;
      } catch (error) {
        if (error instanceof ContentReviewRequired) skip = 'untrusted_content';
        throw error;
      }
    };
    const tracked = {
      cancel: () => controller.abort(),
      reserved: false,
      completion: this.backgroundRunner
        .run(
          {
            verificationId: id,
            priority: 'background',
            owner: {
              kind: 'background',
              runId: entry.runId,
              ...(entry.baseFor ? { base: true as const } : {}),
            },
            sessionId,
            sourceDirectory,
            copyRoot: join(this.worktreeRoot, 'checks'),
            tree,
            configRevision: revision,
            fingerprint,
            command,
            verifyContent: () => {
              accepted(scope.root);
            },
            onPreparationOutput: this.retainPreparationOutput(id, sessionId),
            onReservation: (reserved) => {
              tracked.reserved = reserved;
            },
            onSpawn: (executable) => {
              started = true;
              if (evidence) this.sharedConfig.decisions.started(id, executable);
            },
            beforeLaunch: async (directory) => {
              copied = true;
              if (!this.binding(projectId))
                throw new Error('the project folder is no longer linked');
              const current = await checkLaunchFingerprint(directory, revision, command).catch(
                (error) => {
                  if (
                    error instanceof ExecutableMissing ||
                    error instanceof PreparationRuntimeUnavailable
                  ) {
                    skip = 'command_not_found';
                    missingCommand = error.command;
                  }
                  throw error;
                },
              );
              if (current.fingerprint !== fingerprint) {
                skip = 'fingerprint_unavailable';
                throw new Error('launch fingerprint changed');
              }
              accepted(directory);
              return current;
            },
          },
          cancellation,
          this.writeVerification(id, sessionId),
        )
        .then(
          (report): BackgroundCheckEnd => {
            if (report.preparation) skip = null;
            else if (report.state === 'error' && !started)
              skip ??= copied ? 'start_failed' : 'copy_unavailable';
            return { report, skip, missingCommand };
          },
          (): BackgroundCheckEnd => {
            this.db
              .prepare(
                "UPDATE verifications SET state='error', ended_at=? WHERE id=? AND state='running'",
              )
              .run(this.clock.nowIso(), id);
            return { report: null, skip: 'start_failed' };
          },
        )
        .finally(() => this.backgroundChecks.delete(id)),
    };
    this.backgroundChecks.set(id, tracked);
    return { id, completion: tracked.completion };
  }

  async waitVerification(id: string): Promise<VerificationReport> {
    const pending = this.checks.get(id);
    if (pending) return pending.completion;
    const row = this.db.prepare('SELECT report_json FROM verifications WHERE id = ?').get(id) as
      | { report_json: string | null }
      | undefined;
    if (!row?.report_json)
      throw new WorkspaceError('TARGET_NOT_FOUND', 'no such verification report');
    return VerificationReport.parse(JSON.parse(row.report_json));
  }

  cancelVerification(sessionId: string, id: string) {
    const row = this.db
      .prepare('SELECT report_json FROM verifications WHERE id = ? AND session_id = ?')
      .get(id, sessionId) as { report_json: string | null } | undefined;
    if (!row?.report_json)
      throw new WorkspaceError('TARGET_NOT_FOUND', 'no such verification report');
    const { owner } = VerificationReport.parse(JSON.parse(row.report_json));
    if (
      (owner.kind !== 'manual' && owner.kind !== 'direct_snapshot') ||
      owner.sessionId !== sessionId
    )
      throw new WorkspaceError(
        'CAPABILITY_DENIED',
        'stop the owning execution to cancel this check',
      );
    this.checks.get(id)?.cancel();
  }

  async closeIdleServers() {
    await this.lsp.closeIdle?.();
  }

  async dispose() {
    this.disposing = true;
    this.preparationDiagnostics.clear();
    this.pathEngine?.dispose();
    await this.code.close();
    await this.lsp.dispose?.();
    for (const controller of this.advancedCancels.values()) controller.abort();
    const pendingGit = [...this.liveGit.values()];
    for (const operation of pendingGit) operation.cancel();
    await Promise.allSettled(pendingGit.map((operation) => operation.done));
    await this.terminals.close();
    await this.commandRuntime.close();
    await this.taskRuntime.close();
    this.setups.dispose();
    await this.deploymentTasks.dispose();
    await Promise.allSettled([...this.pendingCommands.values()]);
    await Promise.allSettled(
      [...this.commandServices.values()].map((service) => service.completion),
    );
    const pending = [...this.checks.values()];
    for (const check of pending) check.cancel();
    await Promise.allSettled([
      ...pending.map((check) => check.completion),
      ...this.stopBackgroundChecks().map((check) => check.completion),
    ]);
    // Run termination publishes before its end checkpoint finishes. Keep the DB and
    // working directories alive until those already-owned Git operations have drained.
    await Promise.allSettled([
      ...this.pendingSnapshots.values(),
      ...this.preparingRuns.values(),
      ...this.leases.values(),
    ]);
  }

  /** Updating the desktop must wait for file checkpoints as well as owned processes. */
  hasPendingProcesses(): boolean {
    if (
      this.checks.size ||
      this.code.scanning ||
      this.pendingCommands.size ||
      this.pendingSnapshots.size ||
      this.preparingRuns.size ||
      this.leases.size ||
      this.workbenchOperations.hasPending()
    )
      return true;
    return Boolean(
      this.db
        .prepare(`SELECT 1 FROM command_operations
        WHERE state='running' OR report_json IS NULL OR
        json_extract(report_json,'$.cleanupConfirmed') != 1
        LIMIT 1`)
        .get() ||
        this.db
          .prepare(`SELECT 1 FROM verifications
        WHERE coalesce(json_extract(report_json,'$.owner.kind'),'') != 'background' AND
        (state='running' OR
        (report_json IS NOT NULL AND json_extract(report_json,'$.cleanupConfirmed') != 1))
        LIMIT 1`)
          .get(),
    );
  }

  // ── the file broker (FileTools) ─────────────────────────────────────────────

  private commandContext(input: CommandExecution) {
    if (this.disposing) throw new ToolRefusal('TARGET_TERMINAL', 'workspace is shutting down');
    const access = this.runAccess.get(input.runId);
    const keyOf = (path: string) => {
      try {
        return accessKey(path);
      } catch {
        return null;
      }
    };
    const found = this.worktreeOfRun(input.runId, input.workspaceRef);
    if (found) {
      // The run's writer must be for this copy: a copy made after the run started, or made
      // again since, has no lease of this run's.
      if (
        !access ||
        access.writer !== 1 ||
        access.state !== 'active' ||
        access.session_id !== found.sessionId ||
        access.copy_generation !== found.row.copy_generation ||
        access.worktree_key !== keyOf(found.row.worktree_path)
      )
        throw new ToolRefusal(
          'CAPABILITY_DENIED',
          'commands require an active working copy writer',
        );
      const binding = this.db
        .prepare('SELECT * FROM workspace_bindings WHERE id=?')
        .get(found.row.binding_id) as BindingRow | undefined;
      if (!binding)
        throw new ToolRefusal('CAPABILITY_DENIED', 'the project folder is no longer linked');
      return {
        ...found,
        binding,
        gitSnapshot: true,
        folderKey: null,
        shared: this.allowSharedDevelopment,
      };
    }
    const sessionId = this.sessionOfRun(input.runId);
    const binding = sessionId ? this.bindingOfSession(sessionId) : null;
    if (!sessionId || !binding || this.sessionFiles(sessionId).mode !== 'direct')
      throw new ToolRefusal('CAPABILITY_DENIED', 'link a folder before running commands');
    // Only a run admitted in direct mode, in this same linked folder, runs commands here.
    const started = this.directRuns.get(input.runId);
    const folderKey = keyOf(binding.root_path);
    if (
      access ||
      !started ||
      started.sessionId !== sessionId ||
      started.bindingId !== binding.id ||
      started.key !== folderKey
    )
      throw new ToolRefusal(
        'CAPABILITY_DENIED',
        'the linked folder changed since this run started',
      );
    return {
      row: { session_id: sessionId, worktree_path: binding.root_path } as WorktreeRow,
      sessionId,
      binding,
      gitSnapshot: false,
      folderKey,
      shared: false,
    };
  }

  /**
   * A direct command refuses rather than queues when the linked folder is held: by another
   * command, a person's task, or, unless the host shares, a command whose end was never confirmed.
   */
  private assertFolderFree(key: string, unconfirmedHolds = !this.allowSharedDevelopment) {
    const held = this.workspaceAccess.writerAt(key, unconfirmedHolds);
    if (!held) return;
    throw new ToolRefusal(
      'RUN_ALREADY_ACTIVE',
      held.state === 'uncertain'
        ? 'an earlier command in the linked folder has not confirmed it ended; the folder stays protected'
        : 'another command or task is running in the linked folder; run this one after it ends',
    );
  }

  /** Caller holds the existing worktree mutex; this does not create a second launch path. */
  private async commandPlanAt(input: CommandExecution) {
    const { row, sessionId, binding, shared, folderKey } = this.commandContext(input);
    const request = RunCommandArgs.parse(input.request);
    if (request.gitArgs) {
      if (
        input.externalTerminal ||
        request.shellId ||
        request.mode === 'service' ||
        request.requiredSecretEnvVars ||
        request.renewSecretEnvVars
      )
        throw new ToolRefusal(
          'CAPABILITY_DENIED',
          'A Git login requires one direct foreground command without secrets',
        );
      assertGitLoginCommand(request.command, request.gitArgs);
    }
    if (request.requiredSecretEnvVars) {
      if (
        request.requiredSecretEnvVars.some((name) =>
          ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN'].includes(
            name,
          ),
        ) &&
        /(?:^|[\s;&|/\\])(?:git|gh)(?:\.exe)?(?:\s|$)/i.test(request.command)
      )
        throw new ToolRefusal(
          'CAPABILITY_DENIED',
          'Use the existing login with command "git" or "gh" and gitArgs, one command per approval. Do not request a token.',
        );
      const allowed = this.projectTools.latest(binding.project_id)?.allowedSecretEnvVars;
      if (allowed && request.requiredSecretEnvVars.some((slot) => !allowed.includes(slot)))
        throw new ToolRefusal('CAPABILITY_DENIED', 'Secret slot is not allowed by this project');
    }
    const cwd = request.cwd && request.cwd !== '.' ? safeRelative(request.cwd) : '.';
    const root = await realpath(row.worktree_path);
    if (cwd !== '.') await assertPlainPath(root, cwd);
    const directory = await realpath(join(root, cwd));
    if (!(await stat(directory)).isDirectory() || relative(root, directory).startsWith('..'))
      throw new ToolRefusal('CAPABILITY_DENIED', 'command directory is outside the working copy');
    const info = await stat(root);
    const terminal = input.externalTerminal;
    const environment = request.gitArgs
      ? gitLoginEnvironment()
      : commandEnvironment('[command-home]');
    const shell = request.gitArgs
      ? {
          shellId: 'direct' as const,
          executable: await executablePath(request.command, directory, environment),
          args: request.gitArgs,
        }
      : terminal
        ? {
            shellId: 'direct' as const,
            executable: await executablePath(terminal.command, directory, {
              ...environment,
              ...terminal.env,
            }),
            args: terminal.args,
          }
        : await resolveShellCommand(request.command, request.shellId);
    const hash = (value: unknown) => sha256(Buffer.from(canonicalJson(value)));
    const operationId = commandOperationId(input);
    const launch = {
      ...(request.requiredSecretEnvVars
        ? {
            requiredSecretEnvVars: request.requiredSecretEnvVars,
          }
        : {}),
      hostId: 'local',
      sessionId,
      workspaceBindingId: binding.id,
      worktreeId: `worktree_${sessionId}`,
      rootIdentity: hash({ root, dev: info.dev, ino: info.ino, birthtimeMs: info.birthtimeMs }),
      shellId: shell.shellId,
      ...(terminal
        ? {}
        : {
            command: request.gitArgs
              ? gitCommandLine(request.command, request.gitArgs)
              : request.command,
          }),
      executable: shell.executable,
      argv: shell.args,
      cwd,
      environmentHash: hash(terminal ? { ...environment, ...terminal.env } : environment),
      timeoutMs: request.timeoutMs ?? 120000,
      mode: request.mode ?? 'foreground',
    };
    // A shared copy is compared at launch without its tree: a person's save between the plan and
    // the launch does not fail the command (workbench.md 공유 개발 모드).
    let directTree: string | undefined;
    let unavailable: CommandPlan['restorePointUnavailable'];
    if (folderKey) {
      const first = this.db
        .prepare<[string, string, string], { reason: CommandPlan['restorePointUnavailable'] }>(`
        SELECT json_extract(plan_json,'$.restorePointUnavailable') AS reason FROM command_operations
        WHERE session_id=? AND run_id=? AND json_extract(owner_json,'$.directCheckpointId')=?
          AND (json_extract(plan_json,'$.restorePointUnavailable') IS NULL OR COALESCE(json_extract(owner_json,'$.directChanges'),'null')!='[]')
          ORDER BY rowid LIMIT 1`)
        .get(sessionId, input.runId, this.directPointId(input));
      unavailable = first?.reason;
      if (!unavailable) {
        const captured = await this.directStore(sessionId).capture(
          root,
          binding.is_git === 1,
          boundedFile,
        );
        unavailable = captured.unavailable;
        directTree = captured.tree;
      }
    }
    const plan = {
      ...(unavailable ? { restorePointUnavailable: unavailable } : {}),
      ...launch,
      workspaceRef: input.workspaceRef ?? { kind: 'session_paddock' as const, sessionId },
      copyGeneration: row.copy_generation ?? 0,
      operationId,
      ...(shared
        ? {}
        : {
            tree: directTree ?? (await this.commandTree(root, !folderKey)),
          }),
    };
    const executableHash = sha256(await readFile(shell.executable));
    return {
      command: shell,
      loginEnvironment: request.gitArgs ? (environment as Record<string, string>) : undefined,
      plan: CommandPlan.parse({
        ...plan,
        workspaceKind: folderKey ? 'project_folder' : 'worktree',
        launchFingerprint: hash({
          ...launch,
          executableHash,
          request,
        }),
        fingerprint: hash({ ...plan, executableHash }),
      }),
    };
  }

  private directPointId(input: Pick<CommandExecution, 'runId' | 'requestBoundary'>) {
    return (
      'checkpoint_' +
      sha256(
        Buffer.from(canonicalJson([input.runId, input.requestBoundary?.modelCallId ?? null])),
      ).slice(0, 32)
    );
  }

  async planCommand(input: CommandExecution, cancellation: ToolCancellation): Promise<CommandPlan> {
    if (cancellation.aborted) throw new ToolRefusal('TARGET_TERMINAL', 'command cancelled');
    const { row, folderKey } = this.commandContext(input);
    if (folderKey) this.assertFolderFree(folderKey);
    return this.lease(row.worktree_path, async () => {
      if (folderKey) this.assertFolderFree(folderKey);
      const { plan } = await this.commandPlanAt(input);
      if (cancellation.aborted) throw new ToolRefusal('TARGET_TERMINAL', 'command cancelled');
      return plan;
    });
  }

  resolvePreviewService(runId: string, id: string): PreviewServiceRegistration {
    const found = this.worktreeOfRun(runId);
    const project = found && this.bindingOfSession(found.sessionId);
    if (!project || !this.ownedWorktree(runId))
      throw new ToolRefusal('CAPABILITY_DENIED', 'preview service requires an owned working copy');
    const config = this.projectTools.latest(project.project_id);
    const registration = config?.previewServices?.find((item) => item.id === id);
    if (!config || !registration)
      throw new ToolRefusal('TARGET_NOT_FOUND', 'preview service is not registered');
    const { id: serviceId, ...request } = registration;
    return {
      id: serviceId,
      configRevision: config.revision,
      request: { ...request, mode: 'service' },
    };
  }

  private async prepareRegisteredPreview(
    input: CommandExecution,
    plan: CommandPlan,
    registration: PreviewServiceRegistration,
    root: string,
    cancellation: ToolCancellation,
  ) {
    const { mode: _mode, ...request } = registration.request;
    const definition = { id: registration.id, ...request };
    return (async () => {
      const tree = await this.snapshotTree(root);
      const scope = await this.contentScope(plan.sessionId, root, tree);
      const current = () => {
        if (
          canonicalJson(this.resolvePreviewService(input.runId, registration.id)) !==
          canonicalJson(registration)
        )
          throw new ToolRefusal('REVISION_CONFLICT', 'Registered service changed before launch');
        return this.sharedConfig.execution(
          scope,
          'service',
          definition.id,
          definition,
          request.command,
          {
            owner: input,
            tree,
            cwd: request.cwd,
          },
        );
      };
      const reviewed = current();
      return () => {
        const evidence = current();
        if (evidence?.reviewRef !== reviewed?.reviewRef) throw new ContentReviewRequired();
        if (evidence)
          this.sharedConfig.decisions.record(scope, plan.operationId, plan.operationId, {
            ...evidence,
            tree,
            commandId: definition.id,
            owner: input,
          });
        return evidence;
      };
    })();
  }

  runPreviewService(
    input: CommandExecution,
    plan: CommandPlan,
    registration: PreviewServiceRegistration,
    approvedFingerprint: string | null,
    cancellation: ToolCancellation,
    authorizeDispatch?: RegisteredDispatch,
  ) {
    return this.launchCommand(
      input,
      plan,
      approvedFingerprint,
      cancellation,
      registration,
      undefined,
      authorizeDispatch,
    );
  }

  runCommand(
    input: CommandExecution,
    plan: CommandPlan,
    approvedFingerprint: string | null,
    cancellation: ToolCancellation,
    secret?: OneShotCommandEnvironment,
    authorizeDispatch?: () => void,
  ) {
    return this.launchCommand(
      input,
      plan,
      approvedFingerprint,
      cancellation,
      undefined,
      secret,
      authorizeDispatch,
    );
  }

  async startExternalTerminal(
    input: ExternalTerminalExecution,
    cancellation: ToolCancellation,
    authorizeDispatch: (plan: CommandPlan) => void,
  ): Promise<ExternalTerminalHandle> {
    const externalTerminal = ExternalTerminalRequest.parse(input.request);
    const command: CommandExecution = {
      ...input,
      externalTerminal,
      request: { command: externalTerminal.command, cwd: externalTerminal.cwd },
    };
    const plan = await this.planCommand(command, cancellation);
    const initial = await this.runCommand(
      command,
      plan,
      plan.fingerprint,
      cancellation,
      undefined,
      () => authorizeDispatch(plan),
    );
    const { operationId, sessionId } = plan;
    const completed = this.commandServices.get(operationId)?.completion ?? Promise.resolve(initial);
    const exit = (report: CommandReport): ExternalTerminalExit => ({
      exitCode: report.exitCode,
      signal: report.signal ?? null,
    });
    return {
      output: () => {
        const report = this.commandReport(sessionId, operationId);
        const output = this.commandRuntime.outputSnapshot(operationId) ?? report.output;
        return {
          output: output?.text ?? '',
          truncated: output?.truncated ?? false,
          ...(report.state !== 'running' ? { exitStatus: exit(report) } : {}),
        };
      },
      waitForExit: () => completed.then(exit),
      kill: async () => {
        await this.stopCommand(sessionId, operationId);
      },
    };
  }

  private launchCommand(
    input: CommandExecution,
    rawPlan: CommandPlan,
    approvedFingerprint: string | null,
    cancellation: ToolCancellation,
    registration?: PreviewServiceRegistration,
    secret?: OneShotCommandEnvironment,
    authorizeDispatch?: RegisteredDispatch,
  ): Promise<CommandReport> {
    const plan = CommandPlan.parse(rawPlan);
    const terminal = input.externalTerminal;
    if (
      Boolean(input.request.requiredSecretEnvVars) !== Boolean(secret) ||
      (secret && !plan.requiredSecretEnvVars)
    )
      return Promise.reject(
        new ToolRefusal('CAPABILITY_DENIED', 'Secret command requires its host values'),
      );
    const validatePlan = async () => {
      const current = await this.commandPlanAt(input).catch((error: unknown) => {
        if (secret) throw new ToolRefusal('REVISION_CONFLICT', 'Secret command target changed');
        throw error;
      });
      if (canonicalJson(current.plan) !== canonicalJson(plan))
        throw new ToolRefusal('REVISION_CONFLICT', 'command target or launch identity changed');
      return current;
    };
    const requestHash = sha256(
      Buffer.from(canonicalJson(registration ? { input, registration } : input)),
    );
    const saved = this.db
      .prepare('SELECT request_hash FROM command_operations WHERE id=?')
      .get(plan.operationId) as { request_hash: string } | undefined;
    if (saved && saved.request_hash !== requestHash)
      return Promise.reject(
        new ToolRefusal('REVISION_CONFLICT', 'command effect identity changed'),
      );
    const existing = this.pendingCommands.get(plan.operationId);
    if (existing) {
      if (this.pendingCommandHashes.get(plan.operationId) !== requestHash)
        return Promise.reject(
          new ToolRefusal('REVISION_CONFLICT', 'command effect identity changed'),
        );
      return existing;
    }
    if (saved) return Promise.resolve(this.commandReport(plan.sessionId, plan.operationId));
    const { row, sessionId, gitSnapshot, folderKey } = this.commandContext(input);
    if (folderKey) this.assertFolderFree(folderKey);
    const epoch = this.commandEpochs.get(input.runId) ?? 0;
    // Direct mode: this command, not its run, holds the linked folder's single writer.
    const folderOwner = folderKey ? { kind: 'run' as const, id: plan.operationId } : null;
    const releaseFolder = (confirmed: boolean) => {
      // Releasing only moves an active reservation, so an uncertain one stays protected.
      if (folderOwner) this.workspaceAccess.release(folderOwner, confirmed);
    };
    const completion = this.lease(row.worktree_path, async () => {
      if (folderKey) this.assertFolderFree(folderKey);
      const beforeTree = plan.tree ?? (await this.commandTree(row.worktree_path, gitSnapshot));
      const { command, loginEnvironment } = await validatePlan();
      if (
        registration &&
        (canonicalJson(registration) !==
          canonicalJson(this.resolvePreviewService(input.runId, registration.id)) ||
          canonicalJson(input.request) !== canonicalJson(registration.request))
      )
        throw new ToolRefusal('REVISION_CONFLICT', 'registered service launch changed');
      if (approvedFingerprint !== plan.fingerprint) {
        const run = this.db
          .prepare('SELECT snapshot_json FROM runs WHERE id=?')
          .get(input.runId) as { snapshot_json: string };
        const mode = JSON.parse(run.snapshot_json).permissionMode;
        if (
          approvedFingerprint !== null ||
          loginEnvironment ||
          !(mode === 'auto' || (registration && mode === 'accept_checks'))
        )
          throw new ToolRefusal('CAPABILITY_DENIED', 'command requires exact launch approval');
      }
      if (
        cancellation.aborted ||
        this.disposing ||
        epoch !== (this.commandEpochs.get(input.runId) ?? 0)
      )
        throw new ToolRefusal('TARGET_TERMINAL', 'command cancelled');
      if (folderKey && folderOwner) {
        this.assertFolderFree(folderKey);
        this.workspaceAccess.acquire(folderOwner, sessionId, row.worktree_path, true, 1);
        this.markOwnerUnconfirmed(input.runId, sessionId, folderKey);
      }
      const directId = folderKey ? this.directPointId(input) : undefined;
      let admitted = false;
      try {
        if (directId && !plan.restorePointUnavailable) {
          const previous = this.db
            .prepare('SELECT state,manifest_json FROM file_checkpoints WHERE id=?')
            .get(directId) as { state: string; manifest_json: string } | undefined;
          if (previous) {
            const point = JSON.parse(previous.manifest_json) as CheckpointManifest;
            if (previous.state !== 'ready' || point.direct?.rootIdentity !== plan.rootIdentity)
              throw new ToolRefusal('REVISION_CONFLICT', 'request restore point changed');
          } else {
            try {
              await this.checkpointAt(row, {
                checkpointId: directId,
                label: 'Before request',
                kind: input.requestBoundary ? 'before_request' : 'before_run',
                target: 'original',
                runId: input.runId,
                tree: beforeTree,
                pinned: false,
                direct: {
                  bindingId: plan.workspaceBindingId,
                  rootIdentity: plan.rootIdentity,
                  ...(input.requestBoundary ? { request: input.requestBoundary } : {}),
                },
              });
            } catch (error) {
              if (error instanceof ToolRefusal || error instanceof WorkspaceError) throw error;
              throw new ToolRefusal(
                'STORAGE_UNAVAILABLE',
                'request checkpoint could not be recorded',
              );
            }
          }
        }
        this.db
          .prepare(`INSERT INTO command_operations
          (id,session_id,run_id,request_hash,owner_json,plan_json,state,report_json,before_tree,after_tree,created_at,updated_at)
          VALUES(?,?,?,?,?,?,'running',NULL,?,NULL,?,?)`)
          .run(
            plan.operationId,
            sessionId,
            input.runId,
            requestHash,
            canonicalJson({
              ...(directId ? { directCheckpointId: directId } : {}),
              hostId: plan.hostId,
              sessionId,
              runId: input.runId,
              executionId: input.executionId,
              attemptNo: input.attemptNo,
              effectId: input.effectId,
            }),
            canonicalJson(plan),
            beforeTree,
            this.clock.nowIso(),
            this.clock.nowIso(),
          );
        let launchEvidence: RegisteredExecutionRecord | null = null;
        let lease: ReturnType<CommandRuntime['startService']>;
        try {
          lease = this.commandRuntime.startService(
            {
              operationId: plan.operationId,
              owner: {
                hostId: plan.hostId,
                sessionId,
                runId: input.runId,
                executionId: input.executionId,
                attemptNo: input.attemptNo,
                effectId: input.effectId,
              },
              directory: join(row.worktree_path, plan.cwd),
              command: {
                executable: command.executable,
                args: command.args,
                ...(plan.shellId !== 'direct' ? { shellId: plan.shellId } : {}),
              },
              timeoutMs: plan.timeoutMs,
              ...(loginEnvironment ? { ownEnvironment: true, environment: loginEnvironment } : {}),
              ...(terminal
                ? {
                    environment: terminal.env,
                    secrets: Object.values(terminal.env),
                  }
                : {}),
            },
            cancellation,
            gitSnapshot && !secret && !terminal
              ? () => {
                  const rank = this.db
                    .prepare(`SELECT count(*) AS n FROM runs older JOIN runs current ON current.id=?
                WHERE older.session_id=current.session_id AND COALESCE(json_extract(older.snapshot_json,'$.aside'),0)=0
                AND (older.started_at,older.rowid)<=(current.started_at,current.rowid)`)
                    .get(input.runId) as { n: number };
                  return this.previewCandidates.observe(sessionId, {
                    ownerKind: 'command',
                    ownerId: plan.operationId,
                    ownerLabel: `Run #${rank.n}`,
                    copyGeneration: row.copy_generation,
                  });
                }
              : undefined,
            secret
              ? {
                  ...secret,
                  revalidate: async () => {
                    await validatePlan();
                    if (
                      cancellation.aborted ||
                      this.disposing ||
                      epoch !== (this.commandEpochs.get(input.runId) ?? 0)
                    )
                      throw new ToolRefusal('REVISION_CONFLICT', 'Secret command cancelled');
                  },
                }
              : undefined,
            folderKey
              ? () => {
                  this.commandContext(input);
                  if (this.disposing || epoch !== (this.commandEpochs.get(input.runId) ?? 0))
                    throw new ToolRefusal('TARGET_TERMINAL', 'command cancelled');
                  authorizeDispatch?.();
                  admitted = true;
                }
              : registration
                ? () => this.sharedConfig.decisions.admit(launchEvidence, authorizeDispatch)
                : authorizeDispatch,
            registration
              ? async () => {
                  const verify = await this.prepareRegisteredPreview(
                    input,
                    plan,
                    registration,
                    row.worktree_path,
                    cancellation,
                  );
                  return () => {
                    launchEvidence = verify();
                  };
                }
              : undefined,
          );
        } catch (error) {
          if (!(error instanceof CommandCapacityError)) throw error;
          const report = CommandReport.parse({
            operationId: plan.operationId,
            state: 'failed',
            exitCode: null,
            ...(secret ? {} : { signal: null, timedOut: false }),
            cleanupConfirmed: true,
            ...(secret
              ? {}
              : {
                  output: {
                    text: error.message,
                    bytes: Buffer.byteLength(error.message),
                    hash: sha256(Buffer.from(error.message)),
                    truncated: false,
                  },
                }),
          });
          this.db
            .prepare(
              `UPDATE command_operations SET state=?,report_json=?,after_tree=?,updated_at=?,
                owner_json=CASE WHEN ? THEN json_set(owner_json,'$.directChanges',json('[]')) ELSE owner_json END WHERE id=?`,
            )
            .run(
              report.state,
              canonicalJson(report),
              beforeTree,
              this.clock.nowIso(),
              Number(Boolean(directId)),
              plan.operationId,
            );
          releaseFolder(true);
          if (authorizeDispatch)
            throw new ToolExecutionError('tool_capacity', 'RESOURCE_CAPACITY', error.message);
          return report;
        }
        const finish = async (report: CommandReport) => {
          let after: string | null = null;
          let directChanges: DirectCommandChanges = null;
          try {
            if (report.cleanupConfirmed) {
              if (gitSnapshot) {
                after = await this.snapshotTree(row.worktree_path);
                await this.pin(row.worktree_path, `refs/corral/${sessionId}/latest`, after);
              } else if (!(await lease.started)) {
                after = beforeTree;
                directChanges = [];
              } else if (!plan.restorePointUnavailable) {
                const store = this.directStore(sessionId);
                after =
                  (
                    await store.capture(
                      row.worktree_path,
                      this.bindingOfSession(sessionId)?.is_git === 1,
                      boundedFile,
                    )
                  ).tree ?? null;
                if (after) directChanges = await store.changes(beforeTree, after);
              }
            }
          } catch {
            report = { ...report, state: 'uncertain' };
          }
          if (!folderOwner && !report.cleanupConfirmed) this.runAccess.release(input.runId, false);
          this.db
            .prepare(
              `UPDATE command_operations SET state=?,report_json=?,after_tree=?,updated_at=?,
                owner_json=CASE WHEN ? THEN json_set(owner_json,'$.directChanges',json(?)) ELSE owner_json END WHERE id=?`,
            )
            .run(
              report.state,
              canonicalJson(report),
              after,
              this.clock.nowIso(),
              Number(Boolean(directId)),
              canonicalJson(directChanges),
              plan.operationId,
            );
          releaseFolder(report.cleanupConfirmed);
          return CommandReport.parse(report);
        };
        const settled = (lock: boolean) => {
          const save = (report: CommandReport) =>
            lock ? this.lease(row.worktree_path, () => finish(report)) : finish(report);
          return lease.completion.then(
            async ({ startFailure, ...report }) => {
              const recorded = await save(report);
              if (startFailure === 'capacity' && authorizeDispatch)
                throw new ToolRefusal(
                  'RESOURCE_CAPACITY',
                  'No process started because host process capacity was reached',
                );
              return recorded;
            },
            async (error) => {
              if (error instanceof ToolRefusal)
                await save({
                  operationId: plan.operationId,
                  state: 'failed',
                  exitCode: null,
                  cleanupConfirmed: true,
                });
              throw error;
            },
          );
        };
        if (plan.mode === 'service' || terminal) {
          // Keep the durable writer reservation, but free the per-operation mutex so the same
          // run can edit and rebuild while its development server is alive. In direct mode the
          // service's own reservation keeps other commands out of the folder until it stops.
          if (secret) await lease.started;
          const completion = settled(true);
          this.commandServices.set(plan.operationId, {
            runId: input.runId,
            started: registration
              ? lease.started.then((started) => {
                  if (started && launchEvidence)
                    this.sharedConfig.decisions.started(plan.operationId);
                  return started;
                })
              : lease.started,
            completion,
          });
          void completion.catch((error) => {
            if (error instanceof ToolRefusal) return;
            if (folderOwner) releaseFolder(false);
            else this.runAccess.release(input.runId, false);
          });
          return CommandReport.parse({
            operationId: plan.operationId,
            state: 'running',
            exitCode: null,
            cleanupConfirmed: false,
            ...(secret
              ? {}
              : {
                  signal: null,
                  timedOut: false,
                  output: { text: '', bytes: 0, hash: sha256(Buffer.alloc(0)), truncated: false },
                }),
          });
        }
        return await settled(false);
      } catch (error) {
        // Whatever failed after the reservation, the command's end is not confirmed.
        releaseFolder(!admitted);
        throw error;
      }
    }).then(async (report) => {
      const service = this.commandServices.get(plan.operationId);
      if (report.state === 'running' && service && !(await service.started))
        return service.completion;
      return report;
    });
    this.pendingCommands.set(plan.operationId, completion);
    this.pendingCommandRuns.set(plan.operationId, input.runId);
    this.pendingCommandHashes.set(plan.operationId, requestHash);
    void completion
      .finally(() => {
        this.pendingCommands.delete(plan.operationId);
        this.pendingCommandHashes.delete(plan.operationId);
        this.pendingCommandRuns.delete(plan.operationId);
      })
      .catch(() => {});
    return completion;
  }

  listCommandShells() {
    return listShells().then((shells) => shells.map(({ id, label }) => ({ id, label })));
  }

  async runCommands(runId: string): Promise<EvidenceCommand[]> {
    const sessionId = this.sessionOfRun(runId);
    if (!sessionId) return [];
    return evidenceCommands(this.db, sessionId, runId, (before, after) =>
      this.commandChangedFiles(sessionId, before, after),
    );
  }

  commandEdited(operationId: string) {
    return !!this.db
      .prepare('SELECT 1 FROM command_operations WHERE id=? AND before_tree<>after_tree')
      .get(operationId);
  }

  private async commandChangedFiles(sessionId: string, before: string, after: string) {
    const root = this.worktree(sessionId)?.worktree_path;
    if (!root || !existsSync(join(root, '.git'))) return null;
    if (after === before) return 0;
    const key = `${sessionId}:${before}:${after}`;
    const known = this.commandChanges.get(key);
    if (known !== undefined) return known;
    const count = (await this.changedPaths(root, before, after).catch(() => null))?.length;
    if (count === undefined) return null;
    if (this.commandChanges.size >= 1000) this.commandChanges.clear();
    this.commandChanges.set(key, count);
    return count;
  }

  listCommands(sessionId: string) {
    return this.db
      .prepare(`SELECT id,run_id,plan_json,state,before_tree,after_tree,created_at,updated_at
      FROM command_operations WHERE session_id=? ORDER BY created_at DESC LIMIT 100`)
      .all(sessionId)
      .map((raw) => {
        const row = raw as {
          id: string;
          run_id: string;
          plan_json: string;
          state: string;
          before_tree: string;
          after_tree: string | null;
          created_at: string;
          updated_at: string;
        };
        // Only what the list shows: a plan recorded before a field was added still lists.
        const plan = CommandPlan.pick({ shellId: true, cwd: true, mode: true, command: true })
          .loose()
          .parse(JSON.parse(row.plan_json));
        const { plan_json: _private, ...publicRow } = row;
        return {
          ...publicRow,
          shellId: plan.shellId,
          cwd: plan.cwd,
          mode: plan.mode,
          command: plan.command ?? null,
        };
      });
  }

  commandReport(sessionId: string, operationId: string): CommandReport {
    const row = this.db
      .prepare(
        "SELECT state,report_json,json_type(plan_json,'$.requiredSecretEnvVars') IS NOT NULL AS secret FROM command_operations WHERE id=? AND session_id=?",
      )
      .get(operationId, sessionId) as
      | { state: string; report_json: string | null; secret: number }
      | undefined;
    if (!row) throw new WorkspaceError('TARGET_NOT_FOUND', 'command operation is unavailable');
    if (row.report_json) return CommandReport.parse(JSON.parse(row.report_json));
    return CommandReport.parse({
      operationId,
      state: row.state === 'running' ? 'running' : 'uncertain',
      exitCode: null,
      cleanupConfirmed: false,
      ...(row.secret
        ? {}
        : {
            signal: null,
            timedOut: false,
            output: {
              text:
                row.state === 'running'
                  ? ''
                  : '[The host stopped before this command was confirmed. It was not replayed.]',
              bytes: 0,
              hash: sha256(Buffer.alloc(0)),
              truncated: false,
            },
          }),
    });
  }

  readCommandOutput(sessionId: string, operationId: string, offset = 0) {
    const row = this.db
      .prepare('SELECT id FROM command_operations WHERE id=? AND session_id=?')
      .get(operationId, sessionId);
    if (!row) throw new WorkspaceError('TARGET_NOT_FOUND', 'command operation is unavailable');
    const live = this.commandRuntime.read(operationId, offset);
    if (live) return live;
    const report = this.commandReport(sessionId, operationId);
    if (!Number.isSafeInteger(offset) || offset < 0)
      throw new WorkspaceError('SCHEMA_INVALID', 'invalid offset');
    if (!report.output) return { text: '', nextOffset: 0, truncated: false };
    const text = report.output.text.slice(offset, offset + 8192);
    return {
      text,
      nextOffset: offset + text.length,
      bytes: report.output.bytes,
      truncated: report.output.truncated,
    };
  }

  async stopCommand(sessionId: string, operationId: string) {
    const row = this.db
      .prepare('SELECT id FROM command_operations WHERE id=? AND session_id=?')
      .get(operationId, sessionId);
    if (!row) throw new WorkspaceError('TARGET_NOT_FOUND', 'command operation is unavailable');
    await this.commandRuntime.stop(operationId);
    await this.pendingCommands.get(operationId);
    await this.commandServices.get(operationId)?.completion;
    return this.commandReport(sessionId, operationId);
  }

  async stopRunServices(runId: string): Promise<void> {
    this.commandEpochs.set(runId, (this.commandEpochs.get(runId) ?? 0) + 1);
    // Include commands whose native helper is still starting. A completed report is
    // retained for repeat stop requests and late lifecycle callbacks.
    const owned = this.db
      .prepare(
        "SELECT id FROM command_operations WHERE run_id=? AND state IN ('running','uncertain')",
      )
      .all(runId) as { id: string }[];
    for (const row of owned) await this.commandRuntime.stop(row.id);
    for (const row of owned) {
      await this.pendingCommands.get(row.id);
      await this.commandServices.get(row.id)?.completion;
    }
    await Promise.allSettled(
      [...this.pendingCommandRuns]
        .filter(([, owner]) => owner === runId)
        .map(([operationId]) => this.pendingCommands.get(operationId)),
    );
    const unfinished = this.db
      .prepare(
        "SELECT 1 FROM command_operations WHERE run_id=? AND (state='running' OR report_json IS NULL OR json_extract(report_json,'$.cleanupConfirmed')!=1) LIMIT 1",
      )
      .get(runId);
    if (unfinished) {
      this.runAccess.release(runId, false);
      // A direct command's own folder reservation stays protected as well.
      for (const row of this.db
        .prepare(
          "SELECT id FROM command_operations WHERE run_id=? AND (state='running' OR report_json IS NULL OR json_extract(report_json,'$.cleanupConfirmed')!=1)",
        )
        .all(runId) as { id: string }[])
        this.workspaceAccess.release({ kind: 'run', id: row.id }, false);
      throw new ToolTerminationUnconfirmed();
    }
  }

  attestCommandConnection(
    sessionId: string,
    operationId: string,
    port: number,
    peerPort: number,
    kind?: PortCandidate['ownerKind'],
  ) {
    if (kind === 'terminal')
      return this.terminals.attestConnection(sessionId, operationId, port, peerPort);
    const row = this.db
      .prepare("SELECT id FROM command_operations WHERE id=? AND session_id=? AND state='running'")
      .get(operationId, sessionId);
    if (kind !== 'task' && row)
      return this.commandRuntime.attestConnection(operationId, port, peerPort);
    return kind !== 'command' && this.userTaskRunning(sessionId, operationId)
      ? this.taskRuntime.attestConnection(operationId, port, peerPort)
      : Promise.resolve(false);
  }

  /** A person's development task that is running now on this host (preview owner, P15). */
  userTaskRunning(sessionId: string, operationId: string): boolean {
    const receipt = this.workbenchOperations.get(operationId);
    return (
      receipt?.kind === 'task' &&
      receipt.target.sessionId === sessionId &&
      receipt.state === 'running' &&
      this.taskRuntime.pid(operationId) !== undefined
    );
  }

  /** Scripts a person may start; reading them runs nothing. */
  async taskCandidates(sessionId: string): Promise<TaskCandidates> {
    // Without a copy there is nothing to discover; panes poll this before a copy exists.
    const row = this.worktree(sessionId);
    if (!row) return { packageManager: null, scripts: [] };
    const root = row.worktree_path;
    if ((await assertPlainPath(root, 'package.json')) !== 'file')
      return { packageManager: null, scripts: [] };
    const scripts = (await readPackageManifest(root, 'tasks'))?.scripts;
    const lock = async (name: string) => (await assertPlainPath(root, name)) === 'file';
    return {
      packageManager: (await lock('pnpm-lock.yaml'))
        ? 'pnpm'
        : (await lock('yarn.lock'))
          ? 'yarn'
          : 'npm',
      scripts:
        scripts && typeof scripts === 'object'
          ? Object.entries(scripts as Record<string, unknown>)
              .filter(
                (entry): entry is [string, string] =>
                  typeof entry[1] === 'string' && entry[0].length > 0 && entry[0].length <= 200,
              )
              .slice(0, 100)
              .map(([name, command]) => ({ name, command }))
          : [],
    };
  }

  private taskView(receipt: WorkbenchOperation): UserTaskView {
    const result = (receipt.result ?? {}) as Partial<UserTaskView>;
    const owner = this.workspaceAccess.get({ kind: 'user', id: receipt.operationId });
    return {
      operationId: receipt.operationId,
      script: result.script ?? '',
      command: result.command ?? '',
      packageManager: result.projectTaskId ? null : (result.packageManager ?? 'npm'),
      ...(result.projectTaskId ? { projectTaskId: result.projectTaskId } : {}),
      state: owner?.state === 'uncertain' ? 'uncertain' : receipt.state,
      ...(result.pid ? { pid: result.pid } : {}),
      ...(result.exitCode !== undefined ? { exitCode: result.exitCode } : {}),
      ...(result.cleanupConfirmed !== undefined
        ? { cleanupConfirmed: result.cleanupConfirmed }
        : {}),
      createdAt: receipt.createdAt,
      updatedAt: receipt.updatedAt,
    };
  }

  private taskReceipt(sessionId: string, operationId: string) {
    const receipt = this.workbenchOperations.get(operationId);
    if (!receipt || receipt.kind !== 'task' || receipt.target.sessionId !== sessionId)
      throw new WorkspaceError('TARGET_NOT_FOUND', 'the task is unavailable');
    return receipt;
  }

  /** Starts one package script as the person's own task; it holds the copy's writer (strict). */
  async startTask(sessionId: string, raw: TaskStart): Promise<UserTaskView> {
    const input = TaskStart.parse(raw);
    const requestHash = sha256(Buffer.from(canonicalJson(input)));
    const prior = this.workbenchOperations.get(input.operationId);
    if (prior) {
      if (prior.kind !== 'task' || prior.requestHash !== requestHash)
        throw new WorkspaceError('REVISION_CONFLICT', 'operation request changed');
      return this.taskView(prior);
    }
    const { row } = this.documentTarget(sessionId, input.target, true);
    let base: Pick<UserTaskView, 'script' | 'command' | 'packageManager' | 'projectTaskId'>;
    if (input.projectTaskId) {
      const task = projectTasks(this.db, input.target.projectId)?.tasks.find(
        (t) => t.taskId === input.projectTaskId && t.name === input.script,
      );
      if (!task) throw new WorkspaceError('TARGET_NOT_FOUND', 'TARGET_NOT_FOUND');
      base = {
        projectTaskId: task.taskId,
        script: task.name,
        command: task.command,
        packageManager: null,
      };
    } else {
      const candidates = await this.taskCandidates(sessionId);
      const script = candidates.scripts.find((item) => item.name === input.script);
      if (!script || !candidates.packageManager)
        throw new WorkspaceError('TARGET_NOT_FOUND', 'that script is not in package.json');
      base = {
        script: script.name,
        command: script.command,
        packageManager: candidates.packageManager,
      };
    }
    const admission = this.workbenchOperations.admit(
      { operationId: input.operationId, target: input.target, kind: 'task', requestHash },
      row.worktree_path,
      base,
    );
    if (!admission.admitted) return this.taskView(admission.receipt);
    const launch = this.workbenchOperations.reserveLaunch(input.operationId);
    const cancelled = () =>
      this.taskView(
        this.workbenchOperations.finish(input.operationId, 'cancelled', {
          ...base,
          cleanupConfirmed: true,
        }),
      );
    let started: ReturnType<CommandRuntime<UserTaskOwner>['startService']>;
    try {
      const command = base.packageManager
        ? { executable: base.packageManager, args: ['run', base.script] }
        : await resolveShellCommand(base.command);
      if (launch.cancelled || this.disposing) return cancelled();
      this.documentTarget(sessionId, input.target, true);
      started = this.taskRuntime.startService(
        {
          operationId: input.operationId,
          owner: { kind: 'user', hostId: this.hostId, sessionId, operationId: input.operationId },
          directory: row.worktree_path,
          command,
          // The runtime's longest bound; a dev server is restarted explicitly after it.
          timeoutMs: 3_600_000,
        },
        { aborted: false, onCancel: () => () => {} },
        () =>
          this.previewCandidates.observe(sessionId, {
            ownerKind: 'task',
            ownerId: input.operationId,
            ownerLabel: base.script,
            copyGeneration: input.target.copyGeneration,
          }),
      );
    } catch (error) {
      if (launch.cancelled) return cancelled();
      this.workbenchOperations.finish(input.operationId, 'failed', {
        ...base,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    } finally {
      launch.finish();
    }
    let pid: number | undefined;
    void started.completion.then((report) => {
      this.workbenchOperations.finish(
        input.operationId,
        report.state === 'completed'
          ? report.exitCode === 0
            ? 'succeeded'
            : 'failed'
          : report.state,
        { ...base, pid, exitCode: report.exitCode, cleanupConfirmed: report.cleanupConfirmed },
      );
    });
    await started.started;
    pid = this.taskRuntime.pid(input.operationId);
    if (pid) this.workbenchOperations.updateRunning(input.operationId, { ...base, pid });
    return this.taskView(this.taskReceipt(sessionId, input.operationId));
  }

  /**
   * The session's tasks. A task left running or uncertain by an earlier host process is settled
   * only once its process group is gone.
   */
  async tasks(sessionId: string): Promise<UserTaskView[]> {
    this.settleGoneTasks(sessionId);
    return this.workbenchOperations
      .list('task', sessionId)
      .map((receipt) => this.taskView(receipt))
      .reverse()
      .slice(0, 20);
  }

  private settleGoneTasks(sessionId: string) {
    for (const receipt of this.workbenchOperations.list('task', sessionId)) {
      const pid = (receipt.result as { pid?: number } | null)?.pid;
      const open = receipt.state === 'running' || receipt.state === 'uncertain';
      if (!open || this.taskRuntime.pid(receipt.operationId) !== undefined || !pid) continue;
      let alive = true;
      try {
        process.kill(-pid, 0);
      } catch (error) {
        alive = (error as NodeJS.ErrnoException).code !== 'ESRCH';
      }
      if (!alive)
        this.workbenchOperations.reconcile(receipt.operationId, ['task'], 'cancelled', {
          ...(receipt.result as object),
          cleanupConfirmed: true,
        });
    }
  }

  taskOutput(sessionId: string, operationId: string, offset = 0) {
    this.taskReceipt(sessionId, operationId);
    return this.taskRuntime.read(operationId, offset);
  }

  previewProcessCompletion(
    operationId: string,
    sessionId: string,
    kind?: PortCandidate['ownerKind'],
  ): Promise<unknown> | undefined {
    if (kind === 'terminal') return this.terminals.completion(sessionId, operationId);
    if (kind === 'task') return this.taskRuntime.completion(operationId);
    if (kind === 'command') return this.commandRuntime.completion(operationId);
    return (
      this.commandServices.get(operationId)?.completion ?? this.taskRuntime.completion(operationId)
    );
  }

  /** Stops the task's process group and waits for its cleanup to be confirmed. */
  async stopTask(sessionId: string, operationId: string): Promise<UserTaskView> {
    this.taskReceipt(sessionId, operationId);
    await Promise.all([
      this.workbenchOperations.cancelLaunch(operationId),
      this.taskRuntime.stop(operationId),
    ]);
    return this.taskView(this.taskReceipt(sessionId, operationId));
  }

  private runFolder(
    runId: string,
    workspaceRef?: WorkspaceRef,
  ): {
    root: string;
    sessionId: string;
    mode: 'copy' | 'direct';
    isGit: boolean;
  } | null {
    const found = this.worktreeOfRun(runId, workspaceRef);
    if (found)
      return {
        root: found.row.worktree_path,
        sessionId: found.sessionId,
        mode: 'copy',
        isGit: true,
      };
    const sessionId = this.sessionOfRun(runId);
    if (!sessionId || this.sessionFiles(sessionId).mode !== 'direct') return null;
    const binding = this.bindingOfSession(sessionId);
    if (!binding) return null;
    return {
      root: binding.root_path,
      sessionId,
      mode: 'direct',
      isGit: binding.is_git === 1,
    };
  }

  private worktreeOfRun(
    runId: string,
    workspaceRef?: WorkspaceRef,
  ): { row: WorktreeRow; sessionId: string } | null {
    const sessionId = this.sessionOfRun(runId);
    if (workspaceRef && workspaceRef.sessionId !== sessionId)
      throw new ToolRefusal('CAPABILITY_DENIED', 'wrong session working copy');
    if (!sessionId) return null;
    const row = this.availableWorktree(sessionId);
    return row ? { row, sessionId } : null;
  }

  grantTargetIdentity(sessionId: string): string | null {
    const binding = this.bindingOfSession(sessionId);
    if (!binding) return null;
    const files = this.sessionFiles(sessionId);
    if (files.mode === 'none') return null;
    const copy = files.mode === 'copy' ? this.availableWorktree(sessionId) : null;
    if (files.mode === 'copy' && !copy) return null;
    try {
      const root = realpathSync.native(copy?.worktree_path ?? binding.root_path);
      const info = statSync(root);
      return info.isDirectory()
        ? sha256(
            Buffer.from(
              canonicalJson([
                binding.id,
                files.mode,
                root,
                info.dev,
                info.ino,
                info.birthtimeMs,
                copy?.copy_generation ?? 0,
              ]),
            ),
          )
        : null;
    } catch {
      return null;
    }
  }

  ownedWorktree(runId: string, workspaceRef?: WorkspaceRef): string | null {
    const access = this.runAccess.get(runId);
    const found = this.worktreeOfRun(runId, workspaceRef);
    if (
      !found ||
      !access ||
      access.state !== 'active' ||
      access.session_id !== found.sessionId ||
      access.copy_generation !== found.row.copy_generation ||
      access.worktree_key !== accessKey(found.row.worktree_path) ||
      !this.bindingOfSession(found.sessionId)
    )
      return null;
    return (
      'copy_' +
      sha256(
        Buffer.from(
          canonicalJson([runId, found.sessionId, access.worktree_key, access.copy_generation]),
        ),
      )
    );
  }

  available(runId: string): boolean {
    const sessionId = this.sessionOfRun(runId);
    if (!sessionId) return false;
    const files = this.sessionFiles(sessionId);
    return files.mode === 'copy' || files.mode === 'direct';
  }

  acquireRun(
    runId: string,
    sessionId: string | undefined,
    writer: boolean,
    predecessorRunId?: string,
  ): void {
    if (sessionId && this.removingWorktrees.has(sessionId))
      throw new ToolRefusal('REVISION_CONFLICT', 'the working copy is being removed');
    const row = sessionId ? this.availableWorktree(sessionId) : null;
    if (sessionId && this.allowSharedDevelopment) {
      this.settleGoneTasks(sessionId);
      if (row) this.setups.latest(sessionId, row.copy_generation);
    }
    if (row) {
      this.runAccess.acquire(
        runId,
        row.session_id,
        row.worktree_path,
        writer,
        row.copy_generation,
        predecessorRunId,
      );
      return;
    }
    if (!sessionId || this.sessionFiles(sessionId).mode !== 'direct') return;
    const binding = this.bindingOfSession(sessionId);
    if (!binding) return;
    // A direct run holds no folder lease at start. Each command takes the folder's single
    // writer while it runs, and only in the folder the run started with.
    this.directRuns.set(runId, {
      sessionId,
      bindingId: binding.id,
      key: accessKey(binding.root_path),
    });
  }

  /** The work folders a Run's paths may name: its copy and its project's folder. */
  runWorkspaceRoots(runId: string): string[] {
    const sessionId =
      this.runAccess.get(runId)?.session_id ?? this.directRuns.get(runId)?.sessionId;
    if (!sessionId) return [];
    const roots: string[] = [];
    const row = this.worktree(sessionId);
    if (row) roots.push(row.worktree_path);
    const binding = this.bindingOfSession(sessionId);
    if (binding) roots.push(binding.root_path);
    return roots;
  }

  worktreeScope(sessionId: string): string | null {
    const row = this.worktree(sessionId);
    if (!row) return null;
    const path = realpathSync.native(row.worktree_path);
    return process.platform === 'win32' ? path.toLowerCase() : path;
  }

  /**
   * A check copies a snapshot of the tree. A long-lived development task or terminal may keep
   * writing meanwhile; a Run or a short human change in progress may not. A shared copy takes the
   * snapshot as the check starts, whoever writes, its end confirmed or not (workbench.md 공유 개발 모드).
   */
  private writerBlocksCheck(sessionId: string): boolean {
    if (this.allowSharedDevelopment) return false;
    const key = this.worktreeScope(sessionId);
    const writer = key === null ? undefined : this.workspaceAccess.writerAt(key);
    if (!writer) return false;
    if (writer.owner_kind !== 'user') return true;
    const kind = this.workbenchOperations.get(writer.owner_id)?.kind;
    return writer.state === 'uncertain' || (kind !== 'task' && kind !== 'terminal');
  }

  /** An owner of the session's copy whose end was never confirmed. */
  private unsettledOwner(sessionId: string): boolean {
    const key = this.worktreeScope(sessionId);
    return (
      key !== null &&
      this.workspaceAccess.ownersAt(key).some((owner) => owner.state === 'uncertain')
    );
  }

  /**
   * Whether the copy may not be restored now. A shared copy is restored whenever no agent run
   * writes it and no owner is unconfirmed; a server without sharing needs no writer at all.
   */
  hasUnsafeWorktreeOwner(sessionId: string): boolean {
    return this.unsafeWorktreeOwner(sessionId) !== undefined;
  }

  /** What holds the copy against a restore, as a refusal names it (api-contract.md 오류). */
  unsafeWorktreeOwner(sessionId: string): CommandError['owner'] {
    const key = this.worktreeScope(sessionId);
    if (key === null) return undefined;
    const held = !this.allowSharedDevelopment
      ? this.runAccess.writerAt(key)
      : this.runAccess
          .ownersAt(key)
          .find(
            (owner) =>
              owner.state === 'uncertain' || (owner.owner_kind === 'run' && owner.writer === 1),
          );
    return held ? this.workspaceAccess.holder(held) : undefined;
  }

  private readonly directBoundaries = new Map<string, number>();

  async captureDirectBoundary(runId: string, executionId: string): Promise<void> {
    const direct = this.directRuns.get(runId);
    if (!direct) return;
    const turn = this.directBoundaries.get(runId) ?? 0;
    this.directBoundaries.set(runId, turn + 1);
    const unavailable = await this.prepareDirectContinuation(
      runId,
      direct.sessionId,
      `checkpoint_${sha256(Buffer.from(canonicalJson([runId, executionId, turn]))).slice(0, 32)}`,
    );
    if (unavailable)
      throw Object.assign(new ToolRefusal('CAPABILITY_DENIED', 'restore point unavailable'), {
        restorePointUnavailable: unavailable,
      });
  }

  private async prepareDirectContinuation(
    runId: string,
    sessionId: string,
    checkpointId = this.directPointId({ runId }),
  ) {
    const binding = this.bindingOfSession(sessionId);
    if (!binding) return;
    const root = await realpath(binding.root_path);
    return this.lease(root, async () => {
      const info = await stat(root);
      const capture = await this.directStore(sessionId).capture(
        root,
        binding.is_git === 1,
        boundedFile,
      );
      if (capture.tree)
        await this.checkpointAt(
          { session_id: sessionId, worktree_path: root },
          {
            checkpointId,
            kind: 'before_run',
            label: 'Before Run',
            target: 'original',
            runId,
            tree: capture.tree,
            pinned: false,
            direct: {
              bindingId: binding.id,
              rootIdentity: sha256(
                Buffer.from(
                  canonicalJson({
                    root,
                    dev: info.dev,
                    ino: info.ino,
                    birthtimeMs: info.birthtimeMs,
                  }),
                ),
              ),
            },
          },
        );
      return capture.unavailable;
    });
  }

  prepareRun(runId: string, freshContinuation = false): Promise<void> {
    const pending = this.preparingRuns.get(runId);
    if (pending) return pending;
    const direct = this.directRuns.get(runId);
    if (freshContinuation && direct)
      return this.prepareDirectContinuation(runId, direct.sessionId).then(() => {});
    const access = this.runAccess.get(runId);
    if (!access || (access.tree && this.runTree(runId, 'start'))) return Promise.resolve();
    const row = this.availableWorktree(access.session_id);
    if (!row) {
      if (this.sessionFiles(access.session_id).mode === 'direct') return Promise.resolve();
      return Promise.reject(new ToolRefusal('TARGET_NOT_FOUND', 'working copy is unavailable'));
    }
    const work = this.lease(row.worktree_path, async () => {
      const admitted = this.ownsResultCopy(runId, row);
      const writer = this.allowSharedDevelopment
        ? undefined
        : this.runAccess.writerAt(access.worktree_key);
      const tree =
        this.runAccess.get(runId)?.tree ||
        (!access.writer && writer?.tree) ||
        (await this.snapshotTree(row.worktree_path));
      await this.pin(
        row.worktree_path,
        `refs/corral/${access.session_id}/runs/${runId}/start`,
        tree,
      );
      this.runAccess.pin(runId, tree);
      this.db
        .prepare(
          "INSERT OR IGNORE INTO run_snapshots(run_id,phase,session_id,tree,captured_at) VALUES(?,'start',?,?,?)",
        )
        .run(runId, access.session_id, tree, this.clock.nowIso());
      await this.checkpointAt(row, {
        checkpointId: `checkpoint_${sha256(Buffer.from(`${runId}:start`)).slice(0, 32)}`,
        label: 'Before Run',
        kind: 'before_run',
        runId,
        tree,
        pinned: false,
      });
      if (admitted && this.ownsResultCopy(runId, row))
        this.db
          .prepare('UPDATE result_run_targets SET start_tree=? WHERE run_id=?')
          .run(tree, runId);
    });
    this.preparingRuns.set(runId, work);
    const settled = () => {
      if (this.preparingRuns.get(runId) === work) this.preparingRuns.delete(runId);
    };
    void work.then(settled, settled);
    return work;
  }

  async startBaseline(runId: string): Promise<string | null> {
    await this.prepareRun(runId);
    return this.runAccess.get(runId)?.tree ?? this.runTree(runId, 'start');
  }

  /** Preview assets for reader Runs come from the same immutable tree as their file tools. */
  async readPreviewSnapshot(runId: string, path: string): Promise<Buffer | null> {
    const access = this.runAccess.get(runId);
    if (access && access.state !== 'active')
      throw new ToolRefusal('TARGET_TERMINAL', 'run file access is no longer active');
    if (!access || access.writer) return null;
    await this.prepareRun(runId);
    const tree = this.runAccess.get(runId)?.tree;
    const row = this.worktree(access.session_id);
    if (!tree || !row) throw new ToolRefusal('TARGET_NOT_FOUND', 'run input snapshot unavailable');
    return this.readTreeFile(row.worktree_path, tree, path);
  }

  async reviewSnapshot(runId: string, paths?: readonly string[], workspaceRef?: WorkspaceRef) {
    if (paths?.length === 0) return [];
    if (paths && paths.length > 4096)
      throw new ToolRefusal(
        'LIMIT_REACHED',
        `ACP snapshot requested ${paths.length} files (limit 4096 files)`,
      );
    const access = this.runAccess.get(runId);
    const found = this.worktreeOfRun(runId, workspaceRef);
    if (!access || access.state !== 'active' || !found)
      throw new ToolRefusal('CAPABILITY_DENIED', 'ACP requires an active snapshot owner');
    const tree = await this.currentTreeForRun(runId, 'linux-bwrap', workspaceRef);
    if (!tree) throw new ToolRefusal('TARGET_NOT_FOUND', 'ACP input tree unavailable');
    if (!paths) {
      const { stdout } = await git(found.row.worktree_path, ['ls-tree', '-rzl', tree], {
        maxBuffer: 5 * 1024 * 1024,
      });
      const entries = stdout
        .toString('utf8')
        .split('\0')
        .flatMap((line) => {
          const match = /^100(?:644|755) blob ([a-f0-9]+)\s+(\d+)\t([\s\S]+)$/.exec(line);
          const [, oid, size, path] = match ?? [];
          if (
            !oid ||
            !path ||
            ['.corral', '.corral-state'].includes(path.split('/', 1)[0]?.toLowerCase() ?? '')
          )
            return [];
          return [{ oid, size: Number(size), path: safeRelative(path) }];
        });
      const totalBytes = entries.reduce((total, entry) => total + entry.size, 0);
      if (
        entries.length > 4096 ||
        entries.some((e) => e.size > 8 * 1024 * 1024) ||
        totalBytes > 32 * 1024 * 1024
      )
        throw new ToolRefusal(
          'LIMIT_REACHED',
          `ACP snapshot contains ${entries.length} files, ${totalBytes} bytes (limits: 4096 files, 32 MiB total, 8 MiB per file)`,
        );
      if (!entries.length) return [];
      const batch = await git(found.row.worktree_path, ['cat-file', '--batch'], {
        input: Buffer.from(`${entries.map((e) => e.oid).join('\n')}\n`),
        maxBuffer: 33 * 1024 * 1024,
      });
      let offset = 0;
      return entries.map(({ oid, size, path }) => {
        const header = Buffer.from(`${oid} blob ${size}\n`);
        if (!batch.stdout.subarray(offset, offset + header.length).equals(header))
          throw new ToolRefusal('REVISION_CONFLICT', 'ACP snapshot object unavailable');
        offset += header.length;
        const data = batch.stdout.subarray(offset, offset + size);
        offset += size + 1;
        return { path, data };
      });
    }
    const files = [];
    let bytes = 0;
    for (const path of paths) {
      const data = await this.readTreeFile(found.row.worktree_path, tree, path);
      bytes += data.byteLength;
      if (bytes > 32 * 1024 * 1024)
        throw new ToolRefusal(
          'LIMIT_REACHED',
          `ACP snapshot read ${files.length + 1} files, ${bytes} bytes (limit 32 MiB total)`,
        );
      files.push({ path, data });
    }
    return files;
  }

  private async readTreeFile(worktree: string, tree: string, path: string) {
    const rel = safeRelative(path);
    const entries = (
      await git(worktree, ['ls-tree', '-r', '-z', '-l', tree, '--', `:(literal)${rel}`])
    ).stdout
      .toString('utf8')
      .split('\0');
    const entry = entries
      .map((line) => /^100(?:644|755) blob ([a-f0-9]+)\s+(\d+)\t(.+)$/.exec(line))
      .find((match) => match?.[3] === rel);
    if (!entry?.[1])
      throw new ToolRefusal('TARGET_NOT_FOUND', 'asset not present in the run snapshot');
    if (Number(entry[2]) > 8 * 1024 * 1024)
      throw new ToolRefusal('LIMIT_REACHED', 'preview asset exceeds 8 MiB');
    return (
      await git(worktree, ['cat-file', 'blob', entry[1]], {
        maxBuffer: 8 * 1024 * 1024 + 1,
      })
    ).stdout;
  }

  releaseRun(runId: string, terminationConfirmed: boolean): void {
    this.endCaptures.delete(runId);
    this.runAccess.release(runId, terminationConfirmed);
    this.preparingRuns.delete(runId);
    this.directRuns.delete(runId);
    this.directBoundaries.delete(runId);
  }

  async recoverRetiredLanguageProcesses() {
    for (const receipt of this.workbenchOperations.list('language')) {
      if (receipt.state !== 'uncertain') continue;
      const stored = receipt.result as { kind?: string; identity?: PtySessionIdentity } | null;
      const identity = stored?.identity;
      const key = canonicalJson([this.hostId, receipt.operationId]);
      if (
        stored?.kind === 'language' &&
        identity?.owner === receipt.operationId &&
        identity.startTicks &&
        (await cleanupPtySession(identity, this.timers))
      ) {
        this.workbenchOperations.reconcile(receipt.operationId, ['language'], 'cancelled', stored);
        retiredLanguageReservations.get(key)?.releaseConfirmed();
        retiredLanguageReservations.delete(key);
      } else if (!retiredLanguageReservations.has(key)) {
        retiredLanguageReservations.set(key, restoreHostProcessGroupReservation());
      }
    }
  }

  reconcileUncertainWriter(runId: string, executionId: string, removeMarker: () => void) {
    this.db
      .transaction(() => {
        const settled = this.db
          .prepare(
            `SELECT 1 FROM runs, json_each(runs.projection_json, '$.executions') e
         WHERE runs.id=? AND runs.status IN (SELECT value FROM json_each(?))
         AND e.key=? AND json_extract(e.value,'$.status') IN ('succeeded','failed','cancelled')`,
          )
          .get(runId, JSON.stringify([...TERMINAL_RUN_STATUSES]), executionId);
        if (!settled || !this.confirmWorkerRecovery([], runId))
          throw new ToolRefusal(
            'REVISION_CONFLICT',
            'The ACP writer still has active or unresolved work',
          );
        removeMarker();
      })
      .immediate();
  }

  /** Call only after the adapter has positively recovered every prior worker/process group. */
  confirmWorkerRecovery(excludedRuns: readonly string[] = [], onlyRunId: string | null = null) {
    const released = this.db
      .prepare(`UPDATE workspace_access SET state='released'
      WHERE owner_kind='run' AND state='uncertain'
        AND (? IS NULL OR owner_id=?) AND owner_id NOT IN (SELECT value FROM json_each(?))
        AND NOT EXISTS (SELECT 1 FROM command_operations c
          WHERE (c.run_id=workspace_access.owner_id OR c.id=workspace_access.owner_id)
            AND c.state IN ('running','uncertain'))
        AND NOT EXISTS (SELECT 1 FROM file_operations f
          WHERE f.session_id=workspace_access.session_id AND f.state IN ('planned','uncertain'))
        AND NOT EXISTS (SELECT 1 FROM checkpoint_restores r
          WHERE r.session_id=workspace_access.session_id
            AND json_extract(r.result_json,'$.state') IN ('applying','partial','uncertain'))`)
      .run(onlyRunId, onlyRunId, JSON.stringify(excludedRuns)).changes;
    return released;
  }

  async readPinnedRun(
    input: {
      name: string;
      args: Record<string, unknown>;
      runId: string;
      executionId: string;
      attemptNo?: number;
      toolCallId?: string;
    },
    cancellation: ToolCancellation,
    authorizeDispatch?: () => void,
  ): Promise<Record<string, unknown> | null> {
    const access = this.runAccess.get(input.runId);
    if (cancellation.aborted || (access && access.state !== 'active'))
      throw new ToolRefusal('TARGET_TERMINAL', 'run file access is no longer active');
    if (!access || access.writer) return null;
    if (!access) throw new ToolRefusal('TARGET_NOT_FOUND', 'run input snapshot unavailable');
    if (!['list_files', 'read', 'read_file', 'read_hashline'].includes(input.name))
      throw new ToolRefusal(
        'CAPABILITY_DENIED',
        'a snapshot reader cannot be promoted to a writer',
      );
    await this.prepareRun(input.runId);
    const tree = this.runAccess.get(input.runId)?.tree;
    const row = this.worktree(access.session_id);
    if (!tree || !row) throw new ToolRefusal('TARGET_NOT_FOUND', 'run input snapshot unavailable');
    const root = row.worktree_path;
    const path = !input.args.path
      ? ''
      : input.name === 'list_files'
        ? safeFolder(String(input.args.path))
        : safeRelative(String(input.args.path));
    const listing = (await git(root, ['ls-tree', '-r', '-z', '-l', tree])).stdout
      .toString('utf8')
      .split('\0')
      .filter(Boolean)
      .flatMap((line) => {
        const match = /^100(?:644|755) blob ([a-f0-9]+)\s+(\d+)\t(.+)$/.exec(line);
        return match ? [{ oid: match[1]!, bytes: Number(match[2]), path: match[3]! }] : [];
      });
    if (input.name === 'list_files') {
      const files = listing.filter((file) => !path || file.path.startsWith(`${path}/`));
      const needle = typeof input.args.query === 'string' ? input.args.query.toLowerCase() : '';
      const found: { path: string; bytes: number }[] = [];
      const page = listingPage(files, path);
      for (const file of page) {
        if (needle) {
          if (cancellation.aborted)
            throw new ToolRefusal('TARGET_TERMINAL', 'the task was cancelled');
          if (file.bytes > MAX_TEXT) continue;
          const blob = await git(root, ['cat-file', 'blob', file.oid], {
            maxBuffer: MAX_TEXT + 1,
          });
          if (!decodeText(blob.stdout)?.toLowerCase().includes(needle)) continue;
        }
        found.push({ path: file.path, bytes: file.bytes });
      }
      authorizeDispatch?.();
      return fileSearchResult(found, page, files.length > LIST_LIMIT, needle);
    }
    const file = listing.find((file) => file.path === path);
    if (!file) throw new ToolRefusal('TARGET_NOT_FOUND', 'file not present in the run snapshot');
    if (file.bytes > MAX_TEXT) throw new ToolRefusal('LIMIT_REACHED', 'file exceeds 1 MiB');
    const bytes = (await git(root, ['cat-file', 'blob', file.oid], { maxBuffer: MAX_TEXT + 1 }))
      .stdout;
    if (input.name === 'read_hashline') {
      const { evidence, ...display } = this.hashlineRead(input, bytes, path);
      authorizeDispatch?.();
      this.recordRead(input, access.session_id, path, evidence.sha256);
      return display;
    }
    const text = decodeText(bytes);
    if (text === null) throw new ToolRefusal('CAPABILITY_DENIED', 'file is not UTF-8 text');
    const hash = sha256(bytes);
    const shown = this.fileRead(
      input.name,
      path,
      text,
      hash,
      input.args,
      this.readsOf(input.runId, input.executionId),
      authorizeDispatch,
    );
    this.recordRead(input, access.session_id, path, hash);
    return shown;
  }

  private recordRead(
    input: { runId: string; toolCallId?: string },
    sessionId: string,
    path: string,
    contentHash: string,
  ) {
    try {
      this.evidence?.push({
        kind: 'file_read',
        runId: input.runId,
        sessionId,
        toolCallId: input.toolCallId ?? null,
        path,
        contentHash,
      });
    } catch {
      return;
    }
  }

  runStartFiles(runId: string): import('@corral/contracts').RuntimeFiles | null {
    const source = this.worktreeOfRun(runId);
    const checkpoint = source
      ? this.checkpoints(source.sessionId).find(
          (item) =>
            item.runId === runId &&
            item.kind === 'before_run' &&
            (item.target ?? 'working_copy') === 'working_copy' &&
            item.state === 'ready',
        )
      : undefined;
    return checkpoint?.tree && checkpoint.manifestHash
      ? {
          checkpointId: checkpoint.checkpointId,
          manifestHash: checkpoint.manifestHash,
          tree: checkpoint.tree,
        }
      : null;
  }

  async runStartPoint(
    sourceRunId: string,
    reference: import('@corral/contracts').RuntimeFiles,
  ): Promise<{ head: string; tree: string }> {
    const source = this.worktreeOfRun(sourceRunId);
    if (!source)
      throw new WorkspaceError('TARGET_NOT_FOUND', 'the source working copy is unavailable');
    const row = await this.checkpointTarget(source.sessionId, 'working_copy');
    const checkpoint = this.checkpoints(source.sessionId).find(
      (item) => item.checkpointId === reference.checkpointId,
    );
    if (
      !checkpoint ||
      checkpoint.runId !== sourceRunId ||
      checkpoint.state !== 'ready' ||
      checkpoint.tree !== reference.tree ||
      checkpoint.manifestHash !== reference.manifestHash ||
      (checkpoint.target ?? 'working_copy') !== 'working_copy' ||
      (await gitText(row.worktree_path, [
        'rev-parse',
        '--verify',
        '--quiet',
        this.checkpointRef(source.sessionId, reference.checkpointId),
      ]).catch(() => null)) !== reference.tree
    )
      throw new WorkspaceError('REVISION_CONFLICT', 'the source checkpoint changed');
    return { head: row.base_commit, tree: reference.tree };
  }

  async draftCheckpoint(sessionId: string, anchor: BranchMessageAnchor) {
    const row = this.availableWorktree(sessionId);
    if (!row) return null;
    const kind = anchor.kind === 'request' ? 'before_run' : 'after_run';
    const checkpoint = this.checkpoints(sessionId).find(
      (item) =>
        item.runId === anchor.runId &&
        item.kind === kind &&
        (item.target ?? 'working_copy') === 'working_copy' &&
        item.state === 'ready',
    );
    if (!checkpoint?.tree || !checkpoint.manifestHash) return null;
    const { state: _state, pinned: _pinned, manifestHash, ...manifest } = checkpoint;
    if (sha256(Buffer.from(canonicalJson(manifest))) !== manifestHash) return null;
    const tree = await gitText(row.worktree_path, [
      'rev-parse',
      '--verify',
      '--quiet',
      this.checkpointRef(sessionId, checkpoint.checkpointId),
    ]).catch(() => null);
    if (tree !== checkpoint.tree) return null;
    return { checkpointId: checkpoint.checkpointId, manifestHash, tree };
  }

  draftFileSource(sessionId: string) {
    const binding = this.bindingOfSession(sessionId);
    const mode = this.sessionFiles(sessionId);
    const copy = this.worktreeView(sessionId);
    if (copy?.missing || (mode.mode !== 'copy' && hasReviewOrigin(this.db, sessionId)))
      throw new WorkspaceError('TARGET_NOT_FOUND', 'TARGET_NOT_FOUND');
    if (mode.mode === 'none') {
      if (mode.reason !== 'unlinked')
        throw new WorkspaceError('TARGET_NOT_FOUND', 'TARGET_NOT_FOUND');
      return null;
    }
    if (!binding?.is_git) throw new WorkspaceError('CAPABILITY_DENIED', 'CAPABILITY_DENIED');
    const parent = this.availableWorktree(sessionId);
    if (parent && parent.binding_id !== binding.id)
      throw new WorkspaceError('REVISION_CONFLICT', 'REVISION_CONFLICT');
    return { binding, parent, path: parent?.worktree_path ?? binding.root_path };
  }

  async draftFiles(
    sessionId: string,
    anchor: BranchMessageAnchor,
    choice: OpenBranchDraft['files'],
    inherited: boolean,
    commandId: string,
  ): Promise<{ files: BranchDraftFiles; bindingId: string | null }> {
    const source = this.draftFileSource(sessionId);
    if (choice?.kind === 'checkpoint' && (inherited || !source?.parent))
      throw new WorkspaceError('TARGET_NOT_FOUND', 'TARGET_NOT_FOUND');
    if (!source)
      return {
        bindingId: null,
        files: { kind: 'current', source: 'none', head: null, tree: null },
      };
    const { binding, parent, path } = source;
    return this.lease(path, async () => {
      const current = this.draftFileSource(sessionId);
      if (
        !current ||
        current.binding.id !== binding.id ||
        current.path !== path ||
        current.parent?.copy_generation !== parent?.copy_generation
      )
        throw new WorkspaceError('REVISION_CONFLICT', 'REVISION_CONFLICT');
      if (choice?.kind === 'checkpoint') {
        const recorded = this.checkpoints(sessionId).find(
          (item) => item.checkpointId === choice.checkpointId,
        );
        if (!recorded || recorded.state !== 'ready')
          throw new WorkspaceError('TARGET_NOT_FOUND', 'TARGET_NOT_FOUND');
        const point = await this.draftCheckpoint(sessionId, anchor);
        if (
          !parent ||
          point?.checkpointId !== choice.checkpointId ||
          point.manifestHash !== choice.manifestHash
        )
          throw new WorkspaceError('REVISION_CONFLICT', 'REVISION_CONFLICT');
        return {
          bindingId: binding.id,
          files: { ...choice, source: 'copy', head: parent.base_commit, tree: point.tree },
        };
      }
      const env = await this.draftGitEnvironment(path, parent ? binding.root_path : undefined);
      return this.workspaceAccess.captureDraft(accessKey(path), sessionId, commandId, async () => {
        const excluded = this.forbidden
          .map((dir) => relative(path, dir))
          .filter((p) => p && p !== '..' && !p.startsWith('..' + sep) && !isAbsolute(p))
          .map((p) => p.split(sep).join('/'));
        const head = await gitText(path, ['rev-parse', '--verify', 'HEAD^{commit}'], env).catch(
          (error) => {
            if (error instanceof GitError)
              throw new WorkspaceError('CAPABILITY_DENIED', 'CAPABILITY_DENIED');
            throw error;
          },
        );
        const tree = await this.snapshotTree(path, undefined, { env, excluded });
        return {
          bindingId: binding.id,
          files: {
            kind: 'current' as const,
            source: parent ? ('copy' as const) : ('direct' as const),
            head,
            tree,
          },
        };
      });
    });
  }

  async prepareDraftCopy(
    sessionId: string,
    title: string,
    origin: BranchDraftFiles,
    bindingId: string | null,
  ) {
    if (origin.source === 'none') return;
    await this.lease(`sub-session:${sessionId}`, async () => {
      const draft = this.db
        .prepare<[string], { ready: number; sourceId: string }>(
          "SELECT ready,json_extract(draft_json,'$.sourceSessionId') sourceId FROM conversation_branch_drafts WHERE session_id=?",
        )
        .get(sessionId);
      if (!draft) throw new WorkspaceError('TARGET_NOT_FOUND', 'TARGET_NOT_FOUND');
      if (draft.ready) return;
      const binding = this.bindingOfSession(sessionId);
      if (!binding || binding.id !== bindingId)
        throw new WorkspaceError('REVISION_CONFLICT', 'REVISION_CONFLICT');
      await this.draftGitEnvironment(binding.root_path);
      const checkpointId = `sub_${sessionId}`;
      await this.pin(binding.root_path, `refs/corral/${sessionId}/base`, origin.tree);
      if (this.worktree(sessionId)) {
        await this.discardNewCopy(sessionId, binding.project_id, origin.head, origin.tree);
        this.db
          .prepare('DELETE FROM file_checkpoints WHERE id=? AND session_id=? AND state<>?')
          .run(checkpointId, sessionId, 'ready');
      }
      await this.createWorktree(sessionId, binding.project_id, origin.head, {
        branchTitle: title,
        draft: true,
      });
      const row = this.worktree(sessionId)!;
      await this.lease(row.worktree_path, async () => {
        const env = await this.draftGitEnvironment(row.worktree_path, binding.root_path);
        await git(
          row.worktree_path,
          ['-c', 'submodule.recurse=false', 'read-tree', '--reset', '-u', origin.tree],
          { env },
        );
        await git(row.worktree_path, ['read-tree', origin.head], { env });
        const tree = await this.snapshotTree(row.worktree_path, undefined, { env, excluded: [] });
        if (tree !== origin.tree)
          throw new WorkspaceError('REVISION_CONFLICT', 'REVISION_CONFLICT');
        await this.checkpointAt(row, {
          checkpointId,
          label: 'Sub-session start',
          kind: 'manual',
          tree,
          pinned: true,
        });
        await this.recordCopyLineage(
          sessionId,
          binding.root_path,
          origin.head,
          origin.source === 'copy' ? draft.sourceId : undefined,
          { tree, ...(origin.kind === 'checkpoint' ? { checkpointId: origin.checkpointId } : {}) },
        );
        this.db.transaction(() => {
          const baseline = this.db
            .prepare(
              'UPDATE session_worktrees SET base_tree=? WHERE session_id=? AND binding_id=? AND copy_generation=? AND removed_at IS NULL',
            )
            .run(tree, sessionId, binding.id, row.copy_generation);
          if (!baseline.changes) throw new WorkspaceError('REVISION_CONFLICT', 'REVISION_CONFLICT');
          if (
            !this.db
              .prepare(
                'UPDATE conversation_branch_drafts SET ready=1 WHERE session_id=? AND ready=0',
              )
              .run(sessionId).changes
          )
            throw new WorkspaceError('TARGET_NOT_FOUND', 'TARGET_NOT_FOUND');
        })();
      });
      this.previewCandidates.refresh(sessionId);
    });
  }

  async branchFromCopy(
    parentId: string,
    sessionId: string,
    branchTitle: string,
    from?: { head: string; tree: string },
  ): Promise<string> {
    return this.lease(`sub-session:${sessionId}`, () =>
      this.seedSubSession(parentId, sessionId, branchTitle, from),
    );
  }

  async comparisonSource(parentId: string, projectId: string) {
    const binding = this.binding(projectId);
    if (!binding?.is_git) return null;
    const parent = this.availableWorktree(parentId);
    if (!parent && this.sessionFiles(parentId).mode !== 'direct')
      throw new WorkspaceError('TARGET_NOT_FOUND', 'the source working folder is unavailable');
    const path = parent?.worktree_path ?? binding.root_path;
    if ((parent && parent.binding_id !== binding.id) || !existsSync(path))
      throw new WorkspaceError('TARGET_NOT_FOUND', 'the source working folder is unavailable');
    return this.lease(path, async () => {
      const head = await gitText(path, ['rev-parse', '--verify', 'HEAD^{commit}']);
      const tree = parent
        ? await this.snapshotTree(path)
        : await gitText(path, ['rev-parse', `${head}^{tree}`]);
      return { bindingId: binding.id, head, tree };
    });
  }

  async prepareComparisonCopy(
    parentId: string,
    sessionId: string,
    title: string,
    source: { bindingId: string; head: string; tree: string },
    signal: AbortSignal,
  ) {
    const binding = this.bindingOfSession(sessionId);
    if (binding?.id !== source.bindingId)
      throw new WorkspaceError('REVISION_CONFLICT', 'the comparison repository changed');
    await this.branchFromCopy(parentId, sessionId, title, source);
    if (!hasReviewOrigin(this.db, sessionId)) await this.setups.requireReady(sessionId, signal);
  }

  private async seedSubSession(
    parentId: string,
    sessionId: string,
    branchTitle: string,
    from?: { head: string; tree: string },
    startSetup = true,
  ): Promise<string> {
    const checkpointId = `sub_${sessionId}`;
    const session = this.db
      .prepare('SELECT project_id FROM work_sessions WHERE id=?')
      .get(sessionId) as { project_id: string } | undefined;
    if (!session) throw new WorkspaceError('TARGET_NOT_FOUND', 'no such session');
    const seed = {
      projectId: session.project_id,
      checkpointId,
      parentId,
      label: 'Sub-session start',
      branchTitle,
      startSetup,
    };
    const started = this.subSessionStart(sessionId);
    if (started && this.worktree(sessionId)?.base_tree === started) return started;
    if (started) return this.seedCopy(sessionId, { ...seed, head: '', tree: started });
    if (from) return this.seedCopy(sessionId, { ...seed, head: from.head, tree: from.tree });
    const parent = this.worktree(parentId);
    if (!parent)
      throw new WorkspaceError('CAPABILITY_DENIED', 'the parent session has no working copy');
    if (!existsSync(parent.worktree_path))
      throw new WorkspaceError('TARGET_NOT_FOUND', 'the parent working copy is missing');
    const start = await this.lease(parent.worktree_path, async () => ({
      head: await gitText(parent.worktree_path, ['rev-parse', '--verify', 'HEAD^{commit}']),
      tree: await this.snapshotTree(parent.worktree_path),
    }));
    return this.seedCopy(sessionId, { ...seed, ...start });
  }

  private subSessionStart(sessionId: string): string | null {
    if (!this.worktree(sessionId)) return null;
    const start = this.checkpoints(sessionId).find(
      (item) => item.checkpointId === `sub_${sessionId}`,
    );
    return start?.tree ?? null;
  }

  subSessionReady(sessionId: string): boolean {
    const start = this.subSessionStart(sessionId);
    return start !== null && this.worktree(sessionId)?.base_tree === start;
  }

  async verifyMergeEvidence(
    sessionId: string,
    expected: { head: string; copyGeneration: number },
    parentId?: string,
  ): Promise<'current' | 'stale' | 'blocked'> {
    const parent = parentId ? await this.parentMerge(sessionId, parentId).catch(() => null) : null;
    const status = await this.gitStatus({ kind: 'session', id: sessionId }).catch(() => null);
    if (status?.target.kind !== 'session') return 'blocked';
    if (
      status.target.copyGeneration !== expected.copyGeneration ||
      status.head.oid !== expected.head
    )
      return 'stale';
    if (parentId) {
      if ((parent?.commits ?? 0) > 0) return 'stale';
      if (
        parent?.merged?.head !== expected.head ||
        parent.merged.generation !== expected.copyGeneration
      )
        return 'blocked';
    }
    return status.head.branch && !status.entries.length && !status.truncated
      ? 'current'
      : 'blocked';
  }

  async parentMerge(sessionId: string, parentId: string) {
    const own = this.worktree(sessionId);
    const parent = this.worktree(parentId);
    const parentPaddock = Boolean(parent && existsSync(parent.worktree_path));
    const branch =
      own && existsSync(own.worktree_path)
        ? await gitText(own.worktree_path, ['symbolic-ref', '--short', '-q', 'HEAD']).catch(
            () => null,
          )
        : null;
    const childHead =
      own && branch
        ? await gitText(own.worktree_path, ['rev-parse', '--verify', 'HEAD']).catch(() => null)
        : null;
    const commits =
      childHead && parent && parentPaddock
        ? Number(await gitText(parent.worktree_path, ['rev-list', '--count', `HEAD..${childHead}`]))
        : null;
    let merged: { head: string; generation: number } | null = null;
    if (
      commits === 0 &&
      childHead &&
      own &&
      branch === own.created_branch &&
      childHead !== own.base_commit
    ) {
      const descendant = await git(own.worktree_path, [
        'merge-base',
        '--is-ancestor',
        own.base_commit,
        childHead,
      ]).then(
        () => true,
        () => false,
      );
      if (
        descendant &&
        this.worktree(sessionId)?.copy_generation === own.copy_generation &&
        this.worktree(parentId)?.copy_generation === parent?.copy_generation
      )
        merged = { head: childHead, generation: own.copy_generation };
    }
    return {
      parentSessionId: parentId,
      branch: branch || null,
      commits,
      parentPaddock,
      childHead: own && childHead ? { head: childHead, generation: own.copy_generation } : null,
      merged,
    };
  }

  private async seedCopy(
    sessionId: string,
    {
      projectId,
      head,
      tree,
      checkpointId,
      label,
      branchTitle,
      startSetup = true,
      parentId,
    }: {
      projectId: string;
      head: string;
      tree: string;
      checkpointId: string;
      label: string;
      branchTitle?: string;
      startSetup?: boolean;
      parentId?: string;
    },
  ): Promise<string> {
    const finishBaseline = async () => {
      const target = this.worktree(sessionId)!;
      await this.lease(target.worktree_path, async () => {
        if ((await this.snapshotTree(target.worktree_path)) !== tree)
          throw new WorkspaceError(
            'REVISION_CONFLICT',
            'the new copy was edited before its baseline was fixed',
          );
        await this.pin(target.worktree_path, `refs/corral/${sessionId}/base`, tree);
        this.db
          .prepare('UPDATE session_worktrees SET base_tree=? WHERE session_id=?')
          .run(tree, sessionId);
      });
      if (parentId)
        await this.recordCopyLineage(
          sessionId,
          this.binding(projectId)!.root_path,
          target.base_commit,
          parentId,
        );
      return tree;
    };
    if (this.worktree(sessionId)) {
      const existing = this.checkpoints(sessionId).find(
        (item) => item.checkpointId === checkpointId,
      );
      if (
        existing?.tree === tree &&
        existing.state === 'ready' &&
        (await this.currentTree(sessionId)) === tree
      )
        return finishBaseline();
      throw new WorkspaceError(
        'REVISION_CONFLICT',
        'the new working copy already exists or is incomplete',
      );
    }
    await this.createWorktree(
      sessionId,
      projectId,
      head,
      branchTitle === undefined ? {} : { branchTitle },
    );
    let seeded: string;
    try {
      seeded = await this.restoreSeed(sessionId, { tree, checkpointId, label, finishBaseline });
    } catch (error) {
      await this.discardNewCopy(sessionId, projectId, head);
      throw error;
    }
    if (startSetup) await this.setupNewCopy(sessionId);
    return seeded;
  }

  private async discardNewCopy(
    sessionId: string,
    projectId: string,
    head: string,
    draftTree?: string,
  ) {
    const copy = this.worktree(sessionId);
    const binding = this.binding(projectId);
    if (!copy || !binding) return;
    await discardPreparingCopy(
      copy,
      binding,
      await this.removalPlan(sessionId),
      head,
      draftTree,
      () => this.draftGitEnvironment(copy.worktree_path, binding.root_path),
      (confirmation) => this.removeWorktree(sessionId, copy.copy_generation, confirmation),
    );
  }

  private async restoreSeed(
    sessionId: string,
    {
      tree,
      checkpointId,
      label,
      finishBaseline,
    }: { tree: string; checkpointId: string; label: string; finishBaseline: () => Promise<string> },
  ): Promise<string> {
    const copy = await this.checkpointTarget(sessionId, 'working_copy');
    const saved = await this.lease(copy.worktree_path, () =>
      this.checkpointAt(copy, {
        checkpointId,
        label,
        kind: 'manual',
        tree,
        pinned: true,
      }),
    );
    const plan = await this.planCheckpointRestore(sessionId, checkpointId, saved.manifestHash!);
    const restored = await this.restoreCheckpoint(sessionId, {
      operationId: `restore_${checkpointId}`,
      checkpointId,
      manifestHash: saved.manifestHash!,
      expectedTree: plan.expectedTree,
    });
    if (restored.state !== 'applied')
      throw new WorkspaceError('REVISION_CONFLICT', 'the new working copy is incomplete');
    return finishBaseline();
  }

  async captureRuntimeFiles(
    runId: string,
    checkpointId: string,
    workspaceRef?: WorkspaceRef,
  ): Promise<import('@corral/contracts').RuntimeFiles | null> {
    const found = this.worktreeOfRun(runId, workspaceRef);
    if (!found && this.runFolder(runId)?.mode === 'direct') return null;
    if (!found) throw new ToolRefusal('CAPABILITY_DENIED', 'runtime files require a working copy');
    const row = await this.checkpointTarget(found.sessionId, 'working_copy');
    return this.lease(row.worktree_path, async () => {
      const checkpoint = await this.checkpointAt(row, {
        checkpointId,
        runId,
        label: 'Runtime boundary',
        kind: 'runtime',
        pinned: true,
        ...(this.runAccess.get(runId)?.writer === 0
          ? { tree: this.runAccess.get(runId)?.tree ?? undefined }
          : {}),
      });
      if (!checkpoint.tree || !checkpoint.manifestHash) throw new Error('runtime files incomplete');
      return {
        ...(workspaceRef ? { workspaceRef } : {}),
        checkpointId,
        manifestHash: checkpoint.manifestHash,
        tree: checkpoint.tree,
      };
    });
  }

  async verifyRuntimeFiles(
    runId: string,
    reference: import('@corral/contracts').RuntimeFiles,
  ): Promise<boolean> {
    if (reference.workspaceRef && reference.workspaceRef.sessionId !== this.sessionOfRun(runId))
      return false;
    const found = this.worktreeOfRun(runId, reference.workspaceRef);
    if (!found) return false;
    const row = await this.checkpointTarget(found.sessionId, 'working_copy');
    return this.lease(row.worktree_path, async () => {
      const checkpoint = this.checkpoints(found.sessionId).find(
        (item) => item.checkpointId === reference.checkpointId,
      );
      if (
        !checkpoint ||
        checkpoint.runId !== runId ||
        checkpoint.state !== 'ready' ||
        checkpoint.manifestHash !== reference.manifestHash ||
        checkpoint.tree !== reference.tree ||
        checkpoint.target !== 'working_copy'
      )
        return false;
      if (
        this.db
          .prepare(
            "SELECT 1 FROM file_operations WHERE session_id=? AND state IN ('planned','uncertain') LIMIT 1",
          )
          .get(found.sessionId) ||
        this.checkpointRestores(found.sessionId).some((item) =>
          ['applying', 'partial', 'uncertain'].includes(item.state),
        )
      )
        return false;
      const pinned = await git(row.worktree_path, [
        'rev-parse',
        this.checkpointRef(found.sessionId, reference.checkpointId),
      ]);
      return (
        pinned.stdout.toString('utf8').trim() === reference.tree &&
        (this.runAccess.get(runId)?.writer === 0
          ? this.runAccess.get(runId)?.tree === reference.tree
          : (await this.snapshotTree(row.worktree_path)) === reference.tree)
      );
    });
  }

  async previewTreeForRun(runId: string, workspaceRef?: WorkspaceRef, staticFile?: string) {
    const sessionId = this.sessionOfRun(runId);
    if (!sessionId) return;
    const direct = this.directRuns.get(runId);
    if (direct) {
      const binding = this.bindingOfSession(sessionId);
      if (
        workspaceRef ||
        !binding ||
        direct.bindingId !== binding.id ||
        direct.key !== accessKey(binding.root_path) ||
        this.sessionFiles(sessionId).mode !== 'direct'
      )
        return;
      if (staticFile && (await assertPlainPath(binding.root_path, staticFile)) !== 'file') return;
      const store = this.directStore(sessionId);
      const { tree } = await store.capture(binding.root_path, binding.is_git === 1, boundedFile);
      if (tree && this.directRuns.get(runId) === direct) return { root: store.directory, tree };
      return;
    }
    const owner = this.ownedWorktree(runId, workspaceRef);
    if (!owner) return;
    const root = await this.resolvePreviewRoot(sessionId, runId, workspaceRef);
    if (staticFile && (await assertPlainPath(root, staticFile)) !== 'file') return;
    const tree =
      this.runAccess.get(runId)?.writer === 0
        ? await this.startBaseline(runId)
        : await this.treeAsItStands(sessionId, 'linux-bwrap');
    if (tree && this.ownedWorktree(runId, workspaceRef) === owner) return { root, tree };
  }

  async currentTreeForRun(
    runId: string,
    isolation?: 'linux-bwrap',
    workspaceRef?: WorkspaceRef,
  ): Promise<string | null> {
    const access = this.runAccess.get(runId);
    const found = this.worktreeOfRun(runId, workspaceRef);
    if (access?.writer === 0) return this.startBaseline(runId);
    return found ? this.currentTree(found.sessionId, isolation) : null;
  }

  private lease<T>(worktree: string, work: () => Promise<T>): Promise<T> {
    const previous = this.leases.get(worktree) ?? Promise.resolve();
    const next = previous.then(work, work);
    const settled = () => {
      if (this.leases.get(worktree) === tail) this.leases.delete(worktree);
    };
    const tail = next.then(settled, settled);
    this.leases.set(worktree, tail);
    return next;
  }

  private readsOf(runId: string, executionId: string) {
    const executions = this.reads.get(runId) ?? new Map<string, Map<string, string>>();
    this.reads.set(runId, executions);
    const map = executions.get(executionId) ?? new Map<string, string>();
    executions.set(executionId, map);
    return map;
  }

  private hashlineScope(input: {
    runId: string;
    executionId: string;
    attemptNo?: number;
  }): HashlineScope {
    const row = this.db.prepare('SELECT projection_json FROM runs WHERE id = ?').get(input.runId) as
      | { projection_json: string }
      | undefined;
    const projection = row
      ? (JSON.parse(row.projection_json) as {
          executions?: Record<string, { attemptNo?: number }>;
        })
      : undefined;
    const attempt = projection?.executions?.[input.executionId]?.attemptNo;
    if (!Number.isSafeInteger(attempt) || (attempt ?? 0) < 1)
      throw new ToolRefusal('TARGET_NOT_FOUND', 'Hashline execution attempt is unavailable');
    if (input.attemptNo !== attempt)
      throw new ToolRefusal('REVISION_CONFLICT', 'Hashline caller attempt is no longer current');
    return {
      hostId: 'local',
      runId: input.runId,
      executionId: input.executionId,
      attempt: attempt as number,
    };
  }

  private hashlineRead(
    input: {
      runId: string;
      executionId: string;
      attemptNo?: number;
      args: Record<string, unknown>;
    },
    bytes: Uint8Array,
    path: string,
  ) {
    try {
      const { offset, limit } = input.args;
      if (
        (offset !== undefined && typeof offset !== 'number') ||
        (limit !== undefined && typeof limit !== 'number')
      )
        throw new ToolRefusal(
          'SCHEMA_INVALID',
          'Hashline offset and limit must be positive integers',
        );
      return readHashline({
        bytes,
        path,
        scope: this.hashlineScope(input),
        ...(offset === undefined ? {} : { offset }),
        ...(limit === undefined ? {} : { limit }),
        maxOutputBytes: MAX_TEXT + 4096,
      });
    } catch (error) {
      if (error instanceof HashlineError) throw new ToolRefusal(error.code, error.message);
      throw error;
    }
  }

  async execute(
    input: {
      workspaceRef?: WorkspaceRef;
      name: BrokerFileToolName;
      args: Record<string, unknown>;
      runId: string;
      executionId: string;
      attemptNo?: number;
      toolCallId: string;
    },
    cancellation: ToolCancellation,
    authorizeDispatch?: () => void,
  ): Promise<Record<string, unknown>> {
    if (input.workspaceRef) this.worktreeOfRun(input.runId, input.workspaceRef);
    const frozen = await this.readPinnedRun(input, cancellation, authorizeDispatch);
    if (frozen) return frozen;
    if (cancellation.aborted) throw new ToolRefusal('TARGET_TERMINAL', 'the task was cancelled');
    if (input.name === 'write') {
      const args = PiWriteInput.parse(input.args);
      return this.execute(
        { ...input, name: 'write_file', args: { path: args.path, text: args.content } },
        cancellation,
        authorizeDispatch,
      );
    }
    const folder = this.runFolder(input.runId, input.workspaceRef);
    if (!folder) throw new ToolRefusal('CAPABILITY_DENIED', 'this run has no working copy');
    if (
      folder.mode === 'direct' &&
      (input.name === 'write_file' ||
        input.name === 'delete_file' ||
        input.name === 'move_file' ||
        input.name === 'edit' ||
        input.name === 'edit_hashline')
    )
      throw new ToolRefusal('CAPABILITY_DENIED', 'file tools do not change the linked folder');
    const found = { sessionId: folder.sessionId };
    const root = folder.root;
    const reads = this.readsOf(input.runId, input.executionId);
    const name = input.name;
    switch (name) {
      case 'read_hashline': {
        if (cancellation.aborted)
          throw new ToolRefusal('TARGET_TERMINAL', 'the task was cancelled');
        const path = safeRelative(String(input.args.path));
        const bytes = await textBytes(root, path);
        const { evidence, ...display } = this.hashlineRead(input, bytes, path);
        if (cancellation.aborted)
          throw new ToolRefusal('TARGET_TERMINAL', 'the task was cancelled');
        authorizeDispatch?.();
        const entries = this.hashlineReads.get(input.runId) ?? new Map<string, HashlineEvidence>();
        const key = JSON.stringify([input.executionId, path]);
        entries.set(key, mergeHashlineEvidence(entries.get(key), evidence));
        this.hashlineReads.set(input.runId, entries);
        this.recordRead(input, found.sessionId, path, evidence.sha256);
        return display;
      }
      case 'edit_hashline': {
        const args = HashlineEditInput.parse(input.args);
        const path = safeRelative(args.path);
        return this.lease(root, async () => {
          if (cancellation.aborted)
            throw new ToolRefusal('TARGET_TERMINAL', 'the task was cancelled');
          const entries = this.hashlineReads.get(input.runId);
          const key = JSON.stringify([input.executionId, path]);
          let plan: ReturnType<typeof applyHashline>;
          const bytes = await textBytes(root, path);
          try {
            plan = applyHashline({
              bytes,
              path,
              scope: this.hashlineScope(input),
              evidence: entries?.get(key),
              tag: args.tag,
              ops: args.ops,
            });
          } catch (error) {
            if (!(error instanceof HashlineError)) throw error;
            if (!error.unseen) throw new ToolRefusal(error.code, error.message);
            const { evidence, ...shown } = readHashline({
              bytes,
              path,
              scope: this.hashlineScope(input),
              offset: error.unseen.start,
              limit: error.unseen.end - error.unseen.start + 1,
              maxOutputBytes: MAX_TEXT + 4096,
            });
            if (cancellation.aborted)
              throw new ToolRefusal('TARGET_TERMINAL', 'the task was cancelled');
            authorizeDispatch?.();
            const known = this.hashlineReads.get(input.runId) ?? new Map();
            known.set(key, mergeHashlineEvidence(known.get(key), evidence));
            this.hashlineReads.set(input.runId, known);
            this.recordRead(input, found.sessionId, path, evidence.sha256);
            return {
              applied: false,
              code: error.code,
              message:
                error.unseen.next === null
                  ? `${error.message}. Nothing was changed. The lines are shown here and may be edited with the same tag.`
                  : `${error.message}. Nothing was changed. Lines ${error.unseen.start}-${error.unseen.end} are shown here; line ${error.unseen.next} and others in the edit are still unseen, so read them with read_hashline before making this edit again.`,
              ...shown,
            };
          }
          const change =
            plan.kind === 'write'
              ? { name: 'write_file' as const, args: { path, text: plan.bytes.toString('utf8') } }
              : plan.kind === 'delete'
                ? { name: 'delete_file' as const, args: { path } }
                : { name: 'move_file' as const, args: { from: path, to: plan.to } };
          // Keep the evidence recheck and journaled mutation inside the same lease.
          // No individual textual operation has been applied before this point.
          const applied = await this.change(
            root,
            found.sessionId,
            { ...input, ...change },
            reads,
            cancellation,
            plan.beforeSha256,
            () => {
              this.hashlineScope(input);
            },
            authorizeDispatch,
          );
          entries?.delete(key);
          // A partial Hashline read/edit must not become a whole-file Pi write grant.
          reads.delete(path);
          if (plan.kind === 'move') {
            entries?.delete(JSON.stringify([input.executionId, plan.to]));
            reads.delete(plan.to);
          }
          return {
            ...applied,
            version: 1,
            tag: plan.tag,
            ops: plan.ops,
            ...(plan.firstChangedLine === undefined
              ? {}
              : { firstChangedLine: plan.firstChangedLine }),
          };
        });
      }
      case 'edit': {
        const args = PiEditInput.parse(input.args);
        return this.lease(root, async () => {
          const before = await this.requireRead(root, args.path, reads, true);
          const whole = reads.get(args.path) === before;
          const bytes = await textBytes(root, args.path);
          if (bytes.length > MAX_TEXT)
            throw new ToolRefusal('LIMIT_REACHED', 'files are at most 1 MiB');
          if (sha256(bytes) !== before)
            throw new ToolExecutionError(
              'tool_target_changed',
              'CAPABILITY_DENIED',
              `${args.path} changed since it was read`,
            );
          const text = decodeText(bytes, true);
          if (text === null) throw new ToolRefusal('CAPABILITY_DENIED', 'edit requires UTF-8 text');
          if (cancellation.aborted)
            throw new ToolRefusal('TARGET_TERMINAL', 'the task was cancelled');
          const edited = await this.edit({ ...args, text }, cancellation).catch((error) => {
            if (error instanceof DOMException && error.name === 'TimeoutError')
              throw new ToolExecutionError('tool_timeout', 'TARGET_TERMINAL');
            if (error instanceof PiEditError)
              throw new ToolRefusal('SCHEMA_INVALID', error.message);
            throw error;
          });
          // Recheck the read hash under the same lease after the worker returns.
          const applied = await this.change(
            root,
            found.sessionId,
            { ...input, name: 'write_file', args: { path: args.path, text: edited.text } },
            reads,
            cancellation,
            before,
            undefined,
            authorizeDispatch,
          );
          // An edit shows only what it replaced, so a file read in part stays read in part.
          if (!whole) {
            reads.delete(args.path);
            this.readRanges.get(reads)?.set(args.path, { hash: String(applied.sha256), spans: [] });
            return {
              ...applied,
              piResult: {
                content: edited.result.content,
                details: { ...edited.result.details, diff: '', patch: '' },
              },
            };
          }
          return { ...applied, piResult: edited.result };
        });
      }
      case 'list_files': {
        const query = typeof input.args.query === 'string' ? input.args.query : '';
        if (query && (query.length > 200 || /[\r\n\0]/.test(query)))
          throw new ToolRefusal('SCHEMA_INVALID', 'search one line at a time');
        const listed = await this.list(
          root,
          typeof input.args.path === 'string' ? safeFolder(input.args.path) : '',
          folder.isGit,
          'tool',
        ).catch((error: unknown) => {
          if (error instanceof WorkspaceError && error.code === 'TARGET_NOT_FOUND')
            throw new ToolRefusal('TARGET_NOT_FOUND', 'the folder is unavailable');
          if ((error as NodeJS.ErrnoException)?.code === 'ENOENT')
            throw new ToolRefusal('TARGET_NOT_FOUND', 'the folder is unavailable');
          throw error;
        });
        if (!query) {
          authorizeDispatch?.();
          return listed;
        }
        const needle = query.toLowerCase();
        const files: { path: string; bytes: number; match?: ReturnType<typeof firstMatch> }[] = [];
        const controller = new AbortController();
        const off = cancellation.onCancel(() => controller.abort());
        const check = () => {
          if (cancellation.aborted || controller.signal.aborted || this.disposing)
            throw new ToolRefusal('TARGET_TERMINAL', 'the task was cancelled');
        };
        try {
          const batches = this.contentBatches(
            root,
            listed.files,
            { query, caseSensitive: false, tool: true },
            check,
            controller.signal,
          );
          for await (const { batch, file } of batches) {
            if (batch.toolHit) {
              files.push(files.length < 20 ? { ...file, match: batch.toolHit } : file);
              continue;
            }
            const text = batch.candidate?.replace(/^\uFEFF/, '');
            if (!text) continue;
            const folded = text.toLowerCase();
            const index = folded.indexOf(needle);
            if (index >= 0)
              files.push(
                files.length < 20 ? { ...file, match: firstMatch(text, folded, index) } : file,
              );
          }
          check();
        } finally {
          off();
        }
        authorizeDispatch?.();
        return fileSearchResult(files, listed.files, listed.truncated, query);
      }
      case 'read':
      case 'read_file': {
        const rel = safeRelative(String(input.args.path));
        const kind = await assertPlainPath(root, rel);
        if (kind !== 'file') throw new ToolRefusal('TARGET_NOT_FOUND', `${rel} is not a file`);
        const bytes = await textBytes(root, rel);
        if (bytes.length > MAX_TEXT)
          throw new ToolRefusal('LIMIT_REACHED', `${rel} is larger than 1 MiB`);
        const text = decodeText(bytes);
        if (text === null) throw new ToolRefusal('CAPABILITY_DENIED', `${rel} is not UTF-8 text`);
        const hash = sha256(bytes);
        const shown = this.fileRead(name, rel, text, hash, input.args, reads, authorizeDispatch);
        this.recordRead(input, found.sessionId, rel, hash);
        return shown;
      }
      default:
        return this.lease(root, () =>
          this.change(
            root,
            found.sessionId,
            { ...input, name },
            reads,
            cancellation,
            undefined,
            undefined,
            authorizeDispatch,
          ),
        );
    }
  }

  /** Pi pages by line over the text it gets, so `read` returns all of it but counts as a range. */
  private fileRead(
    name: string,
    path: string,
    text: string,
    hash: string,
    args: Record<string, unknown>,
    reads: Map<string, string>,
    authorizeDispatch?: () => void,
  ) {
    if (name !== 'read') return this.fileRange(path, text, hash, args, reads, authorizeDispatch);
    const { start, end, readPage } = piLineRange(
      text,
      Number(args.offset ?? 1),
      Number(args.limit ?? 2000),
    );
    authorizeDispatch?.();
    this.observeRange(reads, path, hash, start, end, text.length);
    return { path, text, sha256: hash, readPage };
  }

  private fileRange(
    path: string,
    text: string,
    hash: string,
    args: Record<string, unknown>,
    reads: Map<string, string>,
    authorizeDispatch?: () => void,
  ) {
    const offset = args.offset ?? 0,
      limit = args.limit ?? 8192;
    if (
      !Number.isSafeInteger(offset) ||
      Number(offset) < 0 ||
      !Number.isSafeInteger(limit) ||
      Number(limit) < 1 ||
      Number(limit) > 8192
    )
      throw new ToolRefusal(
        'SCHEMA_INVALID',
        'offset must be nonnegative and limit must be 1–8192 Unicode characters',
      );
    const { start, end, total } = characterPage(text, Number(offset), Number(limit));
    if (Number(offset) > total)
      throw new ToolRefusal('SCHEMA_INVALID', 'offset exceeds the file length');
    authorizeDispatch?.();
    this.observeRange(reads, path, hash, start, end, text.length);
    return {
      path,
      text: text.slice(start, end),
      sha256: hash,
      offset,
      totalCharacters: total,
      complete: start === 0 && end === text.length,
      nextOffset: end < text.length ? Number(offset) + Number(limit) : null,
    };
  }

  private observeRange(
    reads: Map<string, string>,
    path: string,
    hash: string,
    start: number,
    end: number,
    total: number,
  ) {
    const ranges = this.readRanges.get(reads) ?? new Map();
    this.readRanges.set(reads, ranges);
    const previous = ranges.get(path);
    const spans: [number, number][] = [
      ...(previous?.hash === hash ? previous.spans : []),
      [start, end],
    ];
    spans.sort((a, b) => a[0] - b[0]);
    const merged: [number, number][] = [];
    for (const span of spans) {
      const last = merged.at(-1);
      if (last && span[0] <= last[1]) last[1] = Math.max(last[1], span[1]);
      else merged.push(span);
    }
    ranges.set(path, { hash, spans: merged });
    if (merged.length === 1 && merged[0]?.[0] === 0 && merged[0][1] === total)
      reads.set(path, hash);
  }

  private async list(
    root: string,
    folder: string,
    isGit: boolean,
    purpose: 'browse' | 'tool' = 'browse',
    signal?: AbortSignal,
  ) {
    const rel = folder ? safeRelative(folder) : '';
    if (rel) {
      await assertPlainPath(root, rel);
      if (!(await stat(join(root, rel))).isDirectory())
        throw new WorkspaceError('TARGET_NOT_FOUND', 'the folder is unavailable');
    }
    // Git's ignore rules keep dependencies and generated output out of the picker.
    const walk = isGit
      ? null
      : await this.folderPaths(root, rel, purpose === 'tool' ? FOLDER_VISIT_LIMIT : LIST_LIMIT);
    const out =
      walk?.paths ??
      (
        await git(
          root,
          [
            'ls-files',
            '-z',
            '--cached',
            '--others',
            '--exclude-standard',
            '--',
            rel ? `:(literal)${rel}` : '.',
          ],
          { signal },
        )
      ).stdout
        .toString('utf8')
        .split('\0')
        .filter(Boolean);
    const files: { path: string; bytes: number }[] = [];
    const paths = [...new Set(out)];
    const page = purpose === 'tool' ? listingPage(paths, rel) : paths.slice(0, LIST_LIMIT);
    const inspect = async (path: string) => {
      try {
        safeRelative(path);
        const bytes = await plainFileSize(root, path);
        if (typeof bytes === 'number') return { path, bytes };
      } catch {
        // Listed by git but already gone: not a file now.
      }
    };
    for (let i = 0; i < page.length; i += 16) {
      if (signal?.aborted) throw new ToolRefusal('TARGET_TERMINAL', 'file search was cancelled');
      const entries = await Promise.all(page.slice(i, i + 16).map(inspect));
      for (const entry of entries) if (entry) files.push(entry);
    }
    return { files, truncated: !!walk?.truncated || out.length > LIST_LIMIT };
  }

  /** Non-Git folders have the same bounded picker and never follow directory symlinks. */
  private async folderPaths(root: string, folder: string, limit = LIST_LIMIT) {
    const pending = [folder];
    const paths: string[] = [];
    let visited = 0;
    while (pending.length && paths.length <= limit && visited < FOLDER_VISIT_LIMIT) {
      const rel = pending.shift() as string;
      const dir = await opendir(join(root, rel));
      for await (const entry of dir) {
        if (++visited >= FOLDER_VISIT_LIMIT) break;
        const path = rel ? `${rel}/${entry.name}` : entry.name;
        try {
          safeRelative(path);
        } catch {
          continue;
        }
        if (entry.isDirectory()) pending.push(path);
        if (entry.isFile()) paths.push(path);
        if (paths.length > limit) break;
      }
    }
    return {
      paths,
      truncated: pending.length > 0 || visited >= FOLDER_VISIT_LIMIT || paths.length > limit,
    };
  }

  /**
   * What an existing file must look like before it may be changed: as this run read it. `partly`
   * accepts any range of it, for an edit, whose exact old text proves what it replaces.
   */
  private async requireRead(root: string, rel: string, reads: Map<string, string>, partly = false) {
    const current = sha256(await textBytes(root, rel));
    const range = partly ? this.readRanges.get(reads)?.get(rel)?.hash : undefined;
    const read = range === current ? range : (reads.get(rel) ?? range);
    if (!read) throw new ToolRefusal('REVISION_CONFLICT', `read ${rel} before changing it`);
    if (read !== current)
      throw new ToolRefusal('REVISION_CONFLICT', `${rel} changed since you read it; read it again`);
    return current;
  }

  private async change(
    root: string,
    sessionId: string,
    input: {
      name: 'list_files' | 'read_file' | 'write_file' | 'delete_file' | 'move_file';
      args: Record<string, unknown>;
      workspaceRef?: WorkspaceRef;
      runId: string;
      executionId: string;
      toolCallId: string;
    },
    reads: Map<string, string>,
    cancellation: ToolCancellation,
    expectedBefore?: string,
    validateAttempt?: () => void,
    authorizeDispatch?: () => void,
  ): Promise<Record<string, unknown>> {
    const now = () => this.clock.nowIso();
    const opId = `fileop_${randomUUID().slice(0, 12)}`;
    const plan = (
      kind: 'write' | 'delete' | 'move',
      path: string,
      toPath: string | null,
      before: string | null,
      after: string | null,
    ) =>
      this.db
        .prepare(
          `INSERT INTO file_operations (id, session_id, run_id, execution_id, tool_call_id, kind,
             path, to_path, before_hash, after_hash, state, detail, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'planned', NULL, ?, ?)`,
        )
        .run(
          opId,
          sessionId,
          input.runId,
          input.executionId,
          input.toolCallId,
          kind,
          path,
          toPath,
          before,
          after,
          now(),
          now(),
        );
    const settle = (state: 'applied' | 'failed' | 'uncertain', detail: string | null = null) =>
      this.db
        .prepare('UPDATE file_operations SET state = ?, detail = ?, updated_at = ? WHERE id = ?')
        .run(state, detail, now(), opId);
    const guard = () => {
      if (cancellation.aborted) throw new ToolRefusal('TARGET_TERMINAL', 'the task was cancelled');
      if (input.workspaceRef) this.worktreeOfRun(input.runId, input.workspaceRef);
      validateAttempt?.();
    };

    if (input.name === 'write_file') {
      const rel = safeRelative(String(input.args.path));
      const text = String(input.args.text ?? '');
      const bytes = Buffer.from(text, 'utf8');
      if (bytes.length > MAX_TEXT)
        throw new ToolRefusal('LIMIT_REACHED', 'files are at most 1 MiB');
      const kind = await assertPlainPath(root, rel);
      if (kind === 'other')
        throw new ToolRefusal('CAPABILITY_DENIED', `${rel} is not a plain file`);
      if (expectedBefore !== undefined) await expectFile(root, rel, expectedBefore);
      const before =
        expectedBefore ?? (kind === 'file' ? await this.requireRead(root, rel, reads) : null);
      const after = sha256(bytes);
      guard();
      plan('write', rel, null, before, after);
      let applied = false;
      let temporary: string | undefined;
      try {
        const full = join(root, rel);
        const parent = dirname(full);
        let staging = parent;
        while (staging !== root && !existsSync(staging)) staging = dirname(staging);
        await expectFile(root, rel, before);
        const mode = kind === 'file' ? (await stat(full)).mode : 0o644;
        temporary = join(staging, `.${basename(full)}.corral-${randomUUID().slice(0, 8)}`);
        await this.io.writeFile(temporary, bytes, { mode, flag: 'wx' });
        await expectFile(root, rel, before);
        guard();
        authorizeDispatch?.();
        if (staging !== parent) await mkdir(parent, { recursive: true });
        if (before === null) await this.io.link(temporary, full);
        else await this.io.rename(temporary, full);
        applied = true;
        settle('applied');
      } catch (error) {
        try {
          settle(
            applied ? 'uncertain' : 'failed',
            applied ? 'file changed but recording was not confirmed' : 'write did not complete',
          );
        } catch {
          /* A planned row becomes uncertain on recovery. */
        }
        if (error instanceof ToolRefusal || error instanceof ToolExecutionError) throw error;
        throw new ToolExecutionError(
          'tool_failed',
          'CAPABILITY_DENIED',
          applied ? `the change to ${rel} could not be recorded` : `could not write ${rel}`,
        );
      } finally {
        if (temporary) await rm(temporary, { force: true });
      }
      reads.set(rel, after);
      return { path: rel, sha256: after, bytes: bytes.length, created: kind === 'missing' };
    }

    if (input.name === 'delete_file') {
      const rel = safeRelative(String(input.args.path));
      if ((await assertPlainPath(root, rel)) !== 'file')
        throw new ToolRefusal('TARGET_NOT_FOUND', `${rel} is not a file`);
      const before = expectedBefore ?? (await this.requireRead(root, rel, reads));
      if (expectedBefore !== undefined) await expectFile(root, rel, expectedBefore);
      guard();
      plan('delete', rel, null, before, null);
      let applied = false;
      try {
        await expectFile(root, rel, before);
        guard();
        authorizeDispatch?.();
        await this.io.unlink(join(root, rel));
        applied = true;
        settle('applied');
      } catch (error) {
        try {
          settle(
            applied ? 'uncertain' : 'failed',
            applied ? 'file changed but recording was not confirmed' : 'delete did not complete',
          );
        } catch {
          /* Recovered as uncertain. */
        }
        if (error instanceof ToolRefusal || error instanceof ToolExecutionError) throw error;
        throw new ToolExecutionError(
          'tool_failed',
          'CAPABILITY_DENIED',
          `could not confirm deletion of ${rel}`,
        );
      }
      reads.delete(rel);
      return { path: rel, deleted: true };
    }

    const from = safeRelative(String(input.args.from));
    const to = safeRelative(String(input.args.to));
    if ((await assertPlainPath(root, from)) !== 'file')
      throw new ToolRefusal('TARGET_NOT_FOUND', `${from} is not a file`);
    if ((await assertPlainPath(root, to)) !== 'missing')
      throw new ToolRefusal('REVISION_CONFLICT', `${to} already exists`);
    const before = expectedBefore ?? (await this.requireRead(root, from, reads));
    if (expectedBefore !== undefined) await expectFile(root, from, expectedBefore);
    guard();
    plan('move', from, to, before, before);
    let applied = false;
    try {
      await expectFile(root, from, before);
      await expectFile(root, to, null);
      guard();
      authorizeDispatch?.();
      if (!existsSync(dirname(join(root, to))))
        await mkdir(dirname(join(root, to)), { recursive: true });
      await this.io.rename(join(root, from), join(root, to));
      applied = true;
      settle('applied');
    } catch (error) {
      try {
        settle(
          applied ? 'uncertain' : 'failed',
          applied ? 'file changed but recording was not confirmed' : 'move did not complete',
        );
      } catch {
        /* Recovered as uncertain. */
      }
      if (error instanceof ToolRefusal || error instanceof ToolExecutionError) throw error;
      throw new ToolExecutionError(
        'tool_failed',
        'CAPABILITY_DENIED',
        `could not confirm movement of ${from}`,
      );
    }
    reads.delete(from);
    reads.set(to, before);
    return { from, to, moved: true };
  }

  // ── helpers for review and integration ─────────────────────────────

  /** The session's working copy and the folder it came from, for the review service. */
  copyOf(sessionId: string): {
    createdBranch: string | null;
    baseCommit: string;
    worktree: string;
    root: string;
    baseTree: string;
    pinnedHeadTree: string | null;
    comparisonBaseCommit: string | null;
    reviewPrOrigin: ReviewPrOrigin | null;
    reviewedAt: string | null;
    reviewedTree: string | null;
    copyGeneration: number;
  } | null {
    const row = this.availableWorktree(sessionId) as
      | (WorktreeRow & { reviewed_at?: string | null })
      | null;
    if (!row) return null;
    const binding = this.db
      .prepare('SELECT * FROM workspace_bindings WHERE id = ?')
      .get(row.binding_id) as BindingRow | undefined;
    if (!binding) return null;
    const reviewOrigin = row.pinned_head_tree
      ? this.db
          .prepare<[string], { review_pr_origin_json: string | null }>(
            'SELECT review_pr_origin_json FROM work_sessions WHERE id=?',
          )
          .get(sessionId)?.review_pr_origin_json
      : null;
    return {
      worktree: row.worktree_path,
      createdBranch: row.created_branch,
      baseCommit: row.base_commit,
      root: binding.root_path,
      baseTree: row.base_tree,
      pinnedHeadTree: row.pinned_head_tree,
      comparisonBaseCommit: row.comparison_base_commit,
      reviewPrOrigin: reviewOrigin ? JSON.parse(reviewOrigin) : null,
      reviewedAt: row.reviewed_at ?? null,
      reviewedTree: row.reviewed_tree,
      copyGeneration: row.copy_generation,
    };
  }

  /** Paths that differ between two trees, with what happened to each. */
  async changedPaths(worktree: string, from: string, to: string, env?: Record<string, string>) {
    const raw = (
      await git(worktree, ['diff-tree', '-r', '-z', '--no-renames', '--name-status', from, to], {
        env,
      })
    ).stdout
      .toString('utf8')
      .split('\0');
    const out: { path: string; status: string }[] = [];
    for (let i = 0; i < raw.length - 1; i += 2) {
      if (raw[i] && raw[i + 1])
        out.push({ status: (raw[i] as string)[0] as string, path: raw[i + 1] as string });
    }
    return out;
  }

  async changedFileHashes(worktree: string, from: string, to: string) {
    const { stdout } = await git(worktree, [
      'diff-tree',
      '-r',
      '-z',
      '--no-renames',
      '--no-abbrev',
      '--raw',
      from,
      to,
      '--',
    ]);
    const entries = [...changedEntries(stdout.toString('utf8').split('\0'))];
    const ids = new Set<string>();
    for (const entry of entries) {
      entry.path = safeRelative(entry.path);
      if (entry.beforeBlob) ids.add(entry.beforeBlob);
      if (entry.afterBlob) ids.add(entry.afterBlob);
    }
    const hashes = await blobHashes(worktree, ids);
    return entries.map(({ path, status, beforeBlob, afterBlob }) => ({
      path,
      status,
      before: beforeBlob ? (hashes.get(beforeBlob) ?? null) : null,
      after: afterBlob ? (hashes.get(afterBlob) ?? null) : null,
    }));
  }

  /** A file's bytes in a tree, or null when the tree has no such file. */
  async blob(worktree: string, tree: string, path: string): Promise<Buffer | null> {
    try {
      return (await git(worktree, ['cat-file', 'blob', '--', `${tree}:${path}`])).stdout;
    } catch {
      return null;
    }
  }

  async observedTree(sessionId: string): Promise<string | null> {
    const row = this.worktree(sessionId);
    if (!row) return null;
    return gitText(row.worktree_path, [
      'rev-parse',
      '--verify',
      '--quiet',
      `refs/corral/${sessionId}/latest`,
    ]).catch(() => null);
  }

  /** The working copy's tree now, pinned as the session's latest. */
  async latestTree(sessionId: string): Promise<string | null> {
    const row = this.worktree(sessionId);
    if (!row) return null;
    const tree = await this.snapshotTree(row.worktree_path);
    await this.pin(row.worktree_path, `refs/corral/${sessionId}/latest`, tree);
    return tree;
  }

  fileOperations(sessionId: string, runId?: string, toolCallId?: string) {
    return this.db
      .prepare(
        `SELECT id, run_id, execution_id, tool_call_id, kind, path, to_path, state, detail, created_at
         FROM file_operations WHERE session_id = @sessionId AND (@runId IS NULL OR run_id = @runId)
         AND (@toolCallId IS NULL OR tool_call_id = @toolCallId) ORDER BY created_at DESC, rowid DESC LIMIT 500`,
      )
      .all({ sessionId, runId: runId ?? null, toolCallId: toolCallId ?? null }) as {
      id: string;
      run_id: string;
      execution_id: string;
      tool_call_id: string | null;
      kind: string;
      path: string;
      to_path: string | null;
      state: string;
      detail: string | null;
      created_at: string;
    }[];
  }
}

export { GitError };
