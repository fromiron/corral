import { createHash } from 'node:crypto';
import {
  type AgentRole,
  CorralDefinition,
  canonicalJson,
  type HarnessBindingRef,
  HarnessProfile,
  type HarnessProfileRevision,
  type ProjectMcpAddPreview,
  type ProjectMcpAddPreviewRequest,
  type ProjectMcpAddReceipt,
  type ProjectMcpAddRequest,
  type ProjectMcpRoleBinding,
  type ProjectMcpRoleBlock,
  type ProjectMcpRoleChange,
  type ProjectMcpRoleTarget,
  type ProjectMcpSelection,
  type ProjectToolConfigRevision,
  RegisteredMcpServer,
} from '@corral/contracts';
import { advisorRoleIds } from '@corral/core';
import {
  type Db,
  hasReviewOrigin,
  type SqliteHarnessStore,
  type SqliteProjectToolStore,
} from '@corral/storage-sqlite';
import { ContentReviewRequired } from '../repo-config/decisions.ts';
import { conflict, FeatureError, missing } from '../repo-config/routes.ts';
import { type McpService, type ProbeResult, registrationProbeId } from './mcp-service.ts';

const digest = (value: unknown) => createHash('sha256').update(canonicalJson(value)).digest('hex');
const same = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);
const union = (a: string[], b: string[]) => [...new Set([...a, ...b])];
const ref = (p: HarnessProfileRevision): HarnessBindingRef => ({
  profileId: p.profileId,
  revision: p.revision,
});
const key = (target: ProjectMcpRoleTarget) => canonicalJson(target);
const roleProfileId = (projectId: string, target: ProjectMcpRoleTarget) =>
  'mcp_role_' + digest([projectId, target]).slice(0, 40);
const profileBody = (profile: HarnessProfile) => HarnessProfile.strip().parse(profile);
function enable(profile: HarnessProfile, serverId: string, tools: string[]): HarnessProfile {
  return {
    ...profileBody(profile),
    policy: 'trusted-native',
    allowedTools: union(
      profile.allowedTools.filter((name) => !name.startsWith('mcp__' + serverId + '__')),
      tools,
    ),
    mcpServerIds: union(profile.mcpServerIds ?? [], [serverId]),
  };
}
function policyExcludes(profile: HarnessProfile | null, names: string[]) {
  const policy = profile?.permissionPolicy;
  return (
    policy &&
    names.some((name) => {
      const rules = policy.rules.filter((rule) => rule.tool === name);
      return (
        rules.some(
          (rule) =>
            rule.action === 'deny' &&
            !rule.descriptorHash &&
            !rule.path &&
            !Object.keys(rule.arguments ?? {}).length,
        ) ||
        (policy.default === 'deny' && !rules.some((rule) => rule.action !== 'deny'))
      );
    })
  );
}
const empty: HarnessProfile = {
  name: 'Project MCP',
  policy: 'strict',
  allowedTools: [],
  resources: [],
  startupCommands: [],
};
type Choice = ProjectMcpAddPreviewRequest['roles'][number];
type Source = {
  role: Pick<AgentRole, 'harness' | 'mcpTools'>;
  revision: number;
  eligible: boolean;
};
type RolePlan = {
  choice: Choice;
  source: Source;
  profile: HarnessProfile;
  previous?: ProjectMcpRoleBinding;
  change: ProjectMcpRoleChange;
  cloneId: string;
  cloneRevision: number;
};

