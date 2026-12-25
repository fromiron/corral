import type { UsageSummary, UsageTotals } from '@corral/contracts';
import {
  Button,
  Collapse,
  cn,
  DisclosureChevron,
  focusRing,
  fontWeights,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@corral/react/components';
import { Link } from '@tanstack/react-router';
import { type ReactNode, useId, useState } from 'react';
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
};
const strong = { fontVariationSettings: fontWeights.semibold };

export function UsageReport({
  summary,
  names,
  sessions,
  selectProvider,
}: Omit<ReportProps, 'metric'> & { selectProvider: (id: string) => void }) {
  const t = useTranslations('WorkspaceUsage');
  const { value } = useUsageFormat();
  const format = useFormatter();
  const { total } = summary;
  const [chosen, choose] = useState<Metric>();
  const metric = chosen ?? (total.costUsd ? 'cost' : 'tokens');
  const [detailed, setDetailed] = useState(false);
  const details = useId();
  const order = [...summary.availableProviders].sort((a, b) => a.localeCompare(b));
  const indexOf = (provider: string) => Math.max(0, order.indexOf(provider));
  const providers = [...summary.providers].sort((a, b) => a.provider.localeCompare(b.provider));
  const notices = [
    total.missing ? t('missing', { count: total.missing }) : null,
    total.estimatedTokens ? t('estimatedTokens', { count: total.estimatedTokens }) : null,
    total.subscriptions ? t('subscriptions', { count: total.subscriptions }) : null,
    total.retries ? t('retries', { count: total.retries }) : null,
    total.compactions ? t('compactions', { count: total.compactions }) : null,
  ].filter(Boolean);
  const figures = [
    {
      id: 'cost',
      text: total.costUsd === null ? t('noPrice') : value(total.costUsd, 'cost'),
      note: [
        total.estimatedUsd !== null || total.subscriptionUsd !== null ? t('priceBasis') : t('cost'),
        total.costUsd !== null && total.unpriced
          ? t('unknownPrice', { count: total.unpriced })
          : null,
      ]
        .filter(Boolean)
        .join(' · '),
    },
    {
      id: 'tokens',
      text: total.tokens === null ? t('noTokens') : `${format.number(total.tokens)} ${t('tokens')}`,
      note: t('counts', { sessions: total.sessions, requests: total.requests }),
    },
  ] as const;
  return (
    <>
      <div className="settings-surface flex min-w-0 flex-col gap-5">
        <div className="flex min-w-0 flex-wrap items-end justify-between gap-x-6 gap-y-3">
          <fieldset
            aria-label={t('used')}
            className="-mx-2 -mt-1 flex min-w-0 flex-wrap gap-x-2 gap-y-1"
          >
            {(total.costUsd ? figures : figures.toReversed()).map(({ id, text, note }) => (
              <button
                key={id}
                type="button"
                aria-pressed={metric === id}
                onClick={() => choose(id)}
                className={cn(
                  'flex min-w-0 cursor-pointer flex-col items-start rounded-lg px-2 py-1 text-left transition-colors hover:bg-hover motion-reduce:transition-none',
                  metric === id ? 'text-foreground' : 'text-muted-foreground',
                  focusRing,
                )}
              >
                <span
                  className="text-title tabular-nums [overflow-wrap:anywhere]"
                  style={strong}
                  data-testid={`usage-total-${id}`}
                >
                  {text}
                </span>
                <span className="text-caption text-muted-foreground">{note}</span>
              </button>
            ))}
          </fieldset>
          {providers.length > 1 ? (
            <ul className="flex min-w-0 list-none flex-wrap gap-x-1 p-0">
              {providers.map(({ provider }) => {
                const name = names?.get(provider) ?? provider;
                return (
                  <li key={provider}>
                    <Button
                      variant="ghost"
                      size="compact"
                      aria-description={t('selectProvider', { provider: name })}
                      onClick={() => selectProvider(provider)}
                    >
                      <Swatch index={indexOf(provider)} />
                      {name}
                    </Button>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </div>
        <UsageTrend
          hourly={summary.period === '24h'}
          names={names}
          buckets={summary.buckets}
          providers={providers}
          metric={metric}
          indexOf={indexOf}
        />
        <div>
          <button
            type="button"
            aria-expanded={detailed}
            aria-controls={details}
            onClick={() => setDetailed(!detailed)}
            className={cn(
              'flex cursor-pointer items-center gap-1.5 rounded-lg text-caption text-muted-foreground hover:text-foreground',
              focusRing,
            )}
          >
            {t('details')}
            <DisclosureChevron open={detailed} />
          </button>
          <Collapse id={details} open={detailed} hideWhenClosed>
            <div className="flex min-w-0 flex-col gap-3 pt-4">
              <Composition total={total} metric={metric} />
              <p className="text-caption text-muted-foreground">
                {[
                  ...notices,
                  t('current', {
                    time: format.dateTime(new Date(summary.through), {
                      dateStyle: 'medium',
                      timeStyle: 'short',
                    }),
                  }),
                ].join(' · ')}
              </p>
            </div>
          </Collapse>
        </div>
      </div>
      <Breakdown summary={summary} metric={metric} names={names} sessions={sessions} />
    </>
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
    <section className="grid min-w-0 gap-6 tabular-nums">
      <dl className="grid min-w-0 grid-cols-2 gap-4 sm:grid-cols-3">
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

function Breakdown({ summary, metric, names, sessions }: ReportProps) {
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
    <section aria-label={t('breakdown')} className="mt-3 grid min-w-0 gap-2 tabular-nums">
      <fieldset className="flex min-w-0 flex-wrap gap-0.5" aria-label={t('breakdown')}>
        {(['models', 'period', 'conversations'] as const).map((id) => (
          <Button
            key={id}
            variant="ghost"
            size="compact"
            onClick={() => group(id)}
            aria-pressed={by === id}
            className="px-2 aria-pressed:bg-active aria-pressed:text-foreground"
          >
            {t(id === 'period' ? (hourly ? 'hourly' : 'daily') : id)}
          </Button>
        ))}
      </fieldset>
      {rows.length === 0 ? (
        <p className="text-body text-muted-foreground">{t('noHistory')}</p>
      ) : (
        <div className="settings-box overflow-x-auto">
          <Table aria-label={t('breakdown')} className="w-full">
            <TableHeader>
              <TableRow>
                <TableHead>{t(first)}</TableHead>
                <TableHead className="hidden sm:table-cell">{t('share')}</TableHead>
                <TableHead className="text-right">{t(metric)}</TableHead>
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
                    <TableCell className="hidden text-muted-foreground sm:table-cell">
                      <span className="flex items-center gap-2">
                        <span aria-hidden="true" className="h-1 w-16 rounded-full bg-active">
                          <span
                            className="block h-full rounded-full bg-[var(--chart-1)]"
                            style={{
                              width: `${(100 * (total[field] ?? 0)) / (summary.total[field] || 1)}%`,
                            }}
                          />
                        </span>
                        {share(total[field], summary.total[field])}
                      </span>
                    </TableCell>
                    <TableCell className="text-right text-foreground">
                      {value(total[field], metric)}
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
