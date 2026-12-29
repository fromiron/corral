import { createHash, randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  DEFAULT_PR_BODY_SETTINGS,
  type DeletedPullRequestBranch,
  type ErrorCode,
  isGitBranchName,
  type MergedPullRequest,
  type OpenPullRequest,
  PR_BODY_LIMIT_BYTES,
  PrBlockFold,
  PrBlockInput,
  type PrBodySettings,
  type PrBodyWriteState,
  type PrOpenVia,
  type PrProofBrief,
  type PrSummaryOrigin,
  type PullRequestBaseOption,
  type PullRequestDraft,
  type PullRequestLineage,
  type PullRequestMergeTarget,
  type PullRequestPushCheck,
  type PullRequestSummary,
  type PullRequestView,
  type PullRequestWakeEvent,
} from '@corral/contracts';
import {
  locatePrBlock,
  neutralizePrMarkers,
  prBlockDigest,
  redactCredentials,
  redactCredentialsAndPaths,
  renderPrBlock,
  utf8Bytes,
  type WorkSession,
} from '@corral/core';
import { git, gitText } from '../files/git.ts';
import { resolveGitBranch } from '../files/user-git-refs.ts';
import { checkFailed, checkRunning, currentChecks } from './checks.ts';
import {
  decisionSection,
  type PullRequestEvidence,
  proofInBlock,
  proofSection,
  renderImageTable,
  replaceProofSection,
  unverifiedTesting,
  withBlock,
  withoutRecordedSections,
} from './evidence.ts';
import {
  type GhResult,
  type GhRunner,
  ghReadFailure,
  isGhSignedOut,
  parseGitHubRemote,
  prViewer,
  repositoryReadFailure,
} from './gh.ts';
import {
  consentChanged,
  draftImages,
  type ImageLinks,
  PrImagesError,
  type PullRequestImages,
  prepareImages,
} from './images.ts';
import { type PrCommandResult, prFailure } from './operations.ts';
import { promptInputCut } from './prompt.ts';
import { type CommentRead, readPullRequestRemarks } from './remarks.ts';
import {
  headInRepository,
  resolveStack,
  STACK_FIELDS,
  STACK_LIMIT,
  type StackPr,
  sameRepositoryOpen,
} from './stack.ts';
import type { PullRequestWatchContext, WatchedPr } from './watch.ts';

function checkBody(body: string) {
  if (Buffer.byteLength(body, 'utf8') > PR_BODY_LIMIT_BYTES)
    throw new PrImagesError('body_too_large', 'SCHEMA_INVALID');
  return body;
}

const digestOf = (text: string) =>
  createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex');
const DRAFTS_KEPT = 200;

export type OpenedSummaryOrigin = NonNullable<PrBlockInput['summaryOrigin']>;
export interface OpenedPullRequestBody {
  repo: string;
  sessionId: string;
  number: number;
  headSha: string;
  body: string;
  summaryOrigin: OpenedSummaryOrigin | null;
  input: PrBlockInput | null;
  captures: PrProofBrief['captures'];
}

export interface PullRequestDraftInput {
  base: string;
  head: string;
  commits: string;
  diffStat: string;
  diff: string;
}

interface CopyStart {
  createdBranch?: string | null;
  baseCommit?: string;
}
function atStart(copy: CopyStart, branch: string, head: string) {
  return copy.createdBranch === branch && copy.baseCommit === head;
}

export interface PullRequestDeps {
  canSettle?(id: string, target: PullRequestMergeTarget, verifyRemote: boolean): Promise<boolean>;
  reviewSession?(id: string): WorkSession | null;
  reviewView?(session: WorkSession, remote: boolean): Promise<PullRequestView>;
  copyOf(
    sessionId: string,
  ): (CopyStart & { worktree: string; root: string; copyGeneration: number }) | null;
  gh: GhRunner;
  draft(
    input: PullRequestDraftInput,
    context: { signal: AbortSignal; operationId: string; sessionId: string },
  ): Promise<{ title: string; body: string; model?: string | null } | null>;
  dataDir: string;
  blockInput?(sessionId: string, headTree: string): Promise<unknown> | unknown;
  bodySettings?(projectId: string): Promise<PrBodySettings> | PrBodySettings;
  recordOpened?(opened: OpenedPullRequestBody): Promise<void> | void;
  images?: PullRequestImages;
  projectOf?(sessionId: string): Promise<string | null>;
  imageSize?(sessionId: string, id: string): Promise<number>;
  image?(sessionId: string, id: string): Promise<Buffer>;
  evidence?(sessionId: string): Promise<PullRequestEvidence> | PullRequestEvidence;
  commentWatchStartedAt?(
    sessionId: string,
    context: PullRequestWatchContext,
    number: number,
  ): string | null;
  observe?(
    sessionId: string,
    context: PullRequestWatchContext,
    prs: RawPr[],
    source: 'screen' | 'server',
    open?: RawPr | null,
    comments?: CommentRead,
  ): Promise<unknown> | unknown;
  now(): string;
  hasPushed?(
    sessionId: string,
    generation: number,
    repository: string,
    branch: string,
    head: string,
  ): boolean;
  wakeLog?(sessionId: string, number: number): PullRequestWakeEvent[];
  evidenceBlock?(
    sessionId: string,
    number: number,
    repo: string,
  ): { state: PrBodyWriteState; headSha: string } | null;
  parentOf?(sessionId: string): Promise<{
    parentSessionId: string;
    parentTitle: string;
    forkCommit: string;
    baseTree: string;
  } | null>;
  left?(sessionId: string, branch: string | null): Promise<void> | void;
  ancestorsOf?(sessionId: string): Promise<Ancestor[]>;
  watched?(sessionId: string): { branch: string; number: number } | null;
}

export interface Ancestor {
  sessionId: string;
  title: string;
  decision: { decision: 'approved' | 'changes_requested'; stale: boolean } | null;
}
type Lineal = Ancestor & { branch: string | null };

export type PullRequestRead = 'screen' | 'server' | 'passive';

export type { PullRequestEvidence } from './evidence.ts';

export type OpenResult = { ok: true; pr: PullRequestSummary } | Refusal;
type Refusal = { ok: false; code: ErrorCode; message: string; reason?: string };

export interface RawPr extends WatchedPr {
  isDraft: boolean;
  title: string;
  headRefName?: string;
  baseRefOid?: string;
  baseRefName: string;
  updatedAt: string;
  headRepositoryOwner?: { login?: string };
  headRepository?: { name?: string };
}

const FIELDS =
  'number,url,state,isDraft,title,headRefName,headRefOid,baseRefName,baseRefOid,updatedAt,mergedAt,statusCheckRollup,reviewDecision,mergeable,comments,reviews,headRepositoryOwner,headRepository';
const BRANCH_LIMIT = 20;
const LOOKUP_LIMIT = 100;

type Failure = Extract<PullRequestView, { kind: 'gh_missing' | 'gh_signed_out' | 'read_failed' }>;
export function summarizeChecks(rollup: NonNullable<RawPr['statusCheckRollup']> = []) {
  const checks = { passed: 0, failed: 0, pending: 0 };
  const current = currentChecks(rollup);
  for (const check of current) {
    if (checkFailed(check)) checks.failed += 1;
    else if (checkRunning(check)) checks.pending += 1;
    else checks.passed += 1;
  }
  return current.length ? checks : null;
}

export function summarizeReview(decision: string | undefined) {
  const review = decision?.toLowerCase();
  return review === 'approved' || review === 'changes_requested' || review === 'review_required'
    ? review
    : null;
}

export const prTitle = (text: string, roots: string[] = []) =>
  redactCredentialsAndPaths(text, roots).replace(/\s+/g, ' ').trim();

export function summarize(raw: RawPr, branch: string, roots?: string[]): PullRequestSummary {
  return {
    number: raw.number,
    url: raw.url,
    title: prTitle(raw.title ?? '', roots),
    state: raw.state === 'MERGED' ? 'merged' : raw.state === 'CLOSED' ? 'closed' : 'open',
    isDraft: raw.isDraft,
    checks: summarizeChecks(raw.statusCheckRollup ?? []),
    review: summarizeReview(raw.reviewDecision),
    conflicting: raw.mergeable === 'CONFLICTING',
    headSha: raw.headRefOid,
    baseRefName: raw.baseRefName,
    headRefName: raw.headRefName ?? branch,
  };
}

