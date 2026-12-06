import type { MetricCompareBlock } from '@corral/contracts';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Tooltip,
  type TooltipContentProps,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui/table.tsx';
import { ChartFrame } from './ChartFrame.tsx';
import { barFill, ChartTooltip, SeriesKey } from './DataChart.tsx';
import { type VisualBlockLabels, visualBlockLabels } from './labels.ts';
import { CHART_HEIGHT, formatValue, metricChange, metricProvenance } from './series.ts';

export interface MetricCompareProps {
  block: MetricCompareBlock;
  labels?: Partial<VisualBlockLabels>;
}

type Metric = MetricCompareBlock['metrics'][number];
const TICK = { fill: 'var(--muted-foreground)', fontSize: 12 };

const share = (value: number | null, scale: number) =>
  value === null || scale === 0 ? null : (Math.abs(value) / scale) * 100;

const shownValue = (amount: number | null, unit: string, labels: VisualBlockLabels) =>
  amount === null ? labels.notMeasured : formatValue(amount, unit);

function MetricTooltip({
  active,
  payload,
  label,
  labels,
}: Partial<TooltipContentProps> & { labels: VisualBlockLabels }) {
  const metric = payload?.[0]?.payload?.metric as Metric | undefined;
  if (!metric) return null;
  return (
    <ChartTooltip
      active={active}
      label={label}
      payload={(payload ?? []).map((entry) => ({
        ...entry,
        value: shownValue(
          entry.dataKey === 'base' ? metric.base : metric.head,
          metric.unit,
          labels,
        ),
      }))}
    />
  );
}

function MetricPicture({ metrics, labels }: { metrics: Metric[]; labels: VisualBlockLabels }) {
  const rows = metrics.map((metric) => {
    const scale = Math.max(Math.abs(metric.base ?? 0), Math.abs(metric.head ?? 0));
    return {
      item: metric.name,
      metric,
      base: share(metric.base, scale),
      head: share(metric.head, scale),
    };
  });
  return (
    <BarChart
      data={rows}
      layout="vertical"
      responsive
      accessibilityLayer={false}
      margin={{ top: 0, right: 8, bottom: 0, left: 0 }}
      style={{ width: '100%', height: '100%' }}
    >
      <CartesianGrid stroke="var(--border)" horizontal={false} />
      <Tooltip
        content={(props) => <MetricTooltip {...props} labels={labels} />}
        cursor={{ fill: 'var(--hover)' }}
        isAnimationActive={false}
      />
      <XAxis type="number" domain={[0, 100]} hide />
      <YAxis
        type="category"
        dataKey="item"
        width="auto"
        tick={TICK}
        tickLine={false}
        axisLine={{ stroke: 'var(--border)' }}
      />
      <Bar
        dataKey="base"
        name={labels.base}
        fill={barFill(2)}
        radius={[0, 4, 4, 0]}
        maxBarSize={12}
        isAnimationActive={false}
      />
      <Bar
        dataKey="head"
        name={labels.head}
        fill={barFill(0)}
        radius={[0, 4, 4, 0]}
        maxBarSize={12}
        isAnimationActive={false}
      />
    </BarChart>
  );
}

function MetricTable({ metrics, labels }: { metrics: Metric[]; labels: VisualBlockLabels }) {
  const value = (amount: number | null, unit: string) => shownValue(amount, unit, labels);
  return (
    <Table size="compact">
      <TableHeader>
        <TableRow>
          <TableHead>{labels.metric}</TableHead>
          <TableHead className="text-right">{labels.base}</TableHead>
          <TableHead className="text-right">{labels.head}</TableHead>
          <TableHead className="text-right">{labels.change}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {metrics.map((metric, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: metric names may repeat; rows never move.
          <TableRow key={`${metric.name}-${index}`} index={index}>
            <TableCell>{metric.name}</TableCell>
            <TableCell className="text-right tabular-nums">
              {value(metric.base, metric.unit)}
            </TableCell>
            <TableCell className="text-right tabular-nums">
              {value(metric.head, metric.unit)}
            </TableCell>
            <TableCell className="text-right tabular-nums">
              {metricChange(metric, labels)}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export function MetricCompare({ block, labels: partial }: MetricCompareProps) {
  const labels = visualBlockLabels(partial);
  return (
    <ChartFrame
      title={block.title}
      provenance={metricProvenance(block.provenance)}
      labels={labels}
      empty={block.metrics.length === 0}
      defaultView="table"
      table={<MetricTable metrics={block.metrics} labels={labels} />}
      summary={labels.metricSummary(block.title, block.metrics.length)}
      height={Math.min(CHART_HEIGHT, Math.max(80, block.metrics.length * 44 + 16))}
      picture={<MetricPicture metrics={block.metrics} labels={labels} />}
      legend={
        <SeriesKey
          variant="bar"
          entries={[
            { name: labels.base, index: 2 },
            { name: labels.head, index: 0 },
          ]}
        />
      }
    />
  );
}
