import { type ContextUsageSnapshot, ModelProfileSnapshot, type RunEvent } from '@corral/contracts';
import type { RunProjection } from '@corral/core';
import { requestUsage } from '@corral/react';
import type { ContextCall, ExecutionFact } from './selectors.ts';

export function contextCalls(
  events: RunEvent[],
  modelCalls: RunProjection['modelCalls'] | undefined,
  modelProfiles: RunProjection['modelProfiles'] | undefined,
  executions: ExecutionFact[],
): ContextCall[] {
  if (!modelCalls || !modelProfiles) return [];
  const sentUsage = new Map<string, ContextUsageSnapshot>();
  for (const event of events)
    if (event.type === 'model.payload_recorded' && event.payload.contextUsage)
      sentUsage.set(event.payload.modelCallId, event.payload.contextUsage);
  const calls: ContextCall[] = [];
  const agents = new Map(executions.map((execution) => [execution.executionId, execution.name]));
  const purposeModels = new Map<string, ModelProfileSnapshot>();
  const patchModels = new Map<string, ModelProfileSnapshot>();
  const executionModels = new Map<string, ModelProfileSnapshot>();
  for (const event of events) {
    if (event.type === 'patch.committed' && event.payload.kind === 'execution_future') {
      const { patchId, scope, after } = event.payload;
      const parsed = ModelProfileSnapshot.safeParse(after.modelSnapshot);
      const inherited = scope.purpose ? purposeModels.get(scope.purpose) : undefined;
      const profile = typeof after.modelProfile === 'string' ? after.modelProfile : undefined;
      const model = parsed.success
        ? parsed.data
        : inherited && (!profile || inherited.profile === profile)
          ? inherited
          : profile
            ? modelProfiles[profile]
            : undefined;
      if (model) {
        patchModels.set(patchId, model);
        if (scope.purpose) purposeModels.set(scope.purpose, model);
      }
      continue;
    }
    if (event.type === 'patch.activated' && 'executionId' in event.payload) {
      const model = patchModels.get(event.payload.patchId);
      if (model) executionModels.set(event.payload.executionId, model);
      continue;
    }
    if (event.type !== 'model.request_recorded') continue;
    const call = modelCalls[event.payload.modelCallId];
    if (!call) continue;
    const activatedModel = executionModels.get(call.executionId);
    const model =
      activatedModel?.profile === call.profile ? activatedModel : modelProfiles[call.profile];
    const measured = requestUsage(
      event.payload.contextUsage,
      sentUsage.get(event.payload.modelCallId),
    );
    const usage = measured?.usage;
    calls.push({
      modelCallId: event.payload.modelCallId,
      executionId: call.executionId,
      recordedAt: event.recordedAt,
      coverage: usage
        ? usage.coverage
        : event.payload.contextEstimate
          ? 'legacy-messages'
          : 'messages',
      completeness: usage
        ? usage.completeness
        : event.payload.contextEstimate
          ? 'legacy'
          : 'unmeasured',
      messageTokens: event.payload.contextEstimate?.tokens ?? null,
      usedTokens: usage?.usedTokens ?? null,
      parts: usage?.parts ?? [],
      windowTokens: model?.contextPolicy?.contextWindow ?? model?.contextWindow ?? null,
      reserveTokens: model?.contextPolicy?.reserveTokens ?? null,
      measurementStage: measured?.stage ?? 'legacy',
      providerInput: call.usage?.inputTokens ?? null,
      providerCacheRead: call.usage?.cachedInputTokens ?? null,
      providerOutput: call.usage?.outputTokens ?? null,
      agentLabel: agents.get(call.executionId),
      certainty: call.certainty,
      ...(model && event.payload.purpose === 'turn'
        ? {
            comparisonKey: JSON.stringify([
              call.profile,
              model.provider,
              model.modelId,
              call.configRevision,
            ]),
          }
        : {}),
      modelLabel: model?.modelId ?? undefined,
      method: usage?.method ?? event.payload.contextEstimate?.method,
      omissions: [
        ...new Set(usage?.parts.flatMap((part) => (part.omission ? [part.omission] : [])) ?? []),
      ],
    });
  }
  return calls;
}
