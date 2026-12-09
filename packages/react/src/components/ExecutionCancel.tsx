import { useTranslations } from 'use-intl';
import { useStore } from 'zustand';
import { Ban } from '../icons.ts';
import { cancelExecution, executionCancellable, useCancelWaits } from '../run/executionControl.ts';
import type { RunSessionStore } from '../run/session.ts';
import { Button, Tooltip } from './index.ts';

export function CancelExecutionButton({
  session,
  executionId,
  name,
  icon = false,
  className,
}: {
  session: RunSessionStore;
  executionId: string;
  name: string;
  icon?: boolean;
  className?: string;
}) {
  const t = useTranslations('Reins');
  const cancellable = useStore(session, (state) =>
    executionCancellable(state.projection, executionId),
  );
  const waits = useCancelWaits(session, executionId);
  if (!cancellable) return null;
  const press = () => cancelExecution(session, executionId);
  if (!icon)
    return (
      <Button
        type="button"
        variant="tertiary"
        tone="destructive"
        loading={waits}
        aria-label={t('cancelExecutionNamed', { name })}
        data-cancel-execution={executionId}
        onClick={press}
        className={className}
      >
        <Ban />
        {t('cancelExecution')}
      </Button>
    );
  return (
    <Tooltip content={t('cancelExecutionNamed', { name })}>
      <Button
        type="button"
        size="icon-compact"
        variant="ghost"
        loading={waits}
        aria-label={t('cancelExecutionNamed', { name })}
        data-cancel-execution={executionId}
        onClick={press}
        className={className}
      >
        <Ban />
      </Button>
    </Tooltip>
  );
}
