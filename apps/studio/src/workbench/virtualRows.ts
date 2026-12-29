import type { Virtualizer } from '@tanstack/react-virtual';
import { type RefObject, useCallback, useRef } from 'react';

export function useVirtualRowFocus(pending?: RefObject<string | null>) {
  const focusedList = useRef<HTMLElement | null>(null);
  return useCallback(
    (row: HTMLButtonElement | null) => {
      if (!row) return;
      const list = row.parentElement;
      const doc = row.ownerDocument;
      if (
        list &&
        focusedList.current === list &&
        !pending?.current &&
        (doc.activeElement === doc.body || list.contains(doc.activeElement))
      ) {
        row.focus({ preventScroll: true });
      }
      focusedList.current = null;
      return () => {
        focusedList.current = row === doc.activeElement ? list : null;
      };
    },
    [pending],
  );
}

export function virtualRows(virtual: Virtualizer<HTMLDivElement, Element>) {
  const mounted = virtual.getVirtualItems();
  const top = virtual.scrollOffset ?? 0;
  const bottom = top + (virtual.scrollRect?.height ?? Infinity);
  const full = mounted.filter(({ start, size }) => start >= top && start + size <= bottom);
  const visible = full.length
    ? full
    : mounted.filter(({ start, size }) => start < bottom && start + size > top);
  return { mounted, visible };
}