function mergeRefusal(pr: RawPr) {
  if (pr.state !== 'OPEN' || pr.isDraft || pr.mergeable !== 'MERGEABLE')
    return prFailure('CAPABILITY_DENIED', 'not_mergeable');
  if (currentChecks(pr.statusCheckRollup ?? []).some((c) => checkFailed(c) || checkRunning(c)))
    return prFailure('CAPABILITY_DENIED', 'checks_not_passed');
  return null;
}

const exists = (cwd: string, ref: string) =>
  git(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).then(
    () => true,
    () => false,
  );
const count = async (cwd: string, range: string) =>
  Number(await gitText(cwd, ['rev-list', '--count', range]));
const isAncestor = (cwd: string, ancestor: string, of: string) =>
  git(cwd, ['merge-base', '--is-ancestor', ancestor, of]).then(
    () => true,
    () => false,
  );
const SHA = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const commitOf = (cwd: string, ref: string | null) =>
  ref
    ? gitText(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).then(
        (value) => (SHA.test(value) ? value : null),
        () => null,
      )
    : Promise.resolve(null);
const latestOf = (prs: readonly RawPr[]) =>
  [...prs].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
const branchAt = (worktree: string) =>
  gitText(worktree, ['symbolic-ref', '--short', '-q', 'HEAD']).catch(() => '');

interface Local extends PullRequestWatchContext, CopyStart {
  worktree: string;
  root: string;
  baseRef: string | null;
}

interface Pinned {
  base: string | null;
  remote: boolean;
  mergeBase: string | null;
}

interface KeptStack {
  branch: string;
  prs: StackPr[];
  complete: boolean;
  observedAt: string;
}

const conflict = (reason: string, message: string): Refusal => ({
  ok: false,
  code: 'REVISION_CONFLICT',
  reason,
  message,
});
const elsewhere = (local: Local, repository: string) =>
  local.repo.toLowerCase() !== repository.toLowerCase();
const NO_BRANCH: Refusal = {
  ok: false,
  code: 'TARGET_NOT_FOUND',
  message: 'no branch to open a PR from',
};
const MOVED_REPOSITORY = conflict(
  'repository_changed',
  'this copy pushes to another repository now',
);
const MOVED_BRANCH = conflict('branch_moved', 'the branch moved since the dialog opened');
const movedBase = (base: string) =>
  conflict('base_moved', `${base} moved since the draft compared against it`);

export class PullRequestService {
  private readonly deps: PullRequestDeps;
  private viewerId: string | undefined;
  private readonly remote = new Map<string, { local: Local; prs: RawPr[]; observedAt: string }>();
  private readonly defaults = new Map<string, string>();
  private readonly opened = new Map<string, OpenResult>();
  private readonly drafts = new Map<
    string,
    { summaryOrigin: PrSummaryOrigin; bodyDigest: string }
  >();
  private readonly stacks = new Map<string, KeptStack>();
  private readonly identified = new Map<string, { branch: string; number: number }>();

  constructor(deps: PullRequestDeps) {
    this.deps = deps;
  }

  private setViewer(id: string | undefined) {
    if (id !== undefined && this.viewerId === id) return;
    this.viewerId = id;
    this.remote.clear();
    this.stacks.clear();
  }

  async view(
    sessionId: string,
    readRemote: boolean,
    source: PullRequestRead = 'screen',
  ): Promise<PullRequestView> {
    const review = this.deps.reviewSession?.(sessionId);
    if (review)
      return source === 'screen' && this.deps.reviewView
        ? this.deps.reviewView(review, readRemote)
        : { kind: 'hidden', reason: 'detached' };
    const before = await this.local(sessionId);
    const on =
      'branch' in before
        ? before.branch
        : 'kind' in before && before.kind === 'hidden' && before.reason === 'detached'
          ? null
          : undefined;
    if (source !== 'passive' && on !== undefined) await this.deps.left?.(sessionId, on);
    if ('kind' in before) return before;
    let local = before;
    const ahead = () =>
      atStart(local, local.branch, local.head)
        ? 0
        : local.baseRef
          ? count(local.worktree, `${local.baseRef}..${local.head}`)
          : 1;
    const viewer = await prViewer(this.deps.gh);
    this.setViewer(viewer.id);
    if (viewer.kind)
      return (await ahead()) > 0
        ? { kind: viewer.kind, branch: local.branch }
        : { kind: 'hidden', reason: 'nothing_to_open', branch: local.branch };
    let kept = readRemote ? undefined : this.remote.get(sessionId);
    if (
      !(
        kept?.local.branch === local.branch &&
        kept.local.repo === local.repo &&
        kept.local.copyGeneration === local.copyGeneration
      )
    ) {
      const listed = await this.list(local, 'all');
      if (!('prs' in listed)) {
        if (listed.kind !== 'read_failed') this.setViewer(undefined);
        return (await ahead()) > 0
          ? { ...listed, branch: local.branch }
          : { kind: 'hidden', reason: 'nothing_to_open', branch: local.branch };
      }
      const branchPrs = await this.includeKnownBranchPrs(sessionId, local, listed);
      if (!('prs' in branchPrs)) {
        if (branchPrs.kind !== 'read_failed') this.setViewer(undefined);
        return { ...branchPrs, branch: local.branch };
      }
      const { prs } = branchPrs;
      const open = this.chosen(sessionId, local.branch, prs);
      const startedAt =
        open &&
        source === 'server' &&
        this.deps.commentWatchStartedAt?.(sessionId, local, open.number);
      const comments =
        startedAt && open
          ? {
              startedAt,
              result: await readPullRequestRemarks(this.deps.gh, local.repo, open.number).catch(
                () => null,
              ),
            }
          : undefined;
      const stack = source === 'screen' ? await this.readStack(local) : null;
      if (stack && 'kind' in stack) {
        this.setViewer(undefined);
        return { ...stack, branch: local.branch };
      }
      const verified = await prViewer(this.deps.gh);
      if (verified.id !== viewer.id) {
        this.setViewer(verified.id);
        return { kind: verified.kind ?? 'read_failed', branch: local.branch };
      }
      const current = await this.local(sessionId);
      if ('kind' in current) return current;
      if (
        this.viewerId !== viewer.id ||
        current.branch !== local.branch ||
        current.repo !== local.repo ||
        current.copyGeneration !== local.copyGeneration
      )
        return { kind: 'read_failed', branch: current.branch };
      local = current;
      kept = { local, prs, observedAt: this.deps.now() };
      this.remote.set(sessionId, kept);
      if (source === 'screen') {
        if (stack) this.stacks.set(sessionId, stack);
        else this.stacks.delete(sessionId);
      }
      if (source !== 'passive') {
        const selected = this.chosen(sessionId, local.branch, prs);
        await this.deps.observe?.(
          sessionId,
          local,
          prs,
          source,
          selected,
          selected?.number === open?.number ? comments : undefined,
        );
      }
    }
    const branch = local.branch;
    const { prs, observedAt } = kept;
    const observed = (number: number | undefined) => ({
      head: local.head,
      observedAt,
      wakes: number === undefined ? [] : (this.deps.wakeLog?.(sessionId, number) ?? []),
    });
    const open = this.chosen(sessionId, branch, prs);
    let found: Promise<Lineal[]> | undefined;
    const ancestors = () => {
      found ??= this.ancestors(sessionId);
      return found;
    };
    const lineage = await this.lineage(sessionId, local, ancestors, open);
    if (open) {
      const common =
        open.headRefOid === local.head
          ? local.head
          : await gitText(local.worktree, ['merge-base', open.headRefOid, local.head]).catch(
              () => null,
            );
      const push = open.headRefOid !== local.head && common === open.headRefOid;
      const { mergeTarget } = this.mergeOffer(local, open);
      const block = this.deps.evidenceBlock?.(sessionId, open.number, local.repo);
      return {
        kind: 'open',
        branch,
        base: local.base,
        pr: summarize(open, branch, [local.root, local.worktree]),
        ...(mergeTarget && (await this.deps.canSettle?.(sessionId, mergeTarget, false))
          ? { mergeTarget }
          : {}),
        push,
        ...(common && common !== local.head && !push ? { sync: true as const } : {}),
        ...observed(open.number),
        ...lineage,
        ...(block ? { evidenceBlock: block } : {}),
      };
    }
    const latest = latestOf(prs);
    const previous = latest ? summarize(latest, branch, [local.root, local.worktree]) : null;
    const { deleteTarget } = latest
      ? this.deleteOffer(sessionId, local, latest)
      : { deleteTarget: undefined };
    const action = (await ahead()) > 0 ? await this.action(local) : null;
    if (!action && !previous) return { kind: 'hidden', reason: 'nothing_to_open', branch };
    const baseOptions =
      action === 'open' || action === 'push_and_open'
        ? await this.baseChoices(sessionId, local, ancestors)
        : [];
    return {
      kind: 'none',
      branch,
      base: local.base,
      action,
      previous,
      ...(deleteTarget && (await this.deps.canSettle?.(sessionId, deleteTarget, false))
        ? { deleteTarget }
        : {}),
      ...(baseOptions.length > 1 ? { baseOptions } : {}),
      ...observed(previous?.number),
      ...lineage,
    };
  }

