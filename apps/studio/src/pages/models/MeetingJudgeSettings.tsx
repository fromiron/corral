import type { ModelConfig } from '@corral/client';
import { Button } from '@corral/react/components';
import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import { useMeetingJudge } from '../../workbench/MeetingJudgeField.tsx';
import { useModelSettingsRefresh } from '../../workbench/modelSettings.tsx';
import { SettingsGroup } from '../../workbench/SettingsGroup.tsx';
import { useSettingsForm } from '../../workbench/SettingsLifecycle.tsx';

export function MeetingJudgeSettings({
  config,
  catalogVersion,
}: {
  config: ModelConfig;
  catalogVersion: number;
}) {
  const { models } = useServices();
  const t = useTranslations('Meetings.judge');
  const section = useTranslations('Models.parts');
  const refresh = useModelSettingsRefresh();
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle');
  const saving = state === 'saving';
  const { field, dirty, ready, judge } = useMeetingJudge(
    true,
    saving,
    config.newMeetingJudge,
    String(catalogVersion),
  );
  const save = async () => {
    if (!models || !ready || saving) return false;
    setState('saving');
    try {
      await models.setNewMeetingJudge(judge ?? null, config.revision);
      await refresh();
      setState('saved');
      return true;
    } catch {
      await refresh().catch(() => {});
      setState('failed');
      return false;
    }
  };
  useSettingsForm({ dirty, pending: saving, save });
  return (
    <SettingsGroup title={section('meetingJudge')}>
      <div className="flex flex-col gap-2 px-4 py-3">
        <p className="text-body text-muted-foreground">{t('defaultHint')}</p>
        {field}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {state === 'failed' ? (
            <p role="alert" className="text-caption text-destructive">
              {t('defaultFailed')}
            </p>
          ) : null}
          {state === 'saved' && !dirty ? (
            <p role="status" className="text-caption text-muted-foreground">
              {t('defaultSaved')}
            </p>
          ) : null}
          <Button
            type="button"
            size="compact"
            disabled={!dirty || !ready || saving}
            onClick={() => void save()}
          >
            {t('defaultSave')}
          </Button>
        </div>
      </div>
    </SettingsGroup>
  );
}
