import {
  type CreateRunRequest,
  type ModelChoice,
  type PermissionMode,
  type PlaybookPreference,
  type RunReference,
  TERMINAL_EXECUTION_STATUSES,
} from '@corral/contracts';
import type { WorkSession } from '@corral/core';
import { takesInstruction } from '@corral/react';
import type { StudioServices } from './services.tsx';
import { sessionRunMode } from './workbench/modelChoice.ts';

export const newCommandId = () => `cmd_${globalThis.crypto.randomUUID()}`;

/** The same conversation start for typed requests and review feedback. */
export function conversationRequest(
  services: Pick<StudioServices, 'mode' | 'live'>,
  session: Pick<WorkSession, 'sessionId'>,
  input: {
    commandId: string;
    brief: string;
    choice: ModelChoice;
    playbook?: PlaybookPreference;
    throughRunId?: string;
    permissionMode?: PermissionMode;
    references?: RunReference[];
  },
): CreateRunRequest {
  const { throughRunId, playbook, ...request } = input;
  const { reviewer, ...selection } = playbook ?? {};
  return {
    schemaVersion: '0.1',
    ...request,
    ...('kind' in selection ? { playbook: selection } : {}),
    ...(reviewer ? { reviewer } : {}),
    sessionId: session.sessionId,
    mode: sessionRunMode(services.mode, services.live),
    ...(throughRunId ? { conversation: { throughRunId } } : {}),
  };
}

export async function steerTargets(
  services: Pick<StudioServices, 'transport'>,
  runId: string,
): Promise<{ id: string; label: string }[]> {
  const { projection } = await services.transport.getSnapshot(runId);
  return projection.executionOrder.flatMap((id) => {
    const e = projection.executions[id];
    if (!takesInstruction(e) || TERMINAL_EXECUTION_STATUSES.has(e.status)) return [];
    return [{ id, label: `${e.name} · ${id}` }];
  });
}

/** Sends an instruction through Reins; the receipt says whether it was taken. */
export async function steer(
  services: Pick<StudioServices, 'transport'>,
  runId: string,
  executionId: string,
  text: string,
): Promise<{ sent: boolean; detail: string | null; commandId: string }> {
  const commandId = newCommandId();
  const receipt = await services.transport.sendCommand({
    schemaVersion: '0.1',
    commandId,
    runId,
    type: 'steer',
    payload: { targetExecutionId: executionId, text, delivery: 'next_request' },
  });
  return { sent: !receipt.error, detail: receipt.error?.message ?? null, commandId };
}
