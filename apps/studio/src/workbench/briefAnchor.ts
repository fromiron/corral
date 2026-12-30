import { createContext, useContext } from 'react';
import type { PreparedReader } from './briefReading.ts';

export type CriterionTarget = {
  criterion: number;
  runId: string;
  versionId: string | null;
  number: number | undefined;
};
export type BriefTarget = CriterionTarget | 'guide' | { prepared: PreparedReader; guide?: true };
export type BriefAnchor = {
  at: number;
  prepared?: PreparedReader;
  reveal?: (node: HTMLElement | null) => void;
} & (CriterionTarget | { criterion?: never; guide?: true });

export const BriefAnchorContext = createContext<{ sessionId: string; anchor: BriefAnchor } | null>(
  null,
);

export function useBriefAnchor(sessionId: string): BriefAnchor | null {
  const held = useContext(BriefAnchorContext);
  return held?.sessionId === sessionId ? held.anchor : null;
}

export function briefAnchor(at: number, target?: BriefTarget, tabId?: string): BriefAnchor {
  const from = document.activeElement;
  let pending = true;
  return {
    at,
    ...(target === 'guide' ? { guide: true as const } : target),
    reveal(node) {
      if (!node || !pending) return;
      queueMicrotask(function focusAfterPanelOpens() {
        if (
          !pending ||
          !node.isConnected ||
          node.closest('[hidden], [inert]') ||
          node.checkVisibility?.() === false
        )
          return;
        pending = false;
        const focused = document.activeElement;
        if (
          focused &&
          focused !== document.body &&
          focused !== from &&
          focused.id !== tabId &&
          focused !== node.closest('[data-slot="side-panel-side"]')
        )
          return;
        node.focus({ preventScroll: true });
        const section = target === 'guide' || (target && ('criterion' in target || target.guide));
        node.scrollIntoView?.({ block: section ? 'center' : 'start', inline: 'nearest' });
      });
    },
  };
}
