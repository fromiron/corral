import {
  type RunResultBundle,
  TERMINAL_RUN_STATUSES,
  TERMINAL_WORK_PHASES,
  type WorkCommand,
  type WorkRequest,
  type WorkReview,
} from '@corral/contracts';
import { type RunSummary, summarizeChecks } from '@corral/core';
import { useAgentName } from '@corral/react';
import {
  AgentCard,
  type AgentStatus,
  AgentStatusIcon,
  Button,
  Collapse,
  cn,
  DisclosureChevron,
  focusRing,
  fontWeights,
  nextResponseTarget,
  RequestCardHead,
  RunReason,
  Tooltip,
  useUnconfirmedChecks,
} from '@corral/react/components';
import { Pause, Play, Square } from '@corral/react/icons';
import { createContext, type ReactNode, useContext, useId, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import {
  type OutcomeWord,
  unambiguousCheckReason,
  useCheckVerdict,
  useWorkWords,
} from '../handoffOutcome.tsx';
import { useReading } from '../reading.ts';
import { checksWaiting, latestChecks } from '../runResult.ts';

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
  openArtifact,
}: {
  run: RunSummary | undefined;
  onChange: () => void;
  openArtifact: ((run: string, id: string) => void) | undefined;
}) {
  const { transport } = useServices();
  const t = useTranslations('WorkResult');
  const { work, failed, retry } = useCurrentWork(run);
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
    const chat = from?.closest('[data-chat-view]');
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
        nextResponseTarget(null, chat)?.focus({ preventScroll: true });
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
  return {
    runId: run.runId,
    phase,
    paused,
    disabled,
    send,
    controls: (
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
    decision:
      awaiting || error ? (
        <AgentCard
          role="article"
          aria-label={t('result')}
          data-work-controls=""
          className="text-caption"
        >
          <RequestCardHead title={choosing ? t('decide') : t(paused ? 'paused' : phase)} />
          <div
            data-run-response={run.runId}
            data-testid={choosing ? `approval-${work.approval?.attemptId}` : undefined}
            tabIndex={-1}
            className="outline-none"
          >
            <div className="flex min-w-0 flex-col gap-1 pt-1 pr-4 pl-10 text-muted-foreground">
              {choosing ? <p className="m-0">{t('adoptionHint')}</p> : null}
              {decision ? (
                <p role="status" className="m-0">
                  {t(decision === 'adopt' ? 'adoptHeld' : 'rejectHeld')}
                </p>
              ) : null}
              {!work && !failed ? (
                <p role="status" className="m-0">
                  {t('loading')}
                </p>
              ) : null}
              {error ? (
                <p role="alert" className="m-0 text-destructive">
                  {error}
                </p>
              ) : null}
            </div>
            <div
              data-request-foot
              className="flex flex-wrap items-center gap-2 pt-3 pr-4 pb-3.5 pl-7.5"
            >
              {work?.target && openArtifact ? (
                <Button
                  variant="ghost"
                  size="compact"
                  onClick={() => openArtifact(run.runId, work.target!.artifactVersionId)}
                >
                  {t('view')}
                </Button>
              ) : null}
              {failed ? (
                <Button variant="ghost" size="compact" onClick={retry}>
                  {t('reload')}
                </Button>
              ) : null}
              {choosing ? (
                <span className="ml-auto flex flex-wrap justify-end gap-2">
                  <Button
                    variant="tertiary"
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
                </span>
              ) : null}
            </div>
          </div>
        </AgentCard>
      ) : null,
  };
}

export type WorkResponse = NonNullable<ReturnType<typeof useWorkResponse>>;

export const WorkResponseContext = createContext<WorkResponse | null>(null);

export interface WorkOutcome {
  phase: string;
  checkIds: readonly string[];
  attention: boolean;
  icon: ReactNode;
  heading: ReactNode;
  note: ReactNode;
  actions: ReactNode;
  details: ReactNode;
}

type CheckWord = OutcomeWord & { failed?: boolean };

function noteWith(aside: readonly CheckWord[], note: ReactNode) {
  if (!aside.length) return note;
  return (
    <>
      {note}
      {note ? ' · ' : null}
      {aside.map(({ key, text, alarm, failed }, index) => (
        <span key={key} className={cn(alarm && 'text-warning', failed && 'text-destructive')}>
          {index ? ' · ' : null}
          {text}
        </span>
      ))}
    </>
  );
}

const VERDICT_STATUS: Record<string, AgentStatus> = {
  pass: 'done',
  fail: 'failed',
  revise: 'failed',
  running: 'running',
  submitted: 'done',
  cancelled: 'stopped',
};

export function useWorkOutcome({
  run,
  current: { work, failed, retry },
  bundle,
  onRun,
  onChecks,
  onRevise,
}: {
  run: RunSummary;
  current: ReturnType<typeof useCurrentWork>;
  bundle?: RunResultBundle | null | undefined;
  onRun: (id: string) => void;
  onChecks: () => void;
  onRevise: ResultActions['revise'] | undefined;
}): WorkOutcome | null {
  const t = useTranslations('WorkResult');
  const counts = useTranslations('RunResult');
  const status = useTranslations('RunVerdict');
  const said = useTranslations('ReviewEvidence');
  const say = useWorkWords();
  const word = useCheckVerdict();
  const unconfirmedChecks = useUnconfirmedChecks();
  const label = useAgentName(null);
  const response = useContext(WorkResponseContext);
  const phase = run.work?.phase;
  if (!phase || !TERMINAL_RUN_STATUSES.has(run.status)) return null;
  const reason = work?.reason;
  const checks = work?.checks ?? [];
  const reviews = work?.reviews ?? [];
  const failure =
    phase === 'needs_revision'
      ? work?.failures?.find((item) => item.runId === run.runId)
      : undefined;
  const ended = TERMINAL_WORK_PHASES.has(phase);
  const attention = ended && phase !== 'completed';
  const several = !!work && work.runIds.length > 1;
  const latest = checks.filter((check) => check.runId === run.runId);
  const failedChecks = latest.filter((check) => check.verdict === 'fail' && !check.advisory);
  const failedNames =
    failedChecks.length &&
    `${failedChecks.map((check) => check.name ?? check.commandId).join(', ')} ${t('verdict.fail')}`;
  const evidence =
    bundle && checks.length ? summarizeChecks(bundle.checks, bundle.checkQueue) : null;
  const aside: CheckWord[] = [];
  if (evidence && bundle) {
    const { pending, passed, failed, unconfirmed, advised } = evidence;
    const completed = passed.length + failed.length;
    if (pending.length)
      aside.push({
        key: 'pending',
        text: status(checksWaiting(bundle) ? 'queued' : 'running', {
          completed,
          total: completed + pending.length,
        }),
      });
    if (failed.length)
      aside.push({
        key: 'failed',
        failed: true,
        text:
          failed.length === 1 && failed[0]?.name
            ? said('checkFailed', { name: failed[0].name })
            : counts('checks.fail', { count: failed.length }),
      });
    const notes = say.advised(advised);
    aside.push(...say.unconfirmed(unconfirmed), ...notes.filter((item) => item.alarm));
    if (passed.length)
      aside.push({
        key: 'passed',
        text:
          passed.length === 1 && passed[0]?.name
            ? said('checkPassed', { name: passed[0].name })
            : counts('checks.pass', { count: passed.length }),
      });
    aside.push(...notes.filter((item) => !item.alarm));
  } else {
    aside.push(
      ...say.advised(
        latest.flatMap(({ advisory, commandId, name = commandId }) =>
          advisory ? [{ advisory, name }] : [],
        ),
      ),
    );
  }
  const sameConditions = bundle
    ? latestChecks(bundle.checks).filter(
        (row) =>
          row.matchesFinalTree &&
          row.matchesQueue !== false &&
          row.state === 'completed' &&
          !evidence?.pending.includes(row.commandId) &&
          latest.some(
            (check) =>
              check.commandId === row.commandId &&
              check.verificationId === row.verificationId &&
              check.verdict === row.verdict &&
              check.advisory === row.advisory,
          ),
      )
    : [];
  const own = latest.filter((check) => !check.advisory);
  const [only] = own;
  const passed =
    !evidence && phase === 'completed' && only && own.every((check) => check.verdict === 'pass')
      ? own.length === 1
        ? said('checkPassed', { name: only.name ?? only.commandId })
        : counts('checks.pass', { count: own.length })
      : null;
  function outcomeReason() {
    if (!attention || !reason) return passed;
    if (reason === 'checks_failed' && failedNames) {
      if (!evidence) return failedNames;
      if (
        failedChecks.every((original) =>
          evidence.failed.some(
            (row) =>
              row.commandId === original.commandId && row.name === (original.name ?? row.name),
          ),
        )
      )
        return null;
    }
    if (!evidence && reason === 'repeated_failure' && failedNames)
      return `${failedNames} · ${t(`reasons.${reason}`)}`;
    const unconfirmed = unambiguousCheckReason(reason);
    if (
      (unconfirmed || reason === 'target_changed') &&
      evidence?.unconfirmed.some((check) => check.reason === reason)
    )
      return null;
    if (unconfirmed && !t.has(`reasons.${reason}`)) {
      const check = latest.find((item) => item.reason === reason);
      return check
        ? unconfirmedChecks.said({ name: check.name ?? check.commandId, reason: unconfirmed })
        : unconfirmedChecks.reason({ name: '', reason: unconfirmed });
    }
    return t.has(`reasons.${reason}`) ? (
      t(`reasons.${reason}`)
    ) : (
      <RunReason code={reason} nodeLabel={label} />
    );
  }
  const revisable = work && failure && onRevise;
  const paused = !!run.work?.paused;
  return {
    phase,
    checkIds: sameConditions.map((check) => check.commandId),
    attention,
    icon: (
      <AgentStatusIcon
        status={
          attention
            ? phase === 'cancelled'
              ? 'stopped'
              : 'failed'
            : ended
              ? 'done'
              : paused || phase === 'awaiting_approval'
                ? 'waiting'
                : 'running'
        }
      />
    ),
    heading: (
      <span
        data-presence-label={`work:${run.runId}`}
        className="shrink-0 text-foreground"
        style={{ fontVariationSettings: fontWeights.semibold }}
      >
        {t(
          paused
            ? 'paused'
            : work?.approval?.decision === 'adopt' && phase === 'completed'
              ? 'adopted'
              : phase,
        )}
      </span>
    ),
    note: noteWith(aside, outcomeReason()),
    actions: (
      <>
        {failed ? (
          <Button variant="ghost" size="compact" onClick={retry}>
            {t('reload')}
          </Button>
        ) : null}
        {checks.length ? (
          <Button variant="ghost" size="compact" onClick={onChecks}>
            {t('reports')}
          </Button>
        ) : null}
        {revisable ? (
          <Button variant="primary" size="compact" onClick={() => onRevise(work, failure.summary)}>
            {t('revise')}
          </Button>
        ) : null}
        {response?.runId === run.runId ? response.controls : null}
      </>
    ),
    details:
      work && (checks.length || reviews.length) ? (
        <div className="flex min-w-0 flex-col gap-1">
          {several ? (
            <p className="m-0 text-muted-foreground">
              {t('round', { round: work.round, count: work.remainingContinuations })}
            </p>
          ) : null}
          <ul
            aria-label={t('conditions')}
            className="-mx-1.5 my-0 flex min-w-0 list-none flex-col p-0"
          >
            {checks.map((check) => {
              const why =
                unambiguousCheckReason(check.reason) ??
                bundle?.checks.find(
                  (row) =>
                    row.verificationId === check.verificationId && row.reason === check.reason,
                )?.reason;
              return (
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
                    <AgentStatusIcon
                      status={
                        check.advisory ? 'queued' : (VERDICT_STATUS[check.verdict] ?? 'waiting')
                      }
                    />
                    <span className="min-w-0 text-foreground wrap-anywhere">
                      {check.name ?? check.commandId}
                    </span>
                    <span className={check.advisory || why ? 'min-w-0 wrap-anywhere' : 'shrink-0'}>
                      {why
                        ? unconfirmedChecks.reason({
                            name: check.name ?? check.commandId,
                            reason: why,
                          })
                        : check.advisory
                          ? word(check.advisory)
                          : t(`verdict.${check.verdict}`)}
                    </span>
                    {several ? (
                      <span className="ml-auto shrink-0">
                        {t('roundOnly', { round: work.runIds.indexOf(check.runId) + 1 })}
                      </span>
                    ) : null}
                  </button>
                </li>
              );
            })}
            {reviews.length ? (
              <ReviewRow work={work} reviews={reviews} opened={attention} onRun={onRun} />
            ) : null}
          </ul>
        </div>
      ) : null,
  };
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
