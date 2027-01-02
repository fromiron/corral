import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtempDisposable, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BriefChapter, FileChangeView, ProofBriefDetails } from '@corral/client';
import { PARSER_VERSION } from '@corral/code-intelligence';
import {
  type Clock,
  type ProjectToolConfigRevision,
  ProofBriefView,
  type ProofCaptureOnceRequest,
  type ProofCaptureRequest,
  type ProofProvenance,
  type ProofReferenceImage,
  type ReviewGuideFileRequest,
  type ReviewGuideLocale,
  type ReviewGuideRequest,
  type RunResultBundle,
  type RunStatus,
  type Scheduler,
  StructuralPair,
  TERMINAL_RUN_STATUSES,
  TreeHash,
  VisualCompareBlock,
  VisualScenarioConfig,
} from '@corral/contracts';
import {
  externalTurnViews,
  publicProof,
  type RunStore,
  type StoredRun,
  ToolRefusal,
} from '@corral/core';
import type { Db } from '@corral/storage-sqlite';
import { readScreenReport } from '../evidence/screens.ts';
import { preparationInputs, readNpmPreparationInputs } from '../files/check-preparation.ts';
import { git, gitText } from '../files/git.ts';
import type { RunEvidenceRow } from '../files/run-end-evidence.ts';
import { WorkspaceError, type WorkspaceService } from '../files/service.ts';
import { meetingCriteriaSource } from '../meeting-handoffs.ts';
import { lastPrReviewObservation, remoteReviewDrift } from '../pull-requests/review-sessions.ts';
import { digest, hashValue } from '../repo-config/content.ts';
import { ContentReviewRequired } from '../repo-config/decisions.ts';
import { checksCompare, criteriaMatrix, reviewInputs } from './assemble.ts';
import type { ProofAuth } from './auth.ts';
import { AutomaticCapture } from './auto-capture.ts';
import { captureStatus, withUncapturedProposals } from './auto-queue.ts';
import { browserCapture, checkExternalBrowser, selectProofBrowser } from './browser.ts';
import { captureCandidateAvailable, discoverCaptures } from './capture-options.ts';
import {
  checkManualCaptureRuntime,
  planPreparation,
  prepareCapture,
} from './capture-preparation.ts';
import {
  captureReceipt,
  historicalBlocks,
  oneOffBlocks,
  oneOffPrefix,
  savedCaptures,
} from './capture-records.ts';
import {
  type BriefEvidence,
  briefCoverage,
  compositionDiagrams,
  leadPart,
  partDiagrams,
  resolveBrief,
} from './composition.ts';
import type { DesktopProofCapture } from './desktop-channel.ts';
import { metricRecords } from './metrics.ts';
import { CaptureFailure, capturePair, unavailable } from './pair-capture.ts';
import {
  briefDiff,
  briefExcerpts,
  briefSources,
  completionComparison,
  matchesBriefCopy,
  type RunComparison,
} from './presentation.ts';
import { briefReportDetails, proofReports } from './reports.ts';
import type { ProofComparisonTrees, ReviewGuideService } from './review-guide.ts';
import { routeHistory } from './route-discovery.ts';
import type { ScreenRetry } from './screen-retry.ts';
import { proofGitEnvironment } from './tree-file.ts';
import { visualArtifacts } from './visual-artifacts.ts';
import { changesSinceCapture, visualHistory } from './visual-continuity.ts';
import { VisualSnapshots } from './visual-snapshots.ts';

function changedPaths(files: readonly { path: string }[]) {
  return files.some(({ path }) => path.includes('\uFFFD'))
    ? null
    : new Set(files.map(({ path }) => path));
}

