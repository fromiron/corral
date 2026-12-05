import type { DataChartBlock, MetricCompareBlock, ProofProvenance } from '@corral/contracts';
import type { VisualBlockLabels } from './labels.ts';

const SERIES_COLORS = [
  'var(--chart-1)',
  'var(--chart-2)',
  'var(--chart-3)',
  'var(--chart-4)',
  'var(--chart-5)',
] as const;
export const MAX_SERIES = SERIES_COLORS.length;
export const CHART_HEIGHT = 240;
export const DIAGRAM_MAX_HEIGHT = 360;
export const SHOWN_BLOCKS = 3;

export type ChartVariant = 'bar' | 'line' | 'area';
export type ChartRow = { item: string } & Record<string, string | number | null>;
type Series = DataChartBlock['series'];
type Metric = MetricCompareBlock['metrics'][number];

export const seriesKey = (index: number) => `s${index}`;
export const seriesColor = (index: number): string => SERIES_COLORS[index % MAX_SERIES] as string;

export function chartItems(series: Series): string[] {
  const items = new Set<string>();
  for (const { points } of series) for (const point of points) items.add(point.label);
  return [...items];
}

export function chartRows(series: Series, items: readonly string[]): ChartRow[] {
  return items.map((item) => {
    const row: ChartRow = { item };
    series.forEach(({ points }, index) => {
      row[seriesKey(index)] = points.find((point) => point.label === item)?.value ?? null;
    });
    return row;
  });
}

export const chartVariant = (items: readonly string[]): ChartVariant =>
  items.length > 12 ? 'line' : 'bar';

const numbers = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const percents = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });

export const formatNumber = (value: number) => numbers.format(value);

export function formatValue(value: number, unit: string) {
  const amount = formatNumber(value);
  if (!unit) return amount;
  return unit === '%' ? `${amount}%` : `${amount} ${unit}`;
}

export function metricChange({ base, head, unit }: Metric, labels: VisualBlockLabels) {
  if (base === null || head === null) return labels.notCompared;
  const delta = head - base;
  if (delta === 0) return labels.noChange;
  const sign = delta > 0 ? '+' : '−';
  const amount = `${sign}${formatValue(Math.abs(delta), unit)}`;
  if (base === 0) return amount;
  return `${amount} (${sign}${percents.format(Math.abs(delta / base) * 100)}%)`;
}

export function metricProvenance(provenance: ProofProvenance): ProofProvenance {
  if (provenance.kind !== 'observed' && provenance.kind !== 'stale') return provenance;
  return provenance.sourceKind === 'verification_report' ||
    provenance.sourceKind === 'artifact_version'
    ? provenance
    : { kind: 'agent_summary' };
}
