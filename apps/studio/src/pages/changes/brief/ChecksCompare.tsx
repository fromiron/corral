import type { VerificationResultView } from '@corral/client';
import type { ChecksCompareBlock } from '@corral/contracts';
import {
  Button,
  cn,
  DisclosureChevron,
  Provenance,
  StatusBadge,
  shortTree,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@corral/react/components';
import { Fragment, type ReactNode, useId, useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { BriefBlock, UnavailableNotice } from './BriefBlock.tsx';

type Row = ChecksCompareBlock['rows'][number];
type Side = Row['base'];

const RANK: Record<Row['change'], number> = {
  newly_failing: 0,
  fixed: 1,
  unchanged: 2,
  only_on_head: 2,
  not_run: 2,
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
  reports = new Map(),
}: {
  block: ChecksCompareBlock;
  baseTree: string;
  headTree: string;
  reports?: ReadonlyMap<string, VerificationResultView>;
}) {
  const t = useTranslations('ProofBrief.checks');
  const id = useId();
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const rows = block.rows.toSorted((a, b) => RANK[a.change] - RANK[b.change]);
  const toggle = (commandId: string) =>
    setOpen((shown) => {
      const next = new Set(shown);
      if (!next.delete(commandId)) next.add(commandId);
      return next;
    });
  const report = (side: Side) => {
    const source = sourceOf(side);
    return source ? reports.get(source) : undefined;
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
        variant="ghost"
        aria-expanded={open.has(row.commandId)}
        aria-controls={`${id}-${place}-${row.commandId}`}
        onClick={() => toggle(row.commandId)}
        className="-mx-2 h-auto justify-start whitespace-normal px-2 py-1 text-left text-foreground"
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
              : 'text-muted-foreground',
        )}
      >
        {t(`changes.${row.change}`)}
      </span>
    ),
  });
  const output = (row: Row, place: string) => {
    const shown = report(row.head) ?? report(row.base);
    return (
      <section
        id={`${id}-${place}-${row.commandId}`}
        aria-label={t('output', { name: row.name })}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the output scrolls and must be reachable by keyboard
        tabIndex={0}
        className="max-h-64 min-w-0 overflow-auto rounded-lg bg-muted p-2"
      >
        <pre className="m-0 font-mono text-caption whitespace-pre-wrap wrap-anywhere">
          {shown?.output || t('noOutput')}
        </pre>
      </section>
    );
  };
  return (
    <BriefBlock title={t('title')} provenance={block.provenance} testId="brief-checks">
      {block.provenance.kind === 'unavailable' ? (
        <UnavailableNotice provenance={block.provenance} block="checks" />
      ) : (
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
                  className="flex min-w-0 flex-col gap-2 border-b border-border/60 py-3 first:pt-0 last:border-b-0 last:pb-0"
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
      )}
    </BriefBlock>
  );
}

function SideCell({ side, report }: { side: Side; report: VerificationResultView | undefined }) {
  const t = useTranslations('ProofBrief.checks');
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
    </span>
  );
}
