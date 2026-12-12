import type { CorralDefinition } from '@corral/contracts';
import type { RunProjection } from '@corral/core';
import { type RunTrace, traceProviderMetrics } from '@corral/react';
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
  fontWeights,
} from '@corral/react/components';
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
    ['cacheShare', 'cacheShare'],
    ['reasoning', 'reasoning'],
    ['cacheRead', 'cacheRead'],
    ['cacheWrite', 'cacheWrite'],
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
    <section
      aria-labelledby={heading}
      data-testid="trace-provider-metrics"
      className="grid min-w-0 gap-1.5 text-caption"
    >
      <h4 id={heading} className="sr-only">
        {t('heading')}
      </h4>
      {simulated && <p className="text-muted-foreground">{t('simulation')}</p>}
      {rows.map((row) => {
        const metricRows = (group: (typeof metrics)[number][]) =>
          group.map(([key, label]) => (
            <div key={key} className="min-w-0">
              <dt className="text-muted-foreground">{t(label)}</dt>
              <dd className="grid gap-0.5 tabular-nums">
                <span>{displayed(key, row[key].value)}</span>
                <span className="text-muted-foreground">
                  {t('coverage', { reported: row[key].reported, total: row.calls })}
                </span>
              </dd>
            </div>
          ));
        const featured = metrics.slice(0, 3).filter(([key]) => row[key].value !== null);
        const rest = metrics.filter(([key]) => !featured.some(([k]) => k === key));
        return (
          <div key={row.provider ?? ''} className="grid min-w-0 gap-1.5">
            <div className="flex items-baseline justify-between gap-2">
              <h5
                className="min-w-0 break-words"
                style={{ fontVariationSettings: fontWeights.semibold }}
              >
                {row.provider ?? t('providerUnknown')}
              </h5>
              <span className="text-muted-foreground">
                {t('finishedCalls', { count: row.calls })}
              </span>
            </div>
            {featured.length > 0 && (
              <dl className="grid grid-cols-[repeat(auto-fit,minmax(min(6rem,100%),1fr))] gap-2">
                {metricRows(featured)}
              </dl>
            )}
            <Accordion className="min-w-0" collapsible>
              <AccordionItem value="provider-coverage">
                <AccordionTrigger className="text-caption text-muted-foreground">
                  {t('heading')} · {row.provider ?? t('providerUnknown')}
                </AccordionTrigger>
                <AccordionContent>
                  <dl className="grid grid-cols-[repeat(auto-fit,minmax(min(6rem,100%),1fr))] gap-x-3 gap-y-2">
                    {metricRows(rest)}
                  </dl>
                </AccordionContent>
              </AccordionItem>
            </Accordion>
          </div>
        );
      })}
      {externalUnobserved && <p className="text-muted-foreground">{t('externalUnobserved')}</p>}
    </section>
  );
}
