import { Button, fontWeights } from '@corral/react/components';
import { useTranslations } from 'use-intl';

export function StartupFailure() {
  const t = useTranslations('Studio');
  return (
    <main className="flex min-h-dvh flex-col items-start justify-center gap-4 p-6">
      <h1 className="text-title" style={{ fontVariationSettings: fontWeights.semibold }}>
        {t('title')}
      </h1>
      <p role="alert" className="max-w-lg text-body text-destructive">
        {t('connectionFailed')}
      </p>
      <Button onClick={() => window.location.reload()}>{t('retryConnection')}</Button>
    </main>
  );
}
