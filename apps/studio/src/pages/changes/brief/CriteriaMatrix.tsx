import type { CriteriaMatrixBlock, MeetingCriteriaSource } from '@corral/contracts';
import {
  Button,
  cn,
  fontWeights,
  Provenance,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  useUnconfirmedChecks,
} from '@corral/react/components';
import { Link } from '@tanstack/react-router';
import { type ReactNode, useRef } from 'react';
import { useTranslations } from 'use-intl';
import { MeetingCriterion } from '../../../workbench/MeetingCriterion.tsx';
import { BriefBlock, NoFinding, UnavailableNotice } from './BriefBlock.tsx';

export type CriterionRow = CriteriaMatrixBlock['rows'][number];
type Check = CriterionRow['linkedChecks'][number];
type Finding = CriterionRow['reviewFindings'][number] | CriterionRow['counterFindings'][number];

const semibold = { fontVariationSettings: fontWeights.semibold };

const findingsOf = (row: CriterionRow) => row.reviewFindings.length + row.counterFindings.length;

export function CriteriaMatrix({
  block,
  title,
  sessionId,
  source,
  renderCriterionEnd,
  criterionActions,
  anchor = null,
}: {
  block: CriteriaMatrixBlock;
  title?: string | undefined;
  sessionId: string;
  source?: MeetingCriteriaSource | undefined;
  renderCriterionEnd?: (row: CriterionRow) => ReactNode;
  criterionActions?: ((row: CriterionRow) => ReactNode) | undefined;
  anchor?: { at: number; criterion?: number; reveal?: (node: HTMLElement | null) => void } | null;
}) {
  const t = useTranslations('ProofBrief.criteria');
  const tp = useTranslations('Projects.column');
  const brought = useRef<{ at: number; rows: WeakSet<HTMLElement> } | null>(null);
  const bring = (node: HTMLElement | null) => {
    if (!node || !anchor) return;
    if (anchor.reveal) return anchor.reveal(node);
    if (brought.current?.at !== anchor.at) brought.current = { at: anchor.at, rows: new WeakSet() };
    if (brought.current.rows.has(node)) return;
    brought.current.rows.add(node);
    node.scrollIntoView?.({ block: 'start', inline: 'nearest' });
  };
  const anchored = (row: CriterionRow) =>
    anchor?.criterion === row.index
      ? { ref: bring, tabIndex: -1, 'aria-current': 'true' as const }
      : { ref: undefined };
  const end = (row: CriterionRow) =>
    renderCriterionEnd ? (
      renderCriterionEnd(row)
    ) : (
      <>
        {source ? <MeetingCriterion row={row} source={source} compact /> : null}
        {criterionActions && findingsOf(row) ? criterionActions(row) : null}
      </>
    );
  const linked = block.rows.some(
    (row) => row.meetingItemId && source?.items.some((item) => item.itemId === row.meetingItemId),
  );
  const ended =
    linked || block.rows.some((row) => renderCriterionEnd || (criterionActions && findingsOf(row)));
  const columns = [
    { key: 'criterion', label: t('criterion') },
    { key: 'review', label: t('review') },
    { key: 'counter', label: t('counter') },
    { key: 'checks', label: t('checks') },
  ] as const;
  const cells = (row: CriterionRow) =>
    columns.map((column) => ({
      ...column,
      empty:
        (column.key === 'checks' && !row.linkedChecks.length) ||
        (column.key === 'review' && !row.reviewFindings.length) ||
        (column.key === 'counter' && !row.counterFindings.length),
      node:
        column.key === 'criterion' ? (
          <Criterion row={row} />
        ) : column.key === 'checks' ? (
          <Checks checks={row.linkedChecks} />
        ) : (
          <Findings
            sessionId={sessionId}
            findings={column.key === 'review' ? row.reviewFindings : row.counterFindings}
          />
        ),
    }));
  return (
    <BriefBlock title={title ?? t('title')} provenance={block.provenance} testId="brief-criteria">
      {block.provenance.kind === 'unavailable' &&
      (!block.rows.length || block.provenance.reason !== 'not_run') ? (
        <UnavailableNotice provenance={block.provenance} block="criteria" />
      ) : (
        <>
          {block.rows.length ? (
            <>
              <div className="hidden overflow-hidden rounded-lg @min-[36rem]/block:block">
                <Table data-testid="criteria-table">
                  <TableHeader>
                    <TableRow>
                      {columns.map((column) => (
                        <TableHead
                          key={column.key}
                          scope="col"
                          className="align-bottom text-caption"
                        >
                          {column.label}
                        </TableHead>
                      ))}
                      {ended ? (
                        <TableHead scope="col">
                          <span className="sr-only">
                            {linked || !criterionActions ? t('meeting') : tp('actions')}
                          </span>
                        </TableHead>
                      ) : null}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {block.rows.map((row) => (
                      <TableRow
                        key={row.index}
                        data-criterion={row.index}
                        {...anchored(row)}
                        className={anchor?.criterion === row.index ? 'bg-selected' : undefined}
                      >
                        {cells(row).map((cell) => (
                          <TableCell key={cell.key} className="align-top text-foreground">
                            {cell.node}
                          </TableCell>
                        ))}
                        {ended ? (
                          <TableCell className="align-top">
                            <div className="flex flex-wrap items-center gap-1">{end(row)}</div>
                          </TableCell>
                        ) : null}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              <ol
                data-testid="criteria-list"
                className="m-0 flex list-none flex-col p-0 @min-[36rem]/block:hidden"
              >
                {block.rows.map((row) => (
                  <li
                    key={row.index}
                    data-criterion={row.index}
                    {...anchored(row)}
                    className={cn(
                      'flex min-w-0 flex-wrap items-start gap-2 border-b border-border-subtle py-3 first:pt-0 last:border-b-0 last:pb-0',
                      anchor?.criterion === row.index && 'bg-selected',
                    )}
                  >
                    <dl className="m-0 flex min-w-48 flex-1 flex-col gap-2">
                      {cells(row)
                        .filter((cell) => !cell.empty)
                        .map((cell) => (
                          <div key={cell.key} className="flex min-w-0 flex-col gap-1">
                            <dt
                              className={
                                cell.key === 'criterion'
                                  ? 'sr-only'
                                  : 'text-caption text-muted-foreground'
                              }
                            >
                              {cell.label}
                            </dt>
                            <dd className="m-0 min-w-0">{cell.node}</dd>
                          </div>
                        ))}
                    </dl>
                    {ended ? (
                      <div className="flex flex-wrap items-center gap-2">{end(row)}</div>
                    ) : null}
                  </li>
                ))}
              </ol>
            </>
          ) : null}
          {block.unlinkedChecks.length ? (
            <div data-testid="unlinked-checks" className="flex flex-col gap-1">
              <h4 className="m-0 text-body" style={semibold}>
                {t('unlinked')}
              </h4>
              <Checks checks={block.unlinkedChecks} />
            </div>
          ) : null}
        </>
      )}
    </BriefBlock>
  );
}

function Criterion({ row }: { row: CriterionRow }) {
  return (
    <span className="flex min-w-0 gap-2 wrap-anywhere">
      <span className="shrink-0 tabular-nums text-muted-foreground">{row.index}</span>
      <span className="min-w-0">{row.text}</span>
    </span>
  );
}

function Findings({ sessionId, findings }: { sessionId: string; findings: readonly Finding[] }) {
  const tc = useTranslations('Criteria');
  if (findings.length === 0) return <NoFinding />;
  return (
    <ul className="m-0 flex list-none flex-col gap-1 p-0">
      {findings.map((finding) => {
        const id = 'attemptId' in finding ? finding.attemptId : finding.executionId;
        const lead = [
          ...('severity' in finding ? [tc(`severity.${finding.severity}`)] : []),
          ...(finding.round === null ? [] : [tc('round', { no: finding.round })]),
        ].join(' · ');
        return (
          <li key={`${id}:${finding.text}`} className="min-w-0">
            <Button
              size="row"
              variant="ghost"
              data-finding={id}
              className="-mx-2 flex"
              render={
                <Link
                  to="/sessions/$sessionId"
                  params={{ sessionId }}
                  search={{
                    panel: 'run' as const,
                    run: finding.runId,
                    view: 'run' as const,
                    ...('artifactVersionId' in finding
                      ? { artifact: finding.artifactVersionId }
                      : { execution: finding.executionId }),
                  }}
                />
              }
            >
              <span className="flex min-w-0 flex-col items-start gap-0.5">
                {lead ? <span className="text-caption text-muted-foreground">{lead}</span> : null}
                <span className="line-clamp-3 wrap-anywhere text-foreground">{finding.text}</span>
              </span>
            </Button>
          </li>
        );
      })}
    </ul>
  );
}

function Checks({ checks }: { checks: readonly Check[] }) {
  const t = useTranslations('ProofBrief.criteria');
  const { reason } = useUnconfirmedChecks();
  if (checks.length === 0) return <NoFinding />;
  return (
    <ul className="m-0 flex list-none flex-col gap-1 p-0">
      {checks.map((check) => (
        <li
          key={check.verificationId}
          data-check={check.verificationId}
          className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 wrap-anywhere"
        >
          <span>{t(`check.${check.verdict}`, { name: check.name })}</span>
          {check.reason ? (
            <span className="text-caption text-warning">
              {reason({ name: check.name, reason: check.reason })}
            </span>
          ) : null}
          {check.provenance.kind === 'stale' ? <Provenance provenance={check.provenance} /> : null}
        </li>
      ))}
    </ul>
  );
}
