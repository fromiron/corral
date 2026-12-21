import type { RunSnapshot } from '@corral/core';
import { type RunProjection, usageTotals } from '@corral/core';
import {
  type AgentContext,
  type ModelPrices,
  preparedInput,
  type RunTrace,
  reportedInput,
  usageByAgent,
  useExecutionLabel,
  useRunCostText,
} from '@corral/react';
import { Button, EmptyView, fontWeights, Meter, toneColor } from '@corral/react/components';
import { LayoutGrid } from '@corral/react/icons';
import { useId, useMemo } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { consultationNumbers } from './TraceConsultations.tsx';
import { TraceProviderUsage } from './TraceProviderUsage.tsx';
import { traceColors } from './trace-colors.ts';

const semibold = { fontVariationSettings: fontWeights.semibold };

function useTelemetryLabel(projection: RunProjection, snapshot: RunSnapshot) {
  const nameOf = useExecutionLabel(projection, snapshot);
  const advice = useTranslations('Advice');
  return useMemo(() => {
    const labels = new Map<string, string>();
    for (const [id, number] of consultationNumbers(projection)) {
      const parent = projection.executions[id]?.parentExecutionId;
      if (!parent) continue;
      const task = projection.executions[parent]?.taskId;
      const caller = (task && projection.tasks[task]?.label) || nameOf(parent);
      labels.set(id, advice('request', { number }) + ' · ' + caller);
    }
    return (id: string) => (labels.size > 1 ? (labels.get(id) ?? nameOf(id)) : nameOf(id));
  }, [projection, advice, nameOf]);
}

function AgentKey({ name, color }: { name: string; color: string }) {
  return (
    <span className="flex min-w-0 items-center gap-1.5" title={name}>
      <LayoutGrid
        aria-hidden="true"
        size={12}
        strokeWidth={2}
        className="shrink-0"
        style={{ color }}
      />
      <span className="truncate">{name}</span>
    </span>
  );
}

