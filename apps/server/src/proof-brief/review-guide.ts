import {
  type Clock,
  type ProofBriefView,
  ReviewGuideComparisonKey,
  type ReviewGuideFileRequest,
  ReviewGuideFileView,
  ReviewGuideView,
  TreeHash,
} from '@corral/contracts';
import { reviewCriteriaHash, ToolRefusal } from '@corral/core';
import type { Db } from '@corral/storage-sqlite';
import { GitError, git } from '../files/git.ts';
import { WorkspaceError, type WorktreeView } from '../files/service.ts';
import {
  REVIEW_GUIDE_PROMPT,
  type ReviewGuideTarget,
  reviewGuideInput,
  verifiedGuideContent,
} from './review-guide-content.ts';
import { proofGitEnvironment, textLineCount, treeText } from './tree-file.ts';

type GuideCopy = Pick<WorktreeView, 'bindingId' | 'baseCommit' | 'copyGeneration'>;
export type ProofComparisonTrees = {
  reviewComparison?: ProofBriefView['reviewComparison'];
  reviewDrift?: 'head_changed' | 'base_changed' | 'files_changed' | null;
  comparisonBaseCommit?: string | null;
  directory: string;
  baseTree: string;
  headTree: string;
  copy: GuideCopy | null;
};

export type ReviewGuideModel = (
  request: { sessionId: string; operationId: string; systemPrompt: string; content: string },
  signal: AbortSignal,
) => Promise<string>;

type CurrentGuide = Extract<ReviewGuideView, { status: 'current' }>;
type StaleReason = Extract<ReviewGuideView, { status: 'stale' }>['staleReason'];

type Dependencies = {
  db: Db;
  git?: typeof git;
  model: ReviewGuideModel;
  clock: Clock;
  nextId: () => string;
};
type Generation = {
  comparison: ReviewGuideComparisonKey;
  abort: AbortController;
  result: Promise<ReviewGuideView>;
};

const comparisonMoved = () =>
  new WorkspaceError('REVISION_CONFLICT', 'The comparison changed while generating the guide.');
const archivedSession = () => new ToolRefusal('TARGET_TERMINAL', 'This conversation is archived.');
const missingAnchor = () =>
  new WorkspaceError('TARGET_NOT_FOUND', 'The file from the compared Head could not be verified.');

function staleReason(
  previous: ReviewGuideComparisonKey,
  current: ReviewGuideComparisonKey | null,
): StaleReason | null {
  if (!current) return 'comparison_unavailable';
  if (
    current.bindingId !== previous.bindingId ||
    current.sessionId !== previous.sessionId ||
    current.copyGeneration !== previous.copyGeneration
  )
    return 'paddock_changed';
  if (current.baseRef !== previous.baseRef || current.baseTree !== previous.baseTree)
    return 'base_changed';
  if (current.headRef !== previous.headRef || current.headSha !== previous.headSha)
    return 'head_changed';
  if (current.headTree !== previous.headTree) return 'files_changed';
  if (current.mergeBase !== previous.mergeBase) return 'merge_base_changed';
  if (current.criteriaHash !== previous.criteriaHash) return 'criteria_changed';
  return null;
}

function withReviewDrift(guide: CurrentGuide, trees: ProofComparisonTrees): ReviewGuideView {
  return trees.reviewDrift ? { ...guide, status: 'stale', staleReason: trees.reviewDrift } : guide;
}

export class ReviewGuideService {
  private readonly deps: Dependencies;
  private readonly runGit: typeof git;
  private readonly acquisitions = new Map<string, Promise<void>>();
  private readonly active = new Map<string, Generation>();
  private closed = false;

  constructor(deps: Dependencies) {
    this.deps = deps;
    this.runGit = deps.git ?? git;
  }

