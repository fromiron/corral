import {
  type ContentLaunchOwner,
  canonicalJson,
  type ProjectToolConfigRevision,
  type RegisteredCheck,
  type RegisteredExecutionRecord,
  RegisteredMcpServer,
  type SharedConfigStatus,
  type SharedRegistrationPreview,
  type TrustSharedConfig,
  type VisualScenarioConfig,
} from '@corral/contracts';
import { ToolRefusal } from '@corral/core';
import { type Db, hasReviewOrigin, type SqliteProjectToolStore } from '@corral/storage-sqlite';
import type { z } from 'zod';
import {
  changedInputs,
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
import { reviewTreeBytes } from './review-tree.ts';
import { conflict, missing } from './routes.ts';

const checksOf = (snap: ConfigInspection | null) =>
  snap?.items.flatMap((item) => (item.kind === 'check' ? [item.definition] : [])) ?? [];
export type ReviewRequest = z.infer<typeof TrustSharedConfig>;
type Binding = { id: string; trusted: number; root_path: string; setup_command: string | null };
export class SharedConfig {
  readonly decisions: ExecutionDecisions;
  private readonly changed: () => void;
  private readonly knownScopes = new Map<string, ContentScope>();
  private readonly db: Db;
  private readonly tools: SqliteProjectToolStore;
  constructor(
    db: Db,
    tools: SqliteProjectToolStore,
    options: { now?: () => string; id?: () => string; changed?: () => void } = {},
  ) {
    this.changed = options.changed ?? (() => {});
    this.db = db;
    this.tools = tools;
    this.decisions = new ExecutionDecisions(db, options);
  }
  projectScope(projectId: string, root?: string | null): ContentScope | null {
    const b = this.db
      .prepare<[string], Binding>('SELECT * FROM workspace_bindings WHERE project_id=?')
      .get(projectId);
    if (b && !b.trusted) throw ContentReviewRequired.forFolder();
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
    arm?: string,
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
    if (!row) throw new ToolRefusal('CAPABILITY_DENIED', 'The review target is unavailable');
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
    const reviewTree = (arm ? null : row.pinned_head_tree) ?? (reviewOrigin ? tree : undefined);
    return {
      ...project,
      sessionId,
      copyGeneration: row.copy_generation,
      baseTree: row.base_tree ?? undefined,
      root: actualRoot ?? row.worktree_path,
      reviewOrigin,
      ...(row.independent_review ? { independentReview: true } : {}),
      reviewTree,
      arm,
      key: hashValue([
        'copy',
        project.key,
        sessionId,
        row.copy_generation,
        row.pinned_head_tree,
        arm ?? null,
      ]),
    };
  }
  workspaceScope(projectId: string, sessionId?: string): ContentScope {
    const scope = sessionId
      ? this.sessionScope(sessionId, undefined, undefined, undefined, true)
      : this.projectScope(projectId);
    if (!scope || scope.projectId !== projectId)
      throw new ToolRefusal('CAPABILITY_DENIED', 'The trusted project folder is unavailable');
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
  private inspect(scope: ContentScope, candidate?: SharedRegistrationPreview): ConfigInspection {
    const { root, projectId } = scope;
    const pinned =
      scope.sessionId && !scope.arm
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
      const e = executionContent(root, kind, id, definition, command, cwd, read);
      if (required || e.dynamic || !e.valid || Object.keys(e.inputs).length)
        view.entries[kind + ':' + id] = e;
    };
    const config = this.tools.latest(projectId);
    const addScenario = (scenario: VisualScenarioConfig, required: boolean) => {
      const service = config?.previewServices?.find((p) => p.id === scenario.serviceCommandId);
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
      )
        add('check', check.id, check, check.argv, false);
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
  view(scope: ContentScope) {
    const disk = this.inspect(scope);
    if (scope.sessionId) {
      const pending = this.decisions
        .pending(scope.key)
        .filter((request) => request.sessionId === scope.sessionId);
      disk.pendingLaunches = pending.filter((request) => {
        if (this.decisions.ownerCurrent(scope, request.owner)) return true;
        this.decisions.cancel(request.reviewRef);
        return false;
      });
      if (pending.length !== disk.pendingLaunches.length) this.changed();
    }
    return disk;
  }
  review(scope: ContentScope) {
    const view = this.view(scope);
    if (scope.sessionId) view.executions = this.decisions.records({ sessionId: scope.sessionId });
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
          this.decisions.closePending({ bindingId: scope.bindingId });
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
    this.changed();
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
        if (!scope.sessionId) this.decisions.closePending({ bindingId: scope.bindingId });
      })
      .immediate();
    this.changed();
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
  requireReview(scope: ContentScope) {
    if (!scope.reviewOrigin) return null;
    if (
      !scope.reviewTree ||
      this.db
        .prepare(
          'SELECT 1 FROM pr_review_refresh_receipts WHERE session_id=? AND result_json IS NULL',
        )
        .get(scope.sessionId)
    )
      throw new ToolRefusal(
        'CAPABILITY_DENIED',
        'Inspect and trust the pinned PR shared configuration first',
      );
    const status = this.view(scope);
    if (!['trusted', 'absent'].includes(status.state))
      throw new ToolRefusal(
        'CAPABILITY_DENIED',
        'Inspect and trust the pinned PR shared configuration first',
      );
    return {
      sessionId: scope.sessionId!,
      copyGeneration: scope.copyGeneration!,
      pinnedHeadTree: scope.reviewTree,
      configDigest: status.diskHash,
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
  resolveCheck(
    scope: ContentScope,
    config: ProjectToolConfigRevision | null,
    id: string,
    allowOneShot = false,
  ) {
    const check = config?.checks.find((c) => c.id === id);
    if (allowOneShot && !scope.reviewOrigin) {
      const candidate = this.view(scope);
      const entry = candidate.entries['check:' + id];
      if (entry?.valid && entry.dynamic) {
        const current = checksOf(candidate).find((c) => c.id === id);
        if (
          current &&
          (!check || this.decisions.source(scope, 'check', id, check)?.source === 'repository')
        )
          return current;
      }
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
      consume?: boolean;
      launchRoot?: string;
      cwd?: string;
      sideTree?: string;
      readTree?: boolean;
      useStarted?: boolean;
      prepare?: boolean;
    } = {},
  ): RegisteredExecutionRecord | null {
    const {
      tree,
      owner,
      consume = false,
      launchRoot = scope.root,
      cwd,
      sideTree,
      readTree = false,
    } = options;
    if (scope.sessionId) {
      const latest = this.sessionScope(
        scope.sessionId,
        scope.reviewTree,
        scope.root,
        scope.arm,
        scope.copyGeneration === 0,
      );
      if (
        latest.key !== scope.key ||
        (scope.arm &&
          !this.db
            .prepare(
              "SELECT 1 FROM run_branch_worktrees b JOIN runs r ON r.id=b.run_id WHERE r.session_id=? AND b.path=? AND b.state IN ('creating','active')",
            )
            .get(scope.sessionId, scope.root))
      )
        throw new ToolRefusal('REVISION_CONFLICT', 'The registered execution target was replaced.');
    }
    this.requireReview(scope);
    const current = this.view(scope);
    const key =
      kind === 'scenario' && sideTree === scope.baseTree && current.entries['scenario-base:' + id]
        ? 'scenario-base:' + id
        : kind + ':' + id;
    const entry = executionContent(
      launchRoot,
      kind,
      id,
      definition,
      command,
      cwd,
      readTree && sideTree ? (p) => reviewTreeBytes(scope.root, sideTree, p) : undefined,
    );
    const binding = this.projectScope(scope.projectId) ?? scope;
    const source = this.decisions.source(binding, kind, id, definition);
    const originalInputs =
      scope.sessionId && scope.key !== binding.key && !scope.reviewOrigin
        ? this.view(binding).entries[key]
        : undefined;
    const repository =
      !!originalInputs ||
      !!current.entries[key] ||
      source?.source === 'repository' ||
      Object.keys(entry.inputs).length > 0 ||
      entry.dynamic ||
      !entry.valid;
    const deny = (): never => {
      const previous =
        this.decisions.active(scope.key)?.snapshot.entries[key] ??
        (!scope.reviewOrigin
          ? this.decisions.active(binding.key)?.snapshot.entries[key]
          : undefined);
      this.decisions.blocked(scope, owner, entry, previous, tree);
      throw new ContentReviewRequired();
    };
    if (!repository) {
      if (kind === 'check' && (source?.source !== 'local' || source.scope_key !== binding.key))
        return deny();
      if (source?.evidence_json && source.scope_key === binding.key) {
        if (!source.trusted_at) return deny();
        return JSON.parse(source.evidence_json) as RegisteredExecutionRecord;
      }
      return null;
    }
    if (!entry.valid || current.entries[key]?.digest !== entry.digest) return deny();
    let pin = this.decisions.active(scope.key);
    if (
      !scope.reviewOrigin &&
      !scope.independentReview &&
      !pin &&
      scope.sessionId &&
      this.decisions.revision(scope.key) === 0
    ) {
      if (originalInputs?.digest === entry.digest) pin = this.decisions.active(binding.key);
    }
    const matches = !!pin && pin.snapshot.entries[key]?.digest === entry.digest;
    let ref = pin?.ref;
    if (entry.dynamic) {
      const basis =
        'basis_' +
        hashValue([
          binding.key,
          this.decisions.revision(binding.key),
          scope.key,
          current.diskHash,
          ref ?? null,
        ]);
      if (options.prepare) ref = basis;
      else {
        if (!scope.sessionId || !owner || !tree) return deny();
        ref = this.decisions.once(
          scope,
          entry,
          tree,
          owner,
          consume,
          basis,
          !!options.useStarted,
          key,
        );
      }
    } else if (!matches) return deny();
    if (!ref) return deny();
    const previous = pin
      ? matches
        ? this.priorEntry(pin, key, entry.digest)
        : pin.snapshot.entries[key]
      : undefined;
    return {
      source: 'repository',
      digest: entry.digest,
      reviewRef: ref,
      changedInputs: changedInputs(previous, entry),
      previousDigest: previous?.digest ?? null,
      previousCommand: previous?.command ?? null,
      reviewedCommand: entry.command,
      launchedCommand: null,
    };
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
