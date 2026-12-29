import type { TraceEdge } from '@corral/react';
import { memo, useCallback, useMemo, useState, useSyncExternalStore } from 'react';
import './TraceFlow.css';

const preference = () => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
const reduced = () => preference()?.matches ?? false;
const subscribe = (notify: () => void) => {
  const media = preference();
  media?.addEventListener('change', notify);
  return () => media?.removeEventListener('change', notify);
};

export const useTraceReducedMotion = () => useSyncExternalStore(subscribe, reduced, () => false);

interface Anchor {
  x: number;
  y: number;
  width: number;
}

export const TraceFlow = memo(function TraceFlow({
  edges,
  rowIds,
  colors,
  origin,
  extent,
}: {
  edges: readonly TraceEdge[];
  rowIds: string;
  colors: ReadonlyMap<string, string>;
  origin: number;
  extent: number;
}) {
  const [anchors, setAnchors] = useState<Map<string, Anchor>>(new Map());
  const joins = useMemo(() => {
    const groups = new Map<string, { to: string; at: number; children: Set<string> }>();
    for (const edge of edges) {
      if (edge.kind !== 'join') continue;
      const key = `${edge.to}:${edge.resumeSeq}`;
      const group = groups.get(key) ?? { to: edge.to, at: edge.toAt, children: new Set<string>() };
      group.children.add(edge.from);
      groups.set(key, group);
    }
    return [...groups].filter(([, group]) => group.children.size > 1);
  }, [edges]);
  const routing = useMemo(() => {
    const counts = new Map<string, number>();
    return edges.map((edge) => {
      const key = edge.kind === 'fork' ? `f:${edge.from}` : `j:${edge.to}:${edge.resumeSeq}`;
      const slot = counts.get(key) ?? 0;
      counts.set(key, slot + 1);
      return Math.min(slot, 4);
    });
  }, [edges]);
  const observe = useCallback(
    (svg: SVGSVGElement | null) => {
      if (!svg) return;
      const board = svg.parentElement;
      if (!board) return;
      const ids = new Set(rowIds.split('\0'));
      const tracks = [...board.querySelectorAll<HTMLElement>('[data-trace-anchor]')].filter(
        (track) => ids.has(track.dataset.traceAnchor ?? ''),
      );
      const measure = () => {
        const frame = svg.getBoundingClientRect();
        if (!frame.width) return;
        const points = new Map<string, Anchor>();
        for (const track of tracks) {
          const id = track.dataset.traceAnchor;
          if (!id) continue;
          const rect = track.getBoundingClientRect();
          points.set(id, {
            x: rect.left - frame.left,
            y: rect.top + rect.height / 2 - frame.top,
            width: rect.width,
          });
        }
        setAnchors(points);
      };
      measure();
      if (typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver(measure);
      observer.observe(board);
      for (const track of tracks) {
        const row = track.closest('li');
        if (row) observer.observe(row);
      }
      return () => observer.disconnect();
    },
    [rowIds],
  );
  return (
    <svg
      ref={observe}
      aria-hidden="true"
      focusable="false"
      className="trace-flow pointer-events-none absolute inset-0 size-full"
    >
      {edges.map((edge, index) => {
        const source = anchors.get(edge.from);
        const dest = anchors.get(edge.to);
        if (!source || !dest || !source.width || !dest.width) return null;
        const x1 = source.x + ((edge.fromAt - origin) / extent) * source.width;
        const x2 = dest.x + ((edge.toAt - origin) / extent) * dest.width;
        const left = dest.x,
          right = dest.x + dest.width;
        if (Math.max(x1, x2) < left || Math.min(x1, x2) > right) return null;
        const y1 = source.y,
          y2 = dest.y;
        const sign = Math.sign(y2 - y1);
        const radius = Math.min(8, Math.abs(y2 - y1) / 3);
        const fork = edge.kind === 'fork';
        const offset = (routing[index] ?? 0) * 3;
        const spine = fork
          ? Math.max(dest.x, x2 - radius - offset)
          : Math.min(dest.x + dest.width, x2 + radius + offset);
        const d = fork
          ? `M ${x1} ${y1} Q ${spine} ${y1} ${spine} ${y1 + sign * radius} V ${y2 - sign * radius} Q ${spine} ${y2} ${x2} ${y2}`
          : `M ${x1} ${y1} H ${Math.max(x1, spine - radius)} Q ${spine} ${y1} ${spine} ${y1 + sign * radius} V ${y2 - sign * radius} Q ${spine} ${y2} ${x2} ${y2}`;
        return (
          <g
            key={`${edge.kind}:${edge.from}:${edge.to}:${edge.resumeSeq ?? edge.toAt}`}
            data-trace-edge={edge.kind}
            data-from={edge.from}
            data-to={edge.to}
            style={{ color: colors.get(fork ? edge.to : edge.from) }}
          >
            <path
              className="trace-connector"
              d={d}
              pathLength={1}
              fill="none"
              stroke="currentColor"
              strokeWidth={1.25}
              strokeLinecap="round"
            />
            <circle
              cx={fork ? x1 : x2}
              cy={fork ? y1 : y2}
              r={3}
              fill="var(--card)"
              stroke="currentColor"
              strokeWidth={1.25}
            />
          </g>
        );
      })}
      {joins.map(([key, group]) => {
        const target = anchors.get(group.to);
        if (!target?.width) return null;
        const x = target.x + ((group.at - origin) / extent) * target.width;
        if (x < target.x || x > target.x + target.width) return null;
        const count = group.children.size;
        const label = `${count}/${count}`;
        const width = label.length * 6 + 8;
        const left = Math.min(target.x + target.width - width, Math.max(target.x, x - width / 2));
        return (
          <g
            key={key}
            data-trace-join-count={count}
            style={{
              color: colors.get(group.to),
              transform: `translate(${left}px,${target.y - 19}px)`,
            }}
          >
            <rect
              x={0}
              y={0}
              width={width}
              height={14}
              rx={3}
              fill="var(--card)"
              stroke="currentColor"
            />
            <text
              x={width / 2}
              y={7}
              dy="0.33em"
              textAnchor="middle"
              className="fill-foreground text-micro tabular-nums"
            >
              {label}
            </text>
          </g>
        );
      })}
    </svg>
  );
});
