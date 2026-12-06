import { Page } from '@corral/react/components';
import { Suspense } from 'react';
import { useTranslations } from 'use-intl';
import { replayRoute } from '../../router.tsx';
import { ReplayViewer } from './ReplayViewer.tsx';

export function ReplayPage() {
  const t = useTranslations('ReplayArchive');
  const { sample } = replayRoute.useSearch();
  return (
    <Page title={t('title')} width="narrow">
      <Suspense fallback={null}>
        <ReplayViewer sample={sample === true} />
      </Suspense>
    </Page>
  );
}
