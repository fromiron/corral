import type { CSSProperties, ReactNode } from 'react';
import { cn } from '../lib/utils.ts';
import { widthBreakpoints } from '../lib/width-breakpoints.tsx';
export type CompositionSize = 'compact' | 'regular' | 'wide';

export interface CompositionItem {
  id: string;
  column: readonly [number, number];
  row: readonly [number, number];
  size?: CompositionSize | undefined;
  content: ReactNode;
}

const GAP = 1.25;
const NEED: Record<CompositionSize, number> = { compact: 10.5, regular: 16, wide: 20 };
const STEPS = [
  {
    from: 34,
    grid: 'group-data-min-34/composition:grid-cols-(--columns) group-data-min-34/composition:grid-rows-(--rows)',
    cell: 'group-data-min-34/composition:[grid-area:var(--area)]',
  },
  {
    from: 41,
    grid: 'group-data-min-41/composition:grid-cols-(--columns) group-data-min-41/composition:grid-rows-(--rows)',
    cell: 'group-data-min-41/composition:[grid-area:var(--area)]',
  },
  {
    from: 50,
    grid: 'group-data-min-50/composition:grid-cols-(--columns) group-data-min-50/composition:grid-rows-(--rows)',
    cell: 'group-data-min-50/composition:[grid-area:var(--area)]',
  },
  {
    from: 60,
    grid: 'group-data-min-60/composition:grid-cols-(--columns) group-data-min-60/composition:grid-rows-(--rows)',
    cell: 'group-data-min-60/composition:[grid-area:var(--area)]',
  },
] as const;
const gridWidth = widthBreakpoints(...STEPS.map(({ from }) => from));

function neededWidth(columns: number, items: readonly CompositionItem[]) {
  const track = Math.max(
    0,
    ...items.map(({ column: [first, last], size = 'regular' }) => {
      const span = last - first + 1;
      return (NEED[size] - GAP * (span - 1)) / span;
    }),
  );
  return track * columns + GAP * (columns - 1);
}
function pairUp(columns: number, items: readonly CompositionItem[]) {
  const paired = new Set<string>();
  let open: { id: string; span: number } | undefined;
  for (const { id, column, size } of items) {
    const span = column[1] - column[0] + 1;
    if (size === 'wide' || span * 2 > columns) {
      open = undefined;
    } else if (open && Math.max(open.span, span) < Math.min(open.span, span) * 2) {
      paired.add(open.id).add(id);
      open = undefined;
    } else {
      open = { id, span };
    }
  }
  return paired;
}
export function CompositionGrid({
  columns,
  items,
  className,
}: {
  columns: number;
  items: readonly CompositionItem[];
  className?: string;
}) {
  const ordered = [...items].sort((a, b) => a.row[0] - b.row[0] || a.column[0] - b.column[0]);
  const need = neededWidth(columns, ordered);
  const step = columns > 1 ? STEPS.find(({ from }) => from >= need) : undefined;
  const paired = step?.from === STEPS[0].from ? new Set<string>() : pairUp(columns, ordered);
  const rows = Math.max(1, ...ordered.map(({ row }) => row[1] + 1));
  const tracks = {
    '--columns': `repeat(${columns}, minmax(0, 1fr))`,
    '--rows': `${rows > 1 ? `repeat(${rows - 1}, max-content) ` : ''}1fr`,
  } as CSSProperties;
  return (
    <div className={cn('group/composition relative min-w-0', className)}>
      {gridWidth}
      <div
        data-composition={step?.from ?? 'flow'}
        style={tracks}
        className={cn(
          'grid min-w-0 grid-cols-1 items-start gap-5',
          paired.size && 'group-data-min-34/composition:grid-cols-2',
          step?.grid,
        )}
      >
        {ordered.map(({ id, column, row, content }) => (
          <div
            key={id}
            data-composition-item={id}
            style={
              {
                '--area': `${row[0] + 1} / ${column[0] + 1} / ${row[1] + 2} / ${column[1] + 2}`,
              } as CSSProperties
            }
            className={cn(
              'min-w-0',
              paired.size && !paired.has(id) && 'group-data-min-34/composition:col-span-2',
              step?.cell,
            )}
          >
            {content}
          </div>
        ))}
      </div>
    </div>
  );
}
