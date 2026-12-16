import type { PullRequestDetail } from '@corral/contracts';
import { Button, Popover, PopoverPopup, PopoverTrigger } from '@corral/react/components';
import { useTranslations } from 'use-intl';

export function PullRequestChecksPopover({ detail }: { detail: PullRequestDetail }) {
  const t = useTranslations('PrPanel');
  const checks = detail.currentChecks;
  const count = (status: (typeof checks)[number]['status']) =>
    checks.filter((c) => c.status === status).length;
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            variant="ghost"
            className="-ml-2 h-auto max-w-full flex-wrap justify-start px-2 py-1"
            aria-label={t('checks')}
          />
        }
      >
        {t('checks')}{' '}
        {(['passed', 'pending', 'failed'] as const).map((s) =>
          count(s) ? (
            <span
              key={s}
              className={
                s === 'failed'
                  ? 'text-destructive'
                  : s === 'pending'
                    ? 'text-warning'
                    : 'text-success'
              }
            >
              {t(s)} {count(s)}
            </span>
          ) : null,
        )}
      </PopoverTrigger>
      <PopoverPopup align="start" width="md" className="max-h-72 overflow-y-auto text-caption">
        {!checks.length ? t('emptyChecks') : null}
        {checks.map((c) => {
          const label = [c.workflow, c.name].filter(Boolean).join(' · ');
          return (
            <div
              className="flex items-start justify-between gap-2 py-1 [overflow-wrap:anywhere]"
              key={JSON.stringify(c)}
            >
              {c.url?.startsWith('https://') ? (
                <a
                  className="focus-ring text-emphasis hover:underline"
                  href={c.url}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {label}
                </a>
              ) : (
                label
              )}
              <span>{t(c.status)}</span>
            </div>
          );
        })}
      </PopoverPopup>
    </Popover>
  );
}
