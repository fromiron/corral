import type { UsagePoint, UsageSummary } from '@corral/contracts';
import { fontWeights } from '@corral/react/components';
import { useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';

export type Metric = 'cost' | 'tokens';
export const metricKey = (metric: Metric) => (metric === 'cost' ? 'costUsd' : 'tokens');
export const pointValue = (point: UsagePoint, metric: Metric) =>
  point.requests ? point[metricKey(metric)] : 0;
export const color = (i: number) => `var(--chart-${[1, 5, 2, 4, 3][i % 5]})`;
const dashes = [undefined, '7 4', '2 4', '10 4 2 4', '1 5'];
export function Swatch({ index }: { index: number }) {
  return (
    <svg aria-hidden="true" width={18} height={12} className="shrink-0">
      <line
        x1="0"
        x2="18"
        y1="6"
        y2="6"
        strokeWidth="2.5"
        stroke={color(index)}
        strokeDasharray={dashes[index % 5]}
      />
    </svg>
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

export function UsageTrend({
  metric,
  buckets,
  providers,
  hourly,
  names,
}: Pick<UsageSummary, 'buckets' | 'providers'> & {
  hourly: boolean;
  names: Map<string, string> | undefined;
  metric: Metric;
}) {
  const t = useTranslations('WorkspaceUsage');
  const { value, bucket } = useUsageFormat();
  const [cursor, pointAt] = useState<number | null>(null);
  const series = providers.map((p) => ({
    id: p.provider,
    points: p.points.map((b) => pointValue(b, metric)),
  }));
  const peak = axisEnd(
    series.reduce((v, s) => Math.max(v, ...s.points.map((p) => p ?? 0)), 0),
    metric,
  );
  const x = (i: number) => (1000 * i) / (buckets.length - 1);
  const y = (v: number) => (peak ? 200 - (200 * v) / peak : 200);
  const label = (index: number) => bucket(buckets[index] ?? '', hourly);
  const selected = cursor !== null && cursor < buckets.length ? cursor : null;
  return (
    <section className="grid min-w-0 content-start gap-4">
      <h3 className="text-body" style={{ fontVariationSettings: fontWeights.semibold }}>
        {t(metric === 'cost' ? 'costTrend' : 'tokensTrend')}
      </h3>
      {providers.some((p) => p.total[metricKey(metric)] !== null) ? (
        <div
          className="grid min-w-0 grid-cols-[auto_1fr] gap-x-3 gap-y-2 text-caption text-muted-foreground tabular-nums"
          aria-hidden="true"
        >
          <div className="flex h-48 flex-col justify-between text-right">
            {(peak ? [1, 0.75, 0.5, 0.25, 0] : [0]).map((n) => (
              <span key={n} className={peak ? '' : 'mt-auto'}>
                {value(metric === 'tokens' ? Math.round(n * peak) : n * peak, metric)}
              </span>
            ))}
          </div>
          <div
            className="relative my-2 min-w-0"
            onPointerMove={(e) => {
              const b = e.currentTarget.getBoundingClientRect();
              if (b.width)
                pointAt(
                  Math.max(
                    0,
                    Math.min(
                      buckets.length - 1,
                      Math.round(((e.clientX - b.left) / b.width) * (buckets.length - 1)),
                    ),
                  ),
                );
            }}
            onPointerLeave={() => pointAt(null)}
          >
            <svg
              className="absolute inset-0 size-full overflow-visible"
              viewBox="0 0 1000 200"
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              {[0, 50, 100, 150, 200].map((v) => (
                <line
                  key={v}
                  y1={v}
                  y2={v}
                  x1={0}
                  x2={1000}
                  vectorEffect="non-scaling-stroke"
                  stroke="var(--border)"
                />
              ))}
              {series.map(({ id, points }, index) => {
                const path = points
                  .map((v, i) =>
                    v === null
                      ? ''
                      : `${i === 0 || points[i - 1] === null ? 'M' : 'L'}${x(i)} ${y(v)}${(i === 0 || points[i - 1] === null) && (i === points.length - 1 || points[i + 1] === null) ? 'h0.1' : ''}`,
                  )
                  .join(' ');
                return (
                  <path
                    key={id}
                    d={path}
                    stroke={color(index)}
                    strokeWidth={2}
                    fill="none"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeDasharray={dashes[index % 5]}
                    vectorEffect="non-scaling-stroke"
                  />
                );
              })}
              {selected === null ? null : (
                <line
                  x1={x(selected)}
                  x2={x(selected)}
                  y1="0"
                  y2="200"
                  stroke="var(--muted-foreground)"
                  strokeDasharray="3 3"
                  vectorEffect="non-scaling-stroke"
                />
              )}
            </svg>
            {selected === null ? null : (
              <div
                className={`pointer-events-none absolute top-1 z-10 grid max-h-full max-w-full gap-1 overflow-hidden rounded-lg border border-border bg-background px-3 py-2 text-foreground shadow-sm ${x(selected) > 500 ? 'left-0' : 'right-0'}`}
              >
                <div className="text-muted-foreground">{label(selected)}</div>
                {series.map(({ id, points }, i) => (
                  <div key={id} className="flex min-w-0 items-center justify-between gap-3">
                    <span className="flex min-w-0 items-center gap-1">
                      <Swatch index={i} />
                      <span className="truncate">{names?.get(id) ?? id}</span>
                    </span>
                    <span>{value(points[selected] ?? null, metric)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className="col-start-2 flex min-w-0 flex-wrap justify-between">
            <span>{label(0)}</span>
            <span className="hidden sm:block">{label(Math.floor(buckets.length / 2))}</span>
            <span>{label(buckets.length - 1)}</span>
          </div>
        </div>
      ) : (
        <p className="text-body text-muted-foreground">{t('noValues')}</p>
      )}
    </section>
  );
}