  private mergeOffer(local: Local, pr: RawPr) {
    if (
      !pr.headRefOid ||
      !pr.baseRefOid ||
      !SHA.test(pr.headRefOid) ||
      !SHA.test(pr.baseRefOid) ||
      !isGitBranchName(pr.baseRefName) ||
      !pr.headRefName ||
      pr.headRefName !== local.branch ||
      mergeRefusal(pr)
    )
      return {};
    return {
      mergeTarget: {
        repository: local.repo,
        number: pr.number,
        copyGeneration: local.copyGeneration,
        head: { branch: local.branch, commit: pr.headRefOid },
        base: { branch: pr.baseRefName, commit: pr.baseRefOid },
      },
    };
  }

  private deleteOffer(sessionId: string, local: Local, pr: RawPr) {
    if (
      pr.state !== 'MERGED' ||
      !pr.headRefOid ||
      !pr.baseRefOid ||
      !SHA.test(pr.headRefOid) ||
      !SHA.test(pr.baseRefOid) ||
      !isGitBranchName(pr.baseRefName) ||
      pr.headRefName !== local.branch ||
      pr.baseRefName === local.branch ||
      !this.deps.hasPushed?.(
        sessionId,
        local.copyGeneration,
        local.repo,
        local.branch,
        pr.headRefOid,
      )
    )
      return {};
    return {
      deleteTarget: {
        repository: local.repo,
        number: pr.number,
        copyGeneration: local.copyGeneration,
        head: { branch: local.branch, commit: pr.headRefOid },
        base: { branch: pr.baseRefName, commit: pr.baseRefOid },
      },
    };
  }

  async detailOffers(
    sessionId: string,
    repo: string,
    copyGeneration: number,
    pr: RawPr,
    gh: GhRunner,
    clean: (text: string) => string,
  ) {
    const local = await this.local(sessionId);
    if (
      'kind' in local ||
      elsewhere(local, repo) ||
      local.copyGeneration !== copyGeneration ||
      local.branch !== pr.headRefName
    )
      return {};
    if (pr.state !== 'OPEN') return this.deleteOffer(sessionId, local, pr);
    const listed = await gh([
      'pr',
      'list',
      '--repo',
      repo,
      '--state',
      'open',
      '--limit',
      String(STACK_LIMIT),
      '--json',
      STACK_FIELDS,
    ]);
    const rows: unknown = JSON.parse(listed.stdout);
    const prs = sameRepositoryOpen(rows, repo);
    const offer = this.mergeOffer(local, pr);
    if (!prs || !Array.isArray(rows)) return offer;
    const stack = resolveStack({
      branch: local.branch,
      defaultBranch: local.base,
      pending: null,
      complete: rows.length < STACK_LIMIT,
      prs: prs.filter(
        (item) =>
          item.url.toLowerCase() === `https://github.com/${repo}/pull/${item.number}`.toLowerCase(),
      ),
    });
    if (!stack) return offer;
    const lineage: PullRequestLineage = {
      parent: null,
      stack: {
        ...stack,
        root: stack.root ? clean(stack.root) : null,
        observedAt: this.deps.now(),
        layers: stack.layers.map((layer) => ({
          ...layer,
          branch: clean(layer.branch),
          session: null,
        })),
      },
    };
    return { ...offer, lineage };
  }

  async settlePullRequest(
    sessionId: string,
    target: PullRequestMergeTarget,
    action: 'merge' | 'delete-branch',
  ): Promise<PrCommandResult<MergedPullRequest | DeletedPullRequestBranch>> {
    if (this.deps.reviewSession?.(sessionId)) return prFailure('CAPABILITY_DENIED', 'review_copy');
    const local = await this.local(sessionId);
    if (
      'kind' in local ||
      elsewhere(local, target.repository) ||
      local.copyGeneration !== target.copyGeneration ||
      local.branch !== target.head.branch
    )
      return prFailure('REVISION_CONFLICT', 'branch_moved');
    const listed = await this.list(local, 'all');
    if (!('prs' in listed)) return prFailure('PULL_REQUEST_READ_FAILED', listed.kind);
    const branchPrs = await this.includeKnownBranchPrs(sessionId, local, listed);
    if (!('prs' in branchPrs)) return prFailure('PULL_REQUEST_READ_FAILED', branchPrs.kind);
    const pr =
      action === 'merge'
        ? this.chosen(sessionId, local.branch, branchPrs.prs)
        : branchPrs.prs.find((row) => row.number === target.number);
    if (
      pr?.number !== target.number ||
      pr.headRefName !== target.head.branch ||
      pr.headRefOid !== target.head.commit ||
      pr.baseRefName !== target.base.branch ||
      (action === 'merge' && pr.baseRefOid !== target.base.commit)
    )
      return prFailure('REVISION_CONFLICT', 'pr_changed');
    if (action === 'delete-branch') return this.deleteMergedBranch(sessionId, local, pr, target);
    const refused = mergeRefusal(pr);
    if (refused) return refused;
    if (!(await this.deps.canSettle?.(sessionId, target, true)))
      return prFailure('REVISION_CONFLICT', 'pr_changed');
    const result = await this.deps.gh([
      'api',
      '--method',
      'PUT',
      `repos/${local.repo}/pulls/${pr.number}/merge`,
      '-f',
      `sha=${target.head.commit}`,
      '-f',
      'merge_method=merge',
      '--jq',
      'select(.merged == true) | .sha',
    ]);
    if (result.code !== 0) return mutationFailure(result);
    const mergeCommit = result.stdout.trim();
    if (!SHA.test(mergeCommit)) return prFailure('REQUEST_OUTCOME_UNKNOWN', 'outcome_unknown');
    this.remote.delete(sessionId);
    return { ok: true, value: { number: pr.number, url: pr.url, mergeCommit } };
  }

