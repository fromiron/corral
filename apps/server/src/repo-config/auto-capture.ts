import type {
  AutoCaptureChangeReason,
  AutoCaptureRecipeSummary,
  ProjectToolConfigRevision,
  VisualScenarioConfig,
} from '@corral/contracts';
import type { Db } from '@corral/storage-sqlite';
import { frozenRecipe, npmRecipe } from '../files/check-preparation.ts';
import { executionContent, hashValue } from './content.ts';
import { ContentReviewRequired, type ContentScope } from './decisions.ts';
import { reviewTreeBytes } from './review-tree.ts';

export type CaptureDefinition = {
  scenario: VisualScenarioConfig;
  service: NonNullable<ProjectToolConfigRevision['previewServices']>[number];
  scriptName?: string;
  source: 'registered' | 'package' | 'static';
};
export type AutoCaptureExecution = {
  runId: string;
  revision: number;
  approvalRef: string;
  digest: string;
  authenticated: false;
};
export type CaptureBinding = { projectId: string; bindingId: string; originalId: string };
export type CaptureRecipe = AutoCaptureRecipeSummary & {
  shellId: string | null;
  selectedScriptHashes: [string, string, string][];
  install: null | {
    method: 'pnpm_frozen' | 'npm_ci';
    manager: 'pnpm' | 'npm';
    cwd: '.';
    args: readonly string[];
    privateOptions: readonly string[];
    ignoreScripts: true;
  };
};
export function recipeSummary({
  source,
  command,
  cwd,
  installCommand,
  preparation,
}: CaptureRecipe) {
  return { ...(source ? { source } : {}), command, cwd, installCommand, preparation };
}
export function captureScope(binding: CaptureBinding, recipe: CaptureRecipe) {
  const { projectId, bindingId, originalId } = binding;
  const { shellId, command, cwd, selectedScriptHashes: scripts, install } = recipe;
  return hashValue({
    purpose: 'proof.auto-capture',
    ...(recipe.source === 'static' ? { source: 'static' } : {}),
    version: 1,
    projectId,
    bindingId,
    originalId,
    start: { shellId, command, cwd, scripts },
    install,
    ...(install?.method === 'npm_ci' ? { installCommand: recipe.installCommand } : {}),
  });
}
export function changedReasons(
  previous: CaptureRecipe,
  current: CaptureRecipe,
  folderChanged: boolean,
) {
  const reasons: AutoCaptureChangeReason[] = [];
  if (
    (previous.source === 'static') !== (current.source === 'static') ||
    previous.command !== current.command ||
    previous.shellId !== current.shellId ||
    hashValue(previous.selectedScriptHashes) !== hashValue(current.selectedScriptHashes)
  )
    reasons.push('command_changed');
  if (previous.cwd !== current.cwd) reasons.push('cwd_changed');
  if (hashValue(previous.install) !== hashValue(current.install)) reasons.push('install_changed');
  if (folderChanged) reasons.push('project_folder_changed');
  return reasons;
}
export function captureContent(root: string, definition: CaptureDefinition, tree?: string) {
  const { scenario, service } = definition;
  if (definition.source === 'static') {
    if (
      !tree ||
      service.command !== 'static-tree' ||
      (service.cwd ?? '.') !== '.' ||
      service.shellId ||
      definition.scriptName ||
      scenario.preparation
    )
      throw new ContentReviewRequired();
    const recipe: CaptureRecipe = {
      source: 'static',
      command: 'static-tree',
      cwd: '.',
      shellId: null,
      selectedScriptHashes: [],
      preparation: null,
      installCommand: null,
      install: null,
    };
    return { recipe, digest: hashValue({ tree, definition }) };
  }
  const entry = executionContent(
    root,
    'scenario',
    scenario.scenarioId,
    definition,
    service.command,
    service.cwd,
    tree ? (path) => reviewTreeBytes(root, tree, path) : undefined,
    tree,
    definition,
  );
  const preparation = scenario.preparation ?? null;
  const install =
    preparation === 'npm_ci' ? npmRecipe : preparation === 'pnpm_frozen' ? frozenRecipe : null;
  if (
    !entry.valid ||
    entry.dynamic ||
    (preparation && (!install || !install.args.includes('--ignore-scripts')))
  )
    throw new ContentReviewRequired();
  const manager = preparation === 'npm_ci' ? 'npm' : 'pnpm';
  const scripts: CaptureRecipe['selectedScriptHashes'] = [];
  for (const key of Object.keys(entry.inputs).sort()) {
    const marker = key.indexOf('#scripts.');
    if (marker >= 0)
      scripts.push([key.slice(0, marker), key.slice(marker + 9), entry.inputs[key]!.hash]);
  }
  const recipe: CaptureRecipe = {
    command: service.command,
    shellId: service.shellId ?? null,
    cwd: service.cwd ?? '.',
    selectedScriptHashes: scripts,
    preparation,
    installCommand: install ? [manager, ...install.args].join(' ') : null,
    install: install
      ? {
          method: install.method,
          manager,
          cwd: '.',
          args: install.args,
          privateOptions: install.privateOptions,
          ignoreScripts: true,
        }
      : null,
  };
  return { recipe, digest: entry.digest };
}
export function automaticCaptureExecution(
  db: Db,
  scope: ContentScope,
  context: AutoCaptureExecution,
  operationId: string,
  tree: string,
  root: string,
  readTree: boolean,
  definition: unknown,
  id: string,
  command: unknown,
  cwd: string | undefined,
  folderIdentity: (path: string) => string,
  config: ProjectToolConfigRevision | null,
) {
  if (
    !scope.sessionId ||
    !scope.copyGeneration ||
    scope.reviewOrigin ||
    scope.independentReview ||
    context.authenticated !== false
  )
    throw new ContentReviewRequired();
  const row = db
    .prepare<
      unknown[],
      {
        scope_hash: string;
        root_path: string;
        original_id: string;
        copy_identity: string;
        plan_json: string;
        approved_recipe_json: string;
      }
    >(`
 SELECT p.scope_hash,b.root_path,p.original_id,r.copy_identity,r.plan_json,p.approved_recipe_json
 FROM proof_auto_runs r JOIN proof_auto_attempts a ON a.run_id=r.run_id AND a.session_id=r.session_id
 AND a.binding_id=r.binding_id AND a.copy_generation=r.copy_generation AND a.state='running'
 JOIN result_run_targets t ON t.run_id=r.run_id AND t.session_id=r.session_id AND t.project_id=r.project_id
 AND t.source='worktree' AND t.end_confirmed=1 AND t.owner_unconfirmed=0 AND t.original_id=r.original_id AND t.copy_identity=r.copy_identity
 AND t.start_tree=r.run_start_tree AND t.end_tree=r.run_end_tree AND json_extract(t.target_json,'$.bindingId')=r.binding_id
 AND json_extract(t.target_json,'$.copyGeneration')=r.copy_generation
 JOIN runs u ON u.id=r.run_id AND u.session_id=r.session_id AND u.status='succeeded' AND json_extract(u.snapshot_json,'$.aside') IS NOT 1
 JOIN work_sessions s ON s.id=r.session_id AND s.archived_at IS NULL AND s.project_id=r.project_id
 JOIN projects j ON j.id=r.project_id AND j.archived_at IS NULL AND j.deleted_at IS NULL
 JOIN workspace_bindings b ON b.id=r.binding_id AND b.project_id=r.project_id
 JOIN project_auto_capture p ON p.project_id=r.project_id AND p.binding_id=r.binding_id AND p.original_id=r.original_id
 AND p.state='approved' AND p.revision=r.approval_revision AND p.approval_ref=r.approval_ref
 WHERE r.state='running' AND r.run_id=? AND r.session_id=? AND r.binding_id=? AND r.copy_generation=? AND r.project_id=?
 AND p.revision=? AND p.approval_ref=? AND a.operation_id=? AND a.tree=? AND a.tree IN(r.session_base_tree,r.run_start_tree,r.run_end_tree)
 AND r.session_base_tree=?`)
    .get(
      context.runId,
      scope.sessionId,
      scope.bindingId,
      scope.copyGeneration,
      scope.projectId,
      context.revision,
      context.approvalRef,
      operationId,
      tree,
      scope.baseTree,
    );
  if (
    !row ||
    folderIdentity(row.root_path) !== row.original_id ||
    folderIdentity(scope.root) !== row.copy_identity
  )
    throw new ContentReviewRequired();
  const plan = JSON.parse(row.plan_json) as {
    definition: CaptureDefinition;
    digests: Record<string, string>;
  };
  const { scenario, service, source } = plan.definition;
  if (
    plan.digests[tree] !== context.digest ||
    hashValue(definition) !== hashValue(plan.definition) ||
    id !== scenario.scenarioId ||
    command !== service.command ||
    (cwd ?? '.') !== (service.cwd ?? '.')
  )
    throw new ContentReviewRequired();
  if (source === 'registered') {
    const active = config?.previewServices?.find((s) => s.id === service.id);
    const saved = config?.visualScenarios?.find((s) => s.scenarioId === id);
    if (
      !active ||
      active.command !== service.command ||
      active.shellId !== service.shellId ||
      active.cwd !== service.cwd ||
      (saved &&
        (saved.serviceCommandId !== service.id || saved.preparation !== scenario.preparation))
    )
      throw new ContentReviewRequired();
  }
  const { digest, recipe } = captureContent(root, plan.definition, readTree ? tree : undefined);
  if (
    digest !== context.digest ||
    captureScope({ ...scope, originalId: row.original_id }, recipe) !== row.scope_hash ||
    hashValue(recipe) !== hashValue(JSON.parse(row.approved_recipe_json))
  )
    throw new ContentReviewRequired();
  return {
    source: 'repository' as const,
    digest,
    reviewRef: context.approvalRef,
    previousDigest: null,
    previousCommand: null,
    reviewedCommand: service.command,
    launchedCommand: null,
  };
}
