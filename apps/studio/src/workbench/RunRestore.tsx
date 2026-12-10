import { ApiError } from '@corral/client';
import type {
  BundlePoint,
  CheckpointRestore,
  CheckpointRestorePlan,
  RunResultBundle,
} from '@corral/contracts';
import { Button, Dialog, DialogContent, DialogTitle } from '@corral/react/components';
import { History } from '@corral/react/icons';
import { useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';
import { ExcludedPaths } from './CheckpointPanel.tsx';
import { readWorkspaceAgain } from './workspaceEvents.ts';

type Planned = CheckpointRestorePlan & { operationId: string };
type View =
  | { at: 'unread' }
  | { at: 'plan'; plan: Planned; refusal: 'changed' | 'failed' | null }
  | { at: 'done'; receipt: CheckpointRestore };

const CHANGE = { A: 'restored', D: 'removed' } as const;

type RestorePoint = BundlePoint & { latestRestore?: CheckpointRestore | null };

export function restorePointOf(bundle: RunResultBundle | undefined): RestorePoint | null {
  if (!bundle?.restorePoint || bundle.changes.kind === 'unavailable') return null;
  return bundle.changes.files.length ? bundle.restorePoint : null;
}

export function RunRestore({
  sessionId,
  name,
  point,
}: {
  sessionId: string;
  name: string;
  point: RestorePoint;
}) {
  const { workspaces } = useServices();
  const t = useTranslations('Checkpoints');
  const [view, setView] = useState<View | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  if (!workspaces) return null;
  const target = point.target === 'original' ? 'original' : 'workingCopy';
  const last = point.latestRestore?.state;
  const read = async () => {
    setBusy(true);
    try {
      const plan = await workspaces.planCheckpointRestore(
        sessionId,
        point.checkpointId,
        point.manifestHash,
      );
      setView({
        at: 'plan',
        plan: { ...plan, operationId: `restore_${crypto.randomUUID().replaceAll('-', '')}` },
        refusal: null,
      });
    } catch {
      setView({ at: 'unread' });
    } finally {
      setOpen(true);
      setBusy(false);
    }
  };
  const restore = async (plan: Planned) => {
    setBusy(true);
    try {
      const receipt = await workspaces.restoreCheckpoint(sessionId, {
        operationId: plan.operationId,
        checkpointId: plan.checkpointId,
        manifestHash: plan.manifestHash,
        expectedTree: plan.expectedTree,
      });
      setView({ at: 'done', receipt });
      readWorkspaceAgain();
    } catch (error) {
      const changed = error instanceof ApiError && error.code === 'REVISION_CONFLICT';
      setView({ at: 'plan', plan, refusal: changed ? 'changed' : 'failed' });
    } finally {
      setBusy(false);
    }
  };
  const again = (
    <Button variant="secondary" className="ml-auto" loading={busy} onClick={() => void read()}>
      {t('run.reread')}
    </Button>
  );
  return (
    <>
      {last === 'partial' || last === 'uncertain' ? (
        <p role="status" className="m-0 text-warning">
          {t('restoreResult', { state: t(`restoreState.${last}`) })}
        </p>
      ) : null}
      {last === 'applied' ? (
        <p role="status" data-testid="run-restored" className="m-0 flex items-center gap-1.5">
          <History aria-hidden size={14} className="shrink-0 text-muted-foreground" />
          {t(`run.done.${target}`, { run: name })}
        </p>
      ) : (
        <Button
          variant="tertiary"
          leadingIcon={History}
          className="self-start"
          data-testid="run-restore"
          ref={trigger}
          loading={busy && !open}
          onClick={() => void read()}
        >
          {t('run.action')}
        </Button>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="flex max-w-lg flex-col gap-4 p-6" finalFocus={trigger}>
          <DialogTitle>{t('run.title', { run: name })}</DialogTitle>
          {view?.at === 'unread' ? (
            <div className="flex flex-wrap items-center gap-3">
              <p role="alert">{t('run.unread')}</p>
              {again}
            </div>
          ) : null}
          {view?.at === 'done' ? (
            view.receipt.state === 'applied' ? (
              <p role="status">{t(`run.done.${target}`, { run: name })}</p>
            ) : (
              <p role="alert">
                {t('restoreResult', { state: t(`restoreState.${view.receipt.state}`) })}
              </p>
            )
          ) : null}
          {view?.at === 'plan' && view.plan.files.length === 0 ? (
            <p role="status">{t('run.matches')}</p>
          ) : null}
          {view?.at === 'plan' && view.plan.files.length > 0 ? (
            <>
              <div className="flex min-w-0 flex-col gap-1.5">
                <p className="text-caption text-muted-foreground">
                  {t(target)} · {t('run.files', { count: view.plan.files.length })}
                </p>
                <ul className="flex max-h-[40vh] flex-col overflow-y-auto">
                  {view.plan.files.map((file) => (
                    <li key={file.path} className="flex items-baseline gap-3 py-1">
                      <span className="min-w-0 flex-1 break-all font-mono text-caption" dir="auto">
                        {file.path}
                      </span>
                      <span className="shrink-0 text-caption text-muted-foreground">
                        {t(
                          `run.change.${CHANGE[file.status as keyof typeof CHANGE] ?? 'reverted'}`,
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
                <ExcludedPaths plan={view.plan} title={(count) => t('run.excluded', { count })} />
              </div>
              <div className="flex flex-wrap items-center gap-3">
                {view.refusal ? (
                  <p role="alert">{t(`run.${view.refusal}`)}</p>
                ) : (
                  <p className="text-caption text-muted-foreground">{t('run.kept')}</p>
                )}
                {view.refusal === 'changed' ? (
                  again
                ) : (
                  <Button
                    variant="primary"
                    className="ml-auto"
                    loading={busy}
                    onClick={() => void restore(view.plan)}
                  >
                    {t(`run.confirm.${target}`)}
                  </Button>
                )}
              </div>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