  private async deleteMergedBranch(
    sessionId: string,
    local: Local,
    pr: RawPr,
    target: PullRequestMergeTarget,
  ): Promise<PrCommandResult<DeletedPullRequestBranch>> {
    if (
      pr.state !== 'MERGED' ||
      target.head.branch === target.base.branch ||
      !this.deps.hasPushed?.(
        sessionId,
        local.copyGeneration,
        local.repo,
        local.branch,
        target.head.commit,
      )
    )
      return prFailure('CAPABILITY_DENIED', 'branch_not_deletable');
    const details = await this.deps.gh([
      'repo',
      'view',
      local.repo,
      '--json',
      'id,defaultBranchRef',
    ]);
    if (details.code !== 0) return prFailure('PULL_REQUEST_READ_FAILED', ghReadFailure(details));
    const repo = JSON.parse(details.stdout) as { id?: string; defaultBranchRef?: { name: string } };
    if (!repo.id || !repo.defaultBranchRef?.name || repo.defaultBranchRef.name === local.branch)
      return prFailure('CAPABILITY_DENIED', 'branch_not_deletable');
    const children = await this.deps.gh([
      'pr',
      'list',
      '--repo',
      local.repo,
      '--state',
      'open',
      '--base',
      local.branch,
      '--limit',
      '1',
      '--json',
      'number',
    ]);
    if (children.code !== 0) return prFailure('PULL_REQUEST_READ_FAILED', ghReadFailure(children));
    const listed: unknown = JSON.parse(children.stdout);
    if (!Array.isArray(listed)) return prFailure('PULL_REQUEST_READ_FAILED', 'read_failed');
    if (listed.length) return prFailure('CAPABILITY_DENIED', 'branch_is_base');
    const heads = await this.list(local, 'open');
    if (!('prs' in heads)) return prFailure('PULL_REQUEST_READ_FAILED', heads.kind);
    if (!heads.complete || heads.prs.some((row) => row.number !== pr.number))
      return prFailure('CAPABILITY_DENIED', 'branch_in_use');
    if (!(await this.deps.canSettle?.(sessionId, target, true)))
      return prFailure('REVISION_CONFLICT', 'pr_changed');
    const query = 'mutation($input:UpdateRefsInput!){updateRefs(input:$input){clientMutationId}}';
    const ref = {
      name: `refs/heads/${local.branch}`,
      beforeOid: target.head.commit,
      afterOid: '0'.repeat(target.head.commit.length),
    };
    const result = await this.deps.gh(
      ['api', 'graphql', '--input', '-'],
      JSON.stringify({ query, variables: { input: { repositoryId: repo.id, refUpdates: [ref] } } }),
    );
    if (result.code !== 0) return mutationFailure(result);
    this.remote.delete(sessionId);
    return { ok: true, value: { number: pr.number, branch: local.branch } };
  }

  private async includeKnownBranchPrs(
    sessionId: string,
    local: Local,
    listed: { prs: RawPr[]; complete: boolean },
  ): Promise<{ prs: RawPr[] } | Failure> {
    if (listed.complete) return listed;
    const prs = [...listed.prs];
    const missing = new Set<number>();
    for (const known of [this.identified.get(sessionId), this.deps.watched?.(sessionId)])
      if (known?.branch === local.branch && !prs.some((pr) => pr.number === known.number))
        missing.add(known.number);
    for (const number of missing) {
      const direct = await this.viewNumber(local, number);
      if (direct === 'missing') continue;
      if ('kind' in direct) return direct;
      prs.unshift(direct);
    }
    return { prs };
  }

  private chosen(sessionId: string, branch: string, prs: readonly RawPr[]) {
    const open = prs.filter((pr) => pr.state === 'OPEN');
    const named = [this.identified.get(sessionId), this.deps.watched?.(sessionId)].find(
      (known) => known?.branch === branch && open.some((pr) => pr.number === known.number),
    );
    return open.find((pr) => pr.number === named?.number) ?? latestOf(open) ?? null;
  }

  private async readStack(local: Local): Promise<KeptStack | Failure | null> {
    const listed = await this.deps.gh([
      'pr',
      'list',
      '--repo',
      local.repo,
      '--state',
      'open',
      '--limit',
      String(STACK_LIMIT),
      '--json',
      STACK_FIELDS,
    ]);
    if (listed.code === 'missing' || isGhSignedOut(listed)) return { kind: ghReadFailure(listed) };
    let raw: unknown = null;
    try {
      raw = listed.code === 0 ? JSON.parse(listed.stdout) : null;
    } catch {}
    const prs = sameRepositoryOpen(raw, local.repo);
    if (!prs || !Array.isArray(raw)) return null;
    return {
      branch: local.branch,
      prs,
      complete: raw.length < STACK_LIMIT,
      observedAt: this.deps.now(),
    };
  }

  private keptStack(sessionId: string, local: Local) {
    const kept = this.stacks.get(sessionId);
    return kept?.branch === local.branch ? kept : null;
  }

  private async ancestors(sessionId: string): Promise<Lineal[]> {
    const found = (await this.deps.ancestorsOf?.(sessionId)) ?? [];
    return Promise.all(
      found.map(async (ancestor) => {
        const copy = this.deps.copyOf(ancestor.sessionId);
        return { ...ancestor, branch: (copy && (await branchAt(copy.worktree))) || null };
      }),
    );
  }

  private async lineage(
    sessionId: string,
    local: Local,
    ancestors: () => Promise<Lineal[]>,
    open: RawPr | null,
  ): Promise<{ lineage?: PullRequestLineage }> {
    const kept = this.keptStack(sessionId, local);
    if (!kept) return {};
    const known = await ancestors();
    const [parent] = known;
    const pendingBase =
      !open && parent?.branch && parent.branch !== local.base && parent.branch !== local.branch
        ? parent.branch
        : null;
    const own: StackPr | null =
      open && !kept.prs.some((pr) => pr.number === open.number)
        ? {
            number: open.number,
            url: open.url,
            isDraft: open.isDraft,
            headRefName: local.branch,
            headRefOid: SHA.test(open.headRefOid) ? open.headRefOid : null,
            baseRefName: open.baseRefName,
          }
        : null;
    const stack = resolveStack({
      prs: own ? [...kept.prs, own] : kept.prs,
      complete: kept.complete,
      defaultBranch: local.base,
      branch: local.branch,
      pending: pendingBase
        ? { base: pendingBase, commits: await this.ownCommits(sessionId, local) }
        : null,
    });
    if (!stack) return {};
    const sessionOf = (branch: string) => {
      const found = known.find((ancestor) => ancestor.branch === branch);
      return found
        ? { sessionId: found.sessionId, title: found.title, decision: found.decision }
        : null;
    };
    return {
      lineage: {
        stack: {
          ...stack,
          layers: stack.layers.map((layer) => ({
            ...layer,
            session: layer.current ? null : sessionOf(layer.branch),
          })),
          observedAt: kept.observedAt,
        },
        parent: parent
          ? { sessionId: parent.sessionId, title: parent.title, branch: parent.branch }
          : null,
      },
    };
  }

  private async ownCommits(sessionId: string, local: Local) {
    const parent = await this.deps.parentOf?.(sessionId);
    if (!parent || !SHA.test(parent.forkCommit)) return null;
    return (await isAncestor(local.worktree, parent.forkCommit, local.head))
      ? await count(local.worktree, `${parent.forkCommit}..${local.head}`).catch(() => null)
      : null;
  }

  private async baseChoices(
    sessionId: string,
    local: Local,
    ancestors = () => this.ancestors(sessionId),
  ): Promise<PullRequestBaseOption[]> {
    const choices: PullRequestBaseOption[] = [{ branch: local.base, parent: null }];
    const [parent] = await ancestors();
    const branch = parent?.branch;
    if (!parent || !branch || branch === local.base || branch === local.branch) return choices;
    const published =
      (await exists(local.worktree, `refs/remotes/origin/${branch}`)) ||
      Boolean(this.keptStack(sessionId, local)?.prs.some((pr) => pr.headRefName === branch));
    return published
      ? [...choices, { branch, parent: { sessionId: parent.sessionId, title: parent.title } }]
      : choices;
  }

  private async against(local: Local, base: string): Promise<Local> {
    if (base === local.base) return local;
    const ref = `refs/remotes/origin/${base}`;
    return { ...local, base, baseRef: (await exists(local.worktree, ref)) ? ref : null };
  }

  private async offered(sessionId: string, local: Local, base: string | undefined) {
    if (base === undefined || base === local.base) return local;
    if (!isGitBranchName(base) || base === local.branch) return null;
    const ref = `refs/remotes/origin/${base}`;
    if (await resolveGitBranch(local.worktree, ref).catch(() => null))
      return { ...local, base, baseRef: ref };
    return (await this.baseChoices(sessionId, local)).some((choice) => choice.branch === base)
      ? this.against(local, base)
      : null;
  }

