import type { RunIntegrationRevert, RunResultBundle } from '@corral/contracts';
import { summarizeChecks } from '@corral/core';
import {
  Button,
  Collapse,
  cn,
  DisclosureChevron,
  FileChangeRow,
  focusRingOutside,
  fontWeights,
  MetaDot,
  rowClass,
  SizeScope,
  TextAction,
  Tooltip,
  useUnconfirmedChecks,
} from '@corral/react/components';
import {
  Activity,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  FileDiff,
  LoaderCircle,
  PanelRight,
  Settings,
} from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { Fragment, type ReactNode, useId, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';
import { screenSequence, useCaptureRunText, useCaptureText } from './autoCaptureMessages.ts';
import type { BriefTarget, CriterionTarget } from './briefAnchor.ts';
import type { ChatEdit, EditChecks } from './briefChat.ts';
import { CheckChanges } from './CheckChanges.tsx';
import { touchTarget } from './CheckPreparation.tsx';
import { useRunSetup } from './CheckSetup.tsx';
import { useCheckVerdict } from './handoffOutcome.tsx';
import { MeetingCriterion } from './MeetingCriterion.tsx';
import { useSettingsNavigation } from './navigation.ts';
import type { SessionPanel } from './panels/registry.ts';
import type { ReviewSearch } from './panels/routes.ts';
import { FilePath, RunApply, type RunNumber } from './RunApply.tsx';
import { RunCommands } from './RunCommands.tsx';
import { RunRestore, restorePointOf } from './RunRestore.tsx';
import { RunVerdictLine } from './RunVerdictLine.tsx';
import {
  type BundleCheck,
  type CheckTone,
  checkCoverage,
  checkTone,
  hasResult,
  type IntegrationState,
  latestChecks,
  manualCheckResult,
  resultSummary,
  shownCriteria,
} from './runResult.ts';
import { useRunResultBundle } from './runResultData.ts';
import { type ReviewOpening, readAnswerBrief, reviewFromAnswer } from './runReview.ts';
import type { WorkOutcome } from './session/WorkResponse.tsx';
import { currentVisualPair, runCaptures, viewportLabel } from './visualPairs.ts';
import { useChecksVersion } from './workspaceEvents.ts';

const FILES_SHOWN = 8;
const QUIET = new Set(['RUN_ALREADY_ACTIVE', 'TARGET_NOT_FOUND']);
const NO_SNAPSHOT = new Set(['no_command', 'git_unavailable', 'capture_limit', 'not_confirmed']);
const toneClass: Record<CheckTone, string> = {
  pass: 'text-success',
  fail: 'text-destructive',
  open: 'text-warning',
  running: 'text-muted-foreground',
  waiting: 'text-muted-foreground',
};

function ToneMark({ tone }: { tone: CheckTone }) {
  const Mark =
    tone === 'pass'
      ? CircleCheck
      : tone === 'fail'
        ? CircleAlert
        : tone === 'running'
          ? LoaderCircle
          : CircleDashed;
  return <Mark aria-hidden size={12} className={cn('shrink-0', toneClass[tone])} />;
}

function EditCheckStatus({ checks }: { checks: EditChecks }) {
  const chat = useTranslations('BriefChat');
  const verdict = useTranslations('RunVerdict');
  const result = useTranslations('RunResult.checks');
  const status =
    checks.state === 'unconfigured'
      ? verdict('unconfigured')
      : checks.state === 'not_run'
        ? verdict('notRun')
        : checks.state === 'partial'
          ? verdict('evaluated', { passed: checks.passed, total: checks.total })
          : result(checks.state, { count: checks.count });
  const label = chat('runChecks', { status });
  const uncertain = checks.state === 'unconfirmed' || checks.state === 'partial';
  return (
    <span
      data-testid="run-result-check-status"
      role="status"
      aria-live="off"
      aria-label={label}
      title={label}
      className={cn(
        'inline-flex min-w-0 items-center gap-1 px-1 tabular-nums',
        uncertain ? 'text-warning' : 'text-muted-foreground',
      )}
    >
      <ToneMark tone={checks.state === 'pass' ? 'pass' : uncertain ? 'open' : 'waiting'} />
      <span aria-hidden className="min-w-0 wrap-anywhere">
        {status}
      </span>
    </span>
  );
}

export function useRunResult(sessionId: string | null, runId: string, settled: string) {
  const checks = useChecksVersion();
  const [retry, setRetry] = useState(0);
  const read = useRunResultBundle(sessionId, runId, `${settled}\n${checks}\n${retry}`);
  const bundle = ('value' in read ? read.value : null) ?? null;
  return {
    bundle: bundle && hasResult(bundle) ? bundle : null,
    failed: !bundle && read.state === 'failed' && !QUIET.has(read.error?.code ?? ''),
    retry: () => setRetry((count) => count + 1),
  };
}

export function countsChangedFiles(result: ReturnType<typeof useRunResult>): boolean {
  return result.bundle?.changes.kind === 'snapshot';
}

const QUIET_ROW = 'flex min-w-0 flex-col text-caption';
const OUTCOME_CARD = cn(
  QUIET_ROW,
  'mb-1 rounded-xl border border-border-subtle bg-background px-3.5 py-2',
);
const ROW_LINE = 'flex min-h-7 min-w-0 flex-wrap items-center gap-x-3 gap-y-1';
const FOLD = { className: '-mx-1', innerClassName: 'px-1 pt-2 pb-1' };
const ROW_ACTIONS = 'ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1.5';

function OutcomeWords({ outcome, children }: { outcome: WorkOutcome; children?: ReactNode }) {
  return (
    <>
      <span className="inline-flex size-4 shrink-0 items-center justify-center">
        {outcome.icon}
      </span>
      <span className="min-w-0 wrap-anywhere">
        {outcome.heading}
        {outcome.note ? (
          <>
            {' '}
            <MetaDot /> {outcome.note}
          </>
        ) : null}
        {children ? ' ' : null}
        {children}
      </span>
    </>
  );
}

export function RunResult({
  edit,
  answerActions,
  editChecks = null,
  outcome = null,
  workRound,
  checksAbove = false,
  result,
  sessionId,
  runId,
  held,
  latest,
  runNumber,
  onOpenBrief,
  onOpenPanel,
  onOpenChanges,
  onInspect,
}: {
  edit?: ChatEdit | null;
  answerActions?: ReactNode;
  editChecks?: EditChecks | null;
  outcome?: WorkOutcome | null;
  workRound?: number | undefined;
  checksAbove?: boolean;
  result: ReturnType<typeof useRunResult>;
  sessionId: string;
  runId: string;
  held: boolean;
  latest: boolean;
  runNumber?: RunNumber | undefined;
  onOpenBrief: (target?: BriefTarget) => void;
  onOpenPanel: (panel: Extract<SessionPanel, 'checks' | 'changes'>) => void;
  onOpenChanges: (review: ReviewSearch, opening?: ReviewOpening) => void;
  onInspect?: () => void;
}) {
  const t = useTranslations('RunResult');
  const chat = useTranslations('BriefChat');
  const locale = useLocale() === 'ko' ? 'ko' : 'en';
  const verdictLabel = useTranslations('RunVerdict');
  const workLabel = useTranslations('WorkResult');
  const identity = useTranslations('RunIdentity');
  const panelLabel = useTranslations('SessionPanel');
  const traceLabel = useTranslations('RunSummary');
  const tf = useTranslations('Files');
  const ts = useTranslations('Sessions');
  const { workspaces, mode } = useServices();
  const navigation = useSettingsNavigation();
  const [comparing, setComparing] = useState<number | 'review' | null>(null);
  const comparison = useRef(0);
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState(false);
  const id = useId();
  const { bundle } = result;
  const setup = useRunSetup(latest && !held && mode === 'server' ? bundle : null);
  const point = held ? null : restorePointOf(bundle ?? undefined);
  const number = runNumber?.(runId);
  const briefed = bundle?.source === 'worktree' || bundle?.source === 'pr_review';
  const toggle = () => {
    setSeen(true);
    setOpen((value) => !value);
  };
  const answerButtons = answerActions ? (
    <SizeScope key="answer" size="compact">
      {answerActions}
    </SizeScope>
  ) : null;
  if (!workspaces?.runResultBundle || !bundle) {
    const failure =
      workspaces?.runResultBundle && result.failed ? (
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-caption">
          <p role="alert" className="m-0 text-destructive">
            {t('readFailed')}
          </p>
          <Button variant="tertiary" onClick={result.retry}>
            {tf('retry')}
          </Button>
        </div>
      ) : null;
    if (!outcome) return failure;
    return (
      <>
        <div data-testid="run-outcome" data-work-phase={outcome.phase} className={OUTCOME_CARD}>
          <div className={ROW_LINE}>
            {outcome.details ? (
              <TextAction
                aria-expanded={open}
                aria-controls={id}
                onClick={toggle}
                size="inherit"
                className={touchTarget}
              >
                <OutcomeWords outcome={outcome} />
                <DisclosureChevron open={open} size={12} className="shrink-0 text-current" />
              </TextAction>
            ) : (
              <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
                <OutcomeWords outcome={outcome} />
              </span>
            )}
            <div className={ROW_ACTIONS}>
              {outcome.actions}
              {answerButtons}
            </div>
          </div>
          {outcome.details ? (
            <Collapse id={id} open={open} hideWhenClosed {...FOLD}>
              {seen ? outcome.details : null}
            </Collapse>
          ) : null}
        </div>
        {failure}
      </>
    );
  }
  const { verdict } = bundle;
  const compact = edit && bundle.changes.kind === 'snapshot' ? bundle.changes : null;
  const compactOutcome =
    outcome && (editChecks?.state === 'partial' || editChecks?.state === 'unconfirmed')
      ? { ...outcome, note: null }
      : outcome;
  const guided = latest && briefed && bundle.sessionReview?.guide === true;
  const review = async (button: HTMLElement, criterion?: CriterionTarget, evidence = false) => {
    if (criterion && (bundle.source !== 'worktree' || !bundle.target))
      return onOpenBrief(criterion);
    if (bundle.source !== 'worktree' && !evidence) return onOpenChanges({ scope: 'run', runId });
    const action = criterion?.criterion ?? 'review';
    if (comparing === action) return;
    button.focus({ preventScroll: true });
    const request = ++comparison.current;
    setComparing(action);
    if (compact && evidence && latest && !held && mode === 'server') {
      const prepared = await readAnswerBrief(workspaces, bundle, locale);
      if (request !== comparison.current) return;
      if (prepared) {
        setComparing(null);
        if (!button.isConnected || document.activeElement !== button) return;
        return onOpenBrief(guided ? { prepared, guide: true } : { prepared });
      }
    }
    const [search, opening] = await reviewFromAnswer(
      workspaces,
      bundle,
      criterion ? { criterion, latest } : evidence ? { latest } : undefined,
    );
    if (request !== comparison.current) return;
    setComparing(null);
    if (!button.isConnected || document.activeElement !== button) return;
    if (!('runId' in opening)) {
      if (criterion && !opening.criteriaUnavailable) return onOpenBrief(criterion);
      if (evidence && latest && !opening.notice) {
        if (guided) return onOpenBrief('guide');
        return onOpenBrief();
      }
    }
    onOpenChanges(search, opening);
  };
  const missingReview =
    bundle.source === 'worktree' &&
    verdict?.nextAction === 'none' &&
    bundle.changes.kind === 'unavailable' &&
    (bundle.changes.reason === 'snapshot_missing' || bundle.changes.reason === 'copy_replaced');
  const briefLabel = !latest
    ? t('runEvidence')
    : guided
      ? t(bundle.source === 'pr_review' ? 'guidePr' : 'guideSession')
      : t('briefLabel');
  const coverage = checkCoverage(bundle);
  const manual = bundle.sessionReview?.check;
  const manualFailure =
    verdict &&
    manual?.state === 'failed' &&
    !latestChecks(bundle.checks).some((check) => check.verificationId === manual.verificationId)
      ? manual
      : null;
  const separate = (row: { commandId: string }) => !outcome?.checkIds.includes(row.commandId);
  const checks = bundle.checks.filter(separate);
  const queue = bundle.checkQueue.filter(separate);
  const labelLists = !!outcome?.details && (checks.length > 0 || queue.length > 0);
  const unfinished = !!verdict && verdict.runStatus !== 'succeeded';
  const unconfigured = verdict
    ? verdict.checks.kind === 'unconfigured'
    : resultSummary(bundle).checks === 'none';
  const quietInterruption =
    verdict?.runStatus === 'interrupted' &&
    verdict.checks.kind === 'unconfigured' &&
    !verdict.unresolvedToolFailures &&
    !verdict.changedFilesCount &&
    !verdict.retriedBeforeSuccess &&
    verdict.usageCompleteness !== 'partial_unreported' &&
    bundle.changes.kind === 'unavailable' &&
    (bundle.changes.reason === 'no_workspace' || bundle.changes.reason === 'no_command') &&
    bundle.checkQueue.length === 0 &&
    bundle.checks.length === 0 &&
    !bundle.criteria.latestVerdict &&
    !runCaptures(bundle).length &&
    !bundle.integrations.length &&
    !bundle.proposals.length &&
    !Object.values(resultSummary(bundle).review).some(Boolean);
  const line = quietInterruption ? (
    identity('details')
  ) : bundle.verdict ? (
    <RunVerdictLine
      verdict={bundle.verdict}
      bundle={bundle}
      workRound={workRound}
      lead={!!outcome}
      stateShown={!!outcome || !workRound || bundle.verdict.runStatus !== 'succeeded'}
      checksShown={checksAbove || !!editChecks}
    />
  ) : (
    <span className="inline-flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
      <Summary bundle={bundle} coverage={coverage} checksShown={checksAbove} />
    </span>
  );
  const screens =
    compact && bundle.captures.some((pair) => currentVisualPair(pair, compact.from, compact.to));
  const file = compact?.files[0]?.path;
  const briefAction = compact ? (
    <Button
      data-testid="run-result-brief"
      variant="secondary"
      size="row-compact"
      leadingIcon={PanelRight}
      className={cn(touchTarget, 'wrap-anywhere')}
      aria-busy={comparing === 'review' || undefined}
      onClick={({ currentTarget }) => review(currentTarget, undefined, true)}
    >
      {chat(screens ? 'screens' : 'view')}
    </Button>
  ) : null;
  const setupRow = setup ? (
    <div className={ROW_LINE} data-testid="run-result-setup">
      {setup}
    </div>
  ) : null;
  return (
    <div
      data-testid="run-result"
      data-work-phase={outcome?.phase}
      className={compact || (quietInterruption && !outcome) ? cn(QUIET_ROW, 'pb-2') : OUTCOME_CARD}
    >
      {compact ? (
        <div aria-live="off" className="flex min-w-0 flex-wrap items-center gap-1">
          {edit === 'typo' ? null : briefAction}
          <Button
            size="row-compact"
            variant="ghost"
            leadingIcon={FileDiff}
            className={cn(touchTarget, 'wrap-anywhere tabular-nums')}
            onClick={() => onOpenChanges({ scope: 'run', runId, file })}
          >
            {edit === 'typo' ? file : chat('files', { count: compact.files.length })}
          </Button>
          {edit !== 'typo' && onInspect ? (
            <Button
              size="row-compact"
              variant="ghost"
              className={touchTarget}
              leadingIcon={Activity}
              onClick={onInspect}
            >
              {chat('history')}
            </Button>
          ) : null}
          {editChecks ? <EditCheckStatus checks={editChecks} /> : null}
          <Tooltip content={identity('details')}>
            <Button
              data-testid="run-result-line"
              variant="ghost"
              size="icon-compact"
              aria-expanded={open}
              aria-controls={id}
              aria-label={identity('details')}
              className={touchTarget}
              onClick={toggle}
            >
              <DisclosureChevron open={open} size={12} />
            </Button>
          </Tooltip>
          <div key="actions" className="contents">
            {answerButtons}
          </div>
        </div>
      ) : (
        <div className={ROW_LINE}>
          <TextAction
            data-testid="run-result-line"
            aria-expanded={open}
            aria-controls={id}
            onClick={toggle}
            size="inherit"
            className={touchTarget}
          >
            {outcome ? <OutcomeWords outcome={outcome}>{line}</OutcomeWords> : line}
            {manualFailure ? (
              <span className="min-w-0 wrap-anywhere text-destructive">
                {t('manualFailed', { name: manualFailure.name })}
              </span>
            ) : null}
            <DisclosureChevron open={open} size={12} className="shrink-0 text-current" />
          </TextAction>
          <div key="actions" className={ROW_ACTIONS}>
            {coverage.earlier.length &&
            workspaces.changesSinceCheck &&
            bundle.changes.kind === 'snapshot' ? (
              <CheckChanges
                key={runId}
                runId={runId}
                sessionId={sessionId}
                endTree={bundle.changes.to}
                checks={coverage.earlier}
                onChecks={() => onOpenPanel('checks')}
              />
            ) : manualFailure ||
              (!checksAbove &&
                (coverage.fail ||
                  coverage.unconfirmed.length ||
                  coverage.advised.some(({ advisory }) => advisory !== 'already_failing'))) ? (
              <Button variant="ghost" size="compact" onClick={() => onOpenPanel('checks')}>
                {verdictLabel('openChecks')}
              </Button>
            ) : null}
            {briefed ? (
              <TextAction
                data-testid="run-result-brief"
                aria-label={number ? t('openRunBrief', { label: briefLabel, number }) : undefined}
                onClick={({ currentTarget }) => {
                  if (!latest || (bundle.source === 'worktree' && bundle.target))
                    return review(currentTarget, undefined, true);
                  if (guided) onOpenBrief('guide');
                  else onOpenBrief();
                }}
                size="inherit"
                className={cn(touchTarget, 'min-w-0 whitespace-normal text-left')}
              >
                <PanelRight aria-hidden size={12} />
                {briefLabel}
              </TextAction>
            ) : null}
            {verdict?.nextAction === 'review_changes' || missingReview ? (
              <Button
                variant="secondary"
                size="compact"
                aria-busy={comparing === 'review' || undefined}
                onClick={({ currentTarget }) => review(currentTarget)}
              >
                {verdictLabel('review')}
              </Button>
            ) : !unfinished && bundle.verdict?.nextAction === 'inspect_failure' && onInspect ? (
              <Button variant="ghost" size="compact" onClick={onInspect}>
                {traceLabel('inspectFailure')}
              </Button>
            ) : null}
            {outcome?.actions}
            {answerButtons}
          </div>
        </div>
      )}
      {compact ? null : setupRow}
      <Collapse id={id} open={open} hideWhenClosed {...FOLD}>
        {seen ? (
          <div className="flex min-w-0 flex-col gap-3">
            {compact ? (
              <>
                <div className={ROW_LINE}>
                  {compactOutcome ? (
                    <OutcomeWords outcome={compactOutcome}>{line}</OutcomeWords>
                  ) : (
                    line
                  )}
                  {edit === 'typo' ? briefAction : null}
                  {outcome?.actions}
                </div>
                {setupRow}
              </>
            ) : null}
            {labelLists ? (
              <span className="text-muted-foreground">{workLabel('conditions')}</span>
            ) : null}
            {outcome?.details}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 empty:hidden">
              {onInspect &&
              (!compact || edit === 'typo') &&
              (unfinished || verdict?.nextAction !== 'inspect_failure') ? (
                <TextAction onClick={onInspect} size="inherit" className="shrink-0">
                  <Activity aria-hidden size={12} />
                  {panelLabel('trace')}
                </TextAction>
              ) : null}
              {!setup && unconfigured && mode === 'server' && bundle.target ? (
                <Link
                  data-testid="run-result-set-up-checks"
                  {...navigation.link('project', bundle.target.projectId, 'row:checks')}
                  className={cn(
                    'inline-flex min-w-0 items-center gap-1.5 rounded-sm text-muted-foreground no-underline hover:text-foreground',
                    touchTarget,
                    focusRingOutside,
                  )}
                >
                  <Settings aria-hidden size={12} />
                  {t('setUpChecks')}
                </Link>
              ) : null}
            </div>
            {quietInterruption && verdict ? (
              <div className="flex flex-wrap items-center gap-2">
                <RunVerdictLine verdict={verdict} bundle={bundle} />
              </div>
            ) : null}
            {bundle.verdict ? (
              <div className="flex flex-wrap items-center gap-x-1.5 empty:hidden">
                <Summary bundle={bundle} coverage={coverage} />
              </div>
            ) : null}
            <Changes bundle={bundle} onOpenChanges={onOpenChanges} />
            <Captures bundle={bundle} />
            {labelLists ? <span className="text-muted-foreground">{t('latestChecks')}</span> : null}
            <RunResultChecks
              checks={checks}
              queue={queue}
              commandSaid={Boolean(bundle.verdict) && !checksAbove}
            />
            <RunCommands run={bundle} onTrace={onInspect} />
            <Criteria
              criteria={bundle.criteria}
              comparing={comparing}
              onOpen={
                briefed
                  ? (criterion, button) =>
                      review(button, {
                        criterion,
                        runId,
                        versionId: bundle.criteria.versionId,
                        number,
                      })
                  : undefined
              }
            />
            <Proposals bundle={bundle} />
            <ConversationReview bundle={bundle} onOpenPanel={onOpenPanel} />
            {bundle.source === 'worktree' ? (
              <RunApply
                sessionId={sessionId}
                runId={runId}
                integrations={bundle.integrations}
                held={held}
                runNumber={runNumber}
                unread={bundle.changes.kind === 'unavailable'}
                listed={
                  bundle.changes.kind === 'snapshot'
                    ? bundle.changes.files.map((file) => file.path)
                    : undefined
                }
                className="border-border not-first:border-t not-first:pt-3"
              />
            ) : bundle.source === 'pr_review' ? (
              <p className="m-0 border-border not-first:border-t not-first:pt-3 text-muted-foreground">
                {t('review')}
              </p>
            ) : null}
            {point ? (
              <div
                className={cn(
                  'flex min-w-0 flex-col gap-2',
                  bundle.source === 'worktree' || bundle.source === 'pr_review'
                    ? null
                    : 'border-border not-first:border-t not-first:pt-3',
                )}
              >
                <RunRestore
                  sessionId={sessionId}
                  name={number ? ts('runNumber', { number }) : runId}
                  point={point}
                />
              </div>
            ) : null}
          </div>
        ) : null}
      </Collapse>
    </div>
  );
}

function Summary({
  bundle,
  coverage,
  checksShown = false,
}: {
  bundle: RunResultBundle;
  checksShown?: boolean;
  coverage: ReturnType<typeof checkCoverage>;
}) {
  const t = useTranslations('RunResult');
  const tw = useTranslations('Workbench');
  const ts = useTranslations('Sessions');
  const tc = useTranslations('Criteria');
  const tv = useTranslations('Artifact.verdict');
  const { detail, reason } = useUnconfirmedChecks();
  const summary = resultSummary(bundle);
  const last = bundle.integrations.at(-1);
  const parts: { key: string; node: ReactNode }[] = [];
  if (summary.files && !bundle.verdict)
    parts.push({
      key: 'files',
      node: (
        <>
          <FileDiff aria-hidden size={12} className="shrink-0" />
          {tw('changeCount', { count: summary.files.count })}
          {summary.files.counted && summary.files.count ? (
            <span className="tabular-nums">
              +{summary.files.additions} −{summary.files.deletions}
            </span>
          ) : null}
        </>
      ),
    });
  else if (
    !summary.files &&
    bundle.changes.kind === 'unavailable' &&
    bundle.changes.reason !== 'no_workspace' &&
    bundle.changes.reason !== 'no_command'
  )
    parts.push({
      key: 'files',
      node: (
        <>
          <FileDiff aria-hidden size={12} className="shrink-0" />
          {t('unread')}
        </>
      ),
    });
  if (bundle.ownerUnconfirmed)
    parts.push({
      key: 'ownerUnconfirmed',
      node: <span className="text-warning">{t('ownerUnconfirmed')}</span>,
    });
  if (!checksShown && !bundle.verdict && coverage.unconfirmed.length) {
    const { fail, unconfirmed, pass } = coverage;
    if (fail)
      parts.push({
        key: 'failed',
        node: <span className="text-destructive">{t('checks.fail', { count: fail })}</span>,
      });
    parts.push({
      key: 'unconfirmed',
      node: (
        <span className="text-warning">
          {t('checks.unconfirmed', { count: unconfirmed.length })} — {detail(unconfirmed)}
        </span>
      ),
    });
    if (pass) parts.push({ key: 'passed', node: t('checks.pass', { count: pass }) });
  } else if (summary.checks === 'none') {
    if (!checksShown && !bundle.verdict) parts.push({ key: 'checks', node: ts('notChecked') });
  } else if (!checksShown && summary.checks && !bundle.verdict)
    parts.push({
      key: 'checks',
      node: (
        <>
          <ToneMark tone={summary.checks.tone} />
          <span className={summary.checks.tone === 'fail' ? 'text-destructive' : undefined}>
            {t(`checks.${summary.checks.tone}`, { count: summary.checks.count })}
          </span>
        </>
      ),
    });
  if (summary.verdict)
    parts.push({ key: 'criteria', node: tc('last', { verdict: tv(summary.verdict) }) });
  else if (summary.criteria)
    parts.push({ key: 'criteria', node: t('criteria', { count: summary.criteria }) });
  if (summary.captures)
    parts.push({ key: 'captures', node: t('captures', { count: summary.captures }) });
  if (last && summary.integration)
    parts.push({
      key: 'applied',
      node:
        last.revert &&
        (summary.integration === 'applied' ||
          summary.integration === 'partial' ||
          summary.integration === 'uncertain') ? (
          <AppliedState said={`revert_${last.revert.state}`} />
        ) : (
          <AppliedState said={summary.integration} />
        ),
    });
  if (summary.proposals)
    parts.push({ key: 'proposals', node: t('proposals', { count: summary.proposals }) });
  const { check, integration, pullRequest } = summary.review;
  const manual = manualCheckResult(bundle);
  if (check && manual)
    parts.push({
      key: 'manual',
      node: (
        <>
          <ToneMark tone={manual.tone} />
          {check.state === 'failed' ? (
            <span className="text-destructive">{t('manualFailed', { name: check.name })}</span>
          ) : (
            <span className={toneClass[manual.tone]}>
              {t('conversation.check', { name: check.name })} —{' '}
              {reason({ name: check.name, reason: manual.reason }) ?? t('tone.open')}
            </span>
          )}
        </>
      ),
    });
  if (integration)
    parts.push({
      key: 'reviewApply',
      node: <span className="text-warning">{t(`reviewApply.${integration.state}`)}</span>,
    });
  if (pullRequest?.reason)
    parts.push({
      key: 'pullRequest',
      node: t(`pullRequest.${pullRequest.reason}`, { number: pullRequest.number }),
    });
  return parts.map((part, index) => (
    <Fragment key={part.key}>
      {index ? <MetaDot /> : null}
      <span
        className={cn(
          'inline-flex gap-1',
          part.key === 'manual' ? 'items-start [&>svg]:mt-0.5' : 'items-center',
          part.key === 'manual' || part.key === 'unconfirmed'
            ? 'min-w-0 wrap-anywhere'
            : 'whitespace-nowrap',
        )}
      >
        {part.node}
      </span>
    </Fragment>
  ));
}

function AppliedState({
  said,
}: {
  said: IntegrationState | `revert_${RunIntegrationRevert['state']}`;
}) {
  const t = useTranslations('RunResult.state');
  return (
    <span
      data-testid="run-result-applied"
      className={
        said === 'applied' || said === 'applying' || said === 'revert_reverted'
          ? undefined
          : 'text-warning'
      }
    >
      {t(said)}
    </span>
  );
}

function Changes({
  bundle,
  onOpenChanges,
}: {
  bundle: RunResultBundle;
  onOpenChanges: (review: ReviewSearch) => void;
}) {
  const t = useTranslations('RunResult');
  const td = useTranslations('DirectSnapshot');
  const [all, setAll] = useState(false);
  const { changes, runId } = bundle;
  if (changes.kind === 'unavailable')
    return changes.reason === 'no_workspace' ? null : (
      <p className="m-0 text-muted-foreground">
        {NO_SNAPSHOT.has(changes.reason)
          ? td('noSnapshot', { reason: td(`reason.${changes.reason}`) })
          : t(`unavailable.${changes.reason}`)}
      </p>
    );
  if (changes.kind !== 'snapshot') return null;
  const outside = changes.partial ?? [];
  if (!changes.files.length && !outside.length) return null;
  const shown = all ? changes.files : changes.files.slice(0, FILES_SHOWN);
  const rest = changes.files.length - shown.length;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      {shown.length ? (
        <ul
          aria-label={t('group.files')}
          data-testid="run-result-files"
          className="m-0 -ml-2 flex list-none flex-col p-0"
        >
          {shown.map((file) => (
            <li key={file.path} className="min-w-0">
              <FileChangeRow
                file={file}
                data-review-file={file.path}
                onChoose={(path) => onOpenChanges({ scope: 'run', runId, file: path })}
              />
            </li>
          ))}
        </ul>
      ) : null}
      {rest > 0 ? (
        <TextAction onClick={() => setAll(true)} size="inherit" className="self-start underline">
          {t('more', { count: rest })}
        </TextAction>
      ) : null}
      {outside.length ? (
        <p
          data-testid="run-result-partial"
          className="m-0 flex min-w-0 flex-wrap items-baseline gap-x-2 text-muted-foreground"
        >
          <span className="shrink-0">{td('outside')}</span>
          {outside.map((write) => (
            <FilePath key={`${write.at}:${write.path}`} path={write.path} />
          ))}
        </p>
      ) : null}
    </div>
  );
}

