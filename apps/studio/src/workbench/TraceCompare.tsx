import { Button, MenuGroup, MenuGroupLabel, MenuItem } from '@corral/react/components';
import { Link, useNavigate } from '@tanstack/react-router';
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
      renderEmpty={(projectId) => (
        <MenuGroup>
          <MenuGroupLabel>{t('noOtherFinishedRuns')}</MenuGroupLabel>
          <MenuItem render={<Link to="/projects/$projectId" params={{ projectId }} hash="runs" />}>
            {t('viewProjectRuns')}
          </MenuItem>
        </MenuGroup>
      )}
      onChoose={(otherRunId) =>
        void navigate({
          to: '/compare',
          search: { session: sessionId, runs: `${runId},${otherRunId}` },
        })
      }
    >
      {t('heading')}
    </OtherRunMenu>
  );
}
