import { Button } from '@corral/react/components';
import { useTranslations } from 'use-intl';
export function ReadError({ reload }: { reload: () => void }) {
  const t = useTranslations('PrPanel');
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-2 p-3 text-caption text-destructive"
    >
      {t('error')}
      <Button size="compact" variant="tertiary" onClick={reload}>
        {t('reload')}
      </Button>
    </div>
  );
}
