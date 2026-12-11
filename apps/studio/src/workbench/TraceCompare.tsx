import { Button } from '@corral/react/components';
import { useNavigate } from '@tanstack/react-router';
import { useTranslations } from 'use-intl';
import { OtherRunMenu } from './OtherRunMenu.tsx';

export function TraceCompare({ sessionId, runId }: { sessionId: string; runId: string }) {
  const t = useTranslations('Compare');
  const navigate = useNavigate();
  return (
    <OtherRunMenu
      sessionId={sessionId}
      runId={runId}
      trigger={<Button variant="tertiary" size="compact" />}
      onChoose={(otherRunId) =>
        void navigate({ to: '/compare', search: { runs: `${runId},${otherRunId}` } })
      }
    >
      {t('heading')}
    </OtherRunMenu>
  );
}
