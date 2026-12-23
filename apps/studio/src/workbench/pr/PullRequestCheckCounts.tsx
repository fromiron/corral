import type { PullRequestDetail } from '@corral/contracts';
import { Button } from '@corral/react/components';
import { useTranslations } from 'use-intl';

const TONE = {
  passed: 'text-success',
  pending: 'text-warning',
  failed: 'text-destructive',
} as const;

export function PullRequestCheckCounts({
  detail,
  onOpen,
}: {
  detail: PullRequestDetail;
  onOpen(): void;
}) {
  const t = useTranslations('PrPanel');
  const count = (status: keyof typeof TONE) =>
    detail.currentChecks.filter((check) => check.status === status).length;
  return (
    <Button
      variant="ghost"
      className="-ml-2 h-auto max-w-full flex-wrap justify-start px-2 py-1"
      onClick={onOpen}
    >
      {t('checks')}{' '}
      {(['passed', 'pending', 'failed'] as const).map((status) =>
        count(status) ? (
          <span key={status} className={TONE[status]}>
            {t(status)} {count(status)}{' '}
          </span>
        ) : null,
      )}
    </Button>
  );
}