  private async pinned(sessionId: string, local: Local): Promise<Pinned> {
    const listed = local.baseRef
      ? null
      : (this.keptStack(sessionId, local)?.prs.find((pr) => pr.headRefName === local.base)
          ?.headRefOid ?? null);
    const base = await commitOf(local.worktree, local.baseRef ?? listed);
    const mergeBase = base
      ? await gitText(local.worktree, ['merge-base', base, local.head]).then(
          (value) => (SHA.test(value) ? value : null),
          () => null,
        )
      : null;
    return {
      base,
      remote: base !== null && !local.baseRef?.startsWith('refs/heads/'),
      mergeBase,
    };
  }

  async branch(sessionId: string): Promise<string | null> {
    const copy = this.deps.copyOf(sessionId);
    return (copy && (await branchAt(copy.worktree))) || null;
  }

  async draft(
    sessionId: string,
    request: { signal: AbortSignal; operationId: string; base?: string; via?: PrOpenVia },
  ): Promise<PullRequestDraft> {
    const found = await this.local(sessionId);
    if ('kind' in found) throw new Error('this session has no branch to open a pull request from');
    const local = await this.offered(sessionId, found, request.base);
    if (!local) throw new Error('that base branch is not offered for this session');
    const { base: _base, via = 'dialog', ...context } = request;
    const pinned = await this.pinned(sessionId, local);
    const { mergeBase } = pinned;
    const log =
      pinned.base && mergeBase
        ? await gitText(local.worktree, [
            'log',
            '--format=%s%x1f%b%x1e',
            `${pinned.base}..${local.head}`,
          ]).catch(() => '')
        : '';
    const commits = log
      .split('\x1e')
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((entry) => {
        const [subject = '', body = ''] = entry.split('\x1f');
        return { subject: subject.trim(), body: body.trim() };
      });
    const head = { branch: local.branch, commit: local.head };
    const relative = (text: string) => {
      let out = text;
      for (const prefix of [local.worktree, local.root]) {
        out = out.split(`${prefix}/`).join('').split(prefix).join('.');
      }
      return out;
    };
    const asked = mergeBase
      ? {
          base: local.base,
          head: local.branch,
          commits: commits
            .map((commit) => `- ${commit.subject}${commit.body ? `\n  ${commit.body}` : ''}`)
            .join('\n')
            .slice(0, 20_000),
          diffStat: (
            await gitText(local.worktree, ['diff', '--stat', mergeBase, local.head]).catch(() => '')
          ).slice(0, 20_000),
          diff: (
            await gitText(local.worktree, ['diff', '--no-ext-diff', mergeBase, local.head]).catch(
              () => '',
            )
          ).slice(0, 60_000),
        }
      : null;
    const written = asked
      ? await this.deps.draft(asked, { ...context, sessionId }).catch(() => null)
      : null;
    const projectId = (await this.deps.projectOf?.(sessionId)) ?? null;
    const settings = await this.settings(projectId);
    const evidence =
      via === 'dialog' || settings.decisionOnOneClick
        ? ((await this.deps.evidence?.(sessionId)) ?? null)
        : null;
    const headTree = (await gitText(local.worktree, ['rev-parse', `${local.head}^{tree}`])).trim();
    const baseTree = mergeBase
      ? await gitText(local.worktree, ['rev-parse', mergeBase + '^{tree}']).then(
          (tree) => tree.trim(),
          () => null,
        )
      : null;
    const comparison = {
      repository: local.repo,
      base: local.base,
      head,
      mergeBase,
      baseTree,
      headTree,
    };
    const imageInfo =
      this.deps.images && projectId && via === 'dialog'
        ? {
            proofImages: draftImages(
              await this.deps.images.inspectDestination(projectId, local.branch),
              evidence?.proof,
              comparison,
            ),
          }
        : {};
    const prPaths = await this.prPaths(local.worktree, mergeBase, local.head);
    const decision = evidence?.decision
      ? neutralizePrMarkers(
          redactCredentialsAndPaths(relative(decisionSection(evidence.decision)), []),
        )
      : null;
    const withRecords = async (summary: string, summaryOrigin: PrSummaryOrigin) => {
      const { render } = await this.blockRenderer(sessionId, settings, {
        headSha: local.head,
        headTree,
        baseTree,
        prPaths,
        summaryOrigin: { ...summaryOrigin, editedBeforeOpen: null },
      });
      const person = [
        neutralizePrMarkers(redactCredentials(relative(summary))),
        ...(decision ? [decision] : []),
      ].join('\n\n');
      const block =
        PrBlockFold.options
          .map((fold) => render(fold))
          .find(
            (text) => text === null || utf8Bytes(`${person}\n\n${text}`) <= PR_BODY_LIMIT_BYTES,
          ) ?? null;
      const body = block ? `${person}\n\n${block}` : person;
      const blockDigest = block ? prBlockDigest(block) : null;
      if (blockDigest) {
        this.drafts.set(JSON.stringify([sessionId, blockDigest]), {
          summaryOrigin,
          bodyDigest: digestOf(body),
        });
        for (const key of this.drafts.keys()) {
          if (this.drafts.size <= DRAFTS_KEPT) break;
          this.drafts.delete(key);
        }
      }
      return { body, summaryOrigin, blockDigest };
    };
    const inherited = await this.inherited(sessionId, local, pinned);
    const drafted = {
      head,
      base: local.base,
      repository: local.repo,
      mergeBase,
      ...imageInfo,
      ...inherited,
    };
    const title = written?.title.split('\n')[0]?.trim();
    if (written && title && asked)
      return {
        title: prTitle(relative(title)),
        ...(await withRecords(withoutRecordedSections(written.body), {
          source: 'model',
          model: written.model?.trim().slice(0, 500) || null,
          inputCut: promptInputCut(asked),
        })),
        ...drafted,
        source: 'model',
      };
    return {
      title: prTitle(relative(commits[0]?.subject || local.branch)),
      ...(await withRecords(
        mergeBase
          ? `## Summary\n\n${commits.map((commit) => `- ${commit.subject}`).join('\n')}`
          : `## Summary\n\nThe comparison with ${local.base} is not available in this copy, so no commits or changes are listed.`,
        { source: 'commits', model: null, inputCut: false },
      )),
      ...drafted,
      source: 'commits',
    };
  }

  private async settings(projectId: string | null | undefined): Promise<PrBodySettings> {
    if (!projectId || !this.deps.bodySettings) return DEFAULT_PR_BODY_SETTINGS;
    try {
      return await this.deps.bodySettings(projectId);
    } catch {
      return DEFAULT_PR_BODY_SETTINGS;
    }
  }

  private async prPaths(worktree: string, mergeBase: string | null, head: string) {
    if (!mergeBase) return [];
    const listed = await gitText(worktree, [
      'diff',
      '--name-only',
      '-z',
      '--no-ext-diff',
      mergeBase,
      head,
    ]).catch(() => '');
    return listed.split('\0').filter(Boolean);
  }

  private async blockRenderer(
    sessionId: string,
    settings: PrBodySettings,
    at: {
      headSha: string;
      headTree: string;
      baseTree: string | null;
      prPaths: readonly string[];
      summaryOrigin: OpenedSummaryOrigin | null;
    },
  ) {
    let stored: unknown = null;
    try {
      stored = (await this.deps.blockInput?.(sessionId, at.headTree)) ?? null;
    } catch {
      stored = null;
    }
    const parsed = PrBlockInput.safeParse(stored);
    const input = parsed.success
      ? {
          ...parsed.data,
          proofBrief:
            parsed.data.proofBrief.state === 'ready'
              ? {
                  ...parsed.data.proofBrief,
                  value: {
                    ...parsed.data.proofBrief.value,
                    comparison: { baseTree: at.baseTree, headTree: at.headTree },
                  },
                }
              : parsed.data.proofBrief,
          summaryOrigin: at.summaryOrigin,
        }
      : null;
    return {
      input,
      render: (fold: PrBlockFold) =>
        renderPrBlock(input, settings, { headSha: at.headSha, prPaths: at.prPaths, fold }),
    };
  }

