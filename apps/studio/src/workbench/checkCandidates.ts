import type { WorkspaceBindingView } from '@corral/client';
import type { CheckRegistrationCandidate } from '@corral/contracts';
import { useMemo, useSyncExternalStore } from 'react';
import { useServices } from '../services.tsx';
import { appendCheck } from './checkDraft.ts';
import { observeReading } from './reading.ts';
import { useWorkspaceVersion } from './workspaceEvents.ts';

type Candidates = readonly CheckRegistrationCandidate[];
const empty: Candidates = [];
const inactive = { read: () => empty, subscribe: () => () => {} };
const active = new WeakMap<
  object,
  Map<string, { source: ReturnType<typeof observeReading<Candidates>>; readers: number }>
>();

function candidatesFor(client: object, key: string, load: () => Promise<Candidates>) {
  let source = observeReading(load);
  return {
    read: () => source.read().value ?? empty,
    subscribe(listener: () => void) {
      const shared = active.get(client) ?? new Map();
      const entry = shared.get(key) ?? { source, readers: 0 };
      source = entry.source;
      shared.set(key, entry);
      active.set(client, shared);
      entry.readers++;
      const unsubscribe = source.subscribe(listener);
      return () => {
        unsubscribe();
        if (--entry.readers === 0) shared.delete(key);
      };
    },
  };
}

export function useCheckCandidates(
  projectId: string | undefined,
  binding: WorkspaceBindingView | null | undefined,
) {
  const { workspaces, mode } = useServices();
  const bindingId =
    mode === 'server' && !binding?.missing && !binding?.verifyCommands.length
      ? binding?.bindingId
      : undefined;
  const version = useWorkspaceVersion(!!bindingId);
  const revision = binding?.checksRevision;
  const source = useMemo(() => {
    if (!bindingId || !projectId || !workspaces?.checkCandidates) return inactive;
    return candidatesFor(
      workspaces,
      JSON.stringify([projectId, bindingId, revision, version]),
      async () => {
        const found = await workspaces.checkCandidates(projectId);
        return found.bindingId === bindingId && found.checksRevision === revision
          ? found.candidates.filter((candidate) => appendCheck('', candidate).ok)
          : empty;
      },
    );
  }, [workspaces, projectId, bindingId, revision, version]);
  return useSyncExternalStore(source.subscribe, source.read, source.read);
}
