import {
  canonicalJson,
  PR_BODY_LIMIT_BYTES,
  type PrComparisonIdentity,
  PullRequestDetail,
  type PullRequestDetailQuery,
  PullRequestDiff,
  type PullRequestDiffQuery,
  PullRequestHead,
  type PullRequestMergeTarget,
  PullRequestTimeline,
  type PullRequestTimelineQuery,
  type RefreshPrEvidenceBlock,
} from '@corral/contracts';
import { redactCredentialsAndPaths, type WorkSession } from '@corral/core';
import type { Db } from '@corral/storage-sqlite';
import { z } from 'zod';
import { gitText } from '../files/git.ts';
import { WorkspaceError, type WorkspaceService } from '../files/service.ts';
import { activeGithubViewer, githubBinding } from '../github-work.ts';
import { bodySync, type PrBodyWriter } from './body.ts';
import { checkFailed, checkRunning, currentChecks } from './checks.ts';
import { limited, readDiff } from './diff.ts';
import { GhOutputLimit, type GhRunner, OUTPUT_LIMIT, repositoryReadFailure } from './gh.ts';
import { readTimeline } from './remarks.ts';
import { PrReadError } from './review-sessions.ts';
import { type PullRequestService, summarize } from './service.ts';
import { headInRepository } from './stack.ts';

const sha = PullRequestHead.shape.commit;
const actor = z.object({ login: z.string() });
const checkField = z
  .string()
  .nullish()
  .transform((value) => value ?? undefined);
const check = z
  .object({
    name: checkField,
    context: checkField,
    status: checkField,
    conclusion: checkField,
    state: checkField,
    detailsUrl: checkField,
    targetUrl: checkField,
    workflowName: checkField,
    startedAt: checkField,
    completedAt: checkField,
  })
  .partial();
const reference = z.object({
  number: z.int().positive(),
  url: z.string(),
  state: z.enum(['OPEN', 'MERGED', 'CLOSED']),
  headRefOid: sha,
  baseRefOid: sha,
  headRefName: z.string(),
  baseRefName: z.string(),
  headRepositoryOwner: actor.nullish(),
  headRepository: z.object({ name: z.string() }).nullish(),
});
const bodyReference = reference.extend({ body: z.string() });
const fileReference = reference.extend({ changedFiles: z.int().nonnegative() });
const header = reference.extend({
  title: z.string(),
  body: z.string(),
  isDraft: z.boolean(),
  updatedAt: z.iso.datetime(),
  additions: z.int().nonnegative(),
  deletions: z.int().nonnegative(),
  changedFiles: z.int().nonnegative(),
  statusCheckRollup: z.array(check).nullish(),
  reviewDecision: z.string().nullish(),
  mergeable: z.string(),
  author: actor.nullable(),
  labels: z.array(z.object({ name: z.string() })),
  reviewRequests: z.array(
    z.object({
      login: z.string().optional(),
      name: z.string().optional(),
      slug: z.string().optional(),
    }),
  ),
  latestReviews: z.array(z.object({ author: actor.nullable(), state: z.string() })),
});
type Reference = z.infer<typeof reference>;
type Deps = Parameters<typeof githubBinding>[0] & {
  session(id: string): WorkSession | null;
  db: Db;
  files: Pick<WorkspaceService, 'copyOf' | 'treeAsItStands'>;
  gh: GhRunner;
  writer: PrBodyWriter;
  service: PullRequestService;
  now(): string;
};
const conflict = () =>
  new WorkspaceError(
    'REVISION_CONFLICT',
    'The PR, account or working copy changed. Reload the PR.',
  );
