import type { ModelsApi } from '@corral/client';
import type { ProviderQuotaWindow } from '@corral/contracts';
import { AgentAvatar, Button, fontWeights, Meter, providerMark } from '@corral/react/components';
import { useState } from 'react';
import { useFormatter, useNow, useTranslations } from 'use-intl';
import { useReading } from '../../workbench/reading.ts';

const limits = new Map<string, 'fiveHours' | 'weekly' | 'primary' | 'secondary'>([
  ['5h', 'fiveHours'],
  ['7d', 'weekly'],
  ['primary', 'primary'],
  ['secondary', 'secondary'],
] as const);
const measures = new Map<string, 'requests' | 'tokens' | 'inputTokens' | 'outputTokens'>([
  ['Requests', 'requests'],
  ['Tokens', 'tokens'],
  ['Input tokens', 'inputTokens'],
  ['Output tokens', 'outputTokens'],
] as const);
function Limit({ window, now }: { window: ProviderQuotaWindow; now: Date }) {
  const { label, remaining, limit, unit, resetAt } = window;
  const t = useTranslations('WorkspaceUsage');
  const q = useTranslations('ProviderQuota');
  const format = useFormatter();
  const time = limits.get(label);
  const measure = measures.get(label);
  const name = time ? t(time) : measure ? q(`window.${measure}`) : label;
  const unitName = unit === 'requests' || unit === 'tokens' ? q(`window.${unit}`) : unit;
  const ratio = remaining !== null && limit !== null && limit > 0 ? remaining / limit : null;
  const percent =
    ratio === null
      ? null
      : t('remainingPercent', {
          value: format.number(ratio, { style: 'percent', maximumFractionDigits: 1 }),
        });
  const numbers = [
    remaining === null
      ? q('notReported')
      : t('remaining', { value: format.number(remaining), unit: unitName }),
    limit !== null ? t('limit', { value: format.number(limit), unit: unitName }) : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const date = resetAt ? new Date(resetAt) : null;
  const expired = date && date <= now;
  const minutes = date ? Math.floor((date.getTime() - now.getTime()) / 60_000) : 0;
  const components = [
    ['day', Math.floor(minutes / 1440)],
    ['hour', Math.floor((minutes % 1440) / 60)],
    ['minute', minutes % 60],
  ] as const;
  const duration = components
    .filter(([, n]) => n > 0)
    .slice(0, 2)
    .map(([unit, n]) => format.number(n, { style: 'unit', unit, unitDisplay: 'long' }))
    .join(' ');
  const reset = date
    ? q('resetAt', { time: format.dateTime(date, { dateStyle: 'medium', timeStyle: 'short' }) })
    : undefined;
  return (
    <li className="grid min-w-0 gap-1.5">
      <p className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 text-body tabular-nums">
        <span className="min-w-0 text-muted-foreground [overflow-wrap:anywhere]">{name}</span>
        <span className="text-foreground">{percent ?? numbers}</span>
      </p>
      {ratio !== null ? (
        <Meter
          label={name}
          value={ratio}
          aria-valuetext={unit === '%' ? (percent ?? numbers) : [percent, numbers].join(' · ')}
          color={ratio <= 0.1 ? 'var(--warning)' : 'var(--chart-1)'}
        />
      ) : null}
      <p className="flex flex-wrap justify-between gap-x-3 text-caption text-muted-foreground empty:hidden">
        {percent && unit !== '%' ? <span>{numbers}</span> : null}
        {date ? (
          <time
            dateTime={date.toISOString()}
            title={reset}
            className={expired ? 'text-warning' : ''}
          >
            {expired ? t('outdated') : minutes ? t('until', { duration }) : t('underMinute')}
          </time>
        ) : null}
      </p>
    </li>
  );
}

function Provider({
  models,
  id,
  name,
  now,
}: {
  models: ModelsApi;
  id: string;
  name: string;
  now: Date;
}) {
  const [revision, setRevision] = useState(0);
  const read = useReading(id, String(revision), () => models.providerQuota(id));
  const t = useTranslations('WorkspaceUsage');
  const q = useTranslations('ProviderQuota');
  const format = useFormatter();
  const mark = providerMark(id);
  const snapshot = read.state === 'ready' ? read.value : null;
  const quiet = 'text-caption text-muted-foreground';
  return (
    <section
      aria-label={name}
      aria-busy={read.state === 'loading'}
      className="settings-surface flex min-w-0 flex-col gap-3"
    >
      <div className="flex min-w-0 items-center gap-2">
        <AgentAvatar name={name} size={20} {...(mark ? { logo: mark } : {})} />
        <h3
          className="min-w-0 truncate text-body text-foreground"
          style={{ fontVariationSettings: fontWeights.semibold }}
        >
          {name}
        </h3>
        {snapshot?.status === 'reported' ? (
          <time
            dateTime={snapshot.observedAt}
            title={q(`source.${snapshot.source}`)}
            className={`ml-auto shrink-0 ${quiet}`}
          >
            {t('current', {
              time: format.dateTime(new Date(snapshot.observedAt), { timeStyle: 'short' }),
            })}
          </time>
        ) : null}
      </div>
      {read.state === 'loading' ? (
        <p role="status" className={quiet}>
          {q('checking')}
        </p>
      ) : !snapshot || snapshot.status === 'failed' ? (
        <p role="alert" className="flex flex-wrap items-center gap-2 text-caption text-destructive">
          {q('failed')}
          <Button variant="tertiary" size="compact" onClick={() => setRevision((v) => v + 1)}>
            {t('retry')}
          </Button>
        </p>
      ) : snapshot.status === 'unsupported' ? (
        <p className={quiet}>{q('unsupported')}</p>
      ) : snapshot.status === 'not_reported' || !snapshot.windows.length ? (
        <p className={quiet}>{q('notReported')}</p>
      ) : (
        <ul className="grid list-none gap-3 p-0">
          {snapshot.windows.map((w) => (
            <Limit key={JSON.stringify(w)} window={w} now={now} />
          ))}
        </ul>
      )}
    </section>
  );
}

export function UsageLimits({
  models,
  providers,
  provider,
}: {
  models: ModelsApi;
  providers: Map<string, string>;
  provider: string;
}) {
  const now = useNow({ updateInterval: 60_000 });
  const visible = Array.from(providers).filter(([id]) => !provider || provider === id);
  return (
    <div className="@container">
      <div className="grid min-w-0 items-start gap-2 @lg:[&:has(>:nth-child(2))]:grid-cols-2">
        {visible.map(([id, name]) => (
          <Provider key={id} models={models} id={id} name={name} now={now} />
        ))}
      </div>
    </div>
  );
}