  private async target(
    sessionId: string,
    { directory, baseTree, headTree, copy, comparisonBaseCommit }: ProofComparisonTrees,
    readCriteria: () => readonly string[],
  ): Promise<ReviewGuideTarget> {
    if (!copy) throw new WorkspaceError('TARGET_NOT_FOUND', 'No Paddock for this session');
    const baseCommit = TreeHash.parse(copy.baseCommit);
    const read = async (args: string[], absent: string | null) => {
      try {
        const { stdout } = await this.runGit(directory, args, { env: proofGitEnvironment });
        return stdout.toString('utf8').trim();
      } catch (error) {
        if (error instanceof GitError && error.code === 1) return absent;
        throw error;
      }
    };
    const headSha = comparisonBaseCommit
      ? baseCommit
      : TreeHash.parse(await read(['rev-parse', '--verify', 'HEAD^{commit}'], null));
    const baseRef = `refs/corral/${sessionId}/base`;
    const [headRef, mergeBase, pinnedBase] = await Promise.all([
      comparisonBaseCommit ? 'HEAD' : read(['symbolic-ref', '-q', 'HEAD'], 'HEAD'),
      comparisonBaseCommit ?? read(['merge-base', baseCommit, headSha], null),
      read(['rev-parse', '--verify', '--quiet', baseRef], null),
    ]);
    if (pinnedBase !== baseTree)
      throw new WorkspaceError(
        'REVISION_CONFLICT',
        'The Git base pin does not match this comparison.',
      );
    const criteria = readCriteria();
    return {
      directory,
      criteria,
      comparison: ReviewGuideComparisonKey.parse({
        bindingId: copy.bindingId,
        sessionId,
        copyGeneration: copy.copyGeneration,
        baseRef,
        baseTree,
        headRef,
        headSha,
        headTree,
        mergeBase,
        criteriaHash: reviewCriteriaHash(criteria),
      }),
    };
  }

  private saved(sessionId: string) {
    const row = this.deps.db
      .prepare<[string], { guide_json: string }>(
        'SELECT guide_json FROM proof_review_guides WHERE session_id=?',
      )
      .get(sessionId);
    if (!row) return null;
    const parsed = ReviewGuideView.options[0].safeParse(JSON.parse(row.guide_json));
    return parsed.success ? parsed.data : null;
  }

  async view(
    sessionId: string,
    trees: ProofComparisonTrees,
    criteria: readonly string[],
  ): Promise<ReviewGuideView | null> {
    const saved = this.saved(sessionId);
    if (!saved) return null;
    const target = await this.target(sessionId, trees, () => criteria).catch(() => null);
    const reason = staleReason(saved.comparison, target?.comparison ?? null) ?? trees.reviewDrift;
    return reason ? { ...saved, status: 'stale', staleReason: reason } : saved;
  }

  async file(
    sessionId: string,
    directory: string,
    copy: GuideCopy,
    input: ReviewGuideFileRequest,
  ): Promise<ReviewGuideFileView> {
    const guide = this.saved(sessionId);
    if (
      !guide ||
      guide.guideId !== input.guideId ||
      guide.comparison.headTree !== input.headTree ||
      guide.comparison.bindingId !== copy.bindingId ||
      guide.comparison.copyGeneration !== copy.copyGeneration
    )
      throw missingAnchor();
    const { path, line, endLine } = input;
    const matched =
      guide.stops.some(
        (stop) => stop.filePath === path && stop.startLine === line && stop.endLine === endLine,
      ) ||
      guide.diagram?.fileBindings.some(
        (binding) => binding.path === path && binding.line === line && binding.line === endLine,
      );
    if (!matched) throw missingAnchor();
    const text = await treeText(directory, input.headTree, path, this.runGit);
    if (text === null || (endLine !== undefined && endLine > textLineCount(text)))
      throw missingAnchor();
    return ReviewGuideFileView.parse({ ...input, baseTree: guide.comparison.baseTree, text });
  }

  private requireActiveSession(sessionId: string) {
    if (this.closed) throw new ToolRefusal('STORAGE_UNAVAILABLE', 'The server is closing.');
    const session = this.deps.db
      .prepare<[string], { archived_at: string | null }>(
        'SELECT archived_at FROM work_sessions WHERE id=?',
      )
      .get(sessionId);
    if (!session) throw new WorkspaceError('TARGET_NOT_FOUND', 'No such session');
    if (session.archived_at !== null) throw archivedSession();
  }

