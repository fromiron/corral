import type { TextAttachment } from '@corral/contracts';
import { contextTextTokens } from '@corral/core';
import { linkClass, TextAction } from '@corral/react/components';
import { Info } from '@corral/react/icons';
import { type ReactNode, useMemo } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { type StudioServices, useServices } from '../../../services.tsx';
import type { ProfileInfo } from '../../useModels.ts';
import { useLastTurnTools } from '../../widgets/useChatWidgets.tsx';

const ADVICE_TOKENS = 20_000;
const REPEAT_GROWTH = 10_000;
const accepted = new WeakMap<StudioServices['transport'], Map<string, number>>();

export function useToolAdvice(
  sessionId: string,
  runId: string | null,
  profile: ProfileInfo | undefined,
) {
  const { transport } = useServices();
  const estimate = useLastTurnTools();
  const previous = accepted.get(transport)?.get(sessionId);
  if (
    !profile?.available ||
    estimate?.sessionId !== sessionId ||
    estimate.runId !== runId ||
    estimate.profile !== profile.profileId ||
    estimate.provider !== profile.provider ||
    estimate.modelId !== profile.modelId ||
    estimate.tokens < ADVICE_TOKENS ||
    (previous !== undefined && estimate.tokens < previous + REPEAT_GROWTH)
  )
    return null;
  return {
    tokens: estimate.tokens,
    accept() {
      const sessions = accepted.get(transport) ?? new Map<string, number>();
      sessions.set(sessionId, estimate.tokens);
      accepted.set(transport, sessions);
    },
  };
}

export function SendAdviceStatus({ children }: { children: ReactNode }) {
  return (
    <div
      role="status"
      aria-atomic="false"
      aria-relevant="additions"
      data-testid={children ? 'send-advice' : undefined}
      className={
        children ? 'flex min-w-0 items-start gap-1.5 text-caption text-muted-foreground' : 'sr-only'
      }
    >
      {children ? <Info aria-hidden className="mt-0.5 size-3.5 shrink-0" /> : null}
      {children}
    </div>
  );
}

export function useSendAdvice({
  attachments,
  compaction,
  tools,
}: {
  attachments: readonly TextAttachment[];
  compaction?: ReactNode;
  tools?: { tokens: number; open: () => void; disabled: boolean } | null;
}) {
  const t = useTranslations('Composer.advice');
  const requestTools = useTranslations('RequestTools');
  const format = useFormatter();
  const compact = (tokens: number) =>
    format.number(tokens, { notation: 'compact', maximumSignificantDigits: 2 });
  const tokens = useMemo(
    () => attachments.reduce((sum, item) => sum + contextTextTokens(item.text), 0),
    [attachments],
  );
  const large = tokens >= ADVICE_TOKENS;
  if (!large && !compaction && !tools) return null;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 wrap-anywhere">
      {large ? <span>{t('attachments', { n: compact(tokens) })}</span> : null}
      {compaction ? (
        <span className="inline-flex min-w-0 flex-wrap items-center gap-1">
          {t('history')}
          {compaction}
        </span>
      ) : null}
      {tools ? (
        <span className="inline-flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          {t('tools', { n: compact(tools.tokens) })}
          <TextAction
            size="inherit"
            className={linkClass}
            aria-haspopup="dialog"
            disabled={tools.disabled}
            onClick={tools.open}
          >
            {requestTools('title')}
          </TextAction>
        </span>
      ) : null}
    </div>
  );
}
