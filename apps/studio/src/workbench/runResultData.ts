import { useCallback, useState, useSyncExternalStore } from 'react';
import { type StudioServices, useServices } from '../services.tsx';
import { capturePending, checksOpen, checkTurns, useCheckTurn } from './backgroundChecks.ts';
import { briefMissedCheck } from './briefReading.ts';
import { readSessionReviewAgain, useSessionReviewVersion } from './workspaceEvents.ts';
import { serverResult, useWorkspaceReading } from './workspaceReading.ts';

function readReviewBundle(
  client: StudioServices['workspaces'],
  sessionId: string,
  runId: string,
  key: string,
) {
  return serverResult(client?.runResultBundle?.(sessionId, runId)).then((bundle) => {
    const transition = checkTurns.note(
      key,
      checksOpen(bundle),
      capturePending(bundle?.autoCapture),
    );
    if (
      client &&
      (transition === 'settled' ||
        (transition === 'first' && bundle && briefMissedCheck(client, bundle)))
    )
      readSessionReviewAgain(client, sessionId, 'brief');
    return bundle;
  });
}

export function useReviewSettlement(
  sessionId: string,
  runId: string | undefined,
  capturing = false,
) {
  const { workspaces, workspaceId } = useServices();
  const key = JSON.stringify([workspaceId, sessionId, runId]);
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!workspaces) return () => {};
      if (!runId || !workspaces.runResultBundle) {
        return capturing
          ? checkTurns.watch(
              key,
              listener,
              async () => readSessionReviewAgain(workspaces, sessionId, 'brief'),
              { capturing, immediate: false },
            )
          : () => {};
      }
      return checkTurns.watch(
        key,
        listener,
        () => readReviewBundle(workspaces, sessionId, runId, key),
        { capturing },
      );
    },
    [workspaces, sessionId, runId, key, capturing],
  );
  const read = () => checkTurns.open(key);
  return useSyncExternalStore(subscribe, read, read);
}

export function useRunResultBundle(
  sessionId: string | null,
  runId: string,
  revision: string | number = 0,
) {
  const { workspaces, workspaceId } = useServices();
  const checks = JSON.stringify([workspaceId, sessionId, runId]);
  const turn = useCheckTurn(checks);
  const [past, setPast] = useState<{ key: string; version: number } | null>(null);
  const historical = past?.key === checks;
  const review = useSessionReviewVersion(workspaces, historical ? null : sessionId, 'answer');
  const read = useWorkspaceReading(
    ['result-bundle', checks],
    `${revision}:${turn}:${historical ? past.version : review}`,
    () =>
      sessionId ? readReviewBundle(workspaces, sessionId, runId, checks) : Promise.resolve(null),
  );
  if (read.state === 'ready' && read.value) {
    if (read.value.sessionReview === null && !historical) setPast({ key: checks, version: review });
    else if (read.value.sessionReview && historical) setPast(null);
  }
  return read;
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
