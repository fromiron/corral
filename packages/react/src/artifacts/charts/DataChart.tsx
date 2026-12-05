import type { DataChartBlock } from '@corral/contracts';
import { type ReactNode, useId } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  pattern,
  patterns,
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
import { Elevated } from '../../lib/elevated.tsx';
import { fontWeights } from '../../lib/font-weight.ts';
import { ChartFrame } from './ChartFrame.tsx';
import { type VisualBlockLabels, visualBlockLabels } from './labels.ts';
import {
  type ChartRow,
  type ChartVariant,
  chartItems,
  chartRows,
  chartVariant,
  formatNumber,
  MAX_SERIES,
  seriesColor,
  seriesKey,
} from './series.ts';

export interface DataChartProps {
  block: DataChartBlock;
  variant?: ChartVariant;
  labels?: Partial<VisualBlockLabels>;
}

const TICK = { fill: 'var(--muted-foreground)', fontSize: 12 };
const MARGIN = { top: 4, right: 8, bottom: 0, left: 0 };
const DASHES = [undefined, '6 4', '2 3', '10 3 2 3', '1 5'];
const TEXTURES = [patterns.diagonal, patterns.horizontal, patterns.crosshatch, patterns.vertical];
const STROKE = { strokeWidth: 1.5, color: 'var(--card)', opacity: 0.4 } as const;
const textureFills = TEXTURES.map((texture) => pattern({ ...texture, ...STROKE }));
const textureIndex = (index: number) => (index > 0 ? (index - 1) % TEXTURES.length : undefined);

export const barFill = (index: number) => {
  const at = textureIndex(index);
  const definition = at === undefined ? undefined : textureFills[at];
  return definition ? { color: seriesColor(index), definition } : seriesColor(index);
};

function Swatch({ variant, index }: { variant: ChartVariant; index: number }) {
  const id = `swatch-${useId().replace(/[^A-Za-z0-9]/g, '')}`;
  const color = seriesColor(index);
  if (variant !== 'bar')
    return (
      <svg aria-hidden width={16} height={12} className="shrink-0">
        <line
          x1={0}
          x2={16}
          y1={6}
          y2={6}
          stroke={color}
          strokeWidth={1.5}
          strokeDasharray={DASHES[index]}
        />
      </svg>
    );
  const at = textureIndex(index);
  const texture = at === undefined ? undefined : TEXTURES[at];
  return (
    <svg aria-hidden width={12} height={12} className="shrink-0">
      <rect width={12} height={12} rx={2} fill={color} />
      {texture ? (
        <>
          <defs>
            <pattern
              id={id}
              width={texture.width}
              height={texture.height}
              patternUnits="userSpaceOnUse"
              patternTransform={`rotate(${'rotation' in texture ? texture.rotation : 0})`}
            >
              {[texture.path].flat().map((path) => (
                <path
                  key={path}
                  d={path}
                  stroke={STROKE.color}
                  strokeOpacity={STROKE.opacity}
                  strokeWidth={STROKE.strokeWidth}
                />
              ))}
            </pattern>
          </defs>
          <rect width={12} height={12} rx={2} fill={`url(#${id})`} />
        </>
      ) : null}
    </svg>
  );
}

export function SeriesKey({
  variant,
  entries,
}: {
  variant: ChartVariant;
  entries: readonly { name: string; index: number }[];
}) {
  if (entries.length < 2) return null;
  return (
    <ul className="flex flex-wrap gap-x-3 gap-y-1 text-caption text-muted-foreground">
      {entries.map(({ name, index }) => (
        <li key={seriesKey(index)} className="flex min-w-0 items-center gap-1.5">
          <Swatch variant={variant} index={index} />
          <span className="truncate">{name}</span>
        </li>
      ))}
    </ul>
  );
}

export function ChartTooltip({ active, payload, label }: Partial<TooltipContentProps>) {
  if (!active || !payload?.length) return null;
  return (
    <Elevated offset={2} className="flex min-w-32 flex-col gap-1 rounded-xl px-3 py-2 text-caption">
      <p className="text-foreground" style={{ fontVariationSettings: fontWeights.semibold }}>
        {label}
      </p>
      {payload.map((entry) => (
        <p key={String(entry.dataKey)} className="flex items-center gap-2">
          <span
            aria-hidden
            className="size-2 shrink-0 rounded-sm"
            style={{ backgroundColor: entry.color }}
          />
          <span className="min-w-0 flex-1 truncate text-muted-foreground">{entry.name}</span>
          <span className="text-foreground tabular-nums">
            {typeof entry.value === 'number' ? formatNumber(entry.value) : entry.value}
          </span>
        </p>
      ))}
    </Elevated>
  );
}

