import {
  type Receipt,
  type ReceiptStatus,
  TERMINAL_EXECUTION_STATUSES,
  TERMINAL_RUN_STATUSES,
} from '@corral/contracts';
import type { RunProjection } from '@corral/core';
import { createStore, type StoreApi, useStore } from 'zustand';
import type { RunSessionStore } from './session.ts';

type Known = Pick<RunProjection, 'status' | 'executions' | 'tasks'>;
type Projection = Known | null | undefined;

const runOpen = (projection: Projection): projection is Known =>
  Boolean(projection) && !TERMINAL_RUN_STATUSES.has((projection as Known).status);

export function executionCancellable(projection: Projection, executionId: string): boolean {
  if (!runOpen(projection) || projection.status === 'cancelling') return false;
  const status = projection.executions?.[executionId]?.status;
  return (
    status !== undefined && status !== 'cancelling' && !TERMINAL_EXECUTION_STATUSES.has(status)
  );
}

export function taskRestartable(projection: Projection, executionId: string): boolean {
  if (!runOpen(projection)) return false;
  const execution = projection.executions?.[executionId];
  const task = execution ? projection.tasks?.[execution.taskId] : undefined;
  const parent = execution?.parentExecutionId
    ? projection.executions[execution.parentExecutionId]
    : undefined;
  return Boolean(
    execution?.status === 'cancelled' &&
      task?.status === 'blocked' &&
      task.activeExecutionId === null &&
      task.attemptCount === execution.attemptNo &&
      parent?.status === 'waiting_children' &&
      parent.waitingOn?.targetIds.includes(execution.executionId),
  );
}

export function restartableTasks(projection: Projection): string[] {
  return Object.values(projection?.executions ?? {}).flatMap((execution) =>
    taskRestartable(projection, execution.executionId) ? [execution.taskId] : [],
  );
}

export function cancelledByPerson(projection: Projection, executionId: string): boolean {
  if (!projection || projection.status === 'cancelling' || projection.status === 'cancelled')
    return false;
  const status = projection.executions?.[executionId]?.status;
  return status === 'cancelling' || status === 'cancelled';
}

const HELD = new Set<ReceiptStatus>(['accepted', 'queued', 'applied']);
const sent = createStore<Record<string, true>>(() => ({}));
const sentKey = (runId: string | null, executionId: string) => `${runId ?? ''}\n${executionId}`;

const unconfirmedCancel = (
  commands: ReturnType<RunSessionStore['getState']>['unconfirmedCommands'],
  executionId: string,
) =>
  Object.values(commands).some(
    ({ command }) =>
      command.type === 'cancel' &&
      command.payload.scope.kind === 'execution' &&
      command.payload.scope.executionId === executionId,
  );

export function cancelExecution(session: RunSessionStore, executionId: string): void {
  const { runId, projection, unconfirmedCommands, sendCommand } = session.getState();
  const key = sentKey(runId, executionId);
  if (
    sent.getState()[key] ||
    unconfirmedCancel(unconfirmedCommands, executionId) ||
    !executionCancellable(projection, executionId)
  )
    return;
  sent.setState({ [key]: true });
  const release = () => {
    const { [key]: _released, ...rest } = sent.getState();
    sent.setState(rest, true);
  };
  void sendCommand({
    type: 'cancel',
    payload: {
      scope: { kind: 'execution', executionId },
      reason: 'User cancelled the selected execution',
    },
  }).then((receipt) => {
    if (!HELD.has(receipt.status)) release();
  }, release);
}

export function useCancelWaits(session: RunSessionStore, executionId: string): boolean {
  const runId = useStore(session, (state) => state.runId);
  const inFlight = useStore(sent, (state) => Boolean(state[sentKey(runId, executionId)]));
  const unconfirmed = useStore(session, (state) =>
    unconfirmedCancel(state.unconfirmedCommands, executionId),
  );
  return inFlight || unconfirmed;
}

const unconfirmedRestart = (
  commands: ReturnType<RunSessionStore['getState']>['unconfirmedCommands'],
  executionId: string,
) =>
  Object.values(commands).find(
    ({ command }) =>
      command.type === 'restart_task' && command.payload.previousExecutionId === executionId,
  )?.command.commandId;

const restarts = new WeakMap<RunSessionStore, StoreApi<Record<string, true>>>();

function restartsOf(session: RunSessionStore) {
  const known = restarts.get(session);
  if (known) return known;
  const made = createStore<Record<string, true>>(() => ({}));
  restarts.set(session, made);
  return made;
}

export type RestartOutcome =
  | { kind: 'ignored' }
  | { kind: 'paused' }
  | { kind: 'sent'; receipt: Receipt }
  | { kind: 'unconfirmed' };

export async function restartTask(
  session: RunSessionStore,
  executionId: string,
  instruction?: string,
): Promise<RestartOutcome> {
  const { runId, projection, unconfirmedCommands, sendCommand, retryCommand } = session.getState();
  const key = sentKey(runId, executionId);
  const restarting = restartsOf(session);
  const execution = projection?.executions[executionId];
  if (restarting.getState()[key] || !projection || !execution) return { kind: 'ignored' };
  if (!taskRestartable(projection, executionId)) return { kind: 'ignored' };
  if (projection.status === 'paused' || projection.status === 'pausing') return { kind: 'paused' };
  const lost = unconfirmedRestart(unconfirmedCommands, executionId);
  const text = instruction?.trim();
  restarting.setState({ [key]: true });
  try {
    const receipt = lost
      ? await retryCommand(lost)
      : await sendCommand({
          type: 'restart_task',
          expectedControlRevision: projection.controlRevision,
          payload: {
            taskId: execution.taskId,
            previousExecutionId: execution.executionId,
            ...(text ? { instruction: text } : {}),
          },
        });
    return { kind: 'sent', receipt };
  } catch {
    return { kind: 'unconfirmed' };
  } finally {
    const { [key]: _released, ...rest } = restarting.getState();
    restarting.setState(rest, true);
  }
}

export function useRestartWaits(session: RunSessionStore, executionId: string): boolean {
  const runId = useStore(session, (state) => state.runId);
  return useStore(restartsOf(session), (state) => Boolean(state[sentKey(runId, executionId)]));
}

export function useRestartUnconfirmed(session: RunSessionStore, executionId: string): boolean {
  return useStore(session, (state) =>
    Boolean(unconfirmedRestart(state.unconfirmedCommands, executionId)),
  );
}
