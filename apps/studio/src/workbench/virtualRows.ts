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
  const element = virtual.scrollElement;
  const measured = Boolean(element && element.clientHeight > 0);
  let top = measured && element ? element.scrollTop : (virtual.scrollOffset ?? 0);
  let bottom =
    top + (measured && element ? element.clientHeight : (virtual.scrollRect?.height ?? Infinity));
  if (measured && element) {
    const rect = element.getBoundingClientRect();
    if (rect.height > 0) {
      let visibleTop = rect.top;
      let visibleBottom = rect.bottom;
      for (let parent = element.parentElement; parent; parent = parent.parentElement) {
        const { overflowY } = getComputedStyle(parent);
        if (
          overflowY === 'auto' ||
          overflowY === 'scroll' ||
          overflowY === 'hidden' ||
          overflowY === 'clip'
        ) {
          const bounds = parent.getBoundingClientRect();
          visibleTop = Math.max(visibleTop, bounds.top);
          visibleBottom = Math.min(visibleBottom, bounds.bottom);
        }
      }
      top += Math.max(0, visibleTop - rect.top);
      bottom -= Math.max(0, rect.bottom - visibleBottom);
    }
  }
  if (bottom <= top) return { mounted, visible: [] };
  const full = mounted.filter(({ start, size }) => start >= top && start + size <= bottom);
  if (full.length) return { mounted, visible: full };
  const partial = mounted.filter(({ start, size }) => start < bottom && start + size > top);
  if (partial.length <= 1) return { mounted, visible: partial };
  let best = partial[0];
  let bestOverlap = -1;
  for (const item of partial) {
    const overlap = Math.min(item.start + item.size, bottom) - Math.max(item.start, top);
    const preferUnclipped =
      overlap === bestOverlap && best !== undefined && item.start >= top && best.start < top;
    if (overlap > bestOverlap || preferUnclipped) {
      best = item;
      bestOverlap = overlap;
    }
  }
  return { mounted, visible: best ? [best] : [] };
}
