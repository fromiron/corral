import { ApiError } from '@corral/client';
import { type ReviewHistory, ReviewOnce, type WorkReview } from '@corral/contracts';
import type { RunSummary } from '@corral/core';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
  MessageBody,
  Select,
  Tooltip,
} from '@corral/react/components';
import { ScanEye } from '@corral/react/icons';
import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import { useReading } from '../reading.ts';
import { useModelProfiles } from '../useModels.ts';
import { type ResultActions, ReviewFindings, reviewFindingsText } from './WorkResponse.tsx';

type Pending = { body: ReviewOnce; label: string; controller: AbortController; stopping?: boolean };
type Props = { run: RunSummary; enabled: boolean; onRevise: ResultActions['revise'] };

function readChoice(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function remember(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* Storage is optional. */
  }
}

function interrupted(key: string) {
  try {
    return ReviewOnce.safeParse(JSON.parse(readChoice(key) ?? 'null')).data;
  } catch {
    return undefined;
  }
}

function canAdopt(item: WorkReview) {
  return (
    item.status === 'submitted' &&
    !!item.suggestedAnswer &&
    (item.submission?.verdict === 'revise' || item.submission?.verdict === 'pass')
  );
}

export function useAnswerReview({ run, enabled, onRevise }: Props) {
  const { transport, workspaceId } = useServices();
  const t = useTranslations('WorkResult');
  const feedbackText = useTranslations('FeedbackDraft');
  const key = `corral:review:${workspaceId ?? ''}:${run.sessionId}:${run.runId}`;
  const pendingKey = key + ':pending';
  const [open, setOpen] = useState(false);
  const [selected, select] = useState(() => readChoice(key));
  const [attempt, refresh] = useState(0);
  const [last, update] = useState<WorkReview[]>([]);
  const [pending, wait] = useState<Pending>();
  const [unconfirmed, recover] = useState(() => interrupted(pendingKey));
  const [notice, notify] = useState<string>();
  const [blocked, block] = useState<string>();
  const needed =
    enabled &&
    !!(
      open ||
      run.manualReviewCount ||
      last.length ||
      pending ||
      unconfirmed ||
      selected ||
      notice
    );
  const history = useReading(
    run.requestId,
    `${needed}:${run.manualReviewCount ?? 0}:${attempt}`,
    () => (needed ? transport.reviewHistory!(run.requestId) : Promise.resolve(null)),
  );
  const context = history.value?.work.currentRunId === run.runId ? history.value : undefined;
  const reviews = new Map<string, WorkReview>();
  for (const item of [...(context?.reviews ?? []), ...last]) {
    if (item.target.runId === run.runId) reviews.set(item.attemptId, item);
  }
  const records = [...reviews.values()].reverse();
  const lost =
    unconfirmed &&
    unconfirmed.target.runId === run.runId &&
    !records.some((item) => item.operationId === unconfirmed.operationId)
      ? unconfirmed
      : undefined;
  const chosen = records.find((item) => item.attemptId === selected && canAdopt(item));
  const adopt = (item: WorkReview | null) => {
    remember(key, item?.attemptId ?? null);
    select(item?.attemptId ?? null);
  };
  const review = async (body: ReviewOnce, label: string) => {
    if (pending || !transport.reviewOnce) return;
    const controller = new AbortController();
    wait({ controller, body, label });
    setOpen(false);
    block(undefined);
    notify(undefined);
    recover(undefined);
    remember(pendingKey, JSON.stringify(body));
    try {
      const submit = transport.reviewOnce.bind(transport);
      const record = await submit(run.requestId, body, controller.signal).catch((error) => {
        if (controller.signal.aborted && error === controller.signal.reason)
          return submit(run.requestId, body);
        throw error;
      });
      update((current) => [...current, record]);
    } catch (error) {
      if (
        !(error instanceof ApiError) ||
        error.code === 'REQUEST_OUTCOME_UNKNOWN' ||
        error.code === 'UNKNOWN'
      ) {
        recover(body);
        return;
      }
      notify(
        t(
          controller.signal.aborted && error.code === 'TARGET_TERMINAL'
            ? 'verdict.cancelled'
            : 'reviewFailure',
        ),
      );
    } finally {
      wait(undefined);
    }
    if (interrupted(pendingKey)?.operationId === body.operationId) remember(pendingKey, null);
  };
  if (!enabled) return {};
  const retry = () => refresh((value) => value + 1);
  const stopped = !!pending?.stopping;
  const [latest, ...earlier] = records;
  const again =
    !pending && !lost ? (
      <Button
        variant="tertiary"
        size="compact"
        className="self-start"
        onClick={() => setOpen(true)}
      >
        {t('reviewAgain')}
      </Button>
    ) : null;
  const itemView = (item: WorkReview) => {
    const used = chosen?.attemptId === item.attemptId;
    const verdict =
      item.status === 'submitted' ? (item.submission?.verdict ?? 'invalid') : item.status;
    const suggestion = canAdopt(item) && !used ? item.suggestedAnswer : null;
    const { submission } = item;
    const actionable =
      item.status === 'submitted' &&
      submission &&
      (submission.verdict === 'revise' || submission.findings.length || item.suggestedAnswer);
    const revise = () => {
      if (!context || !submission) return;
      const advice = [
        submission.summary,
        reviewFindingsText(submission, t),
        item.suggestedAnswer ? t('proposedAnswer') + '\n' + item.suggestedAnswer : null,
      ]
        .filter(Boolean)
        .join('\n');
      const result = onRevise(context.work, advice);
      block(
        !result || typeof result === 'string' ? feedbackText(result ?? 'busyDraft') : undefined,
      );
    };
    return (
      <div className="flex min-w-0 flex-col items-start gap-2 wrap-anywhere" key={item.attemptId}>
        <p className="m-0 text-caption text-muted-foreground">
          {item.modelId ?? item.modelProfile} · {t('verdict.' + verdict)}
          {item.sameModel ? ` · ${t('same')}` : null}
        </p>
        <ReviewFindings item={item} />
        {suggestion ? (
          <div className="grid w-full min-w-0 justify-items-start gap-2 border-t border-border pt-2">
            <strong className="text-caption">{t('proposedAnswer')}</strong>
            <MessageBody text={suggestion} markdown copy={false} size="chat" />
          </div>
        ) : null}
        <div className="flex flex-wrap items-center gap-2 empty:hidden">
          {suggestion ? (
            <Button variant="secondary" size="compact" onClick={() => adopt(item)}>
              {t('useAnswer')}
            </Button>
          ) : null}
          {context && !pending && actionable ? (
            <Button size="compact" variant={suggestion ? 'tertiary' : 'secondary'} onClick={revise}>
              {t('applyAdvice')}
            </Button>
          ) : null}
          {latest === item ? again : null}
        </div>
      </div>
    );
  };
  const unavailable = needed && !context && history.state !== 'loading';
  const show = !!(pending || lost || notice || latest || (!open && needed));
  return {
    reviewAction: (
      <Tooltip content={t('once')}>
        <Button
          variant="ghost"
          size="icon"
          aria-label={t('once')}
          aria-haspopup="dialog"
          disabled={!!pending || !!lost}
          onClick={() => setOpen(true)}
        >
          <ScanEye />
        </Button>
      </Tooltip>
    ),
    answer: chosen?.suggestedAnswer
      ? {
          text: chosen.suggestedAnswer,
          attribution: t('usingAnswer', { model: chosen.modelId ?? chosen.modelProfile }),
        }
      : undefined,
    reviewPanel: (
      <>
        {open ? (
          <ReviewOnceDialog
            context={context}
            loading={history.state === 'loading'}
            close={() => setOpen(false)}
            retry={retry}
            start={review}
          />
        ) : null}
        {show ? (
          <section
            aria-label={t('advisorReview')}
            className="flex min-w-0 flex-col gap-2 rounded-lg border border-dashed border-border px-3 py-3 text-body wrap-anywhere"
          >
            <div className="flex flex-wrap items-center gap-2">
              <ScanEye className="size-4 text-muted-foreground" aria-hidden />
              <strong>{t('advisorReview')}</strong>
              {chosen ? (
                <Button variant="tertiary" size="compact" onClick={() => adopt(null)}>
                  {t('showOriginal')}
                </Button>
              ) : null}
            </div>
            {pending ? (
              <div className="flex flex-wrap items-center gap-2">
                <span role="status">
                  {pending.label} · {t(stopped ? 'stoppingReview' : 'reviewingNow')}
                </span>
                <Button
                  size="compact"
                  variant="secondary"
                  disabled={stopped}
                  onClick={() => {
                    wait({ ...pending, stopping: true });
                    pending.controller.abort();
                  }}
                >
                  {t('endReview')}
                </Button>
              </div>
            ) : lost ? (
              <div role="alert" className="flex flex-wrap items-center gap-2">
                {t('oneTimeLost')}
                <Button
                  size="compact"
                  variant="secondary"
                  onClick={() => review(lost, lost.profileId)}
                >
                  {t('checkReview')}
                </Button>
              </div>
            ) : notice ? (
              <span role="alert">{notice}</span>
            ) : null}
            {unavailable ? (
              <div role="alert">
                <Button size="compact" variant="secondary" onClick={retry}>
                  {t('reload')}
                </Button>
              </div>
            ) : !latest && !pending && !lost && !notice ? (
              <span role="status">{t('loading')}</span>
            ) : null}
            {latest ? itemView(latest) : null}
            {earlier.length ? (
              <details>
                <summary className="cursor-pointer text-caption text-muted-foreground">
                  {t('earlierReviews', { count: earlier.length })}
                </summary>
                <div className="grid gap-3 pt-2">{earlier.map(itemView)}</div>
              </details>
            ) : null}
            {blocked ? (
              <span role="alert" className="text-caption text-warning">
                {blocked}
              </span>
            ) : null}
            {!latest && notice ? again : null}
          </section>
        ) : null}
      </>
    ),
  };
}

