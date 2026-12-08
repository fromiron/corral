import {
  ApiError,
  type IntegrationPlanFile,
  type IntegrationResultView,
  type ReviewDecisionView,
} from '@corral/client';
import type { ReviewDecisionRequest } from '@corral/contracts';
import {
  Button,
  cn,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  fontWeights,
  Tooltip,
} from '@corral/react/components';
import { Info } from '@corral/react/icons';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import { integrationDisplayState } from '../../workbench/fileReviewPresentation.ts';
import { readWorkspaceAgain } from '../../workbench/workspaceEvents.ts';

const semibold = { fontVariationSettings: fontWeights.semibold };
const pinnedActions =
  'grid grid-cols-2 gap-2 @min-[40rem]/brief:ml-auto @min-[40rem]/brief:flex @min-[40rem]/brief:flex-wrap @min-[40rem]/brief:items-center';
const pinnedAction =
  'h-auto min-h-9 pointer-coarse:min-h-11 w-full whitespace-normal py-2 text-center @min-[40rem]/brief:h-9 @min-[40rem]/brief:w-auto @min-[40rem]/brief:whitespace-nowrap @min-[40rem]/brief:py-0';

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
  primary?: boolean;
  judged?: boolean;
  barSlot?: HTMLElement | null | undefined;
  detailsClassName?: string;
}) {
  const t = useTranslations('Review');
  const tf = useTranslations('Files');
  const { workspaces } = useServices();
  const [decisions, setDecisions] = useState<ReviewDecisionView[]>([]);
  const [integrations, setIntegrations] = useState<IntegrationResultView[]>([]);
  const [plan, setPlan] = useState<IntegrationPlanFile[] | null>(null);
  const [revertTarget, setRevertTarget] = useState<{
    sessionId: string;
    integration: IntegrationResultView;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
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
      const nextIntegrations = await workspaces.integrations(sessionId);
      if (reads.current !== id) return;
      setDecisions(nextDecisions);
      setIntegrations(nextIntegrations);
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
  const decide = async (decision: 'approved' | 'changes_requested') => {
    const request: ReviewDecisionRequest = {
      from,
      to,
      decision,
      note: '',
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
    setPlan(null);
    await reload();
  };
  const applying = plan?.filter((f) => f.outcome === 'apply').length ?? 0;
  const pinned = barSlot !== undefined;

  const bar = (
    <section
      aria-label={t('decisionHeading')}
      data-testid="review-decision"
      className={
        pinned
          ? 'flex min-w-0 flex-1 flex-col gap-2 @min-[40rem]/brief:flex-row @min-[40rem]/brief:flex-wrap @min-[40rem]/brief:items-center @min-[40rem]/brief:gap-x-3'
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
      ) : answered && pinned ? (
        <p className="m-0 text-caption text-muted-foreground @min-[40rem]/brief:hidden">
          {t('decisionScope')}
        </p>
      ) : null}
      {answered ? (
        <div className={pinned ? pinnedActions : 'flex flex-wrap items-center gap-2'}>
          {settled ? null : (
            <Button
              variant={primary ? 'primary' : 'tertiary'}
              type="button"
              disabled={busy}
              onClick={() => void act(() => decide('approved'))}
              className={pinned ? pinnedAction : undefined}
            >
              {t('approve')}
            </Button>
          )}
          <Button
            variant="tertiary"
            disabled={busy}
            onClick={() => void act(() => decide('changes_requested'))}
            className={pinned ? pinnedAction : undefined}
          >
            {t('requestChanges')}
          </Button>
          {review ? null : (
            <Tooltip content={t('decisionScope')}>
              <Button
                variant="ghost"
                size="icon"
                aria-label={t('decisionScope')}
                className={pinned ? 'hidden @min-[40rem]/brief:inline-flex' : undefined}
              >
                <Info aria-hidden />
              </Button>
            </Tooltip>
          )}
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
        {approved && linked && !review ? (
          <div className="flex flex-col gap-2 fill-group p-3 text-caption">
            <div className="flex items-center gap-1">
              <h4 className="m-0" style={semibold}>
                {t('integrateHeading')}
              </h4>
              <Tooltip content={t('integrateNote')}>
                <Button variant="ghost" size="icon" aria-label={t('integrateNote')}>
                  <Info aria-hidden />
                </Button>
              </Tooltip>
            </div>
            <Button
              variant={plan ? 'tertiary' : 'secondary'}
              onClick={() =>
                void act(async () => {
                  if (workspaces)
                    setPlan(await workspaces.integrationPlan(sessionId, approved.decisionId));
                })
              }
              className="self-start"
            >
              {t('plan')}
            </Button>
            {plan ? (
              <>
                <ul
                  data-testid="integration-plan"
                  className="m-0 flex list-none flex-col gap-0.5 p-0"
                >
                  {plan.map((f) => (
                    <li
                      key={f.path}
                      className={cn(
                        'flex min-w-0 gap-1',
                        f.outcome === 'conflict' && 'text-warning',
                      )}
                    >
                      <FilePath path={f.path} />
                      <span className="shrink-0">{` · ${t(`planOutcome.${f.outcome}`)}`}</span>
                    </li>
                  ))}
                </ul>
                <Button
                  variant="primary"
                  type="button"
                  disabled={busy || active || applying === 0}
                  onClick={() => {
                    void act(async () => {
                      await workspaces?.integrate(sessionId, approved.decisionId);
                      setPlan(null);
                      await reload();
                    });
                  }}
                  className="self-start"
                >
                  {t('apply', { count: applying })}
                </Button>
              </>
            ) : null}
          </div>
        ) : approved && folderFailed && !read.failed ? (
          <div className="flex flex-col items-start gap-2">
            <p role="alert" className="m-0 text-caption text-destructive">
              {tf('folderReadFailed', { message: folderFailed })}
            </p>
            <Button variant="tertiary" onClick={readWorkspaceAgain}>
              {tf('retry')}
            </Button>
          </div>
        ) : null}
        {integrations.map((integration) => (
          <div
            key={integration.integrationId}
            data-testid="integration"
            className="flex flex-col gap-1.5 fill-group p-3 text-caption"
          >
            <span style={semibold}>
              {t(`integrationState.${integrationDisplayState(integration)}`)}
            </span>
            <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
              {integration.files.map((f) => (
                <li key={f.path} className="flex min-w-0 gap-1">
                  <FilePath path={f.path} />
                  <span className="shrink-0">{` · ${t(`fileOutcome.${f.outcome}`)}`}</span>
                </li>
              ))}
            </ul>
            {integration.files.some((f) => f.outcome === 'applied') ? (
              <Tooltip content={t('revertNote')}>
                <Button
                  variant="tertiary"
                  disabled={busy || active}
                  onClick={() => setRevertTarget({ sessionId, integration })}
                  className="self-start"
                >
                  {t('revert')}
                </Button>
              </Tooltip>
            ) : null}
          </div>
        ))}
      </div>
      <Dialog
        open={revertTarget?.sessionId === sessionId}
        onOpenChange={(open) => {
          if (!open) setRevertTarget(null);
        }}
      >
        <DialogContent showCloseButton={false}>
          <DialogTitle>{t('confirmRevert')}</DialogTitle>
          <DialogDescription>{t('confirmRevertNote')}</DialogDescription>
          <ul className="my-3 max-h-48 list-none overflow-y-auto p-0 font-mono text-caption">
            {revertTarget?.integration.files
              .filter((file) => file.outcome === 'applied')
              .map((file) => (
                <li key={file.path}>{file.path}</li>
              ))}
          </ul>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" disabled={busy} onClick={() => setRevertTarget(null)}>
              {t('cancelRevert')}
            </Button>
            <Button
              variant="primary"
              disabled={busy || active}
              onClick={() => {
                if (!revertTarget || revertTarget.sessionId !== sessionId || busy || active) return;
                const integrationId = revertTarget.integration.integrationId;
                void act(async () => {
                  await workspaces?.revert(sessionId, integrationId);
                  setRevertTarget(null);
                  await reload();
                });
              }}
            >
              {t('confirmRevert')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

function FilePath({ path }: { path: string }) {
  return (
    <span dir="rtl" title={path} className="min-w-0 truncate text-left font-mono">
      <bdi>{path}</bdi>
    </span>
  );
}
