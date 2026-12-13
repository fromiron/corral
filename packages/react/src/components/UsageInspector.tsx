import { usageOutsideModelCalls, usageTotals } from '@corral/core';
import { useId } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { useStore } from 'zustand';
import { useAgentName } from '../run/advisor.ts';
import type { ModelPrices } from '../run/cost.ts';
import { useRunCostText } from '../run/cost-text.ts';
import { useRunDisplay } from '../run/display.tsx';
import type { RunSessionStore } from '../run/session.ts';
import { usageByAgent } from '../run/usage-by-agent.ts';
import { preparedInput, reportedInput } from '../run/usage-input.ts';
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from './index.ts';

// Runs have no usage budget (product contract §9): this shows what was used, never a limit.

/** `prices`: list prices per model (the local server's catalog); without them, no estimate. */
export function UsageInspector({
  session,
  prices,
  headed = true,
}: {
  session: RunSessionStore;
  prices?: ModelPrices | undefined;
  /** Show the heading. Inside a tab whose label already says Usage, the region keeps the name. */
  headed?: boolean;
}) {
  const t = useTranslations('Usage');
  const external = useTranslations('ExternalAgents');
  const format = useFormatter();
  const headingId = useId();
  const projection = useRunDisplay(session, (s) => s.projection);
  const definition = useStore(session, (s) => s.definition);
  // A conversation's own Outrider is named by the one word, never by its stored name.
  const nameOf = useAgentName(definition);
  const costText = useRunCostText();
  if (!projection || !definition) return null;
  const totals = usageTotals(projection);
  // Read as the Overview's usage detail reads it (chat-widgets-contract.md).
  const { input, inputUnreported } = reportedInput(projection);
  const limits = projection.limits ?? definition.limits;
  const usd = (micros: number) =>
    format.number(micros / 1_000_000, {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: 2,
      maximumFractionDigits: 6,
    });
  const roleOf = (executionId: string) => {
    const nodeId = projection.executions[executionId]?.nodeId;
    return nodeId && definition.nodes.some((node) => node.id === nodeId)
      ? nameOf(nodeId)
      : t('unknownRole');
  };
  const labelOf = nameOf;
  // Each agent's share, counted as the totals above are, so the rows add up to them.
  const agents = usageByAgent(projection);
  const estimate = preparedInput(projection);
  const calls = Object.values(projection.modelCalls);
  const others = usageOutsideModelCalls(projection);
  const imageNo = new Map(
    others.filter((r) => r.kind === 'image').map((r, index) => [r.usageId, index + 1]),
  );
  const spawns = projection.executionOrder.filter(
    (id) => projection.executions[id]?.parentExecutionId,
  ).length;
  return (
    <Card
      role="region"
      {...(headed ? { 'aria-labelledby': headingId } : { 'aria-label': t('heading') })}
    >
      {headed ? (
        <CardHeader>
          <h3 id={headingId}>
            <CardTitle>{t('heading')}</CardTitle>
          </h3>
        </CardHeader>
      ) : null}
      <CardContent className="flex flex-col gap-3">
        <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1">
          <dt>{t('outputTokens')}</dt>
          <dd>
            {agents.some((agent) => agent.reported)
              ? t('tokens', { count: totals.outputTokens })
              : t('usageUnknown')}
          </dd>
          <dt>{t('requests')}</dt>
          <dd>{totals.requests}</dd>
          {estimate && (
            <>
              <dt>{t('estimateTotal', { count: estimate.count })}</dt>
              <dd>{t('tokens', { count: estimate.tokens })}</dd>
            </>
          )}
          {input ? (
            <>
              <dt>{t('inputTokens')}</dt>
              <dd>{t('tokens', { count: input.tokens })}</dd>
              <dt>{t('cachedInput')}</dt>
              <dd>
                {input.cached == null
                  ? t('cacheNotReported')
                  : input.cacheShare == null
                    ? t('tokens', { count: input.cached })
                    : t('cachedShare', {
                        tokens: format.number(input.cached),
                        share: format.number(input.cacheShare, {
                          style: 'percent',
                          maximumFractionDigits: 0,
                        }),
                      })}
              </dd>
            </>
          ) : null}
          {totals.inFlight > 0 ? (
            <>
              <dt>{t('inFlight')}</dt>
              <dd>{totals.inFlight}</dd>
            </>
          ) : null}
          {totals.unknown > 0 ? (
            <>
              <dt>{t('unknown')}</dt>
              <dd>{totals.unknown}</dd>
            </>
          ) : null}
          {totals.imageCalls > 0 ? (
            <>
              <dt>{t('imageCost')}</dt>
              <dd>{usd(totals.imageCostMicros)}</dd>
              {totals.imageCostUnknown > 0 ? (
                <>
                  <dt>{t('imageCostUnknown')}</dt>
                  <dd>{totals.imageCostUnknown}</dd>
                </>
              ) : null}
            </>
          ) : null}
          <dt>{t('spawns')}</dt>
          <dd>
            {spawns} / {limits.maxSpawns}
          </dd>
        </dl>
        {inputUnreported > 0 || (input && input.cached != null && input.cacheUnreported > 0) ? (
          <div className="flex flex-col gap-1 text-muted-foreground">
            {/* Calls that did not report a figure, never counted as zero. */}
            {inputUnreported > 0 ? <p>{t('inputUnreported', { count: inputUnreported })}</p> : null}
            {input && input.cached != null && input.cacheUnreported > 0 ? (
              <p>{t('cacheUnreported', { count: input.cacheUnreported })}</p>
            ) : null}
          </div>
        ) : null}
        {prices ? (
          <p data-testid="cost-estimate" className="text-muted-foreground">
            {costText(projection, prices)}
          </p>
        ) : null}
        {agents.length ? (
          <Table aria-label={t('byAgent')}>
            <TableHeader>
              <TableRow>
                <TableHead>{t('agent')}</TableHead>
                <TableHead className="text-right">{t('reportedOutput')}</TableHead>
                <TableHead className="text-right">{t('requestCount')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {agents.map((row, index) => (
                <TableRow
                  key={row.nodeId ?? ''}
                  index={index}
                  data-usage-agent={row.nodeId ?? undefined}
                >
                  <TableCell className="text-foreground">
                    {row.nodeId === null ? t('outsideAgents') : labelOf(row.nodeId)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {row.reported
                      ? t('tokens', { count: row.totals.outputTokens })
                      : row.totals.inFlight > 0
                        ? t('running')
                        : t('noInformation')}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{row.totals.requests}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : null}
        {calls.length + others.length > 0 ? (
          <Accordion type="multiple" className="w-full">
            <AccordionItem value="requests">
              <AccordionTrigger>{t('byRequest')}</AccordionTrigger>
              <AccordionContent>
                <ul className="mt-1 flex flex-col gap-1">
                  {calls.map((call, index) => {
                    const output = call.usage?.outputTokens ?? null;
                    const input =
                      call.finished &&
                      call.certainty !== 'estimated' &&
                      call.certainty !== 'unknown'
                        ? call.usage?.inputTokens
                        : null;
                    const prepared = call.preparedInput;
                    const running =
                      output === null &&
                      !call.finished &&
                      !['succeeded', 'failed', 'cancelled'].includes(
                        projection.executions[call.executionId]?.status ?? '',
                      );
                    return (
                      <li key={call.modelCallId} data-testid={`usage-call-${call.modelCallId}`}>
                        <span>
                          {t('requestName', { role: roleOf(call.executionId), number: index + 1 })}
                        </span>{' '}
                        ·{' '}
                        {output !== null
                          ? t('tokens', { count: output })
                          : t(running ? 'running' : 'usageUnknown')}
                        {prepared && (
                          <div className="flex flex-wrap gap-x-3 gap-y-1 text-caption text-muted-foreground tabular-nums">
                            <span>
                              {t('estimateRow', {
                                count: prepared.estimatedInputTokens,
                                method: t(
                                  prepared.measurement === 'usage-anchor-v2'
                                    ? 'priorUsage'
                                    : 'density',
                                ),
                              })}
                            </span>
                            <span>
                              {t('reportedRow', {
                                value: input == null ? t('usageUnknown') : format.number(input),
                              })}
                            </span>
                          </div>
                        )}
                        <Diagnostics label={t('diagnostics')} ids={[call.modelCallId]} />
                      </li>
                    );
                  })}
                  {others.map((record) => (
                    <li key={record.usageId} data-testid={`usage-record-${record.usageId}`}>
                      <span>
                        {record.kind === 'image'
                          ? t('imageRequestName', { number: imageNo.get(record.usageId) ?? 0 })
                          : record.kind === 'external_acp'
                            ? external('kind')
                            : t('teamChoice')}
                      </span>{' '}
                      ·{' '}
                      {record.kind === 'image'
                        ? record.costMicros === null
                          ? t('imageCostNotReported')
                          : usd(record.costMicros)
                        : record.outputTokens === null
                          ? t('usageUnknown')
                          : t('tokens', { count: record.outputTokens })}
                      <Diagnostics label={t('diagnostics')} ids={[record.usageId]} />
                    </li>
                  ))}
                </ul>
              </AccordionContent>
            </AccordionItem>
          </Accordion>
        ) : null}
      </CardContent>
    </Card>
  );
}

function Diagnostics({ label, ids }: { label: string; ids: string[] }) {
  return (
    <details className="text-muted-foreground">
      <summary className="cursor-pointer">{label}</summary>
      <code className="select-text break-all">{ids.join(' · ')}</code>
    </details>
  );
}
