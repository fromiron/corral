import { ApiError } from '@corral/client';
import type { CommandError } from '@corral/contracts';
import { useFailureText } from '@corral/react';
import { Button } from '@corral/react/components';
import { Link } from '@tanstack/react-router';
import { useCallback } from 'react';
import { useTranslations } from 'use-intl';
import { useSettingsNavigation } from '../navigation.ts';

export interface HarnessRefusalState {
  text: string;
  recovery: NonNullable<CommandError['recovery']>['kind'] | null;
}

export function useHarnessRefusal(): (failure: unknown, unnamed?: string) => HarnessRefusalState {
  const failureText = useFailureText();
  return useCallback(
    (failure, unnamed) => ({
      text: failureText(failure, unnamed),
      recovery: failure instanceof ApiError ? (failure.recovery?.kind ?? null) : null,
    }),
    [failureText],
  );
}

export function HarnessRefusal({
  refusal,
  onChangePolicy,
}: {
  refusal: HarnessRefusalState;
  onChangePolicy?: (() => void) | undefined;
}) {
  const t = useTranslations('Errors.actions');
  const navigation = useSettingsNavigation();
  return (
    <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-2 text-body">
      <p className="m-0 min-w-0 flex-1 basis-64 text-destructive wrap-anywhere">{refusal.text}</p>
      {refusal.recovery === 'review_repository_trust' ? (
        <Button
          variant="tertiary"
          size="compact"
          className="shrink-0"
          render={<Link {...navigation.link('project')} />}
        >
          {t('openFolderSettings')}
        </Button>
      ) : refusal.recovery === 'change_harness_policy' ? (
        onChangePolicy ? (
          <Button variant="tertiary" size="compact" className="shrink-0" onClick={onChangePolicy}>
            {t('changePolicy')}
          </Button>
        ) : (
          <Button
            variant="tertiary"
            size="compact"
            className="shrink-0"
            render={<Link {...navigation.link('harness')} />}
          >
            {t('openHarness')}
          </Button>
        )
      ) : null}
    </div>
  );
}
