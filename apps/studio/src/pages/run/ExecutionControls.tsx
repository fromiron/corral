import { executionCancellable, type RunSessionStore, taskRestartable } from '@corral/react';
import { Button, CancelExecutionButton, RestartTaskButton } from '@corral/react/components';
import { useTranslations } from 'use-intl';
import { useStore } from 'zustand';

export function ExecutionControls({
  session,
  executionId,
  name,
  steer,
  cancel,
  restart,
  onSteer,
  onRestarted,
}: {
  session: RunSessionStore;
  executionId: string;
  name: string;
  steer: boolean;
  cancel: boolean;
  restart: boolean;
  onSteer: () => void;
  onRestarted: () => void;
}) {
  const m = useTranslations('RunMonitor');
  const restartable = useStore(session, (state) => taskRestartable(state.projection, executionId));
  const cancellable = useStore(
    session,
    (state) => cancel && executionCancellable(state.projection, executionId),
  );
  if (!steer && !restartable && !cancellable) return null;
  return (
    <div data-execution-controls className="flex flex-wrap items-center gap-2">
      {steer || restartable ? (
        <Button variant={steer ? 'primary' : 'tertiary'} onClick={onSteer}>
          {m('steer')}
        </Button>
      ) : null}
      {cancellable ? (
        <CancelExecutionButton session={session} executionId={executionId} name={name} />
      ) : null}
      {restart ? (
        <RestartTaskButton
          session={session}
          executionId={executionId}
          name={name}
          saidClassName="basis-full"
          onRestarted={onRestarted}
        />
      ) : null}
    </div>
  );
}
