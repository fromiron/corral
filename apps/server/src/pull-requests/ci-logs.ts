import { type CoordinatorDeps, ToolRefusal } from '@corral/core';
import { WorkspaceError } from '../files/service.ts';
import type { PullRequestDetails } from './detail.ts';
import { PrReadError } from './review-sessions.ts';

const UNREADABLE = {
  gh_missing: 'The GitHub CLI is not installed on this computer.',
  gh_signed_out: 'The GitHub CLI is not signed in on this computer.',
  read_failed: 'GitHub could not be read. Try again later.',
};

export function ciLogReader(deps: {
  watched(sessionId: string): { number: number; repo: string } | null;
  details(): PullRequestDetails;
}): NonNullable<CoordinatorDeps['ciLogs']> {
  return async (sessionId, request, cancellation, authorize) => {
    const target = deps.watched(sessionId);
    if (!target)
      throw new ToolRefusal('CAPABILITY_DENIED', 'This session has no open pull request.');
    const controller = new AbortController();
    const off = cancellation.onCancel(() => controller.abort());
    try {
      return await deps.details().ciLogs(sessionId, target, request, controller.signal, authorize);
    } catch (error) {
      if (cancellation.aborted) throw new ToolRefusal('TARGET_TERMINAL', 'check log read stopped');
      if (error instanceof WorkspaceError) throw new ToolRefusal(error.code, error.message);
      if (error instanceof PrReadError)
        throw new ToolRefusal('CAPABILITY_DENIED', UNREADABLE[error.kind]);
      throw error;
    } finally {
      off();
    }
  };
}
