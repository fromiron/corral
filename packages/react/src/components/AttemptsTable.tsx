import {
  type ChecksRollup,
  ResourcePath,
  type RunClaim,
  type RunClaimCite,
  type RunResultBundle,
  type RunUsage,
  TERMINAL_RUN_STATUSES,
  TERMINAL_WORK_PHASES,
  type WorkPhase,
} from '@corral/contracts';
import { Fragment, type ReactNode, useId, useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { fontWeights } from '../lib/font-weight.ts';
import { cn } from '../lib/utils.ts';
import {
  type AttemptCheck,
  type AttemptCost,
  type AttemptRepeat,
  attemptChecks,
  attemptClaims,
  attemptFiles,
  attemptOrder,
  attemptRepeats,
  foundAttempts,
  needsAttention,
  tokensLabel,
} from '../run/compare.ts';
import {
  Badge,
  Button,
  Checkbox,
  Collapse,
  DisclosureChevron,
  Input,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from './index.ts';
import { usePresenceWord } from './PresenceBadge.tsx';
import { TextAction } from './TextAction.tsx';
import { useUnconfirmedChecks } from './UnconfirmedChecks.tsx';

export interface Attempt {
  id: string;
  runId: string | null;
  name: string | null;
  model: string | null;
  modelKey: string | null;
  modelRequestsUnobserved?: boolean;
  status: string | null;
  phase?: WorkPhase | undefined;
  rounds?: ReactNode;
  error: string | null;
  bundle: RunResultBundle | null;
  readFailed?: boolean;
  usage: RunUsage | null;
  cost: AttemptCost | null;
  elapsedMs: number | null;
  waitedMs?: number | null;
  permissionLabel?: string;
  differentStart?: boolean;
  differentEnvironment?: boolean;
}

type Column = 'status' | 'files' | 'checks' | 'claims' | 'tokens' | 'cost' | 'time' | 'tokensCost';
type Placed = Attempt & {
  repeat: AttemptRepeat | null;
  text: string;
  ownerUnconfirmed: boolean;
};

const COLUMNS: Record<'full' | 'group', Column[]> = {
  full: ['status', 'files', 'checks', 'claims', 'tokens', 'cost', 'time'],
  group: ['status', 'files', 'checks', 'claims', 'tokensCost'],
};
const NUMERIC = new Set<Column>(['tokens', 'cost', 'time', 'tokensCost']);
const STATUS_COLOR = {
  succeeded: 'green',
  failed: 'red',
  cancelled: 'amber',
  interrupted: 'amber',
} as const;
const CARD_ROW =
  'max-md:mb-2 max-md:block max-md:rounded-lg max-md:border max-md:border-border max-md:p-3 max-md:*:border-b-0';
const CARD_CELL =
  'max-md:flex max-md:items-baseline max-md:justify-between max-md:gap-3 max-md:px-0 max-md:py-1 max-md:text-right max-md:before:shrink-0 max-md:before:text-left max-md:before:text-muted-foreground max-md:before:content-[attr(data-label)]';

function CellDetails({
  summary,
  className,
  children,
}: {
  summary: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState(false);
  return (
    <div className="flex min-w-0 flex-col max-md:items-end">
      <TextAction
        aria-expanded={open}
        aria-controls={id}
        onClick={() => {
          setSeen(true);
          setOpen(!open);
        }}
        size="inherit"
        className={className}
      >
        {summary}
        <DisclosureChevron open={open} size={12} className="shrink-0 text-current" />
      </TextAction>
      <Collapse id={id} open={open} hideWhenClosed innerClassName="pt-1">
        {seen ? children : null}
      </Collapse>
    </div>
  );
}

const CELL_LIST =
  'm-0 flex list-none flex-col gap-1 p-0 text-caption text-muted-foreground wrap-anywhere md:max-w-64';
const citeKey = ({ ref, lines }: RunClaimCite) => JSON.stringify([ref, lines?.from, lines?.to]);
const citesOf = ({ cites }: RunClaim) => [
  ...new Map(cites.map((cite) => [citeKey(cite), cite])).values(),
];
const citeOutcome = ({ outcome, linesValid }: RunClaimCite) =>
  outcome === 'pass_end' && linesValid === false ? 'lines' : outcome;
const citedFile = (ref: string) =>
  ResourcePath.safeParse(ref).success && /[./]/.test(ref) && !/^[~$%]|:/.test(ref) ? ref : null;

export type AttemptsView = { query: string; open: readonly string[] };

export function AttemptsTable({
  attempts,
  labels,
  label,
  variant = 'full',
  selected,
  onSelect,
  view,
  onViewChange,
  nameAs = (_attempt, name) => name,
  continuationAs,
}: {
  attempts: readonly Attempt[];
  labels?: ReadonlyMap<string, string>;
  label: string;
  variant?: 'full' | 'group';
  selected?: readonly string[];
  view?: AttemptsView | undefined;
  onViewChange?: (view: AttemptsView) => void;
  onSelect?: (id: string, slot?: 0 | 1) => void;
  nameAs?: (attempt: Attempt, name: ReactNode) => ReactNode;
  continuationAs?: ((id: string) => ReactNode) | undefined;
}) {
  const t = useTranslations('Attempts');
  const work = useTranslations('WorkResult');
  const tc = useTranslations('Compare');
  const tq = useTranslations('CheckQueue');
  const tv = useTranslations('RunVerdict');
  const tl = useTranslations('Claims');
  const tm = useTranslations('MeetingsHandoff');
  const unconfirmedChecks = useUnconfirmedChecks();
  const to = useTranslations('Observation');
  const word = usePresenceWord();
  const format = useFormatter();
  const [local, setLocal] = useState<AttemptsView>({ query: '', open: [] });
  const [replacing, setReplacing] = useState<string | null>(null);
  const { query, open } = view ?? local;
  const changeView = onViewChange ?? setLocal;
  const columns = COLUMNS[variant];
  const full = variant === 'full';

  const repeats = attemptRepeats(attempts.map((item) => item.modelKey));
  const repeated = repeats.some(Boolean);
  const placed: Placed[] = attempts.map((item, index) => ({
    ...item,
    repeat: repeats[index] ?? null,
    text: [labels?.get(item.id), item.name, item.model].filter(Boolean).join(' '),
    ownerUnconfirmed: !!item.bundle?.ownerUnconfirmed,
  }));
  const shown = foundAttempts(attemptOrder(placed), query);
  const hidden = selected
    ?.filter((id) => !shown.some((item) => item.id === id))
    .flatMap((id) => labels?.get(id) ?? []);
  const calm = shown.filter((item) => !needsAttention(item));
  const folds = new Map<string, Placed[]>();
  if (full && attempts.length > 2)
    for (const item of calm)
      if (item.modelKey && item.repeat)
        folds.set(item.modelKey, [...(folds.get(item.modelKey) ?? []), item]);
  for (const [key, members] of folds) if (members.length < 2) folds.delete(key);

  const ended: ReadonlySet<string> = TERMINAL_RUN_STATUSES;
  const live = (item: Attempt) =>
    item.status !== null &&
    (!ended.has(item.status) || (!!item.phase && !TERMINAL_WORK_PHASES.has(item.phase)));
  const number = (value: number) => format.number(value);
  const tokens = (usage: RunUsage) =>
    tokensLabel(usage, { number, atLeast: (values) => t('tokensAtLeast', values) });
  const tokenCell = (value: string | null, unobserved?: boolean) =>
    unobserved ? (
      <span className="flex min-w-0 flex-col gap-0.5 max-md:items-end">
        {value ? <span>{value}</span> : null}
        <span className="text-caption text-muted-foreground">{to('modelRequestsUnobserved')}</span>
      </span>
    ) : (
      value || '—'
    );
  const money = (usd: number) =>
    format.number(usd, {
      style: 'currency',
      currency: 'USD',
      maximumFractionDigits: usd < 1 ? 4 : 2,
    });
  const costOf = (cost: AttemptCost) =>
    cost.basis === 'simulated'
      ? tc('simulated')
      : cost.usd === null || cost.basis === 'subscription' || cost.basis === 'unknown'
        ? t(`cost.${cost.basis === 'subscription' ? 'subscription' : 'unknown'}`)
        : t(`cost.${cost.basis}`, { cost: money(cost.usd) });
  const seconds = (ms: number) => tc('seconds', { value: Math.round(ms / 100) / 10 });
  const repeatWord = (item: Placed) =>
    item.repeat ? t('repeat', { ...item.repeat }) : repeated && item.modelKey ? t('once') : null;

  const citeName = ({ kind }: RunClaim, { ref, evidenceName }: RunClaimCite) =>
    kind === 'files'
      ? (citedFile(evidenceName ?? ref) ?? tl('file'))
      : (evidenceName ?? tl('record'));
  const citations = (cites: readonly RunClaimCite[]) =>
    tl('citations', {
      confirmed: cites.filter((cite) => citeOutcome(cite) === 'pass_end').length,
      total: cites.length,
    });

  const checkWord = (checks: AttemptCheck, bundle: RunResultBundle | null): string => {
    if (checks.kind === 'counts')
      return tq('passed', { passed: checks.passed, total: checks.total });
    if (checks.kind === 'waiting') return tq('waiting');
    if (checks.kind === 'no_record') return bundle ? tc('noRecord') : '—';
    return checks.kind === 'skipped' && checks.reason
      ? tq('skipped', { reason: tq(`reason.${checks.reason}`) })
      : tc('verdict.none');
  };

  const cell = (column: Column, item: Placed): ReactNode => {
    const { bundle } = item;
    if (column === 'status') {
      if (item.status === null)
        return (
          <span className="flex min-w-0 flex-col items-start gap-0.5 max-md:items-end">
            <Badge variant="dot" color="red">
              {t('notStarted')}
            </Badge>
            {item.error ? <span className="break-words text-caption">{item.error}</span> : null}
          </span>
        );
      const pending = live(item);
      const showPhase =
        item.phase &&
        item.phase !== 'completed' &&
        item.phase !== 'working' &&
        item.status !== 'interrupted';
      return (
        <div className="flex min-w-0 flex-wrap items-center gap-1 max-md:justify-end">
          <Badge
            variant="dot"
            color={
              pending
                ? 'blue'
                : showPhase
                  ? 'amber'
                  : (STATUS_COLOR[item.status as keyof typeof STATUS_COLOR] ?? 'gray')
            }
          >
            {showPhase && item.phase
              ? work(item.phase)
              : pending
                ? t('running')
                : word(item.status)}
          </Badge>
          {item.rounds}
          {item.status === 'interrupted' && item.runId ? continuationAs?.(item.runId) : null}
          {item.ownerUnconfirmed ? (
            <Badge variant="dot" color="amber">
              {t('endUnconfirmed')}
            </Badge>
          ) : null}
        </div>
      );
    }
    if (!item.runId && full && column === 'files') return t('noFileDiff');
    if (!item.runId && full && column === 'checks') return t('noChecksRan');
    if (item.readFailed && (column === 'checks' || column === 'files' || column === 'claims'))
      return tc('evidenceReadFailed');
    if (column === 'checks') {
      if (item.status === null) return '—';
      const checks = attemptChecks(bundle, live(item));
      if (bundle?.verdict?.checks.kind === 'unconfigured' && checks.kind === 'not_checked')
        return tv('unconfigured');
      const { unconfirmed = [], advised = [] } = checks;
      const main = checkWord(checks, bundle);
      const failed = checks.kind === 'counts' ? checks.failed : [];
      if (!unconfirmed.length && !advised.length && checks.kind !== 'counts') return main;
      const advisories = (['baseline_unavailable', 'already_failing'] as const).flatMap((kind) => {
        const names = advised.flatMap((check) => (check.advisory === kind ? [check.name] : []));
        return names.length ? [{ kind, names: names.join(', ') }] : [];
      });
      return (
        <div className="flex min-w-0 flex-col gap-0.5 max-md:items-end">
          {checks.kind === 'counts' || checks.kind === 'waiting' ? <span>{main}</span> : null}
          {checks.kind === 'counts' && item.differentEnvironment ? (
            <Badge variant="dot" color="amber">
              {t('differentEnvironment')}
            </Badge>
          ) : null}
          {failed.length ? (
            <span className="text-destructive">
              {tq('failed', { count: failed.length })}
              <span className="break-words text-caption text-muted-foreground">
                {` · ${failed.join(', ')}`}
              </span>
            </span>
          ) : null}
          {unconfirmed.length > 1 ? (
            <CellDetails
              className="text-warning hover:text-warning"
              summary={tq('unconfirmed', { count: unconfirmed.length })}
            >
              <ul className={CELL_LIST}>
                {unconfirmed.map((check) => (
                  <li key={check.commandId}>{unconfirmedChecks.said(check)}</li>
                ))}
              </ul>
            </CellDetails>
          ) : unconfirmed.length ? (
            <span className="text-warning">
              {tq('unconfirmed', { count: 1 })}
              <span className="text-caption text-muted-foreground wrap-anywhere">
                {` · ${unconfirmedChecks.detail(unconfirmed)}`}
              </span>
            </span>
          ) : null}
          {advisories.map(({ kind, names }) => (
            <span
              key={kind}
              className={cn(
                'text-caption wrap-anywhere',
                kind === 'baseline_unavailable' ? 'text-warning' : 'text-muted-foreground',
              )}
            >
              {tm(kind === 'baseline_unavailable' ? 'checksNoBaseline' : 'checksAlreadyFailing')}
              {`: ${names}`}
            </span>
          ))}
        </div>
      );
    }
    if (column === 'time')
      return item.elapsedMs === null ? (
        '—'
      ) : (
        <span className="flex flex-col gap-0.5">
          <span>{seconds(item.elapsedMs)}</span>
          {item.waitedMs ? (
            <span className="text-caption">
              {t('waitedOnPerson', { time: seconds(item.waitedMs) })}
            </span>
          ) : null}
        </span>
      );
    const unobserved = !!item.runId && item.modelRequestsUnobserved;
    if (column === 'tokens') return tokenCell(item.usage ? tokens(item.usage) : null, unobserved);
    if (column === 'cost') return item.cost ? costOf(item.cost) : '—';
    if (column === 'tokensCost')
      return tokenCell(
        [item.usage ? tokens(item.usage) : null, item.cost ? costOf(item.cost) : null]
          .filter(Boolean)
          .join(' · '),
        unobserved,
      );
    if (!bundle) return '—';
    if (column === 'files') {
      const files = attemptFiles(bundle.changes);
      if (!files) return tc('noRecord');
      if (!files.count) return tc('noChanges');
      return (
        <span className="flex flex-col gap-0.5 max-md:items-end">
          <span>{t('filesChanged', { count: files.count })}</span>
          {files.additions === null || files.deletions === null ? null : (
            <span className="text-caption tabular-nums">
              {t('lines', { additions: files.additions, deletions: files.deletions })}
            </span>
          )}
        </span>
      );
    }
    const claims = attemptClaims(bundle);
    if (claims.kind !== 'counts')
      return tl(claims.kind === 'not_offered' ? 'notOffered' : claims.kind);
    const cited = bundle.claims.flatMap(citesOf);
    return (
      <div className="flex min-w-0 flex-col gap-0.5 max-md:items-end">
        <span className="flex flex-wrap gap-x-2 max-md:justify-end">
          {(['backed', 'unbacked', 'contradicted', 'notCheckable'] as const).map((key) =>
            claims[key] ? (
              <span key={key} className={key === 'contradicted' ? 'text-warning' : undefined}>
                {tl(key, { count: claims[key] })}
              </span>
            ) : null,
          )}
        </span>
        <CellDetails
          className="text-caption"
          summary={cited.length ? citations(cited) : tl('viewUncited')}
        >
          <ul className={cn(CELL_LIST, 'gap-2')}>
            {bundle.claims.map((claim) => (
              <li key={claim.claimId} className="flex flex-col">
                <span className="text-foreground">{claim.text}</span>
                <span className={claim.status === 'contradicted' ? 'text-warning' : undefined}>
                  {tl(`status.${claim.status}`)}
                  {bundle.claims.length > 1 ? ` · ${citations(citesOf(claim))}` : null}
                </span>
                {citesOf(claim).map((cite) => (
                  <span
                    key={citeKey(cite)}
                    className={cite.outcome === 'fail_end' ? 'text-warning' : undefined}
                  >
                    {citeName(claim, cite)}
                    {`: ${tl(`outcome.${citeOutcome(cite)}`)}`}
                  </span>
                ))}
              </li>
            ))}
          </ul>
        </CellDetails>
      </div>
    );
  };

  const head = (item: Placed) => {
    const called = labels?.get(item.id) ?? item.name ?? item.model ?? tc('unnamedRun');
    const under = [!labels && item.name ? item.model : null, repeatWord(item), item.permissionLabel]
      .filter(Boolean)
      .join(' · ');
    return (
      <span className="flex min-w-0 flex-col gap-0.5">
        <span
          className="break-words text-foreground"
          style={{ fontVariationSettings: fontWeights.semibold }}
        >
          {nameAs(item, called)}
        </span>
        {under ? <span className="text-caption text-muted-foreground">{under}</span> : null}
        {item.differentStart ? (
          <Badge variant="dot" color="amber" className="self-start">
            {t('differentStart')}
          </Badge>
        ) : null}
      </span>
    );
  };

  let index = 0;
  const line = (item: Placed, nested = false) => (
    <TableRow
      key={item.id}
      index={index++}
      data-attempt={item.id}
      data-nested={nested || undefined}
      className={CARD_ROW}
    >
      {onSelect ? (
        <TableCell className="w-10 align-top max-md:float-right max-md:w-auto max-md:p-0">
          <Checkbox
            iconOnly
            label={t('select', {
              name: labels?.get(item.id) ?? item.name ?? item.model ?? tc('unnamedRun'),
            })}
            checked={!!selected?.includes(item.id)}
            onToggle={() => {
              if (selected?.length === 2 && !selected.includes(item.id)) {
                setReplacing(replacing === item.id ? null : item.id);
              } else {
                setReplacing(null);
                onSelect(item.id);
              }
            }}
            disabled={!item.runId}
          />
        </TableCell>
      ) : null}
      <TableHead
        scope="row"
        className={cn(
          'min-w-0 align-top max-md:block max-md:px-0 max-md:pt-0',
          nested && 'md:pl-8',
        )}
      >
        {head(item)}
        {onSelect &&
        replacing === item.id &&
        selected?.length === 2 &&
        !selected.includes(item.id) ? (
          <div className="mt-1 flex flex-wrap gap-1">
            {([0, 1] as const).map((slot) => (
              <Button
                key={slot}
                variant="tertiary"
                size="compact"
                onClick={(event) => {
                  event.currentTarget
                    .closest('tr')
                    ?.querySelector<HTMLElement>('[role="checkbox"]')
                    ?.focus();
                  setReplacing(null);
                  onSelect(item.id, slot);
                }}
              >
                {t(slot === 0 ? 'replaceA' : 'replaceB')}
              </Button>
            ))}
          </div>
        ) : null}
      </TableHead>
      {columns.map((column) => (
        <TableCell
          key={column}
          data-label={t(`column.${column}`)}
          className={cn(
            'min-w-0 align-top',
            NUMERIC.has(column) && 'tabular-nums md:text-right',
            CARD_CELL,
          )}
        >
          {cell(column, item)}
        </TableCell>
      ))}
    </TableRow>
  );

  const fold = (key: string, members: Placed[]) => {
    const groupId = attempts.find((item) => item.modelKey === key)?.id ?? key;
    const expanded = open.includes(groupId);
    const results = members.map((item): ChecksRollup | null => {
      const check = attemptChecks(item.bundle, live(item));
      if (item.readFailed || check.kind === 'no_record') return null;
      if (item.bundle?.verdict) return item.bundle.verdict.checks;
      if (check.kind === 'counts')
        return {
          kind: 'evaluated',
          passed: check.passed,
          evaluatedTotal: check.total,
          unconfiguredSiblings: 0,
        };
      if (check.kind === 'not_checked' || check.kind === 'skipped') return { kind: 'not_run' };
      return null;
    });
    const evaluated = results.filter((check) => check?.kind === 'evaluated');
    const unconfigured = results.filter((check) => check?.kind === 'unconfigured').length;
    const passed = evaluated.filter((check) => check.passed === check.evaluatedTotal).length;
    const withoutResults =
      results.some((check) => check?.kind === 'running') || members.some(live)
        ? tq('waiting')
        : unconfigured === members.length
          ? tv('unconfigured')
          : results.some((check) => check === null)
            ? tc('noRecord')
            : tv('notRun');
    const unconfirmed = members.filter(
      (item) => !item.readFailed && attemptChecks(item.bundle, live(item)).unconfirmed?.length,
    ).length;
    const groupChecks = evaluated.length
      ? [
          tq('passed', { passed, total: evaluated.length }),
          unconfigured ? tv('unconfiguredSiblings', { count: unconfigured }) : null,
        ]
          .filter(Boolean)
          .join(' · ')
      : withoutResults;
    const groupUnconfirmed = unconfirmed ? tq('attemptsUnconfirmed', { count: unconfirmed }) : null;
    const totals = members.flatMap((item) => (item.usage ? [item.usage.outputTokens] : []));
    const summary: Partial<Record<Column, ReactNode>> = {
      checks: groupUnconfirmed ? (
        <span className="flex min-w-0 flex-col gap-0.5 max-md:items-end">
          {evaluated.length || withoutResults === tq('waiting') ? <span>{groupChecks}</span> : null}
          <span className="text-warning">{groupUnconfirmed}</span>
        </span>
      ) : (
        groupChecks
      ),
      tokens: tokenCell(
        totals.length
          ? t('tokenRange', {
              min: number(Math.min(...totals)),
              max: number(Math.max(...totals)),
            })
          : null,
        members[0]?.modelRequestsUnobserved,
      ),
    };
    return (
      <Fragment key={`fold:${key}`}>
        <TableRow index={index++} data-attempt-fold={key} className={CARD_ROW}>
          {onSelect ? <TableCell className="max-md:hidden" /> : null}
          <TableHead scope="row" className="min-w-0 align-top max-md:block max-md:px-0 max-md:pt-0">
            <TextAction
              aria-expanded={expanded}
              onClick={() =>
                changeView({
                  query,
                  open: expanded ? open.filter((item) => item !== groupId) : [...open, groupId],
                })
              }
              size="inherit"
              className="text-foreground"
            >
              <DisclosureChevron open={expanded} size={12} className="shrink-0" />
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="break-words">{members[0]?.model}</span>
                <span className="text-caption text-muted-foreground">
                  {t('repeats', { count: members.length })}
                </span>
              </span>
            </TextAction>
          </TableHead>
          {columns.map((column) => (
            <TableCell
              key={column}
              data-label={t(`column.${column}`)}
              className={cn(
                'min-w-0 align-top',
                NUMERIC.has(column) && 'tabular-nums md:text-right',
                summary[column] ? CARD_CELL : 'max-md:hidden',
              )}
            >
              {summary[column] ?? null}
            </TableCell>
          ))}
        </TableRow>
        {expanded ? members.map((item) => line(item, true)) : null}
      </Fragment>
    );
  };

  const folded = new Set<string>();
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {full && attempts.length > 2 ? (
        <Input
          type="search"
          size="compact"
          aria-label={t('find')}
          placeholder={t('find')}
          value={query}
          onChange={(event) => {
            setReplacing(null);
            changeView({ query: event.currentTarget.value, open });
          }}
          className="md:max-w-64"
        />
      ) : null}
      {hidden?.length ? (
        <p role="status" className="break-words text-caption text-muted-foreground">
          {t('hiddenSelection', { names: hidden.join(' / ') })}
        </p>
      ) : null}
      <Table aria-label={label} className="max-md:block">
        <TableHeader className="max-md:sr-only">
          <TableRow>
            {onSelect ? <TableHead className="w-10" /> : null}
            <TableHead scope="col">{t(full ? 'column.attempt' : 'column.model')}</TableHead>
            {columns.map((column) => (
              <TableHead
                key={column}
                scope="col"
                className={NUMERIC.has(column) ? 'md:text-right' : undefined}
              >
                {t(`column.${column}`)}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody className="max-md:block">
          {shown.map((item) => {
            const members =
              item.modelKey && !needsAttention(item) ? folds.get(item.modelKey) : undefined;
            if (!members) return line(item);
            if (folded.has(item.modelKey as string)) return null;
            folded.add(item.modelKey as string);
            return fold(item.modelKey as string, members);
          })}
        </TableBody>
      </Table>
    </div>
  );
}
