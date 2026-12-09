import type { GitCommitMessageProposalRequest } from '@corral/contracts';
import { useCallback } from 'react';
import { useServices } from '../services.tsx';
import { serverResult } from './workspaceReading.ts';

export function useCommitMessageProposal(sessionId: string) {
  const { workspaces } = useServices();
  return useCallback(
    (request: GitCommitMessageProposalRequest, signal?: AbortSignal) =>
      serverResult(workspaces?.proposeCommitMessage?.(sessionId, request, signal)),
    [sessionId, workspaces],
  );
}
