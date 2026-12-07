import type { ProviderQuotaSnapshot } from '@corral/contracts';
import { Banner, BannerDescription, BannerTitle, Button, Meter } from '@corral/react/components';
import { useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';

const windowLabels = {
  Requests: 'requests',
  Tokens: 'tokens',
  'Input tokens': 'inputTokens',
  'Output tokens': 'outputTokens',
} as const;

export function ProviderQuotaDetails({ read }: { read: () => Promise<ProviderQuotaSnapshot> }) {
  const t = useTranslations('ProviderQuota');
  const format = useFormatter();
  const [reading, setReading] = useState(false);
  const [result, setResult] = useState<ProviderQuotaSnapshot | 'failed' | null>(null);
  const snapshot = result && result !== 'failed' ? result : null;
  const status = snapshot?.status ?? 'failed';
  const observed = status === 'reported' || status === 'not_reported';
  const check = async () => {
    setReading(true);
    try {
      setResult(await read());
    } catch {
      setResult('failed');
    } finally {
      setReading(false);
    }
  };
  return (
    <div className="grid gap-2 border-t border-border pt-2.5" aria-busy={reading || undefined}>
      <Button
        variant="tertiary"
        size="compact"
        className="justify-self-start"
        disabled={reading}
        onClick={() => void check()}
      >
        {t(reading ? 'checking' : 'check')}
      </Button>
      {result && !reading && status === 'failed' ? (
        <Banner status="error" size="compact">
          <BannerTitle>{t('failed')}</BannerTitle>
          <BannerDescription>{t('failedNext')}</BannerDescription>
        </Banner>
      ) : result && !reading ? (
        <div role="status" className="grid gap-2 text-caption text-muted-foreground">
          {snapshot && status !== 'unsupported' ? (
            <p>
              {t(observed ? 'observedAt' : 'checkedAt', {
                time: format.dateTime(new Date(snapshot.observedAt), {
                  dateStyle: 'medium',
                  timeStyle: 'short',
                }),
              })}
              {' · '}
              {t(`source.${snapshot.source}`)}
            </p>
          ) : null}
          {status === 'unsupported' ? <p>{t('unsupported')}</p> : null}
          {observed && !snapshot?.windows.length ? <p>{t('notReported')}</p> : null}
          {snapshot?.windows.length ? (
            <ul className="m-0 grid list-none gap-2 p-0">
              {snapshot.windows.map(({ label, remaining, limit, unit, resetAt }) => {
                const known = Object.hasOwn(windowLabels, label)
                  ? windowLabels[label as keyof typeof windowLabels]
                  : null;
                const name = known ? t(`window.${known}`) : label;
                const unitName =
                  unit === 'requests' || unit === 'tokens' ? t(`window.${unit}`) : unit;
                const remainingText =
                  remaining === null ? t('notReported') : t('remaining', { remaining });
                const limitText = limit === null ? null : t('limit', { limit });
                return (
                  <li
                    key={JSON.stringify([label, unit, remaining, limit, resetAt])}
                    className="grid gap-1"
                  >
                    <span className="text-foreground">
                      {name}
                      {known ? '' : ` · ${unitName}`}
                    </span>
                    <span>
                      {[
                        remainingText,
                        limitText,
                        resetAt &&
                          t('resetAt', {
                            time: format.dateTime(new Date(resetAt), {
                              dateStyle: 'medium',
                              timeStyle: 'short',
                            }),
                          }),
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                    {remaining !== null && limit !== null && limit > 0 ? (
                      <Meter
                        value={remaining / limit}
                        label={name}
                        aria-valuetext={[remainingText, limitText].join(' · ')}
                      />
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
