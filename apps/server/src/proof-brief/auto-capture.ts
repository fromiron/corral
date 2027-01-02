import { randomUUID } from 'node:crypto';
import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import {
  type Clock,
  isStorybookCaptureRoute,
  type ProjectAutoCaptureDecisionRequest,
  type ProofAutoCaptureRetryRequest,
  type ProofBriefAutoCapture,
  type Scheduler,
  type ScreenProposal,
  TreeHash,
  VisualScenarioConfig,
} from '@corral/contracts';
import { ToolRefusal } from '@corral/core';
import type { Db } from '@corral/storage-sqlite';
import { preparationInputs, readNpmPreparationInputs } from '../files/check-preparation.ts';
import { checkGitEnvironment, git } from '../files/git.ts';
import type { WorkspaceService } from '../files/service.ts';
import { reserveBackgroundProcessGroup } from '../processes/owned-process.ts';
import { clearDeletedProjectRoutes } from '../project-lifecycle.ts';
import {
  type CaptureDefinition,
  captureContent,
  captureGrant,
  captureScope,
} from '../repo-config/auto-capture.ts';
import { digest, hashValue } from '../repo-config/content.ts';
import { reviewTreeBytes } from '../repo-config/review-tree.ts';
import {
  type AutoRun,
  approval,
  captureStatus,
  latestCandidate,
  type Plan,
  projectStatus,
  screenReportOf,
  withUncapturedProposals,
} from './auto-queue.ts';
import {
  type BrowserIdentity,
  browserCapture,
  checkExternalBrowser,
  type ScreenObservation,
  type Stability,
  selectProofBrowser,
} from './browser.ts';
import {
  type AutoSuggestion,
  captureHints,
  forgetLaunch,
  forgetScreen,
  rememberCapture,
  suggestedCapture,
} from './capture-methods.ts';
import { discoverCaptures } from './capture-options.ts';
import { planPreparation, prepareCapture, prepareSuggestedCapture } from './capture-preparation.ts';
import type { DesktopProofCapture } from './desktop-channel.ts';
import { CaptureFailure, captureTree } from './pair-capture.ts';
import { isStoryRoute, routeHistory } from './route-discovery.ts';
import {
  compatibleScreens,
  missedStates,
  observedFrames,
  recovers,
  sameProposals,
  sameState,
  screenState,
  unselected,
} from './screen-plan.ts';
import { canRetryScreens, mayOfferScreenRetry, type ScreenRetry } from './screen-retry.ts';
import { type Exploration, findScreens, type MissedScreen } from './screen-search.ts';
import { regularFiles, staticPath, templateFiles } from './static-tree.ts';
import {
  captureRecipes,
  checkedFrames,
  type Frame,
  identicalScreens,
  relatedScreen,
  SnapshotCapacityExceeded,
  type VisualSnapshots,
} from './visual-snapshots.ts';

