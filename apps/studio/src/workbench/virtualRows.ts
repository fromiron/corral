import type { Virtualizer } from '@tanstack/react-virtual';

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