function Captures({ bundle }: { bundle: RunResultBundle }) {
  const visual = useTranslations('ProofBrief.visual');
  const captureRun = useCaptureRunText();
  const auto = useCaptureText();
  const t = useTranslations('RunResult');
  const { workspaces } = useServices();
  const captures = runCaptures(bundle);
  if (!captures.length || !workspaces) return null;
  return (
    <ul
      aria-label={t('group.captures')}
      data-testid="run-result-captures"
      className="m-0 flex list-none flex-col gap-2 p-0"
    >
      {captures.map((pair) => (
        <li
          key={`${pair.base.captureId}:${pair.head.captureId}`}
          className={cn(
            'grid min-w-0 gap-2',
            pair.previousStateUnavailable
              ? 'grid-cols-[minmax(0,2fr)_minmax(0,1fr)]'
              : 'grid-cols-2',
          )}
        >
          {pair.screen || pair.route ? (
            <p className="col-span-2 m-0 text-caption whitespace-pre-wrap wrap-anywhere">
              {pair.screen ? screenSequence(auto, pair.screen) : pair.route} ·{' '}
              {viewportLabel(pair.viewport)} · {visual(`themes.${pair.theme}`)}
            </p>
          ) : null}
          {pair.reusedFrom || pair.capturedRunNumber ? (
            <p className="col-span-2 m-0 text-caption text-muted-foreground wrap-anywhere">
              {captureRun(pair)}
            </p>
          ) : null}
          {pair.private ? (
            <p
              className="col-span-2 m-0 text-caption"
              style={{ fontVariationSettings: fontWeights.semibold }}
            >
              {visual('private')}
            </p>
          ) : null}
          {pair.previousStateUnavailable || pair.readyOnlyAfter ? (
            <p className="col-span-2 m-0 text-caption wrap-anywhere">
              {auto(pair.previousStateUnavailable ? 'previousUnavailable' : 'readyOnlyAfter')}
            </p>
          ) : null}
          {(pair.previousStateUnavailable
            ? (['head', 'base'] as const)
            : (['base', 'head'] as const)
          ).map((side) => {
            const reached = side === 'base' && pair.previousStateUnavailable;
            const name = pair.screen?.route ?? pair.route ?? pair.scenarioId;
            const label = t(side === 'base' ? 'before' : 'after', { name });
            const caption = pair.previousStateUnavailable
              ? reached
                ? `${visual('base')} · ${auto('reached')}`
                : visual('head')
              : t(side === 'base' ? 'side.before' : 'side.after');
            return (
              <figure key={side} className="relative m-0 min-w-0">
                <img
                  src={workspaces.proofCaptureImageUrl(bundle.sessionId, pair[side].captureId)}
                  alt={reached ? `${label} · ${auto('reached')}` : label}
                  width={pair[side].width}
                  height={pair[side].height}
                  loading="lazy"
                  className="h-auto max-h-48 w-full rounded-lg border border-border object-contain object-top"
                />
                <figcaption
                  aria-hidden
                  className={cn(
                    'text-muted-foreground',
                    pair.previousStateUnavailable
                      ? 'mt-1 text-caption wrap-anywhere'
                      : 'absolute top-1.5 left-1.5 rounded-sm bg-background/85 px-1',
                  )}
                >
                  {caption}
                </figcaption>
              </figure>
            );
          })}
        </li>
      ))}
    </ul>
  );
}

