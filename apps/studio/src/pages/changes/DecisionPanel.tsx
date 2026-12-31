import { ApiError, type ReviewDecisionView } from '@corral/client';
import type { ReviewDecisionRequest } from '@corral/contracts';
import { Button, cn } from '@corral/react/components';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import {
  type ApplyVariant,
  LatestRunApply,
  type RunNumber,
  WorktreeApply,
} from '../../workbench/RunApply.tsx';
import { readWorkspaceAgain } from '../../workbench/workspaceEvents.ts';

const pinnedActions =
  'ml-auto flex shrink-0 gap-2 @max-[27.5rem]/brief:w-full @max-[27.5rem]/brief:[&>*]:flex-1';
const pinnedAction = 'pointer-coarse:min-h-11';

export function useReviewDecision({
  sessionId,
  from,
  to,
  expectedCopyGeneration,
  expectedComparison,
  onConflict,
  changed,
  folderFailed,
}: {
  sessionId: string;
  from: string;
  to: string;
  expectedCopyGeneration?: number | undefined;
  expectedComparison?: ReviewDecisionRequest['expectedComparison'] | undefined;
  onConflict?: (() => void) | undefined;
  changed: number | string;
  folderFailed?: string | null | undefined;
}) {
  const t = useTranslations('Review');
  const tf = useTranslations('Files');
  const { workspaces } = useServices();
  const [decisions, setDecisions] = useState<ReviewDecisionView[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      return true;
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const [read, setRead] = useState<{ answered: boolean; failed: string | null }>({
    answered: false,
    failed: null,
  });
  const reads = useRef(0);
  const reload = useCallback(async () => {
    if (!workspaces) return;
    const id = ++reads.current;
    try {
      const nextDecisions = await workspaces.decisions(sessionId);
      if (reads.current !== id) return;
      setDecisions(nextDecisions);
      setRead({ answered: true, failed: null });
    } catch (cause) {
      if (reads.current !== id) return;
      const failed = cause instanceof Error ? cause.message : String(cause);
      setRead((previous) => ({ answered: previous.answered, failed }));
    }
  }, [workspaces, sessionId]);
  const answered = !workspaces || read.answered;
  const readFailed = read.failed ? (
    <div className="flex flex-col items-start gap-2">
      <p role="alert" className="m-0 text-caption text-destructive">
        {t('decisionsReadFailed', { message: read.failed })}
      </p>
      <Button
        variant="tertiary"
        onClick={() => {
          if (folderFailed) readWorkspaceAgain();
          void reload();
        }}
      >
        {tf('retry')}
      </Button>
    </div>
  ) : null;
  useEffect(() => {
    void changed;
    void to;
    void expectedCopyGeneration;
    void reload();
  }, [reload, changed, to, expectedCopyGeneration]);
  const latest = decisions[0] ?? null;
  const earlier = latest !== null && (latest.stale || latest.from !== from || latest.to !== to);
  const approved = latest && latest.decision === 'approved' && latest.from === from ? latest : null;
  const settled = Boolean(approved && !earlier);
  const focusNext = useRef(false);
  const focusState = useCallback((node: HTMLElement | null) => {
    if (!node || !focusNext.current) return;
    focusNext.current = false;
    node.focus();
  }, []);
  const record = async (decision: 'approved' | 'changes_requested', note: string) => {
    const request: ReviewDecisionRequest = {
      from,
      to,
      decision,
      note,
      ...(expectedCopyGeneration !== undefined ? { expectedCopyGeneration } : {}),
      ...(expectedComparison ? { expectedComparison } : {}),
    };
    try {
      await workspaces?.decide(sessionId, request);
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 409) {
        onConflict?.();
        await reload();
      }
      throw failure;
    }
    focusNext.current = true;
    await reload();
  };
  return {
    latest,
    earlier,
    settled,
    answered,
    busy,
    error,
    readFailed,
    focusState,
    decide: (decision: 'approved' | 'changes_requested', note = '') =>
      act(() => record(decision, note)),
  };
}

