import type { CorralDefinition, ReasoningPolicy } from '@corral/contracts';
import type { RunProjection } from '@corral/core';
import { Fragment, type ReactNode, useId, useMemo, useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { diffLines } from '../artifacts/diff.ts';
import { GitBranch } from '../icons.ts';
import { fontWeights } from '../lib/font-weight.ts';
import { agentName } from '../run/advisor.ts';
import {
  type CheckVerdict,
  type CompareKey,
  compareRuns,
  definitionDifferences,
  forkShape,
  type RunCheckLine,
} from '../run/compare.ts';
import { estimateRunCost, type ModelPrices } from '../run/cost.ts';
import { requestOpen } from '../run/transcript.ts';
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
  Badge,
  Button,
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
import { usePresenceWord } from './PresenceBadge.tsx';
import { ReasoningSummary } from './ReasoningSummary.tsx';
import { SafeMarkdown } from './SafeMarkdown.tsx';

export interface RunEvidence {
  changes: { path: string; status: 'added' | 'modified' | 'deleted' | 'type_changed' }[] | null;
  checks: RunCheckLine[] | null;
}

export interface ComparedRun {
  projection: RunProjection;
  /** What the run is called here: its conversation and number, or its team. */
  name: string | null;
  request?: string | null;
  /** The final output text; null when the run produced none or its body is gone. */
  output: string | null;
  released?: boolean;
  definition?: CorralDefinition | null;
  evidence?: RunEvidence | undefined;
}

const SHOWN_FILES = 5;
const VERDICT_COLOR = { pass: 'green', fail: 'red', inconclusive: 'amber', none: 'gray' } as const;
const FILE_MARK = { added: '+', modified: '~', deleted: '−', type_changed: '~' } as const;
const GRID = 'grid grid-cols-1 gap-x-6 md:grid-cols-[minmax(0,11rem)_minmax(0,1fr)_minmax(0,1fr)]';
const ROW = 'col-span-full grid grid-cols-subgrid gap-y-1.5 border-t border-border py-3';
const LABEL = 'text-caption text-muted-foreground';

function DiffBlock({ before, after }: { before: string; after: string }) {
  const lines = useMemo(() => diffLines(before, after), [before, after]);
  return (
    <pre className="whitespace-pre-wrap break-words font-mono text-caption">
      {lines.map((line, i) => (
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
  );
}

/** Two runs side by side: where they split, what each left, the two outputs, then the figures. */
export function RunComparison({
  a,
  b,
  prices,
  nameAs = (_run, name) => name,
  changesAction,
  checkAs = (_run, verdict) => verdict,
}: {
  a: ComparedRun;
  b: ComparedRun;
  prices?: ModelPrices | undefined;
  nameAs?: (run: ComparedRun, name: ReactNode) => ReactNode;
  changesAction?: (run: ComparedRun) => ReactNode;
  checkAs?: (run: ComparedRun, verdict: ReactNode, label: string) => ReactNode;
}) {
  const t = useTranslations('Compare');
  const tr = useTranslations('Reasoning');
  const ta = useTranslations('Advice');
  const tStatus = usePresenceWord();
  const format = useFormatter();
  const tableId = useId();
  const outputsId = useId();
  const evidenceId = useId();
  const [showDiff, setShowDiff] = useState(false);

  const rerunOf = (run: ComparedRun) =>
    run.projection.branchedFrom?.artifactVersionId === null ? run.projection.branchedFrom : null;
  const originOf = (run: ComparedRun) => run.projection.forkedFrom?.runId ?? rerunOf(run)?.runId;
  const reversed = originOf(a) === b.projection.runId;
  const [left, right] = reversed ? [b, a] : [a, b];
  const runs = [left, right] as const;
  const forked = right.projection.forkedFrom?.runId === left.projection.runId;
  const rerun = !forked && rerunOf(right)?.runId === left.projection.runId ? rerunOf(right) : null;
  const derived = forked || !!rerun;
  const shape = forked && right.definition ? forkShape(right.projection, right.definition) : null;
  const differences =
    forked && left.definition && right.definition
      ? definitionDifferences(left.definition, right.definition)
      : null;
  const stepName = (nodeId: string) => agentName(right.definition, nodeId, ta('advisor'));
  const nameOf = (run: ComparedRun) => run.name ?? t('unnamedRun');
  const tagOf = (run: ComparedRun) =>
    derived ? t(run === left ? 'role.original' : forked ? 'role.fork' : 'role.again') : nameOf(run);
  const sharedRequest = left.request && left.request === right.request ? left.request : null;
  const withEvidence = runs.some((run) => run.evidence);
  const checkRows = [
    ...new Map(
      runs.flatMap((run) => run.evidence?.checks ?? []).map((line) => [line.id, line.name]),
    ),
  ];
  const checksUnread = runs.some((run) => run.evidence && run.evidence.checks === null);

  const rows = compareRuns(left.projection, right.projection);
  const value = (key: CompareKey, v: string | number | null) => {
    if (v === null) return '—';
    if (key === 'elapsed' && typeof v === 'number')
      return t('seconds', { value: Math.round(v / 100) / 10 });
    if (key === 'status') return tStatus(String(v));
    if (key === 'mode') return t(`mode.${v}`);
    return typeof v === 'number' ? format.number(v) : v;
  };
  const figure = (key: CompareKey, run: ComparedRun) => {
    const row = rows.find((item) => item.key === key);
    return row ? value(key, run === left ? row.a : row.b) : '—';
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
  const policy = (reasoning: ReasoningPolicy | null) =>
    reasoning === null
      ? t('unset')
      : reasoning.mode === 'fixed'
        ? tr.has(`level.${reasoning.level}`)
          ? tr(`level.${reasoning.level}`)
          : reasoning.level
        : t('providerDefault');
  const started = (run: ComparedRun) =>
    run.projection.startedAt ? (
      <time dateTime={run.projection.startedAt}>
        {format.dateTime(new Date(run.projection.startedAt), {
          dateStyle: 'short',
          timeStyle: 'medium',
        })}
      </time>
    ) : null;
  const tag = (run: ComparedRun) => <span className={`${LABEL} md:sr-only`}>{tagOf(run)}</span>;
  const verdict = (run: ComparedRun, id: string, name: string) => {
    const lines = run.evidence?.checks;
    if (!lines) return <span className="text-muted-foreground">{t('noRecord')}</span>;
    const found: CheckVerdict = lines.find((line) => line.id === id)?.verdict ?? 'none';
    const word = t(`verdict.${found}`);
    return checkAs(
      run,
      <Badge variant="dot" color={VERDICT_COLOR[found]} data-verdict={found}>
        {word}
      </Badge>,
      t('checkLink', { check: name, verdict: word }),
    );
  };

  return (
    <div className="flex min-w-0 flex-col gap-8">
      <section aria-labelledby={evidenceId} className={GRID}>
        <h3 id={evidenceId} className="sr-only">
          {t('evidence')}
        </h3>
        {shape ? (
          <div data-part="split" className={`${ROW} border-t-0 pt-0`}>
            <div className={LABEL}>{t('split')}</div>
            <div className="flex min-w-0 flex-col gap-2 md:col-span-2">
              <p
                className="flex flex-wrap items-center gap-x-2 gap-y-1 text-title"
                style={{ fontVariationSettings: fontWeights.semibold }}
              >
                <GitBranch aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                {t('forkedAt', { step: stepName(shape.at) })}
                {shape.filesFromThen ? <Badge>{t('filesFromThen')}</Badge> : null}
              </p>
              {shape.carried.length || shape.after.length ? (
                <dl className="flex flex-wrap gap-x-8 gap-y-1 text-body">
                  {(
                    [
                      ['carried', shape.carried],
                      ['after', shape.after],
                    ] as const
                  ).map(([key, steps]) =>
                    steps.length ? (
                      <div key={key} className="flex min-w-0 flex-col">
                        <dt className={LABEL}>{t(key)}</dt>
                        <dd className="break-words">{steps.map(stepName).join(' · ')}</dd>
                      </div>
                    ) : null,
                  )}
                </dl>
              ) : null}
            </div>
          </div>
        ) : null}
        {rerun ? (
          <div data-part="split" className={`${ROW} border-t-0 pt-0`}>
            <div className={LABEL}>{t('split')}</div>
            <p
              className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-title md:col-span-2"
              style={{ fontVariationSettings: fontWeights.semibold }}
            >
              <GitBranch aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
              {t('rerun')}
              <Badge>{t(rerun.kind === 'checkpoint' ? 'filesFromThen' : 'filesNow')}</Badge>
            </p>
          </div>
        ) : null}
        {differences && (differences.roles.length || differences.other) ? (
          <div data-part="definition" className={ROW}>
            <div className={LABEL}>{t('definitionChanged')}</div>
            <ul className="flex min-w-0 flex-col gap-1 text-body md:col-span-2">
              {differences.roles.map((difference) => (
                <Fragment key={difference.roleId}>
                  {difference.instructions ? (
                    <li>
                      <Accordion className="-mx-3 w-[calc(100%+1.5rem)]">
                        <AccordionItem value={difference.roleId} highlight="trigger">
                          <AccordionTrigger>
                            {t('roleField', {
                              role: difference.role,
                              field: t('field.instructions'),
                            })}
                          </AccordionTrigger>
                          <AccordionContent>
                            <DiffBlock {...difference.instructions} />
                          </AccordionContent>
                        </AccordionItem>
                      </Accordion>
                    </li>
                  ) : null}
                  {difference.model ? (
                    <li>
                      {t('fromTo', {
                        role: difference.role,
                        field: t('field.model'),
                        ...difference.model,
                      })}
                    </li>
                  ) : null}
                  {difference.reasoning ? (
                    <li>
                      {t('fromTo', {
                        role: difference.role,
                        field: t('field.reasoning'),
                        before: policy(difference.reasoning.before),
                        after: policy(difference.reasoning.after),
                      })}
                    </li>
                  ) : null}
                </Fragment>
              ))}
              {differences.other ? (
                <li className="text-muted-foreground">{t('definitionOther')}</li>
              ) : null}
            </ul>
          </div>
        ) : null}
        {sharedRequest ? (
          <div data-part="request" className={shape ? ROW : `${ROW} border-t-0 pt-0`}>
            <div className={LABEL}>{t('request')}</div>
            <p className="line-clamp-3 whitespace-pre-line break-words text-body md:col-span-2">
              {sharedRequest}
            </p>
          </div>
        ) : null}
        <div className={shape || sharedRequest ? ROW : `${ROW} border-t-0 pt-0`}>
          <div className="max-md:hidden" />
          {runs.map((run) => (
            <div
              key={run.projection.runId}
              data-part="run"
              data-run={run.projection.runId}
              className="flex min-w-0 flex-col gap-0.5 max-md:py-1"
            >
              {derived ? <span className={LABEL}>{tagOf(run)}</span> : null}
              <h4
                className="break-words text-body"
                style={{ fontVariationSettings: fontWeights.semibold }}
              >
                {nameAs(run, nameOf(run))}
              </h4>
              <p className={`flex flex-wrap gap-x-1.5 ${LABEL}`}>
                <span>{figure('status', run)}</span>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums">{figure('elapsed', run)}</span>
                <span aria-hidden="true">·</span>
                {started(run)}
              </p>
              {!sharedRequest && run.request ? (
                <p className="line-clamp-3 whitespace-pre-line break-words text-body">
                  {run.request}
                </p>
              ) : null}
            </div>
          ))}
        </div>
        {withEvidence ? (
          <div className={ROW}>
            <div className={LABEL}>{t('changes')}</div>
            {runs.map((run) => {
              const files = run.evidence?.changes;
              return (
                <div
                  key={run.projection.runId}
                  data-part="changes"
                  data-run={run.projection.runId}
                  className="flex min-w-0 flex-col items-start gap-1 text-body"
                >
                  {tag(run)}
                  {!files ? (
                    <span className="text-muted-foreground">{t('noRecord')}</span>
                  ) : files.length === 0 ? (
                    <span className="text-muted-foreground">{t('noChanges')}</span>
                  ) : (
                    <>
                      <ul className="flex w-full min-w-0 flex-col gap-0.5">
                        {files.slice(0, SHOWN_FILES).map((item) => (
                          <li key={item.path} className="flex min-w-0 items-baseline gap-2">
                            <span
                              role="img"
                              aria-label={t(`fileStatus.${item.status}`)}
                              title={t(`fileStatus.${item.status}`)}
                              className="w-3 shrink-0 text-center font-mono text-muted-foreground"
                            >
                              {FILE_MARK[item.status]}
                            </span>
                            <span className="min-w-0 break-all font-mono text-caption">
                              {item.path}
                            </span>
                          </li>
                        ))}
                      </ul>
                      {files.length > SHOWN_FILES ? (
                        <span className={LABEL}>
                          {t('moreFiles', { count: files.length - SHOWN_FILES })}
                        </span>
                      ) : null}
                    </>
                  )}
                  {files && changesAction ? changesAction(run) : null}
                </div>
              );
            })}
          </div>
        ) : null}
        {checkRows.map(([id, name], index) => (
          <div key={id} className={ROW}>
            <div data-part="check-name" className="flex min-w-0 flex-col text-body">
              {index === 0 ? <span className={LABEL}>{t('checks')}</span> : null}
              <span className="break-words">{name}</span>
            </div>
            {runs.map((run) => (
              <div
                key={run.projection.runId}
                data-part="check"
                data-run={run.projection.runId}
                className="flex min-w-0 items-center gap-2 text-body max-md:justify-between md:self-end"
              >
                {tag(run)}
                {run.evidence ? (
                  verdict(run, id, name)
                ) : (
                  <span className="text-muted-foreground">—</span>
                )}
              </div>
            ))}
          </div>
        ))}
        {checkRows.length === 0 && checksUnread ? (
          <div className={ROW}>
            <div className={LABEL}>{t('checks')}</div>
            {runs.map((run) => (
              <div
                key={run.projection.runId}
                data-part="check"
                data-run={run.projection.runId}
                className="flex min-w-0 items-center gap-2 text-body text-muted-foreground max-md:justify-between"
              >
                {tag(run)}
                {run.evidence && run.evidence.checks === null ? t('noRecord') : '—'}
              </div>
            ))}
          </div>
        ) : null}
      </section>

      <section aria-labelledby={outputsId} className="flex min-w-0 flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <h3 id={outputsId}>
            <CardTitle>{t('outputs')}</CardTitle>
          </h3>
          {left.output !== null && right.output !== null ? (
            <Button
              type="button"
              variant="tertiary"
              aria-pressed={showDiff}
              onClick={() => setShowDiff(!showDiff)}
            >
              {showDiff ? t('sideBySide') : t('showDiff')}
            </Button>
          ) : null}
        </div>
        {showDiff && left.output !== null && right.output !== null ? (
          <Card>
            <CardContent>
              <DiffBlock before={left.output} after={right.output} />
            </CardContent>
          </Card>
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {runs.map((run) => (
              <Card key={run.projection.runId}>
                <CardHeader>
                  <h4>
                    <CardTitle>{tagOf(run)}</CardTitle>
                  </h4>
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
      </section>

      <Accordion className="w-full" defaultValue={derived ? '' : 'figures'}>
        <AccordionItem value="figures" highlight="trigger">
          <AccordionTrigger>
            <span id={tableId}>{t('figures')}</span>
          </AccordionTrigger>
          <AccordionContent>
            <div className="overflow-x-auto text-foreground">
              <Table aria-labelledby={tableId} className="table-fixed">
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-1/3" />
                    {runs.map((run) => (
                      <TableHead key={run.projection.runId} scope="col" className="align-top">
                        <div className="break-words">{tagOf(run)}</div>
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
                      {runs.map((run) => (
                        <TableCell
                          key={run.projection.runId}
                          className="break-words text-right align-top tabular-nums"
                        >
                          {cost(run)}
                        </TableCell>
                      ))}
                    </TableRow>
                  ) : null}
                </TableBody>
              </Table>
              <Accordion className="mt-2 w-full">
                <AccordionItem value="reasoning">
                  <AccordionTrigger>{tr('appliedHeading')}</AccordionTrigger>
                  <AccordionContent>
                    <div className="mt-2 grid gap-3 md:grid-cols-2">
                      {runs.map((run) => (
                        <div key={run.projection.runId}>
                          <h4>
                            <CardTitle>{tagOf(run)}</CardTitle>
                          </h4>
                          <ul className="flex flex-col gap-2">
                            {Object.values(run.projection.modelCalls).map((call) => (
                              <li key={call.modelCallId}>
                                <span>
                                  {run.projection.executions[call.executionId]?.nodeId} ·{' '}
                                  {call.modelCallId}{' '}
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
            </div>
          </AccordionContent>
        </AccordionItem>
      </Accordion>
    </div>
  );
}
