import type { UsageSummary, UsageTotals } from '@corral/contracts';
import {
  AgentAvatar,
  Button,
  fontWeights,
  providerMark,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@corral/react/components';
import { Link } from '@tanstack/react-router';
import { type ReactNode, useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import {
  color,
  type Metric,
  metricKey,
  pointValue,
  Swatch,
  UsageTrend,
  useUsageFormat,
} from './UsageTrend.tsx';

type ReportProps = {
  summary: UsageSummary;
  metric: Metric;
  names: Map<string, string> | undefined;
  sessions: readonly { sessionId: string; title: string }[];
  selectProvider: (id: string) => void;
  onClose: () => void;
};
const strong = { fontVariationSettings: fontWeights.semibold };

export function UsageReport({
  summary,
  metric,
  names,
  sessions,
  selectProvider,
  onClose,
}: ReportProps) {
  const t = useTranslations('WorkspaceUsage');
  const { value, share } = useUsageFormat();
  const format = useFormatter();
  const { total } = summary;
  const key = metricKey(metric);
  const estimate = total.estimatedUsd !== null || total.subscriptionUsd !== null;
  const providers = [...summary.providers].sort((a, b) => a.provider.localeCompare(b.provider));
  const hourly = summary.period === '24h';
  const notices = [
    total.unpriced ? t('unknownPrice', { count: total.unpriced }) : null,
    total.missing ? t('missing', { count: total.missing }) : null,
    total.estimatedTokens ? t('estimatedTokens', { count: total.estimatedTokens }) : null,
    total.subscriptions ? t('subscriptions', { count: total.subscriptions }) : null,
    total.retries ? t('retries', { count: total.retries }) : null,
    total.compactions ? t('compactions', { count: total.compactions }) : null,
  ].filter(Boolean);
  return (
    <div className="grid min-w-0 gap-7 tabular-nums">
      <div className="grid min-w-0 items-start gap-5 md:grid-cols-[minmax(17rem,1fr)_minmax(0,1.75fr)] md:gap-12">
        <section className="grid min-w-0 gap-4">
          <div>
            <p
              className="text-display [overflow-wrap:anywhere]"
              style={{ fontVariationSettings: fontWeights.bold }}
              data-testid="usage-total"
            >
              {total[key] === null
                ? t(metric === 'cost' ? 'noPrice' : 'noTokens')
                : value(total[key], metric)}
            </p>
            <p className="mt-1 text-caption text-muted-foreground">
              {t('counts', { sessions: total.sessions, requests: total.requests })}
            </p>
            {estimate ? (
              <p className="text-caption text-muted-foreground">
                {metric === 'tokens' ? t('cost') + ' · ' : ''}
                {t('priceBasis')}
              </p>
            ) : null}
          </div>
          <ul className="grid min-w-0 max-h-64  list-none gap-1 overflow-y-auto p-0">
            {providers.map(({ provider, total: part }, i) => {
              const name = names?.get(provider) ?? provider;
              const logo = providerMark(provider);
              return (
                <li key={provider} className="min-w-0">
                  <Button
                    variant="ghost"
                    aria-description={t('selectProvider', { provider: name })}
                    onClick={() => selectProvider(provider)}
                    className="h-auto w-full min-w-0 whitespace-normal px-1 py-2 text-left text-foreground"
                  >
                    <span className="grid w-full min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1">
                      <Swatch index={i} />
                      <span className="flex min-w-0 items-center gap-1.5">
                        <AgentAvatar size={20} name={name} {...(logo ? { logo } : {})} />
                        <span className="truncate" style={strong}>
                          {name}
                        </span>
                      </span>
                      <span className="justify-self-end" style={strong}>
                        {value(part[key], metric)}
                      </span>
                      <span className="col-span-2 col-start-2 flex flex-wrap justify-between gap-x-2 text-caption text-muted-foreground">
                        <span>
                          {t('counts', { sessions: part.sessions, requests: part.requests })}
                        </span>
                        <span>{share(part[key], total[key])}</span>
                      </span>
                    </span>
                  </Button>
                </li>
              );
            })}
          </ul>
        </section>
        <UsageTrend
          hourly={hourly}
          names={names}
          buckets={summary.buckets}
          providers={providers}
          metric={metric}
        />
      </div>
      <Composition total={total} metric={metric} />
      {notices.length ? (
        <p className="-mt-3 text-caption text-muted-foreground">{notices.join(' · ')}</p>
      ) : null}
      <Breakdown
        summary={summary}
        metric={metric}
        names={names}
        sessions={sessions}
        onClose={onClose}
      />
      <p className="text-caption text-muted-foreground">
        {t('current', {
          time: format.dateTime(new Date(summary.through), {
            dateStyle: 'medium',
            timeStyle: 'short',
          }),
        })}
      </p>
    </div>
  );
}

function Composition({ total, metric }: { total: UsageTotals; metric: Metric }) {
  const t = useTranslations('WorkspaceUsage');
  const { value, money, share } = useUsageFormat();
  const cost = metric === 'cost';
  const stats: [string, string][] = [
    [
      t(cost ? 'totalsLabel' : 'cost'),
      cost ? value(total.tokens, 'tokens') : value(total.costUsd, 'cost'),
    ],
    ...(cost
      ? ([
          [t('reported'), value(total.reportedUsd, 'cost')],
          [t('priceEstimate'), value(total.estimatedUsd, 'cost')],
          [t('subscription'), value(total.subscriptionUsd, 'cost')],
        ] as [string, string][])
      : ([
          [t('uncached'), value(total.uncached, 'tokens')],
          [t('read'), value(total.read, 'tokens')],
          [t('cacheShare'), share(total.read, total.input)],
        ] as [string, string][])),
    [
      t((total.savingsUsd ?? 0) < 0 ? 'extra' : 'savings'),
      total.savingsUsd === null ? '—' : money(Math.abs(total.savingsUsd)),
    ],
  ];
  const parts = (['uncached', 'read', 'write', 'output', 'other'] as const)
    .map((type, index) => ({
      type,
      amount: cost ? total[`${type}Usd`] : type === 'other' ? null : total[type],
      index,
    }))
    .filter((part) => part.type !== 'other' || part.amount !== null);
  const sum = total[metricKey(metric)];
  if (!cost && sum !== null) {
    const remaining = sum - parts.reduce((n, p) => n + (p.amount ?? 0), 0);
    if (remaining > 0) parts.push({ type: 'other', amount: remaining, index: 4 });
  }
  return (
    <section className="grid min-w-0 gap-6 border-t border-border pt-5">
      <dl className="grid min-w-0 grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
        {stats.map(([name, number]) => (
          <div key={name} className="grid content-between gap-1">
            <dt className="text-caption text-muted-foreground">{name}</dt>
            <dd className="text-subtitle [overflow-wrap:anywhere]" style={strong}>
              {number}
            </dd>
          </div>
        ))}
      </dl>
      <div className="grid min-w-0 gap-2">
        <h3 className="text-body" style={strong}>
          {t(cost ? 'typeCosts' : 'typeTokens')}
        </h3>
        {sum ? (
          <div
            className="flex h-2 min-w-0 overflow-hidden rounded-full bg-active"
            aria-hidden="true"
          >
            {parts.map(({ type, amount, index }) =>
              amount ? (
                <span
                  key={type}
                  className="border-r border-background last:border-0"
                  style={{ width: `${(100 * amount) / sum}%`, backgroundColor: color(index) }}
                />
              ) : null,
            )}
          </div>
        ) : null}
        <ul className="flex list-none flex-wrap gap-x-5 gap-y-2 p-0 text-caption">
          {parts.map(({ type, amount, index }) => (
            <li key={type} className="flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className="size-2 rounded-full"
                style={{ backgroundColor: color(index) }}
              />
              <span className="text-muted-foreground">{t(type)}</span>
              {value(amount, metric)}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

function Breakdown({
  summary,
  metric,
  names,
  sessions,
  onClose,
}: Omit<ReportProps, 'selectProvider'>) {
  const t = useTranslations('WorkspaceUsage');
  const hourly = summary.period === '24h';
  const [by, group] = useState<'models' | 'period' | 'conversations'>('models');
  const { value, share, bucket } = useUsageFormat();
  const field = metricKey(metric);
  const titles = new Map(sessions.map((s) => [s.sessionId, s.title]));
  const rows: {
    key: string;
    label: ReactNode;
    provider?: string;
    total: Pick<UsageTotals, 'requests' | 'tokens' | 'costUsd'>;
  }[] =
    by === 'period'
      ? summary.buckets
          .flatMap((date, i) =>
            summary.providers.flatMap((p) => {
              const point = p.points[i];
              if (!point) return [];
              return {
                key: JSON.stringify([p.provider, date]),
                label: bucket(date, hourly),
                provider: p.provider,
                total: {
                  requests: point.requests,
                  tokens: pointValue(point, 'tokens'),
                  costUsd: pointValue(point, 'cost'),
                },
              };
            }),
          )
          .reverse()
      : by === 'models'
        ? summary.models.map((m) => ({
            key: JSON.stringify([m.provider, m.modelId]),
            provider: m.provider,
            label: m.modelId,
            total: m.total,
          }))
        : summary.conversations.map((c) => {
            const title = titles.get(c.sessionId);
            return {
              key: c.sessionId,
              label: title ? (
                <Link
                  to="/sessions/$sessionId"
                  params={{ sessionId: c.sessionId }}
                  className="text-emphasis hover:underline"
                  onClick={onClose}
                  aria-label={t('openConversation', { title })}
                >
                  {title}
                </Link>
              ) : (
                t('unavailableSession')
              ),
              total: c.total,
            };
          });
  if (by !== 'period') rows.sort((a, b) => (b.total[field] ?? -1) - (a.total[field] ?? -1));
  const first =
    by === 'period' ? (hourly ? 'time' : 'date') : by === 'models' ? 'model' : 'session';
  return (
    <section className="grid min-w-0 gap-3">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-body" style={strong}>
          {t('breakdown')}
        </h3>
        <fieldset className="flex min-w-0 flex-wrap gap-1" aria-label={t('breakdown')}>
          {(['models', 'period', 'conversations'] as const).map((id) => (
            <Button
              key={id}
              variant="ghost"
              size="compact"
              onClick={() => group(id)}
              aria-pressed={by === id}
              className="aria-pressed:bg-foreground/[0.08] aria-pressed:text-foreground"
            >
              {t(id === 'period' ? (hourly ? 'hourly' : 'daily') : id)}
            </Button>
          ))}
        </fieldset>
      </header>
      {rows.length === 0 ? (
        <p className="text-body text-muted-foreground">{t('noHistory')}</p>
      ) : (
        <div className="min-w-0 overflow-x-auto">
          <Table aria-label={t('breakdown')} className="w-full">
            <TableHeader>
              <TableRow>
                <TableHead>{t(first)}</TableHead>
                <TableHead className="text-right">{t(metric)}</TableHead>
                <TableHead className="text-right">{t('share')}</TableHead>
                <TableHead className="hidden text-right sm:table-cell">
                  {t(metric === 'cost' ? 'tokens' : 'cost')}
                </TableHead>
                <TableHead className="hidden text-right sm:table-cell">{t('requests')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows
                .slice(0, by === 'conversations' ? 10 : rows.length)
                .map(({ label, key, provider, total }, i) => (
                  <TableRow key={key} index={i}>
                    <TableCell className="min-w-24 whitespace-normal [overflow-wrap:anywhere]">
                      <div>{label}</div>
                      {provider ? (
                        <p className="text-caption text-muted-foreground">
                          {names?.get(provider) ?? provider}
                        </p>
                      ) : null}
                    </TableCell>
                    <TableCell className="text-right">{value(total[field], metric)}</TableCell>
                    <TableCell className="text-right text-muted-foreground">
                      {share(total[field], summary.total[field])}
                    </TableCell>
                    <TableCell className="hidden text-right text-muted-foreground sm:table-cell">
                      {metric === 'cost'
                        ? value(total.tokens, 'tokens')
                        : value(total.costUsd, 'cost')}
                    </TableCell>
                    <TableCell className="hidden text-right text-muted-foreground sm:table-cell">
                      {value(total.requests, 'tokens')}
                    </TableCell>
                  </TableRow>
                ))}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  );
}
