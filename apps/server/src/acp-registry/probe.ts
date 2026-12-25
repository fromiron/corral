import { probeAcpAgent } from '@corral/adapter-acp';
import type { AcpProtocolPreference, ExternalAgent } from '@corral/contracts';

export type ProbeResult = {
  probeState: Exclude<ExternalAgent['probeState'], 'not_checked'>;
  detectedVersion?: string | null;
  detectedProtocolVersion?: ExternalAgent['detectedProtocolVersion'];
  authMethods?: ExternalAgent['authMethods'];
  imageInput?: boolean;
};
export type AgentProber = (
  command: readonly string[],
  environment?: ExternalAgent['environment'],
  protocolPreference?: AcpProtocolPreference,
) => Promise<ProbeResult>;

export const probeAgent: AgentProber = async (
  [command, ...args],
  environment,
  protocolPreference,
) => {
  if (!command) return { probeState: 'not_found' };
  const result = await probeAcpAgent(
    { id: 'probe', command, args, protocolPreference },
    environment,
  );
  return {
    probeState: result.status,
    detectedVersion: result.detectedVersion ?? null,
    detectedProtocolVersion: result.detectedProtocolVersion ?? null,
    authMethods: result.authMethods ?? null,
    imageInput: result.imageInput === true,
  };
};
