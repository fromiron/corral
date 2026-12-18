import {
  TERMINAL_RUN_STATUSES,
  TERMINAL_WORK_PHASES,
  type WorkCommand,
  type WorkRequest,
  type WorkReview,
} from '@corral/contracts';
import type { RunSummary } from '@corral/core';
import { useAgentName } from '@corral/react';
import { Button, fontWeights, RunReason, Tooltip } from '@corral/react/components';
import { Pause, Play, Square } from '@corral/react/icons';
import { type RefObject, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import { useReading } from '../reading.ts';
import type { PanelResponse } from './PendingTray.tsx';

export type ResultActions = {
  improve: (runId: string) => void;
  revise: (
    work: WorkRequest,
    feedback: string,
  ) => { input: HTMLTextAreaElement | null } | 'existingDraft' | 'busyDraft' | undefined;
};

export function pendingWork(run: RunSummary) {
  return !!run.work && !TERMINAL_WORK_PHASES.has(run.work.phase);
}

function useCurrentWork(run: RunSummary | undefined) {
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

export function WorkOutcome({
  run,
  onRun,
  onChecks,
  onRevise,
}: {
  run: RunSummary;
  onRun: (id: string) => void;
  onChecks: () => void;
  onRevise: ResultActions['revise'] | undefined;
}) {
  const t = useTranslations('WorkResult');
  const { work, failed, retry } = useCurrentWork(run);
  const label = useAgentName(null);
  const phase = run.work?.phase;
  if (!phase) return null;
  const reason = work?.reason;
  const last = work?.reviews?.at(-1);
  const failure =
    phase === 'needs_revision'
      ? work?.failures?.find((item) => item.runId === run.runId)
      : undefined;
  const important = TERMINAL_WORK_PHASES.has(phase) && phase !== 'completed';
  const review = last?.status === 'submitted' ? last.submission : undefined;
  return (
    <section
      data-work-phase={phase}
      aria-label={t('conditions')}
      className="grid min-w-0 gap-1 text-caption text-muted-foreground"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span
          className={important ? 'text-warning' : 'text-foreground'}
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
        {work && work.runIds.length > 1 ? (
          <span>{t('round', { round: work.round, count: work.remainingContinuations })}</span>
        ) : null}
      </div>
      {important && reason ? (
        <p className="wrap-anywhere">
          {t.has('reasons.' + reason) ? (
            t('reasons.' + reason)
          ) : (
            <RunReason code={reason} nodeLabel={label} />
          )}
        </p>
      ) : null}
      {failed ? (
        <Button variant="tertiary" size="compact" onClick={retry}>
          {t('reload')}
        </Button>
      ) : null}
      {work?.checks?.length ? (
        <div className="grid justify-items-start gap-0.5">
          {work.checks.map((check) => (
            <Button
              key={JSON.stringify([
                check.runId,
                check.commandId,
                check.verificationId ?? check.executionId,
              ])}
              size="compact"
              variant="ghost"
              className="h-auto max-w-full whitespace-normal break-all text-left"
              onClick={() => onRun(check.runId)}
            >
              {t('check', {
                round: work.runIds.indexOf(check.runId) + 1,
                name: check.name ?? check.commandId,
                result: t('verdict.' + check.verdict),
              })}
              {check.tree ? ' · ' + check.tree.slice(0, 8) : ''}
            </Button>
          ))}
          <Button variant="tertiary" size="compact" onClick={onChecks}>
            {t('reports')}
          </Button>
        </div>
      ) : null}
      {last ? (
        <details className="min-w-0" open={important || undefined}>
          <summary className="cursor-pointer break-words">
            {t('review', {
              model: last.modelId ?? last.modelProfile,
              result: t('verdict.' + (review?.verdict ?? last.status)),
            })}
            {last.sameModel !== undefined ? ' · ' + t(last.sameModel ? 'same' : 'different') : ''}
          </summary>
          {work?.reviews?.map((item) => (
            <div key={item.attemptId} className="grid justify-items-start gap-1 break-words py-1">
              <Button variant="tertiary" size="compact" onClick={() => onRun(item.target.runId)}>
                {t('reviewRound', { round: work.runIds.indexOf(item.target.runId) + 1 })}
              </Button>
              <ReviewFindings item={item} />
            </div>
          ))}
        </details>
      ) : null}
      {work && failure && onRevise ? (
        <Button
          variant="secondary"
          size="compact"
          className="justify-self-start"
          onClick={() => onRevise(work, failure.summary)}
        >
          {t('revise')}
        </Button>
      ) : null}
    </section>
  );
}

export function ReviewFindings({
  item,
  onRevise,
}: {
  item: WorkReview;
  onRevise?: (feedback: string) => void;
}) {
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
  const findings = submission.findings
    .map((f) => t('finding', { n: f.criterion, text: f.issue }))
    .join('\n');
  return (
    <>
      {item.status === 'cancelled' ? <span>{t('late')}</span> : null}
      <p className="m-0 whitespace-pre-wrap">{submission.summary}</p>
      {findings ? <p className="m-0 whitespace-pre-wrap">{findings}</p> : null}
      {onRevise && submission.verdict === 'revise' && item.status === 'submitted' ? (
        <Button
          variant="secondary"
          size="compact"
          onClick={() => onRevise([submission.summary, findings].join('\n'))}
        >
          {t('revise')}
        </Button>
      ) : null}
    </>
  );
}
