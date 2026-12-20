import {
  type PointerEvent as ReactPointerEvent,
  type SetStateAction,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { Maximize2, Minus, Plus } from '../icons.ts';
import { useShape } from '../lib/shape-context.tsx';
import { Button } from './index.ts';

// The initial view fits the canvas. Wheel zoom follows the pointer, dragging empty space pans.

export interface Viewport {
  x: number;
  y: number;
  k: number;
}

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export const ZOOM = { min: 0.1, max: 2, step: 1.2 } as const;

/** How a fit frames the content: the margin around it and the largest zoom it may choose. */
export interface FitRule {
  padding: number;
  maxZoom: number;
}
const DEFAULT_FIT: FitRule = { padding: 48, maxZoom: 1 };

/** The view that shows `bounds` whole and centred, never enlarged past the rule's zoom. */
export function fitBounds(
  bounds: Bounds | null,
  width: number,
  height: number,
  rule: FitRule = DEFAULT_FIT,
): Viewport {
  if (!bounds || !width || !height) return { x: 0, y: 0, k: 1 };
  const w = Math.max(1, bounds.maxX - bounds.minX);
  const h = Math.max(1, bounds.maxY - bounds.minY);
  const k = Math.min(
    rule.maxZoom,
    Math.max(ZOOM.min, Math.min((width - rule.padding * 2) / w, (height - rule.padding * 2) / h)),
  );
  return {
    x: (width - w * k) / 2 - bounds.minX * k,
    y: (height - h * k) / 2 - bounds.minY * k,
    k,
  };
}

export function outsideViewport(bounds: Bounds, view: Viewport, width: number, height: number) {
  return (
    bounds.minX * view.k + view.x < 0 ||
    bounds.minY * view.k + view.y < 0 ||
    bounds.maxX * view.k + view.x > width ||
    bounds.maxY * view.k + view.y > height
  );
}

export interface GraphViewportOptions {
  bounds: Bounds | null;
  /** False while the content is not ready to be fitted. */
  ready: boolean;
  /** Called when the view starts to move by wheel, drag or button. */
  onMove?: () => void;
  /** Called for a press on the empty stage that did not pan. */
  onTap?: (event: ReactPointerEvent<HTMLDivElement>) => void;
  /** Return false to leave a press to the caller instead of panning. */
  canPan?: (event: ReactPointerEvent<HTMLDivElement>) => boolean;
  /** How a fit frames the content. Omitted, a 48px margin and never past 100%. */
  fitRule?: FitRule;
  /**
   * Called with the view each fit the stage makes on its own chooses, and the zoom that would fit
   * the content's width alone (what a narrow pane allows); a requested fit is not reported.
   */
  onAutoFit?: (viewport: Viewport, acrossZoom: number) => void;
  /**
   * What a wheel over the stage does. `always` (the default) zooms. `withModifier` zooms only with
   * Ctrl or ⌘, as a trackpad pinch also arrives, and leaves a plain wheel to scroll whatever the
   * stage sits in.
   */
  wheelZoom?: 'always' | 'withModifier';
}

export function useGraphViewport({
  bounds,
  ready,
  onMove,
  onTap,
  canPan,
  fitRule = DEFAULT_FIT,
  onAutoFit,
  wheelZoom = 'always',
}: GraphViewportOptions) {
  const pane = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState<Viewport | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const read = useRef({
    bounds,
    onMove,
    onTap,
    canPan,
    fitRule,
    onAutoFit,
    wheelZoom,
    viewport,
    size,
  });
  read.current = { bounds, onMove, onTap, canPan, fitRule, onAutoFit, wheelZoom, viewport, size };
  const moved = useRef(false);
  const place = useCallback((automatic: boolean) => {
    const element = pane.current;
    if (!element) return;
    moved.current = false;
    const content = read.current.bounds;
    const next = fitBounds(
      content,
      element.clientWidth,
      element.clientHeight,
      read.current.fitRule,
    );
    setViewport(next);
    if (automatic)
      read.current.onAutoFit?.(
        next,
        fitBounds(content, element.clientWidth, Number.POSITIVE_INFINITY, read.current.fitRule).k,
      );
  }, []);
  /** A fit the person asked for. */
  const fit = useCallback(() => {
    place(false);
  }, [place]);
  const extent = bounds && [bounds.minX, bounds.minY, bounds.maxX, bounds.maxY].join(',');
  useLayoutEffect(() => {
    if (!extent) return;
    const element = pane.current;
    if (!ready || !element) return;
    const measure = () => {
      const { clientWidth: width, clientHeight: height } = element;
      if (width <= 0 || height <= 0) return;
      const { size, viewport, bounds } = read.current;
      const resized = size.width !== width || size.height !== height;
      if (resized) setSize({ width, height });
      if (
        !moved.current &&
        (resized || !viewport || (bounds && outsideViewport(bounds, viewport, width, height)))
      )
        place(true);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ready, place, extent]);
  const moveTo = useCallback((next: SetStateAction<Viewport | null>) => {
    moved.current = true;
    setViewport(next);
  }, []);

  const zoomAt = useCallback((factor: number, at?: { x: number; y: number }) => {
    read.current.onMove?.();
    moved.current = true;
    setViewport((current) => {
      if (!current) return current;
      const element = pane.current;
      const point = at ?? {
        x: (element?.clientWidth ?? 0) / 2,
        y: (element?.clientHeight ?? 0) / 2,
      };
      const k = Math.min(ZOOM.max, Math.max(ZOOM.min, current.k * factor));
      return {
        k,
        x: point.x - ((point.x - current.x) * k) / current.k,
        y: point.y - ((point.y - current.y) * k) / current.k,
      };
    });
  }, []);
  useEffect(() => {
    const element = pane.current;
    if (!element) return;
    const wheel = (event: WheelEvent) => {
      if (read.current.wheelZoom === 'withModifier' && !event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      zoomAt(Math.exp(-event.deltaY * 0.002), {
        x: event.clientX - rect.left,
        y: event.clientY - rect.top,
      });
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, [zoomAt]);

  /** Moves the view by a screen distance, as the arrow keys and a drag do. */
  const panBy = useCallback((dx: number, dy: number) => {
    moved.current = true;
    setViewport((value) => (value ? { ...value, x: value.x + dx, y: value.y + dy } : value));
  }, []);

  const drag = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null);
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || (event.target as Element).closest('button')) return;
    if (read.current.canPan && !read.current.canPan(event)) return;
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current || current.id !== event.pointerId) return;
    const dx = event.clientX - current.x;
    const dy = event.clientY - current.y;
    if (!current.moved && Math.hypot(dx, dy) < 3) return;
    if (!current.moved) read.current.onMove?.();
    moved.current = true;
    current.moved = true;
    current.x = event.clientX;
    current.y = event.clientY;
    panBy(dx, dy);
  };
  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current || current.id !== event.pointerId) return;
    drag.current = null;
    if (!current.moved) read.current.onTap?.(event);
  };

  return {
    pane,
    viewport,
    size,
    /** Moves the view on the caller's behalf; it stops following the pane's size. */
    setViewport: moveTo,
    fit,
    zoomAt,
    panBy,
    paneHandlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel: onPointerUp,
    },
  };
}

/** The zoom in, zoom out and fit buttons in the stage's corner. */
export function ZoomControls({
  labels,
  onZoom,
  onFit,
  className = 'absolute bottom-4 left-4 flex flex-col border border-border bg-card p-0.5',
}: {
  labels: { zoomIn: string; zoomOut: string; fit: string };
  onZoom: (factor: number) => void;
  onFit: () => void;
  className?: string;
}) {
  const shape = useShape();
  return (
    <div className={`${shape.bg} ${className}`}>
      <Button
        variant="ghost"
        className="text-foreground"
        size="icon-compact"
        aria-label={labels.zoomIn}
        onClick={() => onZoom(ZOOM.step)}
      >
        <Plus />
      </Button>
      <Button
        variant="ghost"
        className="text-foreground"
        size="icon-compact"
        aria-label={labels.zoomOut}
        onClick={() => onZoom(1 / ZOOM.step)}
      >
        <Minus />
      </Button>
      <Button
        variant="ghost"
        className="text-foreground"
        size="icon-compact"
        aria-label={labels.fit}
        onClick={onFit}
      >
        <Maximize2 />
      </Button>
    </div>
  );
}
