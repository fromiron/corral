import {
  type ExternalAgentList,
  isAcpReasoningCategory,
  type ModelChoice,
  type ReasoningLevel,
} from '@corral/contracts';
import type { ModelProfileView, StudioConnection } from '@corral/server';
import { CliError } from './input.ts';

function ready(profile: ModelProfileView) {
  return (
    profile.available &&
    profile.method !== null &&
    !(profile.method === 'oauth' && profile.subscriptionSupported === false)
  );
}

async function savedChoice(
  http: StudioConnection['http'],
  sessionId?: string,
): Promise<ModelChoice | null> {
  if (sessionId) {
    const session = await http.json<{ choice: ModelChoice | null }>(
      `/sessions/${encodeURIComponent(sessionId)}`,
    );
    if (session.choice) return session.choice;
  }
  const workspace = await http.json<{ choice: ModelChoice | null }>(
    '/settings/new-conversation-model',
  );
  return workspace.choice;
}

function connectedChoice(profiles: ModelProfileView[], selected: ModelChoice | null): ModelChoice {
  const profile = profiles.find((p) => p.profileId === (selected?.modelProfile ?? 'model-a'));
  if (profile) {
    if (!ready(profile))
      throw new CliError(
        `Model ${profile.profileId} is unavailable. Check its connection in Settings → Models → Connections.`,
      );
    return selected ?? { modelProfile: profile.profileId };
  }
  const candidates = profiles.filter(ready);
  const [first] = candidates;
  if (!first)
    throw new CliError('No model is ready. Connect a provider in Settings → Models → Connections.');
  if (selected) return selected;
  if (candidates.length > 1) {
    const flags = candidates.map(({ profileId }) => `--model-profile ${profileId}`);
    throw new CliError(
      `Several models are available. Choose one of the following --model-profile options.\n${flags.join('\n')}`,
    );
  }
  return { modelProfile: first.profileId };
}

async function acpEffort(
  http: StudioConnection['http'],
  { agentId, config }: NonNullable<ModelChoice['externalAgent']>,
  effort: ReasoningLevel,
) {
  const unconfirmed = new CliError(
    `Cannot confirm --effort ${effort} for the saved ACP model. Check the agent’s model list in Settings → Models.`,
  );
  if (!config) throw unconfirmed;
  const list = await http.json<ExternalAgentList>('/external-agents').catch(() => null);
  const catalog = list?.agents.find((agent) => agent.agentId === agentId)?.observed.catalog;
  const { model, reasoning } = config;
  if (
    catalog?.state !== 'reported' ||
    catalog.modelConfigId !== model.configId ||
    catalog.probeWarnings.some((warning) => warning.modelId === model.value)
  )
    throw unconfirmed;
  const options = catalog.models.find((entry) => entry.modelId === model.value)?.options;
  if (!options) throw unconfirmed;
  const supported = options.filter(
    (option) =>
      option.id !== model.configId &&
      isAcpReasoningCategory(option.category) &&
      option.choices.some((choice) => choice.value === effort),
  );
  const option = reasoning
    ? supported.find((option) => option.id === reasoning.configId)
    : (supported.find((option) => option.category === 'thought_level') ?? supported[0]);
  if (!option) throw new CliError(`The saved ACP model does not support --effort ${effort}.`);
  return { agentId, config: { model, reasoning: { configId: option.id, value: effort } } };
}

export async function resolveModelChoice(
  connection: StudioConnection,
  options: { session?: string; modelProfile?: string; demo: boolean; effort?: ReasoningLevel },
): Promise<ModelChoice> {
  const selected: ModelChoice | null =
    options.modelProfile || options.demo
      ? { modelProfile: options.modelProfile ?? 'model-a' }
      : await savedChoice(connection.http, options.session);
  const choice =
    selected && (options.demo || selected.externalAgent)
      ? selected
      : connectedChoice(
          await connection.http.json<ModelProfileView[]>('/model-profiles'),
          selected,
        );
  if (!options.effort) return choice;
  if (choice.externalAgent)
    return {
      modelProfile: choice.modelProfile,
      externalAgent: await acpEffort(connection.http, choice.externalAgent, options.effort),
    };
  return { ...choice, reasoning: { mode: 'fixed', level: options.effort } };
}