  private async inherited(
    sessionId: string,
    local: Local,
    pinned: Pinned,
  ): Promise<Pick<PullRequestDraft, 'inheritedFromParent'>> {
    const parent = await this.deps.parentOf?.(sessionId);
    if (!parent || !SHA.test(parent.forkCommit) || !SHA.test(parent.baseTree)) return {};
    if (!(await isAncestor(local.worktree, parent.forkCommit, local.head))) return {};
    const commits =
      pinned.remote && pinned.base
        ? await count(local.worktree, `${pinned.base}..${parent.forkCommit}`).catch(() => null)
        : null;
    return { inheritedFromParent: { ...parent, commits } };
  }

  private settledOpen(sessionId: string, key: string, pr: PullRequestSummary): OpenResult {
    const result: OpenResult = { ok: true, pr };
    this.opened.set(key, result);
    this.remote.delete(sessionId);
    this.identified.set(sessionId, { branch: pr.headRefName, number: pr.number });
    return result;
  }

  async reconcileOpen(sessionId: string, request: OpenPullRequest): Promise<OpenResult> {
    const unknown = prFailure('REQUEST_OUTCOME_UNKNOWN', 'outcome_unknown');
    const copy = this.deps.copyOf(sessionId);
    if (!copy) return unknown;
    const url = await gitText(copy.root, ['config', '--get', 'remote.origin.url']).catch(() => '');
    const remote = parseGitHubRemote(url);
    if (
      !remote ||
      `${remote.owner}/${remote.name}`.toLowerCase() !== request.repository.toLowerCase()
    )
      return unknown;
    const { branch, commit } = request.head;
    const listed = await this.list({ repo: request.repository, branch }, 'open', request.base);
    if (!('prs' in listed)) return unknown;
    const made = listed.prs.find(
      (pr) => pr.state === 'OPEN' && pr.baseRefName === request.base && pr.headRefOid === commit,
    );
    if (!made) return unknown;
    return this.settledOpen(
      sessionId,
      JSON.stringify([sessionId, request.operationId]),
      summarize(made, branch, [copy.root, copy.worktree]),
    );
  }

  async open(sessionId: string, request: OpenPullRequest): Promise<OpenResult> {
    if (this.deps.reviewSession?.(sessionId))
      return {
        ok: false,
        code: 'CAPABILITY_DENIED',
        message: 'This PR review is observation only',
      };
    const key = JSON.stringify([sessionId, request.operationId]);
    const settled = this.opened.get(key);
    if (settled) return settled;
    try {
      checkBody(request.body);
      const projectId = await this.deps.projectOf?.(sessionId);
      const run = () => this.openOnce(sessionId, request, key, projectId);
      if (!projectId || !this.deps.images || !request.proofImages || !proofInBlock(request.body))
        return await run();
      return await this.deps.images.withDestination(projectId, run);
    } catch (error) {
      if (error instanceof PrImagesError)
        return { ok: false, code: error.code, reason: error.reason, message: error.message };
      throw error;
    }
  }

  async checkPush(
    sessionId: string,
    request: PullRequestPushCheck,
  ): Promise<{ ok: true } | Refusal> {
    if (this.deps.reviewSession?.(sessionId))
      return {
        ok: false,
        code: 'CAPABILITY_DENIED',
        message: 'This PR review is observation only',
      };
    const copy = this.deps.copyOf(sessionId);
    if (!copy) return NO_BRANCH;
    const url = await gitText(copy.root, ['config', '--get', 'remote.origin.url']).catch(() => '');
    const github = parseGitHubRemote(url);
    if (!github) return MOVED_REPOSITORY;
    const repo = `${github.owner}/${github.name}`;
    if (repo.toLowerCase() !== request.repository.toLowerCase()) return MOVED_REPOSITORY;
    const pushUrls = (
      await gitText(copy.worktree, ['remote', 'get-url', '--push', '--all', 'origin']).catch(
        () => '',
      )
    )
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    if (
      !pushUrls.length ||
      pushUrls.some((pushUrl) => {
        const target = parseGitHubRemote(pushUrl);
        return (
          !target ||
          `${target.owner}/${target.name}`.toLowerCase() !== request.repository.toLowerCase()
        );
      })
    )
      return MOVED_REPOSITORY;
    const branch = await branchAt(copy.worktree);
    if (!branch) return MOVED_BRANCH;
    const head = await gitText(copy.worktree, ['rev-parse', 'HEAD']).catch(() => '');
    if (branch !== request.head.branch || head !== request.head.commit) return MOVED_BRANCH;
    const localDefault = await this.localDefaultBranch(copy.root);
    if (localDefault === branch || request.base === branch || atStart(copy, branch, head))
      return MOVED_BRANCH;
    if (!localDefault) {
      const remoteRef = `refs/remotes/origin/${request.base}`;
      const hasRemote = await resolveGitBranch(copy.worktree, remoteRef).catch(() => null);
      const found: Local = {
        ...copy,
        repo,
        branch,
        head,
        base: request.base,
        baseRef: hasRemote ? remoteRef : null,
      };
      const inStack = Boolean(
        this.keptStack(sessionId, found)?.prs.some((pr) => pr.headRefName === request.base),
      );
      if (!hasRemote && !inStack)
        return conflict('base_unavailable', `${request.base} is not offered as the base`);
      if (request.mergeBase === head) return MOVED_BRANCH;
      if ((await this.pinned(sessionId, found)).mergeBase !== request.mergeBase)
        return movedBase(request.base);
      return { ok: true };
    }
    const baseRef = (await exists(copy.worktree, `refs/remotes/origin/${localDefault}`))
      ? `refs/remotes/origin/${localDefault}`
      : (await exists(copy.worktree, `refs/heads/${localDefault}`))
        ? `refs/heads/${localDefault}`
        : null;
    const found: Local = {
      ...copy,
      repo,
      branch,
      head,
      base: localDefault,
      baseRef,
    };
    const local = await this.compared(sessionId, found, request);
    return 'ok' in local ? local : { ok: true };
  }

  private async compared(
    sessionId: string,
    found: Local,
    request: PullRequestPushCheck,
  ): Promise<Local | Refusal> {
    if (
      found.branch !== request.head.branch ||
      found.head !== request.head.commit ||
      atStart(found, found.branch, found.head)
    )
      return MOVED_BRANCH;
    const local = await this.offered(sessionId, found, request.base);
    if (!local) return conflict('base_unavailable', `${request.base} is not offered as the base`);
    if (request.mergeBase === found.head) return MOVED_BRANCH;
    if ((await this.pinned(sessionId, local)).mergeBase !== request.mergeBase)
      return movedBase(request.base);
    return local;
  }

