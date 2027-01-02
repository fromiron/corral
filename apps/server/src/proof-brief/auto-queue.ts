import type {
  AutoCaptureOffer,
  AutoCaptureState,
  ProjectAutoCaptureStatus,
  ProofBriefAutoCapture,
  RouteDiscoverySource,
  ScreenProposal,
} from '@corral/contracts';
import type { Db } from '@corral/storage-sqlite';
import { readScreenReport } from '../evidence/screens.ts';
import {
  type CaptureDefinition,
  type CaptureRecipe,
  captureGrant,
  changedReasons,
  recipeSummary,
} from '../repo-config/auto-capture.ts';
import type { BrowserIdentity } from './browser.ts';
import { screenState } from './screen-plan.ts';

type ScreenState = ReturnType<typeof screenState>;
export type Plan = {
  browser?: BrowserIdentity;
  executableHash?: string;
  definition: CaptureDefinition;
  candidateId: string;
  scopeHash: string;
  recipe: CaptureRecipe;
  digests: Record<string, string>;
  manual?: string;
  routeSource?: RouteDiscoverySource;
  storybook?: true;
  needsRoutePrompt?: boolean;
  unselectedScreens?: string[];
  relatedScreen?: true;
  inventory?: { file: string; name: string; route?: string; pattern?: string }[];
  templatesChecked?: true;
  relatedFile?: string;
  screenReport?: ProofBriefAutoCapture['screenReport'];
  noVisibleChange?: string;
  screens?: ScreenProposal[];
  replayMethod?: 'saved_method' | 'agent_navigation';
  savedLaunch?: true;
  screenFailure?: ProofBriefAutoCapture['screenFailure'];
  missedScreens?: ProofBriefAutoCapture['missedScreens'];
  correctedScreens?: { from: ScreenState; to: ScreenState }[];
  failedRoute?: string;
  unselectedDetails?: ProofBriefAutoCapture['unselectedDetails'];
  mayRetryScreens?: true;
  fallbackNeedsPrompt?: true;
  omitted?: ProofBriefAutoCapture['omitted'];
  longWait?: true;
};
export type AutoRun = {
  run_id: string;
  session_id: string;
  project_id: string;
  binding_id: string;
  copy_generation: number;
  original_id: string;
  copy_identity: string;
  session_base_tree: string;
  run_start_tree: string;
  run_end_tree: string;
  once_approval_ref: string | null;
  once_guided: number;
  approval_revision: number;
  approval_ref: string;
  guide_started_at: string | null;
  state:
    | 'pending_discovery'
    | 'waiting'
    | 'running'
    | 'completed'
    | 'superseded'
    | 'skipped'
    | 'failed'
    | 'cancelled'
    | 'cleanup_unconfirmed';
  skip_code: ProofBriefAutoCapture['skipCode'] | null;
  failure_stage: ProofBriefAutoCapture['failureStage'] | null;
  reason: string | null;
  plan_json: string | null;
  route_override: string | null;
};
type Approval = {
  guided_screens: number | null;
  state: AutoCaptureState;
  revision: number;
  scope_hash: string | null;
  approval_ref: string | null;
  approved_recipe_json: string | null;
  binding_id: string | null;
  original_id: string | null;
  updated_at: string;
};
export function enqueueCapture(db: Db, runId: string, at: string) {
  db.prepare(`INSERT OR IGNORE INTO proof_auto_runs(run_id,session_id,project_id,binding_id,copy_generation,original_id,copy_identity,session_base_tree,run_start_tree,run_end_tree,state,created_at,updated_at)
 SELECT t.run_id,t.session_id,t.project_id,w.binding_id,w.copy_generation,t.original_id,t.copy_identity,w.base_tree,t.start_tree,t.end_tree,'pending_discovery',?,?
 FROM result_run_targets t JOIN runs r ON r.id=t.run_id AND r.session_id=t.session_id
 JOIN session_worktrees w ON w.session_id=t.session_id AND w.removed_at IS NULL AND w.binding_id=json_extract(t.target_json,'$.bindingId') AND w.copy_generation=json_extract(t.target_json,'$.copyGeneration')
 JOIN work_sessions s ON s.id=t.session_id AND s.project_id=t.project_id AND s.archived_at IS NULL AND s.review_pr_origin_json IS NULL
 JOIN projects p ON p.id=s.project_id AND p.deleted_at IS NULL AND p.archived_at IS NULL
 WHERE t.run_id=? AND t.end_confirmed=1 AND t.owner_unconfirmed=0 AND t.source='worktree'
 AND r.status='succeeded' AND json_extract(r.snapshot_json,'$.aside') IS NOT 1 AND t.start_tree IS NOT NULL AND t.end_tree IS NOT NULL AND w.base_tree IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM conversation_branch_drafts d WHERE d.session_id=t.session_id)`).run(
    at,
    at,
    runId,
  );
}
export function approval(db: Db, projectId: string) {
  return db
    .prepare<[string], Approval>('SELECT * FROM project_auto_capture WHERE project_id=?')
    .get(projectId);
}
export function latestCandidate(db: Db, projectId: string, sessionId?: string) {
  return db
    .prepare<[string, string | null, string | null], AutoRun>(`SELECT r.* FROM proof_auto_runs r
 JOIN work_sessions s ON s.id=r.session_id AND s.archived_at IS NULL AND s.permission_review_copy=0 AND s.review_pr_origin_json IS NULL
 JOIN projects p ON p.id=s.project_id AND p.deleted_at IS NULL AND p.archived_at IS NULL
 JOIN session_worktrees w ON w.session_id=r.session_id AND w.removed_at IS NULL AND w.binding_id=r.binding_id AND w.copy_generation=r.copy_generation
 WHERE r.project_id=? AND (? IS NULL OR r.session_id=?) AND r.plan_json IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM conversation_branch_drafts d WHERE d.session_id=r.session_id)
 ORDER BY r.rowid DESC LIMIT 1`)
    .get(projectId, sessionId ?? null, sessionId ?? null);
}
export function projectStatus(
  db: Db,
  projectId: string,
  run: AutoRun | null,
): ProjectAutoCaptureStatus {
  const row = approval(db, projectId);
  const state = row?.state ?? 'ask';
  const approved: CaptureRecipe | null = row?.approved_recipe_json
    ? JSON.parse(row.approved_recipe_json)
    : null;
  const current: ProjectAutoCaptureStatus = {
    projectId,
    state,
    revision: row?.revision ?? 0,
    scopeHash: row?.scope_hash ?? null,
    approvedRecipe: approved ? recipeSummary(approved) : null,
    ...(approved ? { guidedScreens: row?.guided_screens === 1 } : {}),
    updatedAt: row?.updated_at ?? null,
  };
  if (!run?.plan_json) return current;
  const {
    definition: { scenario, source },
    candidateId,
    scopeHash,
    routeSource,
    screens,
    replayMethod,
    mayRetryScreens,
    recipe,
  } = JSON.parse(run.plan_json) as Plan;
  if (run.skip_code === 'dismissed' || captureGrant(db, run.run_id, scopeHash, source))
    return current;
  const offer: AutoCaptureOffer = {
    runId: run.run_id,
    sessionId: run.session_id,
    candidateId,
    scopeHash,
    recipe: recipeSummary(recipe),
    route: scenario.route,
    screens,
    mayRetryScreens,
    routeSource: replayMethod ?? (screens ? 'agent_proposal' : routeSource),
    ...(mayRetryScreens ? { guidedScreens: row?.guided_screens !== 0 } : {}),
    scenarioName: scenario.name,
    viewports: scenario.viewports.map((v) => v.label),
  };
  if (approved) {
    const reasons = changedReasons(
      approved,
      recipe,
      row?.binding_id !== run.binding_id || row?.original_id !== run.original_id,
    );
    if (!reasons.length) return current;
    offer.previousRecipe = recipeSummary(approved);
    offer.changedReasons = current.changedReasons = reasons;
  }
  current.currentOffer = offer;
  return current;
}