export function DecisionPanel({
  sessionId,
  from,
  to,
  expectedCopyGeneration,
  expectedComparison,
  onConflict,
  changed,
  linked,
  review = false,
  folderFailed,
  active,
  runId,
  runNumber,
  primary = true,
  judged = true,
  barSlot,
  detailsClassName,
}: {
  sessionId: string;
  from: string;
  to: string;
  expectedCopyGeneration?: number | undefined;
  expectedComparison?: ReviewDecisionRequest['expectedComparison'] | undefined;
  onConflict?: (() => void) | undefined;
  changed: number | string;
  linked: boolean;
  review?: boolean;
  folderFailed?: string | null | undefined;
  active: boolean;
  runId?: string | undefined;
  runNumber?: RunNumber | undefined;
  primary?: boolean;
  judged?: boolean;
  barSlot?: HTMLElement | null | undefined;
  detailsClassName?: string;
}) {
  const t = useTranslations('Review');
  const tf = useTranslations('Files');
  const decision = useReviewDecision({
    sessionId,
    from,
    to,
    expectedCopyGeneration,
    expectedComparison,
    onConflict,
    changed,
    folderFailed,
  });
  const { latest, earlier, settled, answered, busy, error, readFailed, focusState } = decision;
  const pinned = barSlot !== undefined;
  const [applySlot, setApplySlot] = useState<HTMLElement | null>(null);
  const [applyVariant, setApplyVariant] = useState<ApplyVariant | null>(null);
  const tone = {
    quiet: judged && !settled && !primary,
    silent: !judged,
    onActionVariant: setApplyVariant,
    ...(pinned && judged ? { actionSlot: applySlot } : {}),
  };

  const bar = (
    <section
      aria-label={t('decisionHeading')}
      data-testid="review-decision"
      className={
        pinned
          ? 'flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-2'
          : 'sticky top-0 z-10 -mt-3 flex flex-col gap-2 border-b border-border bg-background pt-3 pb-3'
      }
    >
      {latest ? (
        <p
          key={latest.decisionId}
          ref={focusState}
          tabIndex={-1}
          className="m-0 text-caption"
          data-testid="decision"
        >
          {t(`decisionState.${latest.decision}`)}
          {earlier ? <span className="text-warning"> · {t('staleDecision')}</span> : null}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="m-0 text-caption text-destructive">
          {error}
        </p>
      ) : null}
      {readFailed}
      {answered && review ? (
        <p className="m-0 text-caption text-muted-foreground">{t('decisionCorralOnly')}</p>
      ) : null}
      {answered ? (
        <div className={pinned ? pinnedActions : 'flex flex-wrap items-center gap-2'}>
          <Button
            variant="tertiary"
            disabled={busy}
            onClick={() => void decision.decide('changes_requested')}
            className={pinned ? pinnedAction : undefined}
          >
            {t('requestChanges')}
          </Button>
          {settled ? null : (
            <Button
              variant={primary && !applyVariant ? 'primary' : 'tertiary'}
              type="button"
              disabled={busy}
              onClick={() => void decision.decide('approved')}
              className={pinned ? pinnedAction : undefined}
            >
              {t('approve')}
            </Button>
          )}
          {pinned ? <div ref={setApplySlot} className="flex empty:hidden" /> : null}
        </div>
      ) : null}
    </section>
  );

  return (
    <>
      {!judged ? null : pinned ? (barSlot ? createPortal(bar, barSlot) : null) : bar}
      <div className={cn('flex min-w-0 flex-col gap-2 empty:hidden', detailsClassName)}>
        {!judged && error ? (
          <p role="alert" className="m-0 text-caption text-destructive">
            {error}
          </p>
        ) : null}
        {judged ? null : readFailed}
        {linked && !review && runId ? (
          <LatestRunApply
            sessionId={sessionId}
            runId={runId}
            held={active}
            changed={changed}
            runNumber={runNumber}
            {...tone}
          />
        ) : linked && !review ? (
          <WorktreeApply
            sessionId={sessionId}
            held={active}
            changed={changed}
            runNumber={runNumber}
            {...tone}
          />
        ) : folderFailed && !review && runId && !readFailed ? (
          <div className="flex flex-col items-start gap-2">
            <p role="alert" className="m-0 text-caption text-destructive">
              {tf('folderReadFailed', { message: folderFailed })}
            </p>
            <Button variant="tertiary" onClick={readWorkspaceAgain}>
              {tf('retry')}
            </Button>
          </div>
        ) : null}
      </div>
    </>
  );
}
