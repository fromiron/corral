import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  type ErrorCode,
  hasProofBriefHeading,
  type OpenPullRequest,
  type PullRequestBaseOption,
  type PullRequestDraft,
  type PullRequestLineage,
  type PullRequestSummary,
  type PullRequestView,
  type PullRequestWakeEvent,
} from '@corral/contracts';
import { git, gitText } from '../files/git.ts';
import {
  decisionSection,
  type PullRequestEvidence,
  proofSection,
  renderImageTable,
  replaceProofSection,
  testingSection,
  unverifiedTesting,
  withoutRecordedSections,
} from './evidence.ts';
import { type GhResult, type GhRunner, isGhSignedOut, parseGitHubRemote } from './gh.ts';
import {
  consentChanged,
  draftImages,
  type ImageLinks,
  PrImagesError,
  type PullRequestImages,
  prepareImages,
} from './images.ts';
import {
  resolveStack,
  STACK_FIELDS,
  STACK_LIMIT,
  type StackPr,
  sameRepositoryOpen,
} from './stack.ts';

function checkBody(body: string) {
  if (Buffer.byteLength(body, 'utf8') > 65_536)
    throw new PrImagesError('body_too_large', 'SCHEMA_INVALID');
  return body;
}

export interface PullRequestDraftInput {
  base: string;
  head: string;
  commits: string;
  diffStat: string;
  diff: string;
}

export interface PullRequestDeps {
  copyOf(sessionId: string): { worktree: string; root: string } | null;
  gh: GhRunner;
  draft(
    input: PullRequestDraftInput,
    context: { signal: AbortSignal; operationId: string; sessionId: string },
  ): Promise<{ title: string; body: string } | null>;
  dataDir: string;
  images?: PullRequestImages;
  projectOf?(sessionId: string): Promise<string | null>;
  imageSize?(sessionId: string, id: string): Promise<number>;
  image?(sessionId: string, id: string): Promise<Buffer>;
  evidence?(sessionId: string): Promise<PullRequestEvidence> | PullRequestEvidence;
  observe?(
    sessionId: string,
    context: { branch: string; base: string },
    prs: RawPr[],
    source: 'screen' | 'server',
  ): Promise<void> | void;
  now(): string;
  wakeLog?(sessionId: string, number: number): PullRequestWakeEvent[];
  parentOf?(sessionId: string): Promise<{
    parentSessionId: string;
    parentTitle: string;
    forkCommit: string;
    baseTree: string;
  } | null>;
  left?(sessionId: string, branch: string | null): Promise<void> | void;
  ancestorsOf?(sessionId: string): Promise<Ancestor[]>;
}

export interface Ancestor {
  sessionId: string;
  title: string;
  decision: { decision: 'approved' | 'changes_requested'; stale: boolean } | null;
}
type Lineal = Ancestor & { branch: string | null };

export type PullRequestRead = 'screen' | 'server' | 'passive';

export type { PullRequestEvidence } from './evidence.ts';

export type OpenResult =
  | { ok: true; pr: PullRequestSummary }
  | { ok: false; code: ErrorCode; message: string; reason?: string };

export interface RawPr {
  number: number;
  url: string;
  state: string;
  isDraft: boolean;
  title: string;
  headRefName?: string;
  headRefOid: string;
  baseRefName: string;
  updatedAt: string;
  statusCheckRollup?: {
    __typename?: string;
    status?: string;
    conclusion?: string;
    state?: string;
  }[];
  reviewDecision?: string;
  mergeable?: string;
  comments?: unknown[];
  reviews?: unknown[];
}

const FIELDS =
  'number,url,state,isDraft,title,headRefName,headRefOid,baseRefName,updatedAt,statusCheckRollup,reviewDecision,mergeable,comments,reviews';
const FAILED = new Set([
  'FAILURE',
  'TIMED_OUT',
  'CANCELLED',
  'ACTION_REQUIRED',
  'STARTUP_FAILURE',
  'ERROR',
]);
const PENDING = new Set(['PENDING', 'EXPECTED', 'QUEUED', 'IN_PROGRESS', 'WAITING', 'REQUESTED']);

