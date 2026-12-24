import {
  inheritsProviderReasoning,
  type ModelChoice,
  ReasoningLevel,
  type ReasoningPolicy,
  type RunReference,
} from '@corral/contracts';
import type { ProfileInfo } from './useModels.ts';

export function sessionRunMode(runtime: 'server' | 'browser', live: boolean): 'mock' | 'live' {
  return runtime === 'server' && live ? 'live' : 'mock';
}

export function modelChoiceFor(
  saved: ModelChoice | null,
  profiles: ProfileInfo[] | null,
): ModelChoice {
  if (saved) return saved;
  const first = profiles?.find((p) => p.available) ?? profiles?.[0];
  return { modelProfile: first?.profileId ?? 'model-a' };
}

export function newConversationModel(
  chosen: ModelChoice | null,
  profiles: ProfileInfo[] | null,
  agents: readonly { agentId: string }[],
): ModelChoice | null {
  if (!chosen) return null;
  const { externalAgent } = chosen;
  const ready = externalAgent
    ? agents.some((agent) => agent.agentId === externalAgent.agentId)
    : profiles?.some((p) => p.profileId === chosen.modelProfile && p.available);
  return ready ? chosen : null;
}

export function modelNotReady(
  choice: ModelChoice,
  profiles: ProfileInfo[] | null,
  mode: 'mock' | 'live',
): boolean {
  if (mode !== 'live' || choice.externalAgent) return false;
  return !profiles?.some((p) => p.profileId === choice.modelProfile && p.available);
}

export function reasoningUnsupported(
  choice: ModelChoice,
  profiles: ProfileInfo[] | null,
  mode: 'mock' | 'live',
): boolean {
  if (!choice.reasoning || choice.externalAgent || mode === 'mock' || !profiles) return false;
  const profile = profiles.find((p) => p.profileId === choice.modelProfile);
  const capability = profile?.reasoningCapabilities;
  return choice.reasoning.mode === 'provider_default'
    ? !capability?.providerDefault && !inheritsProviderReasoning(profile?.provider, capability)
    : !capability?.levels.includes(choice.reasoning.level);
}

export function requestCommandSeed(
  text: string,
  references: RunReference[],
  choice: ModelChoice,
  tools?: import('./sessionDraft.ts').ToolSettings,
): string {
  return `request\u0000${text}\u0000${JSON.stringify([references, choice, tools])}`;
}

export function reasoningValue(policy: ReasoningPolicy | undefined): string {
  return policy?.mode === 'fixed' ? policy.level : (policy?.mode ?? '');
}

export function reasoningFrom(value: string): ReasoningPolicy | undefined {
  if (!value) return undefined;
  if (value === 'provider_default') return { mode: value };
  return { mode: 'fixed', level: ReasoningLevel.parse(value) };
}
