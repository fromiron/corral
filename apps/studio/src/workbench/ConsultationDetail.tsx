import { TERMINAL_EXECUTION_STATUSES, TERMINAL_RUN_STATUSES } from '@corral/contracts';
import type { ExecutionView, RunProjection } from '@corral/core';
import {
  consultationFor,
  executionViewPresence,
  firstLine,
  observedAgentModels,
  type RunSessionStore,
  type TraceStep,
  useModelDisplayName,
} from '@corral/react';
import { Button, PresenceLabel, SafeMarkdown, useReleasedWords } from '@corral/react/components';
import { useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { useStore } from 'zustand';
import { useReading } from './reading.ts';
import { useSpanText } from './trace-clock.ts';

export function ConsultationText({
  session,
  id,
  markdown,
  preview,
}: {
  session: RunSessionStore;
  id: string;
  markdown?: boolean;
  preview?: boolean;
}) {
  const t = useTranslations('Advice');
  const usage = useTranslations('ModelUsage');
  const [attempt, retry] = useState(0);
  const text = useStore(session, (s) => s.artifactTexts[id]);
  const read = useReading(id, String(attempt), () => session.getState().loadArtifact(id));
  if (preview) return text ? <span className="truncate">{firstLine(text)}</span> : null;
  if (text != null)
    return markdown ? (
      <SafeMarkdown text={text} />
    ) : (
      <p className="whitespace-pre-wrap wrap-anywhere">{text}</p>
    );
  if (read.state === 'failed')
    return (
      <p role="alert">
        {t('loadError')}{' '}
        <Button variant="ghost" onClick={() => retry(attempt + 1)}>
          {t('restore')}
        </Button>
      </p>
    );
  return (
    <span className="text-muted-foreground">
      {read.state === 'loading' ? usage('loading') : t('unavailable')}
    </span>
  );
}

export function ConsultationDetail({
  projection,
  session,
  execution,
  step,
  caller,
  readable,
  releasedAt,
}: {
  projection: RunProjection;
  session: RunSessionStore;
  execution: ExecutionView;
  step: TraceStep | undefined;
  caller: string | null;
  readable: (id: string) => boolean;
  releasedAt: string | null;
}) {
  const t = useTranslations('Advice');
  const released = useReleasedWords();
  const u = useTranslations('ModelUsage');
  const format = useFormatter();
  const span = useSpanText();
  const link = consultationFor(projection, execution);
  const reason = useTranslations('Permission.reason');
  const calls = execution.modelCallIds.flatMap((id) => projection.modelCalls[id] ?? []);
  const tokens = (key: 'inputTokens' | 'outputTokens') =>
    calls.length && calls.every((call) => call.usage?.[key] != null)
      ? format.number(calls.reduce((total, call) => total + (call.usage?.[key] ?? 0), 0))
      : u('unknown');
  const done =
    TERMINAL_RUN_STATUSES.has(projection.status) ||
    TERMINAL_EXECUTION_STATUSES.has(execution.status);
  const modelName = useModelDisplayName();
  const models = observedAgentModels(projection, [execution.executionId], modelName).map(
    (m) => m.name,
  );
  const body = (id: string | undefined, markdown = false) =>
    id && readable(id) ? (
      <ConsultationText session={session} id={id} markdown={markdown} />
    ) : (
      <span className="text-muted-foreground">
        {releasedAt ? released(releasedAt) : t('unavailable')}
      </span>
    );
  return (
    <section
      data-consultation-detail=""
      aria-label={t('advisor')}
      className="mt-3 grid min-w-0 gap-3 text-body"
    >
      <div className="grid gap-1 text-caption text-muted-foreground">
        {caller ? (
          <span className="wrap-anywhere">
            {t('caller')} · {caller}
          </span>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          {link?.cancelled ? (
            reason('tool_cancelled')
          ) : (
            <PresenceLabel presence={executionViewPresence(execution, projection)} />
          )}
          {step ? <span className="tabular-nums">{span(step.endMs - step.startMs)}</span> : null}
          {models.join(' · ')}
        </div>
        <span>
          {t('requests', { count: calls.length })} ·{' '}
          {t('tokens', { input: tokens('inputTokens'), output: tokens('outputTokens') })}
        </span>
      </div>
      <dl className="grid min-w-0 gap-1">
        <dt className="text-caption text-muted-foreground">{t('question')}</dt>
        <dd className="min-w-0">{body(link?.questionRef)}</dd>
        <dt className="mt-2 text-caption text-muted-foreground">{t('response')}</dt>
        <dd className="min-w-0">
          {!link?.cancelled && link?.error && reason.has(link.error)
            ? reason(link.error) + ' · '
            : null}
          {link?.answerRef
            ? body(link.answerRef, true)
            : done || link?.error
              ? t('noResponse')
              : t('pending')}
        </dd>
      </dl>
    </section>
  );
}
