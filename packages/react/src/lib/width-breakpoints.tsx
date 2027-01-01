export function widthBreakpoints(...steps: number[]) {
  const observe = (probe: HTMLSpanElement | null) => {
    const region = probe?.parentElement;
    if (!probe || !region || typeof ResizeObserver === 'undefined') return;
    const apply = (width: number, rem: number) => {
      if (!rem) return;
      for (const step of steps) region.toggleAttribute(`data-min-${step}`, width >= step * rem);
    };
    const initial = getComputedStyle(probe);
    apply(Number.parseFloat(initial.width), Number.parseFloat(initial.height));
    const observer = new ResizeObserver(([entry]) => {
      if (entry) apply(entry.contentRect.width, entry.contentRect.height);
    });
    observer.observe(probe);
    return () => observer.disconnect();
  };
  return (
    <span
      aria-hidden
      ref={observe}
      className="pointer-events-none invisible absolute inset-x-0 top-0 box-content h-[1rem] [padding-inline:inherit]"
    />
  );
}
