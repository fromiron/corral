import { ApiError } from '@corral/client';
import type { PullRequestSummary, PullRequestCommentWatch as Watch } from '@corral/contracts';
import { Button, Switch } from '@corral/react/components';
import { useId, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { usePullRequestWatch, useSetPullRequestWatch } from './pullRequestWatchData.ts';

function stopped(watch: Watch | undefined, pr: PullRequestSummary) {
  if (!watch?.stopReason || watch.enabled) return null;
  const ended = watch.events.find((event) => event.kind === 'stopped');
  const number = watch.number ?? (ended?.reason === watch.stopReason ? ended.number : null);
  if (number !== pr.number) return null;
  return watch.stopReason === 'pr_closed' && pr.state === 'merged' ? 'merged' : watch.stopReason;
}

export function PullRequestCommentWatch({
  sessionId,
  pr,
  archived,
  onChanged,
}: {
  sessionId: string;
  pr: PullRequestSummary;
  archived: boolean;
  onChanged(): void;
}) {
  const t = useTranslations('PullRequests');
  const hint = useId();
  const [refresh, setRefresh] = useState<{ version: number; confirmed?: Watch | undefined }>({
    version: 0,
  });
  const read = usePullRequestWatch(sessionId, refresh.version);
  if (read.state === 'ready' && refresh.confirmed) setRefresh({ version: refresh.version });
  const write = useSetPullRequestWatch(sessionId);
  const sending = useRef(false);
  const [save, setSave] = useState<'idle' | 'saving' | 'failed'>('idle');
  const watch = read.state === 'ready' ? read.value : (refresh.confirmed ?? read.value);
  const checked = watch?.number === pr.number && watch.enabled;
  const reason = stopped(watch, pr);
  const eligible = !archived && pr.state === 'open';
  const failure = save === 'failed' ? 'writeFailed' : read.state === 'failed' ? 'readFailed' : null;
  const reread = (confirmed?: Watch) =>
    setRefresh((prior) => ({ version: prior.version + 1, confirmed }));
  const toggle = async () => {
    if (!eligible || !watch || read.state !== 'ready' || sending.current || save !== 'idle') return;
    sending.current = true;
    setSave('saving');
    try {
      const confirmed = await write({ number: pr.number, enabled: !checked });
      reread(confirmed);
      setSave('idle');
    } catch (error) {
      setSave('failed');
      if (
        error instanceof ApiError &&
        (error.code === 'REVISION_CONFLICT' ||
          error.reason === 'gh_signed_out' ||
          error.reason === 'gh_missing')
      )
        onChanged();
    } finally {
      sending.current = false;
    }
  };
  if (!eligible && !reason) return null;
  return (
    <div className="inline-flex max-w-full flex-wrap items-center gap-x-2 gap-y-1">
      {eligible ? (
        <fieldset
          className="m-0 min-w-0 border-0 p-0"
          disabled={read.state !== 'ready' || save !== 'idle'}
          aria-label={!watch ? t('commentWatch.label') : undefined}
          aria-busy={read.state === 'loading' || save === 'saving'}
        >
          <Switch
            label={t('commentWatch.label')}
            checked={checked}
            onToggle={() => void toggle()}
            disabled={read.state !== 'ready' || save !== 'idle'}
            aria-hidden={!watch || undefined}
            aria-describedby={reason || failure ? hint : undefined}
            className={!watch ? '[&_[role=switch]>span]:invisible' : undefined}
          />
        </fieldset>
      ) : null}
      {failure && eligible ? (
        <>
          <span id={hint} role="alert">
            {t(`commentWatch.${failure}`)}
          </span>
          <Button
            variant="ghost"
            onClick={() => {
              setSave('idle');
              reread(watch);
            }}
          >
            {t('retry')}
          </Button>
        </>
      ) : reason ? (
        <span role="status" id={hint}>
          {t(`commentWatch.stop.${reason}`)}
        </span>
      ) : null}
    </div>
  );
}
