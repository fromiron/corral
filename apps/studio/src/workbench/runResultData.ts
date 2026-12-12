import { useServices } from '../services.tsx';
import { checksOpen, checkTurns, useCheckTurn } from './backgroundChecks.ts';
import { serverResult, useWorkspaceReading } from './workspaceReading.ts';

export function useRunResultBundle(
  sessionId: string | null,
  runId: string,
  revision: string | number = 0,
) {
  const { workspaces } = useServices();
  const checks = JSON.stringify([sessionId, runId]);
  const turn = useCheckTurn(checks);
  return useWorkspaceReading(
    ['result-bundle', sessionId ?? '', runId],
    `${revision}:${turn}`,
    () =>
      sessionId
        ? serverResult(workspaces?.runResultBundle?.(sessionId, runId)).then((bundle) => {
            checkTurns.note(checks, checksOpen(bundle));
            return bundle;
          })
        : Promise.resolve(null),
  );
}

export function useWholeCopyPlan(
  sessionId: string,
  runId: string | undefined,
  revision: string | number = 0,
) {
  const { workspaces } = useServices();
  return useWorkspaceReading(['integration-plan', sessionId, runId ?? ''], revision, () =>
    serverResult(workspaces?.wholeCopyPlan?.(sessionId, runId)),
  );
}

export function useRunIntegration(
  sessionId: string,
  operationId: string,
  revision: string | number = 0,
) {
  const { workspaces } = useServices();
  return useWorkspaceReading(
    ['integration', sessionId, operationId],
    revision,
    () => serverResult(workspaces?.runIntegration?.(sessionId, operationId)),
    (receipt) => receipt.state === 'applying',
  );
}

export function useRunIntegrationRevert(
  sessionId: string,
  operationId: string,
  asked: boolean,
  revision: string | number = 0,
) {
  const { workspaces } = useServices();
  return useWorkspaceReading(
    ['integration-revert', sessionId, operationId, asked ? 'asked' : ''],
    revision,
    () =>
      asked
        ? serverResult(workspaces?.runIntegrationRevert?.(sessionId, operationId))
        : Promise.resolve(null),
    (receipt) => receipt?.state === 'reverting',
  );
}

export function useSessionIntegrations(sessionId: string, revision: string | number = 0) {
  const { workspaces } = useServices();
  return useWorkspaceReading(['session-integrations', sessionId], revision, () =>
    serverResult(workspaces?.integrations(sessionId)),
  );
}
