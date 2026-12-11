import {
  type AutoModelChoice,
  inheritsProviderReasoning,
  ReasoningLevel,
  type ReasoningPolicy,
  type RunReference,
} from '@corral/contracts';
import type { ProfileInfo } from './useModels.ts';

// sessions run live wherever live is possible, so a session never falls back to
// simulated agents on its own. An auto session uses one model and reasoning for the choice
// and for every role of the template it runs.

/** Simulation only where live cannot run: the in-browser demo or a simulated-only server. */
export function sessionRunMode(runtime: 'server' | 'browser', live: boolean): 'mock' | 'live' {
  return runtime === 'server' && live ? 'live' : 'mock';
}

/** The saved choice, or the first connected model; the demo's agents use the default profile. */
export function autoChoiceFor(
  saved: AutoModelChoice | null,
  profiles: ProfileInfo[] | null,
): AutoModelChoice {
  if (saved) return saved;
  const first = profiles?.find((p) => p.available) ?? profiles?.[0];
  return { modelProfile: first?.profileId ?? 'model-a' };
}

/** A live auto request whose model is unknown or not connected does not start. */
export function autoNotReady(
  choice: AutoModelChoice,
  profiles: ProfileInfo[] | null,
  mode: 'mock' | 'live',
): boolean {
  if (mode !== 'live' || choice.externalAgent) return false;
  return !profiles?.some((p) => p.profileId === choice.modelProfile && p.available);
}

/** Preserve an unsupported request; the person chooses a new effort explicitly. */
export function autoReasoningUnsupported(
  choice: AutoModelChoice,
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

/**
 * User-edited request identity; the pending command separately freezes mode and startFrom.
 * `team` is the composer's team choice: `none` is the default and adds nothing.
 */
export function autoCommandSeed(
  text: string,
  references: RunReference[],
  choice: AutoModelChoice,
  team = 'none',
): string {
  const identity: unknown[] = [references, choice.modelProfile, choice.reasoning ?? null];
  if (choice.externalAgent) identity.push({ externalAgent: choice.externalAgent });
  if (team !== 'none') identity.push({ team });
  return `auto\u0000${text}\u0000${JSON.stringify(identity)}`;
}

/** The reasoning chip's value: a fixed level, provider default, or an unset policy. */
export function reasoningValue(policy: ReasoningPolicy | undefined): string {
  return policy?.mode === 'fixed' ? policy.level : (policy?.mode ?? '');
}

export function reasoningFrom(value: string): ReasoningPolicy | undefined {
  if (!value) return undefined;
  if (value === 'provider_default') return { mode: value };
  return { mode: 'fixed', level: ReasoningLevel.parse(value) };
}
