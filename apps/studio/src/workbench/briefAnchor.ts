import { useSyncExternalStore } from 'react';

export type CriterionTarget = {
  criterion: number;
  runId: string;
  versionId: string | null;
  number: number | undefined;
};
export type BriefAnchor =
  (CriterionTarget & { at: number }) | { criterion?: never; guide: true; at: number };

let held: { sessionId: string; anchor: BriefAnchor } | null = null;
let opened = 0;
const listeners = new Set<() => void>();

export function anchorBrief(sessionId: string, criterion: CriterionTarget | 'guide' | undefined) {
  opened += 1;
  held =
    criterion === undefined
      ? null
      : {
          sessionId,
          anchor:
            criterion === 'guide' ? { guide: true, at: opened } : { ...criterion, at: opened },
        };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useBriefAnchor(sessionId: string): BriefAnchor | null {
  const read = () => (held?.sessionId === sessionId ? held.anchor : null);
  return useSyncExternalStore(subscribe, read, read);
}
