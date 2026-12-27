import type { ModelChoice, ReasoningLevel } from '@corral/contracts';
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
        `Model profile ${profile.profileId} is unavailable. Check its connection in Settings → Models.`,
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
      `Multiple models are ready. Add one of these options to your command.\n${flags.join('\n')}`,
    );
  }
  return { modelProfile: first.profileId };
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
  return options.effort
    ? { ...choice, reasoning: { mode: 'fixed', level: options.effort } }
    : choice;
}
