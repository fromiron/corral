import { DEFAULT_PROJECT_ID } from '@corral/core';
import { Page } from '@corral/react/components';
import { useTranslations } from 'use-intl';
import { LibraryPlaybooks } from '../pages/library/LibraryPage.tsx';

export function DemoPage() {
  const t = useTranslations('Demo');
  return (
    <main className="flex min-h-0 flex-1 flex-col">
      <Page title={t('title')}>
        <p role="status" className="text-body">
          {t('simulation')}
        </p>
        <p className="mb-4 text-body">{t('example')}</p>
        <LibraryPlaybooks projectId={DEFAULT_PROJECT_ID} disabled={false} demo />
      </Page>
    </main>
  );
}