  generate(
    sessionId: string,
    readTrees: () => Promise<ProofComparisonTrees>,
    readCriteria: () => readonly string[],
  ): Promise<ReviewGuideView> {
    const previous = this.acquisitions.get(sessionId) ?? Promise.resolve();
    const acquired = previous.then(() => this.acquire(sessionId, readTrees, readCriteria));
    const settled = () => {
      if (this.acquisitions.get(sessionId) === tail) this.acquisitions.delete(sessionId);
    };
    const tail = acquired.then(settled, settled);
    this.acquisitions.set(sessionId, tail);
    return acquired.then(({ result }) => result);
  }

  private async acquire(
    sessionId: string,
    readTrees: () => Promise<ProofComparisonTrees>,
    readCriteria: () => readonly string[],
  ): Promise<{ result: Promise<ReviewGuideView> }> {
    this.requireActiveSession(sessionId);
    const trees = await readTrees();
    const target = await this.target(sessionId, trees, readCriteria);
    this.requireActiveSession(sessionId);
    const { comparison } = target;
    const active = this.active.get(sessionId);
    if (active && !staleReason(active.comparison, comparison)) return { result: active.result };
    if (active) {
      this.active.delete(sessionId);
      active.abort.abort();
    }
    const cached = this.saved(sessionId);
    if (cached && !staleReason(cached.comparison, comparison))
      return { result: Promise.resolve(withReviewDrift(cached, trees)) };
    const abort = new AbortController();
    const result: Promise<ReviewGuideView> = this.build(target, abort.signal)
      .then(async (guide) => {
        if (abort.signal.aborted) throw comparisonMoved();
        const latest = await readTrees().catch(() => null);
        const current =
          latest && (await this.target(sessionId, latest, readCriteria).catch(() => null));
        if (
          !latest ||
          this.active.get(sessionId)?.result !== result ||
          staleReason(guide.comparison, current?.comparison ?? null)
        )
          throw comparisonMoved();
        const saved = this.deps.db
          .prepare(`INSERT INTO proof_review_guides(session_id,guide_json)
          SELECT id, ? FROM work_sessions WHERE id=? AND archived_at IS NULL
          ON CONFLICT(session_id) DO UPDATE SET guide_json=excluded.guide_json`)
          .run(JSON.stringify(guide), sessionId);
        if (!saved.changes) throw archivedSession();
        return withReviewDrift(guide, latest);
      })
      .catch((error: unknown) => {
        if (abort.signal.aborted) throw comparisonMoved();
        throw error;
      })
      .finally(() => {
        if (this.active.get(sessionId)?.result === result) this.active.delete(sessionId);
      });
    this.active.set(sessionId, { comparison, abort, result });
    return { result };
  }

  private async build(target: ReviewGuideTarget, signal: AbortSignal): Promise<CurrentGuide> {
    const { model, clock, nextId } = this.deps;
    const input = await reviewGuideInput(target, this.runGit, signal);
    this.requireActiveSession(target.comparison.sessionId);
    const guideId = nextId();
    const raw = await model(
      {
        sessionId: target.comparison.sessionId,
        operationId: guideId,
        systemPrompt: REVIEW_GUIDE_PROMPT,
        content: input.content,
      },
      signal,
    );
    signal.throwIfAborted();
    const provenance = { kind: 'agent_summary' as const, recordedAt: clock.nowIso() };
    const content = await verifiedGuideContent(raw, target, input, provenance, this.runGit, signal);
    return ReviewGuideView.options[0].parse({
      ...content,
      comparison: target.comparison,
      guideId,
      status: 'current',
      provenance,
    });
  }

  async close() {
    const active = [...this.active.values()];
    this.closed = true;
    for (const { abort } of active) abort.abort();
    await Promise.allSettled([
      ...this.acquisitions.values(),
      ...active.map(({ result }) => result),
    ]);
  }
}