  private async openOnce(
    sessionId: string,
    request: OpenPullRequest,
    key: string,
    projectId?: string | null,
  ): Promise<OpenResult> {
    const settled = this.opened.get(key);
    if (settled) return settled;
    const found = await this.local(sessionId);
    if ('kind' in found) return NO_BRANCH;
    if (elsewhere(found, request.repository)) return MOVED_REPOSITORY;
    const base = request.base;
    const settle = (pr: PullRequestSummary) => this.settledOpen(sessionId, key, pr);
    if (found.branch === request.head.branch) {
      const into = await this.list(found, 'open', base);
      if (!('prs' in into)) return refused(into);
      const same = into.prs.filter((pr) => pr.state === 'OPEN' && pr.baseRefName === base);
      const made = same.find((pr) => pr.headRefOid === request.head.commit);
      if (made) return settle(summarize(made, found.branch, [found.root, found.worktree]));
      if (same.length) return MOVED_BRANCH;
      if (into.complete) {
        const any = await this.list(found, 'open');
        if (!('prs' in any)) return refused(any);
        const other = any.prs.find((pr) => pr.state === 'OPEN' && pr.baseRefName !== base);
        if (other)
          return conflict('other_base', `an open PR for this branch targets ${other.baseRefName}`);
      }
    }
    const local = await this.compared(sessionId, found, request);
    if ('ok' in local) return local;
    const remote = (path: string, field: string) =>
      this.deps.gh(['api', `repos/${local.repo}/${path}`, '--jq', field]);
    const headRead = await remote(`commits/${encodeURIComponent(local.branch)}`, '.sha');
    const absent =
      headRead.code === 1 &&
      /\bHTTP 404\b|No commit found for SHA.*\bHTTP 422\b/i.test(headRead.stderr ?? '');
    const remoteHead = absent ? null : headRead.stdout.trim();
    if (remoteHead !== null && (headRead.code !== 0 || !SHA.test(remoteHead)))
      return refused({ kind: ghReadFailure(headRead) });
    if (remoteHead && remoteHead !== local.head)
      return conflict('head_moved', 'the remote PR head moved since the dialog opened');
    const compared = remoteHead
      ? await remote(
          `compare/${encodeURIComponent(local.base)}...${local.head}`,
          '.merge_base_commit | .sha + " " + .commit.tree.sha',
        )
      : null;
    if (compared && compared.code !== 0) return refused({ kind: ghReadFailure(compared) });
    const [remoteMergeBase, remoteBaseTree] = compared?.stdout.trim().split(' ') ?? [];
    const verified = remoteMergeBase && SHA.test(remoteMergeBase) ? remoteMergeBase : null;
    if (compared && !verified) return refused({ kind: 'read_failed' });
    if (verified && request.mergeBase !== null && verified !== request.mergeBase)
      return movedBase(base);

    const tree = await gitText(local.worktree, ['rev-parse', local.head + '^{tree}']).then(
      (value) => value.trim(),
      () => '',
    );
    const headTree = remoteHead ? tree : '';
    const baseTree = verified && remoteBaseTree && SHA.test(remoteBaseTree) ? remoteBaseTree : null;
    const at = locatePrBlock(request.body);
    const known =
      at.kind === 'one' &&
      tree &&
      request.blockDigest &&
      prBlockDigest(at.block) === request.blockDigest
        ? this.drafts.get(JSON.stringify([sessionId, request.blockDigest]))
        : undefined;
    const summaryOrigin = known
      ? { ...known.summaryOrigin, editedBeforeOpen: digestOf(request.body) !== known.bodyDigest }
      : null;
    const rendered =
      known && at.kind === 'one'
        ? await this.blockRenderer(sessionId, await this.settings(projectId), {
            headSha: local.head,
            headTree: tree,
            baseTree,
            prPaths: await this.prPaths(local.worktree, request.mergeBase, local.head),
            summaryOrigin,
          })
        : null;
    const render = rendered?.render;
    const refreshed = (fold: PrBlockFold) => {
      if (!render || at.kind !== 'one') return request.body;
      const text = withBlock(request.body, at, render(fold));
      return !headTree && proofInBlock(text) ? unverifiedTesting(text) : text;
    };
    let captures: { placeholder: ImageLinks[]; publish(): Promise<ImageLinks[]> } | null = null;
    let capturePairs: NonNullable<PullRequestDraft['proofImages']>['eligiblePairs'] = [];
    let withTable = (text: string, _links: ImageLinks[]) => text;
    const consent = request.proofImages;
    if (consent && proofInBlock(request.body)) {
      const images = this.deps.images;
      const inspection =
        projectId && images ? await images.inspectDestination(projectId, local.branch) : null;
      if (inspection?.errorReason) throw new PrImagesError(inspection.errorReason);
      const evidence = await this.deps.evidence?.(sessionId);
      const comparison = {
        repository: local.repo,
        base: local.base,
        head: request.head,
        mergeBase: request.mergeBase,
        baseTree,
        headTree,
      };
      const section = evidence?.proof
        ? proofSection(evidence.proof, comparison)
        : '## Proof Brief\n\nComparison unavailable: source_drift';
      const size = this.deps.imageSize;
      const image = this.deps.image;
      if (!images || !projectId || !inspection || !baseTree || !headTree || !size || !image)
        throw consentChanged();
      const info = draftImages(inspection, evidence?.proof, comparison);
      if (info.unavailableReason === 'uncommitted' || info.unavailableReason === 'base_differs')
        throw new PrImagesError(info.unavailableReason, 'REVISION_CONFLICT');
      const ids = info.eligiblePairs.map((p) => [p.baseCaptureId, p.headCaptureId]);
      const destination = info.destination;
      if (
        !destination ||
        info.consentFingerprint !== consent.consentFingerprint ||
        JSON.stringify(ids) !== JSON.stringify(consent.pairCaptureIds)
      )
        throw consentChanged();
      capturePairs = info.eligiblePairs;
      withTable = (text, links) =>
        replaceProofSection(
          text,
          section + '\n\n' + renderImageTable(info.eligiblePairs, links, baseTree, headTree),
        );
      const kept = images.receipt(sessionId, request.operationId, consent.consentFingerprint);
      if (kept) captures = { placeholder: kept, publish: async () => kept };
      else {
        const prepared = await prepareImages(
          sessionId,
          info.eligiblePairs,
          baseTree,
          headTree,
          size,
          image,
        );
        captures = {
          placeholder: prepared.links(destination.repository, '0'.repeat(40)),
          publish: async () => {
            const commit = await images.uploadPairs(
              projectId,
              local.branch,
              inspection,
              headTree,
              prepared.files,
            );
            const urls = prepared.links(destination.repository, commit);
            images.record(
              sessionId,
              request.operationId,
              consent.consentFingerprint,
              inspection,
              commit,
              urls,
            );
            return urls;
          },
        };
      }
    }
    const fitted = (render ? PrBlockFold.options : (['full'] as const))
      .map((fold) => {
        const text = refreshed(fold);
        const attach = captures !== null && proofInBlock(text);
        return {
          text,
          attach,
          sized: attach && captures ? withTable(text, captures.placeholder) : text,
        };
      })
      .find((candidate) => utf8Bytes(candidate.sized) <= PR_BODY_LIMIT_BYTES);
    let body =
      fitted?.text ??
      (render && at.kind === 'one' ? withBlock(request.body, at, null) : request.body);
    let uploaded = false;
    let uploadedCaptures: PrProofBrief['captures'] = null;
    if (fitted?.attach && captures) {
      const links = await captures.publish();
      body = withTable(fitted.text, links);
      uploaded = true;
      uploadedCaptures = {
        headSha: local.head,
        pairs: capturePairs.flatMap((pair, index) => {
          const link = links[index];
          return link
            ? [{ ...link, scenarioId: pair.scenarioId, pixelDiffRatio: pair.pixelDiffRatio }]
            : [];
        }),
      };
    }
    await mkdir(this.deps.dataDir, { recursive: true, mode: 0o700 });
    const bodyFile = join(this.deps.dataDir, `pr-body-${randomUUID()}.md`);
    await writeFile(bodyFile, body, { mode: 0o600 });
    let created: GhResult;
    try {
      created = await this.deps.gh([
        'pr',
        'create',
        '--repo',
        local.repo,
        '--head',
        local.branch,
        '--base',
        local.base,
        '--title',
        request.title,
        '--body-file',
        bodyFile,
      ]);
    } finally {
      await rm(bodyFile, { force: true });
    }
    if (uploaded && created.code !== 0) {
      const unknown = created.code === 'timeout';
      throw new PrImagesError(
        unknown ? 'pr_outcome_unknown_after_upload' : 'pr_create_failed_after_upload',
        unknown ? 'REQUEST_OUTCOME_UNKNOWN' : 'POLICY_ERROR',
        unknown
          ? 'Captures were uploaded. PR creation is unconfirmed.'
          : 'Captures were uploaded. GitHub could not create the PR.',
      );
    }
    if (created.code === 'timeout')
      return {
        ok: false,
        code: 'REQUEST_OUTCOME_UNKNOWN',
        message: 'gh did not finish; read the branch again to see whether the PR opened',
      };
    if (created.code !== 0) {
      if (created.code === 'missing' || isGhSignedOut(created))
        return refused({ kind: ghReadFailure(created) });
      return {
        ok: false,
        code: 'POLICY_ERROR',
        message: (created.stderr ?? '').trim().split('\n')[0]?.slice(0, 300) || 'GitHub refused',
      };
    }
    const after = await this.list(local, 'open', local.base);
    const made =
      'prs' in after
        ? after.prs.find(
            (pr) =>
              pr.state === 'OPEN' && pr.baseRefName === local.base && pr.headRefOid === local.head,
          )
        : undefined;
    const record = (number: number) => {
      const renderedInput = rendered?.input ?? null;
      const input =
        renderedInput?.proofBrief.state === 'ready' && uploadedCaptures
          ? {
              ...renderedInput,
              proofBrief: {
                ...renderedInput.proofBrief,
                value: { ...renderedInput.proofBrief.value, captures: uploadedCaptures },
              },
            }
          : renderedInput;
      try {
        void Promise.resolve(
          this.deps.recordOpened?.({
            repo: local.repo,
            sessionId,
            number,
            headSha: local.head,
            body,
            summaryOrigin,
            input,
            captures: uploadedCaptures,
          }),
        ).catch(() => {});
      } catch {}
    };
    if (made) {
      record(made.number);
      return settle(summarize(made, local.branch, [local.root, local.worktree]));
    }
    const url = created.stdout.trim().split('\n').at(-1) ?? '';
    const number = Number(/\/pull\/(\d+)/.exec(url)?.[1]);
    if (!number || !('prs' in after) || after.prs.length)
      return {
        ok: false,
        code: 'REQUEST_OUTCOME_UNKNOWN',
        message: uploaded
          ? 'Captures were uploaded. PR creation is unconfirmed.'
          : 'the new PR was not found',
        ...(uploaded ? { reason: 'pr_outcome_unknown_after_upload' } : {}),
      };
    record(number);
    return settle({
      number,
      url,
      title: prTitle(request.title, [local.root, local.worktree]),
      state: 'open',
      isDraft: false,
      checks: null,
      review: null,
      conflicting: false,
      headSha: null,
      baseRefName: local.base,
      headRefName: local.branch,
    });
  }

