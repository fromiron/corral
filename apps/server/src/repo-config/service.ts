import {
  type ContentLaunchOwner,
  canonicalJson,
  type ProjectToolConfigRevision,
  type RegisteredCheck,
  type RegisteredExecutionRecord,
  type RegisteredLaunchOutcome,
  RegisteredMcpServer,
  type SharedConfigStatus,
  type SharedItem,
  type SharedRegistrationPreview,
  type TrustSharedConfig,
  type VisualScenarioConfig,
} from '@corral/contracts';
import { redactPortableText, ToolRefusal } from '@corral/core';
import { type Db, hasReviewOrigin, type SqliteProjectToolStore } from '@corral/storage-sqlite';
import type { z } from 'zod';
import { type AutoCaptureExecution, automaticCaptureExecution } from './auto-capture.ts';
import {
  changedInputs,
  digest,
  directoryIdentity,
  type EntryContent,
  executionContent,
  hashValue,
} from './content.ts';
import {
  type ContentDecision,
  ContentReviewRequired,
  type ContentScope,
  ExecutionDecisions,
} from './decisions.ts';
import { type ConfigInspection, inspectConfig } from './inspect.ts';
import { ProjectInstructions } from './instructions.ts';
import { inspectReviewTree, reviewTreeBytes } from './review-tree.ts';
import { conflict, missing } from './routes.ts';

const checksOf = (snap: SharedConfigStatus | null) =>
  snap?.items.flatMap((item) => (item.kind === 'check' ? [item.definition] : [])) ?? [];
export type ReviewRequest = z.infer<typeof TrustSharedConfig>;
type Binding = { id: string; root_path: string; setup_command: string | null };
type ExecutionCandidate =
  | SharedRegistrationPreview
  | {
      kind: 'capture';
      scenario: VisualScenarioConfig;
      service: NonNullable<ProjectToolConfigRevision['previewServices']>[number];
    };
