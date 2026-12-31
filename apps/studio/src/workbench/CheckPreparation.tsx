import type { PreparationOutput, VerificationReport } from '@corral/contracts';
import { FROZEN_INSTALL_COMMAND, useFailureText } from '@corral/react';
import { Button, cn, focusRingOutside } from '@corral/react/components';
import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';

export const INSTALL = {
  command: FROZEN_INSTALL_COMMAND,
  version: 'pnpm 12',
  manifest: 'package.json',
  lockfile: 'pnpm-lock.yaml',
  isolation: 'linux-bwrap',
};
export const touchTarget = 'pointer-coarse:min-h-11 pointer-coarse:min-w-11';
export const disclosure = cn(
  'min-h-6 cursor-pointer rounded-sm text-muted-foreground',
  touchTarget,
  focusRingOutside,
);

export const shownSeconds = (ms: number) =>
  ms < 10_000 ? Math.round(ms / 100) / 10 : Math.round(ms / 1000);

export function isolationAdvice(t: ReturnType<typeof useTranslations<'Files'>>) {
  return [
    t('preparation.isolated'),
    t('preparation.isolatedNext'),
    t('preparation.withoutInstallation'),
  ] as const;
}

type Read =
  | { state: 'loading' }
  | { state: 'failed'; reason: string }
  | { state: 'read'; output: PreparationOutput };

export function CheckPreparation({
  sessionId,
  verificationId,
  preparation: { method, state, durationMs },
}: {
  sessionId: string;
  verificationId: string;
  preparation: NonNullable<VerificationReport['preparation']>;
}) {
  const t = useTranslations('Files');
  const failureText = useFailureText();
  const { workspaces } = useServices();
  const [read, setRead] = useState<Read | null>(null);
  const load = () => {
    if (!workspaces || read?.state === 'loading') return;
    if (read?.state === 'read' && read.output.available) return;
    setRead({ state: 'loading' });
    workspaces.preparationOutput(sessionId, verificationId).then(
      (output) => setRead({ state: 'read', output }),
      (cause: unknown) => setRead({ state: 'failed', reason: failureText(cause) }),
    );
  };
  const line = [
    t('preparation.title', {
      method: method === 'pnpm_frozen' ? FROZEN_INSTALL_COMMAND : method,
    }),
    state && t(`preparation.state.${state}`),
    durationMs === undefined
      ? null
      : t('preparation.seconds', {
          seconds: shownSeconds(durationMs),
        }),
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <div data-testid="check-preparation" className="my-1.5 flex min-w-0 flex-col gap-1.5">
      <p className={cn('wrap-anywhere', state === 'failed' && 'text-warning')}>{line}</p>
      {state && state !== 'running' ? (
        <details
          className="min-w-0 open:[&>summary]:mb-1.5"
          onToggle={(event) => {
            if (event.currentTarget.open) load();
          }}
        >
          <summary className={disclosure}>{t('preparation.output')}</summary>
          {read?.state === 'failed' ? (
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <p role="alert" className="min-w-0 text-destructive wrap-anywhere">
                {t('preparation.unread', { reason: read.reason })}
              </p>
              <Button variant="tertiary" className={touchTarget} onClick={load}>
                {t('retry')}
              </Button>
            </div>
          ) : read?.state !== 'read' ? (
            <p role="status">{t('preparation.loading')}</p>
          ) : !read.output.available ? (
            <p>{t('preparation.unavailable')}</p>
          ) : (
            <>
              {read.output.truncated ? <p>{t('preparation.truncated')}</p> : null}
              <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all font-mono text-foreground">
                {read.output.text || t('setupNoOutput')}
              </pre>
            </>
          )}
        </details>
      ) : null}
    </div>
  );
}