function SeriesPicture({
  variant,
  series,
  rows,
}: {
  variant: ChartVariant;
  series: DataChartBlock['series'];
  rows: ChartRow[];
}) {
  const chart = {
    data: rows,
    responsive: true,
    accessibilityLayer: false,
    margin: MARGIN,
    style: { width: '100%', height: '100%' },
  };
  const axes: ReactNode[] = [
    <CartesianGrid key="grid" stroke="var(--border)" vertical={false} />,
    <Tooltip
      key="tooltip"
      content={ChartTooltip}
      cursor={{ fill: 'var(--hover)', stroke: 'var(--border)' }}
      isAnimationActive={false}
    />,
    <XAxis
      key="x"
      dataKey="item"
      tick={TICK}
      tickLine={false}
      axisLine={{ stroke: 'var(--border)' }}
    />,
    <YAxis key="y" width="auto" tick={TICK} tickLine={false} axisLine={false} />,
  ];
  if (variant === 'bar')
    return (
      <BarChart {...chart}>
        {axes}
        {series.map(({ name }, index) => (
          <Bar
            key={seriesKey(index)}
            dataKey={seriesKey(index)}
            name={name}
            fill={barFill(index)}
            radius={[4, 4, 0, 0]}
            maxBarSize={32}
            isAnimationActive={false}
          />
        ))}
      </BarChart>
    );
  if (variant === 'area')
    return (
      <AreaChart {...chart}>
        {axes}
        {series.map(({ name }, index) => (
          <Area
            key={seriesKey(index)}
            dataKey={seriesKey(index)}
            name={name}
            type="linear"
            stroke={seriesColor(index)}
            strokeDasharray={DASHES[index]}
            strokeWidth={1.5}
            fill={seriesColor(index)}
            fillOpacity={0.12}
            connectNulls
            isAnimationActive={false}
          />
        ))}
      </AreaChart>
    );
  return (
    <LineChart {...chart}>
      {axes}
      {series.map(({ name }, index) => (
        <Line
          key={seriesKey(index)}
          dataKey={seriesKey(index)}
          name={name}
          type="linear"
          stroke={seriesColor(index)}
          strokeDasharray={DASHES[index]}
          strokeWidth={1.5}
          dot={false}
          activeDot={{ r: 3 }}
          connectNulls
          isAnimationActive={false}
        />
      ))}
    </LineChart>
  );
}

function SeriesTable({
  series,
  rows,
  labels,
}: {
  series: DataChartBlock['series'];
  rows: ChartRow[];
  labels: VisualBlockLabels;
}) {
  return (
    <Table size="compact">
      <TableHeader>
        <TableRow>
          <TableHead>{labels.item}</TableHead>
          {series.map(({ name }, index) => (
            <TableHead key={seriesKey(index)} className="text-right">
              {name}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row, index) => (
          <TableRow key={row.item} index={index}>
            <TableCell>{row.item}</TableCell>
            {series.map((_, column) => {
              const value = row[seriesKey(column)];
              return (
                <TableCell key={seriesKey(column)} className="text-right tabular-nums">
                  {typeof value === 'number' ? formatNumber(value) : ''}
                </TableCell>
              );
            })}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export function DataChart({ block, variant, labels: partial }: DataChartProps) {
  const labels = visualBlockLabels(partial);
  const items = chartItems(block.series);
  const rows = chartRows(block.series, items);
  const drawn = block.series.slice(0, MAX_SERIES);
  const hidden = block.series.length - drawn.length;
  const shape = variant ?? chartVariant(items);
  return (
    <ChartFrame
      title={block.title}
      provenance={block.provenance}
      labels={labels}
      empty={items.length === 0}
      summary={labels.chartSummary(block.title, block.series.length, items.length)}
      picture={<SeriesPicture variant={shape} series={drawn} rows={rows} />}
      legend={
        <SeriesKey variant={shape} entries={drawn.map(({ name }, index) => ({ name, index }))} />
      }
      table={<SeriesTable series={block.series} rows={rows} labels={labels} />}
      note={hidden > 0 ? labels.moreSeries(hidden) : null}
    />
  );
}
