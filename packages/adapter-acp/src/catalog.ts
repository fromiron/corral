import type {
  AcpConfigOption,
  CatalogFailure,
  CatalogWarning,
  ExternalAgentCatalogModel,
} from '@corral/contracts';
import { type AcpAgent, executable, record, registerAcpAgent } from './provider.ts';
import {
  AcpInvalidFrame,
  AcpTimeout,
  connect,
  isolationAvailable,
  type TerminationMode,
} from './transport.ts';

type Message = Record<string, unknown>;

export interface CatalogPeer {
  readonly cwd: string;
  request(method: string, params: object): Promise<Message>;
  barrier(): Promise<boolean>;
  protocolError?(): Error | undefined;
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
  | {
      status: 'failed';
      reason: CatalogFailure;
      agentVersion: string | null;
      warnings: CatalogWarning[];
    };

const MODELS = 200;
const OPTIONS = 16;
const CHOICES = 64;
const UPDATES = 64;
const QUIET_MS = 100;
const SETTLE_MS = 2_000;

const sandboxed: CatalogConnect = ({ binary, args }, onNotification) => {
  let heard = 0;
  const peer = connect(
    binary,
    args,
    async (msg) => peer.send({ id: msg.id, error: { code: -32601, message: 'Catalog only' } }),
    undefined,
    (msg) => {
      heard = performance.now();
      onNotification(msg);
    },
  );
  return {
    cwd: '/tmp/home',
    request: (method, params) => peer.request(method, params, 10_000),
    barrier: () =>
      new Promise<boolean>((resolve, reject) => {
        if (peer.protocolError) return reject(peer.protocolError);
        const start = performance.now();
        const wait = () => {
          if (peer.protocolError) return reject(peer.protocolError);
          const now = performance.now();
          const quiet = now - Math.max(start, heard);
          if (quiet >= QUIET_MS) resolve(true);
          else if (now - start >= SETTLE_MS) resolve(false);
          else setTimeout(wait, QUIET_MS - quiet);
        };
        setTimeout(wait, QUIET_MS);
      }),
    protocolError: () => peer.protocolError,
    close: peer.close,
  };
};

const text = (value: unknown, max = 200) =>
  typeof value === 'string' && value.length > 0 && value.length <= max && !/\p{Cc}/u.test(value)
    ? value
    : null;

const isModel = (option: Pick<AcpConfigOption, 'id' | 'category'>) =>
  option.id === 'model' || option.category === 'model';

function readOptions(value: unknown): AcpConfigOption[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((raw) => {
    const option = record(raw);
    const id = text(option?.id, 100);
    if (!option || !id || option.type !== 'select' || !Array.isArray(option.options)) return [];
    const category = text(option.category, 100);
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
    const selector = isModel({ id, category });
    if (!selector && choices.length > CHOICES) return [];
    return [
      {
        id,
        name: text(option.name) ?? id,
        category,
        currentValue: text(option.currentValue),
        choices: selector ? choices.slice(0, MODELS) : choices,
      },
    ];
  });
}

const others = (options: AcpConfigOption[]) => options.filter((o) => !isModel(o)).slice(0, OPTIONS);

const codeOf = (error: unknown) => (error instanceof Error && 'code' in error ? error.code : null);
const refused = (error: unknown) => Number.isInteger(codeOf(error));
const transportFailure = (error: unknown): CatalogFailure =>
  error instanceof AcpTimeout || error instanceof AcpInvalidFrame
    ? 'handshake_failed'
    : 'connection_lost';

export async function discoverAcpCatalog(
  config: AcpAgent,
  options: { connect?: CatalogConnect | undefined } = {},
): Promise<CatalogDiscovery> {
  const agent = registerAcpAgent(config);
  const binary = await executable(agent.command);
  if (!binary) return { status: 'failed', reason: 'not_found', agentVersion: null, warnings: [] };
  if (!options.connect && !isolationAvailable())
    return { status: 'failed', reason: 'isolation_unavailable', agentVersion: null, warnings: [] };
  let sessionId = '';
  const updates: { sessionId: unknown; configOptions: unknown }[] = [];
  let overflow = false;
  const peer = (options.connect ?? sandboxed)({ binary, args: agent.args ?? [] }, (msg) => {
    const params = record(msg.params);
    const update = record(params?.update);
    if (msg.method === 'session/update' && update?.sessionUpdate === 'config_option_update') {
      if (updates.length < UPDATES)
        updates.push({ sessionId: params?.sessionId, configOptions: update.configOptions });
      else overflow = true;
    }
  });
  let agentVersion: string | null = null;
  const failed = (reason: CatalogFailure, warnings: CatalogWarning[] = []): CatalogDiscovery => ({
    status: 'failed',
    reason,
    agentVersion,
    warnings,
  });
  const settled = async () => {
    const quiet = await peer.barrier();
    const seen = updates
      .splice(0)
      .flatMap((update) => (update.sessionId === sessionId ? [update.configOptions] : []));
    const complete = quiet && !overflow;
    overflow = false;
    return { seen, complete };
  };
  const select = async (
    configId: string,
    value: string,
  ): Promise<{ state: AcpConfigOption[] | null; complete: boolean } | { lost: CatalogFailure }> => {
    updates.length = 0;
    overflow = false;
    let reply: Message;
    try {
      reply = await peer.request('session/set_config_option', { sessionId, configId, value });
    } catch (error) {
      if (refused(error)) return { state: null, complete: true };
      return { lost: transportFailure(error) };
    }
    const replied = readOptions(reply.configOptions);
    const protocolError = peer.protocolError?.();
    if (protocolError) return { lost: transportFailure(protocolError) };
    if (replied.find(isModel)?.currentValue !== value) return { state: null, complete: true };
    let settledResult: { seen: unknown[]; complete: boolean };
    try {
      settledResult = await settled();
    } catch (error) {
      return { lost: transportFailure(error) };
    }
    const { seen, complete } = settledResult;
    const later = seen
      .map(readOptions)
      .filter((state) => state.find(isModel)?.currentValue === value);
    return { state: later.at(-1) ?? replied, complete };
  };
  const discover = async (): Promise<CatalogDiscovery> => {
    let init: Message;
    try {
      init = await peer.request('initialize', {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false } },
      });
    } catch (error) {
      return failed(refused(error) ? 'handshake_failed' : transportFailure(error));
    }
    const version = record(init.agentInfo)?.version;
    agentVersion = typeof version === 'string' && /^[\w.+-]{1,64}$/.test(version) ? version : null;
    if (peer.protocolError?.()) return failed(transportFailure(peer.protocolError()));
    if (init.protocolVersion !== 1)
      return failed(
        Number.isSafeInteger(init.protocolVersion) ? 'unsupported_version' : 'handshake_failed',
      );
    let session: Message;
    try {
      session = await peer.request('session/new', { cwd: peer.cwd, mcpServers: [] });
    } catch (error) {
      return failed(
        !refused(error)
          ? transportFailure(error)
          : codeOf(error) === -32000
            ? 'auth_required'
            : 'session_refused',
      );
    }
    if (peer.protocolError?.()) return failed(transportFailure(peer.protocolError()));
    if (typeof session.sessionId !== 'string' || !session.sessionId)
      return failed('session_refused');
    sessionId = session.sessionId;
    let opened: { seen: unknown[]; complete: boolean };
    try {
      const protocolError = peer.protocolError?.();
      if (protocolError) throw protocolError;
      opened = await settled();
    } catch (error) {
      return failed(transportFailure(error));
    }
    const initial = readOptions(opened.seen.at(-1) ?? session.configOptions);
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
        warnings: opened.complete ? [] : [{ code: 'options_incomplete', modelId: null }],
      };
    const warnings: CatalogWarning[] = [];
    const models: ExternalAgentCatalogModel[] = [];
    let switched = false;
    let lost: CatalogFailure | null = null;
    for (const choice of modelOption.choices) {
      if (choice.value === current) {
        models.push({ modelId: choice.value, name: choice.name, options: others(initial) });
        if (!opened.complete) warnings.push({ code: 'options_incomplete', modelId: current });
        continue;
      }
      switched = true;
      const seen = await select(modelOption.id, choice.value);
      if ('lost' in seen) {
        lost = seen.lost;
        break;
      }
      if (!seen.state) warnings.push({ code: 'option_probe_failed', modelId: choice.value });
      else if (!seen.complete) warnings.push({ code: 'options_incomplete', modelId: choice.value });
      models.push({
        modelId: choice.value,
        name: choice.name,
        options: seen.state && others(seen.state),
      });
    }
    const restored = switched ? await select(modelOption.id, current) : null;
    const restoreFailed: CatalogWarning[] =
      restored && !('state' in restored && restored.state)
        ? [{ code: 'restore_failed', modelId: current }]
        : [];
    const failure = lost ?? (restored && 'lost' in restored ? restored.lost : null);
    if (failure) return failed(failure, restoreFailed);
    warnings.push(...restoreFailed);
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
  const teardown = await peer.close().catch((): TerminationMode => 'unconfirmed');
  const postCloseError = peer.protocolError?.();
  const finalResult = postCloseError
    ? failed(
        transportFailure(postCloseError),
        result.warnings.filter((warning) => warning.code === 'restore_failed'),
      )
    : result;
  if (teardown === 'unconfirmed')
    finalResult.warnings.push({ code: 'teardown_unconfirmed', modelId: null });
  return finalResult;
}
