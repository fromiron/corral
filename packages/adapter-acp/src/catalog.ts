import type {
  AcpConfigOption,
  CatalogFailure,
  CatalogWarning,
  ExternalAgentCatalogModel,
} from '@corral/contracts';
import { type AcpAgent, executable, record, registerAcpAgent } from './provider.ts';
import { connect, isolationAvailable, type TerminationMode } from './transport.ts';

type Message = Record<string, unknown>;

export interface CatalogPeer {
  readonly cwd: string;
  request(method: string, params: object): Promise<Message>;
  barrier(): Promise<void>;
  close(): Promise<TerminationMode>;
}
export type CatalogConnect = (
  agent: { binary: string; args: readonly string[] },
  onNotification: (message: Message) => void,
) => CatalogPeer;

export type CatalogDiscovery =
  | {
      status: 'reported' | 'unsupported';
      agentVersion: string | null;
      modelConfigId: string | null;
      defaultModelId: string | null;
      models: ExternalAgentCatalogModel[];
      options: AcpConfigOption[];
      warnings: CatalogWarning[];
    }
  | { status: 'failed'; reason: CatalogFailure; agentVersion: string | null };

const MODELS = 200;
const OPTIONS = 16;
const CHOICES = 64;

const sandboxed: CatalogConnect = ({ binary, args }, onNotification) => {
  const peer = connect(
    binary,
    args,
    async (msg) => peer.send({ id: msg.id, error: { code: -32601, message: 'Catalog only' } }),
    undefined,
    onNotification,
  );
  return {
    cwd: '/tmp/home',
    request: (method, params) => peer.request(method, params, 10_000),
    barrier: () => new Promise((resolve) => setImmediate(() => setImmediate(resolve))),
    close: peer.close,
  };
};

const text = (value: unknown, max = 200) =>
  typeof value === 'string' && value.length > 0 && value.length <= max && !/\p{Cc}/u.test(value)
    ? value
    : null;

function readOptions(value: unknown): AcpConfigOption[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((raw) => {
    const option = record(raw);
    const id = text(option?.id, 100);
    if (!option || !id || option.type !== 'select' || !Array.isArray(option.options)) return [];
    const choices = option.options
      .flatMap((entry) => {
        const group = record(entry);
        return Array.isArray(group?.options) ? group.options : [entry];
      })
      .flatMap((entry) => {
        const choice = record(entry);
        const value = text(choice?.value);
        return value ? [{ value, name: text(choice?.name) ?? value }] : [];
      });
    if (choices.length > CHOICES) return [];
    return [
      {
        id,
        name: text(option.name) ?? id,
        category: text(option.category, 100),
        currentValue: text(option.currentValue),
        choices,
      },
    ];
  });
}

const isModel = (option: AcpConfigOption) => option.id === 'model' || option.category === 'model';
const others = (options: AcpConfigOption[]) => options.filter((o) => !isModel(o)).slice(0, OPTIONS);

const failureOf = (error: unknown): CatalogFailure => {
  const code = record(error)?.code;
  if (typeof code !== 'number') return 'handshake_failed';
  return code === -32000 ? 'auth_required' : 'session_refused';
};

export async function discoverAcpCatalog(
  config: AcpAgent,
  options: { connect?: CatalogConnect | undefined } = {},
): Promise<CatalogDiscovery> {
  const agent = registerAcpAgent(config);
  const binary = await executable(agent.command);
  if (!binary) return { status: 'failed', reason: 'not_found', agentVersion: null };
  if (!options.connect && !isolationAvailable())
    return { status: 'failed', reason: 'isolation_unavailable', agentVersion: null };
  let sessionId = '';
  const updates: unknown[] = [];
  const peer = (options.connect ?? sandboxed)({ binary, args: agent.args ?? [] }, (msg) => {
    const params = record(msg.params);
    const update = record(params?.update);
    if (
      msg.method === 'session/update' &&
      params?.sessionId === sessionId &&
      update?.sessionUpdate === 'config_option_update'
    )
      updates.push(update.configOptions);
  });
  let agentVersion: string | null = null;
  const failed = (reason: CatalogFailure) => ({ status: 'failed' as const, reason, agentVersion });
  const select = async (configId: string, value: string) => {
    const from = updates.length;
    const reply = await peer.request('session/set_config_option', { sessionId, configId, value });
    await peer.barrier();
    return (
      [reply.configOptions, ...updates.slice(from)]
        .map(readOptions)
        .filter((state) => state.find(isModel)?.currentValue === value)
        .at(-1) ?? null
    );
  };
  const discover = async (): Promise<CatalogDiscovery> => {
    let init: Message;
    try {
      init = await peer.request('initialize', {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false } },
      });
    } catch {
      return failed('handshake_failed');
    }
    const version = record(init.agentInfo)?.version;
    agentVersion = typeof version === 'string' && /^[\w.+-]{1,64}$/.test(version) ? version : null;
    if (init.protocolVersion !== 1)
      return failed(
        Number.isSafeInteger(init.protocolVersion) ? 'unsupported_version' : 'handshake_failed',
      );
    let session: Message;
    try {
      session = await peer.request('session/new', { cwd: peer.cwd, mcpServers: [] });
    } catch (error) {
      return failed(failureOf(error));
    }
    if (typeof session.sessionId !== 'string' || !session.sessionId)
      return failed('session_refused');
    sessionId = session.sessionId;
    await peer.barrier();
    const initial = readOptions(updates.at(-1) ?? session.configOptions);
    const modelOption = initial.find(isModel);
    const current = modelOption?.currentValue ?? null;
    if (!modelOption || !current)
      return {
        status: 'unsupported',
        agentVersion,
        modelConfigId: null,
        defaultModelId: null,
        models: [],
        options: others(initial),
        warnings: [],
      };
    const warnings: CatalogWarning[] = [];
    const models: ExternalAgentCatalogModel[] = [];
    for (const choice of modelOption.choices.slice(0, MODELS)) {
      if (choice.value === current) {
        models.push({ modelId: choice.value, name: choice.name, options: others(initial) });
        continue;
      }
      const seen = await select(modelOption.id, choice.value).catch(() => null);
      if (!seen) warnings.push({ code: 'option_probe_failed', modelId: choice.value });
      models.push({ modelId: choice.value, name: choice.name, options: seen && others(seen) });
    }
    if (models.length > 1 && !(await select(modelOption.id, current).catch(() => null)))
      warnings.push({ code: 'restore_failed', modelId: current });
    return {
      status: 'reported',
      agentVersion,
      modelConfigId: modelOption.id,
      defaultModelId: current,
      models,
      options: [],
      warnings,
    };
  };
  const result = await discover().catch(() => failed('handshake_failed'));
  if ((await peer.close()) === 'unconfirmed' && result.status !== 'failed')
    result.warnings.push({ code: 'teardown_unconfirmed', modelId: null });
  return result;
}
