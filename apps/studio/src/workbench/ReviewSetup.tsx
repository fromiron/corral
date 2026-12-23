import type { PaddockSetup } from '@corral/client';
import type { SharedConfigStatus } from '@corral/contracts';
import { Button, cn, TrustMark } from '@corral/react/components';
import { lazy, Suspense, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';
import { ABSENT, conflictCode, failureText, trustOf } from './automation.ts';
import { useReading } from './reading.ts';

const SharedConfigReview = lazy(() =>
  import('../pages/settings/SettingsPage.tsx').then((module) => ({
    default: module.SharedConfigReview,
  })),
);

const REVIEW_ACTION = { untrusted: 'review', changed: 'reviewChanges' } as const;

const reviewAction = (status: SharedConfigStatus | undefined) =>
  status && (status.state === 'untrusted' || status.state === 'changed')
    ? REVIEW_ACTION[status.state]
    : null;

export function ReviewSetup({
  sessionId,
  projectId,
  setup,
  setupCommand,
  configShown = false,
  className,
  onChanged,
  onTrusted,
}: {
  sessionId: string;
  projectId: string;
  setup: PaddockSetup | null;
  setupCommand: string | null | undefined;
  configShown?: boolean;
  className?: string;
  onChanged: () => void;
  onTrusted?: () => void;
}) {
  const t = useTranslations('Files');
  const ts = useTranslations('SharedConfig');
  const { automation, workspaces, workspaceId } = useServices();
  const [tick, setTick] = useState(0);
  const read = useReading(`review-config:${sessionId}`, String(tick), () =>
    automation ? automation.reviewSharedConfig(sessionId) : Promise.resolve(ABSENT),
  );
  const [reviewing, setReviewing] = useState<{
    status: SharedConfigStatus;
    thenSetup: boolean;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const setupOpener = useRef<HTMLButtonElement>(null);
  if (!automation || !workspaces || !workspaceId) return null;
  const status = 'value' in read ? read.value : undefined;
  const trust = configShown && status ? trustOf(status) : null;
  const action = configShown ? reviewAction(status) : null;
  const runnable = !setup && Boolean(setupCommand?.trim());
  const afterTrust = reviewing?.thenSetup && runnable ? (setupCommand ?? null) : null;
  if (!trust && !runnable) return null;

  const work = async (step: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await step();
    } catch (failure) {
      setError(t('failed', { message: failureText(failure) }));
    } finally {
      setBusy(false);
    }
  };
  const runSetup = async () => {
    const copy = await workspaces.worktree(sessionId);
    if (!copy || copy.missing) throw new Error(t('copyMissing'));
    await workspaces.startSetup(sessionId, {
      operationId: `setup_${crypto.randomUUID().replaceAll('-', '')}`,
      target: {
        hostId: workspaceId,
        projectId,
        bindingId: copy.bindingId,
        sessionId,
        copyGeneration: copy.copyGeneration,
      },
    });
    onChanged();
  };
  const start = () =>
    void work(async () => {
      const fresh = await automation.reviewSharedConfig(sessionId);
      if (reviewAction(fresh)) setReviewing({ status: fresh, thenSetup: true });
      else await runSetup();
    });
  const trustRead = async (expectedHash: string): Promise<'trusted' | 'moved'> => {
    try {
      await automation.trustReviewSharedConfig(sessionId, expectedHash);
    } catch (failure) {
      if (conflictCode(failure) !== 'REVISION_CONFLICT') throw failure;
      const fresh = await automation.reviewSharedConfig(sessionId).catch(() => null);
      if (!fresh || fresh.diskHash === expectedHash) throw failure;
      setReviewing((open) => (open ? { ...open, status: fresh } : open));
      return 'moved';
    }
    setReviewing(null);
    setTick((value) => value + 1);
    onTrusted?.();
    if (afterTrust) void work(runSetup);
    return 'trusted';
  };

  return (
    <div className={cn('flex flex-col gap-1', className)}>
      <div className="flex flex-wrap items-center gap-2">
        {trust ? (
          <>
            <span className="text-caption text-foreground">{ts('title')}</span>
            <TrustMark trust={trust} />
            {action && status ? (
              <Button
                ref={opener}
                variant="tertiary"
                size="compact"
                disabled={busy}
                onClick={() => setReviewing({ status, thenSetup: false })}
              >
                {ts(action)}
              </Button>
            ) : null}
          </>
        ) : null}
        {runnable ? (
          <Button
            variant="tertiary"
            size="compact"
            className={trust ? 'ms-auto' : undefined}
            disabled={busy}
            ref={setupOpener}
            onClick={start}
          >
            {t('setupRun')}
          </Button>
        ) : null}
      </div>
      {error ? (
        <p role="alert" className="m-0 text-caption text-destructive">
          {error}
        </p>
      ) : null}
      {reviewing ? (
        <Suspense fallback={null}>
          <SharedConfigReview
            status={reviewing.status}
            setupCommand={afterTrust}
            returnFocus={reviewing.thenSetup ? setupOpener : opener}
            onClose={() => setReviewing(null)}
            onMoved={() => setTick((value) => value + 1)}
            onTrust={trustRead}
          />
        </Suspense>
      ) : null}
    </div>
  );
}
