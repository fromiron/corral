import { z } from 'zod';
import { ExternalAgentConfig } from './acp-registry.ts';
import { Identifier } from './ids.ts';
import { ReasoningPolicy } from './reasoning.ts';

export const ModelChoice = z.strictObject({
  modelProfile: Identifier,
  reasoning: ReasoningPolicy.optional(),
  externalAgent: z
    .strictObject({ agentId: Identifier, config: ExternalAgentConfig.optional() })
    .optional(),
});
export type ModelChoice = z.infer<typeof ModelChoice>;
