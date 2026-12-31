import type { ChildProcess } from 'node:child_process';
import { isAbsolute } from 'node:path';
import {
  ACP_PRESETS,
  type AcpLogin,
  type CatalogConnect,
  type CatalogDiscovery,
  discoverAcpCatalog,
  loginAcpAgent,
  mergeAgentEnvironment,
  resolveAcpExecutable,
} from '@corral/adapter-acp';
import {
  type AcpConfigSetting,
  type AcpProtocolPreference,
  ExternalAgent,
  ExternalAgentConfig,
  type ExternalAgentEnvironment,
  type ExternalAgentList,
  type ExternalAgentLogin,
  type ExternalAgentView,
  InstallAcpRegistryAgent,
  RegisterExternalAgent,
  UpdateExternalAgent,
  updatedAgentAvailability,
} from '@corral/contracts';
import type { Db } from '@corral/storage-sqlite';
import { conflict, FeatureError, missing } from '../repo-config/routes.ts';
import { catalogKey, ExternalAgentCatalogCache, observedOf } from './catalog.ts';
import { type AgentProber, type ProbeResult, probeAgent } from './probe.ts';
import type { RegistryInstaller } from './registry-install.ts';

type AgentCommand = readonly string[];
type RegistrationOptions = ExternalAgent['environment'];
type AgentOperation<T> = (
  command: AgentCommand,
  environment?: RegistrationOptions,
  protocolPreference?: AcpProtocolPreference,
) => Promise<T>;
export type AgentLogin = (
  command: AgentCommand,
  environment?: RegistrationOptions,
  protocolPreference?: AcpProtocolPreference,
  signal?: AbortSignal,
) => Promise<AcpLogin>;
export const agentLogin =
  (killGroup?: (child: ChildProcess) => void): AgentLogin =>
  ([command, ...args], environment, protocolPreference, signal) =>
    command
      ? loginAcpAgent(
          { id: 'login', command, args, protocolPreference },
          { killGroup, environment, signal },
        )
      : Promise.resolve({ status: 'not_found' });
export type CatalogDiscoverer = AgentOperation<CatalogDiscovery>;
export interface ExternalAgentCatalogProvider {
  id: string;
  bind(command: readonly string[]): CatalogConnect | undefined;
}
export const catalogBinding =
  (provider?: ExternalAgentCatalogProvider) => (command: readonly string[]) =>
    provider?.bind(command) ? `provider:${provider.id}` : 'isolated';

export const catalogDiscoverer =
  (provider?: ExternalAgentCatalogProvider): CatalogDiscoverer =>
  ([command, ...args], environment, protocolPreference) =>
    command
      ? discoverAcpCatalog(
          { id: 'catalog', command, args, protocolPreference },
          { connect: provider?.bind([command, ...args]), environment },
        )
      : Promise.resolve({
          status: 'failed',
          reason: 'not_found',
          agentVersion: null,
          warnings: [],
        });

const names = {
  'agy-acp': 'Antigravity',
  'codex-acp': 'Codex ACP',
  'claude-code-acp': 'Claude Code ACP',
};
const presets: ExternalAgentList['presets'] = (
  Object.keys(ACP_PRESETS) as (keyof typeof ACP_PRESETS)[]
).map((preset) => {
  const { command, args } = ACP_PRESETS[preset];
  return { preset, name: names[preset], command: [command, ...(args ?? [])] };
});
type AgentBinding = {
  externalAgentId?: string;
  externalAgentConfig?: ExternalAgentConfig;
};
const unchecked = {
  probeState: 'not_checked',
  imageInput: null,
  detectedVersion: null,
  detectedProtocolVersion: null,
  authMethods: null,
  lastCheckedAt: null,
  diagnostics: null,
} as const;

const invocationOf = ({ command, environment, protocolPreference }: ExternalAgent) =>
  JSON.stringify([command, environment ?? [], protocolPreference ?? 'auto']);

function agentLaunch({ command, installation }: ExternalAgent) {
  const [installedNode, script, ...args] = command;
  if (installation?.distribution === 'npx' && script && isAbsolute(script))
    return { command: [process.execPath, script, ...args], installedNode };
  return { command };
}

const invokeAgent = <T>(start: AgentOperation<T>, agent: ExternalAgent): Promise<T> => {
  const overrides = agent.environment?.length ? agent.environment : undefined;
  return start(agentLaunch(agent).command, overrides, agent.protocolPreference ?? 'auto');
};

