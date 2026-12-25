import type { AssistantClient } from '@corral/client';
import {
  ASSISTANT_PROJECT_ID,
  type AssistantProfile,
  type MeetingBotFace,
  type WorkspaceStatus,
} from '@corral/contracts';
import { useRouterState } from '@tanstack/react-router';
import { useSyncExternalStore } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';
import { observeReading } from './reading.ts';
import { WORKSPACE_CHANGED } from './workspaceEvents.ts';
import { serverResult } from './workspaceReading.ts';

export const ASSISTANT_FACE = 'horse' satisfies MeetingBotFace;

type Held =
  { state: 'loading' } | { state: 'failed' } | { state: 'ready'; profile: AssistantProfile | null };

function createShelf(client: AssistantClient | undefined) {
  let held: Held = client ? { state: 'loading' } : { state: 'ready', profile: null };
  const listeners = new Set<() => void>();
  let latest = 0;
  const show = (next: Held) => {
    held = next;
    for (const listener of listeners) listener();
  };
  const reload = async () => {
    if (!client) return;
    const mine = ++latest;
    try {
      const profile = await client.profile();
      if (mine === latest) show({ state: 'ready', profile });
    } catch {
      if (mine === latest) show({ state: 'failed' });
    }
  };
  return {
    client,
    reload,
    read: () => held,
    async met() {
      if (held.state !== 'ready' || !held.profile) await reload();
      return held;
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (listeners.size === 1 && held.state === 'loading') void reload();
      return () => void listeners.delete(listener);
    },
  };
}

const shelves = new WeakMap<AssistantClient, ReturnType<typeof createShelf>>();
const noShelf = createShelf(undefined);

export function assistantShelf(client: AssistantClient | undefined) {
  if (!client) return noShelf;
  const known = shelves.get(client) ?? createShelf(client);
  shelves.set(client, known);
  return known;
}

export function useAssistant() {
  const { assistant } = useServices();
  const t = useTranslations('Assistant');
  const shelf = assistantShelf(assistant);
  const held = useSyncExternalStore(shelf.subscribe, shelf.read, shelf.read);
  const profile = held.state === 'ready' ? held.profile : null;
  return {
    client: shelf.client,
    reload: shelf.reload,
    state: held.state,
    profile,
    name: profile?.name ?? t('title'),
    face: profile?.face ?? ASSISTANT_FACE,
  };
}

const statuses = new WeakMap<AssistantClient, ReturnType<typeof observeReading<WorkspaceStatus>>>();
const noStatus = observeReading<WorkspaceStatus>(() => serverResult(undefined));

function statusOf(client: AssistantClient | undefined) {
  if (!client) return noStatus;
  const known =
    statuses.get(client) ??
    observeReading(
      () => client.status(),
      undefined,
      () => true,
      [WORKSPACE_CHANGED],
    );
  statuses.set(client, known);
  return known;
}

export function useWorkspaceStatus() {
  const { assistant } = useServices();
  const source = statusOf(assistant);
  return useSyncExternalStore(source.subscribe, source.read, source.read);
}

export function useWithAssistant() {
  return useRouterState({
    select: ({ location, matches }) => {
      if (location.pathname === '/assistant') return true;
      const data = matches.at(-1)?.loaderData as { session?: { projectId?: string } } | undefined;
      return data?.session?.projectId === ASSISTANT_PROJECT_ID;
    },
  });
}
