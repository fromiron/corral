import { useCallback, useState, useSyncExternalStore } from 'react';
import { useLocale } from 'use-intl';
import { type StudioServices, useServices } from '../services.tsx';
import { observeReading, type Read } from './reading.ts';
import {
  useChecksVersion,
  useSessionReviewVersion,
  useWorkspaceVersion,
} from './workspaceEvents.ts';

type BriefRead = Awaited<ReturnType<Client['proofBrief']>> | null;
type Client = NonNullable<StudioServices['workspaces']>;
type Locale = 'en' | 'ko';

export function prepareBriefReader(client: Client, sessionId: string, locale: Locale) {
  let pending: Promise<BriefRead> | undefined = client.proofBrief(sessionId, locale, {
    readOnly: true,
    includeDetails: true,
  });
  void pending.catch(() => {});
  return (source: Client, id: string, language: Locale) => {
    const request = pending;
    pending = undefined;
    return source === client && id === sessionId && language === locale ? request : undefined;
  };
}

export type PreparedReader = ReturnType<typeof prepareBriefReader>;

type Entry = {
  source: ReturnType<typeof observeReading<BriefRead>>;
  readers: number;
  scope: string;
  running: number;
};
const active = new WeakMap<object, Map<string, Entry>>();

const observers = new Set<() => void>();
function subscribeHeld(listener: () => void) {
  observers.add(listener);
  return () => {
    observers.delete(listener);
  };
}

function heldChanged() {
  for (const observer of observers) observer();
}

function useBriefScope(sessionId: string, revision: string | undefined) {
  const { workspaces } = useServices();
  const locale = useLocale() === 'ko' ? ('ko' as const) : ('en' as const);
  const workspace = useWorkspaceVersion();
  const checks = useChecksVersion();
  const review = useSessionReviewVersion(workspaces, sessionId);
  return {
    workspaces,
    locale,
    review,
    scope: JSON.stringify([sessionId, locale, revision ?? '', workspace, checks, review]),
  };
}

export function useHeldBrief(sessionId: string, revision: string | undefined) {
  const { workspaces, scope } = useBriefScope(sessionId, revision);
  const read = () => {
    const shared = workspaces && active.get(workspaces);
    if (!shared) return null;
    let value: BriefRead = null;
    for (const entry of shared.values()) {
      if (entry.scope !== scope) continue;
      const snapshot = entry.source.read();
      if (entry.running || snapshot.state !== 'ready' || !snapshot.value) return null;
      value = snapshot.value;
    }
    return value;
  };
  return useSyncExternalStore(subscribeHeld, read, read);
}

function briefSource(
  client: StudioServices['workspaces'],
  sessionId: string,
  locale: 'ko' | 'en',
  scope: string,
  attempt: number,
  enabled: boolean,
  withDetails: boolean,
  previous?: BriefRead,
  prepared?: PreparedReader,
) {
  const subject = JSON.stringify([sessionId, locale, enabled, withDetails]);
  const key = JSON.stringify([scope, enabled, attempt, withDetails]);
  const load = async () => {
    if (!enabled) return null;
    if (!client) throw new Error('No workspace service');
    if (withDetails) {
      return (
        prepared?.(client, sessionId, locale) ??
        client.proofBrief(sessionId, locale, { readOnly: true, includeDetails: true })
      );
    }
    return client.proofBrief(sessionId, locale, { readOnly: true });
  };
  let source = observeReading(load, previous);
  return {
    client,
    subject,
    key,
    read: (): Read<BriefRead> => source.read(),
    subscribe(listener: () => void, running: boolean) {
      if (!client || !enabled) return source.subscribe(listener);
      const shared = active.get(client) ?? new Map<string, Entry>();
      const entry = shared.get(key) ?? { source, readers: 0, scope, running: 0 };
      source = entry.source;
      shared.set(key, entry);
      active.set(client, shared);
      entry.readers++;
      if (running) entry.running++;
      const unsubscribe = source.subscribe(() => {
        listener();
        heldChanged();
      });
      if (entry.readers === 1 || running) heldChanged();
      return () => {
        unsubscribe();
        if (running) entry.running--;
        if (--entry.readers === 0) shared.delete(key);
        if (!entry.readers || running) heldChanged();
      };
    },
  };
}

export function useBriefReading(
  sessionId: string,
  revision: string | undefined,
  enabled: boolean,
  attempt: number,
  {
    running = false,
    withDetails = false,
    prepared,
  }: {
    running?: boolean;
    withDetails?: boolean;
    prepared?: PreparedReader | undefined;
  } = {},
) {
  const { workspaces, locale, scope, review } = useBriefScope(sessionId, revision);
  const subject = JSON.stringify([sessionId, locale, enabled, withDetails]);
  const [source, setSource] = useState(() =>
    briefSource(
      workspaces,
      sessionId,
      locale,
      scope,
      attempt,
      enabled,
      withDetails,
      undefined,
      prepared,
    ),
  );
  let current = source;
  if (
    source.client !== workspaces ||
    source.key !== JSON.stringify([scope, enabled, attempt, withDetails])
  ) {
    const previous =
      source.client === workspaces && source.subject === subject ? source.read().value : undefined;
    current = briefSource(
      workspaces,
      sessionId,
      locale,
      scope,
      attempt,
      enabled,
      withDetails,
      previous,
    );
    setSource(current);
  }
  const subscribe = useCallback(
    (listener: () => void) => current.subscribe(listener, running),
    [current, running],
  );
  const read = useSyncExternalStore(subscribe, current.read, current.read);
  return { read, version: current.key, locale, review } as const;
}
