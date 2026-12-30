import { ApiError, type ProjectAutomationApi } from '@corral/client';
import type { ExternalAgentList, SharedConfigStatus } from '@corral/contracts';
import type { TrustState } from '@corral/react/components';
import { useServices } from '../services.tsx';
import { type Read, useReading } from './reading.ts';
import { useExternalAgentsVersion, useSharedConfigVersion } from './workspaceEvents.ts';

export type ProjectAutomationClient = Pick<
  ProjectAutomationApi,
  | 'projectInstructions'
  | 'previewProjectInstructions'
  | 'trustProjectInstructions'
  | 'revokeProjectInstructions'
  | 'sharedConfig'
  | 'trustSharedConfig'
  | 'revokeSharedConfig'
  | 'sharedScenarioLaunch'
  | 'setSharedScenarioTrust'
  | 'listExperienceCandidates'
  | 'dismissExperienceCandidate'
  | 'restoreExperienceCandidate'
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
  | 'configureExternalAgent'
  | 'externalAgentRegistry'
  | 'installExternalAgent'
  | 'removeExternalAgent'
  | 'checkExternalAgent'
  | 'loginExternalAgent'
  | 'discoverExternalAgentCatalog'
  | 'prBody'
  | 'savePrBody'
  | 'prImages'
  | 'savePrImages'
  | 'checkPrImages'
  | 'createPrReviewSession'
  | 'refreshPrReviewSession'
  | 'listProjectPullRequests'
  | 'githubWork'
  | 'githubItem'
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

export function useExternalAgents(includePath = false): Read<ExternalAgentList> {
  const { automation } = useServices();
  const saved = useExternalAgentsVersion();
  return useReading('external-agents', `${saved}:${includePath}`, () =>
    automation
      ? automation.externalAgents(includePath)
      : Promise.resolve({ agents: [], presets: [] }),
  );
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
