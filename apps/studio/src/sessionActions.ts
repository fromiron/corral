import type {
  CreateRunRequest,
  ModelChoice,
  PermissionMode,
  RunReference,
} from '@corral/contracts';
import type { WorkSession } from '@corral/core';
import type { StudioServices } from './services.tsx';
import { mainReceiver } from './workbench/composerIntent.ts';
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
    throughRunId?: string;
    compact?: boolean;
    permissionMode?: PermissionMode;
    references?: RunReference[];
  },
): CreateRunRequest {
  const { throughRunId, compact, ...request } = input;
  return {
    schemaVersion: '0.1',
    ...request,
    sessionId: session.sessionId,
    mode: sessionRunMode(services.mode, services.live),
    ...(throughRunId
      ? { conversation: { throughRunId, ...(compact ? { compact: true } : {}) } }
      : {}),
  };
}

export async function steerReceiver(services: Pick<StudioServices, 'transport'>, runId: string) {
  const { projection } = await services.transport.getSnapshot(runId);
  return mainReceiver(projection);
}

export async function steer(
  services: Pick<StudioServices, 'transport'>,
  runId: string,
  executionId: string,
  text: string,
  interruptible: boolean,
): Promise<{ sent: boolean; detail: string | null; commandId: string }> {
  const commandId = newCommandId();
  const receipt = await services.transport.sendCommand({
    schemaVersion: '0.1',
    commandId,
    runId,
    type: 'steer',
    payload: {
      targetExecutionId: executionId,
      text,
      delivery: interruptible ? 'interrupt' : 'next_request',
    },
  });
  return { sent: !receipt.error, detail: receipt.error?.message ?? null, commandId };
}
