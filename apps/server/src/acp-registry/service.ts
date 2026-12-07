import {
  ACP_PRESETS,
  type CatalogConnect,
  type CatalogDiscovery,
  discoverAcpCatalog,
} from '@corral/adapter-acp';
import {
  type AcpConfigSetting,
  ExternalAgent,
  type ExternalAgentConfig,
  type ExternalAgentList,
  type ExternalAgentView,
  RegisterExternalAgent,
  UpdateExternalAgent,
} from '@corral/contracts';
import type { Db } from '@corral/storage-sqlite';
import { conflict, FeatureError, missing } from '../repo-config/routes.ts';
import { ExternalAgentCatalogCache, observedOf } from './catalog.ts';
import { type AgentProber, probeAgent } from './probe.ts';

export type ExternalWriteCheck = (
  agentId: string,
  command: readonly string[],
) => ExternalAgent['writeCheckPassed'];
export type CatalogDiscoverer = (command: readonly string[]) => Promise<CatalogDiscovery>;
export type ExternalAgentCatalogProvider = (
  command: readonly string[],
) => CatalogConnect | undefined;

export const catalogDiscoverer =
  (provider?: ExternalAgentCatalogProvider): CatalogDiscoverer =>
  ([command, ...args]) =>
    command
      ? discoverAcpCatalog(
          { id: 'catalog', command, args },
          { connect: provider?.([command, ...args]) },
        )
      : Promise.resolve({ status: 'failed', reason: 'not_found', agentVersion: null });

