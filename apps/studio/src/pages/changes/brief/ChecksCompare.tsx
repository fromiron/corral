import type { BriefReportView } from '@corral/client';
import type { ChecksCompareBlock } from '@corral/contracts';
import {
  Button,
  cn,
  DisclosureChevron,
  focusRing,
  Provenance,
  StatusBadge,
  shortTree,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  useUnconfirmedChecks,
} from '@corral/react/components';
import { Fragment, type ReactNode, useId, useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { useInEvidenceRow } from '../EvidenceRow.tsx';
import { BriefBlock, UnavailableNotice } from './BriefBlock.tsx';

type Row = ChecksCompareBlock['rows'][number];
type Side = Row['base'];

const RANK: Record<Row['change'], number> = {
  newly_failing: 0,
  comparison_unavailable: 1,
  fixed: 2,
  unchanged: 3,
  only_on_head: 3,
  not_run: 3,
};

const STATUS: Record<Side['verdict'], string> = {
  pass: 'completed',
  fail: 'failed',
  inconclusive: 'expired',
  not_run: 'not_run',
};

const mono = (chunks: ReactNode) => <span className="font-mono">{chunks}</span>;

const sourceOf = (side: Side) =>
  side.provenance.kind === 'observed' || side.provenance.kind === 'stale'
    ? side.provenance.sourceId
    : null;

export function ChecksCompare({
  block,
  baseTree,
  headTree,
  reports,
}: {
  block: ChecksCompareBlock;
  baseTree: string;
  headTree: string;
  reports?: ReadonlyMap<string, BriefReportView>;
}) {
  const t = useTranslations('ProofBrief.checks');
  const unavailable = useTranslations('ProofBrief.unavailable');
  const { next } = useUnconfirmedChecks();
  const id = useId();
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const inRow = useInEvidenceRow();
  const rows = block.rows.toSorted((a, b) => RANK[a.change] - RANK[b.change]);
  const toggle = (commandId: string) =>
    setOpen((shown) => {
      const next = new Set(shown);
      if (!next.delete(commandId)) next.add(commandId);
      return next;
    });
  const report = (side: Side) => {
    const source = sourceOf(side);
    return source ? reports?.get(source) : undefined;
  };
  const columns = [
    { key: 'check', label: t('check') },
    { key: 'base', label: t.rich('base', { sha: shortTree(baseTree), mono }) },
    { key: 'head', label: t.rich('head', { sha: shortTree(headTree), mono }) },
    { key: 'change', label: t('change') },
  ] as const;
  const cells = (row: Row, place: string): Record<(typeof columns)[number]['key'], ReactNode> => ({
    check: (
      <Button
        size="row"
        variant="ghost"
        aria-expanded={open.has(row.commandId)}
        aria-controls={`${id}-${place}-${row.commandId}`}
        onClick={() => toggle(row.commandId)}
        className="-mx-2 text-foreground"
      >
        <span className="wrap-anywhere">{row.name}</span>
        <DisclosureChevron open={open.has(row.commandId)} size={12} className="shrink-0" />
      </Button>
    ),
    base: <SideCell side={row.base} report={report(row.base)} />,
    head: <SideCell side={row.head} report={report(row.head)} />,
    change: (
      <span
        data-change={row.change}
        className={cn(
          row.change === 'newly_failing'
            ? 'text-destructive'
            : row.change === 'fixed'
              ? 'text-foreground'
              : row.change === 'comparison_unavailable'
                ? 'text-warning'
                : 'text-muted-foreground',
        )}
      >
        {row.change === 'comparison_unavailable'
          ? unavailable('title')
          : t(`changes.${row.change}`)}
        {row.comparisonReason ? (
          <span className="block text-caption text-muted-foreground">
            {t(`conditions.${row.comparisonReason}`)}
          </span>
        ) : null}
      </span>
    ),
  });
  const output = (row: Row, place: string) => {
    const ran = (['head', 'base'] as const).filter((side) => row[side].verdict !== 'not_run');
    return (
      <div
        id={`${id}-${place}-${row.commandId}`}
        className="flex min-w-0 flex-col gap-3 text-caption"
      >
        {ran.length ? null : <p className="m-0 text-muted-foreground">{t('noOutput')}</p>}
        {ran.map((side) => {
          const shown = report(row[side]);
          const step = next(row[side].reason);
          return (
            <div
              key={side}
              data-output-side={side}
              aria-busy={!reports || undefined}
              className="flex min-w-0 flex-col gap-1"
            >
              <p className="m-0 text-muted-foreground">{t(`output.${side}`)}</p>
              {step ? <p className="m-0">{step}</p> : null}
              {shown?.output ? (
                <section
                  aria-label={`${t(`output.${side}`)} · ${row.name}`}
                  // biome-ignore lint/a11y/noNoninteractiveTabindex: the output scrolls and must be reachable by keyboard
                  tabIndex={0}
                  className={cn(
                    'max-h-64 min-w-0 overflow-auto rounded-lg bg-muted p-2',
                    focusRing,
                  )}
                >
                  <pre className="m-0 font-mono whitespace-pre-wrap wrap-anywhere">
                    {shown.output}
                  </pre>
                </section>
              ) : !reports ? null : (
                <p className="m-0 text-muted-foreground">
                  {t(shown ? 'noOutput' : 'outputUnread')}
                </p>
              )}
            </div>
          );
        })}
      </div>
    );
  };
  const structuralOnly = !!block.structural && !rows.length && !inRow;
  return (
    <BriefBlock
      title={t(structuralOnly ? 'structural' : 'title')}
      provenance={block.provenance}
      testId="brief-checks"
    >
      {block.structural ? (
        <StructuralChecks pair={block.structural} heading={!structuralOnly} />
      ) : null}
      {block.provenance.kind === 'unavailable' && !block.structural ? (
        <UnavailableNotice provenance={block.provenance} block="checks" />
      ) : rows.length ? (
        <>
          <div className="hidden overflow-hidden rounded-lg @min-[36rem]/block:block">
            <Table data-testid="checks-table">
              <TableHeader>
                <TableRow>
                  {columns.map((column) => (
                    <TableHead key={column.key} scope="col" className="text-caption">
                      {column.label}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row) => {
                  const cell = cells(row, 'table');
                  return (
                    <Fragment key={row.commandId}>
                      <TableRow data-check-row={row.commandId}>
                        {columns.map((column) => (
                          <TableCell key={column.key} className="align-top">
                            {cell[column.key]}
                          </TableCell>
                        ))}
                      </TableRow>
                      {open.has(row.commandId) ? (
                        <TableRow>
                          <TableCell colSpan={columns.length}>{output(row, 'table')}</TableCell>
                        </TableRow>
                      ) : null}
                    </Fragment>
                  );
                })}
              </TableBody>
            </Table>
          </div>
          <ol
            data-testid="checks-list"
            className="m-0 flex list-none flex-col p-0 @min-[36rem]/block:hidden"
          >
            {rows.map((row) => {
              const cell = cells(row, 'list');
              return (
                <li
                  key={row.commandId}
                  data-check-row={row.commandId}
                  className="flex min-w-0 flex-col gap-2 border-b border-border-subtle py-3 first:pt-0 last:border-b-0 last:pb-0"
                >
                  <dl className="m-0 flex min-w-0 flex-col gap-2">
                    {columns.map((column) => (
                      <div key={column.key} className="flex min-w-0 flex-col gap-1">
                        <dt className="text-caption text-muted-foreground">{column.label}</dt>
                        <dd className="m-0 min-w-0">{cell[column.key]}</dd>
                      </div>
                    ))}
                  </dl>
                  {open.has(row.commandId) ? output(row, 'list') : null}
                </li>
              );
            })}
          </ol>
        </>
      ) : null}
    </BriefBlock>
  );
}

function StructuralChecks({
  pair,
  heading,
}: {
  pair: NonNullable<ChecksCompareBlock['structural']>;
  heading: boolean;
}) {
  const t = useTranslations('ProofBrief.checks');
  const { changes } = pair;
  return (
    <section
      className="flex min-w-0 flex-col gap-3"
      aria-label={heading ? t('structural') : undefined}
    >
      {heading ? <h4 className="m-0 text-body">{t('structural')}</h4> : null}
      <dl className="m-0 grid gap-3 @min-[36rem]/block:grid-cols-2">
        {(['base', 'head'] as const).map((side) => {
          const scan = pair[side];
          const { verdict } = scan;
          const extra = verdict === 'warning' || verdict === 'info';
          return (
            <div key={side} className="flex min-w-0 flex-col gap-1">
              <dt className="flex flex-wrap items-center gap-2 text-caption">
                {t.rich(side, {
                  mono,
                  sha: shortTree(side === 'base' ? pair.baseTree : pair.headTree),
                })}
                <StatusBadge
                  status={extra ? (verdict === 'warning' ? 'expired' : 'info') : STATUS[verdict]}
                  label={extra ? t(verdict) : t(`verdict.${verdict}`)}
                />
              </dt>
              <dd className="m-0 text-caption text-muted-foreground">
                {t('coverage', {
                  files: scan.files,
                  unsupported: scan.unsupported,
                  errors: scan.errors,
                })}
              </dd>
            </div>
          );
        })}
      </dl>
      {!changes ? (
        <p className="m-0 text-caption">{t('incomplete')}</p>
      ) : !changes.added.length && !changes.existing.length && !changes.resolved.length ? (
        <p className="m-0 text-caption text-muted-foreground">{t('clean')}</p>
      ) : (
        (['added', 'existing', 'resolved'] as const).map((kind) => {
          const findings = changes[kind];
          return findings.length ? (
            <details key={kind} open={kind === 'added'} className="min-w-0">
              <summary className="cursor-pointer text-body">
                {t(kind)} · {findings.length}
              </summary>
              <ul className="m-0 mt-1 flex max-h-64 list-none flex-col gap-1 overflow-auto p-0">
                {findings.map((f) => (
                  <li
                    key={f.fingerprint + '-' + f.line + '-' + f.column}
                    className="flex flex-wrap items-baseline gap-x-2 text-caption wrap-anywhere"
                  >
                    <span
                      className={
                        f.severity === 'error' ? 'text-destructive' : 'text-muted-foreground'
                      }
                    >
                      {t(f.severity)}
                    </span>
                    <code>{f.ruleId}</code>
                    <span className="font-mono">
                      {f.file}:{f.line}:{f.column}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          ) : null;
        })
      )}
    </section>
  );
}

function SideCell({ side, report }: { side: Side; report: BriefReportView | undefined }) {
  const t = useTranslations('ProofBrief.checks');
  const { reason } = useUnconfirmedChecks();
  const format = useFormatter();
  const seconds =
    side.verdict !== 'not_run' && report?.durationMs != null
      ? format.number(report.durationMs / 1000, {
          style: 'unit',
          unit: 'second',
          unitDisplay: 'narrow',
          maximumFractionDigits: 1,
        })
      : null;
  return (
    <span
      data-verdict={side.verdict}
      className="inline-flex flex-wrap items-center gap-x-2 gap-y-1"
    >
      <StatusBadge status={STATUS[side.verdict]} label={t(`verdict.${side.verdict}`)} />
      {seconds ? (
        <span className="text-caption tabular-nums text-muted-foreground">{seconds}</span>
      ) : null}
      {side.provenance.kind === 'stale' ? <Provenance provenance={side.provenance} /> : null}
      {side.reason ? (
        <span className="basis-full text-caption text-warning wrap-anywhere">
          {reason({ name: '', reason: side.reason })}
        </span>
      ) : null}
    </span>
  );
}