function resolveEnvironment(
  entries: NonNullable<UpdateExternalAgent['environment']>,
  current: RegistrationOptions,
): ExternalAgentEnvironment {
  const keyOf = (name: string) => (process.platform === 'win32' ? name.toUpperCase() : name);
  const existing = new Map(current?.map((entry) => [keyOf(entry.name), entry.value]));
  const seen = new Set<string>();
  return entries.map(({ name, value }) => {
    const key = keyOf(name);
    const resolved = value === undefined ? existing.get(key) : value;
    if (resolved === undefined || seen.has(key))
      throw new FeatureError(400, 'SCHEMA_INVALID', 'Invalid external agent environment edit');
    seen.add(key);
    return { name, value: resolved };
  });
}
export class AgentRegistry {
  private readonly installer: RegistryInstaller | undefined;
  private readonly installing = new Map<string, Promise<ExternalAgentView>>();
  private readonly db: Db;
  private readonly id: () => string;
  private readonly now: () => string;
  private readonly probe: AgentProber;
  private readonly catalog: ExternalAgentCatalogCache;
  private readonly discover: CatalogDiscoverer;
  private readonly workspace: string;
  private readonly binding: (command: readonly string[]) => string;
  private readonly discovering = new Map<string, Promise<CatalogDiscovery>>();
  private readonly startLogin: AgentLogin;
  private readonly logins = new Map<string, { cancel(): Promise<void> }>();
  constructor(
    db: Db,
    id: () => string,
    now: () => string,
    probe: AgentProber = probeAgent,
    catalog: {
      cache?: ExternalAgentCatalogCache;
      discover?: CatalogDiscoverer;
      workspace?: string;
      binding?: (command: readonly string[]) => string;
      login?: AgentLogin;
      installer?: RegistryInstaller;
    } = {},
  ) {
    this.installer = catalog.installer;
    this.startLogin = catalog.login ?? agentLogin();
    this.db = db;
    this.id = id;
    this.now = now;
    this.probe = probe;
    this.catalog = catalog.cache ?? new ExternalAgentCatalogCache(null);
    this.discover = catalog.discover ?? catalogDiscoverer();
    this.workspace = catalog.workspace ?? '';
    this.binding = catalog.binding ?? catalogBinding();
  }
  catalogKey(
    executable: string,
    command: AgentCommand,
    environment?: RegistrationOptions,
    protocolPreference?: AcpProtocolPreference,
  ) {
    return catalogKey({
      workspace: this.workspace,
      executable,
      args: command.slice(1),
      binding: this.binding(command),
      environment,
      protocolPreference,
    });
  }
  async resolveLaunch(agent: ExternalAgent) {
    const { command, installedNode } = agentLaunch(agent);
    const [name = ''] = command;
    const executable = await resolveAcpExecutable(name, mergeAgentEnvironment(agent.environment));
    const executableId = installedNode ?? executable ?? `unresolved:${name}`;
    return {
      command,
      executable,
      executableId,
      catalogKey: this.catalogKey(
        executableId,
        command,
        agent.environment,
        agent.protocolPreference,
      ),
    };
  }
  private async view(agent: ExternalAgent): Promise<ExternalAgentView> {
    const { environment, ...visible } = agent;
    const launch = await this.resolveLaunch(agent);
    return {
      ...visible,
      command: launch.command,
      ...(environment
        ? {
            environment: environment.map(({ name, value }) => ({
              name,
              kind: value === null ? 'unset' : 'set',
            })),
          }
        : {}),
      observed: observedOf(agent, this.catalog.read(launch.catalogKey)),
    };
  }
  async list(includePath = false): Promise<ExternalAgentList> {
    const rows = this.db
      .prepare<[], { agent_json: string }>('SELECT agent_json FROM external_agents ORDER BY rowid')
      .all();
    return {
      agents: await Promise.all(
        rows.map((r) => this.view(ExternalAgent.parse(JSON.parse(r.agent_json)))),
      ),
      presets: includePath
        ? await Promise.all(
            presets.map(async (item) => ({
              ...item,
              onPath: Boolean(
                await resolveAcpExecutable(ACP_PRESETS[item.preset].command).catch(() => null),
              ),
            })),
          )
        : presets,
    };
  }
  private find(id: string) {
    const row = this.db
      .prepare<[string], { agent_json: string }>(
        'SELECT agent_json FROM external_agents WHERE agent_id=?',
      )
      .get(id);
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
  admit(binding: AgentBinding) {
    if (!binding.externalAgentId) {
      if (binding.externalAgentConfig)
        throw new FeatureError(403, 'CAPABILITY_DENIED', 'ACP settings need an external agent');
      return null;
    }
    if (
      binding.externalAgentConfig &&
      !ExternalAgentConfig.safeParse(binding.externalAgentConfig).success
    )
      throw new FeatureError(
        403,
        'CAPABILITY_DENIED',
        'ACP model and reasoning settings must name different options',
      );
    const agent = this.get(binding.externalAgentId);
    const selected = binding.externalAgentConfig?.model.value;
    if (selected && agent.disabledModels?.includes(selected))
      throw new FeatureError(
        403,
        'CAPABILITY_DENIED',
        'This agent model is off. Enable it in Settings → Models → Connections or choose another model.',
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
      ...(input.environment
        ? { environment: resolveEnvironment(input.environment, undefined) }
        : {}),
      ...(input.customModels ? { customModels: input.customModels } : {}),
      ...(input.protocolPreference ? { protocolPreference: input.protocolPreference } : {}),
      protocol: 'acp-v1',
      ...unchecked,
    });
    this.db
      .prepare('INSERT INTO external_agents VALUES(?,?)')
      .run(agent.agentId, JSON.stringify(agent));
    return this.view(agent);
  }
  private save(old: { agent: ExternalAgent; raw: string }, data: ExternalAgent) {
    const agent = ExternalAgent.parse(data);
    const result = this.db
      .prepare('UPDATE external_agents SET agent_json=? WHERE agent_id=? AND agent_json=?')
      .run(JSON.stringify(agent), old.agent.agentId, old.raw);
    if (!result.changes) throw conflict('External agent registration changed');
    return agent;
  }
  recordImageSupport(agent: ExternalAgent, imageInput: boolean) {
    const stored = this.find(agent.agentId);
    if (!stored || invocationOf(stored.agent) !== invocationOf(agent)) return;
    if (stored.agent.imageInput !== imageInput) this.save(stored, { ...stored.agent, imageInput });
  }
  update(id: string, raw: unknown) {
    const old = this.read(id);
    const { command, environment, customModels, modelAvailability, protocolPreference } =
      UpdateExternalAgent.parse(raw);
    if (command && (old.agent.preset !== 'custom' || old.agent.installation))
      throw conflict('Only custom agent commands can be edited');
    const updated: ExternalAgent = {
      ...old.agent,
      ...updatedAgentAvailability(old.agent.disabledModels, modelAvailability),
      ...(command ? { command } : {}),
      ...(environment
        ? { environment: resolveEnvironment(environment, old.agent.environment) }
        : {}),
      ...(customModels ? { customModels } : {}),
      ...(protocolPreference ? { protocolPreference } : {}),
    };
    const changed = invocationOf(updated) !== invocationOf(old.agent);
    return this.view(this.save(old, changed ? { ...updated, ...unchecked } : updated));
  }
  async discoverCatalog(id: string): Promise<ExternalAgentView> {
    const agent = this.get(id);
    const args = invocationOf(agent);
    const { catalogKey: key } = await this.resolveLaunch(agent);
    let work = this.discovering.get(key);
    if (!work) {
      work = invokeAgent(this.discover, agent)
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
    const result = await work;
    if (result.status !== 'failed' && result.imageInput !== undefined)
      this.recordImageSupport(agent, result.imageInput);
    const current = this.find(id)?.agent;
    if (!current || invocationOf(current) !== args)
      throw conflict('External agent registration changed during discovery');
    return this.view(current);
  }
  confirmSetting(key: string, modelId: string | null, setting: AcpConfigSetting) {
    this.catalog.confirm(key, { modelId, ...setting, at: this.now() });
  }
  async login(id: string): Promise<ExternalAgentLogin> {
    const agent = this.get(id);
    const previous = this.logins.get(id);
    const controller = new AbortController();
    const current = () => {
      const stored = this.find(id);
      return stored && invocationOf(stored.agent) === invocationOf(agent);
    };
    const started = (async () => {
      await previous?.cancel();
      if (controller.signal.aborted || !current())
        throw conflict('External agent registration changed during sign-in');
      return invokeAgent(
        (command, environment, protocol) =>
          this.startLogin(command, environment, protocol, controller.signal),
        agent,
      );
    })();
    const attempt = {
      cancel: async () => {
        controller.abort();
        const login = await started.catch(() => null);
        if (login?.status === 'started') await login.cancel();
      },
    };
    this.logins.set(id, attempt);
    const clear = () => {
      if (this.logins.get(id) === attempt) this.logins.delete(id);
    };
    try {
      const login = await started;
      if (controller.signal.aborted || !current()) {
        if (!controller.signal.aborted) await attempt.cancel();
        throw conflict('External agent registration changed during sign-in');
      }
      if (login.status !== 'started')
        throw new FeatureError(
          403,
          'CAPABILITY_DENIED',
          login.status === 'no_method'
            ? 'External agent advertised no sign-in method'
            : login.status === 'not_found'
              ? 'External agent executable was not found'
              : 'External agent did not answer as an ACP agent',
        );
      void login.finished.then(clear, clear);
      return { url: login.url };
    } catch (error) {
      clear();
      throw error;
    }
  }
  async close() {
    const open = [...this.logins.values()];
    this.logins.clear();
    await Promise.all(open.map((login) => login.cancel()));
  }
  async remove(id: string) {
    this.get(id);
    this.db.prepare('DELETE FROM external_agents WHERE agent_id=?').run(id);
    const login = this.logins.get(id);
    this.logins.delete(id);
    await login?.cancel();
    return { removed: true };
  }
  listRegistry() {
    return this.registryInstaller().list();
  }
  async installRegistry(raw: unknown): Promise<ExternalAgentView> {
    const input = InstallAcpRegistryAgent.parse(raw);
    const existing = this.installed(input);
    if (existing && existing.probeState !== 'not_found') return this.view(existing);
    const key = `${input.id}@${input.version}`;
    const pending = this.installing.get(key);
    if (pending) return pending;
    const installer = this.registryInstaller();
    const work = installer
      .install(input)
      .then(({ installation, name, command, environment }) => {
        if (installation.id !== input.id || installation.version !== input.version)
          throw conflict('The installed ACP Registry release changed');
        const envEntries = environment
          ? Object.entries(environment).map(([entryName, value]) => ({
              name: entryName,
              value,
            }))
          : undefined;
        const registered = this.db
          .transaction(() => {
            const previous = this.installed(input);
            if (previous && previous.probeState !== 'not_found') return previous;
            if (previous) {
              const repaired = ExternalAgent.parse({
                ...previous,
                name,
                command,
                installation,
                ...(envEntries ? { environment: envEntries } : {}),
                ...unchecked,
              });
              this.db
                .prepare('UPDATE external_agents SET agent_json=? WHERE agent_id=?')
                .run(JSON.stringify(repaired), repaired.agentId);
              return repaired;
            }
            const agent = ExternalAgent.parse({
              agentId: this.id(),
              name,
              preset: 'custom',
              command,
              installation,
              ...(envEntries ? { environment: envEntries } : {}),
              protocol: 'acp-v1',
              ...unchecked,
            });
            this.db
              .prepare('INSERT INTO external_agents VALUES(?,?)')
              .run(agent.agentId, JSON.stringify(agent));
            return agent;
          })
          .immediate();
        return this.view(registered);
      })
      .finally(() => this.installing.delete(key));
    this.installing.set(key, work);
    return work;
  }
  private registryInstaller() {
    if (!this.installer)
      throw new FeatureError(403, 'CAPABILITY_DENIED', 'ACP Registry installation is unavailable');
    return this.installer;
  }
  private installed({ id, version }: InstallAcpRegistryAgent) {
    const row = this.db
      .prepare<[string, string], { agent_json: string }>(`
      SELECT agent_json FROM external_agents
      WHERE json_extract(agent_json,'$.installation.id') = ?
        AND json_extract(agent_json,'$.installation.version') = ?
      ORDER BY rowid LIMIT 1
    `)
      .get(id, version);
    return row ? ExternalAgent.parse(JSON.parse(row.agent_json)) : null;
  }
  async check(id: string) {
    const stored = this.read(id);
    const old = stored.agent;
    const result: ProbeResult = await invokeAgent(this.probe, old).catch(() => ({
      probeState: 'handshake_failed' as const,
      detectedVersion: null,
    }));
    const version = result.detectedVersion;
    return this.view(
      this.save(stored, {
        ...old,
        ...unchecked,
        probeState: result.probeState,
        imageInput: result.probeState === 'ready' ? (result.imageInput ?? false) : null,
        detectedVersion:
          typeof version === 'string' && /^[\w.+-]{1,64}$/.test(version) ? version : null,
        detectedProtocolVersion:
          result.probeState === 'ready' ? (result.detectedProtocolVersion ?? null) : null,
        authMethods: result.probeState === 'ready' ? (result.authMethods ?? null) : null,
        lastCheckedAt: this.now(),
        diagnostics: result.probeState === 'ready' ? null : result.probeState.replaceAll('_', ' '),
      }),
    );
  }
}
