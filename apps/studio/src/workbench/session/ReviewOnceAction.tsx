import { ApiError } from '@corral/client';
import type { ReviewOnce, WorkReview } from '@corral/contracts';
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
  Select,
  Tooltip,
} from '@corral/react/components';
import { ScanEye } from '@corral/react/icons';
import { useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import { useReading } from '../reading.ts';
import { useModelProfiles } from '../useModels.ts';
import { type ResultActions, ReviewFindings } from './WorkResponse.tsx';

type Props = { run: RunSummary; onRevise: ResultActions['revise'] };

export function ReviewOnceAction(props: Props) {
  const t = useTranslations('WorkResult');
  const [open, setOpen] = useState(false);
  return (
    <>
      <Tooltip content={t('once')}>
        <Button
          variant="ghost"
          size="icon"
          aria-label={t('once')}
          aria-haspopup="dialog"
          onClick={() => setOpen(true)}
        >
          <ScanEye />
        </Button>
      </Tooltip>
      {open ? <ReviewOnceDialog {...props} close={() => setOpen(false)} /> : null}
    </>
  );
}

function ReviewOnceDialog({ run, onRevise, close }: Props & { close: () => void }) {
  const { transport } = useServices();
  const t = useTranslations('WorkResult');
  const books = useTranslations('Playbooks');
  const composer = useRef<HTMLTextAreaElement | null>(null);
  const [blocked, setBlocked] = useState<string>();
  const profiles = useModelProfiles(true);
  const available = (profiles && profiles !== 'failed' ? profiles : []).filter(
    (profile) => profile.available,
  );
  const [choice, select] = useState<string>();
  const [retry, refresh] = useState(0);
  const history = useReading(run.requestId, String(retry), () =>
    transport.reviewHistory!(run.requestId),
  );
  const context = history.value?.work.currentRunId === run.runId ? history.value : undefined;
  const work = context?.work;
  const selected = choice
    ? available.find((p) => p.profileId === choice)
    : (available.find((p) => p.profileId === work?.options.reviewer?.modelProfile) ??
      available.find((p) => p.profileId === work?.options.choice.modelProfile) ??
      available[0]);
  const [results, update] = useState<WorkReview[]>([]);
  const [pending, setPending] = useState<AbortController>();
  const [lost, recover] = useState<ReviewOnce>();
  const [failed, fail] = useState(false);
  const records = [...(context?.reviews ?? []), ...results].reverse();
  const reviewed = records.length > 0 && !lost;
  const review = async () => {
    if (!context || !work?.target || pending || !transport.reviewOnce || (!lost && !selected))
      return;
    const body = lost ?? {
      operationId: `review_${crypto.randomUUID()}`,
      profileId: selected!.profileId,
      revision: work.revision,
      target: work.target,
      criteriaVersionId: context.criteriaVersionId,
    };
    const controller = new AbortController();
    setPending(controller);
    fail(false);
    try {
      const record = await transport.reviewOnce(run.requestId, body, controller.signal);
      if (!controller.signal.aborted) {
        update([...results, record]);
        recover(undefined);
      }
    } catch (error) {
      if (!controller.signal.aborted || error !== controller.signal.reason) {
        if (
          !(error instanceof ApiError) ||
          error.code === 'REQUEST_OUTCOME_UNKNOWN' ||
          error.code === 'UNKNOWN'
        )
          recover(body);
        else {
          recover(undefined);
          fail(true);
        }
      }
    } finally {
      setPending(undefined);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          pending?.abort();
          close();
        }
      }}
    >
      <DialogContent className="flex flex-col" finalFocus={() => composer.current ?? true}>
        <DialogHeader className="shrink-0">
          <DialogTitle>{t('once')}</DialogTitle>
          <DialogDescription>{t('scope')}</DialogDescription>
        </DialogHeader>
        <DialogPanel className="grid min-w-0 gap-3 text-body">
          {history.state === 'loading' ? (
            <p role="status">{t('loading')}</p>
          ) : !context ? (
            <div role="alert" className="flex flex-wrap items-center gap-2">
              {t('noResult')}
              <Button size="compact" variant="secondary" onClick={() => refresh((n) => n + 1)}>
                {t('reload')}
              </Button>
            </div>
          ) : (
            <>
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span>{books('reviewer')}</span>
                {available.length ? (
                  <Select
                    label={books('reviewer')}
                    disabled={!!pending || !!lost}
                    value={selected?.profileId ?? ''}
                    onValueChange={(value) => {
                      select(value);
                      fail(false);
                    }}
                    options={available.map((profile) => ({
                      label: profile.label,
                      value: profile.profileId,
                    }))}
                  />
                ) : null}
                {!selected && profiles !== null ? (
                  <span role="alert" className="text-danger">
                    {books('reviewUnavailable')}
                  </span>
                ) : null}
              </div>
              {pending ? <div role="status">{t('reviewing')}</div> : null}
              {failed || lost ? (
                <span role="alert" className="text-danger">
                  {t(lost ? 'oneTimeLost' : 'reviewFailure')}
                </span>
              ) : null}
              {records.map((item) => (
                <section
                  key={item.attemptId}
                  className="grid min-w-0 justify-items-start gap-2 break-words border-t pt-3"
                >
                  <strong>
                    {t('review', {
                      model: item.modelId ?? item.modelProfile,
                      result: t(
                        'verdict.' +
                          (item.status === 'submitted'
                            ? (item.submission?.verdict ?? 'invalid')
                            : item.status),
                      ),
                    })}
                  </strong>
                  {item.sameModel !== undefined ? (
                    <span className="text-caption text-muted-foreground">
                      {t(item.sameModel ? 'same' : 'different')}
                    </span>
                  ) : null}
                  <ReviewFindings
                    item={item}
                    {...(!pending
                      ? {
                          onRevise: (feedback: string) => {
                            const result = onRevise(context.work, feedback);
                            if (!result || typeof result === 'string') {
                              setBlocked(books(result ?? 'busyDraft'));
                              return;
                            }
                            composer.current = result.input;
                            close();
                          },
                        }
                      : {})}
                  />
                </section>
              ))}
            </>
          )}
          {blocked ? (
            <span role="alert" className="text-caption text-warning">
              {blocked}
            </span>
          ) : null}
        </DialogPanel>
        <DialogFooter className="shrink-0 flex-wrap">
          <Button variant={reviewed ? 'primary' : 'secondary'} disabled={!!pending} onClick={close}>
            {books('done')}
          </Button>
          {pending ? (
            <Button
              variant="secondary"
              onClick={() => {
                pending.abort();
                recover(undefined);
              }}
            >
              {t('endReview')}
            </Button>
          ) : (
            <Button
              variant={reviewed ? 'secondary' : 'primary'}
              disabled={!context || (!lost && !selected)}
              onClick={review}
            >
              {t(lost ? 'checkReview' : reviewed ? 'reviewAgain' : 'startReview')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
