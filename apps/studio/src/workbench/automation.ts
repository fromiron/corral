import { ApiError, type ProjectAutomationApi } from '@corral/client';
import type { ExternalAgent, ExternalAgentList, SharedConfigStatus } from '@corral/contracts';
import type { TrustState } from '@corral/react/components';
import { useServices } from '../services.tsx';
import { type Read, useReading } from './reading.ts';
import { useSharedConfigVersion } from './workspaceEvents.ts';

export type ProjectAutomationClient = Pick<
  ProjectAutomationApi,
  | 'sharedConfig'
  | 'trustSharedConfig'
  | 'revokeSharedConfig'
  | 'sharedScenarioLaunch'
  | 'setSharedScenarioTrust'
  | 'harnessProposals'
  | 'createHarnessProposal'
  | 'editHarnessProposal'
  | 'applyHarnessProposal'
  | 'dismissHarnessProposal'
  | 'regressionEvals'
  | 'createRegressionEval'
  | 'externalAgents'
  | 'registerExternalAgent'
  | 'updateExternalAgent'
  | 'removeExternalAgent'
  | 'checkExternalAgent'
  | 'discoverExternalAgentCatalog'
  | 'prImages'
  | 'savePrImages'
  | 'checkPrImages'
  | 'createPrReviewSession'
  | 'refreshPrReviewSession'
  | 'listProjectPullRequests'
  | 'reviewSharedConfig'
  | 'trustReviewSharedConfig'
>;

export const shortHash = (hash: string | null | undefined) => (hash ? hash.slice(0, 7) : '');

export const conflictCode = (failure: unknown) =>
  failure instanceof ApiError && failure.status === 409 ? failure.code : null;

export const failureText = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure);

export function useSharedConfig(projectId: string, version: string): Read<SharedConfigStatus> {
  const { automation } = useServices();
  const saved = useSharedConfigVersion();
  return useReading(`shared-config:${projectId}`, `${version}:${saved}`, () =>
    automation ? automation.sharedConfig(projectId) : Promise.resolve(ABSENT),
  );
}

export function useExternalAgents(version = ''): Read<ExternalAgentList> {
  const { automation } = useServices();
  return useReading('external-agents', version, () =>
    automation ? automation.externalAgents() : Promise.resolve({ agents: [], presets: [] }),
  );
}

export type RunnerCause = 'notChecked' | 'notFound' | 'handshake' | 'version' | 'isolation';

export function runnerCause(agent: Pick<ExternalAgent, 'probeState'>): RunnerCause | null {
  switch (agent.probeState) {
    case 'ready':
      return null;
    case 'not_checked':
      return 'notChecked';
    case 'not_found':
      return 'notFound';
    case 'handshake_failed':
      return 'handshake';
    case 'unsupported_version':
      return 'version';
    case 'isolation_unavailable':
      return 'isolation';
  }
}

export const ABSENT: SharedConfigStatus = {
  state: 'absent',
  diskHash: null,
  versionHash: null,
  trustedHash: null,
  items: [],
  trustedItems: [],
  commands: [],
  notLoaded: [],
  invalid: [],
  diffAgainstTrusted: { added: [], modified: [], removed: [] },
};

export function trustOf(status: SharedConfigStatus): TrustState | null {
  switch (status.state) {
    case 'absent':
      return null;
    case 'trusted':
      return { state: 'trusted', hash: status.trustedHash ?? status.diskHash ?? '' };
    case 'untrusted':
      return { state: 'untrusted' };
    case 'changed':
      return { state: 'changed' };
    case 'unreadable':
      return { state: 'unreadable' };
  }
}
