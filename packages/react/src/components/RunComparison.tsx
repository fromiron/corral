import type { RunProjection } from '@corral/core';
import { type ReactNode, useId, useMemo, useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { diffLines } from '../artifacts/diff.ts';
import { type CompareKey, compareRuns } from '../run/compare.ts';
import { estimateRunCost, type ModelPrices } from '../run/cost.ts';
import { requestOpen } from '../run/transcript.ts';
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
  Button,
  Card,
  CardAction,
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
import { usePresenceWord } from './PresenceBadge.tsx';
import { ReasoningSummary } from './ReasoningSummary.tsx';
import { SafeMarkdown } from './SafeMarkdown.tsx';

export interface ComparedRun {
  projection: RunProjection;
  /** The Corral's name, when known. */
  name: string | null;
  /** The final output text; null when the run produced none or its body is gone. */
  output: string | null;
  released?: boolean;
}

/** Two runs side by side: the eval report's figures and the two outputs. */
export function RunComparison({
  a,
  b,
  prices,
  nameAs = (_run, name) => name,
  outputAction,
}: {
  a: ComparedRun;
  b: ComparedRun;
  prices?: ModelPrices | undefined;
  nameAs?: (run: ComparedRun, name: ReactNode) => ReactNode;
  outputAction?: (run: ComparedRun) => ReactNode;
}) {
  const t = useTranslations('Compare');
  const tr = useTranslations('Reasoning');
  const tStatus = usePresenceWord();
  const format = useFormatter();
  const tableId = useId();
  const outputsId = useId();
  const [showDiff, setShowDiff] = useState(false);
  const rows = compareRuns(a.projection, b.projection);
  const diff = useMemo(
    () =>
      showDiff && a.output !== null && b.output !== null ? diffLines(a.output, b.output) : null,
    [showDiff, a.output, b.output],
  );

  const value = (key: CompareKey, v: string | number | null) => {
    if (v === null) return '—';
    if (key === 'elapsed' && typeof v === 'number')
      return t('seconds', { value: Math.round(v / 100) / 10 });
    if (key === 'status') return tStatus(String(v));
    if (key === 'mode') return t(`mode.${v}`);
    return typeof v === 'number' ? format.number(v) : v;
  };
  const cost = (run: ComparedRun) => {
    if (!prices) return null;
    const e = estimateRunCost(run.projection, prices);
    if (e.pricedCalls > 0)
      return format.number(e.usd, {
        style: 'currency',
        currency: 'USD',
        maximumFractionDigits: e.usd < 1 ? 4 : 2,
      });
    if (e.subscriptionCalls > 0) return t('subscription');
    return e.simulated ? t('simulated') : '—';
  };

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Card>
        <CardHeader>
          <h3 id={tableId}>
            <CardTitle>{t('figures')}</CardTitle>
          </h3>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <Table aria-labelledby={tableId} className="table-fixed">
            <TableHeader>
              <TableRow>
                <TableHead className="w-1/3" />
                {[a, b].map((run) => (
                  <TableHead key={run.projection.runId} scope="col" className="align-top">
                    <div className="break-words">{nameAs(run, run.name ?? t('unnamedRun'))}</div>
                    {run.projection.startedAt ? (
                      <time
                        dateTime={run.projection.startedAt}
                        className="block text-caption text-muted-foreground"
                      >
                        {format.dateTime(new Date(run.projection.startedAt), {
                          dateStyle: 'short',
                          timeStyle: 'medium',
                        })}
                      </time>
                    ) : null}
                    <Accordion className="w-full">
                      <AccordionItem value={run.projection.runId} highlight="trigger">
                        <AccordionTrigger className="font-mono">
                          {run.projection.runId.length > 12
                            ? `${run.projection.runId.slice(0, 4)}…${run.projection.runId.slice(-6)}`
                            : run.projection.runId}
                        </AccordionTrigger>
                        <AccordionContent>
                          <code className="block break-all">{run.projection.runId}</code>
                        </AccordionContent>
                      </AccordionItem>
                    </Accordion>
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row, index) => {
                const numeric = !['status', 'mode', 'models'].includes(row.key);
                const cellClass = `break-words align-top ${numeric ? 'text-right tabular-nums' : ''}`;
                return (
                  <TableRow
                    key={row.key}
                    index={index}
                    className={row.differs ? 'bg-primary/10' : undefined}
                    data-differs={row.differs}
                  >
                    <TableHead scope="row" className="break-keep align-top">
                      {t(`row.${row.key}`)}
                    </TableHead>
                    <TableCell className={cellClass}>{value(row.key, row.a)}</TableCell>
                    <TableCell className={cellClass}>{value(row.key, row.b)}</TableCell>
                  </TableRow>
                );
              })}
              {prices ? (
                <TableRow index={rows.length}>
                  <TableHead scope="row" className="break-keep align-top">
                    {t('row.cost')}
                  </TableHead>
                  <TableCell className="break-words text-right align-top tabular-nums">
                    {cost(a)}
                  </TableCell>
                  <TableCell className="break-words text-right align-top tabular-nums">
                    {cost(b)}
                  </TableCell>
                </TableRow>
              ) : null}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Accordion className="w-full">
        <AccordionItem value="reasoning">
          <AccordionTrigger>{tr('appliedHeading')}</AccordionTrigger>
          <AccordionContent>
            <div className="mt-2 grid gap-3 md:grid-cols-2">
              {[a, b].map((run) => (
                <div key={run.projection.runId}>
                  <h4>
                    <CardTitle>{run.name ?? t('unnamedRun')}</CardTitle>
                  </h4>
                  <ul className="flex flex-col gap-2">
                    {Object.values(run.projection.modelCalls).map((call) => (
                      <li key={call.modelCallId}>
                        <span>
                          {run.projection.executions[call.executionId]?.nodeId} · {
                            call.modelCallId
                          }{' '}
                        </span>
                        <ReasoningSummary
                          call={call}
                          open={requestOpen(run.projection, call.modelCallId)}
                        />
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </AccordionContent>
        </AccordionItem>
      </Accordion>
      <Card role="region" aria-labelledby={outputsId}>
        <CardHeader>
          <h3 id={outputsId}>
            <CardTitle>{t('outputs')}</CardTitle>
          </h3>
          {a.output !== null && b.output !== null ? (
            <CardAction>
              <Button
                type="button"
                variant="tertiary"
                aria-pressed={showDiff}
                onClick={() => setShowDiff(!showDiff)}
              >
                {showDiff ? t('sideBySide') : t('showDiff')}
              </Button>
            </CardAction>
          ) : null}
        </CardHeader>
        <CardContent>
          {diff ? (
            <pre className="overflow-x-auto font-mono">
              {diff.map((line, i) => (
                <div
                  // biome-ignore lint/suspicious/noArrayIndexKey: positional diff rows
                  key={i}
                  data-diff={line.kind}
                  className={
                    line.kind === 'added'
                      ? 'bg-success/15'
                      : line.kind === 'removed'
                        ? 'bg-danger/15 line-through'
                        : undefined
                  }
                >
                  {line.kind === 'added' ? '+ ' : line.kind === 'removed' ? '- ' : '  '}
                  {line.text}
                </div>
              ))}
            </pre>
          ) : (
            <div className="grid gap-3 md:grid-cols-2">
              {[a, b].map((run) => (
                <Card key={run.projection.runId}>
                  <CardHeader>
                    <h4>{nameAs(run, <CardTitle>{run.name ?? t('unnamedRun')}</CardTitle>)}</h4>
                    {outputAction ? <CardAction>{outputAction(run)}</CardAction> : null}
                  </CardHeader>
                  <CardContent className="max-h-[60vh] overflow-auto">
                    {run.output === null ? (
                      <p className="text-muted-foreground">
                        {run.released ? t('released') : t('noOutput')}
                      </p>
                    ) : (
                      <SafeMarkdown text={run.output} />
                    )}
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
