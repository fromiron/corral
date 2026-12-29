import type { UsagePoint, UsageSummary } from '@corral/contracts';
import { cn } from '@corral/react/components';
import { useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';

export type Metric = 'cost' | 'tokens';
export const metricKey = (metric: Metric) => (metric === 'cost' ? 'costUsd' : 'tokens');
export const pointValue = (point: UsagePoint, metric: Metric) =>
  point.requests ? point[metricKey(metric)] : 0;
export const color = (i: number) => `var(--chart-${[1, 5, 2, 4, 3][i % 5]})`;

export function Swatch({ index }: { index: number }) {
  return (
    <span
      aria-hidden="true"
      className="size-2.5 shrink-0 rounded-sm"
      style={{ backgroundColor: color(index) }}
    />
  );
}

export function useUsageFormat() {
  const format = useFormatter();
  const money = (n: number) =>
    format.number(n, {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: 2,
      maximumFractionDigits:
        n !== 0 && Math.abs(n) < 0.01 ? Math.min(12, Math.ceil(-Math.log10(Math.abs(n))) + 1) : 2,
    });
  const value = (n: number | null, m: Metric) =>
    n === null ? '—' : m === 'cost' ? money(n) : format.number(n);
  const share = (n: number | null, total: number | null) =>
    n === null || !total
      ? '—'
      : format.number(n / total, { style: 'percent', maximumFractionDigits: 1 });
  const bucket = (s: string, hourly: boolean) =>
    format.dateTime(
      new Date(s),
      hourly ? { hour: 'numeric', minute: '2-digit' } : { month: 'short', day: 'numeric' },
    );
  return { money, value, share, bucket };
}

function axisEnd(peak: number, metric: Metric) {
  if (peak <= 0) return 0;
  const unit = 10 ** Math.floor(Math.log10(peak / 4));
  const step = Math.ceil(peak / (unit * 4)) * unit;
  return 4 * (metric === 'tokens' ? Math.ceil(step) : step);
}

const GRID = [1, 0.5, 0] as const;

export function UsageTrend({
  metric,
  buckets,
  providers,
  hourly,
  names,
  indexOf,
}: Pick<UsageSummary, 'buckets' | 'providers'> & {
  hourly: boolean;
  names: Map<string, string> | undefined;
  metric: Metric;
  indexOf: (provider: string) => number;
}) {
  const t = useTranslations('WorkspaceUsage');
  const format = useFormatter();
  const { value, bucket } = useUsageFormat();
  const [cursor, pointAt] = useState<number | null>(null);
  if (!providers.some((p) => p.total[metricKey(metric)] !== null))
    return <p className="text-body text-muted-foreground">{t('noValues')}</p>;
  const columns = buckets.map((start, i) => ({
    start,
    parts: providers.map((p) => {
      const point = p.points[i];
      return { id: p.provider, amount: point ? pointValue(point, metric) : 0 };
    }),
  }));
  const peak = axisEnd(
    Math.max(0, ...columns.map((c) => c.parts.reduce((sum, p) => sum + (p.amount ?? 0), 0))),
    metric,
  );
  const axis = (n: number) =>
    metric === 'cost'
      ? value(n, 'cost')
      : format.number(n, { notation: 'compact', maximumFractionDigits: 1 });
  const every = Math.ceil(buckets.length / 7);
  const shown = cursor === null ? undefined : columns[cursor];
  return (
    <div
      aria-hidden="true"
      className="grid min-w-0 grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-caption text-muted-foreground tabular-nums"
    >
      <div className="flex h-40 flex-col justify-between text-right">
        {(peak ? GRID : [0]).map((part) => (
          <span key={part} className={cn('leading-none', !peak && 'mt-auto')}>
            {axis(part * peak)}
          </span>
        ))}
      </div>
      <div
        className="relative my-1.5 min-w-0"
        onPointerMove={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          if (!box.width) return;
          const at = Math.floor(((event.clientX - box.left) / box.width) * buckets.length);
          pointAt(Math.max(0, Math.min(buckets.length - 1, at)));
        }}
        onPointerLeave={() => pointAt(null)}
      >
        <div className="absolute inset-0 flex flex-col justify-between">
          {GRID.map((part) => (
            <span key={part} className="h-px w-full bg-border" />
          ))}
        </div>
        <div className="absolute inset-0 flex">
          {columns.map((column, i) => (
            <div
              key={column.start}
              className={cn(
                'flex min-w-0 flex-1 flex-col-reverse items-center gap-0.5 rounded-sm',
                cursor === i && 'bg-hover',
              )}
            >
              {column.parts.map(({ id, amount }) =>
                amount && peak ? (
                  <span
                    key={id}
                    className="w-3/5 max-w-6 min-w-0.5 shrink-0 last:rounded-t-sm"
                    style={{
                      height: `max(2px, calc(${(100 * amount) / peak}% - 2px))`,
                      backgroundColor: color(indexOf(id)),
                    }}
                  />
                ) : null,
              )}
            </div>
          ))}
        </div>
        {shown && cursor !== null ? (
          <div
            className={cn(
              'pointer-events-none absolute top-1 z-10 grid max-w-full gap-1 rounded-lg border border-border bg-background px-3 py-2 text-foreground shadow-surface-2',
              cursor >= buckets.length / 2 ? 'left-1' : 'right-1',
            )}
          >
            <div className="text-muted-foreground">{bucket(shown.start, hourly)}</div>
            {shown.parts.map(({ id, amount }) => (
              <div key={id} className="flex min-w-0 items-center justify-between gap-4">
                <span className="flex min-w-0 items-center gap-1.5">
                  <Swatch index={indexOf(id)} />
                  <span className="truncate">{names?.get(id) ?? id}</span>
                </span>
                <span>{value(amount, metric)}</span>
              </div>
            ))}
          </div>
        ) : null}
      </div>
      <div className="col-start-2 flex min-w-0">
        {buckets.map((start, i) => (
          <span
            key={start}
            className="min-w-0 flex-1 overflow-visible text-center whitespace-nowrap"
          >
            {i % every === 0 ? (
              <span className={cn('-mx-8 inline-block', i % (every * 2) !== 0 && 'max-sm:hidden')}>
                {bucket(start, hourly)}
              </span>
            ) : null}
          </span>
        ))}
      </div>
    </div>
  );
}