  private async action(local: Local) {
    const tracking = `refs/remotes/origin/${local.branch}`;
    if (!(await exists(local.worktree, tracking))) return 'push_and_open' as const;
    const ahead = await count(local.worktree, `${tracking}..HEAD`);
    const behind = await count(local.worktree, `HEAD..${tracking}`);
    if (behind > 0) return 'sync' as const;
    return ahead > 0 ? ('push_and_open' as const) : ('open' as const);
  }

  private async list(
    local: Pick<Local, 'repo' | 'branch'>,
    state: 'all' | 'open',
    base?: string,
  ): Promise<{ prs: RawPr[]; complete: boolean } | Failure> {
    const limit = state === 'all' ? BRANCH_LIMIT : LOOKUP_LIMIT;
    const listed = await this.deps.gh([
      'pr',
      'list',
      '--repo',
      local.repo,
      '--head',
      local.branch,
      ...(base === undefined ? [] : ['--base', base]),
      '--state',
      state,
      '--limit',
      String(limit),
      '--json',
      FIELDS,
    ]);
    if (listed.code !== 0) return { kind: await repositoryReadFailure(this.deps.gh, listed) };
    try {
      const value = JSON.parse(listed.stdout) as unknown;
      if (!Array.isArray(value)) return { kind: 'read_failed' };
      const prs = (value as RawPr[]).filter((pr) => headInRepository(pr, local.repo));
      if (prs.some((pr) => (state === 'open' || pr.headRefName) && pr.headRefName !== local.branch))
        return { kind: 'read_failed' };
      return { prs, complete: value.length < limit };
    } catch {
      return { kind: 'read_failed' };
    }
  }

  private async local(sessionId: string): Promise<Local | Extract<PullRequestView, object>> {
    const copy = this.deps.copyOf(sessionId);
    if (!copy) return { kind: 'hidden', reason: 'no_paddock' };
    const branch = await branchAt(copy.worktree);
    const url = await gitText(copy.root, ['config', '--get', 'remote.origin.url']).catch(() => '');
    const github = parseGitHubRemote(url);
    if (!github) return { kind: 'hidden', reason: 'not_github', ...(branch ? { branch } : {}) };
    const repo = `${github.owner}/${github.name}`;
    if (!branch) return { kind: 'hidden', reason: 'detached' };
    const head = await gitText(copy.worktree, ['rev-parse', 'HEAD']);
    const base = await this.defaultBranch(copy.root, repo);
    if (typeof base !== 'string') {
      const unpushed = Number(
        await gitText(copy.worktree, ['rev-list', '--count', 'HEAD', '--not', '--remotes=origin']),
      );
      return unpushed > 0
        ? { ...base, branch }
        : { kind: 'hidden', reason: 'nothing_to_open', branch };
    }
    if (base === branch) return { kind: 'hidden', reason: 'default_branch', branch };
    const baseRef = (await exists(copy.worktree, `refs/remotes/origin/${base}`))
      ? `refs/remotes/origin/${base}`
      : (await exists(copy.worktree, `refs/heads/${base}`))
        ? `refs/heads/${base}`
        : null;
    return { ...copy, repo, branch, head, base, baseRef };
  }

  private async viewNumber(local: Local, number: number): Promise<RawPr | 'missing' | Failure> {
    const viewed = await this.deps.gh([
      'pr',
      'view',
      String(number),
      '--repo',
      local.repo,
      '--json',
      FIELDS,
    ]);
    if (viewed.code !== 0) {
      const kind = await repositoryReadFailure(this.deps.gh, viewed);
      const stderr = viewed.stderr ?? '';
      if (
        kind === 'read_failed' &&
        typeof viewed.code === 'number' &&
        /\b(HTTP\s+404|no pull requests found|Could not resolve to a PullRequest)\b/i.test(stderr)
      )
        return 'missing';
      return { kind };
    }
    try {
      const value = JSON.parse(viewed.stdout) as unknown;
      if (!value || typeof value !== 'object' || Array.isArray(value))
        return { kind: 'read_failed' };
      const pr = value as RawPr;
      if (
        pr.number !== number ||
        !headInRepository(pr, local.repo) ||
        (pr.headRefName && pr.headRefName !== local.branch)
      )
        return 'missing';
      return pr;
    } catch {
      return { kind: 'read_failed' };
    }
  }

  private async localDefaultBranch(root: string): Promise<string | null> {
    const known = this.defaults.get(root);
    if (known) return known;
    const local = await gitText(root, [
      'symbolic-ref',
      '--short',
      '-q',
      'refs/remotes/origin/HEAD',
    ]).catch(() => '');
    const name = local.startsWith('origin/') ? local.slice('origin/'.length) : '';
    if (name) this.defaults.set(root, name);
    return name || null;
  }

  private async defaultBranch(root: string, repo: string): Promise<string | Failure> {
    const local = await this.localDefaultBranch(root);
    if (local) return local;
    const viewed = await this.deps.gh(['repo', 'view', repo, '--json', 'defaultBranchRef']);
    if (viewed.code !== 0) return { kind: await repositoryReadFailure(this.deps.gh, viewed) };
    let name = '';
    try {
      name =
        (JSON.parse(viewed.stdout) as { defaultBranchRef?: { name?: string } }).defaultBranchRef
          ?.name ?? '';
    } catch {
      return { kind: 'read_failed' };
    }
    if (!name) return { kind: 'read_failed' };
    this.defaults.set(root, name);
    return name;
  }
}

function refused(reason: Failure): OpenResult {
  return {
    ok: false,
    code: 'CAPABILITY_DENIED',
    reason: reason.kind,
    message:
      reason.kind === 'gh_missing'
        ? 'install the GitHub CLI (gh)'
        : reason.kind === 'gh_signed_out'
          ? 'run gh auth login'
          : 'GitHub could not be read',
  };
}

function mutationFailure(result: GhResult) {
  if (result.code === 'missing' || isGhSignedOut(result))
    return prFailure('CAPABILITY_DENIED', ghReadFailure(result));
  if (result.code === 'timeout' || !/\bHTTP 4\d\d\b/i.test(result.stderr ?? ''))
    return prFailure('REQUEST_OUTCOME_UNKNOWN', 'outcome_unknown');
  return prFailure('REVISION_CONFLICT', 'remote_refused');
}
