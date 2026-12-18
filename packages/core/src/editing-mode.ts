import type { AgentConfig } from '@corral/contracts';

const REPLACE_FAMILIES = [
  /kimi/,
  /mimo/,
  /minimax/,
  /deepseek/,
  /stepfun|step-\d/,
  /codex-spark/,
  /glm-5\.3-flash/,
  /qwen-?3\.8/,
];

export function defaultEditingMode(model: {
  provider: string | null;
  modelId: string | null;
}): 'pi' | 'hashline' {
  if (!model.modelId) return 'pi';
  const name = `${model.provider ?? ''}/${model.modelId}`.toLowerCase();
  return REPLACE_FAMILIES.some((family) => family.test(name)) ? 'pi' : 'hashline';
}

export function withEditingMode(
  agent: AgentConfig,
  model: { provider: string | null; modelId: string | null },
): AgentConfig {
  return agent.editingMode === 'model'
    ? { ...agent, editingMode: defaultEditingMode(model) }
    : agent;
}
