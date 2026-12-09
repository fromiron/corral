import { ApiError, Http } from '@corral/client';
import {
  type PermissionMode,
  PermissionSetting,
  ProjectPermissionSetting,
  SessionPermissionSetting,
} from '@corral/contracts';
import { useMemo, useSyncExternalStore } from 'react';
import { sessionFetch } from '../sessionConnection.ts';
import { WORKSPACE_CHANGED } from './workspaceEvents.ts';

export type PermissionSettingScope =
  | { kind: 'personal' }
  | { kind: 'project'; projectId: string }
  | { kind: 'conversation'; sessionId: string; target?: 'worktree'; simulated?: true };

type View<S extends PermissionSettingScope> = S extends { kind: 'conversation' }
  ? SessionPermissionSetting
  : S extends { kind: 'project' }
    ? ProjectPermissionSetting
    : PermissionSetting;
const changed = 'corral:permission-settings-changed';

function endpoint(scope: PermissionSettingScope) {
  if (scope.kind === 'personal') return '/settings/permission-mode';
  if (scope.kind === 'project')
    return `/projects/${encodeURIComponent(scope.projectId)}/permission-mode`;
  return `/sessions/${encodeURIComponent(scope.sessionId)}/permission-mode${scope.target ? '?target=worktree' : ''}`;
}

function observe<S extends PermissionSettingScope>(kind: S['kind'], path: string) {
  const schema =
    kind === 'conversation'
      ? SessionPermissionSetting
      : kind === 'project'
        ? ProjectPermissionSetting
        : PermissionSetting;
  const http = new Http({ baseUrl: '', fetch: sessionFetch });
  const listeners = new Set<() => void>();
  let current: { value: View<S> | null; error: Error | null } = { value: null, error: null };
  let sequence = 0;
  const notify = () => {
    for (const listener of listeners) listener();
  };
  const reload = async () => {
    const seq = ++sequence;
    try {
      const value = schema.parse(await http.json(path)) as View<S>;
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
        const value = schema.parse(
          await http.json(path, {
            method: 'POST',
            body: JSON.stringify({ permissionMode, expectedRevision: current.value.revision }),
          }),
        ) as View<S>;
        ++sequence;
        current = { value, error: null };
        notify();
        window.dispatchEvent(new Event(changed));
        try {
          localStorage.setItem(changed, JSON.stringify([path, value.revision]));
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
  const path = endpoint(scope);
  const simulated = scope.kind === 'conversation' && scope.simulated ? scope.sessionId : null;
  const store = useMemo(
    () =>
      (simulated === null ? observe<S>(scope.kind, path) : simulate(simulated)) as ReturnType<
        typeof observe<S>
      >,
    [scope.kind, path, simulated],
  );
  const state = useSyncExternalStore(store.subscribe, store.read, store.read);
  return { ...state, reload: store.reload, save: store.save };
}
