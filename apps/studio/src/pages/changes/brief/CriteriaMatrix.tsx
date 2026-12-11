import type { CriteriaMatrixBlock, MeetingHandoffReceipt } from '@corral/contracts';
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
  Tooltip,
} from '@corral/react/components';
import { MessageSquare } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { type ReactNode, useRef } from 'react';
import { useTranslations } from 'use-intl';
import type { BriefAnchor } from '../../../workbench/briefAnchor.ts';
import { BriefBlock, NoFinding, UnavailableNotice } from './BriefBlock.tsx';

export type CriterionRow = CriteriaMatrixBlock['rows'][number];
type Check = CriterionRow['linkedChecks'][number];
type Finding = CriterionRow['counterFindings'][number] & {
  severity?: CriterionRow['reviewFindings'][number]['severity'];
};

const semibold = { fontVariationSettings: fontWeights.semibold };

const findingsOf = (row: CriterionRow) => row.reviewFindings.length + row.counterFindings.length;

export function CriteriaMatrix({
  block,
  sessionId,
  meetings = [],
  renderCriterionEnd,
  criterionActions,
  anchor = null,
}: {
  block: CriteriaMatrixBlock;
  sessionId: string;
  meetings?: readonly MeetingHandoffReceipt[];
  renderCriterionEnd?: (row: CriterionRow) => ReactNode;
  criterionActions?: ((row: CriterionRow) => ReactNode) | undefined;
  anchor?: BriefAnchor | null;
}) {
  const t = useTranslations('ProofBrief.criteria');
  const tp = useTranslations('Projects.column');
  const brought = useRef<{ at: number; rows: WeakSet<HTMLElement> } | null>(null);
  const bring = (node: HTMLElement | null) => {
    if (!node || !anchor) return;
    if (brought.current?.at !== anchor.at) brought.current = { at: anchor.at, rows: new WeakSet() };
    if (brought.current.rows.has(node)) return;
    brought.current.rows.add(node);
    node.scrollIntoView?.({ block: 'start', inline: 'nearest' });
  };
  const anchored = (row: CriterionRow) =>
    anchor?.criterion === row.index
      ? { ref: bring, 'aria-current': 'true' as const }
      : { ref: undefined };
  const end = (row: CriterionRow) =>
    renderCriterionEnd ? (
      renderCriterionEnd(row)
    ) : (
      <>
        <MeetingOrigin row={row} receipt={originOf(row, meetings)} />
        {criterionActions && findingsOf(row) ? criterionActions(row) : null}
      </>
    );
  const linked = block.rows.some((row) => row.meetingItemId && originOf(row, meetings));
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
    <BriefBlock title={t('title')} provenance={block.provenance} testId="brief-criteria">
      {block.provenance.kind === 'unavailable' ? (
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
                      'flex min-w-0 flex-col gap-2 border-b border-border/60 py-3 first:pt-0 last:border-b-0 last:pb-0',
                      anchor?.criterion === row.index && 'bg-selected',
                    )}
                  >
                    <dl className="m-0 flex min-w-0 flex-col gap-2">
                      {cells(row).map((cell) => (
                        <div key={cell.key} className="flex min-w-0 flex-col gap-1">
                          <dt className="text-caption text-muted-foreground">{cell.label}</dt>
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

function originOf(row: CriterionRow, meetings: readonly MeetingHandoffReceipt[]) {
  if (!row.meetingItemId) return undefined;
  return meetings
    .filter((receipt) => receipt.criteriaItemMap?.some((item) => item.itemId === row.meetingItemId))
    .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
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
        const lead = [
          ...(finding.severity ? [tc(`severity.${finding.severity}`)] : []),
          ...(finding.round === null ? [] : [tc('round', { no: finding.round })]),
        ].join(' · ');
        return (
          <li key={`${finding.executionId}:${finding.round}:${finding.text}`} className="min-w-0">
            <Button
              variant="ghost"
              data-finding={finding.executionId}
              className="-mx-2 flex h-auto justify-start whitespace-normal px-2 py-1 text-left"
              render={
                <Link
                  to="/sessions/$sessionId"
                  params={{ sessionId }}
                  search={{
                    panel: 'run' as const,
                    run: finding.runId,
                    view: 'run' as const,
                    execution: finding.executionId,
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
          {check.provenance.kind === 'stale' ? <Provenance provenance={check.provenance} /> : null}
        </li>
      ))}
    </ul>
  );
}

function MeetingOrigin({
  row,
  receipt,
}: {
  row: CriterionRow;
  receipt: MeetingHandoffReceipt | undefined;
}) {
  const t = useTranslations('ProofBrief.criteria');
  const tc = useTranslations('Criteria');
  if (!receipt) return null;
  const position = receipt.criteriaItemMap?.find((item) => item.itemId === row.meetingItemId);
  const adopted = position ? receipt.criteria?.[position.position - 1] : undefined;
  const changed = adopted !== undefined && adopted !== row.text;
  const dissent = row.meetingDissentCardIds?.length ?? 0;
  const firstDissent = row.meetingDissentCardIds?.[0];
  const open = t('openMeeting', { n: row.index });
  const link = (
    <Link
      to="/sessions/$sessionId"
      params={{ sessionId: receipt.sourceSessionId }}
      search={firstDissent ? { card: firstDissent } : { item: row.meetingItemId }}
    />
  );
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
      {receipt.sourceDeleted ? (
        <span className="text-caption text-muted-foreground">
          {[
            tc('decisionDeleted', { title: receipt.sourceTitle || tc('untitled') }),
            ...(dissent > 0 ? [t('dissent', { count: dissent })] : []),
          ].join(' · ')}
        </span>
      ) : dissent > 0 ? (
        <Button variant="ghost" data-meeting={row.meetingItemId} render={link}>
          <MessageSquare aria-hidden />
          <span className="sr-only">{open} </span>
          {t('dissent', { count: dissent })}
        </Button>
      ) : (
        <Tooltip content={open}>
          <Button
            variant="ghost"
            size="icon"
            aria-label={open}
            data-meeting={row.meetingItemId}
            render={link}
          >
            <MessageSquare aria-hidden />
          </Button>
        </Tooltip>
      )}
      {changed ? <span className="text-caption text-warning">{tc('changed')}</span> : null}
    </span>
  );
}
