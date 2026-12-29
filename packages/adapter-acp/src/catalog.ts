import { tmpdir } from 'node:os';
import type {
  AcpConfigOption,
  AcpProtocolVersion,
  CatalogFailure,
  CatalogWarning,
  ExternalAgentCatalogModel,
} from '@corral/contracts';
import { isAcpModelOption as isModel } from '@corral/contracts';
import { type AcpEnvironment, mergeAgentEnvironment } from './instance-environment.ts';
import { type AcpAgent, acceptsImages, executable, record, registerAcpAgent } from './provider.ts';
import { CONFIG_UPDATE_QUIET_MS } from './session-config.ts';
import {
  AcpInvalidFrame,
  AcpTimeout,
  AcpUnsupportedVersion,
  launch,
  negotiateAcpAgent,
  type TerminationMode,
} from './transport.ts';

type Message = Record<string, unknown>;

export interface CatalogPeer {
  readonly cwd: string;
  readonly cleanExit?: boolean | undefined;
  request(method: string, params: object, timeout?: number): Promise<Message>;
  barrier(): Promise<boolean>;
  protocolError?(): Error | undefined;
  close(): Promise<TerminationMode>;
}
export type CatalogConnect = (
  agent: { binary: string; args: readonly string[]; env: NodeJS.ProcessEnv },
  onNotification: (message: Message) => void,
) => CatalogPeer;

