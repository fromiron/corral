import type { ModelsApi } from '@corral/client';
import type { ProviderQuotaWindow } from '@corral/contracts';
import {
  AgentAvatar,
  Banner,
  BannerDescription,
  BannerTitle,
  Button,
  fontWeights,
  Meter,
  providerMark,
} from '@corral/react/components';
import { type ReactNode, useState } from 'react';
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
  return (
    <li className="grid min-w-0 gap-3 rounded-xl border border-border p-4 sm:grid-cols-[minmax(14rem,1fr)_2fr] sm:items-center sm:gap-6">
      <div className="grid min-w-0 gap-1 [overflow-wrap:anywhere]">
        <p className="text-body">{name}</p>
        {percent ? (
          <p
            className="text-title tabular-nums"
            style={{ fontVariationSettings: fontWeights.semibold }}
          >
            {percent}
          </p>
        ) : null}
        {unit !== '%' || !percent ? (
          <p className="text-caption text-muted-foreground">{numbers}</p>
        ) : null}
      </div>
      <div className="grid gap-2">
        {ratio !== null ? (
          <Meter
            label={name}
            value={ratio}
            aria-valuetext={unit === '%' ? (percent ?? numbers) : [percent, numbers].join(' · ')}
            color={ratio <= 0.1 ? 'var(--warning)' : 'var(--chart-1)'}
            className="h-3"
          />
        ) : null}
        {date ? (
          <p className="flex flex-wrap justify-between gap-x-3 text-caption text-muted-foreground">
            <time dateTime={date.toISOString()}>
              {q('resetAt', {
                time: format.dateTime(date, { dateStyle: 'medium', timeStyle: 'short' }),
              })}
            </time>
            {expired ? (
              <span className="text-warning">{t('outdated')}</span>
            ) : (
              <span>{minutes ? t('until', { duration }) : t('underMinute')}</span>
            )}
          </p>
        ) : null}
      </div>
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
  return (
    <section className="grid min-w-0 gap-3" aria-busy={read.state === 'loading'}>
      <div className="flex flex-col gap-1 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-3">
        <h3
          className="flex min-w-0 items-center gap-2 text-subtitle"
          style={{ fontVariationSettings: fontWeights.semibold }}
        >
          <AgentAvatar name={name} size={24} {...(mark ? { logo: mark } : {})} />
          <span className="min-w-0 [overflow-wrap:anywhere]">{name}</span>
        </h3>
        {snapshot && (snapshot.status === 'reported' || snapshot.status === 'not_reported') ? (
          <p className="text-caption text-muted-foreground">
            {q(`source.${snapshot.source}`)} ·{' '}
            {q('observedAt', {
              time: format.dateTime(new Date(snapshot.observedAt), {
                dateStyle: 'medium',
                timeStyle: 'short',
              }),
            })}
          </p>
        ) : null}
      </div>
      {read.state === 'loading' ? (
        <p role="status">{q('checking')}</p>
      ) : !snapshot || snapshot.status === 'failed' ? (
        <Banner status="error">
          <BannerTitle>{q('failed')}</BannerTitle>
          <BannerDescription>
            {q('failedNext')}{' '}
            <Button variant="tertiary" size="compact" onClick={() => setRevision((v) => v + 1)}>
              {t('retry')}
            </Button>
          </BannerDescription>
        </Banner>
      ) : snapshot.status === 'unsupported' ? (
        <p className="text-body text-muted-foreground">{q('unsupported')}</p>
      ) : snapshot.status === 'not_reported' || !snapshot.windows.length ? (
        <p className="text-body text-muted-foreground">{q('notReported')}</p>
      ) : (
        <ul className="grid list-none gap-2 p-0">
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
  connect,
}: {
  models: ModelsApi;
  providers: Map<string, string>;
  provider: string;
  connect: ReactNode;
}) {
  const t = useTranslations('WorkspaceUsage');
  const now = useNow({ updateInterval: 60_000 });
  const visible = Array.from(providers).filter(([id]) => !provider || provider === id);
  return visible.length ? (
    <div className="grid min-w-0 gap-9">
      {visible.map(([id, name]) => (
        <Provider key={id} models={models} id={id} name={name} now={now} />
      ))}
    </div>
  ) : (
    <div className="grid justify-items-center gap-4 py-16">
      <p>{t('noProviders')}</p>
      {connect}
    </div>
  );
}
