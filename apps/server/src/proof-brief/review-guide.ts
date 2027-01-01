import {
  type Clock,
  type ProofBriefView,
  ReviewGuideComparisonKey,
  type ReviewGuideFileRequest,
  ReviewGuideFileView,
  type ReviewGuideLocale,
  type ReviewGuideRequest,
  type ReviewGuideScope,
  ReviewGuideView,
  TreeHash,
} from '@corral/contracts';
import { isSecretName, reviewCriteriaHash, ToolRefusal } from '@corral/core';
import type { Db } from '@corral/storage-sqlite';
import { GitError, git } from '../files/git.ts';
import { WorkspaceError, type WorktreeView } from '../files/service.ts';
import { proofLabel } from './extra-block.ts';
import {
  checkedGuide,
  REVIEW_GUIDE_PROMPT,
  type ReviewGuideTarget,
  reviewGuideInput,
  reviewGuidePaths,
  verifiedGuideContent,
} from './review-guide-content.ts';
import { proofGitEnvironment, textLineCount, treeText } from './tree-file.ts';

type GuideCopy = Pick<WorktreeView, 'bindingId' | 'baseCommit' | 'copyGeneration'>;
type WorkingRefs = { head: string; base: string };
export type ProofComparisonTrees = {
  reviewComparison?: ProofBriefView['reviewComparison'];
  reviewDrift?: 'head_changed' | 'base_changed' | 'files_changed' | null;
  comparisonBaseCommit?: string | null;
  directory: string;
  baseTree: string;
  readTree?: string | null;
  headTree: string;
  changedPaths?: Promise<ReadonlySet<string> | null>;
  workingRefs?: Promise<WorkingRefs | null>;
  copy: GuideCopy | null;
};

export type ReviewGuideModel = (
  request: { sessionId: string; operationId: string; systemPrompt: string; content: string },
  signal: AbortSignal,
) => Promise<string>;

