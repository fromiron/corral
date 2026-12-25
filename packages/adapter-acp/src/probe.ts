import { tmpdir } from 'node:os';
import { type AcpEnvironment, mergeAgentEnvironment } from './instance-environment.ts';
import {
  type AcpAgent,
  acceptsImages,
  classify,
  executable,
  type ProbeResult,
  record,
  registerAcpAgent,
} from './provider.ts';
import {
  AcpUnsupportedVersion,
  type AgentConnection,
  launch,
  negotiateAcpAgent,
} from './transport.ts';

export async function probeAcpAgent(
  config: AcpAgent,
  environment?: AcpEnvironment,
  baseEnv?: NodeJS.ProcessEnv,
): Promise<ProbeResult> {
  const agent = registerAcpAgent(config);
  const env = mergeAgentEnvironment(environment, baseEnv);
  const binary = await executable(agent.command, env);
  if (!binary) return { status: 'not_found', access: 'write_denied' };
  let latest: AgentConnection | undefined;
  let result: ProbeResult = { status: 'handshake_failed', access: 'write_denied' };
  try {
    const { initialize, version } = await negotiateAcpAgent(
      () =>
        (latest = launch({
          binary,
          args: agent.args ?? [],
          cwd: tmpdir(),
          env,
        })),
      {
        ...(agent.protocolPreference && { protocolPreference: agent.protocolPreference }),
        timeoutMs: 5000,
      },
    );
    result = classify(agent, initialize);
    if (result.status === 'ready') {
      result.detectedProtocolVersion = version;
      result.imageInput = acceptsImages(initialize);
      const implementation = record(version === 2 ? initialize.info : initialize.agentInfo);
      const versionText = implementation?.version;
      if (typeof versionText === 'string' && /^[\w.+-]{1,64}$/.test(versionText))
        result.detectedVersion = versionText;
      result.authMethods =
        Array.isArray(initialize.authMethods) && initialize.authMethods.length
          ? 'advertised'
          : 'none';
    }
  } catch (error) {
    if (error instanceof AcpUnsupportedVersion)
      result = { status: 'unsupported_version', access: 'write_denied' };
  }
  if (latest) {
    const teardown = await latest.close().catch(() => 'unconfirmed');
    if (
      latest.protocolError ||
      teardown === 'unconfirmed' ||
      (teardown === 'normal' && !latest.cleanExit)
    )
      return { status: 'handshake_failed', access: 'write_denied' };
  }
  return result;
}
