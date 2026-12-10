import type { WorkspacesApi } from '@corral/client';
import type { RunNotificationMode } from '@corral/contracts';
import { useFailureText } from '@corral/react';
import { Select } from '@corral/react/components';
import { useId, useState } from 'react';
import { useTranslations } from 'use-intl';
import { desktop } from '../../desktop.tsx';
import { notificationSound, notificationVisible } from '../../workbench/notifications.ts';
import { unlockCompletionAudio } from '../../workbench/runCompletionAudio.ts';
import { useSettingsRowTarget } from '../../workbench/settingsRowTarget.ts';
import { useRunNotifications } from '../../workbench/useConversationSignals.ts';

async function browserPermission() {
  if (!window.isSecureContext || typeof Notification === 'undefined') return 'unsupported';
  if (Notification.permission === 'granted') return null;
  if (Notification.permission === 'denied') return 'denied';
  try {
    return (await Notification.requestPermission()) === 'granted' ? null : 'denied';
  } catch {
    return 'unsupported';
  }
}

export function RunNotificationSettingsRow({
  api,
}: {
  api: Pick<WorkspacesApi, 'runNotificationSettings' | 'setRunNotificationMode' | 'runCompletions'>;
}) {
  const t = useTranslations('RunNotifications');
  const target = useSettingsRowTarget();
  const { settings, error, save } = useRunNotifications(api);
  const describe = useFailureText();
  const errorId = useId();
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const change = async (mode: RunNotificationMode) => {
    if (busy || !settings) return;
    setBusy(true);
    setFailure(null);
    try {
      if (notificationSound(mode)) unlockCompletionAudio();
      if (notificationVisible(mode) && !desktop) {
        const denied = await browserPermission();
        if (denied) {
          setFailure(t(denied));
          return;
        }
      }
      await save(mode);
    } catch (error) {
      setFailure(describe(error));
    } finally {
      setBusy(false);
    }
  };
  const message = failure || (error && describe(error));
  return (
    <section {...target('run-completion-alerts')} className="settings-row">
      <div>
        <h3>{t('title')}</h3>
        {message ? (
          <p id={errorId} role="alert" className="text-danger">
            {message}
          </p>
        ) : null}
      </div>
      <Select
        label={t('title')}
        size="compact"
        align="end"
        describedBy={message ? errorId : undefined}
        value={settings?.mode ?? 'off'}
        disabled={busy || !settings}
        onValueChange={change}
        options={[
          { value: 'off', label: t('off') },
          { value: 'notifications', label: t('notifications') },
          { value: 'sound', label: t('sound') },
          { value: 'notifications-and-sound', label: t('both') },
        ]}
      />
    </section>
  );
}