type GuideSelection = { scope: ReviewGuideScope; locale: ReviewGuideLocale };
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
  new WorkspaceError('TARGET_NOT_FOUND', 'The file from the comparison could not be verified.');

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

  private async readRef(directory: string, args: string[], absent: string | null = null) {
    try {
      const { stdout } = await this.runGit(directory, args, { env: proofGitEnvironment });
      return stdout.toString('utf8').trim();
    } catch (error) {
      if (error instanceof GitError && error.code === 1) return absent;
      throw error;
    }
  }

  private async checkedBase(
    sessionId: string,
    directory: string,
    scope: ReviewGuideScope,
    baseTree: string,
    refs?: WorkingRefs | null,
  ) {
    const ref = `refs/corral/${sessionId}/${scope === 'since_read' ? 'reviewed' : 'base'}`;
    const pin =
      refs && scope === 'session'
        ? refs.base
        : await this.readRef(directory, ['rev-parse', '--verify', '--quiet', ref]);
    if (pin !== baseTree)
      throw new WorkspaceError(
        'REVISION_CONFLICT',
        'The Git base pin does not match this comparison.',
      );
    return ref;
  }

  private async target(
    sessionId: string,
    {
      directory,
      baseTree: sessionBase,
      readTree,
      headTree,
      copy,
      comparisonBaseCommit,
      reviewComparison,
      workingRefs,
    }: ProofComparisonTrees,
    readCriteria: () => readonly string[],
    scope: ReviewGuideScope,
  ): Promise<ReviewGuideTarget> {
    const sinceRead = scope === 'since_read';
    const baseTree = sinceRead ? readTree : sessionBase;
    if (!baseTree || (sinceRead && reviewComparison)) throw comparisonMoved();
    if (!copy) throw new WorkspaceError('TARGET_NOT_FOUND', 'No Paddock for this session');
    const baseCommit = TreeHash.parse(copy.baseCommit);
    const refs = await workingRefs;
    const headSha = comparisonBaseCommit
      ? baseCommit
      : TreeHash.parse(
          refs?.head ?? (await this.readRef(directory, ['rev-parse', '--verify', 'HEAD^{commit}'])),
        );
    const [headRef, mergeBase, baseRef] = await Promise.all([
      comparisonBaseCommit
        ? 'HEAD'
        : this.readRef(directory, ['symbolic-ref', '-q', 'HEAD'], 'HEAD'),
      comparisonBaseCommit ?? this.readRef(directory, ['merge-base', baseCommit, headSha]),
      this.checkedBase(sessionId, directory, scope, baseTree, refs),
    ]);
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

  private saved(sessionId: string, selection: GuideSelection, fallback = false) {
    const row = this.deps.db
      .prepare<[string, string, string, number, string], { guide_json: string }>(
        `SELECT guide_json FROM proof_review_guides WHERE session_id=? AND scope_kind=?
          AND (locale=? OR ?) ORDER BY locale=? DESC LIMIT 1`,
      )
      .get(sessionId, selection.scope, selection.locale, Number(fallback), selection.locale);
    return this.parseGuide(row);
  }

  private parseGuide(row: { guide_json: string } | undefined) {
    if (!row) return null;
    const parsed = ReviewGuideView.options[0].safeParse(JSON.parse(row.guide_json));
    return parsed.success ? parsed.data : null;
  }

  async view(
    sessionId: string,
    trees: ProofComparisonTrees,
    criteria: readonly string[],
    locale: ReviewGuideLocale,
    runGit = this.runGit,
  ): Promise<Pick<ProofBriefView, 'reviewGuide' | 'guideContext'>> {
    const { copy, directory, baseTree, headTree } = trees;
    const readTree = trees.reviewComparison ? null : (trees.readTree ?? null);
    const range = async (scope: ReviewGuideScope, base: string) => {
      const saved = this.saved(sessionId, { scope, locale }, true);
      const target = saved
        ? await this.target(sessionId, trees, () => criteria, scope).catch(() => null)
        : null;
      const pinned = saved
        ? !!target
        : copy &&
          (await this.checkedBase(sessionId, directory, scope, base, await trees.workingRefs).catch(
            () => null,
          ));
      let reviewGuide: ReviewGuideView | null = null;
      if (saved) {
        const reason =
          staleReason(saved.comparison, target?.comparison ?? null) ?? trees.reviewDrift;
        reviewGuide = reason
          ? { ...saved, status: 'stale', staleReason: reason }
          : await checkedGuide(saved, directory, runGit).catch(() => ({
              ...saved,
              status: 'stale' as const,
              staleReason: 'comparison_unavailable' as const,
            }));
      }
      let totalFiles: number | null = null;
      if (pinned) {
        const known = base === baseTree ? await trees.changedPaths : null;
        totalFiles =
          reviewGuide?.status === 'current'
            ? reviewGuide.coverage.totalFiles
            : (known?.size ??
              (await reviewGuidePaths(directory, base, headTree, runGit).then(
                (paths) => paths.length,
                () => null,
              )));
      }
      return { baseTree: base, totalFiles, reviewGuide };
    };
    const [full, since] = await Promise.all([
      range('session', baseTree),
      readTree && readTree !== headTree ? range('since_read', readTree) : null,
    ]);
    return {
      reviewGuide: full.reviewGuide,
      ...(copy
        ? {
            guideContext: {
              copyGeneration: copy.copyGeneration,
              totalFiles: full.totalFiles,
              readTree,
              ...(since?.totalFiles
                ? { sinceRead: { ...since, totalFiles: since.totalFiles } }
                : {}),
            },
          }
        : {}),
    };
  }

  async file(
    sessionId: string,
    directory: string,
    copy: GuideCopy,
    input: ReviewGuideFileRequest,
  ): Promise<ReviewGuideFileView> {
    const saved = this.parseGuide(
      this.deps.db
        .prepare<[string, string], { guide_json: string }>(
          "SELECT guide_json FROM proof_review_guides WHERE session_id=? AND json_extract(guide_json, '$.guideId')=?",
        )
        .get(sessionId, input.guideId),
    );
    if (
      !saved ||
      saved.guideId !== input.guideId ||
      saved.comparison.headTree !== input.headTree ||
      saved.comparison.bindingId !== copy.bindingId ||
      saved.comparison.copyGeneration !== copy.copyGeneration
    )
      throw missingAnchor();
    const guide = await checkedGuide(saved, directory, this.runGit).catch(() => null);
    if (!guide) throw missingAnchor();
    const { path, line, endLine, side = 'head' } = input;
    const matched =
      (side === 'head' &&
        guide.stops.some(
          (stop) => stop.filePath === path && stop.startLine === line && stop.endLine === endLine,
        )) ||
      guide.diagram?.fileBindings.some(
        (binding) =>
          (binding.side ?? 'head') === side &&
          binding.path === path &&
          binding.line === line &&
          binding.line === endLine,
      );
    if (!line || !matched) throw missingAnchor();
    const tree = side === 'base' ? guide.comparison.baseTree : guide.comparison.headTree;
    const text = await treeText(directory, tree, path, this.runGit);
    if (text === null || (endLine !== undefined && endLine > textLineCount(text)))
      throw missingAnchor();
    return ReviewGuideFileView.parse({
      ...input,
      baseTree: guide.comparison.baseTree,
      text: isSecretName(path) ? proofLabel(text, { preserveLines: true }) : text,
    });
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
    { scope = 'session', locale = 'en', expected }: ReviewGuideRequest = {},
  ): Promise<ReviewGuideView> {
    const key = JSON.stringify([sessionId, scope, locale]);
    const previous = this.acquisitions.get(key) ?? Promise.resolve();
    const acquired = previous.then(() =>
      this.acquire(sessionId, readTrees, readCriteria, key, { scope, locale }, expected),
    );
    const settled = () => {
      if (this.acquisitions.get(key) === tail) this.acquisitions.delete(key);
    };
    const tail = acquired.then(settled, settled);
    this.acquisitions.set(key, tail);
    return acquired.then(({ result }) => result);
  }

  private async acquire(
    sessionId: string,
    readTrees: () => Promise<ProofComparisonTrees>,
    readCriteria: () => readonly string[],
    key: string,
    selection: GuideSelection,
    expected: ReviewGuideRequest['expected'],
  ): Promise<{ result: Promise<ReviewGuideView> }> {
    this.requireActiveSession(sessionId);
    const trees = await readTrees();
    const target = await this.target(sessionId, trees, readCriteria, selection.scope);
    this.requireActiveSession(sessionId);
    const { comparison } = target;
    if (
      expected &&
      (comparison.baseTree !== expected.baseTree ||
        comparison.headTree !== expected.headTree ||
        comparison.copyGeneration !== expected.copyGeneration)
    )
      throw comparisonMoved();
    const active = this.active.get(key);
    if (active && !staleReason(active.comparison, comparison)) return { result: active.result };
    if (active) {
      this.active.delete(key);
      active.abort.abort();
    }
    const cached = this.saved(sessionId, selection);
    if (cached && !staleReason(cached.comparison, comparison))
      return {
        result: checkedGuide(cached, target.directory, this.runGit).then((guide) =>
          withReviewDrift(guide, trees),
        ),
      };
    if (trees.reviewDrift) throw comparisonMoved();
    const abort = new AbortController();
    const result: Promise<ReviewGuideView> = this.build(target, selection, abort.signal)
      .then(async (guide) => {
        if (abort.signal.aborted) throw comparisonMoved();
        const latest = await readTrees().catch(() => null);
        const current =
          latest &&
          (await this.target(sessionId, latest, readCriteria, selection.scope).catch(() => null));
        if (
          !latest ||
          latest.reviewDrift ||
          this.active.get(key)?.result !== result ||
          staleReason(guide.comparison, current?.comparison ?? null)
        )
          throw comparisonMoved();
        const saved = this.deps.db
          .prepare(`INSERT INTO proof_review_guides(session_id,scope_kind,locale,guide_json)
          SELECT id, ?, ?, ? FROM work_sessions WHERE id=? AND archived_at IS NULL
          ON CONFLICT(session_id,scope_kind,locale) DO UPDATE SET guide_json=excluded.guide_json`)
          .run(selection.scope, selection.locale, JSON.stringify(guide), sessionId);
        if (!saved.changes) throw archivedSession();
        return withReviewDrift(guide, latest);
      })
      .catch((error: unknown) => {
        if (abort.signal.aborted) throw comparisonMoved();
        throw error;
      })
      .finally(() => {
        if (this.active.get(key)?.result === result) this.active.delete(key);
      });
    this.active.set(key, { comparison, abort, result });
    return { result };
  }

  private async build(
    target: ReviewGuideTarget,
    selection: GuideSelection,
    signal: AbortSignal,
  ): Promise<CurrentGuide> {
    const { model, clock, nextId } = this.deps;
    const input = await reviewGuideInput(target, this.runGit, signal);
    this.requireActiveSession(target.comparison.sessionId);
    const guideId = nextId();
    const raw = await model(
      {
        sessionId: target.comparison.sessionId,
        operationId: guideId,
        systemPrompt: `${REVIEW_GUIDE_PROMPT}\nWrite all prose, titles, and diagram labels in ${selection.locale === 'ko' ? 'Korean. Use polite Korean sentences and concise headings' : 'English'}.`,
        content: input.content,
      },
      signal,
    );
    signal.throwIfAborted();
    const provenance = { kind: 'agent_summary' as const, recordedAt: clock.nowIso() };
    const content = await verifiedGuideContent(raw, target, input, provenance, this.runGit, signal);
    return ReviewGuideView.options[0].parse({
      ...content,
      ...selection,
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