export function TraceContext({
  projection,
  rows,
  snapshot,
}: {
  rows: readonly AgentContext[];
  projection: RunProjection;
  snapshot: RunSnapshot;
}) {
  const t = useTranslations('RunSummary');
  const profile = useTranslations('ProfileEditor');
  const format = useFormatter();
  const nameOf = useTelemetryLabel(projection, snapshot);
  const tone = useMemo(() => traceColors(projection.executionOrder), [projection.executionOrder]);
  const heading = useId();
  if (!rows.length) return null;
  const number = (v: number) => format.number(v, { notation: 'compact', maximumFractionDigits: 1 });
  const firstWindow = rows[0]?.window;
  const sharedWindow =
    firstWindow && rows.every((r) => r.window === firstWindow) ? firstWindow : null;
  if (rows.every((row) => row.tokens === null)) {
    return (
      <section
        aria-labelledby={heading}
        data-testid="trace-context"
        className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1 border-t border-border py-2 text-caption"
      >
        <h3 id={heading} className="text-foreground" style={semibold}>
          {t('context')}
        </h3>
        <span>{t('notRecorded')}</span>
        <ul className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-muted-foreground">
          {rows.map((row) => (
            <li key={row.executionId} data-trace-context={row.executionId}>
              <AgentKey
                name={nameOf(row.executionId)}
                color={tone.get(row.executionId) ?? toneColor('gray')}
              />
            </li>
          ))}
        </ul>
      </section>
    );
  }
  return (
    <section
      aria-labelledby={heading}
      data-testid="trace-context"
      className="@container/context min-w-0 border-t border-border py-2.5"
    >
      <header className="mb-1 flex items-center justify-between gap-2 text-caption text-muted-foreground">
        <h3 id={heading} className="text-foreground" style={semibold}>
          {t('context')}
        </h3>
        {sharedWindow !== null && (
          <span>
            {profile('contextWindow')} · {number(sharedWindow)}
          </span>
        )}
      </header>
      <ul className="grid gap-x-5 gap-y-0.5 @min-[31rem]/context:grid-cols-2">
        {rows.map((row) => {
          const name = nameOf(row.executionId);
          const color = tone.get(row.executionId) ?? toneColor('gray');
          const amount =
            row.tokens === null
              ? null
              : row.measured
                ? number(row.tokens)
                : t('contextEstimate', { tokens: number(row.tokens) });
          const share = row.tokens === null || !row.window ? null : row.tokens / row.window;
          const full =
            amount === null
              ? t('notRecorded')
              : row.window && share !== null
                ? t('contextShare', {
                    used: amount,
                    window: number(row.window),
                    share: format.number(share, {
                      style: 'percent',
                      maximumFractionDigits: share < 0.1 ? 1 : 0,
                    }),
                  })
                : t('contextTokens', { tokens: amount });
          return (
            <li
              key={row.executionId}
              data-trace-context={row.executionId}
              className="grid min-h-5 min-w-0 grid-cols-[minmax(6rem,1fr)_minmax(2rem,1.2fr)_minmax(4ch,max-content)] items-center gap-2 text-caption"
            >
              <AgentKey name={name} color={color} />
              {share !== null && (
                <Meter
                  value={share}
                  color={color}
                  label={name}
                  data-context-share={Math.round(Math.min(share, 1) * 100)}
                />
              )}
              <span
                title={full}
                className={
                  share !== null
                    ? 'text-end tabular-nums'
                    : 'col-span-2 text-end text-muted-foreground tabular-nums'
                }
              >
                <span aria-hidden="true">
                  {amount === null
                    ? t('notRecorded')
                    : sharedWindow || !row.window
                      ? amount
                      : `${amount} / ${number(row.window)}`}
                </span>
                <span className="sr-only">{full}</span>
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function TraceUsage({
  projection,
  snapshot,
  prices,
  trace,
  onOpenUsage,
}: {
  projection: RunProjection;
  snapshot: RunSnapshot;
  prices?: ModelPrices | undefined;
  trace: RunTrace | null;
  onOpenUsage: () => void;
}) {
  const t = useTranslations('RunSummary');
  const usage = useTranslations('Usage');
  const recorded = useTranslations('RequestInputs.external');
  const format = useFormatter();
  const nameOf = useTelemetryLabel(projection, snapshot);
  const costText = useRunCostText();
  const heading = useId();
  const tone = useMemo(() => traceColors(projection.executionOrder), [projection.executionOrder]);
  const totals = useMemo(() => usageTotals(projection), [projection]);
  const estimate = useMemo(() => preparedInput(projection), [projection]);
  const { input, inputUnreported } = useMemo(() => reportedInput(projection), [projection]);
  const agents = useMemo(() => usageByAgent(projection), [projection]);
  if (!totals.requests && !totals.imageCalls)
    return <EmptyView title={t('noUsage')} data-testid="trace-usage" />;
  const output = agents.some((r) => r.reported) ? totals.outputTokens : null;
  const cached = input?.cached ?? null;
  const num = (n: number) => format.number(n);
  const calls = Object.values(projection.modelCalls);
  const turn = calls.length === 1 ? projection.usage[calls[0]!.executionId] : null;
  const acp = turn?.kind === 'external_acp' ? turn : null;
  const sum = input && output !== null ? input.tokens + output : null;
  const whole = acp?.totalTokens ?? sum;
  const parts = [
    {
      key: 'input',
      value: input?.tokens ?? null,
      width: input ? input.tokens - (cached ?? 0) : 0,
      ink: toneColor('blue'),
    },
    { key: 'cached', value: cached, width: cached ?? 0, ink: toneColor('purple') },
    { key: 'output', value: output, width: output ?? 0, ink: toneColor('green') },
  ] as const;
  const cost = costText(projection, prices);
  return (
    <section
      aria-labelledby={heading}
      data-testid="trace-usage"
      className="@container/trace-usage min-w-0"
    >
      <header className="mb-1 flex min-h-7 items-center justify-between gap-2">
        <h3 id={heading} className="text-caption text-muted-foreground" style={semibold}>
          {usage('heading')}
        </h3>
        <Button variant="ghost" size="compact" onClick={onOpenUsage}>
          {t('usageDetails')}
        </Button>
      </header>
      <div className="grid gap-3">
        <div className="grid gap-1.5">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            {whole !== null && (
              <>
                <strong className="text-title tabular-nums">{num(whole)}</strong>
                <span className="text-caption text-muted-foreground">
                  {acp ? t('acpTurnTokens') : recorded('tokens')}
                </span>
              </>
            )}
            {cost && (
              <span data-testid="trace-cost" className="text-caption text-muted-foreground">
                {cost}
              </span>
            )}
          </div>
          {acp && sum !== null && sum !== whole && (
            <p className="text-caption text-muted-foreground">
              {t('acpInputOutput', { count: sum })}
            </p>
          )}
          {whole !== null && whole > 0 && whole === sum && (
            <div
              aria-hidden="true"
              className="flex h-1.5 gap-px overflow-hidden rounded-full bg-muted"
            >
              {parts
                .filter((part) => part.width > 0)
                .map((part) => (
                  <span key={part.key} style={{ flexGrow: part.width, background: part.ink }} />
                ))}
            </div>
          )}
          <dl className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-caption">
            {estimate && (
              <div data-trace-usage="estimate" className="flex flex-wrap items-baseline gap-1">
                <dt className="text-muted-foreground">
                  {usage('estimateTotal', { count: estimate.count })}
                </dt>
                <dd className="tabular-nums">{num(estimate.tokens)}</dd>
              </div>
            )}
            {acp && input && cached !== null && cached <= input.tokens && (
              <div data-trace-usage="uncached" className="flex items-baseline gap-1">
                <dt className="text-muted-foreground">{t('excludingCache')}</dt>
                <dd className="tabular-nums">{num(input.tokens - cached)}</dd>
              </div>
            )}
            {parts.map((part) => (
              <div key={part.key} data-trace-usage={part.key} className="flex items-baseline gap-1">
                <dt className="flex items-center gap-1 text-muted-foreground">
                  <i
                    aria-hidden="true"
                    className="size-1.5 rounded-sm"
                    style={{ background: part.ink }}
                  />
                  {t(part.key === 'cached' ? 'includedCached' : part.key)}
                </dt>
                <dd className="tabular-nums">
                  {part.value === null
                    ? t('notReported')
                    : part.key === 'cached' && input?.cacheShare != null
                      ? usage('cachedShare', {
                          tokens: num(part.value),
                          share: format.number(input.cacheShare, {
                            style: 'percent',
                            maximumFractionDigits: 0,
                          }),
                        })
                      : num(part.value)}
                </dd>
              </div>
            ))}
          </dl>
        </div>
        {agents.length > 0 && (
          <div>
            <h4 className="mb-1.5 flex flex-wrap items-baseline justify-between gap-x-3 text-caption text-muted-foreground">
              <span>{usage('byAgent')}</span>
              <span>{usage('reportedOutput')}</span>
            </h4>
            <ul className="grid grid-cols-[minmax(5.5rem,1fr)_minmax(2rem,1.5fr)_max-content] gap-x-2 gap-y-0.5">
              {agents.map((row) => {
                const name =
                  row.executionId === null ? usage('outsideAgents') : nameOf(row.executionId);
                const ink =
                  row.executionId === null
                    ? toneColor('gray')
                    : (tone.get(row.executionId) ?? toneColor('gray'));
                return (
                  <li
                    key={row.executionId ?? ''}
                    data-trace-usage-agent={row.executionId ?? ''}
                    className="col-span-3 grid min-h-6 min-w-0 grid-cols-subgrid items-center text-caption"
                  >
                    <AgentKey name={name} color={ink} />
                    {row.reported && (
                      <Meter
                        value={row.totals.outputTokens / Math.max(1, totals.outputTokens)}
                        color={ink}
                      />
                    )}
                    <span
                      className={
                        row.reported
                          ? 'text-end tabular-nums'
                          : 'col-span-2 text-end text-muted-foreground'
                      }
                    >
                      {row.reported
                        ? num(row.totals.outputTokens)
                        : row.totals.inFlight
                          ? usage('running')
                          : t('notReported')}
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
        {(totals.unknown > 0 ||
          inputUnreported > 0 ||
          (input?.cached != null && input.cacheUnreported > 0)) && (
          <div className="grid gap-0.5 text-caption text-muted-foreground">
            {totals.unknown > 0 && (
              <p>
                {usage('unknown')} · {totals.unknown}
              </p>
            )}
            {inputUnreported > 0 && <p>{usage('inputUnreported', { count: inputUnreported })}</p>}
            {input?.cached != null && input.cacheUnreported > 0 && (
              <p>{usage('cacheUnreported', { count: input.cacheUnreported })}</p>
            )}
          </div>
        )}
        <TraceProviderUsage projection={projection} snapshot={snapshot} trace={trace} />
      </div>
    </section>
  );
}
