import { z } from 'zod';
import { ExternalAgentConfig } from './acp-registry.ts';
import { HarnessBindingRef } from './harness.ts';
import { Identifier } from './ids.ts';
import { ReasoningPolicy } from './reasoning.ts';
import type { TeamPattern } from './team-plan.ts';

// a session without a chosen team runs in auto mode. A start model picks one of the
// built-in templates, which have the three team patterns' shapes; tools and limits come
// from the template, never from the model's answer.

export const AUTO_TEMPLATES = [
  'single',
  'write_review',
  'research_write_review',
] as const satisfies readonly TeamPattern[];
export const AutoTemplate = z.enum(AUTO_TEMPLATES);
export type AutoTemplate = z.infer<typeof AutoTemplate>;
/** Changes whenever a template's roles, tools or wiring change. */
export const AUTO_TEMPLATE_VERSION = 3;

/** Historical choices and results stay readable in completed runs. */
export const RecordedAutoRouteLevel = z.enum(['low', 'medium', 'high']);
export const RecordedAutoReasoning = z.union([
  ReasoningPolicy,
  z.strictObject({ mode: z.literal('route') }),
]);
export type RecordedAutoReasoning = z.infer<typeof RecordedAutoReasoning>;

export function currentAutoReasoning(reasoning: RecordedAutoReasoning): ReasoningPolicy {
  return reasoning.mode === 'route' ? { mode: 'provider_default' } : reasoning;
}

export const AutoModelChoice = z.strictObject({
  modelProfile: Identifier,
  reasoning: RecordedAutoReasoning.transform(currentAutoReasoning).optional(),
  externalAgent: z
    .strictObject({ agentId: Identifier, config: ExternalAgentConfig.optional() })
    .optional(),
});
export type AutoModelChoice = z.infer<typeof AutoModelChoice>;

export function currentAutoModelChoice({
  reasoning,
  ...choice
}: z.input<typeof AutoModelChoice>): AutoModelChoice {
  return reasoning ? { ...choice, reasoning: currentAutoReasoning(reasoning) } : choice;
}

export function legacyRoutedChoice(choice: AutoModelChoice) {
  return choice.reasoning?.mode === 'provider_default'
    ? { ...choice, reasoning: { mode: 'route' as const } }
    : undefined;
}

export const AUTO_REASON_MAX = 200;

/** What the start model chose, as recorded with the run; never the model's answer itself. */
export const AutoRoute = z.strictObject({
  /** Explicitly selected work style; omitted for legacy Auto definitions. */
  harness: HarnessBindingRef.optional(),
  template: AutoTemplate,
  templateVersion: z.int().min(1),
  /** model: the start model chose; local: the local rule (no model call); fallback: single. */
  source: z.enum(['model', 'local', 'fallback']),
  fallback: z.enum(['invalid_answer', 'timeout', 'model_error', 'output_limit']).optional(),
  reason: z.string().max(AUTO_REASON_MAX),
  modelProfile: Identifier,
  /** The reasoning the session asked for. */
  reasoning: RecordedAutoReasoning.optional(),
  /** With `route`: the level every role ran with, and who picked it. */
  reasoningChoice: z
    .strictObject({ level: RecordedAutoRouteLevel, source: z.enum(['model', 'local', 'fallback']) })
    .optional(),
  /** Hash of the request text the choice was made for. */
  inputHash: z.string().regex(/^[0-9a-f]{64}$/),
  /** Original auto command identity, independent of the generated template or worktree. */
  requestHash: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  /** The choice request's usage; null when no model was called or it reported none. */
  usage: z.strictObject({ inputTokens: z.int().min(0), outputTokens: z.int().min(0) }).nullable(),
});
export type AutoRoute = z.infer<typeof AutoRoute>;
