import type { ModelProfileView, ModelsApi, ProviderAuthView } from '@corral/client';
import type { ReasoningCapabilities } from '@corral/contracts';
import { modelProfileLabel } from '@corral/core';
import { useSyncExternalStore } from 'react';
import { useServices } from '../services.tsx';
import { profileReady } from './modelReadiness.ts';

// UX-06: which model each profile means and whether it is connected, as the local server
// reports it. The in-browser demo has no profiles (its agents are simulated).

export interface ProfileInfo {
  profileId: string;
  /** A named profile, or a model of a connected provider (no profile needed). */
  source?: 'profile' | 'connection';
  provider?: string;
  providerName?: string;
  method?: ModelProfileView['method'];
  credentialSource?: ProviderAuthView['source'];
  modelId?: string;
  modelName?: string | null;
  /** "OpenAI · gpt-5" */
  label: string;
  available: boolean;
  imageInput?: boolean | null;
  reasoningCapabilities?: ReasoningCapabilities | undefined;
  environmentCredential?: boolean;
}

async function keySources(models: Pick<ModelsApi, 'auth'>): Promise<ProviderAuthView[]> {
  try {
    return (await models.auth()) ?? [];
  } catch {
    return [];
  }
}

export type ProfileRead = ProfileInfo[] | null | 'failed';

function profileList(profiles: ModelProfileView[], connections: ProviderAuthView[]): ProfileInfo[] {
  const sources = new Map(connections.map((p) => [p.providerId, p.source]));
  return profiles
    .filter((p) => !p.disabled)
    .map((p) => {
      const credentialSource = sources.get(p.provider);
      return {
        profileId: p.profileId,
        source: p.source,
        provider: p.provider,
        providerName: p.providerName,
        method: p.method,
        credentialSource,
        modelId: p.modelId,
        modelName: p.modelName,
        reasoningCapabilities: p.reasoningCapabilities,
        imageInput: p.imageInput,
        label: modelProfileLabel(p),
        available: profileReady(p),
        environmentCredential: credentialSource === 'environment',
      };
    });
}

function createProfileStore(models: ModelsApi | null) {
  let value: ProfileRead = null;
  let generation = 0;
  const listeners = new Set<() => void>();
  function publish(next: ProfileRead) {
    generation++;
    value = next;
    for (const listener of listeners) listener();
  }
  async function reload() {
    if (!models) return;
    const request = ++generation;
    try {
      const [profiles, connections] = await Promise.all([models.profiles(), keySources(models)]);
      if (request === generation) publish(profileList(profiles, connections));
    } catch {
      if (request === generation) publish('failed');
    }
  }
  return {
    reload,
    read: () => value,
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (listeners.size === 1) {
        window.addEventListener('focus', reload);
        void reload();
      }
      return () => {
        listeners.delete(listener);
        if (!listeners.size) {
          window.removeEventListener('focus', reload);
          generation++;
          value = null;
        }
      };
    },
    update(profiles: ModelProfileView[], connections: ProviderAuthView[]) {
      if (listeners.size) publish(profileList(profiles, connections));
    },
  };
}

const stores = new WeakMap<ModelsApi, ReturnType<typeof createProfileStore>>();
const noModels = createProfileStore(null);

/** Update open screens with the lists already read by Settings. */
export function modelsChanged(
  api: ModelsApi | null,
  profiles: ModelProfileView[],
  providers: ProviderAuthView[],
) {
  if (api) stores.get(api)?.update(profiles, providers);
}

export async function reloadModelProfiles(api: ModelsApi | null) {
  if (api) await stores.get(api)?.reload();
}

export function useModelProfiles(): ProfileInfo[] | null;
export function useModelProfiles(includeFailure: true): ProfileInfo[] | null | 'failed';
export function useModelProfiles(includeFailure = false) {
  const read = useModelProfileRead();
  return read === 'failed' && !includeFailure ? null : read;
}

/** The profiles, null while they load, or `failed` when the list could not be read. */
export function useModelProfileRead(): ProfileRead {
  const { models } = useServices();
  const store = models ? (stores.get(models) ?? createProfileStore(models)) : noModels;
  if (models) stores.set(models, store);
  return useSyncExternalStore(store.subscribe, store.read, store.read);
}