type Dependencies = {
  compareRun: (run: StoredRun, trees: ProofComparisonTrees) => Promise<RunComparison>;
  auth?: ProofAuth;
  screenRetry?: ScreenRetry;
  desktopProofCapture?: DesktopProofCapture;
  privateDirectory?: string;
  db: Db;
  files: WorkspaceService;
  store: RunStore;
  directory: string;
  clock: Clock;
  timers: Scheduler;
  reviewGuides?: ReviewGuideService;
};
export class ProofBriefService {
  private readonly active = new Set<string>();
  private readonly deps: Dependencies;
  readonly automatic: AutomaticCapture;
  readonly snapshots: VisualSnapshots;
  constructor(deps: Dependencies) {
    this.deps = deps;
    this.snapshots = new VisualSnapshots(
      deps.db,
      (id) => this.imageDirectory(id),
      () => deps.clock.nowIso(),
    );
    this.automatic = new AutomaticCapture(deps, this.snapshots, this.active);
  }
  private imageDirectory(sessionId: string, restricted = false) {
    const directory = restricted ? this.deps.privateDirectory : this.deps.directory;
    if (!directory) throw new WorkspaceError('TARGET_NOT_FOUND', 'No such capture');
    return join(directory, 'images', createHash('sha256').update(sessionId).digest('hex'));
  }
  removeImages(sessionId: string) {
    return Promise.all(
      [false, ...(this.deps.privateDirectory ? [true] : [])].map((restricted) =>
        rm(this.imageDirectory(sessionId, restricted), { force: true, recursive: true }),
      ),
    );
  }
  private async trees(
    sessionId: string,
    objects?: Parameters<WorkspaceService['treeAsItStands']>[2],
  ) {
    const { files } = this.deps;
    const copy = files.copyOf(sessionId);
    const worktree = files.worktreeView(sessionId);
    const headTree = await files.treeAsItStands(sessionId, 'linux-bwrap', objects);
    if (!copy || !headTree)
      throw new WorkspaceError('TARGET_NOT_FOUND', 'No Paddock for this session');
    let reviewComparison: ProofBriefView['reviewComparison'];
    let reviewDrift: ProofComparisonTrees['reviewDrift'];
    if (copy.reviewPrOrigin && copy.comparisonBaseCommit && copy.pinnedHeadTree) {
      const origin = copy.reviewPrOrigin;
      const latest = lastPrReviewObservation(this.deps.db, sessionId);
      const remote = latest?.pr.headSha
        ? {
            headSha: latest.pr.headSha,
            baseRefName: latest.pr.baseRefName,
            baseSha: latest.baseSha,
            observedAt: latest.observedAt,
          }
        : null;
      reviewComparison = {
        origin,
        copyGeneration: copy.copyGeneration,
        workingTree: headTree,
        remote,
      };
      reviewDrift =
        headTree !== copy.pinnedHeadTree ? 'files_changed' : remoteReviewDrift(origin, latest);
    }
    return {
      baseTree: copy.baseTree,
      readTree: copy.reviewedTree,
      headTree: copy.pinnedHeadTree ?? headTree,
      reviewComparison,
      reviewDrift,
      comparisonBaseCommit: copy.comparisonBaseCommit,
      directory: copy.worktree,
      copy: worktree,
    } satisfies ProofComparisonTrees;
  }
  private latestRun(sessionId: string) {
    const { db, store } = this.deps;
    const latest = db
      .prepare(
        `SELECT id FROM runs WHERE session_id=? AND json_extract(snapshot_json,'$.aside') IS NOT 1 ORDER BY started_at DESC,rowid DESC LIMIT 1`,
      )
      .get(sessionId) as { id: string } | undefined;
    return latest ? store.getRun(latest.id) : null;
  }
  private recentEdits(
    sessionId: string,
    copy: NonNullable<ProofComparisonTrees['copy']>,
    latestRunId: string,
  ) {
    return this.deps.db
      .prepare<
        [string, string, string, number],
        { runId: string; number: number; from: string; to: string; status: RunStatus }
      >(
        `WITH numbered AS (
           SELECT id, session_id, status, row_number() OVER (ORDER BY started_at,rowid) AS number
           FROM runs WHERE session_id=? AND json_extract(snapshot_json,'$.aside') IS NOT 1
         )
         SELECT r.id AS runId, r.number, r.status, t.start_tree AS "from", t.end_tree AS "to" FROM numbered r
         JOIN result_run_targets t ON r.id=t.run_id AND r.session_id=t.session_id
         JOIN run_snapshots b ON b.run_id=t.run_id AND b.session_id=t.session_id
           AND b.phase='start' AND b.tree=t.start_tree
         JOIN run_snapshots e ON e.run_id=t.run_id AND e.session_id=t.session_id
           AND e.phase='end' AND e.tree=t.end_tree
         WHERE t.source='worktree' AND t.end_confirmed=1 AND t.owner_unconfirmed=0
           AND t.original_id=(SELECT original_id FROM result_run_targets WHERE run_id=?)
           AND t.start_tree<>t.end_tree AND json_extract(t.target_json,'$.sessionId')=r.session_id
           AND json_extract(t.target_json,'$.bindingId')=?
           AND json_extract(t.target_json,'$.copyGeneration')=?
         ORDER BY r.number DESC LIMIT 6`,
      )
      .all(sessionId, latestRunId, copy.bindingId, copy.copyGeneration);
  }
  private async briefEvidence(
    sessionId: string,
    projectId: string,
    runId: string,
    copy: Pick<NonNullable<ProofComparisonTrees['copy']>, 'bindingId' | 'copyGeneration'>,
    { baseTree, headTree }: Pick<ProofComparisonTrees, 'baseTree' | 'headTree'>,
    diff: ReturnType<typeof briefDiff>,
  ) {
    const { db } = this.deps;
    const { brief, screens } = readScreenReport(db, runId);
    if (!brief) return null;
    const { bindingId, copyGeneration } = copy;
    const [capture, pairs] = await Promise.all([
      this.automatic.briefAutoCapture(projectId, sessionId, runId),
      this.snapshots.automaticComparisons({
        sessionId,
        bindingId,
        copyGeneration,
        baseTree,
        headTree,
        runId,
      }),
    ]);
    const saved = db
      .prepare<[string], string | null>(
        "SELECT json_extract(plan_json,'$.correctedScreens') FROM proof_auto_runs WHERE run_id=?",
      )
      .pluck()
      .get(runId);
    const evidence: BriefEvidence = {
      screens,
      capture,
      pairs,
      diff,
      corrected: saved ? JSON.parse(saved) : [],
    };
    return { brief, evidence };
  }
  private async composition(
    sessionId: string,
    projectId: string,
    runId: string,
    copy: Parameters<ProofBriefService['briefEvidence']>[3],
    trees: Pick<ProofComparisonTrees, 'baseTree' | 'headTree'>,
    diff: ReturnType<typeof briefDiff>,
    files: readonly FileChangeView[],
  ) {
    if (trees.baseTree === trees.headTree) return null;
    const found = await this.briefEvidence(sessionId, projectId, runId, copy, trees, diff);
    if (!found) return null;
    const { brief, evidence } = found;
    const composition = await resolveBrief(brief, evidence);
    const uncovered = briefCoverage({ composition }, files);
    return {
      composition,
      ...(uncovered ? { uncovered } : {}),
    };
  }
  private async chapters(
    sessionId: string,
    projectId: string,
    trees: ProofComparisonTrees,
    edits: ReturnType<ProofBriefService['recentEdits']>,
    files: readonly FileChangeView[],
    runGit: typeof git,
    objects: Parameters<WorkspaceService['treeAsItStands']>[2],
  ) {
    const { copy, directory, headTree } = trees;
    if (!copy) return null;
    const present = new Map(files.map(({ path, status }) => [path, status]));
    const changed = async (from: string, to: string) =>
      (
        await this.deps.files.recordedTreeChanges(null, null, directory, from, to, {
          ...(objects ? { objects } : {}),
        })
      ).map(({ path }) => path);
    const told = await Promise.all(
      edits.map(async ({ runId, number, from, to, status }) => {
        if (status !== 'succeeded') return null;
        const pair = { baseTree: from, headTree: to };
        const found = await this.briefEvidence(
          sessionId,
          projectId,
          runId,
          copy,
          pair,
          briefDiff({ directory, ...pair }, runGit),
        ).catch(() => null);
        if (!found) return null;
        const [own, after] = await Promise.all([changed(from, to), changed(to, headTree)]).catch(
          () => [null, null],
        );
        if (!own || !after) return null;
        const later = new Set(after);
        const count = {
          total: own.length,
          later: own.filter((path) => later.has(path) && present.has(path)).length,
          gone: own.filter((path) => !present.has(path)).length,
        };
        const revised = count.later
          ? { files: later, diff: briefDiff({ directory, baseTree: from, headTree }, runGit) }
          : undefined;
        const missing =
          count.gone || own.some((path) => later.has(path) && present.get(path) === 'deleted');
        const part = missing ? undefined : await leadPart(found.brief, found.evidence, revised);
        if (part?.kind === 'screen' && to !== headTree) {
          const changes = await changesSinceCapture(trees, to, runGit);
          const reusedFrom = { runId, runNumber: number, forTree: headTree, changes };
          part.pairs = part.pairs.map((pair) => ({ ...pair, reusedFrom }));
        }
        const sources = part ? await briefSources(partDiagrams(part), found.evidence.diff) : [];
        const chapter: BriefChapter = {
          runId,
          number,
          title: found.brief.title,
          files: count,
          ...(part ? { part } : {}),
          ...(sources.length ? { sources } : {}),
        };
        return chapter;
      }),
    );
    const chapters = told.filter((item) => item !== null);
    if (!chapters.some((chapter) => chapter.part)) return null;
    const uncovered = briefCoverage({ chapters }, files);
    return {
      chapters,
      ...(uncovered ? { uncovered } : {}),
    };
  }
  private async precedingEdit(sessionId: string, latest: StoredRun, trees: ProofComparisonTrees) {
    const { db, store, files } = this.deps;
    if (
      trees.reviewComparison ||
      trees.headTree === trees.baseTree ||
      latest.projection.status !== 'succeeded'
    )
      return null;
    const recent = db
      .prepare<[string], RunEvidenceRow & { id: string; status: RunStatus }>(
        `SELECT r.id,r.status,t.* FROM runs r
         LEFT JOIN result_run_targets t ON t.run_id=r.id AND t.session_id=r.session_id
         WHERE r.session_id=? AND json_extract(r.snapshot_json,'$.aside') IS NOT 1
         ORDER BY r.started_at DESC,r.rowid DESC`,
      )
      .iterate(sessionId);
    const chain: RunEvidenceRow[] = [];
    let first = true;
    for (const row of recent) {
      if (first) {
        if (row.id !== latest.runId || row.start_tree !== trees.headTree) return null;
        first = false;
        continue;
      }
      if (
        row.status !== 'succeeded' ||
        row.source !== 'worktree' ||
        row.owner_unconfirmed ||
        !matchesBriefCopy(row, trees)
      )
        return null;
      chain.push(row);
      if (row.start_tree !== trees.headTree) break;
    }
    const edit = chain.at(-1);
    if (!edit || edit.start_tree !== trees.baseTree || !(await files.retainedRunIntervals(chain)))
      return null;
    return store.getRun(edit.run_id);
  }
  private review(run: StoredRun | null) {
    const { store } = this.deps;
    return run
      ? reviewInputs(
          run.projection,
          run.snapshot.input,
          run.snapshot.criteriaVersionId,
          (id) => store.getArtifactText(run.runId, id),
          store.getWorkRequest(run.snapshot.requestId),
        )
      : {
          version: null,
          lines: [],
          findings: [],
          verdict: null,
          itemMap: [],
          defaultCriteria: false,
        };
  }
  generateReviewGuide(sessionId: string, input?: ReviewGuideRequest) {
    if (!this.deps.reviewGuides)
      throw new ToolRefusal('COMMAND_NOT_SUPPORTED', 'Review guide generation is unavailable.');
    return this.deps.reviewGuides.generate(
      sessionId,
      () => this.trees(sessionId),
      () => this.review(this.latestRun(sessionId)).lines,
      input,
    );
  }
  readReviewGuideFile(sessionId: string, input: ReviewGuideFileRequest) {
    const { files, reviewGuides } = this.deps;
    const copy = files.copyOf(sessionId);
    const worktree = files.worktreeView(sessionId);
    if (!reviewGuides || !copy || !worktree)
      throw new WorkspaceError('TARGET_NOT_FOUND', 'No Paddock for this session');
    return reviewGuides.file(sessionId, copy.worktree, worktree, input);
  }
  async view(
    sessionId: string,
    projectId: string,
    locale: ReviewGuideLocale = 'en',
  ): Promise<ProofBriefView> {
    const trees = await this.trees(sessionId);
    const run = this.latestRun(sessionId);
    const { view } = await this.project(sessionId, projectId, trees, run, { locale });
    if (run) this.record(run.runId, view);
    return view;
  }
  async readOnly(
    sessionId: string,
    projectId: string,
    locale: ReviewGuideLocale = 'en',
    includeDetails = false,
  ): Promise<ProofBriefView & { details?: ProofBriefDetails }> {
    const copy = this.deps.files.copyOf(sessionId);
    if (!copy) throw new WorkspaceError('TARGET_NOT_FOUND', 'No Paddock for this session');
    await using scratch = await mkdtempDisposable(join(tmpdir(), 'corral-brief-'));
    const original = await gitText(copy.worktree, [
      'rev-parse',
      '--path-format=absolute',
      '--git-path',
      'objects',
    ]);
    const objects = {
      GIT_OBJECT_DIRECTORY: scratch.path,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: JSON.stringify(original),
    };
    const trees = await this.trees(sessionId, objects);
    const runGit: typeof git = (cwd, args, options) =>
      git(cwd, args, { ...options, env: { ...options?.env, ...objects } });
    const run = this.latestRun(sessionId);
    if (!includeDetails)
      return (await this.project(sessionId, projectId, trees, run, { locale, runGit })).view;
    const { base, config, scope } = await this.captureSettings(sessionId, projectId, trees).catch(
      (error: unknown) => {
        if (
          !trees.reviewComparison ||
          !(error instanceof ToolRefusal) ||
          error.code !== 'CAPABILITY_DENIED'
        )
          throw error;
        return { base: this.deps.files.projectTools.latest(projectId), config: null, scope: null };
      },
    );
    const briefBlobs = new Map<string, Buffer>();
    const changes =
      !trees.reviewComparison && trees.baseTree === trees.headTree
        ? Promise.resolve([])
        : this.deps.files.recordedTreeChanges(
            sessionId,
            null,
            trees.directory,
            trees.baseTree,
            trees.headTree,
            { objects, commandWindows: true, briefBlobs },
          );
    const env = { ...objects, ...proofGitEnvironment };
    const workingRefs = gitText(
      trees.directory,
      ['rev-parse', '--revs-only', 'HEAD^{commit}', `refs/corral/${sessionId}/base`, '--'],
      env,
    ).then(
      (text) => {
        const [head, base, extra] = text.split('\n');
        return head &&
          base &&
          extra === undefined &&
          TreeHash.safeParse(head).success &&
          TreeHash.safeParse(base).success
          ? { head, base }
          : null;
      },
      () => null,
    );
    const detailed = {
      ...trees,
      workingRefs,
      changedPaths: changes.then(changedPaths, () => null),
    };
    const diff = briefDiff(detailed, runGit, briefBlobs);
    const project = this.project(sessionId, projectId, detailed, run, {
      locale,
      runGit,
      diff,
      config: { checks: base?.checks ?? [], visualScenarios: config?.visualScenarios },
    });
    const [brief, files, head, excerpts, capture] = await Promise.allSettled([
      project,
      changes,
      workingRefs.then(
        (refs) =>
          refs?.head ?? gitText(trees.directory, ['rev-parse', '--verify', 'HEAD^{commit}'], env),
      ),
      Promise.all([changes, project]).then(([files, { view }]) =>
        briefExcerpts(this.deps.db, files, diff, view.autoCapture),
      ),
      scope
        ? changes.then((files) =>
            captureCandidateAvailable(
              { ...trees, objects },
              files,
              () => config,
              runGit,
              briefBlobs,
            ),
          )
        : undefined,
    ]);
    if (brief.status === 'rejected') throw brief.reason;
    const workingHead = head.status === 'fulfilled' ? head.value : null;
    const worktree = trees.copy;
    if (files.status === 'fulfilled' && worktree && !trees.reviewComparison) {
      await this.deps.files.markPulledIn(
        trees.directory,
        trees.baseTree,
        trees.headTree,
        files.value,
        async () => ({
          capturedAt: worktree.createdAt,
          startHead: worktree.baseCommit,
          endHead: workingHead,
        }),
        runGit,
      );
    }
    const { view, scenarios, comparison, explanation, visualRun } = brief.value;
    const current = this.deps.files.worktreeView(sessionId);
    if (
      !current ||
      current.missing ||
      current.bindingId !== worktree?.bindingId ||
      current.copyGeneration !== worktree.copyGeneration
    )
      throw new WorkspaceError('REVISION_CONFLICT', 'The compared working copy changed.');
    const provisional =
      comparison === 'unconfirmed' ||
      this.deps.files.hasUnsafeWorktreeOwner(sessionId) ||
      Boolean(run && !TERMINAL_RUN_STATUSES.has(run.projection.status));
    const listed = files.status === 'fulfilled' ? files.value : [];
    const recentEdits =
      run && comparison === 'combined' && !provisional && trees.baseTree !== trees.headTree
        ? this.recentEdits(sessionId, current, run.runId)
        : null;
    const composed =
      comparison === 'run' && !provisional && visualRun?.projection.status === 'succeeded'
        ? await this.composition(
            sessionId,
            projectId,
            visualRun.runId,
            current,
            trees,
            diff,
            listed,
          )
        : null;
    const told =
      recentEdits && !trees.reviewComparison
        ? await this.chapters(sessionId, projectId, trees, recentEdits, listed, runGit, objects)
        : null;
    const sources = await briefSources(
      [...compositionDiagrams(composed?.composition), ...view.extraBlocks],
      diff,
    );
    return {
      ...view,
      details: {
        ...(comparison === 'run' && !trees.reviewComparison
          ? { target: this.deps.files.workspaceTarget(sessionId), worktree: current }
          : {}),
        presentation: {
          excerpts: excerpts.status === 'fulfilled' ? excerpts.value : [],
          sources,
          ...(comparison === 'combined' ? { combined: true } : {}),
          ...composed,
          ...told,
          ...(recentEdits
            ? { recentEdits: recentEdits.map(({ runId, number }) => ({ runId, number })) }
            : {}),
          ...(comparison === 'unconfirmed' ? { ownerUnconfirmed: true } : {}),
          provisional,
          ...(!provisional && explanation ? { explanation } : {}),
          ...(visualRun
            ? {
                run: {
                  runId: visualRun.runId,
                  status: visualRun.projection.status,
                  matches: comparison === 'run',
                },
              }
            : {}),
        },
        ...(files.status === 'fulfilled' ? { files: files.value } : {}),
        ...(capture.status === 'fulfilled' && capture.value !== undefined
          ? { captureCandidateAvailable: capture.value }
          : {}),
        workingHead,
        reports: briefReportDetails(this.deps.db, sessionId, view.checksCompare),
        scenarios,
      },
    };
  }
  async historical(
    bundle: RunResultBundle,
  ): Promise<ProofBriefView & { details: ProofBriefDetails }> {
    const { sessionId, runId, source, changes, target } = bundle;
    const { db, files, store } = this.deps;
    const run = store.getRun(runId);
    const record = db
      .prepare<[string, string], { original_id: string | null }>(
        'SELECT original_id FROM result_run_targets WHERE session_id=? AND run_id=?',
      )
      .get(sessionId, runId);
    const directory = record && files.retainedDirectory(sessionId, record.original_id);
    if (
      !run ||
      run.sessionId !== sessionId ||
      run.snapshot.aside ||
      !directory ||
      !target ||
      !('copyGeneration' in target) ||
      target.sessionId !== sessionId ||
      (source !== 'worktree' && source !== 'pr_review') ||
      changes.kind !== 'snapshot'
    )
      throw new WorkspaceError('TARGET_NOT_FOUND', 'No retained comparison for this run.');
    const review = source === 'pr_review' ? bundle.reviewComparison : null;
    if (source === 'pr_review' && (!review || review.headTree !== changes.to))
      throw new WorkspaceError('TARGET_NOT_FOUND', 'No retained PR comparison for this run.');
    const trees = {
      baseTree: review?.baseTree ?? changes.from,
      headTree: changes.to,
      directory,
      copy: null,
    };
    const listed =
      trees.baseTree === changes.from
        ? changes.files
        : await files
            .recordedTreeChanges(null, null, directory, trees.baseTree, trees.headTree)
            .catch(() => null);
    if (!listed)
      throw new WorkspaceError('TARGET_NOT_FOUND', 'The recorded PR files are unavailable.');
    const diff = briefDiff({ ...trees, changedPaths: Promise.resolve(changedPaths(listed)) });
    const { view, scenarios, comparison, explanation } = await this.project(
      sessionId,
      target.projectId,
      trees,
      run,
      { completion: bundle, historical: true, diff },
    );
    const composed =
      comparison === 'run' && run.projection.status === 'succeeded'
        ? await this.composition(sessionId, target.projectId, runId, target, trees, diff, listed)
        : null;
    const [excerpts, sources] = await Promise.all([
      briefExcerpts(db, listed, diff, view.autoCapture),
      briefSources([...compositionDiagrams(composed?.composition), ...view.extraBlocks], diff),
    ]);
    return {
      ...view,
      details: {
        workingHead: null,
        files: listed,
        reports: briefReportDetails(db, sessionId, view.checksCompare),
        scenarios,
        presentation: {
          ...composed,
          excerpts,
          sources,
          ...(explanation ? { explanation } : {}),
          provisional: comparison === 'unconfirmed',
          ...(comparison === 'unconfirmed' ? { ownerUnconfirmed: true } : {}),
          run: { runId, status: bundle.status, matches: comparison === 'run' },
        },
      },
    };
  }
  async recordCompletion(bundle: RunResultBundle): Promise<ProofBriefView | null> {
    const { sessionId, runId, source, target, changes, reviewComparison } = bundle;
    if (
      (source !== 'worktree' && source !== 'pr_review') ||
      changes.kind !== 'snapshot' ||
      !target ||
      !('copyGeneration' in target) ||
      target.sessionId !== sessionId
    )
      return null;
    const { files, store } = this.deps;
    const run = store.getRun(runId);
    const worktree = files.worktreeView(sessionId);
    const copy = files.copyOf(sessionId);
    if (
      !run ||
      run.sessionId !== sessionId ||
      run.snapshot.aside ||
      run.projection.runId !== runId ||
      run.projection.status !== bundle.status ||
      !TERMINAL_RUN_STATUSES.has(run.projection.status) ||
      !copy ||
      !worktree ||
      worktree.missing ||
      worktree.bindingId !== target.bindingId ||
      worktree.copyGeneration !== target.copyGeneration ||
      (source === 'pr_review' &&
        (!reviewComparison ||
          reviewComparison.baseTree !== copy.baseTree ||
          reviewComparison.headTree !== copy.pinnedHeadTree ||
          changes.to !== reviewComparison.headTree))
    )
      return null;
    const trees = {
      baseTree: copy.baseTree,
      headTree: changes.to,
      directory: copy.worktree,
      copy: worktree,
    };
    const { view } = await this.project(sessionId, target.projectId, trees, run, {
      completion: bundle,
    });
    this.record(runId, view);
    return view;
  }
  private record(runId: string, view: ProofBriefView) {
    const runHeads = view.visualCompare.pairs.some((pair) => pair.capturedRunNumber)
      ? new Set(
          this.deps.db
            .prepare<[string], string>(
              'SELECT head_id FROM proof_visual_run_variants WHERE run_id=?',
            )
            .pluck()
            .all(runId),
        )
      : undefined;
    const proof = JSON.stringify(publicProof(view, runHeads));
    this.deps.db
      .prepare(`INSERT INTO run_public_proofs(run_id,proof_json)
      SELECT @id,@proof WHERE @proof IS NOT (
        SELECT proof_json FROM run_public_proofs WHERE run_id=@id ORDER BY id DESC LIMIT 1
      )`)
      .run({ id: runId, proof });
  }
  private async project(
    sessionId: string,
    projectId: string,
    trees: ProofComparisonTrees,
    run: StoredRun | null,
    options: (
      | {
          locale: ReviewGuideLocale;
          runGit?: typeof git;
          config?: Pick<ProjectToolConfigRevision, 'checks' | 'visualScenarios'>;
        }
      | { completion: RunResultBundle; historical?: true }
    ) & { diff?: ReturnType<typeof briefDiff> },
  ): Promise<{
    view: ProofBriefView;
    scenarios: ProofBriefDetails['scenarios'];
    comparison: RunComparison;
    explanation: string | null;
    visualRun: StoredRun | null;
  }> {
    const { db, files, store } = this.deps;
    const completion = 'completion' in options ? options.completion : null;
    const runGit = 'runGit' in options ? options.runGit : undefined;
    const { baseTree, headTree, directory } = trees;
    const inputs = this.review(run);
    const revision =
      completion &&
      db
        .prepare<[string], { config_revision: number }>(
          'SELECT config_revision FROM run_check_revisions WHERE run_id=?',
        )
        .get(completion.runId);
    const config =
      'completion' in options
        ? revision && files.projectTools.get(projectId, revision.config_revision)
        : (options.config ?? files.projectTools.latest(projectId));
    const reports = proofReports(db, sessionId, baseTree, headTree, 'brief', completion?.runId);
    const latestComparison = completion
      ? completionComparison(completion, trees)
      : run
        ? await this.deps.compareRun(run, trees)
        : null;
    const earlier =
      !completion && options.diff && run && latestComparison === 'combined'
        ? await this.precedingEdit(sessionId, run, trees)
        : null;
    const visualRun = earlier ?? run;
    const comparison = earlier ? 'run' : latestComparison;
    const { blocks: extras, explanation } = await visualArtifacts(
      directory,
      baseTree,
      headTree,
      metricRecords(baseTree, headTree, config?.checks ?? [], reports),
      store,
      comparison === 'run' ? visualRun : null,
      runGit,
      options.diff,
    );
    const criteria = criteriaMatrix(
      inputs.lines,
      inputs.findings,
      inputs.verdict,
      headTree,
      reports.filter((r) => !r.baseOnly),
      inputs.itemMap,
      inputs.defaultCriteria,
    );
    const structural = trees.copy
      ? db
          .prepare<
            [string, string, number, string, string, string],
            { result_json: string; id: string }
          >(
            `SELECT result_json,id FROM structural_scans WHERE session_id=? AND binding_id=? AND generation=? AND base_tree=? AND head_tree=? AND parser=? AND state='done'`,
          )
          .get(
            sessionId,
            trees.copy.bindingId,
            trees.copy.copyGeneration,
            baseTree,
            headTree,
            PARSER_VERSION,
          )
      : undefined;
    const pair = structural ? StructuralPair.safeParse(JSON.parse(structural.result_json)) : null;
    const checks = checksCompare(
      baseTree,
      headTree,
      config?.checks ?? [],
      reports,
      pair?.success && pair.data.sourceId === structural?.id ? pair.data : undefined,
    );
    const registered =
      !completion && config?.visualScenarios?.length
        ? savedCaptures(db, sessionId, trees.copy, 'latest')
        : [];
    const historical = 'historical' in options && options.historical;
    const captured = completion?.captures.filter(
      (pair) =>
        !pair.private &&
        pair.baseTree === baseTree &&
        pair.headTree === headTree &&
        (!historical ||
          (observedImage(pair.base.provenance, pair.base.captureId, baseTree) &&
            observedImage(pair.head.provenance, pair.head.captureId, headTree) &&
            observedImage(pair.provenance, pair.head.captureId, headTree))),
    );
    const configured = config?.visualScenarios ?? [];
    const configuredBlock = (scenario: VisualScenarioConfig) => {
      if (captured) {
        const pairs = captured.filter(
          (pair) =>
            pair.scenarioId === scenario.scenarioId && pair.scenarioRevision === scenario.revision,
        );
        const block: VisualCompareBlock = pairs[0]
          ? { kind: 'visual_compare', pairs, provenance: pairs[0].provenance }
          : unavailable('not_run');
        return { scenario, block };
      }
      const saved = registered.find((capture) => capture.scenario_id === scenario.scenarioId);
      let block = unavailable('not_run');
      if (saved && saved.scenario_revision !== scenario.revision)
        block = unavailable('fixture_mismatch');
      else if (saved) {
        block = VisualCompareBlock.parse(JSON.parse(saved.block_json));
        for (const pair of block.pairs) {
          pair.base.provenance = recheck(pair.base.provenance, baseTree);
          pair.head.provenance = recheck(pair.head.provenance, headTree);
          pair.provenance =
            pair.base.provenance.kind === 'stale' ? pair.base.provenance : pair.head.provenance;
        }
        block.provenance =
          block.pairs.find((pair) => pair.provenance.kind === 'stale')?.provenance ??
          block.pairs[0]?.provenance ??
          block.provenance;
      }
      return { scenario, block };
    };
    const blocks =
      captured && historical
        ? historicalBlocks(db, sessionId, projectId, configured, captured)
        : configured.map(configuredBlock);
    const target = completion?.target;
    const oneOff = oneOffBlocks(
      db,
      sessionId,
      target && 'copyGeneration' in target ? target : trees.copy,
      baseTree,
      headTree,
      captured,
    );
    const comparisons = [...blocks, ...oneOff];
    let visual =
      comparisons[0]?.block ??
      unavailable(configured.length ? 'not_run' : 'scenario_not_configured');
    if (comparisons.length > 1 || oneOff.length) {
      const statuses = comparisons.map(({ scenario, block }) => ({
        scenarioId: scenario.scenarioId,
        scenarioRevision: scenario.revision,
        provenance: block.provenance,
        ...(block.private ? { private: true as const } : {}),
      }));
      visual = {
        kind: 'visual_compare',
        pairs: comparisons.flatMap(({ block }) =>
          block.private
            ? block.pairs.map((pair) => ({ ...pair, private: true as const }))
            : block.pairs,
        ),
        scenarioStatuses: statuses,
        provenance:
          statuses.find((s) => s.provenance.kind === 'stale')?.provenance ??
          statuses.find((s) => s.provenance.kind !== 'observed')?.provenance ??
          visual.provenance,
      };
    }
    let autoCapture =
      completion?.autoCapture ??
      (await this.automatic.briefAutoCapture(projectId, sessionId, completion?.runId));
    const copy = target && 'copyGeneration' in target ? target : trees.copy;
    const automatic =
      copy && !trees.reviewComparison && completion?.source !== 'pr_review'
        ? await this.snapshots.automaticComparisons({
            sessionId,
            bindingId: copy.bindingId,
            copyGeneration: copy.copyGeneration,
            baseTree,
            headTree,
            ...(completion
              ? { runId: completion.runId }
              : { history: visualHistory(db, files, sessionId, trees, runGit) }),
          })
        : [];
    if (automatic[0]) {
      if (!completion && autoCapture.skipCode === 'no_visual_changes') {
        const source =
          automatic[0].reusedFrom?.runId ??
          db
            .prepare(
              'SELECT run_id FROM proof_visual_run_variants WHERE head_id=? ORDER BY rowid DESC LIMIT 1',
            )
            .pluck()
            .get(automatic[0].head.captureId);
        if (typeof source === 'string')
          autoCapture = withUncapturedProposals(
            captureStatus(db, projectId, sessionId, source),
            autoCapture,
          );
      }
      const remaining = visual.pairs.filter(
        (pair) => !automatic.some((auto) => auto.head.captureId === pair.head.captureId),
      );
      const scenarioStatuses = visual.scenarioStatuses?.map((status) => {
        if (!status.private) return status;
        const pair = automatic.find((item) => item.scenarioId === status.scenarioId);
        if (!pair) return status;
        const { scenarioId, scenarioRevision, provenance } = pair;
        return { scenarioId, scenarioRevision, provenance };
      });
      visual = {
        kind: 'visual_compare',
        pairs: [
          ...automatic,
          ...(visual.private
            ? remaining.map((pair) => ({ ...pair, private: true as const }))
            : remaining),
        ],
        provenance: automatic[0].provenance,
        ...(scenarioStatuses ? { scenarioStatuses } : {}),
      };
    }
    autoCapture = await this.automatic
      .restoreTemplateLabels(sessionId, autoCapture)
      .catch(() => autoCapture);
    if (autoCapture.failureStage) visual.failureStage = autoCapture.failureStage;
    const sources = [criteria.provenance, checks.provenance, visual.provenance];
    const overall =
      [...sources, ...extras.map((b) => b.provenance)].find((p) => p.kind === 'stale') ??
      sources.find((p) => p.kind === 'agent_summary') ??
      sources.find((p) => p.kind === 'observed') ??
      extras.find((b) => b.provenance.kind === 'observed')?.provenance ??
      extras[0]?.provenance ??
      checks.provenance;
    const { reviewComparison } = trees;
    const provenance: ProofProvenance =
      trees.reviewDrift && reviewComparison
        ? {
            kind: 'stale',
            sourceKind: 'pr_review',
            sourceId: sessionId,
            recordedAt: reviewComparison.origin.observedAt,
            recordedTree: headTree,
            currentTree: reviewComparison.workingTree,
          }
        : overall;
    const authProfiles = completion
      ? []
      : blocks.flatMap(({ scenario }) => {
          const auth = this.deps.auth?.describe({
            projectId,
            sessionId,
            scenarioId: scenario.scenarioId,
          });
          return auth ? [auth] : [];
        });
    const referenceRun = completion?.runId ?? null;
    const referenceImages = db
      .prepare<
        unknown[],
        Omit<ProofReferenceImage, 'url' | 'route' | 'focusRegion'> & {
          route: string | null;
          region: string | null;
        }
      >(
        `SELECT evidence_id evidenceId,run_id runId,route,recorded_at recordedAt,kind,focus,tree,width,height,focus_region_json region
         FROM proof_run_reference_images r WHERE session_id=? AND (? IS NULL OR run_id=?)
         AND (kind!='head_only' OR EXISTS(SELECT 1 FROM proof_visual_snapshots s JOIN proof_visual_conditions c ON s.condition_id=c.id
          WHERE s.id=r.evidence_id AND c.session_id=r.session_id AND s.tree=r.tree))
         ORDER BY (tree=? AND kind!='reference') DESC,id DESC LIMIT 8`,
      )
      .all(sessionId, referenceRun, referenceRun, headTree)
      .map(({ route, region, kind, tree, focus, width, height, ...image }) => ({
        ...image,
        ...(kind === 'reference' ? {} : { kind: tree === headTree ? kind : 'reference' }),
        ...(tree ? { tree } : {}),
        ...(focus ? { focus } : {}),
        ...(width && height ? { width, height } : {}),
        ...(region ? { focusRegion: JSON.parse(region) } : {}),
        ...(route ? { route } : {}),
        url: `/api/v1/sessions/${encodeURIComponent(sessionId)}/${kind === 'head_only' ? `proof-brief/captures/${image.evidenceId}/image` : `preview-evidence/${image.evidenceId}`}`,
      }));
    const view = ProofBriefView.parse({
      ...(referenceImages.length ? { referenceImages } : {}),
      ...(authProfiles.length ? { authProfiles } : {}),
      ...(reviewComparison ? { reviewComparison } : {}),
      ...(run
        ? {
            externalTurns: [
              ...(earlier ? externalTurnViews(earlier.projection.usage) : []),
              ...externalTurnViews(run.projection.usage),
            ],
          }
        : {}),
      sessionId,
      baseTree,
      headTree,
      latestVerdict: criteria.latestVerdict,
      overallProvenance: provenance,
      criteriaMatrix: criteria,
      ...(run && inputs.version
        ? { criteriaRef: { runId: run.runId, versionId: inputs.version } }
        : {}),
      criteriaSource: meetingCriteriaSource(db, run?.projection.meetingHandoff, criteria.rows),
      checksCompare: checks,
      visualCompare: visual,
      autoCapture,
      extraBlocks: extras,
      ...('locale' in options && this.deps.reviewGuides
        ? await this.deps.reviewGuides.view(sessionId, trees, inputs.lines, options.locale, runGit)
        : { reviewGuide: null }),
    });
    const scenarios = blocks.flatMap(({ scenario: { scenarioId, name, revision }, block }) =>
      name && (!completion || block.pairs.length) ? [{ scenarioId, name, revision }] : [],
    );
    for (const pair of automatic) {
      if (
        scenarios.some(
          (s) => s.scenarioId === pair.scenarioId && s.revision === pair.scenarioRevision,
        )
      )
        continue;
      const name = db
        .prepare(
          'SELECT scenario_name FROM proof_visual_run_variants WHERE head_id=? AND scenario_id=? AND scenario_revision=? ORDER BY rowid DESC LIMIT 1',
        )
        .pluck()
        .get(pair.head.captureId, pair.scenarioId, pair.scenarioRevision);
      if (typeof name === 'string')
        scenarios.push({ scenarioId: pair.scenarioId, revision: pair.scenarioRevision, name });
    }
    return { view, scenarios, comparison, explanation, visualRun };
  }
  private async captureSettings(sessionId: string, projectId: string, trees: ProofComparisonTrees) {
    const { files } = this.deps;
    const scope = await files.contentScope(sessionId, undefined, trees.headTree);
    if (
      scope.projectId !== projectId ||
      scope.copyGeneration !== trees.copy?.copyGeneration ||
      scope.bindingId !== trees.copy?.bindingId
    )
      throw new WorkspaceError('REVISION_CONFLICT', 'The comparison changed.');
    const base = files.projectTools.latest(projectId);
    return { scope, base, config: files.sharedConfig.effectiveConfig(scope, base) };
  }
  async captureOptions(sessionId: string, projectId: string, runId?: string) {
    const { files } = this.deps;
    const directory = await files.resolvePreviewRoot(sessionId);
    await using scratch = await mkdtempDisposable(join(tmpdir(), 'corral-capture-'));
    const original = await gitText(directory, [
      'rev-parse',
      '--path-format=absolute',
      '--git-path',
      'objects',
    ]);
    const objects = {
      GIT_OBJECT_DIRECTORY: scratch.path,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: JSON.stringify(original),
    };
    const trees = await this.trees(sessionId, objects);
    if (runId)
      trees.baseTree = this.automatic.offeredRunBase(projectId, sessionId, runId, trees.headTree);
    const { scope, config } = await this.captureSettings(sessionId, projectId, trees);
    const { options } = await discoverCaptures(
      { ...trees, objects },
      scope,
      config,
      (cwd, args, options) => git(cwd, args, { ...options, env: { ...options?.env, ...objects } }),
      false,
      routeHistory(this.deps.db, projectId, sessionId, runId ?? this.latestRun(sessionId)?.runId),
    );
    if (files.workspaceTarget(sessionId).copyGeneration !== scope.copyGeneration)
      throw new WorkspaceError('REVISION_CONFLICT', 'The comparison changed.');
    return runId ? { ...options, canSave: false } : options;
  }
  async capture(
    sessionId: string,
    projectId: string,
    request: ProofCaptureRequest | ProofCaptureOnceRequest,
    signal?: AbortSignal,
  ): Promise<VisualCompareBlock> {
    const { files, db, directory, clock, timers } = this.deps;
    if (this.active.has(sessionId))
      throw new WorkspaceError('REVISION_CONFLICT', 'A comparison is running');
    this.active.add(sessionId);
    let receipt: ReturnType<typeof captureReceipt> | undefined;
    try {
      const scope = await files.contentScope(sessionId);
      const authorized = files.sharedConfig.reviewPin(scope);
      const base = files.projectTools.latest(projectId);
      const config = files.sharedConfig.effectiveConfig(scope, base);
      const target = files.workspaceTarget(sessionId);
      await files.resolvePreviewRoot(sessionId);
      const trees = await this.trees(sessionId);
      const operationId = request.operationId ?? 'capture_' + randomUUID();
      const once = 'candidateId' in request ? request : undefined;
      const offeredBase = () =>
        once?.runId
          ? this.automatic.offeredRunBase(
              projectId,
              sessionId,
              once.runId,
              trees.headTree,
              once.candidateId,
            )
          : undefined;
      const sessionBase = trees.baseTree;
      trees.baseTree = offeredBase() ?? sessionBase;
      const authState = 'scenarioId' in request ? request.authState : undefined;
      const registeredId = 'scenarioId' in request ? request.scenarioId : undefined;
      if (
        scope.projectId !== projectId ||
        target.bindingId !== trees.copy?.bindingId ||
        target.copyGeneration !== trees.copy.copyGeneration
      )
        throw new CaptureFailure('source_drift');
      receipt = captureReceipt(
        db,
        clock,
        target,
        trees,
        request,
        operationId,
        once ? undefined : config?.hash,
      );
      if (once && receipt.replay) return receipt.replay;
      const discovery = once
        ? await discoverCaptures(
            trees,
            scope,
            config,
            undefined,
            false,
            routeHistory(db, projectId, sessionId, once.runId ?? this.latestRun(sessionId)?.runId),
          )
        : undefined;
      const selected = discovery?.selected.find((item) => item.candidate.id === once?.candidateId);
      if (once && (!selected || discovery?.options.fingerprint !== once.fingerprint))
        throw new WorkspaceError('REVISION_CONFLICT', 'The preview or comparison changed.');
      if (
        once?.saveAs &&
        (once.runId || !discovery?.options.canSave || selected?.candidate.source === 'static')
      )
        throw new WorkspaceError(
          'CAPABILITY_DENIED',
          'Cannot save a scenario for this comparison.',
        );
      const scenario =
        once && selected
          ? VisualScenarioConfig.parse({
              scenarioId:
                (once.saveAs ? 'brief_' : oneOffPrefix(sessionId, target)) +
                hashValue([
                  scope.key,
                  selected.service,
                  selected.candidate.preparation ?? null,
                  once.route,
                  once.readiness,
                  once.viewports,
                  once.themes,
                  once.component ?? null,
                  once.saveAs ?? null,
                ]).slice(0, 40),
              name: once.saveAs ?? 'Brief',
              serviceCommandId: selected.service.id,
              revision: 1,
              route: once.route,
              readiness: once.readiness,
              viewports: once.viewports,
              themes: once.themes,
              ...(once.component ? { component: once.component } : {}),
              ...(selected.candidate.preparation
                ? { preparation: selected.candidate.preparation }
                : {}),
            })
          : config?.visualScenarios?.find((s) => s.scenarioId === registeredId);
      const service =
        selected?.service ??
        config?.previewServices?.find((s) => s.id === scenario?.serviceCommandId);
      if (!scenario || !service) return unavailable('scenario_not_configured');
      const { scenarioId } = scenario;
      const existingService = base?.previewServices?.find((item) => item.id === service.id);
      const reuseService =
        selected?.candidate.source === 'package' &&
        existingService !== undefined &&
        existingService.command === service.command &&
        (existingService.cwd ?? '.') === (service.cwd ?? '.') &&
        existingService.shellId === service.shellId;
      const saved =
        once?.saveAs && !base?.visualScenarios?.some((item) => item.scenarioId === scenarioId)
          ? files.validateProjectTools(projectId, base?.revision ?? 0, {
              checks: base?.checks ?? [],
              lspServers: base?.lspServers ?? [],
              ...(base?.mcpServers ? { mcpServers: base.mcpServers } : {}),
              ...(base?.deployments ? { deployments: base.deployments } : {}),
              ...(base?.allowedSecretEnvVars
                ? { allowedSecretEnvVars: base.allowedSecretEnvVars }
                : {}),
              previewServices: [
                ...(base?.previewServices ?? []),
                ...(selected?.candidate.source === 'package' && !reuseService ? [service] : []),
              ],
              visualScenarios: [...(base?.visualScenarios ?? []), scenario],
            })
          : undefined;
      let browser: Parameters<typeof browserCapture>[1];
      const profile = () =>
        authState && config
          ? this.deps.auth?.read({ sessionId, projectId, scenarioId }, authState.profileId, config)
          : null;
      const login = profile();
      if (
        authState &&
        (!login ||
          authState.baseTree !== trees.baseTree ||
          authState.headTree !== trees.headTree ||
          !this.deps.privateDirectory)
      )
        throw new CaptureFailure('auth_unavailable');
      if (receipt.replay) return receipt.replay;
      const activeSession = db.prepare(`
        SELECT 1 FROM work_sessions s JOIN projects p ON p.id=s.project_id
        WHERE s.id=? AND p.id=? AND s.archived_at IS NULL AND p.archived_at IS NULL AND p.deleted_at IS NULL
      `);
      const authorizeLaunch = () => {
        if (signal?.aborted) throw new CaptureFailure('not_run');
        if (authState && !profile()) throw new CaptureFailure('auth_unavailable');
        const copy = files.worktreeView(sessionId);
        if (
          !activeSession.get(sessionId, projectId) ||
          !files.sessionLinked(sessionId) ||
          !copy ||
          copy.missing ||
          copy.removedAt ||
          copy.bindingId !== target.bindingId ||
          copy.copyGeneration !== target.copyGeneration ||
          files.projectTools.latest(projectId)?.revision !== base?.revision
        )
          throw new CaptureFailure('source_drift');
        if (!authorized) return;
        let latest: ReturnType<typeof files.sharedConfig.reviewPin>;
        try {
          latest = files.sharedConfig.reviewPin(
            files.sharedConfig.sessionScope(sessionId, scope.reviewTree),
          );
        } catch (error) {
          if (error instanceof Error) throw new CaptureFailure('source_drift');
          throw error;
        }
        if (
          latest?.copyGeneration !== authorized.copyGeneration ||
          latest.pinnedHeadTree !== authorized.pinnedHeadTree ||
          latest.configDigest !== authorized.configDigest ||
          trees.copy?.copyGeneration !== authorized.copyGeneration ||
          trees.headTree !== authorized.pinnedHeadTree
        )
          throw new CaptureFailure('source_drift');
      };
      const staticTree = selected?.candidate.source === 'static';
      const scenarioContent = (
        tree: string,
        directory = scope.root,
        fromTree = false,
        side: 'base' | 'head' = 'head',
      ) =>
        staticTree
          ? null
          : files.sharedConfig.execution(
              scope,
              'scenario',
              scenarioId,
              { scenario, service },
              service.command,
              {
                tree,
                owner: { operationId, side },
                launchRoot: directory,
                cwd: service.cwd,
                sideTree: tree,
                readTree: fromTree,
                ...(once ? { candidate: { kind: 'capture' as const, scenario, service } } : {}),
              },
            );
      if (trees.baseTree && trees.headTree) {
        authorizeLaunch();
        let pending: ContentReviewRequired | undefined;
        for (const side of ['base', 'head'] as const) {
          const tree = side === 'base' ? trees.baseTree : trees.headTree;
          try {
            scenarioContent(tree, scope.root, true, side);
          } catch (e) {
            if (!(e instanceof ContentReviewRequired)) throw e;
            if (scenario.preparation === 'pnpm_frozen') preparationInputs(scope.root, tree);
            if (scenario.preparation === 'npm_ci') readNpmPreparationInputs(scope.root, tree);
            pending ??= e;
          }
        }
        if (pending) throw pending;
      }
      const current = async () => {
        const next = await this.trees(sessionId).catch(() => null);
        authorizeLaunch();
        return (
          next?.copy?.copyGeneration === trees.copy?.copyGeneration &&
          next?.baseTree === sessionBase &&
          (offeredBase() ?? sessionBase) === trees.baseTree &&
          next?.headTree === trees.headTree
        );
      };
      const projectRoot =
        scenario.preparation === 'npm_ci'
          ? files.sharedConfig.projectScope(projectId)?.root
          : undefined;
      const preparation = scenario.preparation
        ? {
            base: await planPreparation(
              trees.directory,
              trees.baseTree,
              scenario.preparation,
              projectRoot,
            ),
            head: await planPreparation(
              trees.directory,
              trees.headTree,
              scenario.preparation,
              projectRoot,
            ),
          }
        : undefined;
      authorizeLaunch();
      receipt.begin();
      const result = await capturePair({
        staticTree,
        routeSource: selected
          ? once?.route === selected.candidate.route
            ? selected.candidate.routeSource
            : undefined
          : 'configured',
        ...(login
          ? {
              authState: {
                origin: login.origin,
                signedInText: login.signedInText,
                storageState: login.storageState,
              },
            }
          : {}),
        scenario,
        signal,
        ...trees,
        sourceDirectory: trees.directory,
        copyRoot: join(directory, 'copies'),
        now: () => clock.nowIso(),
        current,
        preflight: async () => {
          const selected = await selectProofBrowser(
            authState ? undefined : this.deps.desktopProofCapture,
            signal,
          );
          if ('path' in selected) {
            await checkExternalBrowser(join(directory, 'browser'), selected);
            browser = selected.path;
          } else browser = selected;
          return true;
        },
        capture: async (input) => {
          const evidence = scenarioContent(input.tree, input.directory, false, input.side);
          const recordId = 'capture_' + randomUUID();
          if (evidence)
            files.sharedConfig.decisions.record(scope, recordId, null, {
              ...evidence,
              tree: input.tree,
              owner: { operationId, side: input.side },
              commandId: scenarioId,
            });
          const check = () => {
            authorizeLaunch();
            if (
              scenarioContent(input.tree, input.directory, false, input.side)?.reviewRef !==
              evidence?.reviewRef
            )
              throw new CaptureFailure('source_drift');
          };
          if (preparation) {
            await prepareCapture(
              input,
              preparation[input.side],
              { sessionId, operationId },
              check,
              signal,
            );
            if (!(await current())) throw new CaptureFailure('source_drift');
          }
          return browserCapture(
            service,
            browser,
            timers,
            check,
            signal,
            () => {
              if (evidence) files.sharedConfig.decisions.started(recordId);
            },
            authorizeLaunch,
          )(input);
        },
      });
      if (!activeSession.get(sessionId, projectId)) {
        receipt.finish('cancelled');
        return result.block.provenance.kind === 'unavailable' &&
          result.block.provenance.reason === 'cleanup_unconfirmed'
          ? result.block
          : unavailable('source_drift');
      }
      if (
        signal?.aborted &&
        !(
          result.block.provenance.kind === 'unavailable' &&
          result.block.provenance.reason === 'cleanup_unconfirmed'
        )
      )
        return unavailable('not_run');
      if (result.block.provenance.kind === 'unavailable')
        checkManualCaptureRuntime(result.block.provenance.detail);
      const stored: string[] = [];
      try {
        if (result.images.size) {
          const destination = this.imageDirectory(sessionId, Boolean(authState));
          await mkdir(destination, { recursive: true, mode: 0o700 });
          for (const [id, bytes] of result.images) {
            const path = join(destination, id + '.png');
            await writeFile(path, bytes, { mode: 0o600, flag: 'wx' });
            stored.push(path);
          }
          if (!(await current())) throw new CaptureFailure('source_drift');
        }
        if (signal?.aborted && result.images.size) throw new CaptureFailure('not_run');
        db.transaction(() => {
          if (saved && result.images.size)
            files.configureProjectTools(projectId, base?.revision ?? 0, saved);
          const row = db
            .prepare(
              'INSERT INTO proof_captures(session_id,scenario_id,scenario_revision,block_json) VALUES(?,?,?,?)',
            )
            .run(sessionId, scenarioId, scenario.revision, JSON.stringify(result.block));
          for (const id of result.images.keys())
            db.prepare('INSERT INTO proof_images(id,capture) VALUES(?,?)').run(
              id,
              row.lastInsertRowid,
            );
          const keepName = result.images.size && !authState && (!once || once.saveAs);
          receipt?.finish(
            result.images.size ? 'succeeded' : 'failed',
            row.lastInsertRowid,
            keepName ? scenario.name : undefined,
          );
        })();
      } catch (error) {
        await Promise.all(stored.map((path) => rm(path, { force: true })));
        if (error instanceof CaptureFailure) return unavailable(error.reason);
        throw error;
      }
      return result.block;
    } catch (error) {
      if (error instanceof CaptureFailure) {
        checkManualCaptureRuntime(error.detail);
        return unavailable(error.reason);
      }
      throw error;
    } finally {
      this.active.delete(sessionId);
      this.automatic.wake();
      receipt?.finish(signal?.aborted ? 'cancelled' : 'failed');
    }
  }
  async image(sessionId: string, id: string, publish = false) {
    const record =
      /^capture_[a-f0-9-]{36}$/.test(id) &&
      this.deps.db
        .prepare<
          [string, string, string, string, string, string, number],
          { restricted: number; png_sha256: string | null }
        >(
          `SELECT coalesce(json_extract(c.block_json,'$.private'),0) AS restricted,NULL AS png_sha256
       FROM proof_images i JOIN proof_captures c ON c.id=i.capture JOIN work_sessions s ON s.id=c.session_id
       JOIN projects p ON p.id=s.project_id AND p.deleted_at IS NULL WHERE i.id=? AND c.session_id=?
       UNION ALL SELECT 0,i.png_sha256 FROM proof_visual_snapshots i JOIN proof_visual_conditions c ON c.id=i.condition_id
       JOIN work_sessions s ON s.id=c.session_id JOIN projects p ON p.id=s.project_id AND p.deleted_at IS NULL
       WHERE i.id=? AND c.session_id=?
       UNION ALL SELECT 0,i.png_sha256 FROM proof_screen_stops i
       JOIN proof_auto_runs r ON r.run_id=i.run_id AND r.session_id=i.session_id
       JOIN projects p ON p.id=r.project_id AND p.deleted_at IS NULL
       WHERE i.id=? AND i.session_id=? AND ?=0 AND i.route=coalesce((
         SELECT json_extract(m.value,'$.route') FROM json_each(r.plan_json,'$.missedScreens') m
         WHERE json_extract(m.value,'$.reached')=1 LIMIT 1
       ),json_extract(r.plan_json,'$.failedRoute'))`,
        )
        .get(id, sessionId, id, sessionId, id, sessionId, Number(publish));
    if (!record || (publish && record.restricted))
      throw new WorkspaceError('TARGET_NOT_FOUND', 'No such capture');
    const bytes = await readFile(
      join(this.imageDirectory(sessionId, Boolean(record.restricted)), id + '.png'),
    );
    if (record.png_sha256 && record.png_sha256 !== digest(bytes))
      throw new WorkspaceError('TARGET_NOT_FOUND', 'No such capture');
    return bytes;
  }
}
function observedImage(source: ProofProvenance, id: string, tree: string) {
  return (
    source.kind === 'observed' &&
    source.sourceKind === 'capture' &&
    source.sourceId === id &&
    source.tree === tree
  );
}
function recheck(p: ProofProvenance, currentTree: string): ProofProvenance {
  if (p.kind !== 'observed' || p.tree === currentTree) return p;
  const { tree, ...source } = p;
  return { ...source, kind: 'stale', recordedTree: tree, currentTree };
}