export class ProjectMcpAdds {
  private readonly pending = new Map<
    string,
    { hash: string; result: Promise<ProjectMcpAddReceipt> }
  >();
  private readonly db: Db;
  private readonly profiles: SqliteHarnessStore;
  private readonly tools: SqliteProjectToolStore;
  private readonly mcp: McpService | undefined;
  private readonly lead: HarnessProfile;
  private readonly minimal: HarnessProfile;
  private readonly isolatedModel: (profile: string) => boolean;
  constructor(
    db: Db,
    profiles: SqliteHarnessStore,
    tools: SqliteProjectToolStore,
    mcp: McpService | undefined,
    lead: HarnessProfile,
    minimal: HarnessProfile,
    isolatedModel: (profile: string) => boolean,
  ) {
    this.db = db;
    this.profiles = profiles;
    this.tools = tools;
    this.mcp = mcp;
    this.lead = lead;
    this.minimal = minimal;
    this.isolatedModel = isolatedModel;
  }
  default(projectId: string) {
    const setting = this.profiles.getDefault('project', projectId);
    const profile = setting.binding ? this.profiles.getProfile(setting.binding) : null;
    const overlay = profile?.projectMcp;
    if (overlay && overlay.projectId !== projectId)
      throw conflict('The project policy belongs to another project');
    const base = overlay
      ? {
          binding: overlay.baseBinding,
          revision:
            overlay.publishedRevision === setting.revision
              ? overlay.baseRevision
              : setting.revision,
        }
      : setting;
    return { setting, overlay, base };
  }
  private match(
    overlay: ProjectMcpSelection | undefined,
    target: ProjectMcpRoleTarget | undefined,
    binding: HarnessBindingRef | undefined,
  ) {
    return target && binding
      ? overlay?.roles.find((row) => same(row.target, target) && same(row.binding, binding))
      : undefined;
  }
  assigned(
    projectId: string,
    target: ProjectMcpRoleTarget | undefined,
    binding: HarnessBindingRef,
  ) {
    return target && binding.profileId === roleProfileId(projectId, target)
      ? this.match(this.default(projectId).overlay, target, binding)
      : undefined;
  }
  unassigned(profile: HarnessProfileRevision) {
    if (!this.profiles.isProjectMcpRoleProfile(profile.profileId)) return profile;
    const { profileId, revision, createdAt, name } = profile;
    return {
      ...empty,
      profileId,
      revision,
      createdAt,
      name,
      allowedTools: profile.allowedTools.filter((tool) => this.minimal.allowedTools.includes(tool)),
    };
  }
  projectLayer(
    projectId: string,
    binding: HarnessBindingRef,
    load: (ref: HarnessBindingRef) => HarnessProfileRevision,
    target?: ProjectMcpRoleTarget,
  ) {
    const { base, overlay } = this.default(projectId);
    if (!base.binding) return null;
    const normal = load(base.binding);
    const assigned = this.match(overlay, target, binding);
    if (!assigned) return normal;
    let policy: HarnessProfile = normal;
    for (const grant of assigned.grants) policy = enable(policy, grant.serverId, grant.tools);
    if (normal.mcpServerIds === undefined) delete policy.mcpServerIds;
    return { ...normal, ...policy };
  }
  policyRevision(
    projectId: string,
    target: ProjectMcpRoleTarget,
    binding: HarnessBindingRef | undefined,
  ) {
    const { base, setting, overlay } = this.default(projectId);
    if (!overlay || setting.revision !== overlay.publishedRevision) return setting.revision;
    return this.match(overlay, target, binding)?.selectionRevision ?? base.revision;
  }
  pinnedTools(
    projectId: string,
    config: ProjectToolConfigRevision,
    ids: string[],
    load: (revision: number) => ProjectToolConfigRevision | null,
  ) {
    const additions = this.default(projectId).overlay?.additions ?? [];
    let result = config;
    for (const addition of [...additions].reverse()) {
      if (result.revision !== addition.revision || ids.includes(addition.serverId)) break;
      const prior = load(result.revision - 1);
      if (!prior) break;
      result = prior;
    }
    const revision = this.tools.revisionBeforeUnselectedMcpAdds(projectId, result.revision, ids);
    return revision === result.revision ? result : (load(revision) ?? result);
  }
  role(
    projectId: string,
    target: ProjectMcpRoleTarget,
    role: Pick<AgentRole, 'harness' | 'mcpTools'>,
  ) {
    const row = this.default(projectId).overlay?.roles.find(
      (row) => key(row.target) === key(target),
    );
    if (!row || (role.harness && same(row.binding, role.harness))) return null;
    if (
      role.harness?.profileId !== row.binding.profileId &&
      !same(role.harness ?? null, row.sourceBinding) &&
      !(role.harness?.profileId === 'session-default' && row.sourceBinding === null)
    )
      return null;
    let picks = role.mcpTools;
    if (picks && digest(picks) === row.sourcePicks) {
      const active = new Map(picks.map((p) => [p.name, p]));
      for (const grant of row.grants)
        for (const name of grant.tools) active.set(name, { serverId: grant.serverId, name });
      picks = [...active.values()];
    }
    return { harness: row.binding, ...(picks ? { mcpTools: picks } : {}) };
  }
  target(
    definition: CorralDefinition,
    roleId: string,
    sessionId?: string,
    saved = false,
  ): ProjectMcpRoleTarget {
    if (
      !saved &&
      sessionId &&
      definition.id === 'conversation_' + sessionId.replace(/^session_/, '')
    ) {
      const lead = definition.roles[0];
      if (lead?.id === roleId && lead.answer === 'final_reply')
        return { kind: 'conversation_lead' };
      if (definition.sourceTeam && roleId.startsWith('team_'))
        return {
          kind: 'team_role',
          corralId: definition.sourceTeam.corralId,
          roleId: roleId.slice(5),
        };
    }
    return { kind: 'team_role', corralId: definition.id, roleId };
  }
  configuredRole(
    definition: CorralDefinition,
    role: Pick<AgentRole, 'id' | 'harness' | 'mcpTools'>,
    sessionId: string,
  ) {
    const project = this.sessionProject(sessionId);
    if (!project || !this.default(project).overlay) return null;
    const saved = this.team(project, definition.id);
    const target = this.target(definition, role.id, sessionId, !!saved);
    if (target.kind !== 'team_role') return null;
    const { corralId, roleId } = target;
    const team = saved ?? this.team(project, corralId);
    if (!team) return null;
    const authored = CorralDefinition.parse(JSON.parse(team.definition_json)).roles.find(
      (r) => r.id === roleId,
    );
    if (!authored || authored.externalAgentId) return null;
    const selected = this.role(project, target, {
      harness: authored.harness,
      mcpTools: role.mcpTools,
    });
    if (
      !selected ||
      (role.harness &&
        !same(role.harness, authored.harness ?? null) &&
        role.harness.profileId !== 'session-default' &&
        role.harness.profileId !== selected.harness.profileId)
    )
      return null;
    return selected;
  }
  private sessionProject(sessionId: string) {
    return this.db
      .prepare<[string], string>('SELECT project_id FROM work_sessions WHERE id=?')
      .pluck()
      .get(sessionId);
  }
  leadRole(sessionId: string, role: Pick<AgentRole, 'harness' | 'mcpTools'>) {
    const project = this.sessionProject(sessionId);
    return project && !hasReviewOrigin(this.db, sessionId)
      ? this.role(project, { kind: 'conversation_lead' }, role)
      : null;
  }
  private team(project: string, id: string) {
    return this.db
      .prepare<[string, string], { revision: number; definition_json: string }>(
        `SELECT c.definition_revision AS revision,v.definition_json FROM corrals c JOIN definition_versions v ON v.corral_id=c.id AND v.revision=c.definition_revision WHERE c.project_id=? AND c.id=?`,
      )
      .get(project, id);
  }
  private source(project: string, target: ProjectMcpRoleTarget, leadRevision: number): Source {
    if (target.kind === 'conversation_lead')
      return {
        role: { harness: { profileId: 'session-default', revision: leadRevision } },
        revision: leadRevision,
        eligible: !this.profiles.profileManagement('session-default').archivedAt,
      };
    const team = this.team(project, target.corralId);
    if (!team) throw missing('No such project team');
    const def = CorralDefinition.parse(JSON.parse(team.definition_json)),
      role = def.roles.find((r) => r.id === target.roleId);
    if (!role) throw missing('No such project role');
    return {
      role,
      revision: team.revision,
      eligible:
        !role.externalAgentId &&
        !advisorRoleIds(def).has(role.id) &&
        !this.isolatedModel(role.modelProfile),
    };
  }
  private read(projectId: string, request: ProjectMcpAddPreviewRequest) {
    const runtime = this.mcp;
    if (!runtime) throw new Error('MCP runtime unavailable');
    const scope = runtime.files.sharedConfig.projectScope(projectId);
    if (!scope) throw ContentReviewRequired.forFolder();
    const { setting, base, overlay } = this.default(projectId);
    const current = this.tools.latest(projectId);
    const personal = this.profiles.getDefault('personal', 'default');
    const normalProfile = (binding: HarnessBindingRef | null) => {
      const profile = binding && this.profiles.getProfile(binding);
      return profile && this.unassigned(profile);
    };
    const personalProfile = normalProfile(personal.binding);
    const baseProfile = normalProfile(base.binding);
    const heads = new Map(this.profiles.listProfiles().map((p) => [p.profileId, p]));
    const stateOf = (id: string) => [
      heads.get(id)?.revision ?? 0,
      this.profiles.profileManagement(id),
    ];
    const old = request.resumeOperationId
      ? this.profiles.receiptOutcome<ProjectMcpAddReceipt>(request.resumeOperationId)
      : null;
    if (
      request.resumeOperationId &&
      (old?.kind !== 'project_mcp_add' || old.state !== 'saved' || old.projectId !== projectId)
    )
      throw conflict('The saved connection has changed');
    const serverId =
      old?.serverId ?? runtime.files.sharedConfig.mcpId(projectId, request.commandId);
    const stored = current?.mcpServers?.find((s) => s.id === serverId);
    const draft = request.draft;
    const server = RegisteredMcpServer.parse({
      ...draft,
      id: serverId,
      ...(draft.transport === 'http' && draft.auth.kind !== 'none'
        ? {
            auth: {
              ...draft.auth,
              credentialRef:
                stored?.transport === 'http' && stored.auth.kind !== 'none'
                  ? stored.auth.credentialRef
                  : 'credential_' + digest([projectId, request.commandId]).slice(0, 40),
            },
          }
        : {}),
    });
    if (old) {
      const source = runtime.files.sharedConfig.decisions.source(scope, 'mcp', serverId, server);
      if (
        !stored ||
        !same(stored, server) ||
        source?.source !== 'personal' ||
        !source.trusted_at ||
        !source.evidence_json
      )
        throw conflict('The saved connection has changed');
    } else if (stored) throw conflict('The connection already exists');
    const wrapperId = 'project_mcp_' + digest(projectId).slice(0, 32);
    const plans: RolePlan[] = request.roles.map((choice) => {
      const source = this.source(
          projectId,
          choice.target,
          heads.get('session-default')?.revision ?? 1,
        ),
        sourceBinding = source.role.harness ?? null;
      const previous = overlay?.roles.find(
        (row) => key(row.target) === key(choice.target) && same(row.sourceBinding, sourceBinding),
      );
      const binding = previous?.binding ?? sourceBinding;
      const profile = binding
        ? ((previous ? this.profiles.getProfile(binding) : normalProfile(binding)) ??
          (choice.target.kind === 'conversation_lead' && binding.profileId === 'session-default'
            ? this.lead
            : null))
        : this.minimal;
      if (!profile) throw conflict('The role profile is unavailable');
      const cloneId = roleProfileId(projectId, choice.target);
      const before = [
        personalProfile?.policy,
        previous ? 'trusted-native' : baseProfile?.policy,
        profile.policy,
      ].includes('strict')
        ? 'strict'
        : 'trusted-native';
      let reason: ProjectMcpRoleBlock | undefined;
      if (
        !source.eligible ||
        (binding && this.profiles.profileManagement(binding.profileId).archivedAt)
      )
        reason = 'role_unavailable';
      else if (
        personalProfile?.policy === 'strict' ||
        (personalProfile?.mcpServerIds && !personalProfile.mcpServerIds.includes(serverId))
      )
        reason = 'personal_policy_limit';
      else if (before === 'strict' && !choice.allowTrustedNative) reason = 'native_policy_required';
      else if (
        server.exposure === 'codemode' &&
        (!profile.allowedTools.includes('codemode') ||
          (baseProfile && !baseProfile.allowedTools.includes('codemode')) ||
          (personalProfile && !personalProfile.allowedTools.includes('codemode')))
      )
        reason = 'codemode_required';
      const change: ProjectMcpRoleChange = {
        target: choice.target,
        policyBefore: before,
        policyAfter: before,
        previousBinding: binding,
        binding,
        grantedTools: [],
        ...(reason ? { reason } : {}),
      };
      return {
        choice,
        source,
        previous,
        profile,
        change,
        cloneId,
        cloneRevision: heads.get(cloneId)?.revision ?? 0,
      };
    });
    const entry =
      draft.transport === 'stdio'
        ? runtime.files.sharedConfig.preview(projectId, {
            kind: 'mcp',
            operationId: request.commandId,
            ...(old ? { serverId } : {}),
            draft,
          }).entries?.['mcp:' + serverId]
        : undefined;
    if (request.sessionId && this.sessionProject(request.sessionId) !== projectId)
      throw missing('No such project conversation');
    const mode = request.sessionId ? runtime.files.sessionFiles(request.sessionId).mode : null;
    const workspace =
      mode === 'copy'
        ? 'working_copy'
        : mode === 'direct'
          ? 'direct_folder'
          : mode === 'none'
            ? 'unavailable'
            : 'project';
    const availability = {
      usableIn: 'working_copy' as const,
      workspace,
      ...(mode && mode !== 'copy' ? { workspaceReason: 'needs_working_copy' as const } : {}),
    } satisfies Pick<ProjectMcpAddPreview, 'usableIn' | 'workspace' | 'workspaceReason'>;
    const shared = runtime.files.sharedConfig;
    const useCopy = !!entry || (server.transport === 'stdio' && !!server.browser);
    const copy =
      useCopy && request.sessionId && mode === 'copy'
        ? shared.sessionScope(request.sessionId)
        : undefined;
    const scopePin = shared.decisions.active(scope.key);
    const targetEntry = old && copy ? shared.view(copy).entries['mcp:' + serverId] : undefined;
    const targetPin = copy ? shared.decisions.active(copy.key) : null;
    const reviewed =
      !entry ||
      (!!old &&
        !entry.dynamic &&
        entry.valid &&
        (copy && targetEntry
          ? (
              targetPin ??
              (!copy.reviewOrigin &&
              shared.decisions.revision(copy.key) === 0 &&
              entry.digest === targetEntry.digest
                ? scopePin
                : null)
            )?.snapshot.entries['mcp:' + serverId]?.digest === targetEntry.digest
          : scopePin?.snapshot.entries['mcp:' + serverId]?.digest === entry.digest));
    const needsSignIn =
      server.transport === 'http' &&
      server.auth.kind !== 'none' &&
      runtime.credentials.status(projectId, server).state !== 'ready';
    const stateHash = digest({
      projectId,
      binding: scope.bindingId,
      request: {
        commandId: request.commandId,
        draft,
        roles: request.roles,
        resumeOperationId: request.resumeOperationId ?? null,
        sessionId: request.sessionId ?? null,
      },
      workspace,
      tools: current?.hash ?? null,
      revision: current?.revision ?? 0,
      setting,
      personal,
      wrapper: stateOf(wrapperId),
      base: base.binding ? stateOf(base.binding.profileId) : null,
      personalHead: personal.binding ? stateOf(personal.binding.profileId) : null,
      entry: entry?.digest ?? null,
      copy: [
        copy?.key ?? null,
        targetEntry?.digest ?? null,
        targetPin?.ref ?? null,
        scopePin?.ref ?? null,
      ],
      reviewed: !!reviewed,
      needsSignIn,
      roles: plans.map((p) => [
        p.source.revision,
        p.source.eligible,
        p.source.role.harness ?? null,
        p.source.role.mcpTools ?? null,
        p.source.role.harness
          ? stateOf(p.source.role.harness.profileId)
          : stateOf('session-default'),
        stateOf(p.cloneId),
      ]),
    });
    const canDiscover = !needsSignIn && reviewed && (!useCopy || !!copy);
    const preview: ProjectMcpAddPreview = {
      ...availability,
      projectId,
      serverId,
      previousDefault: setting,
      roles: plans.map((p) => ({
        ...p.change,
        ...(canDiscover && !p.change.reason ? { policyAfter: 'trusted-native' as const } : {}),
      })),
      stateHash,
      needsContentReview: !reviewed,
      needsSignIn,
    };
    return {
      runtime,
      useCopy,
      copy,
      scope,
      setting,
      base,
      baseProfile,
      overlay,
      heads,
      wrapperId,
      current,
      server,
      old,
      plans,
      personalProfile,
      preview,
      availability,
    };
  }
  receipts(projectId: string, serverId: string) {
    const rows = this.db
      .prepare<[string, string], { result_json: string }>(
        `SELECT result_json FROM harness_management_receipts WHERE json_extract(result_json,'$.kind')='project_mcp_add'
       AND json_extract(result_json,'$.projectId')=? AND json_extract(result_json,'$.serverId')=? ORDER BY rowid DESC`,
      )
      .all(projectId, serverId);
    return { receipts: rows.map((row) => JSON.parse(row.result_json) as ProjectMcpAddReceipt) };
  }
  preview(projectId: string, request: ProjectMcpAddPreviewRequest) {
    return this.read(projectId, request).preview;
  }
  async add(projectId: string, request: ProjectMcpAddRequest): Promise<ProjectMcpAddReceipt> {
    const input = { kind: 'project_mcp_add', projectId, ...request };
    try {
      const saved = this.profiles.receiptResult<ProjectMcpAddReceipt>(request.commandId, input);
      if (saved) return saved;
    } catch (error) {
      if (error instanceof Error && error.message === 'operation payload changed')
        throw new FeatureError(409, 'IDEMPOTENCY_CONFLICT', 'Command ID was reused');
      throw error;
    }
    const signature = digest(input);
    const pending = this.pending.get(request.commandId);
    if (pending) {
      if (pending.hash !== signature)
        throw new FeatureError(409, 'IDEMPOTENCY_CONFLICT', 'Command ID was reused');
      return pending.result;
    }
    const evaluate = () => {
      this.mcp?.checkAddCancellation(request.commandId);
      const state = this.read(projectId, request);
      if (state.preview.stateHash !== request.expectedState)
        throw conflict('The project or selected policy changed');
      return state;
    };
    const run = async () => {
      const initial = evaluate();
      const discovery: ProjectMcpAddReceipt['discovery'] = {
        state: 'not_run',
        tools: [],
        dispatched: false,
      };
      let reason: ProjectMcpAddReceipt['reason'];
      if (!initial.plans.some((p) => !p.change.reason)) reason = 'no_eligible_role';
      else if (initial.preview.needsSignIn) reason = 'needs_sign_in';
      else if (initial.preview.needsContentReview && !(initial.old && initial.copy))
        reason = 'needs_content_review';
      else if (initial.useCopy && !initial.copy) reason = 'needs_working_copy';
      else {
        try {
          const runtime = initial.runtime;
          let list: { name: string }[];
          if (initial.copy) {
            const configRevision = initial.current!.revision;
            const sessionId = initial.copy.sessionId!;
            const context = await runtime.files.mcpProbeContext(
              projectId,
              initial.server.id,
              configRevision,
              sessionId,
            );
            const result = await runtime.probe(projectId, initial.server.id, {
              operationId: registrationProbeId(request.commandId),
              configRevision,
              fingerprint: context.fingerprint,
              sessionId,
            });
            list = result.tools;
          } else {
            let fingerprint: string | undefined;
            const verify = async () => {
              evaluate();
              if (initial.server.transport === 'stdio') {
                const current = await runtime.files.mcpFingerprint(
                  initial.scope.root,
                  initial.current?.revision ?? 0,
                  initial.server,
                );
                if (fingerprint && current !== fingerprint)
                  throw conflict('The registered launch changed');
                fingerprint = current;
              }
            };
            list = await runtime.discoverRegistration(
              projectId,
              initial.server,
              request.commandId,
              verify,
              () => {
                discovery.dispatched = true;
              },
            );
          }
          const names = list.map((t) => t.name);
          if (
            names.some((name) => !name.startsWith('mcp__' + initial.server.id + '__')) ||
            new Set(names).size !== names.length
          )
            throw new Error('Invalid discoverable names');
          discovery.state = 'listed';
          discovery.tools = names.sort();
          if (!names.length) reason = 'no_tools';
        } catch (error) {
          if (error instanceof ContentReviewRequired) {
            if (error.launch) throw error;
            reason = 'needs_content_review';
          } else if (error instanceof FeatureError) throw error;
          else if (
            error instanceof Error &&
            /MCP probe cancelled|MCP probe cleanup unconfirmed|MCP probe is busy/.test(
              error.message,
            )
          )
            throw conflict('The connection test could not finish');
          else if (
            initial.server.transport === 'http' &&
            error instanceof Error &&
            /MCP probe authorization failed|MCP server returned HTTP (401|403)/.test(error.message)
          )
            reason = 'needs_sign_in';
          else reason = 'discovery_failed';
          discovery.state = 'failed';
        }
        if (initial.copy) {
          const execution = this.profiles.receiptOutcome<ProbeResult>(
            registrationProbeId(request.commandId),
          )?.executionTrust;
          if (execution) {
            discovery.dispatched = execution.launchedCommand !== null;
            discovery.contentEvidence = {
              source: execution.source,
              digest: execution.digest,
              reviewRef: execution.reviewRef,
            };
          }
        }
      }
      return this.profiles.receipt(request.commandId, input, () => {
        const s = evaluate();
        const { server, plans, runtime } = s;
        let revision = s.current?.revision ?? 0;
        if (!s.old) {
          const next = runtime.files.configureProjectTools(projectId, revision, {
            ...projectConfig(s.current),
            mcpServers: [...(s.current?.mcpServers ?? []), server],
          });
          revision = next.revision;
          runtime.files.registerPersonalMcp(projectId, server);
        }
        const source = runtime.files.sharedConfig.decisions.source(
          s.scope,
          'mcp',
          server.id,
          server,
        );
        if (!source?.trusted_at || !source.evidence_json)
          throw conflict('The registration has no current personal decision');
        const evidence = JSON.parse(source.evidence_json) as { digest: string; reviewRef: string };
        if (discovery.dispatched && !discovery.contentEvidence)
          discovery.contentEvidence = {
            source: 'personal',
            digest: evidence.digest,
            reviewRef: evidence.reviewRef,
          };
        const assigned = new Map(s.overlay?.roles.map((row) => [key(row.target), row]));
        const epoch = s.setting.revision + 1;
        for (const p of plans) {
          if (reason || p.change.reason) continue;
          const names = discovery.tools,
            next = enable(
              {
                ...p.profile,
                mcpServerIds:
                  p.profile.mcpServerIds ??
                  s.baseProfile?.mcpServerIds ??
                  s.personalProfile?.mcpServerIds,
              },
              server.id,
              names,
            );
          if (
            s.personalProfile &&
            (names.some((n) => !s.personalProfile!.allowedTools.includes(n)) ||
              policyExcludes(s.personalProfile, names))
          )
            p.change.reason = 'personal_policy_limit';
          else if (policyExcludes(p.profile, names) || policyExcludes(s.baseProfile, names))
            p.change.reason = 'tool_policy_limit';
          else if (
            next.allowedTools.length > 128 ||
            (p.source.role.mcpTools &&
              union(
                p.source.role.mcpTools.map((t) => t.name),
                names,
              ).length > 64)
          )
            p.change.reason = 'tool_limit';
          if (p.change.reason) continue;
          const picks = p.source.role.mcpTools;
          const retained = (p.previous?.grants ?? [])
            .filter((g) => g.serverId !== server.id)
            .map((grant) => ({
              ...grant,
              tools:
                picks && digest(picks) !== p.previous?.sourcePicks
                  ? grant.tools.filter((name) => picks.some((pick) => pick.name === name))
                  : grant.tools,
            }))
            .filter((grant) => grant.tools.length);
          const binding = ref(this.profiles.saveProfile(p.cloneId, p.cloneRevision, next));
          p.change = { ...p.change, binding, policyAfter: 'trusted-native', grantedTools: names };
          assigned.set(key(p.choice.target), {
            target: p.choice.target,
            binding,
            sourceBinding: p.source.role.harness ?? null,
            sourcePicks: digest(p.source.role.mcpTools ?? null),
            selectionRevision: epoch,
            grants: [...retained, { serverId: server.id, tools: names }],
          });
        }
        const granted = plans.some((p) => p.change.grantedTools.length);
        const usable = granted && !s.availability.workspaceReason;
        if (granted && s.availability.workspaceReason) reason = s.availability.workspaceReason;
        const prior = s.overlay?.additions ?? [];
        const additions = prior.at(-1)?.revision === (s.current?.revision ?? 0) ? [...prior] : [];
        if (!s.old) additions.push({ revision, serverId: server.id });
        const overlay: ProjectMcpSelection = {
          projectId,
          baseBinding: s.base.binding,
          baseRevision: s.base.revision,
          publishedRevision: epoch,
          roles: [...assigned.values()],
          additions,
        };
        const wrapper = this.profiles.saveProfile(
          s.wrapperId,
          s.heads.get(s.wrapperId)?.revision ?? 0,
          { ...profileBody(s.baseProfile ?? empty), name: 'Project MCP' },
          overlay,
        );
        const projectDefault = this.profiles.setDefault(
          'project',
          projectId,
          s.setting.revision,
          ref(wrapper),
        );
        return {
          projectId,
          kind: 'project_mcp_add' as const,
          commandId: request.commandId,
          serverId: server.id,
          ...s.availability,
          state: usable ? ('usable' as const) : ('saved' as const),
          ...(usable ? {} : { reason: reason ?? ('no_eligible_role' as const) }),
          registration: {
            source: 'personal' as const,
            enabled: true as const,
            created: !s.old,
            digest: evidence.digest,
            reviewRef: evidence.reviewRef,
            configRevision: revision,
          },
          discovery,
          roles: plans.map((p) => p.change),
          previousDefault: s.setting,
          projectDefault,
        };
      });
    };
    const result = run();
    this.pending.set(request.commandId, { hash: signature, result });
    try {
      return await result;
    } finally {
      this.pending.delete(request.commandId);
    }
  }
}
function projectConfig(prior: ProjectToolConfigRevision | null) {
  if (!prior) return { checks: [], lspServers: [] };
  const {
    projectId: _project,
    revision: _revision,
    hash: _hash,
    createdAt: _created,
    ...config
  } = prior;
  return config;
}
