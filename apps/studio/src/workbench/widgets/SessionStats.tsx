import { turnSummary } from '@corral/react';
import { useFormatter, useLocale, useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import { useReading } from '../reading.ts';
import { formatCount } from './numbers.ts';
import { sessionStats } from './selectors.ts';

export function SessionStats({ runIds }: { runIds: readonly string[] }) {
  const t = useTranslations('Turn');
  const format = useFormatter();
  const locale = useLocale();
  const { transport } = useServices();
  const result = useReading(JSON.stringify(runIds), '', async () => {
    const snapshots = await Promise.all(runIds.map((id) => transport.getSnapshot(id)));
    return sessionStats(
      snapshots.map((s) => s.projection),
      (p) => turnSummary(p).steps,
    );
  });
  if (result.state === 'failed')
    return <p className="text-caption text-muted-foreground">{t('statReadFailed')}</p>;
  const stats = result.value;
  if (!stats) return null;
  const parts = [
    t('statSession'),
    t('statRuns', { count: stats.turns }),
    t('statSteps', { count: stats.steps }),
    stats.tokens === null
      ? t('statTokensUnreported')
      : t('statTokens', {
          tokens: formatCount(stats.tokens, locale, (value) =>
            format.number(value, { notation: 'compact', maximumFractionDigits: 1 }),
          ),
        }),
    stats.cacheShare === null
      ? t('statCacheUnreported')
      : t('statCache', { share: format.number(stats.cacheShare, { style: 'percent' }) }),
  ];
  return (
    <p
      data-testid="session-stats"
      className="min-w-0 overflow-hidden text-caption text-muted-foreground tabular-nums"
    >
      <span className="-ml-2.5 flex flex-wrap">
        {parts.map((part, index) => (
          <span key={part} data-stat className="whitespace-nowrap">
            <span className="inline-block w-2.5 text-center">{index ? ' · ' : ''}</span>
            {part}
          </span>
        ))}
      </span>
    </p>
  );
}
