import type { RunResultBundle } from '@corral/contracts';
import { hasVisualChanges } from '@corral/core';
import { useCallback, useState, useSyncExternalStore } from 'react';
import { useLocale } from 'use-intl';
import { type StudioServices, useServices } from '../services.tsx';
import { observeReading, type Read } from './reading.ts';
import { briefVisualBlock } from './visualPairs.ts';
import {
  useChecksVersion,
  useSessionReviewVersion,
  useWorkspaceVersion,
} from './workspaceEvents.ts';

type BriefRead = Awaited<ReturnType<Client['proofBrief']>> | null;
type Client = NonNullable<StudioServices['workspaces']>;
type Locale = 'en' | 'ko';

export function needsPreviewService(brief: BriefRead) {
  if (!brief || brief.autoCapture?.omitted) return false;
  const { details } = brief;
  return (
    details?.captureCandidateAvailable === false &&
    !details.scenarios.length &&
    !briefVisualBlock(brief).pairs.length &&
    hasVisualChanges(details.files ?? details.presentation?.excerpts ?? [])
  );
}

export function prepareBriefReader(
  client: Client,
  sessionId: string,
  locale: Locale,
  request = client.proofBrief(sessionId, locale, {
    readOnly: true,
    includeDetails: true,
  }),
) {
  let pending: Promise<BriefRead> | undefined = request;
  let ready: Read<BriefRead> | undefined;
  void pending.then(
    (value) => {
      if (pending) ready = { state: 'ready', value };
    },
    () => {},
  );
  const matches = (source: Client, id: string, language: Locale) =>
    source === client && id === sessionId && language === locale;
  const take = (source: Client, id: string, language: Locale) => {
    const held = pending;
    pending = undefined;
    ready = undefined;
    return matches(source, id, language) ? held : undefined;
  };
  take.peek = (source: Client, id: string, language: Locale) =>
    matches(source, id, language) ? ready : undefined;
  take.worktree = (source: Client, id: string) => {
    const brief = source === client && id === sessionId ? ready?.value : null;
    const { target, worktree } = brief?.details ?? {};
    return brief?.sessionId === id &&
      target &&
      'copyGeneration' in target &&
      target.sessionId === id &&
      worktree?.sessionId === id &&
      !worktree.missing &&
      worktree.bindingId === target.bindingId &&
      worktree.copyGeneration === target.copyGeneration
      ? worktree
      : null;
  };
  return take;
}

export type PreparedReader = ReturnType<typeof prepareBriefReader>;

type Entry = {
  sessionId: string;
  source: ReturnType<typeof observeReading<BriefRead>>;
  details: () => Promise<BriefRead> | undefined;
  readers: number;
  scope: string;
  running: number;
};
const active = new WeakMap<object, Map<string, Entry>>();

export function briefMissedCheck(client: Client, bundle: RunResultBundle) {
  if (!bundle.sessionReview || bundle.changes.kind !== 'snapshot') return false;
  const { to } = bundle.changes;
  for (const entry of active.get(client)?.values() ?? []) {
    if (entry.sessionId !== bundle.sessionId) continue;
    const { value: brief, state } = entry.source.read();
    if (state !== 'loading' && brief?.headTree !== to) continue;
    if (
      bundle.checks.some(
        (check) =>
          check.tree === to &&
          check.matchesFinalTree &&
          check.state === 'completed' &&
          !brief?.details?.reports.some((item) => item.verificationId === check.verificationId),
      )
    )
      return true;
  }
  return false;
}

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
  const review = useSessionReviewVersion(workspaces, sessionId, 'brief');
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
  const rich = JSON.stringify([scope, enabled, attempt, true]);
  let details: Promise<BriefRead> | undefined;
  const load = async () => {
    if (!enabled) return null;
    if (!client) throw new Error('No workspace service');
    if (withDetails) {
      details =
        prepared?.(client, sessionId, locale) ??
        client.proofBrief(sessionId, locale, { readOnly: true, includeDetails: true });
      return details;
    }
    await Promise.resolve();
    return (
      active.get(client)?.get(rich)?.details() ??
      client.proofBrief(sessionId, locale, { readOnly: true })
    );
  };
  const ready =
    enabled && client && withDetails ? prepared?.peek(client, sessionId, locale) : undefined;
  let source: Entry['source'] = ready
    ? { read: () => ready, subscribe: () => () => {} }
    : observeReading(load, previous);
  return {
    client,
    subject,
    key,
    prepared,
    read: (): Read<BriefRead> => source.read(),
    subscribe(listener: () => void, running: boolean) {
      if (!client || !enabled) return source.subscribe(listener);
      if (ready) details ??= prepared?.(client, sessionId, locale);
      const shared = active.get(client) ?? new Map<string, Entry>();
      const sharedKey = !withDetails && shared.has(rich) ? rich : key;
      const entry = shared.get(sharedKey) ?? {
        sessionId,
        source,
        details: () => details,
        readers: 0,
        scope,
        running: 0,
      };
      source = entry.source;
      shared.set(sharedKey, entry);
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
        if (--entry.readers === 0) shared.delete(sharedKey);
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
  const incoming = enabled && prepared && source.prepared !== prepared ? prepared : undefined;
  if (
    incoming ||
    source.client !== workspaces ||
    source.key !== JSON.stringify([scope, enabled, attempt, withDetails])
  ) {
    const previous =
      !incoming && source.client === workspaces && source.subject === subject
        ? source.read().value
        : undefined;
    current = briefSource(
      workspaces,
      sessionId,
      locale,
      scope,
      attempt,
      enabled,
      withDetails,
      previous,
      prepared,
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
