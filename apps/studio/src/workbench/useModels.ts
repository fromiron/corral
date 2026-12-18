import type { ModelProfileView } from '@corral/client';
import type { HarnessBindingRef, ReasoningCapabilities, ReasoningPolicy } from '@corral/contracts';
import { modelProfileLabel } from '@corral/core';
import { useEffect, useState } from 'react';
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
  modelId?: string;
  modelName?: string | null;
  /** "OpenAI · gpt-5" */
  label: string;
  available: boolean;
  imageInput?: boolean | null;
  reasoningCapabilities?: ReasoningCapabilities | undefined;
}

const MODELS_CHANGED = 'corral:models-changed';

/** Tells open screens that sign-in or profiles changed (Settings › Models). */
export function modelsChanged() {
  window.dispatchEvent(new Event(MODELS_CHANGED));
}

export function useModelProfiles(): ProfileInfo[] | null;
export function useModelProfiles(includeFailure: true): ProfileInfo[] | null | 'failed';
export function useModelProfiles(includeFailure = false) {
  const read = useModelProfileRead();
  return read === 'failed' && !includeFailure ? null : read;
}

/** The profiles, null while they load, or `failed` when the list could not be read. */
export function useModelProfileRead(): ProfileInfo[] | null | 'failed' {
  const { models } = useServices();
  const [profiles, setProfiles] = useState<ProfileInfo[] | null | 'failed'>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const again = () => setTick((n) => n + 1);
    window.addEventListener(MODELS_CHANGED, again);
    window.addEventListener('focus', again);
    return () => {
      window.removeEventListener(MODELS_CHANGED, again);
      window.removeEventListener('focus', again);
    };
  }, []);
  useEffect(() => {
    void tick;
    if (!models) return setProfiles(null);
    let live = true;
    models.profiles().then(
      (list: ModelProfileView[]) =>
        live &&
        setProfiles(
          list.map((p) => ({
            profileId: p.profileId,
            source: p.source,
            provider: p.provider,
            providerName: p.providerName,
            modelId: p.modelId,
            modelName: p.modelName,
            reasoningCapabilities: p.reasoningCapabilities,
            imageInput: p.imageInput,
            label: modelProfileLabel(p),
            available: profileReady(p),
          })),
        ),
      () => live && setProfiles('failed'),
    );
    return () => {
      live = false;
    };
  }, [models, tick]);
  return profiles;
}
