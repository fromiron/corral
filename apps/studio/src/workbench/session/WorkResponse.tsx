import {
  TERMINAL_RUN_STATUSES,
  TERMINAL_WORK_PHASES,
  type WorkCommand,
  type WorkRequest,
  type WorkReview,
} from '@corral/contracts';
import type { RunSummary } from '@corral/core';
import { useAgentName } from '@corral/react';
import {
  type AgentStatus,
  AgentStatusIcon,
  Button,
  Collapse,
  cn,
  DisclosureChevron,
  focusRing,
  fontWeights,
  RunReason,
  Tooltip,
} from '@corral/react/components';
import { Pause, Play, Square } from '@corral/react/icons';
import { type RefObject, useId, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import { useReading } from '../reading.ts';
import type { PanelResponse } from './PendingTray.tsx';

export type ResultActions = {
  revise: (
    work: WorkRequest,
    feedback: string,
  ) => { input: HTMLTextAreaElement | null } | 'existingDraft' | 'busyDraft' | undefined;
};

export function pendingWork(run: RunSummary) {
  return !!run.work && !TERMINAL_WORK_PHASES.has(run.work.phase);
}

export function useCurrentWork(run: RunSummary | undefined) {
  const { transport } = useServices();
  const [attempt, retry] = useState(0);
  const read = useReading(run?.requestId ?? '', String(run?.work?.revision) + '/' + attempt, () =>
    run ? transport.getWorkRequest(run.requestId) : Promise.resolve(null),
  );
  const work = read.value;
  return {
    failed: read.state === 'failed' || (read.state === 'ready' && !work),
    retry: () => retry((n) => n + 1),
    work:
      work && work.currentRunId === run?.runId && work.revision === run.work?.revision
        ? work
        : null,
  };
}

export function useWorkResponse({
  run,
  onChange,
  input,
  openArtifact,
}: {
  run: RunSummary | undefined;
  onChange: () => void;
  input: RefObject<HTMLTextAreaElement | null>;
  openArtifact: ((run: string, id: string) => void) | undefined;
}) {
  const { transport } = useServices();
  const t = useTranslations('WorkResult');
  const { work, failed, retry } = useCurrentWork(run);
  const [folded, fold] = useState<string | null>(null);
  const [posting, post] = useState<string | null>(null);
  const [problem, showProblem] = useState<{ key: string; message: string } | null>(null);
  const sending = useRef(false);
  const key = run?.requestId + '/' + run?.work?.revision;
  const disabled = posting === key || run?.work?.phase === 'stopping';
  const send = async (action: WorkCommand['action']) => {
    if (!run?.work || disabled || sending.current) return;
    const { requestId, runId } = run;
    const revision = run.work.revision;
    const header = { requestId, runId, revision, commandId: `control_${revision}_${action}` };
    let command: WorkCommand;
    if (action === 'adopt' || action === 'reject') {
      if (!work?.approval || !work.target) return;
      command = { ...header, action, attemptId: work.approval.attemptId, target: work.target };
    } else command = { ...header, action };
    sending.current = true;
    post(key);
    showProblem(null);
    const from = document.activeElement;
    try {
      const receipt = await transport.controlWork(command);
      if (receipt.status === 'rejected') {
        showProblem({
          key,
          message: t(receipt.error?.code === 'APPROVAL_STALE' ? 'changed' : 'stale'),
        });
        post(null);
      } else if (
        from?.closest('[data-work-controls]') &&
        (document.activeElement === from || document.activeElement === document.body)
      ) {
        input.current?.focus({ preventScroll: true });
      }
    } catch {
      showProblem({ key, message: t('lost') });
      post(null);
    } finally {
      sending.current = false;
      onChange();
    }
  };
  if (!run?.work || !TERMINAL_RUN_STATUSES.has(run.status)) return null;
  const { phase, paused } = run.work;
  const awaiting = phase === 'awaiting_approval';
  const decision = work?.approval?.decision;
  const choosing = awaiting && work?.approval && !decision;
  const error = problem?.key === key ? problem.message : null;
  const pause = paused ? 'resume' : 'pause';
  const expanded = !!error || folded !== run.requestId;
  const response: PanelResponse = {
    runId: run.runId,
    kind: 'work',
    details: false,
    showDetails: () => {},
    expanded,
    setExpanded: (open) => fold(open ? null : run.requestId),
    work: {
      phase,
      line: {
        glyph: paused || awaiting ? 'waiting' : 'running',
        tone: paused || awaiting ? 'warning' : 'neutral',
        text: paused ? t('paused') : awaiting && expanded ? t('result') : t(phase),
      },
    },
    navigation: (
      <span data-work-controls="" className="flex shrink-0 gap-0.5">
        <Tooltip content={t(pause)}>
          <Button
            variant="ghost"
            size="icon-compact"
            aria-label={t(pause)}
            disabled={disabled}
            onClick={() => void send(pause)}
          >
            {paused ? <Play /> : <Pause />}
          </Button>
        </Tooltip>
        <Tooltip content={t('stop')}>
          <Button
            variant="ghost"
            size="icon-compact"
            aria-label={t('stop')}
            disabled={disabled}
            onClick={() => void send('stop')}
          >
            <Square />
          </Button>
        </Tooltip>
      </span>
    ),
    body: (
      <section
        data-pending-tray=""
        data-work-controls=""
        aria-label={t('result')}
        className="grid min-w-0 gap-1.5 px-2 pb-2"
      >
        <div
          data-run-response={run.runId}
          data-testid={choosing ? `approval-${work.approval?.attemptId}` : undefined}
          className="grid gap-1.5"
        >
          {choosing ? (
            <>
              <span style={{ fontVariationSettings: fontWeights.semibold }}>{t('decide')}</span>
              <span className="text-caption text-muted-foreground">{t('adoptionHint')}</span>
            </>
          ) : null}
          {decision ? (
            <span role="status">{t(decision === 'adopt' ? 'adoptHeld' : 'rejectHeld')}</span>
          ) : null}
          {work ? (
            <div className="flex flex-wrap items-center gap-1">
              {work.target && openArtifact ? (
                <Button
                  variant="tertiary"
                  size="compact"
                  onClick={() => openArtifact(run.runId, work.target!.artifactVersionId)}
                >
                  {t('view')}
                </Button>
              ) : null}
              {choosing ? (
                <>
                  <Button
                    variant="secondary"
                    size="compact"
                    disabled={disabled}
                    onClick={() => void send('reject')}
                  >
                    {t('reject')}
                  </Button>
                  <Button
                    variant="primary"
                    size="compact"
                    disabled={disabled}
                    onClick={() => void send('adopt')}
                  >
                    {t('adopt')}
                  </Button>
                </>
              ) : null}
              {!choosing && !decision ? (
                <span className="text-caption text-muted-foreground">
                  {t('round', { round: work.round, count: work.remainingContinuations })}
                </span>
              ) : null}
            </div>
          ) : failed ? (
            <Button variant="secondary" onClick={retry}>
              {t('reload')}
            </Button>
          ) : (
            <span role="status">{t('loading')}</span>
          )}
          {error ? (
            <p role="alert" className="text-caption text-destructive">
              {error}
            </p>
          ) : null}
        </div>
      </section>
    ),
  };
  return { response, send, paused, disabled };
}

const VERDICT_STATUS: Record<string, AgentStatus> = {
  pass: 'done',
  fail: 'failed',
  revise: 'failed',
  running: 'running',
  submitted: 'done',
  cancelled: 'stopped',
};

export function WorkOutcome({
  run,
  current: { work, failed, retry },
  onRun,
  onChecks,
  onRevise,
}: {
  run: RunSummary;
  current: ReturnType<typeof useCurrentWork>;
  onRun: (id: string) => void;
  onChecks: () => void;
  onRevise: ResultActions['revise'] | undefined;
}) {
  const t = useTranslations('WorkResult');
  const label = useAgentName(null);
  const phase = run.work?.phase;
  if (!phase) return null;
  const reason = work?.reason;
  const checks = work?.checks ?? [];
  const reviews = work?.reviews ?? [];
  const failure =
    phase === 'needs_revision'
      ? work?.failures?.find((item) => item.runId === run.runId)
      : undefined;
  const important = TERMINAL_WORK_PHASES.has(phase) && phase !== 'completed';
  const several = !!work && work.runIds.length > 1;
  const explained = reason === 'checks_failed' && checks.some((check) => check.verdict === 'fail');
  const revisable = work && failure && onRevise;
  return (
    <section
      data-work-phase={phase}
      aria-label={t('conditions')}
      className={cn(
        'flex min-w-0 flex-col gap-2 text-caption text-muted-foreground',
        important && 'rounded-xl border border-border/60 px-4 py-3',
      )}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span
          className={important ? 'text-body text-warning' : 'text-foreground'}
          style={{ fontVariationSettings: fontWeights.semibold }}
        >
          {t(
            run.work?.paused
              ? 'paused'
              : work?.approval?.decision === 'adopt' && phase === 'completed'
                ? 'adopted'
                : phase,
          )}
        </span>
        {several ? (
          <span>{t('round', { round: work.round, count: work.remainingContinuations })}</span>
        ) : null}
      </div>
      {important && reason && !explained ? (
        <p className="wrap-anywhere">
          {t.has('reasons.' + reason) ? (
            t('reasons.' + reason)
          ) : (
            <RunReason code={reason} nodeLabel={label} />
          )}
        </p>
      ) : null}
      {work && (checks.length || reviews.length) ? (
        <ul className="-mx-1.5 flex min-w-0 flex-col">
          {checks.map((check) => (
            <li
              key={JSON.stringify([
                check.runId,
                check.commandId,
                check.verificationId ?? check.executionId,
              ])}
            >
              <button
                type="button"
                className={outcomeRow}
                title={check.tree?.slice(0, 8)}
                onClick={() => onRun(check.runId)}
              >
                <AgentStatusIcon status={VERDICT_STATUS[check.verdict] ?? 'waiting'} />
                <span className="min-w-0 text-foreground wrap-anywhere">
                  {check.name ?? check.commandId}
                </span>
                <span className="shrink-0">{t('verdict.' + check.verdict)}</span>
                {several ? (
                  <span className="ml-auto shrink-0">
                    {t('roundOnly', { round: work.runIds.indexOf(check.runId) + 1 })}
                  </span>
                ) : null}
              </button>
            </li>
          ))}
          {reviews.length ? (
            <ReviewRow work={work} reviews={reviews} opened={important} onRun={onRun} />
          ) : null}
        </ul>
      ) : null}
      {revisable || failed || checks.length ? (
        <div className="flex flex-wrap items-center gap-2">
          {revisable ? (
            <Button
              variant="secondary"
              size="compact"
              onClick={() => onRevise(work, failure.summary)}
            >
              {t('revise')}
            </Button>
          ) : null}
          {checks.length ? (
            <Button variant="tertiary" size="compact" onClick={onChecks}>
              {t('reports')}
            </Button>
          ) : null}
          {failed ? (
            <Button variant="tertiary" size="compact" onClick={retry}>
              {t('reload')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

const outcomeRow = cn(
  'flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-lg px-1.5 py-1.5 text-left hover:bg-hover',
  focusRing,
);

function ReviewRow({
  work,
  reviews,
  opened,
  onRun,
}: {
  work: WorkRequest;
  reviews: readonly WorkReview[];
  opened: boolean;
  onRun: (id: string) => void;
}) {
  const t = useTranslations('WorkResult');
  const id = useId();
  const [chosen, choose] = useState<boolean | null>(null);
  const open = chosen ?? opened;
  const last = reviews.at(-1);
  if (!last) return null;
  const verdict = (last.status === 'submitted' && last.submission?.verdict) || last.status;
  return (
    <li>
      <button
        type="button"
        className={outcomeRow}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => choose(!open)}
      >
        <AgentStatusIcon status={VERDICT_STATUS[verdict] ?? 'waiting'} />
        <span className="min-w-0 text-foreground wrap-anywhere">
          {t('reviewBy', { model: last.modelId ?? last.modelProfile })}
        </span>
        <span className="shrink-0">{t('verdict.' + verdict)}</span>
        {last.sameModel !== undefined ? (
          <span className="min-w-0 truncate">{t(last.sameModel ? 'same' : 'different')}</span>
        ) : null}
        <DisclosureChevron open={open} size={14} className="ml-auto shrink-0" />
      </button>
      <Collapse id={id} open={open} hideWhenClosed>
        <div className="flex flex-col gap-3 py-1 pr-1.5 pl-7.5">
          {reviews.map((item) => (
            <div key={item.attemptId} className="grid justify-items-start gap-1 wrap-anywhere">
              <ReviewFindings item={item} />
              <Button variant="tertiary" size="compact" onClick={() => onRun(item.target.runId)}>
                {t('reviewRound', { round: work.runIds.indexOf(item.target.runId) + 1 })}
              </Button>
            </div>
          ))}
        </div>
      </Collapse>
    </li>
  );
}

export function reviewFindingsText(
  submission: NonNullable<WorkReview['submission']>,
  t: ReturnType<typeof useTranslations<'WorkResult'>>,
) {
  return submission.findings.map((f) => t('finding', { n: f.criterion, text: f.issue })).join('\n');
}

export function ReviewFindings({ item }: { item: WorkReview }) {
  const t = useTranslations('WorkResult');
  const { submission } = item;
  if (!submission)
    return item.reason ? (
      <span className="wrap-anywhere">
        {t.has('reasons.' + item.reason)
          ? t('reasons.' + item.reason)
          : t('unconfirmed', { reason: item.reason })}
      </span>
    ) : null;
  const findings = reviewFindingsText(submission, t);
  return (
    <>
      {item.status === 'cancelled' ? <span>{t('late')}</span> : null}
      <p className="m-0 whitespace-pre-wrap">{submission.summary}</p>
      {findings ? <p className="m-0 whitespace-pre-wrap">{findings}</p> : null}
    </>
  );
}
