import { Button, Tooltip, useNow } from '@corral/react/components';
import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../../../services.tsx';
import { useReading } from '../../reading.ts';

export function useReturnCompaction(
  sessionId: string,
  throughRunId: string | null,
  applies: boolean,
) {
  const { transport } = useServices();
  const t = useTranslations('Composer.returnCompaction');
  const [chosenRun, setChosenRun] = useState<string | null>(null);
  const reading = useReading(
    `return-compaction:${sessionId}`,
    applies && throughRunId ? throughRunId : '',
    async () =>
      applies && throughRunId
        ? ((await transport.returnCompaction?.(sessionId))?.offer ?? null)
        : null,
  );
  const offer = reading.state === 'ready' ? reading.value : null;
  const now = useNow(60_000, offer !== null);
  const offered =
    applies &&
    offer !== null &&
    offer.throughRunId === throughRunId &&
    now >= Date.parse(offer.availableAt);
  const chosen = offered && chosenRun === throughRunId;
  return {
    chosen,
    chip: offered ? (
      <Tooltip content={t('hint')}>
        <Button
          type="button"
          size="compact"
          variant="ghost"
          active={chosen}
          aria-pressed={chosen}
          data-testid="return-compaction"
          onClick={() => setChosenRun(chosen ? null : throughRunId)}
        >
          {t('label')}
        </Button>
      </Tooltip>
    ) : null,
  };
}
