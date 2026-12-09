import { executionCancellable, type RunSessionStore, taskRestartable } from '@corral/react';
import { Button, CancelExecutionButton } from '@corral/react/components';
import { useTranslations } from 'use-intl';
import { useStore } from 'zustand';

export function ExecutionControls({
  session,
  executionId,
  name,
  steer,
  cancel,
  onSteer,
}: {
  session: RunSessionStore;
  executionId: string;
  name: string;
  steer: boolean;
  cancel: boolean;
  onSteer: () => void;
}) {
  const m = useTranslations('RunMonitor');
  const t = useTranslations('Reins');
  const restartable = useStore(session, (state) => taskRestartable(state.projection, executionId));
  const cancellable = useStore(
    session,
    (state) => cancel && executionCancellable(state.projection, executionId),
  );
  if (!steer && !restartable && !cancellable) return null;
  return (
    <div data-execution-controls className="flex flex-wrap items-center gap-2">
      {steer ? (
        <Button variant="primary" onClick={onSteer}>
          {m('steer')}
        </Button>
      ) : null}
      {cancellable ? (
        <CancelExecutionButton session={session} executionId={executionId} name={name} />
      ) : null}
      {restartable ? (
        <Button variant="primary" onClick={onSteer}>
          {t('restart')}
        </Button>
      ) : null}
    </div>
  );
}
