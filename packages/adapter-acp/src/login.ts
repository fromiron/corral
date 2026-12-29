import type { ChildProcess } from 'node:child_process';
import { tmpdir } from 'node:os';
import { unknownRecord } from './client-policy.ts';
import { type AcpEnvironment, mergeAgentEnvironment } from './instance-environment.ts';
import { type AcpAgent, executable, registerAcpAgent } from './provider.ts';
import { AcpRefusal, type AgentConnection, launch, negotiateAcpAgent } from './transport.ts';

export interface AcpLoginOptions {
  readonly environment?: AcpEnvironment | undefined;
  readonly baseEnv?: NodeJS.ProcessEnv | undefined;
  readonly killGroup?: ((child: ChildProcess) => void) | undefined;
  readonly startupTimeoutMs?: number | undefined;
  readonly limitMs?: number | undefined;
  readonly signal?: AbortSignal | undefined;
}

export type AcpLogin =
  | { readonly status: 'not_found' | 'handshake_failed' | 'no_method' }
  | {
      readonly status: 'started';
      readonly url: string | null;
      readonly finished: Promise<boolean>;
      cancel(): Promise<void>;
    };

const LOGIN_LIMIT_MS = 10 * 60_000;

export async function loginAcpAgent(
  config: AcpAgent,
  options: AcpLoginOptions = {},
): Promise<AcpLogin> {
  const agent = registerAcpAgent(config);
  const env = mergeAgentEnvironment(options.environment, options.baseEnv);
  const binary = await executable(agent.command, env);
  if (!binary) return { status: 'not_found' };
  let announce: (url: string | null) => void = () => {};
  const announced = new Promise<string | null>((resolve) => {
    announce = resolve;
  });
  let latest: AgentConnection | undefined;
  let activeLogin: { peer: AgentConnection; version: 1 | 2 } | undefined;
  let connection: Awaited<ReturnType<typeof negotiateAcpAgent<AgentConnection>>>;
  try {
    connection = await negotiateAcpAgent(
      () => {
        options.signal?.throwIfAborted();
        const peer: AgentConnection = launch(
          { binary, args: agent.args ?? [], cwd: tmpdir(), env, killGroup: options.killGroup },
          {
            onRequest: async (method, params) => {
              const request = unknownRecord(params);
              if (method !== 'elicitation/create') throw new AcpRefusal(-32601, 'Method not found');
              if (
                activeLogin?.peer !== peer ||
                request?.mode !== 'url' ||
                typeof request.url !== 'string' ||
                !/^https?:\/\//i.test(request.url) ||
                (activeLogin.version === 2 &&
                  (request.sessionId !== undefined ||
                    request.toolCallId !== undefined ||
                    !peer.hasPendingRequest('auth/login', request.requestId)))
              )
                return { action: 'decline' };
              announce(request.url);
              return { action: 'accept' };
            },
          },
        );
        if (options.signal) {
          const stop = () => void peer.close();
          options.signal.addEventListener('abort', stop, { once: true });
          void peer.closed.then(() => options.signal?.removeEventListener('abort', stop));
        }
        latest = peer;
        return peer;
      },
      {
        ...(agent.protocolPreference && { protocolPreference: agent.protocolPreference }),
        login: true,
        ...(options.startupTimeoutMs === undefined ? {} : { timeoutMs: options.startupTimeoutMs }),
      },
    );
  } catch {
    await latest?.close().catch(() => {});
    return { status: 'handshake_failed' };
  }
  const { peer, version, initialize } = connection;
  const methods = Array.isArray(initialize.authMethods) ? initialize.authMethods : [];
  const methodId = methods.map(unknownRecord).flatMap((entry) => {
    const id = version === 2 ? entry?.methodId : entry?.id;
    const eligible = entry?.type === 'agent' || (version === 1 && entry?.type === undefined);
    return eligible && typeof id === 'string' && id.length ? [id] : [];
  })[0];
  if (!methodId) {
    await peer.close();
    return { status: 'no_method' };
  }
  activeLogin = { peer, version };
  const finished = peer
    .request(
      version === 2 ? 'auth/login' : 'authenticate',
      { methodId },
      options.limitMs ?? LOGIN_LIMIT_MS,
    )
    .then(
      () => true,
      () => false,
    )
    .then(async (ok) => {
      activeLogin = undefined;
      announce(null);
      await peer.close();
      return ok;
    });
  return {
    status: 'started',
    url: await announced,
    finished,
    cancel: async () => {
      await peer.close();
    },
  };
}
