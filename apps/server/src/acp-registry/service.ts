import {
  ACP_PRESETS,
  type CatalogConnect,
  type CatalogDiscovery,
  discoverAcpCatalog,
  resolveAcpExecutable,
} from '@corral/adapter-acp';
import {
  type AcpConfigSetting,
  ExternalAgent,
  ExternalAgentConfig,
  type ExternalAgentList,
  type ExternalAgentView,
  RegisterExternalAgent,
  requiresExternalWriter,
  UpdateExternalAgent,
} from '@corral/contracts';
import type { Db } from '@corral/storage-sqlite';
import { conflict, FeatureError, missing } from '../repo-config/routes.ts';
import { catalogKey, ExternalAgentCatalogCache, observedOf } from './catalog.ts';
import { type AgentProber, probeAgent } from './probe.ts';

export type ExternalWriteCheck = (
  agentId: string,
  command: readonly string[],
) => ExternalAgent['writeCheckPassed'];
export type CatalogDiscoverer = (command: readonly string[]) => Promise<CatalogDiscovery>;
export interface ExternalAgentCatalogProvider {
  id: string;
  bind(command: readonly string[]): CatalogConnect | undefined;
}
export const catalogBinding =
  (provider?: ExternalAgentCatalogProvider) => (command: readonly string[]) =>
    provider?.bind(command) ? `provider:${provider.id}` : 'isolated';

export const catalogDiscoverer =
  (provider?: ExternalAgentCatalogProvider): CatalogDiscoverer =>
  ([command, ...args]) =>
    command
      ? discoverAcpCatalog(
          { id: 'catalog', command, args },
          { connect: provider?.bind([command, ...args]) },
        )
      : Promise.resolve({
          status: 'failed',
          reason: 'not_found',
          agentVersion: null,
          warnings: [],
        });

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
export const requiresWriter = requiresExternalWriter;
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
  private readonly workspace: string;
  private readonly binding: (command: readonly string[]) => string;
  private readonly discovering = new Map<string, Promise<CatalogDiscovery>>();
  constructor(
    db: Db,
    id: () => string,
    now: () => string,
    probe: AgentProber = probeAgent,
    writeCheck?: ExternalWriteCheck,
    catalog: {
      cache?: ExternalAgentCatalogCache;
      discover?: CatalogDiscoverer;
      workspace?: string;
      binding?: (command: readonly string[]) => string;
    } = {},
  ) {
    this.writeCheck = writeCheck;
    this.db = db;
    this.id = id;
    this.now = now;
    this.probe = probe;
    this.catalog = catalog.cache ?? new ExternalAgentCatalogCache(null);
    this.discover = catalog.discover ?? catalogDiscoverer();
    this.workspace = catalog.workspace ?? '';
    this.binding = catalog.binding ?? catalogBinding();
  }
  catalogKey(executable: string, command: readonly string[]) {
    return catalogKey({
      workspace: this.workspace,
      executable,
      args: command.slice(1),
      binding: this.binding(command),
    });
  }
  private async keyOf(command: readonly string[]) {
    const [name = ''] = command;
    return this.catalogKey((await resolveAcpExecutable(name)) ?? `unresolved:${name}`, command);
  }
  private async view(agent: ExternalAgent): Promise<ExternalAgentView> {
    return {
      ...agent,
      observed: observedOf(agent, this.catalog.read(await this.keyOf(agent.command))),
    };
  }
  async list(): Promise<ExternalAgentList> {
    const rows = this.db.prepare('SELECT agent_json FROM external_agents ORDER BY rowid').all() as {
      agent_json: string;
    }[];
    return {
      agents: await Promise.all(
        rows.map((r) => this.view(ExternalAgent.parse(JSON.parse(r.agent_json)))),
      ),
      presets,
    };
  }
  private find(id: string) {
    const row = this.db
      .prepare('SELECT agent_json FROM external_agents WHERE agent_id=?')
      .get(id) as { agent_json: string } | undefined;
    return row
      ? { agent: ExternalAgent.parse(JSON.parse(row.agent_json)), raw: row.agent_json }
      : null;
  }
  private read(id: string) {
    const found = this.find(id);
    if (!found) throw missing('No such external agent');
    return found;
  }
  get(id: string) {
    return this.read(id).agent;
  }
  admit(role: BindingRole, requireReady: boolean) {
    if (!role.externalAgentId) {
      if (role.externalAgentConfig)
        throw new FeatureError(403, 'CAPABILITY_DENIED', 'ACP settings need an external agent');
      return null;
    }
    if (
      role.externalAgentConfig &&
      !ExternalAgentConfig.safeParse(role.externalAgentConfig).success
    )
      throw new FeatureError(
        403,
        'CAPABILITY_DENIED',
        'ACP model and reasoning settings must name different options',
      );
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
  private replace(old: { agent: ExternalAgent; raw: string }, data: ExternalAgent) {
    const agent = ExternalAgent.parse(data);
    const result = this.db
      .prepare('UPDATE external_agents SET agent_json=? WHERE agent_id=? AND agent_json=?')
      .run(JSON.stringify(agent), old.agent.agentId, old.raw);
    if (!result.changes) throw conflict('External agent registration changed');
    return this.view(agent);
  }
  update(id: string, raw: unknown) {
    const old = this.read(id);
    if (old.agent.preset !== 'custom') throw conflict('Only custom agent commands can be edited');
    return this.replace(old, { ...old.agent, ...UpdateExternalAgent.parse(raw), ...unchecked });
  }
  async discoverCatalog(id: string): Promise<ExternalAgentView> {
    const { command } = this.get(id);
    const key = await this.keyOf(command);
    let work = this.discovering.get(key);
    if (!work) {
      work = this.discover(command)
        .catch(
          (): CatalogDiscovery => ({
            status: 'failed',
            reason: 'handshake_failed',
            agentVersion: null,
            warnings: [],
          }),
        )
        .then((result) => {
          this.catalog.record(key, result, this.now());
          return result;
        })
        .finally(() => this.discovering.delete(key));
      this.discovering.set(key, work);
    }
    await work;
    const current = this.find(id)?.agent;
    if (!current || JSON.stringify(current.command) !== JSON.stringify(command))
      throw conflict('External agent registration changed during discovery');
    return this.view(current);
  }
  confirmSetting(key: string, modelId: string | null, setting: AcpConfigSetting) {
    this.catalog.confirm(key, { modelId, ...setting, at: this.now() });
  }
  remove(id: string) {
    this.get(id);
    this.db.prepare('DELETE FROM external_agents WHERE agent_id=?').run(id);
    return { removed: true };
  }
  async check(id: string) {
    const stored = this.read(id);
    const old = stored.agent;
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
    return this.replace(stored, {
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
