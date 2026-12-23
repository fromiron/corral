import type { RuntimeCheckpointView } from '@corral/contracts';
import { Button, fontWeights } from '@corral/react/components';
import { Link, useNavigate, useRouter } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';
import { newCommandId } from '../sessionActions.ts';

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
  uncertainEffects = false,
  onReviewEffects,
}: {
  runId: string;
  sessionId: string | null;
  uncertainEffects?: boolean;
  onReviewEffects?: () => void;
}) {
  const t = useTranslations('RuntimeRecovery');
  const format = useFormatter();
  const { workspaces } = useServices();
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
    uncertainEffects ||
    items?.some((item) => item.blockers.some((blocker) => manualChecks.has(blocker)));
  if (!doubtful && !items?.length && !error) return null;
  return (
    <section
      data-testid="runtime-recovery"
      aria-label={t('title')}
      className="flex min-w-0 flex-col gap-2 rounded-xl border border-border/60 px-4 py-3 text-caption"
    >
      <div className="flex min-h-7 flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <span className="text-body" style={{ fontVariationSettings: fontWeights.semibold }}>
          {t('title')}
        </span>
        {doubtful ? (
          <span role="status" className="flex flex-wrap items-center gap-2 text-warning">
            {t('manualVerification')}
            {sessionId && verifyFiles ? (
              <Button
                size="compact"
                variant="tertiary"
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
              <Button size="compact" variant="tertiary" onClick={onReviewEffects}>
                {t('checkEffects')}
              </Button>
            ) : null}
          </span>
        ) : null}
      </div>
      {items?.map((item) => (
        <div
          key={item.checkpointId}
          className="flex min-w-0 flex-wrap items-start justify-between gap-x-3 gap-y-2"
        >
          <div className="grid min-w-0 gap-0.5 text-muted-foreground">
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
          <Button
            size="compact"
            variant="tertiary"
            disabled={!item.ready || busy}
            onClick={() => {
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
                  if (!result.runId)
                    throw new Error(result.receipt.error?.message ?? t('unavailable'));
                  await router.invalidate();
                  if (sessionId)
                    await navigate({
                      to: '/sessions/$sessionId',
                      params: { sessionId },
                      search: { panel: 'run', run: result.runId, view: 'run' },
                    });
                  else await navigate({ to: '/runs/$runId', params: { runId: result.runId } });
                })
                .catch((failure) =>
                  setError(failure instanceof Error ? failure.message : t('unavailable')),
                )
                .finally(() => setBusy(false));
            }}
          >
            {t('continue')}
          </Button>
        </div>
      ))}
      {error ? (
        <p role="alert" className="text-danger">
          {error}
        </p>
      ) : null}
    </section>
  );
}
