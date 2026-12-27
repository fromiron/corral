import { Button } from '@corral/react/components';
import { Link } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';
import { ComposerSurface } from './ComposerSurface.tsx';
import type { ImplicitChoice, ModelReadProblem } from './implicitChoice.ts';
import { useSettingsNavigation } from './navigation.ts';
import { reloadModelProfiles } from './useModels.ts';

export function ModelReadNotice({
  problem,
  implicit,
  settings = true,
  onRead,
}: {
  problem: ModelReadProblem;
  implicit: ImplicitChoice;
  settings?: boolean;
  onRead: () => void;
}) {
  const { models } = useServices();
  const t = useTranslations('Composer.models');
  const ts = useTranslations('Sessions');
  const navigation = useSettingsNavigation();
  const [reading, setReading] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const retry = async () => {
    if (reading) return;
    const pressed = button.current;
    setReading(true);
    await Promise.all([
      problem === 'profiles' ? reloadModelProfiles(models) : undefined,
      implicit.state === 'failed' ? implicit.retry() : undefined,
    ]);
    flushSync(() => setReading(false));
    if (!pressed?.isConnected && document.activeElement === document.body) onRead();
  };
  return (
    <ComposerSurface.Notice
      data-testid="model-read-failed"
      role="alert"
      status="warning"
      contrast="high"
      title={t(problem === 'profiles' ? 'listFailed' : 'defaultFailed')}
    >
      <Button
        ref={button}
        className="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
        aria-busy={reading || undefined}
        onClick={() => void retry()}
      >
        {ts('retry')}
      </Button>
      {settings ? (
        <Button
          variant="tertiary"
          className="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
          render={<Link {...navigation.link('models')} />}
        >
          {t('settings')}
        </Button>
      ) : null}
    </ComposerSurface.Notice>
  );
}