type Deps = {
  screenRetry?: ScreenRetry;
  desktopProofCapture?: DesktopProofCapture;
  db: Db;
  files: WorkspaceService;
  directory: string;
  clock: Clock;
  timers: Scheduler;
};
type Scope = { projectId: string } | { sessionId: string };
type Failure = NonNullable<ProofBriefAutoCapture['failureStage']>;
type Selection = { plan: Plan } | { skip: NonNullable<ProofBriefAutoCapture['skipCode']> };
function conflict(): never {
  throw new ToolRefusal('REVISION_CONFLICT', 'The capture approval or comparison changed.');
}
const anchors = (r: AutoRun) => [
  ...new Set([r.session_base_tree, r.run_start_tree, r.run_end_tree]),
];
function scriptChanged(directory: string, tree: string, plan: Plan) {
  try {
    return plan.recipe.selectedScriptHashes.some(([path, name, hash]) => {
      const bytes = reviewTreeBytes(directory, tree, path);
      if (!bytes) return false;
      const script = JSON.parse(bytes.toString()).scripts?.[name];
      return typeof script !== 'string' || digest(script) !== hash;
    });
  } catch {
    return false;
  }
}
export class AutomaticCapture {
  private readonly db: Db;
  private readonly desktopProofCapture?: DesktopProofCapture;
  private readonly screenRetry?: ScreenRetry;
  private readonly files: WorkspaceService;
  readonly copies: string;
  readonly snapshots: VisualSnapshots;
  readonly active: Set<string>;
  readonly now: () => string;
  readonly timers: Scheduler;
  wake = () => {};
  private discovering?: Promise<void>;
  private batch?: { row: AutoRun; controller: AbortController; done: Promise<void> };
  private search?: AbortController;
  private closed = false;
  constructor(deps: Deps, snapshots: VisualSnapshots, active: Set<string>) {
    this.db = deps.db;
    this.screenRetry = deps.screenRetry;
    this.desktopProofCapture = deps.desktopProofCapture;
    this.files = deps.files;
    this.copies = join(deps.directory, 'auto-copies');
    this.snapshots = snapshots;
    this.active = active;
    this.now = () => deps.clock.nowIso();
    this.timers = deps.timers;
  }
  async start(wake: () => void) {
    this.wake = wake;
    const copies = await readdir(this.copies, { withFileTypes: true }).catch(() => []);
    if (copies.length) {
      const roots = this.db
        .prepare<[], { root_path: string }>(
          `SELECT DISTINCT b.root_path FROM proof_auto_runs r JOIN workspace_bindings b ON b.id=r.binding_id WHERE r.state IN ('running','cleanup_unconfirmed')`,
        )
        .all();
      for (const { root_path } of roots) {
        const env = await checkGitEnvironment(root_path).catch(() => null);
        if (!env) continue;
        for (const copy of copies) {
          if (!copy.isDirectory() || !/^side-[a-zA-Z0-9]{6}$/.test(copy.name)) continue;
          const directory = join(this.copies, copy.name, 'copy');
          await git(root_path, ['worktree', 'remove', '--force', directory], { env }).catch(
            () => {},
          );
        }
      }
    }
    await rm(this.copies, { recursive: true, force: true });
    const at = this.now();
    this.db
      .transaction(() => {
        clearDeletedProjectRoutes(this.db);
        this.db
          .prepare(
            "UPDATE proof_auto_attempts SET state='cleanup_unconfirmed',failure_stage='cleanup',reason='cleanup_unconfirmed',finished_at=? WHERE state='running'",
          )
          .run(at);
        this.db
          .prepare(
            "UPDATE proof_auto_runs SET state='cleanup_unconfirmed',failure_stage='cleanup',reason='cleanup_unconfirmed',updated_at=?,finished_at=? WHERE state='running'",
          )
          .run(at, at);
        this.db
          .prepare("UPDATE proof_auto_runs SET state='pending_discovery' WHERE state='waiting'")
          .run();
      })
      .immediate();
  }
  async close() {
    this.closed = true;
    this.batch?.controller.abort('app_closed');
    await Promise.allSettled([this.discovering, this.batch?.done]);
  }
  async cancel(scope: Scope) {
    const project = 'projectId' in scope;
    const id = project ? scope.projectId : scope.sessionId;
    const column = project ? 'project_id' : 'session_id';
    const at = this.now();
    this.db
      .prepare(
        `UPDATE proof_auto_runs SET state='cancelled',skip_code='disabled',finished_at=?,updated_at=? WHERE ${column}=? AND (state IN ('pending_discovery','waiting') OR (state='skipped' AND skip_code='not_approved'))`,
      )
      .run(at, at, id);
    if (this.batch?.row[column] === id) {
      this.batch.controller.abort();
      await this.batch.done;
    }
  }
  private status(projectId: string, reviewed: AutoRun | null) {
    if (!this.db.prepare('SELECT 1 FROM projects WHERE id=? AND deleted_at IS NULL').get(projectId))
      throw new ToolRefusal('TARGET_NOT_FOUND', 'No such project');
    return projectStatus(this.db, projectId, reviewed);
  }
  private async reviewedStatus(projectId: string, row: AutoRun | undefined) {
    const next = row && (await this.select(row).catch(() => null));
    const plan = next && 'plan' in next ? next.plan : null;
    const reviewed = row && plan ? { ...row, plan_json: JSON.stringify(plan) } : null;
    return { status: this.status(projectId, reviewed), plan };
  }
  async settings(projectId: string) {
    const { status } = await this.reviewedStatus(projectId, latestCandidate(this.db, projectId));
    return status;
  }
  offeredRunBase(
    projectId: string,
    sessionId: string,
    runId: string,
    head: string,
    candidateId?: string,
  ) {
    const row = latestCandidate(this.db, projectId, sessionId);
    if (
      !row?.plan_json ||
      row.run_id !== runId ||
      row.session_id !== sessionId ||
      row.run_end_tree !== head ||
      (candidateId && (JSON.parse(row.plan_json) as Plan).candidateId !== candidateId)
    )
      conflict();
    this.verify(row);
    return row.run_start_tree;
  }
  async briefAutoCapture(
    projectId: string,
    sessionId: string,
    runId?: string,
  ): Promise<ProofBriefAutoCapture> {
    const current = captureStatus(this.db, projectId, sessionId, runId);
    const nonvisual = !runId && current.skipCode === 'no_visual_changes';
    if (
      current.state === 'off' ||
      current.state === 'declined' ||
      (current.skipCode !== 'not_approved' && !nonvisual)
    )
      return current;
    const pending = latestCandidate(this.db, projectId, sessionId);
    if (!pending || (runId && pending.run_id !== runId)) return current;
    if (nonvisual) {
      const active = this.db
        .prepare<[string, string, string, number], { run_id: string }>(
          `SELECT run_id FROM proof_auto_runs WHERE project_id=? AND session_id=? AND binding_id=? AND copy_generation=?
 AND state IN ('pending_discovery','waiting','running') AND plan_json IS NOT NULL ORDER BY rowid DESC LIMIT 1`,
        )
        .get(projectId, sessionId, pending.binding_id, pending.copy_generation);
      if (active)
        return withUncapturedProposals(
          captureStatus(this.db, projectId, sessionId, active.run_id),
          current,
        );
    }
    const visual = nonvisual
      ? captureStatus(this.db, projectId, sessionId, pending.run_id)
      : current;
    if (pending.state !== 'skipped' || pending.skip_code !== 'not_approved')
      return visual.needsRoutePrompt && visual.canRetry
        ? withUncapturedProposals(visual, current)
        : current;
    const { status, plan } = await this.reviewedStatus(projectId, pending);
    const { state, revision, currentOffer: offer } = status;
    if (
      !offer ||
      state === 'off' ||
      state === 'declined' ||
      latestCandidate(this.db, projectId, sessionId)?.run_id !== pending.run_id
    )
      return captureStatus(this.db, projectId, sessionId, runId);
    const offered: ProofBriefAutoCapture = {
      state,
      revision,
      status: 'idle',
      runId: offer.runId,
      candidateId: offer.candidateId,
      route: offer.screens?.[0]?.route ?? offer.route,
      ...(plan ? screenReportOf(plan) : {}),
      ...(plan?.missedScreens?.length ? { missedScreens: plan.missedScreens } : {}),
      ...(plan?.unselectedDetails?.length ? { unselectedDetails: plan.unselectedDetails } : {}),
      routeSource: offer.routeSource,
      ...(plan?.unselectedScreens?.length ? { unselectedScreens: plan.unselectedScreens } : {}),
      ...(plan?.storybook ? { storybook: true } : {}),
      ...(plan?.needsRoutePrompt ? { needsRoutePrompt: true } : {}),
      offer,
      canRetry: false,
    };
    return withUncapturedProposals(offered, current);
  }
  async restoreTemplateLabels(sessionId: string, capture: ProofBriefAutoCapture) {
    const { runId, unselectedDetails } = capture;
    if (!runId || !unselectedDetails) return capture;
    const pages = new Map<string, string>();
    for (const { name, reason } of unselectedDetails) {
      const path = reason === 'not_captured' && /\.html?$/i.test(name) && staticPath(name);
      if (path) pages.set(name, path);
    }
    if (!pages.size) return capture;
    const row = this.db
      .prepare<[string, string], Pick<AutoRun, 'original_id' | 'run_start_tree' | 'run_end_tree'>>(
        `SELECT original_id,run_start_tree,run_end_tree FROM proof_auto_runs
         WHERE session_id=? AND run_id=? AND json_extract(plan_json,'$.templatesChecked') IS NULL`,
      )
      .get(sessionId, runId);
    if (!row) return capture;
    const directory = this.files.retainedDirectory(sessionId, row.original_id);
    if (!directory) return capture;
    const paths = [...pages.values()].slice(0, 64);
    const [before, after] = await Promise.all([
      regularFiles(directory, TreeHash.parse(row.run_start_tree), git, paths),
      regularFiles(directory, TreeHash.parse(row.run_end_tree), git, paths),
    ]);
    const templates = await templateFiles(directory, before, after, paths, git);
    if (!templates.size) return capture;
    const details = unselectedDetails.map((item) => {
      const path = pages.get(item.name);
      return path && templates.has(path)
        ? { ...item, name: path, reason: 'not_verified' as const }
        : item;
    });
    return {
      ...capture,
      unselectedDetails: details,
      unselectedScreens: details.slice(0, 32).map(({ name }) => name),
    };
  }
  private verify(row: AutoRun) {
    const scope = this.files.sharedConfig.sessionScope(row.session_id);
    const binding = this.files.sharedConfig.projectScope(row.project_id);
    if (
      !binding ||
      scope.reviewOrigin ||
      scope.independentReview ||
      scope.projectId !== row.project_id ||
      scope.bindingId !== row.binding_id ||
      scope.copyGeneration !== row.copy_generation ||
      scope.baseTree !== row.session_base_tree ||
      this.files.folderIdentity(scope.root) !== row.copy_identity ||
      this.files.folderIdentity(binding.root) !== row.original_id ||
      !this.db
        .prepare(`SELECT 1 FROM work_sessions s JOIN projects p ON p.id=s.project_id JOIN runs r ON r.session_id=s.id
 JOIN result_run_targets t ON t.run_id=r.id AND t.session_id=s.id AND t.source='worktree' AND t.end_confirmed=1 AND t.owner_unconfirmed=0
 WHERE r.id=? AND s.id=? AND p.id=? AND r.status='succeeded' AND json_extract(r.snapshot_json,'$.aside') IS NOT 1
 AND t.start_tree=? AND t.end_tree=? AND s.archived_at IS NULL AND p.archived_at IS NULL AND p.deleted_at IS NULL`)
        .get(row.run_id, row.session_id, row.project_id, row.run_start_tree, row.run_end_tree)
    )
      conflict();
    return scope;
  }
  private async select(row: AutoRun): Promise<Selection> {
    if (row.run_start_tree === row.run_end_tree) return { skip: 'no_visual_changes' };
    const scope = this.verify(row);
    const directory = await this.files.resolvePreviewRoot(row.session_id);
    const config = this.files.sharedConfig.effectiveConfig(
      scope,
      this.files.projectTools.latest(scope.projectId),
    );
    const history = routeHistory(this.db, row.project_id, row.session_id, row.run_id);
    const hints = this.screenRetry && captureHints(this.db, row);
    const report = hints?.report;
    if (hints) {
      history.proposed = hints.report.screens.map(({ route }) => route);
      history.methods = hints.methods;
      if (hints.observed) history.navigated.unshift(hints.observed.screen.route);
    }
    const {
      selected,
      withStaticFallback,
      unsupported,
      visual,
      changed,
      savedMethods,
      screenInventory,
      templates,
    } = await discoverCaptures(
      { directory, baseTree: row.run_start_tree, headTree: row.run_end_tree, copy: null },
      scope,
      config,
      undefined,
      true,
      history,
    );
    if (!visual) return { skip: 'no_visual_changes' };
    const prior: Plan | null = row.plan_json ? JSON.parse(row.plan_json) : null;
    const paths = new Set(changed);
    const declared =
      report?.screens.map((screen) => ({
        ...screen,
        files: screen.files.filter((path) => paths.has(path)),
      })) ?? [];
    const observed = hints?.observed?.screen;
    const launch = report?.launch ?? hints?.observed?.launch ?? hints?.saved;
    const route =
      row.route_override ??
      declared[0]?.route ??
      observed?.route ??
      savedMethods[0]?.route ??
      history.navigated[0];
    const suggestions = async function* (): AsyncGenerator<AutoSuggestion> {
      if (launch && route) {
        if (!launch.installCommand && !launch.dependencyFiles) {
          const known = selected.find(
            ({ candidate, service }) =>
              candidate.source !== 'static' &&
              !candidate.preparation &&
              !service.shellId &&
              service.command === launch.command &&
              (service.cwd ?? '.') === (launch.cwd ?? '.'),
          );
          if (known) yield known;
        }
        try {
          yield suggestedCapture(launch, route);
        } catch {}
      }
      yield* withStaticFallback();
    };
    for await (const {
      candidate,
      service,
      saved,
      scriptName,
      needsRoutePrompt,
      unselectedScreens,
      relatedScreen: related,
      launch: proposed,
    } of suggestions()) {
      if (candidate.source === 'static' && observed && !report?.launch) continue;
      const usable = ({ route }: ScreenProposal) =>
        candidate.source !== 'static' || !templates.has(staticPath(route) ?? '');
      const proposals = declared.filter(usable);
      if (
        candidate.source === 'static' &&
        (templates.has(staticPath(row.route_override ?? candidate.route) ?? '') ||
          (!row.route_override && declared.length && !proposals.length))
      )
        continue;
      if (
        row.route_override &&
        (!prior ||
          prior.definition.source !== candidate.source ||
          prior.definition.service.id !== service.id ||
          prior.recipe.cwd !== (service.cwd ?? '.') ||
          (candidate.framework === 'Storybook' && !isStoryRoute(row.route_override)))
      )
        continue;
      const htmlName =
        candidate.source === 'static' ? candidate.relatedPath?.split('/').at(-1) : undefined;
      const scenario = VisualScenarioConfig.parse({
        scenarioId: saved?.scenarioId ?? 'auto_' + candidate.id,
        name:
          saved?.name ??
          candidate.framework ??
          (htmlName && htmlName.length <= 120 ? htmlName : 'Preview'),
        revision: saved?.revision ?? 1,
        serviceCommandId: service.id,
        route: row.route_override ?? candidate.route,
        viewports: candidate.viewports,
        themes: candidate.themes,
        readiness: candidate.readiness,
        ...(saved?.component ? { component: saved.component } : {}),
        ...(candidate.preparation ? { preparation: candidate.preparation } : {}),
      });
      const definition: CaptureDefinition = {
        scenario,
        service,
        source: candidate.source,
        ...(proposed ? { launch: proposed } : {}),
        ...(scriptName ? { scriptName } : {}),
      };
      try {
        if (scenario.preparation === 'pnpm_frozen') {
          for (const tree of new Set([row.session_base_tree, row.run_start_tree]))
            preparationInputs(directory, tree);
        } else if (
          scenario.preparation === 'npm_ci' &&
          row.session_base_tree !== row.run_start_tree &&
          row.session_base_tree !== row.run_end_tree
        ) {
          readNpmPreparationInputs(directory, row.session_base_tree);
        }
        const { recipe, digest } = captureContent(directory, definition, row.run_end_tree);
        const scopeHash = captureScope({ ...scope, originalId: row.original_id }, recipe);
        const plan: Plan = {
          ...(prior?.manual ? { manual: prior.manual } : {}),
          definition,
          ...(proposed && proposed === hints?.saved ? { savedLaunch: true } : {}),
          recipe,
          candidateId: candidate.id,
          ...(unselectedScreens?.length ? { unselectedScreens } : {}),
          ...(related ? { relatedScreen: true } : {}),
          ...(candidate.framework === 'Storybook' ? { storybook: true } : {}),
          routeSource: row.route_override ? 'saved_route' : candidate.routeSource,
          ...(needsRoutePrompt && !row.route_override ? { needsRoutePrompt: true } : {}),
          scopeHash,
          digests: { [row.run_end_tree]: digest },
        };
        if (hints && report) {
          plan.inventory = screenInventory();
          plan.templatesChecked = true;
          if (candidate.relatedPath && paths.has(candidate.relatedPath))
            plan.relatedFile = candidate.relatedPath;
          else if (changed.length === 1) plan.relatedFile = changed[0];
          plan.screenReport = report.status;
          if (report.noVisibleChange) plan.noVisibleChange = report.noVisibleChange;
          if (!row.route_override) {
            if (mayOfferScreenRetry(this.db, row.run_id)) plan.mayRetryScreens = true;
            plan.screens = compatibleScreens(plan, proposals);
            if (declared.length && !plan.screens) plan.screenFailure = 'incompatible';
            const left = declared.filter(
              (screen) => !plan.screens?.some((s) => sameState(s, screen)),
            );
            if (left.length)
              plan.missedScreens = left.map((screen) => ({
                ...screenState(screen),
                files: screen.files.slice(0, 8),
                reason: 'incompatible',
              }));
            if (!declared.length && observed) {
              plan.screens = compatibleScreens(plan, [{ ...observed, files: changed.slice(0, 8) }]);
              if (plan.screens) plan.replayMethod = 'agent_navigation';
            } else if (!declared.length) {
              plan.screens = compatibleScreens(
                plan,
                savedMethods.filter((s) => usable(s) && hints.matches(s, scopeHash)),
              );
              if (plan.screens) plan.replayMethod = 'saved_method';
            }
            if (plan.screens && plan.needsRoutePrompt) {
              plan.fallbackNeedsPrompt = true;
              delete plan.needsRoutePrompt;
            }
          }
          unselected(
            plan,
            plan.screens?.map((s) => s.route) ?? (plan.needsRoutePrompt ? [] : [scenario.route]),
            plan.screens ?? declared,
          );
        }
        return { plan };
      } catch {}
    }
    if (report?.launch || (launch && route)) return { skip: 'unsupported_launch' };
    if (templates.size) return { skip: 'template_source' };
    return { skip: unsupported ? `unsupported_manager_${unsupported}` : 'no_preview_candidate' };
  }
  private receipt(operationId: string, hash: string, sessionId?: string) {
    const prior = this.db
      .prepare<[string], { request_hash: string }>(
        'SELECT request_hash FROM workbench_operations WHERE operation_id=?',
      )
      .get(operationId);
    if (prior && prior.request_hash !== hash) conflict();
    if (prior) return true;
    const at = this.now();
    this.db
      .prepare(
        `INSERT INTO workbench_operations(operation_id,request_hash,target_json,kind,state,created_at,updated_at) VALUES(?,?,?,'proof.auto-capture','succeeded',?,?)`,
      )
      .run(operationId, hash, JSON.stringify({ sessionId }), at, at);
    return false;
  }
  async decide(projectId: string, request: ProjectAutoCaptureDecisionRequest) {
    const { expectedHash, expectedRevision, action, operationId } = request;
    const hash = hashValue([projectId, request]);
    if (request.action === 'guidance') {
      const updated = this.db
        .transaction(() => {
          if (this.receipt(operationId, hash)) return false;
          const current = approval(this.db, projectId);
          const binding = this.files.sharedConfig.projectScope(projectId);
          if (
            !binding ||
            current?.state !== 'approved' ||
            current.revision !== expectedRevision ||
            !this.db
              .prepare(
                'SELECT 1 FROM project_auto_capture_grants WHERE project_id=? AND scope_hash=? AND binding_id=? AND original_id=?',
              )
              .get(projectId, expectedHash, binding.bindingId, current.original_id) ||
            current.binding_id !== binding.bindingId ||
            current.original_id !== this.files.folderIdentity(binding.root)
          )
            conflict();
          this.db
            .prepare(`UPDATE project_auto_capture
          SET guided_screens=?, revision=revision+1, updated_at=? WHERE project_id=?`)
            .run(Number(request.guidedScreens), this.now(), projectId);
          return true;
        })
        .immediate();
      if (updated && this.batch?.row.project_id === projectId && !request.guidedScreens)
        this.search?.abort();
      return this.settings(projectId);
    }
    const { sessionId } = request;
    const row = latestCandidate(this.db, projectId, sessionId);
    const selection =
      row && (expectedHash || action === 'approve' || action === 'dismiss')
        ? await this.select(row).catch(() => null)
        : null;
    const changed = this.db
      .transaction(() => {
        if (this.receipt(operationId, hash, sessionId)) return false;
        const plan = selection && 'plan' in selection ? selection.plan : null;
        const current = this.status(
          projectId,
          row && plan ? { ...row, plan_json: JSON.stringify(plan) } : null,
        );
        if (current.revision !== expectedRevision) conflict();
        if (
          action === 'approve' ||
          action === 'allow_once' ||
          action === 'dismiss' ||
          (expectedHash && !(action === 'off' && expectedHash === current.scopeHash))
        ) {
          if (
            !plan ||
            !row ||
            !current.currentOffer ||
            latestCandidate(this.db, projectId, sessionId)?.run_id !== row.run_id ||
            (expectedHash && plan.scopeHash !== expectedHash) ||
            plan.scopeHash !== current.currentOffer.scopeHash ||
            plan.candidateId !== current.currentOffer.candidateId ||
            ('candidateId' in request &&
              request.candidateId &&
              plan.candidateId !== request.candidateId) ||
            (request.runId && request.runId !== row.run_id) ||
            (sessionId && sessionId !== row.session_id)
          )
            conflict();
          this.verify(row);
        }
        const at = this.now();
        if (action === 'allow_once' || action === 'dismiss') {
          if (!row || !plan || current.state === 'off' || current.state === 'declined') conflict();
          const once = action === 'allow_once';
          const result = this.db
            .prepare(`UPDATE proof_auto_runs SET state=?,skip_code=?,plan_json=?,
            once_approval_ref=?,once_scope_hash=?,once_recipe_json=?,once_guided=?,approval_revision=?,approval_ref=?,
            finished_at=?,updated_at=? WHERE run_id=? AND session_id=? AND state='skipped' AND skip_code='not_approved'`)
            .run(
              once && !plan.needsRoutePrompt ? 'waiting' : 'skipped',
              once ? null : 'dismissed',
              JSON.stringify(plan),
              once ? operationId : null,
              once ? plan.scopeHash : null,
              once ? JSON.stringify(plan.recipe) : null,
              Number(request.action === 'allow_once' && (request.guidedScreens ?? true)),
              once ? expectedRevision : null,
              once ? operationId : null,
              once && !plan.needsRoutePrompt ? null : at,
              at,
              request.runId,
              sessionId,
            );
          if (!result.changes) conflict();
          return true;
        }
        const approved = action === 'approve' && !!plan && !!row;
        const state = approved ? 'approved' : action === 'off' ? 'off' : 'declined';
        const revision = expectedRevision + 1;
        this.db
          .prepare(
            `INSERT OR REPLACE INTO project_auto_capture(project_id,binding_id,original_id,state,scope_hash,approval_ref,approved_recipe_json,revision,updated_at,guided_screens) VALUES(?,?,?,?,?,?,?,?,?,?)`,
          )
          .run(
            projectId,
            row?.binding_id ?? null,
            row?.original_id ?? null,
            state,
            approved ? plan.scopeHash : null,
            approved ? operationId : null,
            approved ? JSON.stringify(plan.recipe) : null,
            revision,
            at,
            Number(request.action === 'approve' && (request.guidedScreens ?? true)),
          );
        if (approved) {
          this.db
            .prepare(`INSERT OR REPLACE INTO project_auto_capture_grants
            (project_id,scope_hash,binding_id,original_id,approval_ref,approved_recipe_json,approved_at)
            VALUES(?,?,?,?,?,?,?)`)
            .run(
              projectId,
              plan.scopeHash,
              row.binding_id,
              row.original_id,
              operationId,
              JSON.stringify(plan.recipe),
              at,
            );
        } else {
          this.db
            .prepare('DELETE FROM project_auto_capture_grants WHERE project_id=?')
            .run(projectId);
          this.db
            .prepare(
              'UPDATE proof_auto_runs SET once_approval_ref=NULL,once_scope_hash=NULL,once_recipe_json=NULL,once_guided=0 WHERE project_id=? AND once_approval_ref IS NOT NULL',
            )
            .run(projectId);
        }
        if (approved && ['skipped', 'cancelled', 'superseded', 'failed'].includes(row.state)) {
          const updated = this.db
            .prepare(
              `UPDATE proof_auto_runs SET state=?,plan_json=?,skip_code=NULL,reason=NULL,failure_stage=NULL,approval_revision=?,approval_ref=?,finished_at=?,updated_at=? WHERE run_id=? AND state=?`,
            )
            .run(
              plan.needsRoutePrompt ? 'skipped' : 'waiting',
              JSON.stringify(plan),
              revision,
              plan.definition.source === 'static' ? 'static_' + row.run_id : operationId,
              plan.needsRoutePrompt ? at : null,
              at,
              row.run_id,
              row.state,
            );
          if (!updated.changes) conflict();
        }
        return true;
      })
      .immediate();
    if (changed && (action === 'off' || action === 'decline')) await this.cancel({ projectId });
    this.wake();
    return this.status(projectId, latestCandidate(this.db, projectId, sessionId) ?? null);
  }
  retry(sessionId: string, projectId: string, request: ProofAutoCaptureRetryRequest) {
    const status = this.db
      .transaction(() => {
        const current = captureStatus(this.db, projectId, sessionId, request.runId);
        if (this.receipt(request.operationId, hashValue([sessionId, request]), sessionId))
          return current;
        if (!current.runId || !current.canRetry || this.active.has(sessionId)) conflict();
        if (current.needsRoutePrompt && current.status === 'skipped' && !request.route) conflict();
        if (request.route && current.storybook && !isStorybookCaptureRoute(request.route))
          throw new ToolRefusal('SCHEMA_INVALID', 'Use a local Storybook story URL.');
        const at = this.now();
        const result = this.db
          .prepare(`UPDATE proof_auto_runs SET state='pending_discovery',skip_code=NULL,reason=NULL,failure_stage=NULL,finished_at=NULL,updated_at=?,plan_json=json_set(json_remove(plan_json,'$.screenFailure','$.failedRoute','$.missedScreens','$.correctedScreens'),'$.manual',?),route_override=coalesce(?,route_override)
 WHERE run_id=? AND session_id=? AND state IN ('completed','failed','cleanup_unconfirmed','cancelled','skipped')`)
          .run(at, request.operationId, request.route ?? null, current.runId, sessionId);
        if (!result.changes) conflict();
        return captureStatus(this.db, projectId, sessionId, current.runId);
      })
      .immediate();
    this.wake();
    return status;
  }
  private async discover(row: AutoRun) {
    const db = this.db;
    const selected: Selection = await this.select(row).catch(() => ({ skip: 'other' as const }));
    if (this.closed) return;
    db.transaction(() => {
      if (
        !db
          .prepare("SELECT 1 FROM proof_auto_runs WHERE run_id=? AND state='pending_discovery'")
          .get(row.run_id)
      )
        return;
      const at = this.now();
      const auth = approval(db, row.project_id);
      const plan = 'plan' in selected ? selected.plan : null;
      const permitted =
        plan && captureGrant(db, row.run_id, plan.scopeHash, plan.definition.source);
      const skip =
        auth?.state === 'declined' || auth?.state === 'off'
          ? 'disabled'
          : 'skip' in selected
            ? selected.skip
            : permitted
              ? null
              : 'not_approved';
      if (plan && !plan.manual) {
        db.prepare(
          `UPDATE proof_auto_runs SET state='superseded',skip_code='superseded',finished_at=?,updated_at=? WHERE project_id=? AND rowid<(SELECT rowid FROM proof_auto_runs WHERE run_id=?) AND session_id=? AND (state='waiting' OR (state='skipped' AND skip_code='not_approved'))`,
        ).run(at, at, row.project_id, row.run_id, row.session_id);
      }
      db.prepare(
        `UPDATE proof_auto_runs SET state=?,skip_code=?,plan_json=?,approval_revision=?,approval_ref=?,updated_at=?,finished_at=? WHERE run_id=? AND state='pending_discovery'`,
      ).run(
        skip || plan?.needsRoutePrompt ? 'skipped' : 'waiting',
        skip,
        plan ? JSON.stringify(plan) : null,
        permitted ? (auth?.revision ?? 0) : null,
        permitted?.ref ?? null,
        at,
        skip || plan?.needsRoutePrompt ? at : null,
        row.run_id,
      );
    }).immediate();
  }
  pass(allowed: boolean) {
    if (this.closed) return;
    if (!this.discovering) {
      const next = this.db
        .prepare<[], AutoRun>(
          "SELECT * FROM proof_auto_runs WHERE state='pending_discovery' ORDER BY rowid LIMIT 1",
        )
        .get();
      if (next) {
        this.discovering = this.discover(next).finally(() => {
          delete this.discovering;
          this.wake();
        });
        void this.discovering.catch(() => {});
      }
    }
    if (this.discovering || this.batch || !allowed) return;
    const row = this.db
      .prepare<[], AutoRun>("SELECT * FROM proof_auto_runs WHERE state='waiting' ORDER BY rowid")
      .all()
      .find((r) => !this.active.has(r.session_id));
    if (!row) return;
    const claim = this.db.prepare(
      "UPDATE proof_auto_runs SET state='running',updated_at=? WHERE run_id=? AND state='waiting'",
    );
    const slot = reserveBackgroundProcessGroup();
    try {
      if (!claim.run(this.now(), row.run_id).changes) {
        slot.releaseConfirmed();
        return;
      }
    } catch (error) {
      slot.releaseConfirmed();
      throw error;
    }
    this.active.add(row.session_id);
    const controller = new AbortController();
    const done = this.run(row, controller.signal)
      .catch((error) => {
        const cleanup = error instanceof CaptureFailure && error.reason === 'cleanup_unconfirmed';
        const state = cleanup
          ? 'cleanup_unconfirmed'
          : controller.signal.aborted
            ? 'cancelled'
            : 'failed';
        const stage = error instanceof CaptureFailure ? error.stage : 'other';
        const reason =
          error instanceof CaptureFailure ? (error.detail ?? error.reason) : 'capture_failed';
        this.finish(
          row,
          state,
          state === 'cancelled' ? null : stage,
          state === 'cancelled' ? null : reason,
          error instanceof SnapshotCapacityExceeded
            ? 'capacity_exceeded'
            : state === 'cancelled'
              ? controller.signal.reason === 'app_closed'
                ? 'app_closed'
                : 'disabled'
              : null,
        );
      })
      .finally(() => {
        slot.releaseConfirmed();
        this.active.delete(row.session_id);
        delete this.batch;
        this.wake();
      });
    this.batch = { row, controller, done };
    void done.catch(() => {});
  }
  private finish(
    row: AutoRun,
    state: AutoRun['state'],
    stage: Failure | null,
    reason: string | null,
    skip: string | null = null,
  ) {
    const at = this.now();
    this.db.transaction(() => {
      this.db
        .prepare(
          "UPDATE proof_auto_attempts SET state=?,failure_stage=?,reason=?,finished_at=? WHERE run_id=? AND state='running'",
        )
        .run(state === 'skipped' ? 'cancelled' : state, stage, reason, at, row.run_id);
      this.db
        .prepare(
          "UPDATE proof_auto_runs SET state=?,failure_stage=?,reason=?,skip_code=?,finished_at=?,updated_at=? WHERE run_id=? AND state='running'",
        )
        .run(state, stage, reason, skip, at, at, row.run_id);
    })();
  }
  private async run(row: AutoRun, signal: AbortSignal) {
    const { files, db } = this;
    const {
      session_id: sessionId,
      binding_id: bindingId,
      copy_generation: copyGeneration,
      run_id: runId,
      session_base_tree: base,
      run_start_tree: start,
      run_end_tree: end,
    } = row;
    if (!row.plan_json) conflict();
    const plan = JSON.parse(row.plan_json) as Plan;
    const { definition, scopeHash } = plan;
    const { scenario, service } = definition;
    const live = () => {
      if (signal.aborted) throw new CaptureFailure('not_run');
      const scope = this.verify(row);
      if (
        captureGrant(db, runId, scopeHash, definition.source)?.ref !== row.approval_ref ||
        !db.prepare("SELECT 1 FROM proof_auto_runs WHERE run_id=? AND state='running'").get(runId)
      )
        conflict();
      return scope;
    };
    const scope = live();
    const directory = await files.resolvePreviewRoot(sessionId);
    if (definition.source !== 'package') {
      const current = await this.select(row);
      live();
      if (
        !('plan' in current) ||
        current.plan.scopeHash !== scopeHash ||
        current.plan.candidateId !== plan.candidateId
      ) {
        db.prepare(
          "UPDATE proof_auto_runs SET state='pending_discovery',updated_at=? WHERE run_id=? AND state='running'",
        ).run(this.now(), runId);
        return;
      }
    }
    const omitted: NonNullable<Plan['omitted']> = {};
    const omit = (tree: string, reason: 'scope_changed' | 'unavailable') => {
      if (tree === base && tree !== end) omitted.sessionBase = reason;
      if (tree === start && tree !== end) omitted.runStart = reason;
    };
    const trees: string[] = [];
    plan.digests = {};
    for (const tree of anchors(row)) {
      try {
        const content = captureContent(directory, definition, tree);
        if (captureScope({ ...scope, originalId: row.original_id }, content.recipe) !== scopeHash) {
          omit(tree, 'scope_changed');
          continue;
        }
        plan.digests[tree] = content.digest;
        trees.push(tree);
      } catch {
        omit(tree, scriptChanged(directory, tree, plan) ? 'scope_changed' : 'unavailable');
      }
    }
    if (!plan.digests[end]) throw new CaptureFailure('source_drift');
    live();
    const backend = await selectProofBrowser(this.desktopProofCapture, signal);
    const executableHash = hashValue('identity' in backend ? backend.identity : backend);
    const previous =
      'path' in backend
        ? db
            .prepare<[string], { plan_json: string }>(
              `SELECT plan_json FROM proof_auto_runs WHERE json_extract(plan_json,'$.executableHash')=? AND json_extract(plan_json,'$.browser.version') IS NOT NULL ORDER BY rowid DESC LIMIT 1`,
            )
            .get(executableHash)
        : undefined;
    let browser: BrowserIdentity | undefined =
      'identity' in backend
        ? backend.identity
        : previous
          ? JSON.parse(previous.plan_json).browser
          : undefined;
    live();
    const clock = this.snapshots.clock(sessionId);
    const preflight = async () => {
      if (!('path' in backend)) return;
      live();
      await checkExternalBrowser(join(this.copies, 'browser'), backend);
    };
    const savePlan = () =>
      db
        .prepare("UPDATE proof_auto_runs SET plan_json=? WHERE run_id=? AND state='running'")
        .run(JSON.stringify({ ...plan, executableHash, browser }), runId);
    live();
    savePlan();
    const checks: (() => void)[] = [];
    const variantCount = scenario.viewports.length * scenario.themes.length;
    const hasInstall = !!scenario.preparation || !!plan.recipe.installCommand;
    const captureBatch = async (
      screens?: ScreenProposal[],
      mode?: Exploration | 'replay' | 'method',
    ) => {
      const exploration = typeof mode === 'object' ? mode : undefined;
      const captureSignal = exploration?.signal ?? signal;
      let observation: ScreenObservation | undefined;
      const missed = new Map<number, MissedScreen>();
      const render: VisualScenarioConfig = screens
        ? {
            ...scenario,
            component: undefined,
            readiness: {
              kind: 'selector',
              value: plan.storybook ? '#storybook-root > *' : 'body',
              timeoutMs: scenario.readiness.timeoutMs,
            },
          }
        : scenario;
      const recipes = screens
        ? screens.flatMap((screen) => captureRecipes(render, scopeHash, clock, screen))
        : captureRecipes(render, scopeHash, clock);
      const conditions = { sessionId, bindingId, copyGeneration, recipes };
      let indices = exploration ? [exploration.variant] : recipes.map((_, i) => i);
      const failedRoutes = new Set<string>();
      const existing =
        browser && !plan.manual && !mode
          ? await this.snapshots.existing({ ...conditions, browser }, trees, end)
          : new Map<string, Frame[]>();
      if (existing.size < trees.length) await preflight();
      const images = new Map<string, Frame[]>(existing);
      const unpaired = new Map<number, Frame>();
      const omissions = { ...omitted };
      let rejected: ScreenObservation['failure'];
      let rejectedHead = false;
      let longWait = false;
      let failure: CaptureFailure | undefined;
      let moving = [...images.values()].some((frames) =>
        frames.some((frame) => frame.stability === 'unstable'),
      );
      const photograph = async (tree: string, recheck = false) => {
        live();
        const operationId = 'capture_' + randomUUID();
        const claimed = db
          .prepare(`INSERT INTO proof_auto_attempts(operation_id,run_id,session_id,binding_id,copy_generation,tree,conditions_hash,is_manual,state,started_at)
 VALUES(?,?,?,?,?,?,?,?,'running',?) ON CONFLICT DO NOTHING`)
          .run(
            operationId,
            runId,
            sessionId,
            bindingId,
            copyGeneration,
            tree,
            hashValue({
              ...conditions,
              executableHash,
              recheck,
              ...(exploration
                ? { explore: exploration.variant, attempt: operationId }
                : mode
                  ? { guidedReplay: mode }
                  : {}),
            }),
            Number(!!plan.manual),
            this.now(),
          );
        if (!claimed.changes) throw new CaptureFailure('not_run');
        const authorize = (checkout?: string) => {
          if (captureSignal.aborted) throw new CaptureFailure('not_run');
          const digest = plan.digests[tree];
          if (!digest) throw new CaptureFailure('source_drift', hasInstall ? 'install' : 'start');
          files.sharedConfig.execution(
            scope,
            'scenario',
            scenario.scenarioId,
            definition,
            service.command,
            {
              automatic: true,
              autoCapture: {
                runId,
                revision: row.approval_revision,
                approvalRef: row.approval_ref,
                authenticated: false,
                digest,
              },
              tree,
              sideTree: tree,
              launchRoot: checkout ?? directory,
              readTree: !checkout,
              cwd: service.cwd,
              owner: { operationId },
            },
          );
        };
        let stage: Failure = hasInstall ? 'install' : 'start';
        try {
          authorize();
          const preparation = scenario.preparation
            ? await planPreparation(
                directory,
                tree,
                scenario.preparation,
                files.sharedConfig.projectScope(row.project_id)?.root,
              )
            : undefined;
          const stability: Stability[] = [];
          const blocked: number[] = [];
          const observations: ScreenObservation[] = [];
          const bytes = await captureTree(
            {
              staticTree: definition.source === 'static',
              sourceDirectory: directory,
              copyRoot: this.copies,
              now: this.now,
              signal: captureSignal,
              current: async () => {
                authorize();
                return true;
              },
              capture: async (input) => {
                const dispatch = () => authorize(input.staticTree ? undefined : input.directory);
                if (preparation)
                  await prepareCapture(
                    input,
                    preparation,
                    { sessionId, operationId },
                    dispatch,
                    captureSignal,
                  );
                else if (plan.recipe.installCommand)
                  await prepareSuggestedCapture(
                    input,
                    plan.recipe,
                    { sessionId, operationId },
                    dispatch,
                    captureSignal,
                  );
                stage = 'start';
                return browserCapture(
                  service,
                  'path' in backend ? backend.path : backend,
                  this.timers,
                  dispatch,
                  captureSignal,
                  undefined,
                  undefined,
                  {
                    clock,
                    stability,
                    screens,
                    observations,
                    guide: exploration?.guide,
                    suggested: definition.source === 'suggested',
                    guidedReplay: mode === 'replay' || mode === 'method',
                    variantIndices:
                      screens && (exploration || indices.length !== recipes.length)
                        ? indices
                        : undefined,
                    previous: tree !== end,
                    longWait,
                    shortWait: moving,
                    launched: (identity) => {
                      if (
                        browser &&
                        (browser.kind !== identity.kind || browser.version !== identity.version)
                      )
                        throw new CaptureFailure('browser_unavailable');
                      browser = identity;
                      savePlan();
                    },
                  },
                )(input);
              },
            },
            render,
            tree,
            blocked,
          );
          authorize();
          if (exploration) {
            observation = observations[0];
            if (!observation || observation.failure) {
              db.prepare(
                "UPDATE proof_auto_attempts SET state='failed',failure_stage='readiness',reason=?,finished_at=? WHERE operation_id=? AND state='running'",
              ).run(observation?.failure ?? 'action', this.now(), operationId);
            } else {
              db.prepare(
                "UPDATE proof_auto_attempts SET state='completed',finished_at=? WHERE operation_id=? AND state='running'",
              ).run(this.now(), operationId);
            }
            return;
          }
          if (screens) {
            const result = observedFrames(
              render,
              bytes,
              stability,
              blocked,
              observations,
              indices,
              tree !== end,
            );
            for (const [index, reason] of result.failed) {
              const group = Math.floor(index / variantCount);
              const screen = screens[group]!;
              failedRoutes.add(screen.route);
              if (!missed.has(group) || missed.get(group)?.reason === 'unstable') {
                const n = indices.indexOf(index);
                const last = tree === end ? observations[n]?.lastStablePng : undefined;
                missed.set(group, {
                  screen,
                  reason,
                  variant: index % variantCount,
                  previousOnly: tree !== end,
                  bytes:
                    tree !== end
                      ? images.get(end)?.[n]?.bytes
                      : last
                        ? Buffer.from(last, 'base64')
                        : stability[n] === 'stable'
                          ? bytes[n]
                          : undefined,
                });
              }
              if (!rejected || (tree === end && rejected === 'unstable')) rejected = reason;
              rejectedHead ||= tree === end;
            }
            if (result.failed.size) {
              const heads = tree !== end && images.get(end);
              if (heads)
                for (const index of result.failed.keys()) {
                  const head = heads[indices.indexOf(index)];
                  if (head?.stability === 'stable' && !head.blockedWriteRequests)
                    unpaired.set(index, head);
                }
              for (const [key, frames] of images)
                images.set(
                  key,
                  frames.filter((_, i) => !result.failed.has(indices[i]!)),
                );
              indices = indices.filter((index) => !result.failed.has(index));
            }
            if (!indices.length) {
              images.clear();
              if (unpaired.size) images.set(end, []);
              db.prepare(
                "UPDATE proof_auto_attempts SET state='failed',failure_stage='readiness',reason=?,finished_at=? WHERE operation_id=? AND state='running'",
              ).run(rejected, this.now(), operationId);
              return;
            }
            images.set(tree, result.frames);
          } else images.set(tree, checkedFrames(render, bytes, stability, blocked));
          moving ||= stability.includes('unstable');
          checks.push(() => authorize());
        } catch (error) {
          if (
            signal.aborted ||
            (error instanceof CaptureFailure && error.reason === 'cleanup_unconfirmed')
          )
            throw error;
          failure =
            error instanceof CaptureFailure ? error : new CaptureFailure('build_failed', stage);
          if (tree === base && tree !== end) omissions.sessionBase = 'unavailable';
          if (tree === start && tree !== end) omissions.runStart = 'unavailable';
          db.prepare(
            "UPDATE proof_auto_attempts SET state='failed',failure_stage=?,reason=?,finished_at=? WHERE operation_id=? AND state='running'",
          ).run(failure.stage, failure.detail ?? failure.reason, this.now(), operationId);
        }
      };
      if (
        existing.has(start) &&
        db
          .prepare(`
      SELECT 1 FROM proof_auto_runs WHERE session_id=? AND binding_id=? AND copy_generation=?
      AND run_end_tree=? AND state='completed' AND json_extract(plan_json,'$.longWait')=1
      AND json_extract(plan_json,'$.scopeHash')=? AND coalesce(json_extract(plan_json,'$.screens[0].route'),json_extract(plan_json,'$.definition.scenario.route'))=? LIMIT 1
    `)
          .get(
            sessionId,
            bindingId,
            copyGeneration,
            start,
            scopeHash,
            screens?.[0]?.route ?? scenario.route,
          )
      )
        longWait = true;
      const shoot = async (targets: string[], recheck = false) => {
        const order = screens ? [end, ...targets.filter((tree) => tree !== end)] : targets;
        for (const tree of order) {
          if (!recheck && existing.has(tree)) continue;
          images.delete(tree);
          await photograph(tree, recheck);
          if (!indices.length || (screens && tree === end && !images.has(end))) break;
        }
      };
      await shoot(exploration ? [end] : trees);
      const same = () => {
        const after = images.get(end);
        const groups = new Map<number, string[]>();
        if (!after || exploration) return groups;
        for (const group of new Set(indices.map((index) => Math.floor(index / variantCount)))) {
          if (missed.has(group)) continue;
          const frames = (items: Frame[]) =>
            items.filter((_, i) => Math.floor(indices[i]! / variantCount) === group);
          const prior = trees.filter((tree) => {
            const before = images.get(tree);
            return tree !== end && before && identicalScreens(frames(before), frames(after));
          });
          if (prior.length) groups.set(group, prior);
        }
        return groups;
      };
      const recheck =
        screens || plan.mayRetryScreens || plan.relatedScreen || relatedScreen(plan.routeSource)
          ? same()
          : new Map<number, string[]>();
      const identical = [...new Set([...recheck.values()].flat())];
      if (identical.length) {
        if (existing.size === trees.length) await preflight();
        longWait = true;
        moving = false;
        const original = indices;
        const previous = new Map(images);
        const selected = (index: number) => recheck.has(Math.floor(index / variantCount));
        indices = original.filter(selected);
        const subset = indices.length < original.length;
        for (const [tree, frames] of previous)
          images.set(
            tree,
            frames.filter((_, i) => selected(original[i]!)),
          );
        await shoot([...identical, end], true);
        if (subset) {
          const keep = original.filter((index) => !selected(index) || indices.includes(index));
          for (const [tree, frames] of previous) {
            const updated = images.get(tree);
            if (!updated && indices.length) continue;
            images.set(
              tree,
              keep.map((index) =>
                selected(index)
                  ? updated![indices.indexOf(index)]!
                  : frames[original.indexOf(index)]!,
              ),
            );
          }
          indices = keep;
        }
      }
      const unchangedGroups =
        identical.length && !failure
          ? [...same()]
              .filter(([, prior]) => prior.length === trees.length - 1)
              .map(([group]) => group)
          : [];
      const unchanged =
        !!unchangedGroups.length &&
        !rejected &&
        !moving &&
        unchangedGroups.length === (screens?.length ?? 1);
      const partial = (!!unchangedGroups.length && !unchanged) || unpaired.size > 0;
      if (images.has(end) && [base, start].some((tree) => tree !== end && images.has(tree))) {
        failure = undefined;
      } else if (
        images.has(end) &&
        (omissions.sessionBase === 'unavailable' || omissions.runStart === 'unavailable')
      ) {
        failure ??= new CaptureFailure('source_drift');
      }
      if (unchangedGroups.length) {
        const targets = screens ?? [
          {
            route: render.route,
            focus: render.name,
            reason: render.name,
            files: plan.relatedFile ? [plan.relatedFile] : [],
          },
        ];
        for (const [i, screen] of targets.entries()) {
          if (!unchangedGroups.includes(i)) continue;
          missed.set(i, {
            screen,
            variant: 0,
            reason: 'identical',
            bytes: images.get(end)?.[indices.indexOf(i * variantCount)]?.bytes,
          });
        }
      }
      return {
        observation,
        missed: [...missed.values()],
        unpaired: [...unpaired].map(([index, frame]) => ({
          frame,
          recipe: recipes[index]!,
          screen: screens?.[Math.floor(index / variantCount)],
          ordinal: index % variantCount,
        })),
        conditions: { ...conditions, recipes: indices.map((index) => recipes[index]!) },
        variants: indices.map((index) => ({
          screen: screens?.[Math.floor(index / variantCount)],
          ordinal: index % variantCount,
        })),
        failedRoutes,
        images,
        omissions,
        longWait,
        rejected,
        rejectedHead,
        partial,
        unchanged,
        failure,
        screens,
      };
    };
    const declared = plan.screens;
    const incompatible = plan.missedScreens ?? [];
    const misses = new Map<ScreenProposal, MissedScreen>();
    const replacements = new Map<ScreenProposal, ScreenProposal>();
    const noteMisses = (items: MissedScreen[]) => {
      for (const item of items) misses.set(item.screen, item);
    };
    const replace = (intended: ScreenProposal, screen: ScreenProposal) => {
      if (recovers(intended, screen)) replacements.set(intended, screen);
    };
    let intended = declared ?? [];
    const recordMissed = async (captured: Parameters<typeof missedStates>[3]) => {
      const corrected = [...replacements].filter(([, to]) =>
        captured.some(({ screen }) => screen === to),
      );
      if (corrected.length)
        plan.correctedScreens = corrected.map(([from, to]) => ({
          from: screenState(from),
          to: screenState(to),
        }));
      const states = missedStates(
        intended,
        misses,
        replacements,
        captured,
        scenario.viewports.flatMap(({ label }) => scenario.themes.map(() => label)),
      );
      const stop = states.find(
        ({ entry, bytes }) => bytes?.length && (!captured.length || entry.reason !== 'identical'),
      );
      if (stop?.bytes) {
        stop.entry.reached = true;
        await this.snapshots.recordStop(sessionId, runId, live, {
          route: stop.entry.route,
          bytes: stop.bytes,
        });
      } else if (plan.manual && captured.length)
        await this.snapshots.recordStop(sessionId, runId, live);
      plan.missedScreens = [
        ...states.map(({ entry }) =>
          plan.replayMethod ? { ...entry, focus: entry.route.slice(0, 120) } : entry,
        ),
        ...incompatible,
      ].slice(0, 3);
    };
    const first = await captureBatch(declared, plan.replayMethod ? 'method' : undefined);
    live();
    if (
      plan.savedLaunch &&
      definition.launch &&
      !first.images.has(end) &&
      (first.failure?.stage === 'start' || first.failure?.stage === 'install') &&
      forgetLaunch(db, row, definition.launch)
    ) {
      const next = await this.select(row);
      live();
      if (
        'plan' in next &&
        next.plan.scopeHash !== scopeHash &&
        next.plan.definition.source !== 'static'
      ) {
        db.prepare(
          "UPDATE proof_auto_runs SET state='pending_discovery',updated_at=? WHERE run_id=? AND state='running'",
        ).run(this.now(), runId);
        return;
      }
    }
    if (plan.replayMethod === 'saved_method')
      for (const miss of first.missed)
        if (!miss.previousOnly && miss.reason !== 'identical' && miss.reason !== 'unstable')
          forgetScreen(db, row.project_id, scopeHash, miss.screen);
    noteMisses(first.missed);
    let chosen = first;
    const batches = [first];
    const fallbackSource = plan.routeSource;
    const failed: string[] = [];
    const proposals = [...(declared ?? [])];
    const reason = first.rejected ?? (first.unchanged || first.partial ? 'identical' : undefined);
    if (declared) plan.routeSource = plan.replayMethod ?? 'agent_proposal';
    const guided =
      !!plan.mayRetryScreens &&
      (row.once_approval_ref
        ? row.once_guided === 1
        : definition.source !== 'static' && approval(db, row.project_id)?.guided_screens === 1);
    const external =
      reason &&
      declared &&
      db
        .prepare(
          "SELECT 1 FROM runs WHERE id=? AND json_extract(snapshot_json,'$.main.externalAgentId') IS NOT NULL",
        )
        .get(runId);
    if (reason && !row.route_override && (guided || external || plan.replayMethod)) {
      let unresolved = first.missed;
      if (!declared) intended = first.missed.map(({ screen }) => screen);
      if (
        guided &&
        this.screenRetry?.guide &&
        (first.rejectedHead || first.unchanged || first.partial) &&
        reason !== 'unstable' &&
        canRetryScreens(db, runId)
      ) {
        const controller = new AbortController();
        this.search = controller;
        const result = await findScreens({
          db,
          runId,
          sessionId,
          now: this.now,
          timers: this.timers,
          signal,
          controller,
          authorize: live,
          previous: declared ?? [],
          targets: first.missed,
          choose: this.screenRetry.guide,
          visit: async (page, search) => (await captureBatch([page], search)).observation,
        }).finally(() => {
          delete this.search;
        });
        live();
        unresolved = result.missed;
        noteMisses(result.missed);
        const revised = compatibleScreens(plan, [...result.found.keys()]);
        if (revised) {
          proposals.push(...revised);
          const replay = await captureBatch(revised, 'replay');
          for (const screen of revised) {
            const reached = result.found.get(screen)!;
            const miss = replay.missed.find((entry) => entry.screen === screen);
            const stopped = miss
              ? { ...miss, bytes: miss.bytes?.length ? miss.bytes : reached.bytes }
              : replay.failure || !replay.images.has(end)
                ? { ...reached, screen }
                : undefined;
            replace(reached.screen, screen);
            if (stopped) {
              unresolved.push(stopped);
              misses.set(screen, stopped);
              if (!replay.images.has(end)) misses.set(reached.screen, stopped);
            }
          }
          if (!replay.unchanged && !replay.failure && replay.images.has(end)) {
            chosen = replay;
            plan.routeSource = 'agent_retry';
            delete plan.screenFailure;
          }
        }
      }
      if (first.unchanged) batches.length = 0;
      const miss = unresolved.find((m) => m.bytes?.length) ?? unresolved[0];
      if (miss) {
        plan.screenFailure = miss.reason;
        plan.failedRoute = miss.screen.route;
        plan.needsRoutePrompt = true;
        if (chosen.unchanged || !chosen.images.has(end)) {
          await recordMissed([]);
          unselected(plan, [], proposals, failed);
          savePlan();
          this.finish(row, 'skipped', null, null);
          return;
        }
      }
    } else if (reason) {
      failed.push(...first.failedRoutes);
      let retry: ScreenProposal[] | undefined;
      if (
        this.screenRetry &&
        !row.route_override &&
        (first.rejectedHead || first.unchanged || first.partial) &&
        reason !== 'unstable' &&
        canRetryScreens(db, runId)
      ) {
        retry = await this.screenRetry({
          sessionId,
          runId,
          previous: declared ?? [],
          targets: declared ? first.missed.map(({ screen }) => screen) : [],
          reason,
          signal,
          authorize: live,
        });
        live();
      }
      const revised = retry && compatibleScreens(plan, retry);
      if (revised && !sameProposals(declared, revised)) {
        proposals.push(...revised);
        const next = await captureBatch(revised);
        batches.push(next);
        noteMisses(next.missed);
        for (const [i, { screen }] of first.missed.entries()) {
          const answer = retry?.[i];
          const taken = answer && revised.find((item) => sameState(item, answer));
          if (declared && taken) replace(screen, taken);
        }
        if (!next.rejected && !next.unchanged && !next.failure) {
          chosen = next;
          plan.routeSource = 'agent_retry';
          delete plan.screenFailure;
        } else {
          failed.push(...next.failedRoutes);
          plan.screenFailure = next.rejected ?? (next.unchanged ? 'identical' : 'action');
        }
      }
      if (chosen === first && (declared || retry || (plan.mayRetryScreens && first.unchanged))) {
        plan.screenFailure ??= reason;
        if (declared && plan.fallbackNeedsPrompt) {
          if (first.rejected && !first.images.has(end)) {
            plan.needsRoutePrompt = true;
            delete plan.screens;
            plan.routeSource = fallbackSource;
            await recordMissed([]);
            unselected(plan, [], proposals, failed);
            savePlan();
            this.finish(row, 'skipped', null, null);
            return;
          }
        } else if (declared && !first.partial) {
          const fallback = await captureBatch();
          if (!first.images.has(end) || !fallback.failure) {
            chosen = fallback;
            plan.routeSource = fallbackSource;
          }
        }
      }
    }
    const { conditions, images, omissions, failure } = chosen;
    plan.screens = chosen.screens;
    if (chosen.longWait) plan.longWait = true;
    if (Object.keys(omissions).length) plan.omitted = omissions;
    const groups = chosen.variants.map((variant) => ({ ...variant, source: plan.routeSource }));
    for (const batch of batches) {
      if (
        batch === chosen ||
        !batch.screens ||
        !images.has(end) ||
        [...images.keys()].some((tree) => !batch.images.has(tree))
      )
        continue;
      for (const [i, variant] of batch.variants.entries()) {
        const recipe = batch.conditions.recipes[i]!;
        if (conditions.recipes.includes(recipe)) continue;
        for (const [tree, frames] of images) frames.push(batch.images.get(tree)![i]!);
        conditions.recipes.push(recipe);
        groups.push({
          ...variant,
          source: batch === first ? (plan.replayMethod ?? 'agent_proposal') : 'agent_retry',
        });
      }
    }
    await recordMissed(images.has(end) ? groups : []);
    const heads = images.get(end);
    if (heads)
      for (const batch of new Set([chosen, ...batches]))
        for (const { frame, recipe, screen, ordinal } of batch.unpaired) {
          if (conditions.recipes.includes(recipe)) continue;
          heads.push(frame);
          conditions.recipes.push(recipe);
          groups.push({
            screen,
            ordinal,
            source: batch === first ? (plan.replayMethod ?? 'agent_proposal') : 'agent_retry',
          });
        }
    const observed = images.has(end)
      ? groups.map(({ screen }) => screen?.route ?? scenario.route)
      : [];
    if (plan.inventory) unselected(plan, observed, proposals, failed);
    savePlan();
    if (!browser || !images.size) throw failure ?? new CaptureFailure('browser_unavailable');
    const publish = () => {
      live();
      for (const check of checks) check();
    };
    live();
    await this.snapshots.publish(
      { ...conditions, browser, groups },
      runId,
      scenario,
      base,
      start,
      end,
      images,
      publish,
      (unchanged, confirmed) => {
        if (!failure && images.has(end)) rememberCapture(db, row, plan, confirmed);
        if (unchanged && plan.routeSource === 'home_fallback') {
          plan.needsRoutePrompt = true;
          savePlan();
        }
        const at = this.now();
        db.prepare(
          "UPDATE proof_auto_attempts SET state='completed',finished_at=? WHERE run_id=? AND state='running'",
        ).run(at, runId);
        if (!failure && row.route_override)
          db.prepare(`INSERT INTO proof_route_memory(project_id,cwd,route,updated_at) VALUES(?,?,?,?)
 ON CONFLICT(project_id,cwd) DO UPDATE SET route=excluded.route,updated_at=excluded.updated_at`).run(
            row.project_id,
            plan.recipe.cwd,
            row.route_override,
            at,
          );
        this.finish(
          row,
          failure ? 'failed' : 'completed',
          failure?.stage ?? null,
          failure?.detail ?? failure?.reason ?? null,
        );
      },
    );
  }
}