export type CatalogDiscovery =
  | {
      status: 'reported' | 'unsupported';
      protocolVersion?: AcpProtocolVersion;
      imageInput?: boolean;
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
const SETTLE_MS = 2_000;

const hosted: CatalogConnect = ({ binary, args, env }, onNotification) => {
  let heard = 0;
  let failure: Error | undefined;
  const cwd = tmpdir();
  const peer = launch(
    { binary, args, cwd, env },
    {
      onNotification: (method, params) => {
        heard = performance.now();
        onNotification({ method, params });
      },
    },
  );
  const broken = () => failure ?? peer.protocolError;
  return {
    cwd,
    request: (method, params, timeout = 10_000) =>
      peer.request(method, params, timeout).catch((error: unknown) => {
        if (method !== 'session/close' && error instanceof AcpTimeout) failure ??= error;
        throw error;
      }),
    barrier: () =>
      new Promise<boolean>((resolve, reject) => {
        const lost = broken();
        if (lost) return reject(lost);
        const start = performance.now();
        const wait = () => {
          const lost = broken();
          if (lost) return reject(lost);
          const now = performance.now();
          const quiet = now - Math.max(start, heard);
          if (quiet >= CONFIG_UPDATE_QUIET_MS) resolve(true);
          else if (now - start >= SETTLE_MS) resolve(false);
          else setTimeout(wait, CONFIG_UPDATE_QUIET_MS - quiet);
        };
        setTimeout(wait, CONFIG_UPDATE_QUIET_MS);
      }),
    get cleanExit() {
      return peer.cleanExit;
    },
    protocolError: broken,
    close: peer.close,
  };
};

const text = (value: unknown, max = 200) =>
  typeof value === 'string' && value.length > 0 && value.length <= max && !/\p{Cc}/u.test(value)
    ? value
    : null;

function readOptions(value: unknown, version: AcpProtocolVersion): AcpConfigOption[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((raw) => {
    const option = record(raw);
    const id = text(version === 2 ? option?.configId : option?.id, 100);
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
  options: {
    connect?: CatalogConnect | undefined;
    environment?: AcpEnvironment | undefined;
    baseEnv?: NodeJS.ProcessEnv | undefined;
  } = {},
): Promise<CatalogDiscovery> {
  const agent = registerAcpAgent(config);
  const env = mergeAgentEnvironment(options.environment, options.baseEnv);
  const binary = await executable(agent.command, env);
  if (!binary) return { status: 'failed', reason: 'not_found', agentVersion: null, warnings: [] };
  let sessionId = '';
  const updates: { sessionId: unknown; configOptions: unknown }[] = [];
  let overflow = false;
  let latest: { peer: CatalogPeer; close(): Promise<TerminationMode> } | undefined;
  let activeV2Session: CatalogPeer | undefined;
  let agentVersion: string | null = null;
  const connect = () => {
    const peer = (options.connect ?? hosted)({ binary, args: agent.args ?? [], env }, (msg) => {
      const params = record(msg.params);
      const update = record(params?.update);
      if (msg.method === 'session/update' && update?.sessionUpdate === 'config_option_update') {
        if (updates.length < UPDATES)
          updates.push({ sessionId: params?.sessionId, configOptions: update.configOptions });
        else overflow = true;
      }
    });
    let closing: Promise<TerminationMode> | undefined;
    const close = () =>
      (closing ??= Promise.resolve()
        .then(() => peer.close())
        .catch(() => 'unconfirmed' as const));
    latest = { peer, close };
    return {
      peer,
      close,
      async request(method: string, params: Message, timeout?: number) {
        const reply = await peer.request(method, params, timeout);
        if (method === 'initialize') {
          const implementation = record(reply.protocolVersion === 2 ? reply.info : reply.agentInfo);
          const versionText = implementation?.version;
          agentVersion =
            typeof versionText === 'string' && /^[\w.+-]{1,64}$/.test(versionText)
              ? versionText
              : null;
        }
        return reply;
      },
      get cleanExit() {
        return peer.cleanExit;
      },
      get protocolError() {
        return peer.protocolError?.();
      },
    };
  };
  const failed = (reason: CatalogFailure, warnings: CatalogWarning[] = []): CatalogDiscovery => ({
    status: 'failed',
    reason,
    agentVersion,
    warnings,
  });
  const settled = async (peer: CatalogPeer) => {
    const quiet = await peer.barrier();
    const seen = updates
      .splice(0)
      .flatMap((update) => (update.sessionId === sessionId ? [update.configOptions] : []));
    const complete = quiet && !overflow;
    overflow = false;
    return { seen, complete };
  };
  const select = async (
    peer: CatalogPeer,
    version: AcpProtocolVersion,
    configId: string,
    value: string,
  ): Promise<{ state: AcpConfigOption[] | null; complete: boolean } | { lost: CatalogFailure }> => {
    updates.length = 0;
    overflow = false;
    let reply: Message;
    try {
      reply = await peer.request('session/set_config_option', {
        sessionId,
        configId,
        value,
        ...(version === 2 ? { type: 'id' } : {}),
      });
    } catch (error) {
      if (refused(error)) return { state: null, complete: true };
      return { lost: transportFailure(error) };
    }
    const replied = readOptions(reply.configOptions, version);
    const protocolError = peer.protocolError?.();
    if (protocolError) return { lost: transportFailure(protocolError) };
    let settledResult: { seen: unknown[]; complete: boolean };
    try {
      settledResult = await settled(peer);
    } catch (error) {
      return { lost: transportFailure(error) };
    }
    const { seen, complete } = settledResult;
    const state = seen.length ? readOptions(seen.at(-1), version) : replied;
    const model = state.find(isModel);
    return {
      state: model?.id === configId && model.currentValue === value ? state : null,
      complete,
    };
  };
  const discover = async (): Promise<CatalogDiscovery> => {
    let connection: Awaited<ReturnType<typeof negotiateAcpAgent<ReturnType<typeof connect>>>>;
    try {
      connection = await negotiateAcpAgent(connect, {
        form: false,
        ...(agent.protocolPreference && { protocolPreference: agent.protocolPreference }),
        timeoutMs: 10_000,
      });
    } catch (error) {
      return failed(
        error instanceof AcpUnsupportedVersion
          ? 'unsupported_version'
          : refused(error)
            ? 'handshake_failed'
            : transportFailure(error),
      );
    }
    const {
      version,
      initialize,
      peer: { peer },
    } = connection;
    if (peer.protocolError?.()) return failed(transportFailure(peer.protocolError()));
    if (version === 2 && !record(record(initialize.capabilities)?.session))
      return failed('session_refused');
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
    if (version === 2) activeV2Session = peer;
    let opened: { seen: unknown[]; complete: boolean };
    try {
      const protocolError = peer.protocolError?.();
      if (protocolError) throw protocolError;
      opened = await settled(peer);
    } catch (error) {
      return failed(transportFailure(error));
    }
    const initial = readOptions(opened.seen.at(-1) ?? session.configOptions, version);
    const modelOption = initial.find(isModel);
    const current = modelOption?.currentValue ?? null;
    if (!modelOption || !current)
      return {
        status: 'unsupported',
        protocolVersion: version,
        imageInput: acceptsImages(initialize),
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
      const seen = await select(peer, version, modelOption.id, choice.value);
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
    const restored = switched ? await select(peer, version, modelOption.id, current) : null;
    const restoreFailed: CatalogWarning[] =
      restored && !('state' in restored && restored.state)
        ? [{ code: 'restore_failed', modelId: current }]
        : [];
    const failure = lost ?? (restored && 'lost' in restored ? restored.lost : null);
    if (failure) return failed(failure, restoreFailed);
    warnings.push(...restoreFailed);
    return {
      status: 'reported',
      protocolVersion: version,
      imageInput: acceptsImages(initialize),
      agentVersion,
      modelConfigId: modelOption.id,
      defaultModelId: current,
      models,
      options: [],
      warnings,
    };
  };
  const result = await discover().catch(() => failed('handshake_failed'));
  if (activeV2Session && !activeV2Session.protocolError?.())
    await activeV2Session.request('session/close', { sessionId }, 2000).catch(() => {});
  const teardown = await latest?.close();
  const postCloseError = latest?.peer.protocolError?.();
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
