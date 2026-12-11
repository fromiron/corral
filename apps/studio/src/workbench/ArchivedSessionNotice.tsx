import type { WorkSession } from '@corral/core';
import { Banner, BannerActions, BannerTitle, Button } from '@corral/react/components';
import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { useSessionArchive } from './sessionArchive.ts';

export function ArchivedSessionNotice({ session }: { session: WorkSession }) {
  const t = useTranslations('Sessions');
  const [error, setError] = useState<string | null>(null);
  const { archiving, setArchived } = useSessionArchive(setError);
  if (!session.archivedAt) return null;
  return (
    <Banner status="info" className="shrink-0">
      <BannerTitle>{t('archived')}</BannerTitle>
      <p>{t('archivedSending')}</p>
      <BannerActions>
        <Button
          variant="tertiary"
          disabled={archiving !== null}
          onClick={() => void setArchived(session.sessionId, false)}
        >
          {t('restoreSession')}
        </Button>
      </BannerActions>
      {error ? <p role="alert">{error}</p> : null}
    </Banner>
  );
}