function ReviewOnceDialog({
  context,
  loading,
  close,
  retry,
  start,
}: {
  context: ReviewHistory | undefined;
  loading: boolean;
  close: () => void;
  retry: () => void;
  start: (body: ReviewOnce, label: string) => void;
}) {
  const t = useTranslations('WorkResult');
  const feedbackText = useTranslations('FeedbackDraft');
  const profiles = useModelProfiles(true);
  const available = (profiles && profiles !== 'failed' ? profiles : []).filter(
    (profile) => profile.available,
  );
  const [choice, select] = useState<string>();
  const work = context?.work;
  const selected = choice
    ? available.find((p) => p.profileId === choice)
    : (available.find((p) => p.profileId === work?.options.reviewer?.modelProfile) ??
      available.find((p) => p.profileId === work?.options.choice.modelProfile) ??
      available[0]);
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <DialogContent className="flex flex-col">
        <DialogHeader className="shrink-0">
          <DialogTitle>{t('once')}</DialogTitle>
          <DialogDescription>{t('scope')}</DialogDescription>
        </DialogHeader>
        <DialogPanel className="grid min-w-0 gap-3 text-body">
          {loading || profiles === null ? (
            <p role="status">{t('loading')}</p>
          ) : !context ? (
            <div role="alert" className="flex flex-wrap items-center gap-2">
              {t('noResult')}
              <Button size="compact" variant="secondary" onClick={retry}>
                {t('reload')}
              </Button>
            </div>
          ) : available.length ? (
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span>{feedbackText('reviewer')}</span>
              <Select
                label={feedbackText('reviewer')}
                value={selected?.profileId ?? ''}
                onValueChange={select}
                options={available.map((p) => ({ value: p.profileId, label: p.label }))}
              />
            </div>
          ) : (
            <p role="alert">{feedbackText('reviewUnavailable')}</p>
          )}
        </DialogPanel>
        <DialogFooter>
          <Button variant="secondary" onClick={close}>
            {feedbackText('done')}
          </Button>
          <Button
            variant="primary"
            disabled={loading || !selected || !work?.target}
            onClick={() => {
              if (context && work?.target && selected)
                start(
                  {
                    operationId: `review_${crypto.randomUUID()}`,
                    profileId: selected.profileId,
                    revision: work.revision,
                    target: work.target,
                    criteriaVersionId: context.criteriaVersionId,
                  },
                  selected.label,
                );
            }}
          >
            {t('startReview')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
