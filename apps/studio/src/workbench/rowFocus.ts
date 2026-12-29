/** Call before a row's action; call the answer once the list is read again. */
export function rowFocus(pressed: HTMLElement, attribute: `data-${string}`): () => void {
  const list = pressed.closest('main');
  const rows = () => [...(list?.querySelectorAll<HTMLElement>(`[${attribute}]`) ?? [])];
  const before = rows();
  const at = before.findIndex((row) => row.contains(pressed));
  const beside = [...before.slice(at + 1), ...before.slice(0, at).reverse()].map((row) =>
    row.getAttribute(attribute),
  );
  const id = before[at]?.getAttribute(attribute);
  return () =>
    requestAnimationFrame(() => {
      if (document.activeElement && document.activeElement !== document.body) return;
      const now = new Map(rows().map((row) => [row.getAttribute(attribute), row]));
      const targets = [
        id ? now.get(id)?.querySelector<HTMLElement>('button:enabled') : null,
        ...beside.map((key) => now.get(key)?.querySelector<HTMLElement>('a')),
        list,
      ];
      // A row in a closed group takes no focus.
      for (const target of targets) {
        target?.focus();
        if (target && document.activeElement === target) return;
      }
    });
}
