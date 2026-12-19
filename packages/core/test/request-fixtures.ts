import type {
  AgentHost,
  AgentSettlement,
  CreateRunRequest,
  ModelRequestRecord,
  StartRunRequest,
} from '@corral/contracts';
import { buildRunRequest, type RunPreparation } from '../src/execution.ts';

export function request(overrides: Partial<CreateRunRequest> = {}): CreateRunRequest {
  return {
    schemaVersion: '0.1',
    commandId: 'cmd_start',
    brief: 'Compare two options using primary sources.',
    choice: { modelProfile: 'model-a' },
    mode: 'mock',
    ...overrides,
  };
}

export function investigationRequest(
  overrides: Partial<CreateRunRequest> = {},
  context: RunPreparation = {},
): StartRunRequest {
  return buildRunRequest(request(overrides), context);
}

export async function finishReply(
  host: AgentHost,
  text: string,
  record?: ModelRequestRecord,
): Promise<AgentSettlement> {
  const { modelCallId } = await host.prepareModelRequest(record);
  await host.modelRequestDispatched!(modelCallId);
  await host.observe({
    kind: 'model_completed',
    modelCallId,
    text,
    usage: { inputTokens: null, outputTokens: text.length },
  });
  return { outcome: 'succeeded', finalTextModelCallId: modelCallId };
}