export const screenReportOf = ({
  screenReport,
  noVisibleChange,
}: Pick<Plan, 'screenReport' | 'noVisibleChange'>) => ({
  ...(screenReport ? { screenReport } : {}),
  ...(noVisibleChange ? { noVisibleChange } : {}),
});

export const withUncapturedProposals = (
  shown: ProofBriefAutoCapture,
  { uncapturedProposals }: ProofBriefAutoCapture,
) => (uncapturedProposals ? { ...shown, uncapturedProposals } : shown);

function unplannedScreenReport(db: Db, runId: string) {
  const { status, screens, noVisibleChange } = readScreenReport(db, runId, new Set());
  if (status === 'not_offered') return {};
  return {
    ...screenReportOf({ screenReport: status, noVisibleChange }),
    ...(screens.length
      ? { uncapturedProposals: { runId, screens: screens.map(screenState) } }
      : {}),
  };
}

export function captureStatus(
  db: Db,
  projectId: string,
  sessionId: string,
  runId?: string,
): ProofBriefAutoCapture {
  const decision = approval(db, projectId);
  const state = decision?.state ?? 'ask';
  const revision = decision?.revision ?? 0;
  const row = db
    .prepare<[string, string, string | null, string | null], AutoRun>(
      `SELECT * FROM proof_auto_runs WHERE project_id=? AND session_id=? AND (? IS NULL OR run_id=?) ORDER BY rowid DESC LIMIT 1`,
    )
    .get(projectId, sessionId, runId ?? null, runId ?? null);
  if (!row) {
    const target = db
      .prepare<[string, string | null, string | null], { source: string; independent: number }>(
        `SELECT t.source,EXISTS(SELECT 1 FROM conversation_branch_drafts d WHERE d.session_id=t.session_id) independent FROM result_run_targets t WHERE t.session_id=? AND (? IS NULL OR t.run_id=?) ORDER BY t.rowid DESC LIMIT 1`,
      )
      .get(sessionId, runId ?? null, runId ?? null);
    const skipCode =
      target?.source === 'pr_review'
        ? 'external_review'
        : target?.independent
          ? 'independent_review'
          : target?.source === 'direct'
            ? 'direct_mode'
            : null;
    return skipCode
      ? { state, revision, status: 'skipped', skipCode }
      : { state, revision, status: 'idle' };
  }
  const plan: Plan | null = row.plan_json ? JSON.parse(row.plan_json) : null;
  const grant = plan && captureGrant(db, row.run_id, plan.scopeHash, plan.definition.source);
  const retry = db
    .prepare<[string], { guided: number; call_count: number }>(
      'SELECT guided,call_count FROM proof_screen_retries WHERE run_id=?',
    )
    .get(row.run_id);
  const stoppedAt =
    plan?.missedScreens?.find((screen) => screen.reached)?.route ?? plan?.failedRoute;
  const lastScreen =
    stoppedAt &&
    db
      .prepare<[string, string], NonNullable<ProofBriefAutoCapture['lastScreen']>>(
        'SELECT id AS captureId,width,height,route FROM proof_screen_stops WHERE run_id=? AND route=?',
      )
      .get(row.run_id, stoppedAt);
  const status =
    row.state === 'pending_discovery' || row.state === 'waiting'
      ? 'queued'
      : row.state === 'running'
        ? 'capturing'
        : row.state === 'completed'
          ? 'completed'
          : row.state === 'failed' || row.state === 'cleanup_unconfirmed'
            ? 'failed'
            : 'skipped';
  const missedScreens =
    plan?.missedScreens?.map((screen) => ({ ...screen, files: screen.files ?? [] })) ??
    (status === 'failed'
      ? plan?.screens?.map((screen) => ({
          ...screenState(screen),
          files: screen.files.slice(0, 8),
        }))
      : undefined);
  return {
    state,
    revision,
    runId: row.run_id,
    status,
    ...(state === 'approved' &&
    decision?.scope_hash &&
    plan &&
    grant &&
    !row.once_approval_ref &&
    plan.definition.source !== 'static'
      ? {
          scopeHash: plan.scopeHash,
          guidedScreens: decision.guided_screens === 1,
          ...(decision.guided_screens === null && plan.mayRetryScreens
            ? { guidanceNotice: true }
            : {}),
        }
      : {}),
    ...(plan
      ? {
          candidateId: plan.candidateId,
          ...(plan.storybook ? { storybook: true } : {}),
          route:
            row.route_override ??
            plan.failedRoute ??
            plan.screens?.[0]?.route ??
            plan.definition.scenario.route,
          ...screenReportOf(plan),
          ...(plan.screenFailure ? { screenFailure: plan.screenFailure } : {}),
          ...(missedScreens?.length ? { missedScreens } : {}),
          ...(plan.unselectedDetails?.length ? { unselectedDetails: plan.unselectedDetails } : {}),
          ...(retry ? { screenRetried: true } : {}),
          ...(plan.failedRoute || retry?.guided || (retry && missedScreens?.length)
            ? { screenCalls: retry?.call_count ?? 0 }
            : {}),
          ...(lastScreen ? { lastScreen } : {}),
          routeSource: row.route_override ? ('saved_route' as const) : plan.routeSource,
          ...(plan.unselectedScreens?.length ? { unselectedScreens: plan.unselectedScreens } : {}),
          ...(plan.omitted ? { omitted: plan.omitted } : {}),
          ...((row.route_override ? status === 'failed' : plan.needsRoutePrompt) &&
          state !== 'off' &&
          state !== 'declined' &&
          row.state !== 'superseded'
            ? { needsRoutePrompt: true }
            : {}),
        }
      : row.state === 'skipped'
        ? unplannedScreenReport(db, row.run_id)
        : {}),
    ...(row.skip_code ? { skipCode: row.skip_code } : {}),
    ...(row.reason ? { reason: row.reason } : {}),
    ...(row.failure_stage ? { failureStage: row.failure_stage } : {}),
    canRetry:
      !!grant &&
      !!plan &&
      (status === 'failed' ||
        status === 'completed' ||
        row.state === 'cancelled' ||
        (row.state === 'skipped' && !row.skip_code && !!plan.needsRoutePrompt)),
  };
}
