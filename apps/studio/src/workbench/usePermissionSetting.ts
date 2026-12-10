import {
  ApiError,
  PermissionSettingsApi,
  type PermissionSettingView,
  type PermissionSettingScope as ServerScope,
} from '@corral/client';
import type { PermissionMode, SessionPermissionSetting } from '@corral/contracts';
import { useMemo, useState, useSyncExternalStore } from 'react';
import { sessionFetch } from '../sessionConnection.ts';
import { WORKSPACE_CHANGED } from './workspaceEvents.ts';

export type PermissionSettingScope =
  | Exclude<ServerScope, { kind: 'conversation' }>
  | (Extract<ServerScope, { kind: 'conversation' }> & { simulated?: true });

const changed = 'corral:permission-settings-changed';

function observe<S extends PermissionSettingScope>(
  endpoint: ReturnType<typeof PermissionSettingsApi.prototype.forScope<S>>,
) {
  const listeners = new Set<() => void>();
  let current: { value: PermissionSettingView<S> | null; error: Error | null } = {
    value: null,
    error: null,
  };
  let sequence = 0;
  const notify = () => {
    for (const listener of listeners) listener();
  };
  const reload = async () => {
    const seq = ++sequence;
    try {
      const value = await endpoint.read();
      if (seq === sequence) current = { value, error: null };
    } catch (e) {
      if (seq === sequence)
        current = { value: null, error: e instanceof Error ? e : new Error(String(e)) };
    }
    if (seq === sequence) notify();
  };
  const storage = (event: StorageEvent) => {
    if (event.key === changed) void reload();
  };
  return {
    path: endpoint.path,
    read: () => current,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      if (listeners.size === 1) {
        for (const event of [changed, WORKSPACE_CHANGED, 'focus'])
          window.addEventListener(event, reload);
        window.addEventListener('storage', storage);
        void reload();
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size) return;
        ++sequence;
        for (const event of [changed, WORKSPACE_CHANGED, 'focus'])
          window.removeEventListener(event, reload);
        window.removeEventListener('storage', storage);
      };
    },
    reload,
    save: async (permissionMode: PermissionMode | null) => {
      if (!current.value)
        throw (
          current.error ??
          new ApiError(409, 'REVISION_CONFLICT', 'Read the permission setting before saving')
        );
      try {
        const value = await endpoint.save({
          permissionMode,
          expectedRevision: current.value.revision,
        });
        ++sequence;
        current = { value, error: null };
        notify();
        window.dispatchEvent(new Event(changed));
        try {
          localStorage.setItem(changed, JSON.stringify([endpoint.path, value.revision]));
        } catch {}
        return value;
      } catch (error) {
        await reload();
        throw error;
      }
    },
  };
}

const simulatedChoices = new Map<string, PermissionMode | null>();

function simulate(sessionId: string) {
  const listeners = new Set<() => void>();
  const view = (revision: number): SessionPermissionSetting => {
    const permissionMode = simulatedChoices.get(sessionId) ?? null;
    return {
      permissionMode,
      revision,
      default: { mode: 'legacy', source: 'builtin' },
      effective: permissionMode
        ? { mode: permissionMode, source: 'conversation' }
        : { mode: 'legacy', source: 'builtin' },
    };
  };
  let current: { value: SessionPermissionSetting | null; error: Error | null } = {
    value: view(0),
    error: null,
  };
  return {
    path: `simulated:${sessionId}`,
    read: () => current,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    reload: async () => {},
    save: async (permissionMode: PermissionMode | null) => {
      simulatedChoices.set(sessionId, permissionMode);
      const value = view((current.value?.revision ?? 0) + 1);
      current = { value, error: null };
      for (const listener of listeners) listener();
      return value;
    },
  };
}

export function usePermissionSetting<S extends PermissionSettingScope>(scope: S) {
  const api = useMemo(() => new PermissionSettingsApi({ baseUrl: '', fetch: sessionFetch }), []);
  const endpoint = api.forScope(scope);
  const simulated = scope.kind === 'conversation' && scope.simulated ? scope.sessionId : null;
  const path = simulated === null ? endpoint.path : `simulated:${simulated}`;
  const open = () =>
    (simulated === null ? observe<S>(endpoint) : simulate(simulated)) as ReturnType<
      typeof observe<S>
    >;
  const [held, setHeld] = useState(open);
  let store = held;
  if (held.path !== path) {
    store = open();
    setHeld(store);
  }
  const state = useSyncExternalStore(store.subscribe, store.read, store.read);
  return { ...state, reload: store.reload, save: store.save };
}
