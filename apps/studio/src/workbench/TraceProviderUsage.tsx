import type { CorralDefinition } from '@corral/contracts';
import type { RunProjection } from '@corral/core';
import { type RunTrace, traceProviderMetrics } from '@corral/react';
import { Card, CardContent, CardHeader, CardTitle } from '@corral/react/components';
import { useId, useMemo } from 'react';
import { useFormatter, useTranslations } from 'use-intl';

export function TraceProviderUsage({
  projection,
  definition,
  trace,
}: {
  projection: RunProjection;
  definition: CorralDefinition;
  trace: RunTrace | null;
}) {
  const t = useTranslations('TraceProviderUsage');
  const format = useFormatter();
  const heading = useId();
  const { rows, externalUnobserved, simulated } = useMemo(
    () => traceProviderMetrics(projection, definition, trace),
    [projection, definition, trace],
  );
  if (rows.length === 0 && !externalUnobserved && !simulated) return null;

  const metrics = [
    ['firstTextMs', 'firstText'],
    ['outputRate', 'outputRate'],
    ['reasoning', 'reasoning'],
    ['cacheRead', 'cacheRead'],
    ['cacheWrite', 'cacheWrite'],
    ['cacheShare', 'cacheShare'],
  ] as const;
  const displayed = (key: (typeof metrics)[number][0], value: number | null) => {
    if (value === null) return t('notReported');
    if (key === 'firstTextMs')
      return t('milliseconds', { value: format.number(value, { maximumFractionDigits: 0 }) });
    if (key === 'outputRate')
      return t('tokensPerSecond', { value: format.number(value, { maximumFractionDigits: 1 }) });
    if (key === 'cacheShare')
      return format.number(value, { style: 'percent', maximumFractionDigits: 1 });
    return format.number(value);
  };

  return (
    <Card role="region" aria-labelledby={heading} data-testid="trace-provider-metrics">
      <CardHeader>
        <h3 id={heading}>
          <CardTitle>{t('heading')}</CardTitle>
        </h3>
      </CardHeader>
      <CardContent className="grid gap-3">
        {simulated ? <p className="text-body text-muted-foreground">{t('simulation')}</p> : null}
        {rows.length ? (
          <ul className="grid gap-3 divide-y divide-border">
            {rows.map((row) => (
              <li key={row.provider ?? ''} className="grid gap-2 pb-3 last:pb-0">
                <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                  <h4 className="min-w-0 break-words text-subtitle font-medium">
                    {row.provider ?? t('providerUnknown')}
                  </h4>
                  <span className="text-caption text-muted-foreground">
                    {t('finishedCalls', { count: row.calls })}
                  </span>
                </div>
                <dl className="grid grid-cols-2 gap-x-3 gap-y-2 @min-[36rem]/summary:grid-cols-3 @min-[55rem]/summary:grid-cols-6">
                  {metrics.map(([key, label]) => (
                    <div key={key} className="grid content-start gap-0.5">
                      <dt className="text-caption text-muted-foreground">{t(label)}</dt>
                      <dd className="grid gap-0.5 text-body tabular-nums">
                        <span>{displayed(key, row[key].value)}</span>
                        <span className="text-caption text-muted-foreground">
                          {t('coverage', { reported: row[key].reported, total: row.calls })}
                        </span>
                      </dd>
                    </div>
                  ))}
                </dl>
              </li>
            ))}
          </ul>
        ) : null}
        {externalUnobserved ? (
          <p className="text-body text-muted-foreground">{t('externalUnobserved')}</p>
        ) : null}
      </CardContent>
    </Card>
  );
}