export class SharedConfig {
  readonly decisions: ExecutionDecisions;
  readonly instructions: ProjectInstructions;
  private readonly knownScopes = new Map<string, ContentScope>();
  private readonly db: Db;
  private readonly folderIdentity: ((root: string) => string) | undefined;
  private readonly tools: SqliteProjectToolStore;
  constructor(
    db: Db,
    tools: SqliteProjectToolStore,
    options: {
      now?: () => string;
      id?: () => string;
      folderIdentity?: (root: string) => string;
    } = {},
  ) {
    this.db = db;
    this.tools = tools;
    this.folderIdentity = options.folderIdentity;
    this.decisions = new ExecutionDecisions(db, options);
    this.instructions = new ProjectInstructions(this);
  }
  projectScope(projectId: string, root?: string | null): ContentScope | null {
    const b = this.db
      .prepare<[string], Binding>('SELECT * FROM workspace_bindings WHERE project_id=?')
      .get(projectId);
    const path = b?.root_path ?? root;
    if (!path) return null;
    const bindingId = b?.id ?? directoryIdentity(path);
    const scope = {
      projectId,
      bindingId,
      root: path,
      key: hashValue(['binding', projectId, bindingId]),
    };
    if (!b) this.knownScopes.set(projectId, scope);
    return scope;
  }
  sessionScope(
    sessionId: string,
    tree?: string,
    actualRoot?: string,
    allowOriginal = false,
  ): ContentScope {
    const row = this.db
      .prepare<
        [string],
        {
          project_id: string;
          independent_review: number;
          copy_generation: number;
          worktree_path: string;
          binding_id: string;
          pinned_head_tree: string | null;
          base_tree: string | null;
          review_pr_origin_json: string | null;
          review_config_json: string | null;
        }
      >(
        `SELECT s.project_id,EXISTS(SELECT 1 FROM conversation_branch_drafts d WHERE d.session_id=s.id) AS independent_review,s.review_pr_origin_json,w.binding_id,w.copy_generation,w.worktree_path,w.review_config_json,w.pinned_head_tree,w.base_tree FROM work_sessions s LEFT JOIN session_worktrees w ON w.session_id=s.id AND w.removed_at IS NULL WHERE s.id=?`,
      )
      .get(sessionId);
    if (!row) throw new ToolRefusal('CAPABILITY_DENIED', 'The work session is unavailable');
    const project = this.projectScope(row.project_id);
    if (!row.worktree_path) {
      if (
        allowOriginal &&
        project &&
        !row.independent_review &&
        !hasReviewOrigin(this.db, sessionId)
      )
        return { ...project, sessionId, copyGeneration: 0 };
      throw new ToolRefusal('CAPABILITY_DENIED', 'The review copy is unavailable');
    }
    if (!project || project.bindingId !== row.binding_id)
      throw new ToolRefusal('CAPABILITY_DENIED', 'The review binding is unavailable');
    const reviewOrigin = hasReviewOrigin(this.db, sessionId);
    if (row.review_pr_origin_json && (!row.pinned_head_tree || !row.review_config_json))
      throw new ToolRefusal('CAPABILITY_DENIED', 'The pinned PR configuration is unavailable');
    const reviewTree = row.pinned_head_tree ?? (reviewOrigin ? tree : undefined);
    return {
      ...project,
      sessionId,
      copyGeneration: row.copy_generation,
      baseTree: row.base_tree ?? undefined,
      root: actualRoot ?? row.worktree_path,
      reviewOrigin,
      ...(row.independent_review ? { independentReview: true } : {}),
      reviewTree,
      key: hashValue(['copy', project.key, sessionId, row.copy_generation, row.pinned_head_tree]),
    };
  }
  workspaceScope(projectId: string, sessionId?: string): ContentScope {
    const scope = sessionId
      ? this.sessionScope(sessionId, undefined, undefined, true)
      : this.projectScope(projectId);
    if (!scope || scope.projectId !== projectId)
      throw new ToolRefusal('CAPABILITY_DENIED', 'The project folder is unavailable');
    return scope;
  }
  mcpId(projectId: string, operationId: string) {
    return 'mcp_' + hashValue([projectId, operationId]).slice(0, 20);
  }
  preview(projectId: string, candidate: SharedRegistrationPreview) {
    const scope = this.projectScope(projectId);
    if (!scope) throw missing('Folder is not linked');
    return this.inspect(scope, candidate);
  }
  private inspect(scope: ContentScope, candidate?: ExecutionCandidate): ConfigInspection {
    const { root, projectId } = scope;
    const pinned = scope.sessionId
      ? this.db
          .prepare<
            [string],
            { review_config_json: string | null; pinned_head_tree: string | null }
          >(
            'SELECT review_config_json,pinned_head_tree FROM session_worktrees WHERE session_id=? AND removed_at IS NULL',
          )
          .get(scope.sessionId)
      : null;
    let view: ConfigInspection;
    if (pinned?.pinned_head_tree && pinned.review_config_json) {
      const baseline: SharedConfigStatus = JSON.parse(pinned.review_config_json);
      view = { ...baseline, files: {}, entries: {} };
    } else view = inspectConfig(root);
    const pinnedTree = pinned?.pinned_head_tree;
    const read = pinnedTree ? (path: string) => reviewTreeBytes(root, pinnedTree, path) : undefined;
    const add = (
      kind: EntryContent['kind'],
      id: string,
      definition: unknown,
      command: string | string[],
      required: boolean,
      cwd?: string,
    ) => {
      const e = executionContent(
        root,
        kind,
        id,
        definition,
        command,
        cwd,
        read,
        pinnedTree ?? undefined,
      );
      if (required || e.dynamic || !e.valid || Object.keys(e.inputs).length)
        view.entries[kind + ':' + id] = e;
    };
    const config = this.tools.latest(projectId);
    const addScenario = (
      scenario: VisualScenarioConfig,
      required: boolean,
      service = config?.previewServices?.find((p) => p.id === scenario.serviceCommandId),
    ) => {
      if (!service) return;
      const key = 'scenario:' + scenario.scenarioId;
      add(
        'scenario',
        scenario.scenarioId,
        { scenario, service },
        service.command,
        required,
        service.cwd,
      );
      const baseTree = scope.baseTree;
      if (baseTree) {
        const base = executionContent(
          root,
          'scenario',
          scenario.scenarioId,
          { scenario, service },
          service.command,
          service.cwd,
          (p) => reviewTreeBytes(root, baseTree, p),
          baseTree,
        );
        if (
          (required || base.dynamic || !base.valid || Object.keys(base.inputs).length) &&
          base.digest !== view.entries[key]?.digest
        )
          view.entries['scenario-base:' + scenario.scenarioId] = base;
      }
    };
    for (const item of view.items) {
      if (item.kind === 'check')
        add('check', item.definition.id, item.definition, item.definition.argv, true);
      if (item.kind === 'scenario') addScenario(item.definition, true);
    }
    for (const scenario of config?.visualScenarios ?? []) {
      if (
        !view.entries['scenario:' + scenario.scenarioId] &&
        this.decisions.source(scope, 'scenario', scenario.scenarioId, scenario)?.source === 'local'
      )
        addScenario(scenario, false);
    }
    if (candidate?.kind === 'capture') {
      const key = 'scenario:' + candidate.scenario.scenarioId;
      if (!view.entries[key]) addScenario(candidate.scenario, true, candidate.service);
    }
    const setup =
      candidate?.kind === 'setup'
        ? candidate.command
        : (this.db
            .prepare('SELECT setup_command FROM workspace_bindings WHERE id=?')
            .pluck()
            .get(scope.bindingId) as string | null);
    if (setup) add('setup', 'setup', setup, setup, false);
    let servers = config?.mcpServers ?? [];
    if (candidate?.kind === 'mcp') {
      const existing = servers.find((s) => s.id === candidate.serverId);
      if (candidate.serverId && !existing) throw missing('No such registered tool');
      const id = candidate.serverId ?? this.mcpId(projectId, candidate.operationId);
      const proposed = RegisteredMcpServer.parse({
        ...candidate.draft,
        id,
        ...(existing?.sourcePackageHash ? { sourcePackageHash: existing.sourcePackageHash } : {}),
      });
      servers = [...servers.filter((s) => s.id !== id), proposed];
    }
    for (const server of servers)
      if (server.transport === 'stdio') add('mcp', server.id, server, server.argv, false);
    for (const service of config?.previewServices ?? [])
      add('service', service.id, service, service.command, false, service.cwd);
    for (const lsp of config?.lspServers ?? []) add('lsp', lsp.id, lsp, lsp.argv, false);
    for (const check of config?.checks ?? [])
      if (
        !view.entries['check:' + check.id] &&
        this.decisions.source(scope, 'check', check.id, check)?.source !== 'repository'
      ) {
        add('check', check.id, check, check.argv, false);
        const baseTree = scope.baseTree;
        if (check.preparation && baseTree) {
          const base = executionContent(
            root,
            'check',
            check.id,
            check,
            check.argv,
            '.',
            (p) => reviewTreeBytes(root, baseTree, p),
            baseTree,
          );
          if (base.digest !== view.entries['check:' + check.id]?.digest)
            view.entries['check-base:' + check.id] = base;
        }
      }
    const pin = this.decisions.active(scope.key);
    if (pin) {
      view.trustedHash = pin.hash;
      view.trustedItems = pin.snapshot.items;
      view.previousEntries = pin.snapshot.entries;
      const prior = pin.snapshot.files;
      view.diffAgainstTrusted = {
        added: Object.keys(view.files).filter((k) => !(k in prior)),
        modified: Object.keys(view.files).filter((k) => k in prior && prior[k] !== view.files[k]),
        removed: Object.keys(prior).filter((k) => !(k in view.files)),
      };
    }
    if (view.state === 'unreadable') return view;
    if (!view.diskHash && !Object.keys(view.entries).length && !pin) return view;
    const content = hashValue([
      pinnedTree ? view.diskHash : view.files,
      scope.reviewOrigin ? scope.reviewTree : null,
      Object.entries(view.entries)
        .map(([k, e]) => [k, e.digest])
        .sort(),
    ]);
    view.contentHash = content;
    view.diskHash =
      pin?.snapshot.contentHash === content
        ? pin.hash
        : hashValue([scope.key, this.decisions.revision(scope.key), content]);
    view.versionHash = view.diskHash;
    view.state = !pin ? 'untrusted' : view.diskHash === pin.hash ? 'trusted' : 'changed';
    if (pin && view.state === 'trusted')
      view.previousEntries = this.decisions.version(pin.previous)?.snapshot.entries ?? {};
    view.commands = checksOf(view).map((c) => ({
      ...c,
      digest: view.entries['check:' + c.id]?.digest,
      trusted:
        !!view.entries['check:' + c.id]?.valid &&
        !view.entries['check:' + c.id]?.dynamic &&
        !!pin &&
        pin.snapshot.entries['check:' + c.id]?.digest === view.entries['check:' + c.id]?.digest,
    }));
    return view;
  }
  view(scope: ContentScope, candidate?: SharedRegistrationPreview) {
    return this.inspect(scope, candidate);
  }
  review(scope: ContentScope) {
    const view = this.view(scope);
    if (scope.sessionId)
      view.executions = this.decisions
        .records({ sessionId: scope.sessionId })
        .filter((record) => record.executionTrust != null);
    if (scope.sessionId && !scope.reviewOrigin && !view.previousEntries) {
      const source = this.projectScope(scope.projectId);
      if (source) view.previousEntries = this.decisions.active(source.key)?.snapshot.entries;
    }
    return view;
  }
  status(id: string, root: string | null) {
    const scope = this.projectScope(id, root);
    return scope ? this.view(scope) : inspectConfig(null);
  }
  sessionItem(session: string, path: string) {
    const row = this.db
      .prepare('SELECT project_id FROM work_sessions WHERE id=?')
      .pluck()
      .get(session) as string | undefined;
    if (!row) return null;
    const scope = hasReviewOrigin(this.db, session)
      ? this.sessionScope(session)
      : this.projectScope(row);
    return scope
      ? (this.decisions.active(scope.key)?.snapshot.items.find((i) => i.path === path) ?? null)
      : null;
  }
  registerLocalChecks(
    projectId: string,
    checks: RegisteredCheck[],
    previous: RegisteredCheck[],
    explicit: boolean,
  ) {
    const scope = this.projectScope(projectId);
    if (!scope) return;
    for (const check of checks) {
      if (this.decisions.source(scope, 'check', check.id, check)) continue;
      const old = previous.find((c) => c.id === check.id);
      if (!explicit && old && canonicalJson(old) === canonicalJson(check)) continue;
      const provenance = old
        ? this.decisions.source(scope, 'check', old.id, old)?.source
        : undefined;
      this.decisions.source(
        scope,
        'check',
        check.id,
        check,
        provenance === 'repository' ? 'repository' : 'local',
      );
    }
  }
  private replace(id: string, previous: ConfigInspection | null, next: ConfigInspection | null) {
    const current = this.tools.latest(id);
    const {
      projectId: _projectId,
      revision: _revision,
      hash: _hash,
      createdAt: _created,
      ...config
    } = current ?? {
      projectId: id,
      revision: 0,
      hash: '',
      createdAt: '',
      checks: [],
      lspServers: [],
      visualScenarios: [],
      previewServices: [],
    };
    const oldChecks = checksOf(previous);
    const scenarios = (snap: ConfigInspection | null) =>
      snap?.items.flatMap((i) => (i.kind === 'scenario' ? [i.definition] : [])) ?? [];
    const oldScenarios = scenarios(previous);
    const checks = config.checks.filter(
      (c) => !oldChecks.some((o) => canonicalJson(o) === canonicalJson(c)),
    );
    const visual = (config.visualScenarios ?? []).filter(
      (s) => !oldScenarios.some((o) => canonicalJson(o) === canonicalJson(s)),
    );
    const addedChecks = checksOf(next),
      addedScenarios = scenarios(next);
    if (
      addedChecks.some((c) => checks.some((old) => old.id === c.id)) ||
      addedScenarios.some((s) => visual.some((old) => old.scenarioId === s.scenarioId))
    )
      throw conflict('An imported ID conflicts with a project tool');
    if (
      addedScenarios.some((s) => !config.previewServices?.some((p) => p.id === s.serviceCommandId))
    )
      throw conflict('Register the referenced preview service first');
    if (addedScenarios.length) {
      const history = this.tools.history(id);
      for (const scenario of addedScenarios) {
        const revision = history.find((r) =>
          r.visualScenarios?.some((old) => old.scenarioId === scenario.scenarioId),
        );
        const previous = revision?.visualScenarios?.find(
          (old) => old.scenarioId === scenario.scenarioId,
        );
        if (!previous) continue;
        const previousService = revision?.previewServices?.find(
          (s) => s.id === previous.serviceCommandId,
        );
        const service = config.previewServices?.find((s) => s.id === scenario.serviceCommandId);
        if (
          scenario.revision < previous.revision ||
          (scenario.revision === previous.revision &&
            canonicalJson([scenario, service ?? null]) !==
              canonicalJson([previous, previousService ?? null]))
        )
          throw conflict('Update the scenario revision before changing its capture configuration');
      }
    }
    if (oldChecks.length || addedChecks.length || oldScenarios.length || addedScenarios.length)
      this.tools.save(id, current?.revision ?? 0, {
        ...config,
        checks: [...checks, ...addedChecks],
        visualScenarios: [...visual, ...addedScenarios],
      });
  }

