import type { CliImportOrigin, ImportedCliHistory } from '@corral/contracts';
import { Badge, Button, fontWeights } from '@corral/react/components';
import { useId, useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';

export const IMPORTED_HISTORY_ROW = 'imported-history';

export function ImportedHistory({
  sessionId,
  origin,
}: {
  sessionId: string;
  origin: CliImportOrigin;
}) {
  const t = useTranslations('CliImport');
  const format = useFormatter();
  const heading = useId();
  const { cliImports } = useServices();
  const [history, setHistory] = useState<ImportedCliHistory | 'loading' | 'failed' | null>(null);
  const formatted = (at: string) =>
    format.dateTime(new Date(at), { dateStyle: 'medium', timeStyle: 'short' });
  const load = async () => {
    if (!cliImports) return;
    setHistory('loading');
    try {
      setHistory(await cliImports.importedHistory(sessionId));
    } catch {
      setHistory('failed');
    }
  };
  return (
    <section
      aria-labelledby={heading}
      className="grid gap-2 rounded-lg border border-border px-3 py-2.5 text-caption"
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h2
          id={heading}
          className="text-subtitle"
          style={{ fontVariationSettings: fontWeights.semibold }}
        >
          {t('history')}
        </h2>
        <Badge>{t('unobserved')}</Badge>
      </div>
      <p className="text-muted-foreground">
        {t(`source.${origin.source}`)}
        {' · '}
        <time dateTime={origin.importedAt}>
          {t('importedAt', { time: formatted(origin.importedAt) })}
        </time>
      </p>
      {origin.omittedMessageCount > 0 ? (
        <p className="text-muted-foreground">
          {t('truncated', { count: origin.omittedMessageCount })}
        </p>
      ) : null}
      {cliImports ? (
        <details
          onToggle={(event) => {
            if (event.currentTarget.open && history === null) void load();
          }}
        >
          <summary>{t('showMessages', { count: origin.messageCount })}</summary>
          {history === 'failed' ? (
            <div className="flex flex-wrap items-center gap-2">
              <p role="alert" className="text-destructive">
                {t('readFailed')}
              </p>
              <Button variant="tertiary" size="compact" onClick={() => void load()}>
                {t('retry')}
              </Button>
            </div>
          ) : !history || history === 'loading' ? (
            <p role="status" className="text-muted-foreground">
              {t('reading')}
            </p>
          ) : (
            <ol aria-labelledby={heading} className="m-0 grid list-none gap-2 p-0">
              {history.messages.map((message) => (
                <li key={message.index} className="grid gap-1 border-t border-border py-2">
                  <div className="flex flex-wrap items-center gap-x-2 text-muted-foreground">
                    <span style={{ fontVariationSettings: fontWeights.semibold }}>
                      {t(`role.${message.role}`)}
                    </span>
                    <time dateTime={message.at}>{formatted(message.at)}</time>
                  </div>
                  <p className="whitespace-pre-wrap break-words text-chat">{message.text}</p>
                </li>
              ))}
            </ol>
          )}
        </details>
      ) : null}
    </section>
  );
}
