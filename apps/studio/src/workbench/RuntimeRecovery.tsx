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
  return (
    <div data-testid="runtime-recovery" className="space-y-2 border-t border-border pt-2">
      <p style={{ fontVariationSettings: fontWeights.semibold }}>{t('title')}</p>
      <p className="text-muted-foreground">{t('scope')}</p>
      {uncertainEffects ||
      items?.some((item) => item.blockers.some((blocker) => manualChecks.has(blocker))) ? (
        <p role="status" className="flex flex-wrap items-center gap-x-2 gap-y-1 text-warning">
          <span>{t('manualVerification')}</span>
          {sessionId && verifyFiles ? (
            <Link
              className="underline"
              to="/sessions/$sessionId"
              params={{ sessionId }}
              search={{ panel: 'changes', review: true }}
            >
              {t('checkFiles')}
            </Link>
          ) : null}
          {onReviewEffects ? (
            <Button size="compact" variant="tertiary" onClick={onReviewEffects}>
              {t('checkEffects')}
            </Button>
          ) : null}
        </p>
      ) : null}
      {items?.length === 0 ? <p>{t('empty')}</p> : null}
      {items?.map((item) => (
        <div key={item.checkpointId} className="space-y-1">
          <p>
            {item.runtime} ·{' '}
            {format.dateTime(new Date(item.createdAt), { dateStyle: 'short', timeStyle: 'medium' })}{' '}
            · <code>{item.contextHash.slice(0, 12)}</code>
          </p>
          <p>{t('tree', { tree: item.tree?.slice(0, 12) ?? t('noFiles') })}</p>
          {item.blockers.map((blocker) => (
            <p key={blocker}>{t(`blockers.${blocker}`)}</p>
          ))}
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
    </div>
  );
}
