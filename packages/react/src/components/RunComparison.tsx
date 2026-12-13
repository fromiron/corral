import {
  type CorralDefinition,
  type ReasoningPolicy,
  type RunResultBundle,
  TERMINAL_RUN_STATUSES,
} from '@corral/contracts';
import type { RunProjection } from '@corral/core';
import { Fragment, type ReactElement, type ReactNode, useId, useMemo, useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { diffLines } from '../artifacts/diff.ts';
import { GitBranch } from '../icons.ts';
import { fontWeights } from '../lib/font-weight.ts';
import { agentName } from '../run/advisor.ts';
import {
  attemptCost,
  attemptUsage,
  type CheckVerdict,
  type CompareKey,
  compareRuns,
  comparisonDefinition,
  comparisonSlots,
  definitionDifferences,
  externalAttemptUsage,
  forkShape,
  type RunCheckLine,
} from '../run/compare.ts';
import { estimateRunCost, type ModelPrices } from '../run/cost.ts';
import { requestOpen } from '../run/transcript.ts';
import { type Attempt, AttemptsTable, type AttemptsView } from './AttemptsTable.tsx';
import { ComparisonEvidenceBasis } from './ComparisonEvidenceBasis.tsx';
import { type ChangedFile, FileChangeRow } from './FileChangeRow.tsx';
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

type ComparedFile = Pick<ChangedFile, 'path' | 'status'> & Partial<ChangedFile>;

export interface ComparedRunEvidence {
  readFailed?: boolean;
  changes: ComparedFile[] | null;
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
  evidence?: ComparedRunEvidence | undefined;
  bundle?: RunResultBundle | null | undefined;
  model?: string | null | undefined;
  externalModel?: { name: string; key: string } | undefined;
}

const SHOWN_FILES = 5;
const VERDICT_COLOR = {
  pass: 'green',
  fail: 'red',
  inconclusive: 'amber',
  none: 'gray',
  waiting: 'gray',
} as const;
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

interface Slots {
  continuationAs?: ((id: string) => ReactNode) | undefined;
  prices?: ModelPrices | undefined;
  nameAs?: (run: ComparedRun, name: ReactNode) => ReactNode;
  briefAction?: (run: ComparedRun) => ReactNode;
  changesAction?: (run: ComparedRun) => ReactNode;
  fileLink?: (run: ComparedRun, path: string) => ReactElement | undefined;
  checkAs?: (run: ComparedRun, verdict: ReactNode, label: string, id: string) => ReactNode;
  filesAction?: (first: ComparedRun, second: ComparedRun) => ReactNode;
}

const sameValue = (values: readonly unknown[]) =>
  values.length > 1 &&
  values.every((value) => value != null && JSON.stringify(value) === JSON.stringify(values[0]));
const startOf = (run: ComparedRun) =>
  run.bundle?.changes.kind === 'snapshot' ? run.bundle.changes.from : null;
const elapsedOf = ({ startedAt, endedAt }: RunProjection) =>
  startedAt && endedAt ? Math.max(0, Date.parse(endedAt) - Date.parse(startedAt)) : null;

function foreignEnvironments(runs: readonly ComparedRun[]): Set<string> {
  const first = new Map<string, string | null>();
  const foreign = new Set<string>();
  for (const run of runs)
    for (const check of run.bundle?.checks ?? []) {
      if (!check.matchesFinalTree) continue;
      if (!first.has(check.commandId)) first.set(check.commandId, check.fingerprint ?? null);
      else if (first.get(check.commandId) !== (check.fingerprint ?? null))
        foreign.add(run.projection.runId);
    }
  return foreign;
}

export type ComparisonView = { picked: readonly string[]; diff: boolean; table?: AttemptsView };

export function RunComparison({
  runs,
  members,
  view,
  onViewChange,
  ...slots
}: Slots & {
  runs: readonly ComparedRun[];
  view?: ComparisonView;
  onViewChange?: (view: ComparisonView) => void;
  members?: readonly Pick<Attempt, 'id' | 'runId' | 'model' | 'modelKey' | 'error'>[] | undefined;
}) {
  const ta = useTranslations('Attempts');
  const permissions = useTranslations('Composer.permissionMode');
  const [local, setLocal] = useState<ComparisonView>({ picked: [], diff: false });
  const current = view ?? local;
  const { picked, diff } = current;
  const changeView = onViewChange ?? setLocal;
  const chosen = comparisonSlots(runs, picked);
  const [first, second] = chosen;
  const paired = (run: ComparedRun) => !!first && !!second && (run === first || run === second);
  const requests = runs.map((run) => run.request?.trim() || null);
  const request = sameValue(requests) ? requests[0] : null;
  const starts = runs.map(startOf);
  const known = starts.filter(Boolean);
  const definitions = runs.map((run) =>
    run.definition ? comparisonDefinition(run.definition) : null,
  );
  const mode = runs[0]?.projection.permissionMode;
  const differentPermissions = runs.some((run) => run.projection.permissionMode !== mode);
  const shared = [
    mode && runs.length > 1 && !differentPermissions
      ? `${permissions('fieldLabel')} · ${permissions(mode)}`
      : null,
    sameValue(starts) ? `${ta('shared.start')} ${String(starts[0]).slice(0, 7)}` : null,
    sameValue(definitions) ? ta('shared.definition') : null,
    sameValue(runs.map((run) => run.definition?.input ?? null)) ? ta('shared.inputs') : null,
  ].filter(Boolean);
  const foreign = foreignEnvironments(runs);
  const started: Attempt[] = runs.map((run) => ({
    id: run.projection.runId,
    runId: run.projection.runId,
    name: run.name,
    model: run.model ?? null,
    modelKey: run.model ? `${run.externalModel?.key ?? run.model}\n${run.request ?? ''}` : null,
    modelRequestsUnobserved: !!run.externalModel,
    status: run.projection.status,
    error: null,
    bundle: run.bundle ?? null,
    readFailed: run.evidence?.readFailed === true,
    usage: run.externalModel
      ? externalAttemptUsage(run.projection)
      : (run.bundle?.usage ?? attemptUsage(run.projection)),
    cost: attemptCost(run.projection, slots.prices),
    elapsedMs: elapsedOf(run.projection),
    ...(differentPermissions && run.projection.permissionMode
      ? {
          permissionLabel: `${permissions('fieldLabel')} · ${permissions(run.projection.permissionMode)}`,
        }
      : {}),
    differentStart: known.length > 1 && !!startOf(run) && startOf(run) !== known[0],
    differentEnvironment: foreign.has(run.projection.runId),
  }));
  const startedById = new Map(started.map((attempt) => [attempt.runId, attempt]));
  const attempts: Attempt[] = members
    ? members.flatMap((member) => {
        if (member.runId) {
          const row = startedById.get(member.runId);
          return row
            ? [
                {
                  ...row,
                  model: row.model ?? member.model,
                  modelKey: member.modelKey ?? row.modelKey,
                },
              ]
            : [];
        }
        return [
          {
            ...member,
            name: null,
            status: null,
            bundle: null,
            usage: null,
            cost: null,
            elapsedMs: null,
          },
        ];
      })
    : started;
  const labels = new Map(
    attempts.map((attempt, i) => {
      const slot = chosen.findIndex((run) => run.projection.runId === attempt.runId);
      const role = slot === 0 ? ta('baselineA') : slot === 1 ? ta('comparisonB') : null;
      const label = [
        role,
        ta('ordinal', { number: i + 1 }),
        attempt.model,
        attempt.name !== attempt.model ? attempt.name : null,
      ]
        .filter(Boolean)
        .join(' · ');
      return [attempt.id, label] as const;
    }),
  );
  const named = (run: ComparedRun): ComparedRun => ({
    ...run,
    name: labels.get(run.projection.runId) ?? run.name,
  });
  const original = (run: ComparedRun) =>
    runs.find((item) => item.projection.runId === run.projection.runId) ?? run;

  return (
    <div className="flex min-w-0 flex-col gap-8">
      <section className="flex min-w-0 flex-col gap-3">
        {request ? (
          <p data-part="request" className="line-clamp-3 whitespace-pre-line break-words text-body">
            {request}
          </p>
        ) : null}
        {shared.length ? (
          <p data-part="same" className={`flex flex-wrap gap-x-2 ${LABEL}`}>
            <span>{ta('same')}</span>
            <span className="text-foreground">{shared.join(' · ')}</span>
          </p>
        ) : null}
        <AttemptsTable
          attempts={attempts}
          continuationAs={slots.continuationAs}
          labels={labels}
          view={current.table}
          onViewChange={(table) => changeView({ ...current, table })}
          label={ta('heading', { count: attempts.length })}
          {...(runs.length > 2
            ? {
                selected: picked,
                onSelect: (id: string, slot?: 0 | 1) =>
                  changeView({
                    ...current,
                    picked:
                      slot !== undefined
                        ? picked.map((value, index) => (index === slot ? id : value))
                        : picked.includes(id)
                          ? picked.filter((item) => item !== id)
                          : [...picked, id],
                    diff: false,
                  }),
              }
            : {})}
          nameAs={(attempt, name) => {
            const run = runs.find((item) => item.projection.runId === attempt.runId);
            return run && !paired(run) && slots.nameAs ? slots.nameAs(run, name) : name;
          }}
        />
      </section>
      {first && second ? (
        <RunPair
          key={`${first.projection.runId}:${second.projection.runId}`}
          a={named(first)}
          b={named(second)}
          requestShown={!!request}
          showDiff={diff}
          setShowDiff={(diff) => changeView({ ...current, diff })}
          prices={slots.prices}
          nameAs={(run, name) => slots.nameAs?.(original(run), name) ?? name}
          briefAction={(run) => slots.briefAction?.(original(run))}
          changesAction={(run) => slots.changesAction?.(original(run))}
          fileLink={(run, path) => slots.fileLink?.(original(run), path)}
          checkAs={(run, verdict, label, id) =>
            slots.checkAs?.(original(run), verdict, label, id) ?? verdict
          }
          filesAction={(left, right) => slots.filesAction?.(original(left), original(right))}
        />
      ) : null}
    </div>
  );
}

function RunPair({
  a,
  b,
  requestShown,
  showDiff,
  setShowDiff,
  prices,
  nameAs = (_run, name) => name,
  changesAction,
  briefAction,
  fileLink,
  checkAs = (_run, verdict) => verdict,
  filesAction,
}: Slots & {
  a: ComparedRun;
  b: ComparedRun;
  requestShown: boolean;
  showDiff: boolean;
  setShowDiff: (value: boolean) => void;
}) {
  const t = useTranslations('Compare');
  const permissions = useTranslations('Composer.permissionMode');
  const tq = useTranslations('CheckQueue');
  const tr = useTranslations('Reasoning');
  const ta = useTranslations('Advice');
  const to = useTranslations('Observation');
  const tStatus = usePresenceWord();
  const format = useFormatter();
  const tableId = useId();
  const outputsId = useId();
  const evidenceId = useId();

  const rerunOf = (run: ComparedRun) =>
    run.projection.branchedFrom?.artifactVersionId === null ? run.projection.branchedFrom : null;
  const originOf = (run: ComparedRun) => run.projection.forkedFrom?.runId ?? rerunOf(run)?.runId;
  const [left, right] = [a, b];
  const runs = [left, right] as const;
  const [original, next] = originOf(a) === b.projection.runId ? [b, a] : [a, b];
  const forked = next.projection.forkedFrom?.runId === original.projection.runId;
  const rerun =
    !forked && rerunOf(next)?.runId === original.projection.runId ? rerunOf(next) : null;
  const derived = forked || !!rerun;
  const shape = forked && next.definition ? forkShape(next.projection, next.definition) : null;
  const differences =
    !rerun && original.definition && next.definition
      ? definitionDifferences(original.definition, next.definition)
      : null;
  const stepName = (nodeId: string) => agentName(next.definition, nodeId, ta('advisor'));
  const nameOf = (run: ComparedRun) => run.name ?? t('unnamedRun');
  const lineage = (run: ComparedRun) =>
    t(run === original ? 'role.original' : forked ? 'role.fork' : 'role.again');
  const tagOf = (run: ComparedRun) => (derived ? `${lineage(run)} · ${nameOf(run)}` : nameOf(run));
  const sharedRequest =
    !requestShown && left.request && left.request === right.request ? left.request : null;
  const withEvidence = runs.some((run) => run.evidence);
  const checkRows = [
    ...new Map(
      runs.flatMap((run) => run.evidence?.checks ?? []).map((line) => [line.id, line.name]),
    ),
  ];
  const checksUnread = runs.some((run) => run.evidence && run.evidence.checks === null);

  const rows = compareRuns(left.projection, right.projection);
  const value = (key: CompareKey, v: string | number | null, run: ComparedRun) => {
    if (run.externalModel) {
      if (key === 'mode') return 'ACP';
      if (key === 'models') return run.externalModel.name;
      if (key === 'modelCalls') return to('modelRequestsUnobserved');
      if (key === 'outputTokens' && !externalAttemptUsage(run.projection))
        return to('unobservedLine');
    }
    if (v === null) return '—';
    if (key === 'elapsed' && typeof v === 'number')
      return t('seconds', { value: Math.round(v / 100) / 10 });
    if (key === 'status') return tStatus(String(v));
    if (key === 'mode') return t(`mode.${v}`);
    return typeof v === 'number' ? format.number(v) : v;
  };
  const figure = (key: CompareKey, run: ComparedRun) => {
    const row = rows.find((item) => item.key === key);
    return row ? value(key, run === left ? row.a : row.b, run) : '—';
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
  const pending = (run: ComparedRun) => !TERMINAL_RUN_STATUSES.has(run.projection.status);
  const unread = (run: ComparedRun) =>
    run.evidence?.readFailed
      ? t('evidenceReadFailed')
      : pending(run)
        ? t('pendingResult')
        : t('noRecord');
  const verdict = (run: ComparedRun, id: string, name: string) => {
    const lines = run.evidence?.checks;
    if (!lines) return <span className="text-muted-foreground">{unread(run)}</span>;
    const found: CheckVerdict = lines.find((line) => line.id === id)?.verdict ?? 'none';
    const word = found === 'waiting' ? tq('waiting') : t(`verdict.${found}`);
    return checkAs(
      run,
      <Badge variant="dot" color={VERDICT_COLOR[found]} data-verdict={found}>
        {word}
      </Badge>,
      t('checkLink', { check: name, verdict: word }),
      id,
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
              {derived ? <span className={LABEL}>{lineage(run)}</span> : null}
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
              {left.projection.permissionMode !== right.projection.permissionMode ? (
                <span className={LABEL}>
                  {permissions('fieldLabel')} ·{' '}
                  {run.projection.permissionMode
                    ? permissions(run.projection.permissionMode)
                    : t('noRecord')}
                </span>
              ) : null}
              {!sharedRequest && !requestShown && run.request ? (
                <p className="line-clamp-3 whitespace-pre-line break-words text-body">
                  {run.request}
                </p>
              ) : null}
            </div>
          ))}
        </div>
        {withEvidence ? (
          <div className={ROW}>
            <div className="flex min-w-0 flex-col items-start gap-1">
              <span className={LABEL}>{t('changes')}</span>
              {filesAction?.(left, right)}
            </div>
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
                  {run.bundle ? (
                    <ComparisonEvidenceBasis bundle={run.bundle} name={nameOf(run)} />
                  ) : null}
                  {!files ? (
                    run.bundle ? null : (
                      <span className="text-muted-foreground">{unread(run)}</span>
                    )
                  ) : files.length === 0 ? (
                    <span className="text-muted-foreground">{t('noChanges')}</span>
                  ) : (
                    <>
                      <ul className="flex w-full min-w-0 flex-col gap-0.5">
                        {files.slice(0, SHOWN_FILES).map((file) => {
                          const link = fileLink?.(run, file.path);
                          return (
                            <li key={file.path} className="min-w-0">
                              <FileChangeRow
                                file={{ additions: null, deletions: null, binary: false, ...file }}
                                render={link ?? <span />}
                                className={link ? 'pointer-coarse:min-h-11' : 'pointer-events-none'}
                              />
                            </li>
                          );
                        })}
                      </ul>
                      {files.length > SHOWN_FILES ? (
                        <span className={LABEL}>
                          {t('moreFiles', { count: files.length - SHOWN_FILES })}
                        </span>
                      ) : null}
                    </>
                  )}
                  <div className="flex flex-wrap gap-x-3 empty:hidden">
                    {files ? changesAction?.(run) : null}
                    {run.bundle?.source === 'worktree' || run.bundle?.source === 'pr_review'
                      ? briefAction?.(run)
                      : null}
                  </div>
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
                {run.evidence && run.evidence.checks === null ? unread(run) : '—'}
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
                      {run.released
                        ? t('released')
                        : pending(run)
                          ? t('pendingResult')
                          : t('noOutput')}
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
                    const leftValue = value(row.key, row.a, left);
                    const rightValue = value(row.key, row.b, right);
                    const differs =
                      left.externalModel || right.externalModel
                        ? leftValue !== rightValue
                        : row.differs;
                    return (
                      <TableRow
                        key={row.key}
                        index={index}
                        className={differs ? 'bg-primary/10' : undefined}
                        data-differs={differs}
                      >
                        <TableHead scope="row" className="break-keep align-top">
                          {t(`row.${row.key}`)}
                        </TableHead>
                        <TableCell className={cellClass}>{leftValue}</TableCell>
                        <TableCell className={cellClass}>{rightValue}</TableCell>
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
