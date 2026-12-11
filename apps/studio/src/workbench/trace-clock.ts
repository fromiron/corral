import { useFormatter, useTranslations } from 'use-intl';

export function clockText(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const pad = (value: number) => String(value).padStart(2, '0');
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return hours > 0
    ? `${hours}:${pad(minutes)}:${pad(seconds % 60)}`
    : `${minutes}:${pad(seconds % 60)}`;
}

export function useSpanText(): (ms: number) => string {
  const t = useTranslations('RunSummary');
  const format = useFormatter();
  return (ms) => {
    if (ms < 1000) return t('milliseconds', { value: format.number(Math.round(ms)) });
    if (ms < 60_000)
      return t('seconds', {
        value: format.number(ms / 1000, { minimumFractionDigits: 1, maximumFractionDigits: 1 }),
      });
    return clockText(ms);
  };
}
