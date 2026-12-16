import type { ProviderHandoffMetadata } from '@corral/contracts';
import { Badge, Button, fontWeights } from '@corral/react/components';
import { Link } from '@tanstack/react-router';
import { type MouseEvent, useId, useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';
import { placeChatRow } from './ChatView.tsx';
import { IMPORTED_HISTORY_ROW } from './ImportedHistory.tsx';
import { useModelProfiles } from './useModels.ts';

export function ProviderHandoff({
  runId,
  record,
  onNavigate,
  compact = false,
}: {
  runId: string;
  record: ProviderHandoffMetadata;
  onNavigate?: () => void;
  compact?: boolean;
}) {
  const t = useTranslations('ProviderHandoff');
  const provenance = useTranslations('Provenance');
  const imported = useTranslations('CliImport');
  const format = useFormatter();
  const title = useId();
  const { providerHandoff: read } = useServices();
  const [preview, setPreview] = useState<
    { state: 'loading' | 'failed' } | { state: 'ready'; text: string } | null
  >(null);
  const load = async () => {
    if (!read) return;
    setPreview({ state: 'loading' });
    try {
      const packet = await read(runId);
      setPreview(
        packet.metadata.textHash === record.textHash
          ? { state: 'ready', text: packet.text }
          : { state: 'failed' },
      );
    } catch {
      setPreview({ state: 'failed' });
    }
  };
  const profiles = useModelProfiles();
  const modelName = (providerId: string | undefined, label: string) =>
    profiles?.find(
      (profile) => providerId && profile.provider === providerId && profile.modelId === label,
    )?.label ?? [providerId, label].filter(Boolean).join(' · ');
  const omitted = record.omittedRange;
  const source = record.sourceCli
    ? imported(`source.${record.sourceCli}`)
    : modelName(record.sourceProviderId, record.sourceLabel);
  const target = modelName(record.targetProviderId, record.targetLabel);
  if (compact) {
    const route = t('route', { source, target });
    return (
      <p className="truncate text-caption text-muted-foreground" title={route}>
        {t('title')} · {route}
      </p>
    );
  }
  const follow = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return false;
    onNavigate?.();
    return true;
  };
  return (
    <section
      aria-labelledby={title}
      className="grid min-w-0 gap-2 border-t border-border pt-3 text-caption"
    >
      <h2
        id={title}
        className="text-subtitle"
        style={{ fontVariationSettings: fontWeights.semibold }}
      >
        {t('title')}
      </h2>
      <p className="break-words text-body">{t('route', { source, target })}</p>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground">
        {record.unobservedSource ? (
          <Badge>
            {record.sourceKind === 'imported'
              ? imported('provenance')
              : provenance('unobservedArea')}
          </Badge>
        ) : null}
        <time dateTime={record.builtAt}>
          {t('builtAt', {
            time: format.dateTime(new Date(record.builtAt), {
              dateStyle: 'medium',
              timeStyle: 'short',
            }),
          })}
        </time>
        <span>
          {t(record.sourceKind === 'imported' ? 'messageCounts' : 'turnCounts', {
            included: record.includedCount,
            omitted: omitted?.omittedCount ?? 0,
          })}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {record.sourceRunId ? (
          <Link
            className="underline underline-offset-2"
            to="/sessions/$sessionId"
            params={{ sessionId: record.sourceSessionId }}
            search={{ panel: 'run', run: record.sourceRunId, view: 'run' }}
            onClick={follow}
          >
            {t('openRun')}
          </Link>
        ) : (
          <Link
            className="underline underline-offset-2"
            to="/sessions/$sessionId"
            params={{ sessionId: record.sourceSessionId }}
            search={{ compose: true, message: IMPORTED_HISTORY_ROW }}
            onClick={(event) => {
              if (follow(event)) placeChatRow(record.sourceSessionId, IMPORTED_HISTORY_ROW, 0);
            }}
          >
            {t('openImport')}
          </Link>
        )}
        {omitted?.firstRunId && omitted.firstRunId !== record.sourceRunId ? (
          <Link
            className="underline underline-offset-2"
            to="/runs/$runId"
            params={{ runId: omitted.firstRunId }}
            search={{ view: 'run' }}
            onClick={follow}
          >
            {t('range', { first: omitted.firstIndex, last: omitted.lastIndex })}
          </Link>
        ) : omitted ? (
          <span className="text-muted-foreground">
            {record.sourceKind === 'imported'
              ? t('retainedRange', { first: 1, last: omitted.omittedCount })
              : t('range', { first: omitted.firstIndex, last: omitted.lastIndex })}
          </span>
        ) : null}
      </div>
      {read ? (
        <details
          onToggle={(event) => {
            if (event.currentTarget.open && preview === null) void load();
          }}
        >
          <summary>{t('preview')}</summary>
          {preview?.state === 'ready' ? (
            <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-muted p-3 text-body">
              {preview.text || t('empty')}
            </pre>
          ) : preview?.state === 'failed' ? (
            <div className="flex flex-wrap items-center gap-2">
              <p role="alert" className="text-destructive">
                {t('failed')}
              </p>
              <Button variant="tertiary" size="compact" onClick={() => void load()}>
                {t('retry')}
              </Button>
            </div>
          ) : (
            <p role="status" className="text-muted-foreground">
              {t('loading')}
            </p>
          )}
        </details>
      ) : null}
    </section>
  );
}
