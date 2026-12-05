import { Button, TrustMark } from '@corral/react/components';
import { Link } from '@tanstack/react-router';
import { useTranslations } from 'use-intl';
import { trustOf, useSharedConfig } from './automation.ts';
import { useSettingsNavigation } from './navigation.ts';

const ACTION = {
  untrusted: 'review',
  changed: 'reviewChanges',
  unreadable: 'readAgain',
} as const;

export function SharedConfigEcho({ projectId }: { projectId: string }) {
  const t = useTranslations('SharedConfig');
  const navigation = useSettingsNavigation();
  const read = useSharedConfig(projectId, '');
  const status = 'value' in read ? read.value : undefined;
  const trust = status ? trustOf(status) : null;
  if (!status || !trust) return null;
  const action = status.state in ACTION ? ACTION[status.state as keyof typeof ACTION] : null;
  return (
    <div data-shared-config-echo={status.state} className="flex flex-wrap items-center gap-2">
      <span className="text-body text-foreground">{t('title')}</span>
      <TrustMark trust={trust} />
      {action ? (
        <Button
          variant="tertiary"
          size="compact"
          className="ms-auto"
          render={<Link {...navigation.link('workspace', projectId)} />}
        >
          {t(action)}
        </Button>
      ) : null}
    </div>
  );
}