export function RunResultChecks({
  checks,
  queue,
  commandSaid,
}: {
  checks: readonly BundleCheck[];
  queue: RunResultBundle['checkQueue'];
  commandSaid: boolean;
}) {
  const t = useTranslations('RunResult');
  const tk = useTranslations('Checks');
  const tq = useTranslations('CheckQueue');
  const compare = useTranslations('Compare');
  const word = useCheckVerdict();
  const { reason } = useUnconfirmedChecks();
  const { unconfirmed: open, advised: advisories } = summarizeChecks(checks, queue);
  const unconfirmed = new Map(open.map((check) => [check.commandId, check]));
  const advised = new Map(advisories.map((check) => [check.commandId, check.advisory]));
  const queued = [...new Map(queue.map((entry) => [entry.commandId, entry])).values()].filter(
    (entry) => entry.state !== 'skipped' || unconfirmed.has(entry.commandId),
  );
  const queueIds = new Set(queued.map((entry) => entry.commandId));
  const rows = latestChecks(checks).filter(
    (row) => !row.matchesFinalTree || row.matchesQueue === false || !queueIds.has(row.commandId),
  );
  if (!rows.length && !queued.length) return null;
  return (
    <ul
      aria-label={tk('title')}
      data-testid="run-result-checks"
      className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0"
    >
      {rows.map((check) => {
        const cancelled = check.state === 'cancelled';
        const tone = cancelled ? 'waiting' : checkTone(check);
        const advisory = advised.get(check.commandId);
        const current = check.matchesFinalTree && check.matchesQueue !== false;
        const why =
          cancelled && !advisory
            ? { name: check.name, reason: 'cancelled' as const }
            : tone === 'open'
              ? current
                ? unconfirmed.get(check.commandId)
                : check.reason && { name: check.name, reason: check.reason }
              : undefined;
        return (
          <li key={check.verificationId} className="inline-flex min-w-0 items-center gap-1">
            <ToneMark tone={advisory ? 'waiting' : !current && tone === 'pass' ? 'open' : tone} />
            <span className="min-w-0 break-words">{check.name}</span>
            <span
              className={cn(
                advisory
                  ? 'text-muted-foreground'
                  : tone === 'pass'
                    ? current
                      ? 'sr-only'
                      : 'text-muted-foreground'
                    : toneClass[tone],
              )}
            >
              {why ? reason(why) : advisory ? word(advisory) : t(`tone.${tone}`)}
            </span>
            {current ? null : (
              <span className="text-muted-foreground">
                {t(check.matchesFinalTree ? 'earlierSettings' : 'earlier')}
              </span>
            )}
          </li>
        );
      })}
      {queued.map((entry) => {
        const tone = entry.state === 'running' ? 'running' : 'waiting';
        const why = unconfirmed.get(entry.commandId);
        const saidAbove = commandSaid && entry.commandId === open[0]?.commandId;
        const because =
          why && !(saidAbove && why.missingCommand)
            ? reason(why)
            : entry.reason
              ? tq(`reason.${entry.reason}`)
              : undefined;
        return (
          <li
            key={`queue:${entry.commandId}`}
            title={entry.state === 'skipped' ? undefined : (because ?? undefined)}
            className="inline-flex min-w-0 items-center gap-1"
          >
            <ToneMark tone={tone} />
            <span className="min-w-0 break-words">{entry.name}</span>
            <span className={toneClass[tone]}>
              {entry.state === 'skipped'
                ? because
                  ? tq('skipped', { reason: because })
                  : compare('verdict.none')
                : t(`tone.${tone}`)}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function Criteria({
  criteria,
  comparing,
  onOpen,
}: {
  criteria: RunResultBundle['criteria'];
  comparing: number | 'review' | null;
  onOpen: ((criterion: number, button: HTMLElement) => void) | undefined;
}) {
  const t = useTranslations('RunResult');
  const rows = shownCriteria(criteria.rows);
  if (!rows.length) return null;
  return (
    <ol
      aria-label={t('group.criteria')}
      data-testid="run-result-criteria"
      className="m-0 flex list-none flex-col gap-1 p-0"
    >
      {rows.map((row) => {
        const required = row.reviewFindings.filter((finding) => finding.severity === 'required');
        const advisory = row.reviewFindings.length - required.length + row.counterFindings.length;
        const said = (
          <>
            <span className="shrink-0 text-muted-foreground tabular-nums">{row.index}.</span>
            <span className="min-w-0 flex-1 basis-40">{row.text}</span>
            {required.length ? (
              <span className="text-destructive">{t('required', { count: required.length })}</span>
            ) : null}
            {advisory ? (
              <span className="text-warning">{t('advisory', { count: advisory })}</span>
            ) : null}
          </>
        );
        return (
          <li key={row.index} className="min-w-0">
            {onOpen ? (
              <button
                type="button"
                data-criterion={row.index}
                aria-busy={comparing === row.index || undefined}
                onClick={({ currentTarget }) => onOpen(row.index, currentTarget)}
                className={cn(recordRow, 'flex-wrap gap-y-0')}
              >
                {said}
              </button>
            ) : (
              <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">{said}</span>
            )}
            {criteria.source && row.meetingItemId ? (
              <MeetingCriterion row={row} source={criteria.source} />
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}

const recordRow = cn(
  rowClass,
  'flex w-full min-w-0 items-baseline gap-2 rounded-sm py-0.5 text-foreground',
);
const NEEDS_HAND = new Set(['pending', 'partial', 'failed', 'conflict']);

function Proposals({ bundle }: { bundle: RunResultBundle }) {
  const t = useTranslations('RunResult');
  const tl = useTranslations('LspProposals');
  if (!bundle.proposals.length) return null;
  return (
    <ul
      aria-label={t('group.proposals')}
      data-testid="run-result-proposals"
      className="m-0 flex list-none flex-col p-0"
    >
      {bundle.proposals.map((proposal) => (
        <li key={proposal.proposalId} className="min-w-0">
          <Link
            to="/sessions/$sessionId/review"
            params={{ sessionId: bundle.sessionId }}
            className={recordRow}
          >
            <span className="min-w-0 flex-1 break-words">{proposal.title}</span>
            <span
              className={cn(
                'shrink-0',
                NEEDS_HAND.has(proposal.state) ? 'text-warning' : 'text-muted-foreground',
              )}
            >
              {tl(`states.${proposal.state}`)}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

function ConversationReview({
  bundle,
  onOpenPanel,
}: {
  bundle: RunResultBundle;
  onOpenPanel: (panel: Extract<SessionPanel, 'checks' | 'changes'>) => void;
}) {
  const t = useTranslations('RunResult');
  const { reason } = useUnconfirmedChecks();
  const review = bundle.sessionReview;
  const listed = latestChecks(bundle.checks).some(
    (row) => row.verificationId === review?.check?.verificationId,
  );
  const check = listed ? null : (review?.check ?? null);
  const { integration = null, pullRequest = null } = review ?? {};
  if (!check && !integration && !pullRequest) return null;
  const manual = manualCheckResult(bundle);
  return (
    <ul
      aria-label={t('group.conversation')}
      data-testid="run-result-conversation"
      className="m-0 flex list-none flex-col p-0"
    >
      {check && manual ? (
        <li className="min-w-0">
          <button type="button" className={recordRow} onClick={() => onOpenPanel('checks')}>
            <ToneMark tone={manual.tone} />
            <span className="min-w-0 break-words">
              {t('conversation.check', { name: check.name })}
            </span>
            <span className={toneClass[manual.tone]}>
              {reason({ name: check.name, reason: manual.reason }) ?? t(`tone.${manual.tone}`)}
            </span>
          </button>
        </li>
      ) : null}
      {integration ? (
        <li className="min-w-0">
          <Link
            to="/sessions/$sessionId/review"
            params={{ sessionId: bundle.sessionId }}
            className={cn(recordRow, NEEDS_HAND.has(integration.state) && 'text-warning')}
          >
            {t(`reviewApply.${integration.state}`)}
          </Link>
        </li>
      ) : null}
      {pullRequest ? (
        <li className="min-w-0">
          <button type="button" className={recordRow} onClick={() => onOpenPanel('changes')}>
            {pullRequest.reason
              ? t(`pullRequest.${pullRequest.reason}`, { number: pullRequest.number })
              : t('pullRequest.open', { number: pullRequest.number })}
          </button>
        </li>
      ) : null}
    </ul>
  );
}
