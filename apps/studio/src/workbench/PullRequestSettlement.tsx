import {
  canonicalJson,
  type PullRequestMergeTarget,
  type PullRequestView,
} from '@corral/contracts';
import {
  Button,
  CopyTextButton,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogPanel,
  DialogTitle,
} from '@corral/react/components';
import { useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';
import { shortHash } from './automation.ts';
import { type PrAction, usePullRequestSettlement } from './pullRequestSettlementData.ts';

export function PullRequestSettlement({
  sessionId,
  view,
  onChanged,
  readOnly = false,
}: {
  sessionId: string;
  view: PullRequestView;
  onChanged(): void;
  readOnly?: boolean;
}) {
  const { workspaceId } = useServices();
  const t = useTranslations('PullRequests.settlement');
  const summary = view.kind === 'open' ? view.pr : view.kind === 'none' ? view.previous : null;
  if (!summary) return null;
  if (readOnly) return <CopyTextButton text={summary.url} label={t('copy')} compact />;
  return (
    <Actions
      key={JSON.stringify([workspaceId, sessionId, summary.number])}
      sessionId={sessionId}
      number={summary.number}
      url={summary.url}
      historicalHead={
        summary.state === 'merged' && summary.headSha && summary.headRefName
          ? { branch: summary.headRefName, commit: summary.headSha }
          : null
      }
      target={view.kind === 'open' ? view.mergeTarget : undefined}
      onChanged={onChanged}
    />
  );
}

function Actions({
  sessionId,
  number,
  url,
  historicalHead,
  target,
  onChanged,
}: {
  sessionId: string;
  number: number;
  url: string;
  historicalHead: PullRequestMergeTarget['head'] | null;
  target: PullRequestMergeTarget | undefined;
  onChanged(): void;
}) {
  const t = useTranslations('PullRequests.settlement'),
    pr = useTranslations('PullRequests');
  const { record, busy, failure, run } = usePullRequestSettlement(sessionId, number, onChanged);
  const [review, setReview] = useState<{ action: PrAction; target: PullRequestMergeTarget } | null>(
    null,
  );
  const cancel = useRef<HTMLButtonElement>(null);
  const stale =
    review?.action === 'merge' &&
    (!target || canonicalJson(target) !== canonicalJson(review.target));
  const ref = (branch: PullRequestMergeTarget['head']) => (
    <code className="break-all" title={branch.commit}>
      {branch.branch} {shortHash(branch.commit)}
    </code>
  );
  const recordHead = record?.merged ? record.target.head : historicalHead;
  const confirm = async () => {
    if (!review || stale || busy) return;
    const v = review;
    setReview(null);
    await run(v.action, v.target);
  };
  return (
    <>
      {recordHead ? (
        <span className="flex flex-wrap items-center gap-2 text-caption">
          {record?.merged ? (
            <span>
              {t('merged')}{' '}
              <code title={record.merged.mergeCommit}>{shortHash(record.merged.mergeCommit)}</code>
            </span>
          ) : null}
          <span>
            {t('headAtMerge')} {ref(recordHead)}
          </span>
          {record?.deleted ? <span role="status">{t('deleted')}</span> : null}
        </span>
      ) : null}
      {record?.pending ? (
        <Button
          size="compact"
          variant="tertiary"
          disabled={busy}
          onClick={() => {
            if (record.pending) void run(record.pending.action, record.target);
          }}
        >
          {busy ? t('sending') : t('check')}
        </Button>
      ) : record?.merged && !record.deleted ? (
        <Button
          size="compact"
          variant="tertiary"
          onClick={() => setReview({ action: 'delete', target: record.target })}
        >
          {t('deleteBranch')}
        </Button>
      ) : target && !record?.merged ? (
        <Button size="compact" onClick={() => setReview({ action: 'merge', target })}>
          {t('mergePr')}
        </Button>
      ) : null}
      <CopyTextButton text={url} label={t('copy')} compact />
      {failure ? (
        <span role="alert" className="text-caption text-danger">
          {failure === 'ghMissing'
            ? pr('ghMissing')
            : failure === 'signedOut'
              ? pr('ghSignedOut', { command: 'gh auth login' })
              : failure === 'readFailed'
                ? pr('readFailed')
                : t('error.' + failure)}
        </span>
      ) : null}
      <Dialog
        open={review !== null}
        onOpenChange={(open) => {
          if (!open) setReview(null);
        }}
      >
        <DialogContent initialFocus={cancel} showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>
              {review
                ? t(review.action === 'merge' ? 'confirmMerge' : 'confirmDelete', {
                    number,
                    branch: review.target.head.branch,
                  })
                : null}
            </DialogTitle>
          </DialogHeader>
          {review ? (
            <DialogPanel className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center gap-2">
                {ref(review.target.head)}
                {review.action === 'merge' ? (
                  <>
                    <span>→</span>
                    {ref(review.target.base)}
                  </>
                ) : null}
              </div>
              {stale ? (
                <div role="alert" className="text-caption text-warning">
                  {t('error.changed')}{' '}
                  <Button
                    size="compact"
                    variant="ghost"
                    onClick={() => {
                      setReview(null);
                      onChanged();
                    }}
                  >
                    {pr('retry')}
                  </Button>
                </div>
              ) : null}
              <div className="flex justify-end gap-2">
                <Button ref={cancel} variant="secondary" onClick={() => setReview(null)}>
                  {pr('dialog.cancel')}
                </Button>
                <Button
                  tone={review.action === 'delete' ? 'destructive' : undefined}
                  disabled={!!stale || busy}
                  onClick={() => void confirm()}
                >
                  {t(review.action === 'merge' ? 'merge' : 'delete')}
                </Button>
              </div>
            </DialogPanel>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
