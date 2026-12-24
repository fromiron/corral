import { BotFace, Button, fontWeights, PathCrumb } from '@corral/react/components';
import { ChevronDown } from '@corral/react/icons';
import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { AssistantSettings } from './AssistantSettings.tsx';
import { useAssistant } from './assistant.ts';

export function AssistantCrumb() {
  const t = useTranslations('Assistant');
  const { profile, name, face } = useAssistant();
  const [open, setOpen] = useState(false);
  if (!profile) return <PathCrumb>{t('title')}</PathCrumb>;
  return (
    <>
      <Button
        variant="ghost"
        size="compact"
        aria-haspopup="dialog"
        aria-label={t('openSettings', { name })}
        data-crumb="project"
        className="max-w-52 shrink-0 gap-1.5 px-2 text-foreground"
        onClick={() => setOpen(true)}
      >
        <BotFace face={face} size={20} />
        <span
          data-crumb-label=""
          className="min-w-0 truncate"
          style={{ fontVariationSettings: fontWeights.semibold }}
        >
          {name}
        </span>
        <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
      </Button>
      {open ? <AssistantSettings profile={profile} onClose={() => setOpen(false)} /> : null}
    </>
  );
}