  trustScope(scope: ContentScope, expectedHash: string) {
    if (scope.copyGeneration === 0) scope = this.workspaceScope(scope.projectId);
    this.db
      .transaction(() => {
        const disk = this.inspect(scope);
        if (!disk.diskHash || disk.diskHash !== expectedHash)
          throw conflict('The folder changed again while you were reading');
        const previous = this.decisions.active(scope.key);
        if (previous?.hash === expectedHash) return;
        if (!scope.sessionId) {
          this.replace(scope.projectId, previous?.snapshot ?? null, disk);
        }
        const binding =
          scope.sessionId && !scope.reviewOrigin ? this.projectScope(scope.projectId) : null;
        this.decisions.write(
          scope,
          disk,
          expectedHash,
          binding ? this.decisions.active(binding.key) : null,
        );
        if (!scope.sessionId)
          for (const item of disk.items) {
            if (item.kind === 'check')
              this.decisions.source(
                scope,
                'check',
                item.definition.id,
                item.definition,
                'repository',
              );
            if (item.kind === 'scenario')
              this.decisions.source(
                scope,
                'scenario',
                item.definition.scenarioId,
                item.definition,
                'repository',
              );
          }
      })
      .immediate();
    return this.view(scope);
  }
  trust(id: string, root: string | null, hash: string) {
    const scope = this.projectScope(id, root);
    if (!scope) throw missing('Folder is not linked');
    return this.trustScope(scope, hash);
  }
  revokeScope(scope: ContentScope) {
    if (scope.copyGeneration === 0) scope = this.workspaceScope(scope.projectId);
    this.db
      .transaction(() => {
        const pin = this.decisions.active(scope.key);
        if (!scope.sessionId && pin) this.replace(scope.projectId, pin.snapshot, null);
        this.decisions.advance(scope, null);
      })
      .immediate();
  }
  revokeBinding(scope: ContentScope) {
    this.revokeScope(scope);
    this.db
      .prepare(
        'UPDATE execution_review_scopes SET active_ref=NULL,revision=revision+1 WHERE binding_id=? AND scope_key<>?',
      )
      .run(scope.bindingId, scope.key);
    this.db
      .prepare('UPDATE execution_registered_sources SET trusted_at=NULL WHERE scope_key=?')
      .run(scope.key);
  }
  revoke(id: string) {
    const scope = this.projectScope(id) ?? this.knownScopes.get(id);
    if (scope) this.revokeScope(scope);
  }
  reviewPin(scope: ContentScope) {
    if (!scope.reviewOrigin) return null;
    if (
      !scope.reviewTree ||
      this.db
        .prepare(
          'SELECT 1 FROM pr_review_refresh_receipts WHERE session_id=? AND result_json IS NULL',
        )
        .get(scope.sessionId)
    )
      throw new ToolRefusal('CAPABILITY_DENIED', 'The pinned PR head is being refreshed');
    return {
      sessionId: scope.sessionId!,
      copyGeneration: scope.copyGeneration!,
      pinnedHeadTree: scope.reviewTree,
      configDigest: this.view(scope).diskHash,
    };
  }
  effectiveConfig(scope: ContentScope, base: ProjectToolConfigRevision | null) {
    const pin = this.decisions.active(scope.key);
    if (!scope.reviewOrigin && !pin) return base;
    const checks = checksOf(pin?.snapshot ?? null);
    const scenarios =
      pin?.snapshot.items.flatMap((i) => (i.kind === 'scenario' ? [i.definition] : [])) ?? [];
    const visualScenarios = [
      ...(base?.visualScenarios ?? []).filter((s) => {
        const source = this.decisions.source(scope, 'scenario', s.scenarioId, s)?.source;
        return (
          !scenarios.some((r) => r.scenarioId === s.scenarioId) &&
          (scope.reviewOrigin ? source === 'local' : source !== 'repository')
        );
      }),
      ...scenarios,
    ];
    if (!pin && !base) return null;
    const local = (base?.checks ?? []).filter((c) => {
      const source = this.decisions.source(scope, 'check', c.id, c)?.source;
      return (
        !checks.some((r) => r.id === c.id) &&
        (scope.reviewOrigin ? source === 'local' : source !== 'repository')
      );
    });
    const selected = [...local, ...checks];
    if (
      !scope.reviewOrigin &&
      base &&
      canonicalJson(selected) === canonicalJson(base.checks) &&
      canonicalJson(visualScenarios) === canonicalJson(base.visualScenarios ?? [])
    )
      return base;
    return {
      ...(base ?? {
        projectId: scope.projectId,
        revision: 1,
        createdAt: '1970-01-01T00:00:00.000Z',
        lspServers: [],
      }),
      checks: selected,
      visualScenarios,
      hash: hashValue([base?.hash ?? null, pin?.ref ?? null]),
    };
  }
  async previewCopyChecks(projectId: string, tree: string, ids: readonly string[]) {
    if (!ids.length) return;
    const scope = this.workspaceScope(projectId);
    const copy = await inspectReviewTree(scope.root, tree, 'checks');
    if (copy.state === 'unreadable') throw new ContentReviewRequired();
    const definitions = checksOf(copy);
    const config = this.tools.latest(projectId);
    for (const id of new Set(ids)) {
      const command = config?.checks.find((c) => c.id === id);
      if (!command) throw new ContentReviewRequired();
      const copied = definitions.find((c) => c.id === id);
      if (
        copied
          ? canonicalJson(copied) !== canonicalJson(command)
          : this.decisions.source(scope, 'check', id, command)?.source === 'repository'
      )
        throw new ContentReviewRequired();
      this.execution(scope, 'check', id, command, command.argv, {
        preview: true,
        readTree: true,
        sideTree: tree,
      });
    }
  }
  resolveCheck(
    scope: ContentScope,
    config: ProjectToolConfigRevision | null,
    id: string,
    manual = false,
  ) {
    const check = config?.checks.find((c) => c.id === id);
    if (manual) {
      const candidate = this.view(scope);
      const current = checksOf(candidate).find((c) => c.id === id);
      if (
        current &&
        candidate.entries['check:' + id]?.valid &&
        (!check || this.decisions.source(scope, 'check', id, check)?.source === 'repository')
      )
        return current;
    }
    if (!check) {
      if (
        this.view(scope).entries['check:' + id] ||
        this.decisions.active(scope.key)?.snapshot.entries['check:' + id]
      )
        throw new ContentReviewRequired();
      throw new ToolRefusal('TARGET_NOT_FOUND', 'Check is not registered in the reviewed target');
    }
    return check;
  }
  execution(
    scope: ContentScope,
    kind: EntryContent['kind'],
    id: string,
    definition: unknown,
    command: string | string[],
    options: {
      tree?: string;
      owner?: ContentLaunchOwner;
      launchRoot?: string;
      cwd?: string;
      sideTree?: string;
      readTree?: boolean;
      directSnapshot?: boolean;
      automatic?: boolean;
      preview?: boolean;
      candidate?: ExecutionCandidate;
      autoCapture?: AutoCaptureExecution;
    } = {},
  ): RegisteredExecutionRecord | null {
    const { tree, owner, launchRoot = scope.root, cwd, sideTree, readTree = false } = options;
    if (scope.sessionId) {
      const latest = this.sessionScope(
        scope.sessionId,
        scope.reviewTree,
        scope.root,
        scope.copyGeneration === 0,
      );
      if (latest.key !== scope.key)
        throw new ToolRefusal('REVISION_CONFLICT', 'The registered execution target was replaced.');
    }
    if (options.autoCapture || (kind === 'scenario' && options.automatic)) {
      if (
        kind !== 'scenario' ||
        options.automatic !== true ||
        !options.autoCapture ||
        !scope.sessionId ||
        !tree ||
        sideTree !== tree ||
        !owner ||
        !('operationId' in owner) ||
        !this.folderIdentity
      )
        throw new ContentReviewRequired();
      const live = this.sessionScope(scope.sessionId);
      if (live.key !== scope.key || live.root !== scope.root) throw new ContentReviewRequired();
      return automaticCaptureExecution(
        this.db,
        live,
        options.autoCapture,
        owner.operationId,
        tree,
        launchRoot,
        readTree,
        definition,
        id,
        command,
        cwd,
        this.folderIdentity,
        this.effectiveConfig(live, this.tools.latest(live.projectId)),
      );
    }
    const prepared =
      kind === 'check' &&
      !!definition &&
      typeof definition === 'object' &&
      'preparation' in definition &&
      definition.preparation === 'pnpm_frozen';
    const own = this.decisions.active(scope.key);
    const pinnedCheck = prepared && options.automatic && sideTree;
    const directSnapshot = kind === 'check' && scope.copyGeneration === 0 && options.directSnapshot;
    const current = pinnedCheck || directSnapshot ? null : this.inspect(scope, options.candidate);
    const baseKey = kind + '-base:' + id;
    const separateBase = pinnedCheck
      ? owner && 'side' in owner && owner.side === 'base' && own?.snapshot.entries[baseKey]
      : kind === 'scenario' && sideTree && sideTree === scope.baseTree && current?.entries[baseKey];
    const key = separateBase ? baseKey : kind + ':' + id;
    const entry = executionContent(
      launchRoot,
      kind,
      id,
      definition,
      command,
      cwd,
      readTree && sideTree
        ? (p) => reviewTreeBytes(directSnapshot ? launchRoot : scope.root, sideTree, p)
        : undefined,
      readTree ? sideTree : undefined,
    );
    const binding = this.projectScope(scope.projectId) ?? scope;
    const source = this.decisions.source(binding, kind, id, definition);
    const original =
      scope.sessionId && scope.key !== binding.key ? this.view(binding).entries[key] : undefined;
    const repository =
      (!!original && !scope.reviewOrigin) ||
      !!current?.entries[key] ||
      source?.source === 'repository' ||
      Object.keys(entry.inputs).length > 0 ||
      entry.dynamic ||
      !entry.valid;
    const project = scope.key === binding.key ? null : this.decisions.active(binding.key);
    const last = own ?? project;
    const skip = (outcome: RegisteredLaunchOutcome): never => {
      if (!options.preview)
        this.decisions.blocked(scope, owner, entry, last?.snapshot.entries[key], tree, outcome);
      throw new ContentReviewRequired();
    };
    if (!repository) {
      if (kind === 'check' && (source?.source !== 'local' || source.scope_key !== binding.key))
        return skip('blocked');
      if (source?.evidence_json && source.scope_key === binding.key) {
        if (!source.trusted_at) return skip('blocked');
        return JSON.parse(source.evidence_json) as RegisteredExecutionRecord;
      }
      return null;
    }
    if (!entry.valid || (current && current.entries[key]?.digest !== entry.digest))
      return skip('blocked');
    const accepted =
      [own, project].find((pin) => pin?.snapshot.entries[key]?.digest === entry.digest) ?? null;
    const person = !!owner && 'operationId' in owner && !options.automatic && !directSnapshot;
    const projectDefinition = !!options.automatic && original?.digest === entry.digest;
    if (!accepted && !person && !projectDefinition)
      return skip(options.automatic ? 'skipped' : 'skipped_untrusted');
    const previous = accepted
      ? this.priorEntry(accepted, key, entry.digest)
      : last?.snapshot.entries[key];
    const changed = changedInputs(previous, entry);
    if (!options.preview && changed.length) this.decisions.remember(previous, entry);
    return {
      source: 'repository',
      digest: entry.digest,
      reviewRef: accepted?.ref ?? 'unreviewed_' + hashValue([scope.key, entry.digest]).slice(0, 40),
      changedInputs: changed,
      previousDigest: previous?.digest ?? null,
      previousCommand: previous?.command ?? null,
      reviewedCommand: entry.command,
      launchedCommand: null,
    };
  }
  skippedSkills(scope: ContentScope, owner: Extract<ContentLaunchOwner, { runId: string }>) {
    const binding = this.projectScope(scope.projectId) ?? scope;
    const pins = [
      this.decisions.active(scope.key),
      scope.key === binding.key ? null : this.decisions.active(binding.key),
    ];
    const skillAt = (pin: ContentDecision | null, path: string) =>
      pin?.snapshot.items.find(
        (item): item is Extract<SharedItem, { kind: 'skill' }> =>
          item.kind === 'skill' && item.path === path,
      );
    for (const item of this.view(scope).items) {
      if (item.kind !== 'skill') continue;
      const accepted = pins.map((pin) => skillAt(pin, item.path));
      if (accepted.some((skill) => skill?.content === item.content)) continue;
      const path = '.corral/' + item.path;
      const digestOf = (content: string) => hashValue({ kind: 'skill', path, content });
      const previous = accepted.find((skill) => skill !== undefined);
      const current = digestOf(item.content);
      const texts = (content: string) => ({
        [path]: { hash: digest(content), text: redactPortableText(content) },
      });
      if (previous)
        this.decisions.remember(
          { digest: digestOf(previous.content), inputs: texts(previous.content) },
          { digest: current, inputs: texts(item.content) },
        );
      this.decisions.skipped(
        scope,
        'skipped_untrusted_' + hashValue([scope.key, owner.runId, 'skill', current]),
        {
          source: 'repository',
          reviewRef: null,
          digest: current,
          previousDigest: previous ? digestOf(previous.content) : null,
          previousCommand: previous ? path : null,
          reviewedCommand: path,
          launchedCommand: null,
          commandId: item.name,
          owner: {
            runId: owner.runId,
            executionId: owner.executionId,
            attemptNo: owner.attemptNo,
            effectId: owner.effectId,
          },
          outcome: 'skipped_untrusted',
          changedInputs: previous
            ? [{ path, previousHash: digest(previous.content), currentHash: digest(item.content) }]
            : [],
        },
      );
    }
  }
  private priorEntry(pin: ContentDecision, key: string, digest: string) {
    let prev = this.decisions.version(pin.previous);
    while (prev && prev.snapshot.entries[key]?.digest === digest)
      prev = this.decisions.version(prev.previous);
    return prev?.snapshot.entries[key];
  }
  scenarioLaunch(id: string, scenarioId: string) {
    const scope = this.projectScope(id) ?? this.knownScopes.get(id);
    if (!scope) return null;
    const pin = this.decisions.active(scope.key);
    const entry = pin?.snapshot.entries['scenario:' + scenarioId];
    if (!entry) return null;
    const config = this.tools.latest(id);
    const scenario = config?.visualScenarios?.find((s) => s.scenarioId === scenarioId);
    const service = config?.previewServices?.find((s) => s.id === scenario?.serviceCommandId);
    if (!service) throw missing('No registered scenario launch');
    const latest = this.view(scope).entries['scenario:' + scenarioId];
    return {
      service,
      target: {
        projectId: id,
        kind: 'check' as const,
        id: scenarioId,
        fingerprint: latest?.digest ?? entry.digest,
      },
      trusted: latest?.digest === entry.digest && latest.valid && !latest.dynamic,
    };
  }
  trustScenario(id: string, scenarioId: string, expected: string, trusted: boolean) {
    const launch = this.scenarioLaunch(id, scenarioId);
    if (!launch || launch.target.fingerprint !== expected || !trusted || !launch.trusted)
      throw conflict('Review the current scenario content');
    return launch;
  }
}