type Failure = Extract<PullRequestView, { kind: 'gh_missing' | 'gh_signed_out' | 'read_failed' }>;
const failure = (result: GhResult): Failure =>
  result.code === 'missing'
    ? { kind: 'gh_missing' }
    : isGhSignedOut(result)
      ? { kind: 'gh_signed_out' }
      : { kind: 'read_failed' };

export function summarize(raw: RawPr, branch: string): PullRequestSummary {
  const rollup = raw.statusCheckRollup ?? [];
  const checks = { passed: 0, failed: 0, pending: 0 };
  for (const check of rollup) {
    const outcome = (check.conclusion || check.state || '').toUpperCase();
    const status = (check.status ?? '').toUpperCase();
    if (FAILED.has(outcome)) checks.failed += 1;
    else if ((status && status !== 'COMPLETED') || PENDING.has(outcome)) checks.pending += 1;
    else checks.passed += 1;
  }
  const review = raw.reviewDecision?.toLowerCase();
  return {
    number: raw.number,
    url: raw.url,
    title: raw.title,
    state: raw.state === 'MERGED' ? 'merged' : raw.state === 'CLOSED' ? 'closed' : 'open',
    isDraft: raw.isDraft,
    checks: rollup.length ? checks : null,
    review:
      review === 'approved' || review === 'changes_requested' || review === 'review_required'
        ? review
        : null,
    conflicting: raw.mergeable === 'CONFLICTING',
    headSha: raw.headRefOid,
    baseRefName: raw.baseRefName,
    headRefName: raw.headRefName ?? branch,
  };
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
const branchAt = (worktree: string) =>
  gitText(worktree, ['symbolic-ref', '--short', '-q', 'HEAD']).catch(() => '');

interface Local {
  worktree: string;
  root: string;
  repo: string;
  branch: string;
  head: string;
  base: string;
  baseRef: string | null;
}

interface KeptStack {
  branch: string;
  prs: StackPr[];
  complete: boolean;
  observedAt: string;
}

const conflict = (reason: string, message: string): OpenResult => ({
  ok: false,
  code: 'REVISION_CONFLICT',
  reason,
  message,
});

export class PullRequestService {
  private readonly deps: PullRequestDeps;
  private readonly remote = new Map<string, { branch: string; prs: RawPr[]; observedAt: string }>();
  private readonly defaults = new Map<string, string>();
  private readonly opened = new Map<string, OpenResult>();
  private readonly stacks = new Map<string, KeptStack>();

  constructor(deps: PullRequestDeps) {
    this.deps = deps;
  }

  async view(
    sessionId: string,
    readRemote: boolean,
    source: PullRequestRead = 'screen',
  ): Promise<PullRequestView> {
    const local = await this.local(sessionId);
    const on =
      'branch' in local
        ? local.branch
        : 'kind' in local && local.kind === 'hidden' && local.reason === 'detached'
          ? null
          : undefined;
    if (source !== 'passive' && on !== undefined) await this.deps.left?.(sessionId, on);
    if ('kind' in local) return local;
    const branch = local.branch;
    const ahead = local.baseRef ? await count(local.worktree, `${local.baseRef}..HEAD`) : 1;
    let kept = readRemote ? undefined : this.remote.get(sessionId);
    if (kept?.branch !== branch) {
      const listed = await this.list(local, 'all');
      if (!Array.isArray(listed))
        return ahead > 0
          ? { ...listed, branch }
          : { kind: 'hidden', reason: 'nothing_to_open', branch };
      kept = { branch, prs: listed, observedAt: this.deps.now() };
      this.remote.set(sessionId, kept);
      if (source !== 'passive')
        await this.deps.observe?.(sessionId, { branch, base: local.base }, listed, source);
      if (source === 'screen') await this.readStack(sessionId, local);
    }
    const { prs, observedAt } = kept;
    const observed = (number: number | undefined) => ({
      head: local.head,
      observedAt,
      wakes: number === undefined ? [] : (this.deps.wakeLog?.(sessionId, number) ?? []),
    });
    const open = prs.find((pr) => pr.state === 'OPEN');
    let found: Promise<Lineal[]> | undefined;
    const ancestors = () => {
      found ??= this.ancestors(sessionId);
      return found;
    };
    const lineage = await this.lineage(sessionId, local, ancestors, Boolean(open));
    if (open) {
      const push =
        open.headRefOid !== local.head &&
        (await isAncestor(local.worktree, open.headRefOid, 'HEAD'));
      return {
        kind: 'open',
        branch,
        base: local.base,
        pr: summarize(open, branch),
        push,
        ...observed(open.number),
        ...lineage,
      };
    }
    const latest = [...prs].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
    const previous = latest ? summarize(latest, branch) : null;
    const action = ahead > 0 ? await this.action(local) : null;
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
      ...(baseOptions.length > 1 ? { baseOptions } : {}),
      ...observed(previous?.number),
      ...lineage,
    };
  }

  private async readStack(sessionId: string, local: Local) {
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
    let raw: unknown = null;
    try {
      raw = listed.code === 0 ? JSON.parse(listed.stdout) : null;
    } catch {}
    const prs = sameRepositoryOpen(raw, local.repo);
    if (!prs || !Array.isArray(raw)) {
      this.stacks.delete(sessionId);
      return;
    }
    this.stacks.set(sessionId, {
      branch: local.branch,
      prs,
      complete: raw.length < STACK_LIMIT,
      observedAt: this.deps.now(),
    });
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
    opened: boolean,
  ): Promise<{ lineage?: PullRequestLineage }> {
    const kept = this.keptStack(sessionId, local);
    if (!kept) return {};
    const known = await ancestors();
    const [parent] = known;
    const pendingBase =
      !opened && parent?.branch && parent.branch !== local.base && parent.branch !== local.branch
        ? parent.branch
        : null;
    const stack = resolveStack({
      prs: kept.prs,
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
    return (await this.baseChoices(sessionId, local)).some((choice) => choice.branch === base)
      ? this.against(local, base)
      : null;
  }

  private mergeBaseOf(local: Local) {
    return local.baseRef
      ? gitText(local.worktree, ['merge-base', local.baseRef, local.head]).then(
          (value) => (SHA.test(value.trim()) ? value.trim() : null),
          () => null,
        )
      : Promise.resolve(null);
  }

  async branch(sessionId: string): Promise<string | null> {
    const copy = this.deps.copyOf(sessionId);
    return (copy && (await branchAt(copy.worktree))) || null;
  }

  async draft(
    sessionId: string,
    request: { signal: AbortSignal; operationId: string; base?: string },
  ): Promise<PullRequestDraft> {
    const found = await this.local(sessionId);
    if ('kind' in found) throw new Error('this session has no branch to open a pull request from');
    const local = await this.offered(sessionId, found, request.base);
    if (!local) throw new Error('that base branch is not offered for this session');
    const { base: _base, ...context } = request;
    const range = local.baseRef ? `${local.baseRef}..HEAD` : 'HEAD~20..HEAD';
    const log = await gitText(local.worktree, ['log', '--format=%s%x1f%b%x1e', range]).catch(
      () => '',
    );
    const commits = log
      .split('\x1e')
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((entry) => {
        const [subject = '', body = ''] = entry.split('\x1f');
        return { subject: subject.trim(), body: body.trim() };
      });
    const diffRange = local.baseRef ? `${local.baseRef}...HEAD` : 'HEAD';
    const diffStat = await gitText(local.worktree, ['diff', '--stat', diffRange]).catch(() => '');
    const diff = await gitText(local.worktree, ['diff', '--no-ext-diff', diffRange]).catch(
      () => '',
    );
    const head = { branch: local.branch, commit: local.head };
    const relative = (text: string) => {
      let out = text;
      for (const prefix of [local.worktree, local.root]) {
        out = out.split(`${prefix}/`).join('').split(prefix).join('.');
      }
      return out;
    };
    const written = await this.deps
      .draft(
        {
          base: local.base,
          head: local.branch,
          commits: commits
            .map((commit) => `- ${commit.subject}${commit.body ? `\n  ${commit.body}` : ''}`)
            .join('\n')
            .slice(0, 20_000),
          diffStat: diffStat.slice(0, 20_000),
          diff: diff.slice(0, 60_000),
        },
        { ...context, sessionId },
      )
      .catch(() => null);
    const evidence = (await this.deps.evidence?.(sessionId)) ?? null;
    const headTree = (await gitText(local.worktree, ['rev-parse', `${local.head}^{tree}`])).trim();
    const mergeBase = await this.mergeBaseOf(local);
    const baseTree = mergeBase
      ? await gitText(local.worktree, ['rev-parse', mergeBase + '^{tree}']).catch(() => null)
      : null;
    const comparison = { base: local.base, baseTree, headTree };
    const projectId = await this.deps.projectOf?.(sessionId);
    const imageInfo =
      this.deps.images && projectId
        ? {
            proofImages: draftImages(
              await this.deps.images.inspectDestination(projectId, local.branch),
              evidence?.proof,
              comparison,
            ),
          }
        : {};
    const withRecords = (summary: string) =>
      relative(
        [
          summary,
          ...(evidence?.decision ? [decisionSection(evidence.decision)] : []),
          testingSection(evidence, headTree),
          ...(evidence?.proof ? [proofSection(evidence.proof, comparison)] : []),
        ].join('\n\n'),
      );
    const inherited = await this.inherited(sessionId, local);
    const title = written?.title.split('\n')[0]?.trim();
    if (written && title)
      return {
        title: relative(title),
        body: withRecords(withoutRecordedSections(written.body)),
        head,
        base: local.base,
        mergeBase,
        ...imageInfo,
        source: 'model',
        ...inherited,
      };
    return {
      title: commits[0]?.subject ?? local.branch,
      body: withRecords(
        `## Summary\n\n${commits.map((commit) => `- ${commit.subject}`).join('\n')}`,
      ),
      head,
      base: local.base,
      mergeBase,
      ...imageInfo,
      source: 'commits',
      ...inherited,
    };
  }

  private async inherited(
    sessionId: string,
    local: Local,
  ): Promise<Pick<PullRequestDraft, 'inheritedFromParent'>> {
    const parent = await this.deps.parentOf?.(sessionId);
    if (!parent || !SHA.test(parent.forkCommit) || !SHA.test(parent.baseTree)) return {};
    if (!(await isAncestor(local.worktree, parent.forkCommit, local.head))) return {};
    const remoteBase = `refs/remotes/origin/${local.base}`;
    const commits = (await exists(local.worktree, remoteBase))
      ? await count(local.worktree, `${remoteBase}..${parent.forkCommit}`).catch(() => null)
      : null;
    return { inheritedFromParent: { ...parent, commits } };
  }

  async open(sessionId: string, request: OpenPullRequest): Promise<OpenResult> {
    const key = JSON.stringify([sessionId, request.operationId]);
    const settled = this.opened.get(key);
    if (settled) return settled;
    try {
      checkBody(request.body);
      const projectId = await this.deps.projectOf?.(sessionId);
      const run = () => this.openOnce(sessionId, request, key, projectId);
      if (
        !projectId ||
        !this.deps.images ||
        !request.proofImages ||
        !hasProofBriefHeading(request.body)
      )
        return await run();
      return await this.deps.images.withDestination(projectId, run);
    } catch (error) {
      if (error instanceof PrImagesError)
        return { ok: false, code: error.code, reason: error.reason, message: error.message };
      throw error;
    }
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
    if ('kind' in found)
      return { ok: false, code: 'TARGET_NOT_FOUND', message: 'no branch to open a PR from' };
    const base = request.base ?? found.base;
    const settle = (result: OpenResult) => {
      this.opened.set(key, result);
      this.remote.delete(sessionId);
      return result;
    };
    const existing = await this.list(found, 'open');
    if (!Array.isArray(existing)) return refused(existing);
    const already = existing.find((pr) => pr.state === 'OPEN');
    if (already && found.branch === request.head.branch)
      return already.baseRefName === base
        ? settle({ ok: true, pr: summarize(already, found.branch) })
        : conflict('other_base', `an open PR for this branch targets ${already.baseRefName}`);
    if (found.branch !== request.head.branch || found.head !== request.head.commit)
      return {
        ok: false,
        code: 'REVISION_CONFLICT',
        message: 'the branch moved since the dialog opened',
      };
    const local = await this.offered(sessionId, found, base);
    if (!local) return conflict('base_unavailable', `${base} is not offered as the base`);
    if (request.mergeBase !== undefined && (await this.mergeBaseOf(local)) !== request.mergeBase)
      return conflict('base_moved', `${base} moved since the draft compared against it`);

    await mkdir(this.deps.dataDir, { recursive: true, mode: 0o700 });
    const bodyFile = join(this.deps.dataDir, `pr-body-${randomUUID()}.md`);
    let body = request.body;
    let uploaded = false;
    if (hasProofBriefHeading(body)) {
      const lookup = async (path: string, field: string) => {
        const response = await this.deps.gh(['api', `repos/${local.repo}/${path}`, '--jq', field]);
        const value = response.stdout.trim();
        return response.code === 0 && /^[a-f0-9]{40,64}$/.test(value) ? value : null;
      };
      const remoteHead = await lookup('commits/' + encodeURIComponent(local.branch), '.sha');
      if (remoteHead && remoteHead !== local.head)
        return {
          ok: false,
          code: 'REVISION_CONFLICT',
          message: 'the remote PR head moved since the dialog opened',
        };
      const headTree =
        remoteHead === local.head
          ? await gitText(local.worktree, ['rev-parse', local.head + '^{tree}'])
          : '';
      const baseTree = headTree
        ? await lookup(
            `compare/${encodeURIComponent(local.base)}...${local.head}`,
            '.merge_base_commit.commit.tree.sha',
          )
        : null;
      const comparison = { base: local.base, baseTree, headTree };
      if (!headTree) body = unverifiedTesting(body);
      const images = this.deps.images;
      const consent = request.proofImages;
      const inspection =
        consent && projectId && images
          ? await images.inspectDestination(projectId, local.branch)
          : null;
      if (inspection?.errorReason) throw new PrImagesError(inspection.errorReason);
      const evidence = await this.deps.evidence?.(sessionId);
      const section = evidence?.proof
        ? proofSection(evidence.proof, comparison)
        : '## Proof Brief\n\nComparison unavailable: source_drift';
      if (consent) {
        if (
          !images ||
          !projectId ||
          !inspection ||
          !baseTree ||
          !headTree ||
          !this.deps.imageSize ||
          !this.deps.image
        )
          throw consentChanged();
        const info = draftImages(inspection, evidence?.proof, comparison);
        if (info.unavailableReason === 'uncommitted' || info.unavailableReason === 'base_differs')
          throw new PrImagesError(info.unavailableReason, 'REVISION_CONFLICT');
        const ids = info.eligiblePairs.map((p) => [p.baseCaptureId, p.headCaptureId]);
        if (
          !info.destination ||
          info.consentFingerprint !== consent.consentFingerprint ||
          JSON.stringify(ids) !== JSON.stringify(consent.pairCaptureIds)
        )
          throw consentChanged();
        const render = (links: ImageLinks[]) =>
          checkBody(
            replaceProofSection(
              body,
              section + '\n\n' + renderImageTable(info.eligiblePairs, links, baseTree, headTree),
            ),
          );
        let urls = images.receipt(sessionId, request.operationId, consent.consentFingerprint);
        if (!urls) {
          const prepared = await prepareImages(
            sessionId,
            info.eligiblePairs,
            baseTree,
            headTree,
            this.deps.imageSize,
            this.deps.image,
          );
          const { repository } = info.destination;
          render(prepared.links(repository, '0'.repeat(40)));
          const commit = await images.uploadPairs(
            projectId,
            local.branch,
            inspection,
            headTree,
            prepared.files,
          );
          urls = prepared.links(repository, commit);
          images.record(
            sessionId,
            request.operationId,
            consent.consentFingerprint,
            inspection,
            commit,
            urls,
          );
        }
        body = render(urls);
        uploaded = true;
      } else body = replaceProofSection(body, section);
    }
    checkBody(body);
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
      if (created.code === 'missing' || isGhSignedOut(created)) return refused(failure(created));
      return {
        ok: false,
        code: 'POLICY_ERROR',
        message: (created.stderr ?? '').trim().split('\n')[0]?.slice(0, 300) || 'GitHub refused',
      };
    }
    const after = await this.list(local, 'open');
    const made = Array.isArray(after)
      ? after.find((pr) => pr.state === 'OPEN' && pr.baseRefName === local.base)
      : undefined;
    if (made) return settle({ ok: true, pr: summarize(made, local.branch) });
    const url = created.stdout.trim().split('\n').at(-1) ?? '';
    const number = Number(/\/pull\/(\d+)/.exec(url)?.[1]);
    if (!number)
      return {
        ok: false,
        code: 'REQUEST_OUTCOME_UNKNOWN',
        message: uploaded
          ? 'Captures were uploaded. PR creation is unconfirmed.'
          : 'the new PR was not found',
        ...(uploaded ? { reason: 'pr_outcome_unknown_after_upload' } : {}),
      };
    return settle({
      ok: true,
      pr: {
        number,
        url,
        title: request.title,
        state: 'open',
        isDraft: false,
        checks: null,
        review: null,
        conflicting: false,
        headSha: null,
        baseRefName: local.base,
        headRefName: local.branch,
      },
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

  private async list(local: Local, state: 'all' | 'open'): Promise<RawPr[] | Failure> {
    const listed = await this.deps.gh([
      'pr',
      'list',
      '--repo',
      local.repo,
      '--head',
      local.branch,
      '--state',
      state,
      '--limit',
      '20',
      '--json',
      FIELDS,
    ]);
    if (listed.code !== 0) return failure(listed);
    try {
      const value = JSON.parse(listed.stdout) as unknown;
      return Array.isArray(value) ? (value as RawPr[]) : { kind: 'read_failed' };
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
    return { worktree: copy.worktree, root: copy.root, repo, branch, head, base, baseRef };
  }

  private async defaultBranch(root: string, repo: string): Promise<string | Failure> {
    const known = this.defaults.get(root);
    if (known) return known;
    const local = await gitText(root, [
      'symbolic-ref',
      '--short',
      '-q',
      'refs/remotes/origin/HEAD',
    ]).catch(() => '');
    let name = local.startsWith('origin/') ? local.slice('origin/'.length) : '';
    if (!name) {
      const viewed = await this.deps.gh(['repo', 'view', repo, '--json', 'defaultBranchRef']);
      if (viewed.code !== 0) return failure(viewed);
      try {
        name =
          (JSON.parse(viewed.stdout) as { defaultBranchRef?: { name?: string } }).defaultBranchRef
            ?.name ?? '';
      } catch {
        return { kind: 'read_failed' };
      }
      if (!name) return { kind: 'read_failed' };
    }
    this.defaults.set(root, name);
    return name;
  }
}

function refused(reason: Failure): OpenResult {
  return {
    ok: false,
    code: 'CAPABILITY_DENIED',
    ...(reason.kind === 'gh_signed_out' ? { reason: reason.kind } : {}),
    message:
      reason.kind === 'gh_missing'
        ? 'install the GitHub CLI (gh)'
        : reason.kind === 'gh_signed_out'
          ? 'run gh auth login'
          : 'GitHub could not be read',
  };
}