const names = {
  'codex-acp': 'Codex ACP',
  'claude-code-acp': 'Claude Code ACP',
  'agy-acp': 'Antigravity ACP',
};
const presets: ExternalAgentList['presets'] = (
  Object.keys(ACP_PRESETS) as (keyof typeof ACP_PRESETS)[]
).map((preset) => {
  const { command, args } = ACP_PRESETS[preset];
  return { preset, name: names[preset], command: [command, ...(args ?? [])] };
});
type BindingRole = {
  externalAgentId?: string;
  externalAgentConfig?: ExternalAgentConfig;
  allowedWorkTools: readonly string[];
  outputContract?: string;
};
export function requiresWriter(role: BindingRole) {
  return (
    (role.outputContract !== undefined && role.outputContract !== 'review') ||
    role.allowedWorkTools.some((t) =>
      [
        'write_file',
        'delete_file',
        'move_file',
        'run_command',
        'write',
        'edit',
        'edit_hashline',
      ].includes(t),
    )
  );
}
const unchecked = {
  accessLevel: 'read_only',
  probeState: 'not_checked',
  detectedVersion: null,
  authMethods: null,
  writeCheckPassed: null,
  lastCheckedAt: null,
  diagnostics: null,
} as const;
export class AgentRegistry {
  private readonly db: Db;
  private readonly id: () => string;
  private readonly now: () => string;
  private readonly probe: AgentProber;
  private readonly writeCheck?: ExternalWriteCheck;
  private readonly catalog: ExternalAgentCatalogCache;
  private readonly discover: CatalogDiscoverer;
  private readonly discovering = new Map<string, Promise<ExternalAgentView>>();
  constructor(
    db: Db,
    id: () => string,
    now: () => string,
    probe: AgentProber = probeAgent,
    writeCheck?: ExternalWriteCheck,
    catalog: { cache?: ExternalAgentCatalogCache; discover?: CatalogDiscoverer } = {},
  ) {
    this.writeCheck = writeCheck;
    this.db = db;
    this.id = id;
    this.now = now;
    this.probe = probe;
    this.catalog = catalog.cache ?? new ExternalAgentCatalogCache(null);
    this.discover = catalog.discover ?? catalogDiscoverer();
  }
  private view(agent: ExternalAgent): ExternalAgentView {
    return { ...agent, observed: observedOf(agent, this.catalog.read(agent.command)) };
  }
  list(): ExternalAgentList {
    return {
      agents: (
        this.db.prepare('SELECT agent_json FROM external_agents ORDER BY rowid').all() as {
          agent_json: string;
        }[]
      ).map((r) => this.view(ExternalAgent.parse(JSON.parse(r.agent_json)))),
      presets,
    };
  }
  get(id: string) {
    const row = this.db
      .prepare('SELECT agent_json FROM external_agents WHERE agent_id=?')
      .get(id) as { agent_json: string } | undefined;
    if (!row) throw missing('No such external agent');
    return ExternalAgent.parse(JSON.parse(row.agent_json));
  }
  admit(role: BindingRole, requireReady: boolean) {
    if (!role.externalAgentId) {
      if (role.externalAgentConfig)
        throw new FeatureError(403, 'CAPABILITY_DENIED', 'ACP settings need an external agent');
      return null;
    }
    if (role.externalAgentConfig && requiresWriter(role))
      throw new FeatureError(
        403,
        'CAPABILITY_DENIED',
        'ACP model settings are available for review roles only',
      );
    const agent = this.get(role.externalAgentId);
    if (requireReady && agent.probeState !== 'ready')
      throw new FeatureError(409, 'CAPABILITY_DENIED', 'External agent is not ready');
    const writable =
      agent.accessLevel === 'brokered_write' &&
      agent.detectedVersion !== null &&
      agent.writeCheckPassed?.version === agent.detectedVersion;
    if (!writable && requiresWriter(role))
      throw new FeatureError(
        403,
        'CAPABILITY_DENIED',
        'External agent has no passed write check for this version',
      );
    return agent;
  }
  register(raw: unknown) {
    const input = RegisterExternalAgent.parse(raw),
      preset = presets.find((p) => p.preset === input.preset);
    const agent = ExternalAgent.parse({
      agentId: this.id(),
      preset: input.preset,
      name: input.name ?? preset?.name ?? 'Custom ACP',
      command: input.command ?? preset?.command,
      protocol: 'acp-v1',
      ...unchecked,
    });
    this.db
      .prepare('INSERT INTO external_agents VALUES(?,?)')
      .run(agent.agentId, JSON.stringify(agent));
    return this.view(agent);
  }
  private replace(old: ExternalAgent, data: ExternalAgent) {
    const agent = ExternalAgent.parse(data);
    const result = this.db
      .prepare('UPDATE external_agents SET agent_json=? WHERE agent_id=? AND agent_json=?')
      .run(JSON.stringify(agent), old.agentId, JSON.stringify(old));
    if (!result.changes) throw conflict('External agent registration changed');
    return this.view(agent);
  }
  update(id: string, raw: unknown) {
    const old = this.get(id);
    if (old.preset !== 'custom') throw conflict('Only custom agent commands can be edited');
    return this.replace(old, { ...old, ...UpdateExternalAgent.parse(raw), ...unchecked });
  }
  discoverCatalog(id: string): Promise<ExternalAgentView> {
    const agent = this.get(id);
    const key = JSON.stringify(agent.command);
    const running = this.discovering.get(key);
    if (running) return running;
    const work = this.discover(agent.command)
      .catch(
        (): CatalogDiscovery => ({
          status: 'failed',
          reason: 'handshake_failed',
          agentVersion: null,
        }),
      )
      .then((result) => {
        const current = this.get(id);
        if (JSON.stringify(current.command) !== key)
          throw conflict('External agent command changed during discovery');
        this.catalog.record(agent.command, result, this.now());
        return this.view(current);
      })
      .finally(() => this.discovering.delete(key));
    this.discovering.set(key, work);
    return work;
  }
  confirmSetting(command: readonly string[], modelId: string | null, setting: AcpConfigSetting) {
    this.catalog.confirm(command, { modelId, ...setting, at: this.now() });
  }
  remove(id: string) {
    this.get(id);
    this.db.prepare('DELETE FROM external_agents WHERE agent_id=?').run(id);
    return { removed: true };
  }
  async check(id: string) {
    const old = this.get(id);
    const evidence = this.writeCheck ? this.writeCheck(id, old.command) : old.writeCheckPassed;
    const result = await this.probe(old.command, evidence).catch(() => ({
      probeState: 'handshake_failed' as const,
      accessLevel: 'write_denied' as const,
      detectedVersion: null,
    }));
    const version = result.detectedVersion;
    const proof =
      result.probeState === 'ready' &&
      result.accessLevel === 'brokered_write' &&
      evidence?.version === version
        ? evidence
        : null;
    return this.replace(old, {
      ...old,
      ...unchecked,
      writeCheckPassed: proof,
      probeState: result.probeState,
      accessLevel: proof
        ? 'brokered_write'
        : result.probeState === 'ready' &&
            (result.accessLevel === undefined || result.accessLevel === 'read_only')
          ? 'read_only'
          : 'write_denied',
      detectedVersion:
        typeof version === 'string' && /^[\w.+-]{1,64}$/.test(version) ? version : null,
      authMethods: result.probeState === 'ready' ? (result.authMethods ?? null) : null,
      lastCheckedAt: this.now(),
      diagnostics: result.probeState === 'ready' ? null : result.probeState.replaceAll('_', ' '),
    });
  }
}
