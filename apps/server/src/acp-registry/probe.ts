import { probeAcpAgent } from '@corral/adapter-acp';
import type { ExternalAgent } from '@corral/contracts';

export type ProbeResult = {
  probeState: Exclude<ExternalAgent['probeState'], 'not_checked'>;
  detectedVersion?: string | null;
  accessLevel?: ExternalAgent['accessLevel'];
  authMethods?: ExternalAgent['authMethods'];
};
export type AgentProber = (
  command: readonly string[],
  check: ExternalAgent['writeCheckPassed'],
) => Promise<ProbeResult>;

export const probeAgent: AgentProber = async ([command, ...args], check) => {
  if (!command) return { probeState: 'not_found', accessLevel: 'write_denied' };
  const result = await probeAcpAgent({
    id: 'probe',
    command,
    args,
    ...(check && { writeCheckPassed: check }),
  });
  return {
    probeState: result.status,
    accessLevel: result.access,
    detectedVersion: result.detectedVersion ?? null,
    authMethods: result.authMethods ?? null,
  };
};