const invalid = () => new PrReadError('read_failed');
const remoteTrees = z.object({ mergeBase: sha, baseTree: sha, headTree: sha });
type Trees = z.infer<typeof remoteTrees>;
async function comparisonTrees(
  root: string,
  ref: Pick<Reference, 'baseRefOid' | 'headRefOid'>,
  gh: GhRunner | undefined,
  repo: string,
): Promise<Trees | null> {
  const { baseRefOid: base, headRefOid: head } = ref;
  const mergeBase = await gitText(root, ['merge-base', '--all', base, head]).catch(() => '');
  if (sha.safeParse(mergeBase).success) {
    const tree = (id: string) => gitText(root, ['rev-parse', id + '^{tree}']).catch(() => '');
    const [baseTree, headTree] = await Promise.all([tree(mergeBase), tree(head)]);
    const parsed = remoteTrees.safeParse({ mergeBase, baseTree, headTree });
    if (parsed.success) return parsed.data;
  }
  if (!gh || mergeBase.includes('\n')) return null;
  try {
    const baseRead = await gh([
      'api',
      `repos/${repo}/compare/${base}...${head}?per_page=1`,
      '--jq',
      '{mergeBase:.merge_base_commit.sha,baseTree:.merge_base_commit.commit.tree.sha}',
    ]);
    const headRead = await gh(['api', `repos/${repo}/git/commits/${head}`, '--jq', '.tree.sha']);
    return remoteTrees.parse({ ...JSON.parse(baseRead.stdout), headTree: headRead.stdout.trim() });
  } catch (error) {
    if (
      error instanceof GhOutputLimit ||
      (error instanceof PrReadError && error.kind !== 'read_failed')
    )
      throw error;
    return null;
  }
}
export class PullRequestDetails {
  private readonly deps: Deps;
  constructor(deps: Deps) {
    this.deps = deps;
  }
  async canSettle(sessionId: string, target: PullRequestMergeTarget, verifyRemote: boolean) {
    try {
      const session = this.deps.session(sessionId);
      const copy = this.deps.files.copyOf(sessionId);
      if (
        !session ||
        session.archivedAt ||
        session.reviewPrOrigin ||
        !copy ||
        copy.copyGeneration !== target.copyGeneration
      )
        return false;
      const watch = this.deps.db
        .prepare(`SELECT 1 FROM pull_request_watches
      WHERE session_id=? AND lower(repository)=lower(?) AND number=? AND branch=? AND base=? AND copy_generation=?`)
        .get(
          sessionId,
          target.repository,
          target.number,
          target.head.branch,
          target.base.branch,
          target.copyGeneration,
        );
      if (!watch) return false;
      const input = { expectedRepository: target.repository, number: target.number };
      const scope = verifyRemote ? await this.scope(sessionId, input) : null;
      const observed = scope ? await scope.read(reference) : null;
      const ref = observed ?? { baseRefOid: target.base.commit, headRefOid: target.head.commit };
      if (ref.baseRefOid !== target.base.commit || ref.headRefOid !== target.head.commit)
        return false;
      const remote = await comparisonTrees(copy.root, ref, scope?.gh, target.repository);
      if (
        !remote ||
        copy.baseTree !== remote.baseTree ||
        (await this.deps.files.treeAsItStands(sessionId)) !== remote.headTree
      )
        return false;
      if (scope && observed) {
        if (
          !headInRepository(observed, target.repository) ||
          observed.headRefName !== target.head.branch ||
          observed.baseRefName !== target.base.branch
        )
          return false;
        await scope.finish(observed);
      }
      return true;
    } catch {
      return false;
    }
  }
  private async scope(sessionId: string, input: PullRequestDetailQuery) {
    const session = this.deps.session(sessionId);
    if (!session) throw new WorkspaceError('TARGET_NOT_FOUND', 'No such session');
    const repo = input.expectedRepository;
    const active = () => githubBinding(this.deps, session.projectId, repo);
    const binding = await active();
    if (!binding) throw conflict();
    const copy = this.deps.files.copyOf(sessionId);
    const clean = (text: string) =>
      redactCredentialsAndPaths(text, [binding.root, copy?.worktree ?? ''], {
        preserveLines: true,
      }).replace(/[\p{Cs}\0]/gu, '�');
    if (clean(repo) !== repo) throw invalid();
    const gh: GhRunner = async (args, stdin) => {
      const result = await this.deps.gh(args, stdin);
      if (result.truncated || Buffer.byteLength(result.stdout) > OUTPUT_LIMIT)
        throw new GhOutputLimit();
      if (result.code !== 0)
        throw new PrReadError(await repositoryReadFailure(this.deps.gh, result));
      return result;
    };
    const account = async () => {
      const id = (await activeGithubViewer(gh)).stdout.trim();
      if (!id || clean(id) !== id) throw invalid();
      return id;
    };
    const viewer = await account();
    if (input.expectedViewer && viewer !== input.expectedViewer) throw conflict();
    const read = async <
      T extends typeof header | typeof reference | typeof bodyReference | typeof fileReference,
    >(
      schema: T,
    ) => {
      const result = await gh([
        'pr',
        'view',
        String(input.number),
        '--repo',
        repo,
        '--json',
        Object.keys(schema.shape).join(','),
      ]);
      const parsed = schema.safeParse(JSON.parse(result.stdout));
      if (!parsed.success) throw invalid();
      const pr = parsed.data;
      if (
        pr.number !== input.number ||
        pr.url.toLowerCase() !== `https://github.com/${repo}/pull/${input.number}`.toLowerCase()
      )
        throw conflict();
      if (
        'expectedHeadSha' in input &&
        (pr.headRefOid !== input.expectedHeadSha ||
          !('expectedBaseSha' in input) ||
          pr.baseRefOid !== input.expectedBaseSha)
      )
        throw conflict();
      return pr as z.output<T>;
    };
    const finish = async (pr: Reference, verifyBody = false) => {
      const schema = verifyBody ? bodyReference : reference;
      if (canonicalJson(schema.parse(pr)) !== canonicalJson(await read(schema))) throw conflict();
      if (
        (await account()) !== viewer ||
        (await active())?.bindingId !== binding.bindingId ||
        this.deps.files.copyOf(sessionId)?.copyGeneration !== copy?.copyGeneration ||
        this.deps.session(sessionId)?.projectId !== session.projectId
      )
        throw conflict();
    };
    const common = (pr: Reference) => ({
      viewer,
      number: pr.number,
      repository: repo,
      headSha: pr.headRefOid,
      baseSha: pr.baseRefOid,
    });
    const compare = async (pr: Reference) => {
      const origin = session.reviewPrOrigin;
      const sameRepo = headInRepository(pr, repo);
      const review =
        origin?.number === pr.number && origin.repository.toLowerCase() === repo.toLowerCase();
      const branch = copy
        ? await gitText(copy.worktree, ['symbolic-ref', '--short', '-q', 'HEAD']).catch(() => '')
        : '';
      const watched = () =>
        copy &&
        sameRepo &&
        !origin &&
        !this.deps.session(sessionId)?.archivedAt &&
        branch === pr.headRefName &&
        this.deps.db
          .prepare(
            `SELECT 1 FROM pull_request_watches WHERE session_id=? AND lower(repository)=lower(?) AND number=? AND branch=? AND base=? AND copy_generation=? AND (ended_at IS NULL OR ?='MERGED')`,
          )
          .get(sessionId, repo, pr.number, branch, pr.baseRefName, copy.copyGeneration, pr.state);
      const context: PullRequestDetail['context'] = review
        ? 'review'
        : watched()
          ? 'author'
          : 'unlinked';
      const remote = await comparisonTrees(binding.root, pr, gh, repo);
      const tree =
        copy && context !== 'unlinked'
          ? await this.deps.files.treeAsItStands(sessionId).catch(() => null)
          : null;
      const local = tree && copy ? { baseTree: copy.baseTree, headTree: tree } : null;
      const moved =
        review &&
        (origin.headSha !== pr.headRefOid ||
          origin.baseSha !== pr.baseRefOid ||
          origin.baseRefName !== pr.baseRefName ||
          origin.headRefName !== pr.headRefName ||
          copy?.pinnedHeadTree !== tree);
      const status =
        !remote || !local
          ? 'unavailable'
          : moved || local.baseTree !== remote.baseTree || local.headTree !== remote.headTree
            ? 'stale'
            : 'matched';
      const comparison: PullRequestDetail['comparison'] = {
        local,
        remote,
        status,
        reason:
          context === 'unlinked'
            ? 'unlinked'
            : status === 'matched'
              ? null
              : status === 'stale'
                ? 'comparison_changed'
                : 'comparison_unavailable',
      };
      const identity: PrComparisonIdentity | null =
        copy &&
        remote &&
        status === 'matched' &&
        context === 'author' &&
        clean(branch) === branch &&
        clean(pr.baseRefName) === pr.baseRefName
          ? {
              viewer,
              copyGeneration: copy.copyGeneration,
              baseSha: pr.baseRefOid,
              headSha: pr.headRefOid,
              ...remote,
            }
          : null;
      return { context, comparison, identity, watched };
    };
    return { read, finish, common, compare, clean, gh, repo, copy };
  }
  async detail(id: string, input: PullRequestDetailQuery) {
    const scope = await this.scope(id, input);
    const { read, clean, compare, common, finish, repo } = scope;
    const row = await read(header);
    const raw = {
      ...row,
      headRepositoryOwner: row.headRepositoryOwner ?? undefined,
      headRepository: row.headRepository ?? undefined,
      statusCheckRollup: row.statusCheckRollup ?? [],
      reviewDecision: row.reviewDecision ?? '',
    };
    const pr = summarize(raw, row.headRefName);
    const { context, comparison, identity, watched } = await compare(row);
    const target = {
      repo,
      number: row.number,
      branch: row.headRefName,
      base: row.baseRefName,
      headSha: row.headRefOid,
    };
    const sync =
      identity && row.state === 'OPEN'
        ? await this.deps.writer.sync(id, target, { body: row.body, identity })
        : { ...bodySync('read_failed'), reason: comparison.reason ?? 'read_only' };
    const body = limited(clean(row.body), PR_BODY_LIMIT_BYTES);
    const reviewers = new Map<string, string>();
    for (const item of row.latestReviews)
      if (item.author) reviewers.set(clean(item.author.login), clean(item.state));
    for (const item of row.reviewRequests) {
      const name = item.login ?? item.name ?? item.slug;
      if (name) reviewers.set(clean(name), 'REQUESTED');
    }
    const offers = identity
      ? await this.deps.service.detailOffers(
          id,
          repo,
          identity.copyGeneration,
          raw,
          scope.gh,
          clean,
        )
      : {};
    await finish(row);
    if (identity && !watched()) throw conflict();
    if (identity && sync.status === 'section_removed') this.deps.writer.markRemoved(id, target);
    return PullRequestDetail.parse({
      ...common(row),
      context,
      comparison,
      comparisonIdentity: identity,
      sync,
      ...offers,
      pr: {
        ...pr,
        title: clean(pr.title),
        headRefName: clean(pr.headRefName),
        baseRefName: clean(pr.baseRefName),
      },
      author: row.author ? clean(row.author.login) : null,
      labels: row.labels.map((label) => clean(label.name)),
      reviewers: Array.from(reviewers, ([name, state]) => ({ name, state })),
      observedAt: this.deps.now(),
      updatedAt: row.updatedAt,
      additions: row.additions,
      deletions: row.deletions,
      changedFiles: row.changedFiles,
      currentChecks: currentChecks(raw.statusCheckRollup).map((check) => {
        const url = check.detailsUrl ?? check.targetUrl;
        return {
          name: clean(check.name ?? check.context ?? ''),
          workflow: check.workflowName ? clean(check.workflowName) : null,
          status: checkFailed(check) ? 'failed' : checkRunning(check) ? 'pending' : 'passed',
          url:
            url && url.startsWith('https://') && clean(url) === url && URL.canParse(url)
              ? url
              : null,
        };
      }),
      body: body.text,
      truncated: body.truncated,
      reason: body.truncated ? 'body_limit' : null,
    });
  }
  async timeline(id: string, input: PullRequestTimelineQuery) {
    const { read, finish, common, gh, clean } = await this.scope(id, input);
    const pr = await read(reference);
    const result = await readTimeline(gh, input, clean);
    await finish(pr);
    return PullRequestTimeline.parse({ ...common(pr), ...result });
  }
  async diff(id: string, input: PullRequestDiffQuery) {
    const { read, finish, common, gh, clean, compare, copy } = await this.scope(id, input);
    const pr = await read(fileReference);
    const { comparison } = await compare(pr);
    const local =
      comparison.status === 'matched' && copy && comparison.local
        ? { root: copy.worktree, ...comparison.local }
        : null;
    const result = await readDiff(
      gh,
      input,
      clean,
      local,
      pr.changedFiles,
      comparison.remote?.mergeBase ?? null,
    );
    await finish(pr);
    return PullRequestDiff.parse({ ...common(pr), ...result });
  }
  async author(
    id: string,
    input: PullRequestDetailQuery,
    expected?: Pick<RefreshPrEvidenceBlock, 'branch' | 'expectedHeadSha' | 'comparisonIdentity'>,
  ) {
    const { read, finish, compare, repo } = await this.scope(id, {
      expectedRepository: input.expectedRepository,
      number: input.number,
      expectedViewer: expected?.comparisonIdentity.viewer,
    });
    const pr = await read(bodyReference);
    const { identity, watched } = await compare(pr);
    if (
      !identity ||
      pr.state !== 'OPEN' ||
      (expected &&
        (pr.headRefName !== expected.branch ||
          pr.headRefOid !== expected.expectedHeadSha ||
          canonicalJson(identity) !== canonicalJson(expected.comparisonIdentity)))
    )
      throw conflict();
    await finish(pr, true);
    if (!watched()) throw conflict();
    return {
      body: pr.body,
      identity,
      target: {
        repo,
        number: pr.number,
        base: pr.baseRefName,
        branch: pr.headRefName,
        headSha: pr.headRefOid,
      },
    };
  }
}
