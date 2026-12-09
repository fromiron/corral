import { ApiError } from '@corral/client';
import {
  canonicalJson,
  type GitCommitMessageProposalRequest,
  type GitStatus,
} from '@corral/contracts';
import { useCallback, useRef, useState } from 'react';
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

export function useStagedCommitMessage(sessionId: string) {
  const propose = useCommitMessageProposal(sessionId);
  const [state, setState] = useState<'idle' | 'writing' | 'failed'>('idle');
  const active = useRef<{
    request: GitCommitMessageProposalRequest;
    controller: AbortController;
  } | null>(null);
  const cancel = useCallback(() => {
    active.current?.controller.abort();
    active.current = null;
    setState('idle');
  }, []);
  const observe = useCallback(
    (status: GitStatus) => {
      const request = active.current?.request;
      if (!request) return true;
      const { kind, ...target } = status.target;
      if (
        kind === 'session' &&
        canonicalJson(target) === canonicalJson(request.target) &&
        status.head.oid === request.expect.head &&
        status.indexHash === request.expect.indexHash
      )
        return true;
      cancel();
      return false;
    },
    [cancel],
  );
  const generate = async (request: GitCommitMessageProposalRequest) => {
    if (active.current) return;
    const controller = new AbortController();
    active.current = { request, controller };
    setState('writing');
    try {
      const answer = await propose(request, controller.signal);
      if (controller.signal.aborted) return;
      if (
        answer.operationId !== request.operationId ||
        canonicalJson(answer.target) !== canonicalJson(request.target) ||
        canonicalJson(answer.expect) !== canonicalJson(request.expect)
      ) {
        throw new ApiError(409, 'REVISION_CONFLICT', 'REVISION_CONFLICT');
      }
      setState('idle');
      return answer.message;
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof ApiError && error.code === 'REVISION_CONFLICT') {
        setState('idle');
        throw error;
      }
      setState('failed');
    } finally {
      if (active.current?.controller === controller) active.current = null;
    }
  };
  return { state, cancel, observe, generate };
}
