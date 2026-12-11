import { TERMINAL_RUN_STATUSES } from '@corral/contracts';
import { type ReactNode, useEffect, useRef } from 'react';
import { useTranslations } from 'use-intl';
import { useStore } from 'zustand';
import { Pause, Play, Square } from '../icons.ts';
import { RUN_CANCEL, stopAsks, useCancelConfirmation } from '../run/cancel-confirmation.ts';
import type { RunSessionStore, SessionCommand } from '../run/session.ts';
import { CommandReceipts } from './CommandReceipts.tsx';
import { Button, Popover, PopoverPopup, PopoverTrigger, Tooltip } from './index.ts';

/** Whole-run Pause/Resume and Cancel. `compact` drops the explanations (the Run page header). */
export function RunActions({
  session,
  compact = false,
  showCancel = true,
  narrowIcons = false,
  receiptsOnly = false,
  receiptLines = false,
}: {
  session: RunSessionStore;
  compact?: boolean;
  /** A composer with its existing stop control only needs Pause/Resume and receipts here. */
  showCancel?: boolean;
  /**
   * The host's bar is too narrow for words: Pause/Resume and Cancel show only their icons.
   * Their words stay their accessible names and become their tooltips.
   */
  narrowIcons?: boolean;
  /**
   * The controls stand in another place: only the run's receipts that still need confirming
   * (waiting, failed, or with a lost answer and its retry). A finished run in a bar is always so.
   */
  receiptsOnly?: boolean;
  /**
   * With `receiptsOnly`, in a head that carries nothing else: each receipt on one line, its
   * group named but not titled, its retry an icon under `narrowIcons`.
   */
  receiptLines?: boolean;
}) {
  const t = useTranslations('Reins');
  /** A control's words; in a narrow bar its icon stands in and the words stay its name. */
  const label = (icon: ReactNode, words: string) =>
    narrowIcons ? (
      <>
        {icon}
        <span data-run-action-label="" className="sr-only">
          {words}
        </span>
      </>
    ) : (
      words
    );
  // In a bar (the run header, the top bar) they keep the bar's compact actions, as icons among
  // its other icon buttons; in a panel they take the interface density.
  const size = narrowIcons ? 'icon-compact' : compact ? 'compact' : undefined;
  const projection = useStore(session, (s) => s.projection);
  const pending = useStore(session, (s) => s.pendingCommandIds.length > 0);
  const shownRun = projection?.runId ?? null;
  const terminal = Boolean(projection && TERMINAL_RUN_STATUSES.has(projection.status));
  const asks = useStore(session, (s) => stopAsks(s, s.projection?.runId ?? null));
  // Only a place that carries the controls holds the run's pending confirmation: one showing
  // receipts only neither asks nor lets another place's confirmation go when it leaves.
  const [confirmCancel, setConfirmCancel] = useCancelConfirmation(
    receiptsOnly ? null : shownRun,
    terminal || projection?.status === 'cancelling',
  );
  const confirming = showCancel && confirmCancel && !terminal;
  // Wherever it asks, the first focus is on Keep running. The popover puts it there as it opens;
  // the block takes it once drawn after its own stop is pressed, so one that comes back with the
  // page leaves the focus where it is (and so does one a stop command asks for here).
  const keepRunning = useRef<HTMLButtonElement>(null);
  const focusKeepRunning = useRef(false);
  useEffect(() => {
    if (!confirming || !focusKeepRunning.current) return;
    focusKeepRunning.current = false;
    keepRunning.current?.focus();
  }, [confirming]);
  if (!projection) return null;
  // A finished run in the page header has no controls: only its receipts, if any.
  if (receiptsOnly || (compact && terminal)) {
    return (
      <CommandReceipts
        session={session}
        target={`run:${projection.runId}`}
        openOnly
        lines={receiptsOnly && receiptLines}
        iconActions={narrowIcons}
        actionSize={size}
      />
    );
  }
  const send = (command: SessionCommand) => {
    void session
      .getState()
      .sendCommand(command)
      .catch(() => undefined);
  };
  const confirmation = (
    <div
      className={
        compact
          ? 'flex max-w-72 flex-col gap-2 text-caption'
          : 'flex flex-col gap-2 rounded-lg border border-danger/40 bg-danger/5 p-3'
      }
    >
      <p>{t('cancelRunExplain')}</p>
      <p role="status">{t('cancelNotSent')}</p>
      <div className="flex flex-wrap gap-1">
        <Button ref={keepRunning} variant="tertiary" onClick={() => setConfirmCancel(false)}>
          {t('keepRunning')}
        </Button>
        <Button
          variant="primary"
          tone="destructive"
          disabled={pending}
          onClick={() => {
            const chosen = shownRun;
            setConfirmCancel(false);
            if (session.getState().runId !== chosen) return;
            send(RUN_CANCEL);
          }}
        >
          {t('confirmCancelRun')}
        </Button>
      </div>
    </div>
  );
  const cancelButton = (
    <Button
      variant="ghost"
      tone="destructive"
      size={size}
      disabled={pending || projection.status === 'cancelling'}
      onClick={() => {
        if (!asks) return send(RUN_CANCEL);
        if (!compact) {
          if (confirming) keepRunning.current?.focus();
          else focusKeepRunning.current = true;
        }
        setConfirmCancel(true);
      }}
    >
      {label(<Square aria-hidden="true" />, t('cancelRun'))}
    </Button>
  );
  const pauseWords = projection.status === 'paused' ? t('resume') : t('pause');
  return (
    <section
      aria-label={t('runControls')}
      // In a bar, an empty receipts region adds no gap below the buttons: they stay centred.
      className={`flex flex-col gap-2 text-caption ${compact ? 'has-[>[aria-live]:empty]:gap-0' : 'fill-group p-3'}`}
    >
      {compact ? null : (
        <>
          <p>{t('runScope', { runId: projection.runId })}</p>
          <p className="text-muted-foreground">{t('safeBoundary')}</p>
        </>
      )}
      {!terminal ? (
        <div className="flex flex-wrap gap-1">
          <Tooltip content={pauseWords} forceOpen={narrowIcons ? undefined : false}>
            <Button
              variant={narrowIcons ? 'ghost' : 'tertiary'}
              size={size}
              disabled={
                pending || projection.status === 'pausing' || projection.status === 'cancelling'
              }
              onClick={() =>
                send({
                  type: projection.status === 'paused' ? 'resume' : 'pause',
                  payload: { scope: 'run' },
                })
              }
            >
              {label(
                projection.status === 'paused' ? (
                  <Play aria-hidden="true" />
                ) : (
                  <Pause aria-hidden="true" />
                ),
                pauseWords,
              )}
            </Button>
          </Tooltip>
          {showCancel && compact && (asks || confirming) ? (
            // In a one-line bar the confirmation opens beside the button instead of growing the bar.
            <Popover open={confirming} onOpenChange={setConfirmCancel}>
              <Tooltip
                content={t('cancelRun')}
                forceOpen={narrowIcons && !confirming ? undefined : false}
              >
                <PopoverTrigger render={cancelButton} />
              </Tooltip>
              <PopoverPopup
                align="end"
                side="bottom"
                width="sm"
                aria-label={t('cancelRun')}
                initialFocus={keepRunning}
              >
                {confirmation}
              </PopoverPopup>
            </Popover>
          ) : showCancel && compact ? (
            <Tooltip content={t('cancelRun')} forceOpen={narrowIcons ? undefined : false}>
              {cancelButton}
            </Tooltip>
          ) : showCancel ? (
            cancelButton
          ) : null}
        </div>
      ) : null}
      {!compact && confirming ? confirmation : null}
      <CommandReceipts session={session} target={`run:${projection.runId}`} openOnly />
    </section>
  );
}
