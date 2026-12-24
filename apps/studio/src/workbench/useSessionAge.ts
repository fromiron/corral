import { useFormatter, useNow, useTranslations } from 'use-intl';

export function useSessionAge() {
  const format = useFormatter();
  const now = useNow({ updateInterval: 60_000 });
  const t = useTranslations('Sessions');
  return (iso: string) =>
    now.getTime() - Date.parse(iso) < 60_000
      ? t('justNow')
      : format.relativeTime(new Date(iso), now);
}

const UNITS = [
  ['year', 365 * 86_400],
  ['month', 30 * 86_400],
  ['week', 7 * 86_400],
  ['day', 86_400],
  ['hour', 3_600],
  ['minute', 60],
] as const;

export function useShortAge() {
  const format = useFormatter();
  const now = useNow({ updateInterval: 60_000 });
  const t = useTranslations('Sessions');
  return (iso: string) => {
    const seconds = (now.getTime() - Date.parse(iso)) / 1000;
    const unit = UNITS.find(([, length]) => seconds >= length);
    return unit
      ? format.number(Math.floor(seconds / unit[1]), {
          style: 'unit',
          unit: unit[0],
          unitDisplay: 'narrow',
        })
      : t('justNow');
  };
}
