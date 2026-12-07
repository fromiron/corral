import {
  type AcpAgent,
  classify,
  executable,
  type ProbeResult,
  record,
  registerAcpAgent,
} from './provider.ts';
import { connect, initialize, isolationAvailable } from './transport.ts';

export async function probeAcpAgent(config: AcpAgent): Promise<ProbeResult> {
  const agent = registerAcpAgent(config);
  const binary = await executable(agent.command);
  if (!binary) return { status: 'not_found', access: 'write_denied' };
  if (!isolationAvailable()) return { status: 'isolation_unavailable', access: 'write_denied' };
  const peer = connect(binary, agent.args ?? [], async (msg) => {
    peer.send({ id: msg.id, error: { code: -32601, message: 'Probe only' } });
  });
  let result: ProbeResult = { status: 'handshake_failed', access: 'write_denied' };
  try {
    const init = await initialize(peer);
    result = classify(agent, init);
    const version = record(init.agentInfo)?.version;
    if (result.status === 'ready' && typeof version === 'string' && /^[\w.+-]{1,64}$/.test(version))
      result.detectedVersion = version;
    if (result.status === 'ready')
      result.authMethods =
        Array.isArray(init.authMethods) && init.authMethods.length ? 'advertised' : 'none';
  } catch {}
  if ((await peer.close()) !== 'normal' || !peer.cleanExit)
    return { status: 'handshake_failed', access: 'write_denied' };
  return result;
}
