import type { RuntimeCheckpointView } from '@corral/contracts';
import { Button } from '@corral/react/components';
import { Link, useNavigate, useRouter } from '@tanstack/react-router';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { useStore } from 'zustand';
import { useServices } from '../services.tsx';
import { newCommandId } from '../sessionActions.ts';
import { actionCopy, conversationAction } from './widgets/selectors.ts';

const manualChecks = new Set([
  'termination_unverified',
  'worker_not_stopped',
  'unsettled_effects',
  'files_changed_or_uncertain',
  'newer_external_effect',
]);

export function RuntimeRecovery({
  runId,
  sessionId,
  onReviewEffects,
  actions,
}: {
  runId: string;
  sessionId: string | null;
  onReviewEffects?: () => void;
  actions?: (continuable: boolean) => ReactNode;
}) {
  const t = useTranslations('RuntimeRecovery');
  const format = useFormatter();
  const tw = useTranslations('Widgets');
  const { runFor, workspaces } = useServices();
  const projection = useStore(runFor(runId), (state) => state.projection);
  const action = conversationAction({ projection, approvals: 0, questions: 0 });
  const unclear =
    action.summary === 'unclear' ? actionCopy(action).filter((key) => key !== 'actionMixed') : [];
  const navigate = useNavigate();
  const router = useRouter();
  const [items, setItems] = useState<RuntimeCheckpointView[] | null>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null);
  const commands = useRef(new Map<string, string>());
  useEffect(() => {
    let current = true;
    void workspaces
      ?.runtimeCheckpoints(runId)
      .then((value) => {
        if (current) setItems(value);
      })
      .catch(() => {
        if (current) setError(t('unavailable'));
      });
    return () => {
      current = false;
    };
  }, [runId, workspaces, t]);
  const verifyFiles = items?.some((item) => item.blockers.includes('files_changed_or_uncertain'));
  const doubtful =
    unclear.length > 0 ||
    items?.some((item) => item.blockers.some((blocker) => manualChecks.has(blocker)));
  const nearest = items?.find((item) => item.ready);
  const others = items?.filter((item) => item !== nearest) ?? [];
  const resume = (item: RuntimeCheckpointView) => {
    if (!workspaces) return;
    setBusy(true);
    setError(null);
    let commandId = commands.current.get(item.checkpointId);
    if (!commandId) {
      commandId = newCommandId();
      commands.current.set(item.checkpointId, commandId);
    }
    void workspaces
      .resumeRuntime({
        commandId,
        sourceRunId: runId,
        checkpointId: item.checkpointId,
        manifestHash: item.manifestHash,
        expectedSourceSeq: item.sourceSeq,
      })
      .then(async (result) => {
        if (!result.runId) throw new Error(result.receipt.error?.message ?? t('unavailable'));
        await router.invalidate();
        if (sessionId)
          await navigate({
            to: '/sessions/$sessionId',
            params: { sessionId },
            search: { panel: 'run', run: result.runId, view: 'run' },
          });
        else await navigate({ to: '/runs/$runId', params: { runId: result.runId } });
      })
      .catch((failure) => setError(failure instanceof Error ? failure.message : t('unavailable')))
      .finally(() => setBusy(false));
  };
  if (!actions && !doubtful && !items?.length && !error) return null;
  return (
    <div className="flex w-full min-w-0 flex-col gap-2 text-caption">
      {doubtful ? (
        <div
          role="status"
          data-presence-place={`attention:${runId}`}
          className="flex flex-wrap items-center gap-2 text-warning"
        >
          {unclear.length ? unclear.map((key) => tw(key)).join(' · ') : t('manualVerification')}
          {sessionId && verifyFiles ? (
            <Button
              size="compact"
              variant="ghost"
              render={
                <Link
                  to="/sessions/$sessionId"
                  params={{ sessionId }}
                  search={{ panel: 'changes', review: true }}
                />
              }
            >
              {t('checkFiles')}
            </Button>
          ) : null}
          {onReviewEffects ? (
            <Button size="compact" variant="ghost" onClick={onReviewEffects}>
              {t('checkEffects')}
            </Button>
          ) : null}
        </div>
      ) : null}
      {nearest || actions ? (
        <div className="flex flex-wrap items-center gap-2">
          {nearest ? (
            <Button
              size="compact"
              variant="secondary"
              disabled={busy}
              onClick={() => resume(nearest)}
            >
              {t('resume')}
            </Button>
          ) : null}
          {actions?.(!!nearest)}
        </div>
      ) : null}
      {items?.length ? (
        <details data-testid="runtime-recovery" className="text-muted-foreground">
          <summary className="w-fit cursor-pointer hover:text-foreground">
            {t('points', { count: items.length })}
          </summary>
          <ul className="mt-2 flex flex-col gap-2">
            {[...(nearest ? [nearest] : []), ...others].map((item) => (
              <li
                key={item.checkpointId}
                className="flex min-w-0 flex-wrap items-start justify-between gap-x-3 gap-y-2"
              >
                <div className="grid min-w-0 gap-0.5">
                  <p className="text-foreground">
                    {item.runtime} ·{' '}
                    {format.dateTime(new Date(item.createdAt), {
                      dateStyle: 'short',
                      timeStyle: 'medium',
                    })}
                  </p>
                  {item.blockers.map((blocker) => (
                    <p key={blocker}>{t(`blockers.${blocker}`)}</p>
                  ))}
                  <p className="font-mono text-micro">
                    {item.contextHash.slice(0, 12)} ·{' '}
                    {t('tree', { tree: item.tree?.slice(0, 12) ?? t('noFiles') })}
                  </p>
                </div>
                {item === nearest ? null : (
                  <Button
                    size="compact"
                    variant="tertiary"
                    disabled={!item.ready || busy}
                    onClick={() => resume(item)}
                  >
                    {t('continue')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
