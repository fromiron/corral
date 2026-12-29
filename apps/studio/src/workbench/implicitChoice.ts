import type { ModelChoice } from '@corral/contracts';
import { useSyncExternalStore } from 'react';
import { useServices } from '../services.tsx';
import { assistantShelf } from './assistant.ts';
import { useNewConversationDefault } from './newConversationDefault.ts';
import type { ProfileRead } from './useModels.ts';

export type ImplicitChoice = {
  state: 'loading' | 'failed' | 'ready';
  source: 'assistant' | 'default';
  choice: ModelChoice | null;
  retry: () => Promise<void>;
};

export function useImplicitChoice(assistant: boolean): ImplicitChoice {
  const services = useServices();
  const shelf = assistantShelf(assistant ? services.assistant : undefined);
  const owner = useSyncExternalStore(shelf.subscribe, shelf.read, shelf.read);
  const standing = useNewConversationDefault();
  if (owner.state !== 'ready')
    return { state: owner.state, source: 'assistant', choice: null, retry: shelf.reload };
  const own = owner.profile?.model;
  if (own)
    return { state: 'ready', source: 'assistant', choice: own, retry: async () => undefined };
  return {
    state: standing.state,
    source: 'default',
    choice: standing.choice,
    retry: standing.reload,
  };
}

export const NO_MODEL: ModelChoice = { modelProfile: '' };

type Reads = {
  live: boolean;
  explicit: ModelChoice | null | undefined;
  implicit: ImplicitChoice;
  profileRead: ProfileRead;
};

export function choiceUnread({ live, explicit, implicit, profileRead }: Reads): boolean {
  if (!live || explicit) return false;
  if (implicit.state !== 'ready') return true;
  return !Array.isArray(profileRead) && !implicit.choice?.externalAgent;
}

export type ModelReadProblem = 'profiles' | ImplicitChoice['source'];

export function modelReadProblem({
  live,
  explicit,
  implicit,
  profileRead,
}: Reads): ModelReadProblem | null {
  if (!live) return null;
  if (profileRead === 'failed' && !(explicit ?? implicit.choice)?.externalAgent) return 'profiles';
  return !explicit && implicit.state === 'failed' ? implicit.source : null;
}
