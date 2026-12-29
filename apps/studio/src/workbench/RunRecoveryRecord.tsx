import type { RunProjection } from '@corral/core';
import { Button, cn, focusRingOutside } from '@corral/react/components';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';
import { useSettingsNavigation } from './navigation.ts';
import { useRunRecovery } from './recoveryData.ts';

export function RecoveryRunLink({
  runId,
  sessionId,
  direction,
}: {
  runId: string;
  sessionId: string | null;
  direction: 'previous' | 'continued';
}) {
  const t = useTranslations('InterruptedWork');
  const text = t(direction === 'previous' ? 'openPrevious' : 'openContinued');
  const className = cn(
    'rounded-sm text-caption text-muted-foreground underline underline-offset-2 hover:text-foreground',
    focusRingOutside,
  );
  return sessionId ? (
    <Link
      to="/sessions/$sessionId"
      params={{ sessionId }}
      search={{ panel: 'run', run: runId, view: 'run' }}
      className={className}
    >
      {text}
    </Link>
  ) : (
    <Link to="/runs/$runId" params={{ runId }} search={{ view: 'run' }} className={className}>
      {text}
    </Link>
  );
}

export function RecoveryOrigin({
  sourceRunId,
  sessionId,
}: {
  sourceRunId: string;
  sessionId: string;
}) {
  const t = useTranslations('InterruptedWork');
  return (
    <span className="inline-flex items-center gap-1.5 text-caption text-muted-foreground">
      {t('resumed')}
      <RecoveryRunLink direction="previous" runId={sourceRunId} sessionId={sessionId} />
    </span>
  );
}

export function ScheduledOrigin({ scheduleId }: { scheduleId: string }) {
  const t = useTranslations('Schedules');
  const navigation = useSettingsNavigation();
  return (
    <Link
      {...navigation.link('project', undefined, `schedule:${scheduleId}`)}
      className={cn(
        'rounded-sm text-caption text-muted-foreground underline underline-offset-2 hover:text-foreground',
        focusRingOutside,
      )}
    >
      {t('scheduled')}
    </Link>
  );
}

export function useRecoveryRecord(
  projection: RunProjection | null,
  historical: boolean,
  sessionId: string | null,
) {
  const { mode } = useServices();
  const t = useTranslations('InterruptedWork');
  const files = useTranslations('Files');
  const [revision, retry] = useState(0);
  const recorded = projection?.recovery;
  const origin = projection?.recoveryOf;
  const interrupted = projection?.status === 'interrupted';
  const needsDecision = interrupted && !historical;
  const sourceId =
    !recorded && mode === 'server'
      ? ((needsDecision ? projection.runId : origin?.sourceRunId) ?? null)
      : null;
  const read = useRunRecovery(sourceId, revision);
  const answer =
    sourceId && read.value?.recovery?.sourceRunId === sourceId ? read.value.recovery : null;
  const decision =
    recorded ??
    (needsDecision && (answer?.status !== 'pending' || read.state === 'ready') ? answer : null);
  const previous = !decision && !interrupted && origin;
  const incoming =
    previous && answer?.status === 'continued' && answer.successorRunId === projection?.runId
      ? answer
      : null;
  const failed =
    sourceId !== null &&
    read.state === 'failed' &&
    !decision &&
    !incoming &&
    read.error?.status !== 401;
  const continued = decision?.status === 'continued';
  let message: string | undefined;
  switch (decision?.status) {
    case 'pending':
      message = t('pending');
      break;
    case 'refused':
      message = t('decision', { status: t('notResumed'), reason: t(`reasons.${decision.reason}`) });
      break;
    case 'continued':
      message = t('decision', { status: t('resumed'), reason: t(`triggers.${decision.trigger}`) });
      break;
    default:
      if (previous)
        message = incoming
          ? t('decision', { status: t('resumed'), reason: t(`triggers.${incoming.trigger}`) })
          : t('resumed');
  }
  const line =
    message || failed ? (
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-caption text-muted-foreground">
        {message ? <span role="status">{message}</span> : null}
        {continued ? (
          <RecoveryRunLink
            direction="continued"
            runId={decision.successorRunId}
            sessionId={sessionId}
          />
        ) : previous ? (
          <RecoveryRunLink
            direction="previous"
            runId={previous.sourceRunId}
            sessionId={sessionId}
          />
        ) : null}
        {failed ? (
          <>
            <span role="alert">{t('readFailed')}</span>
            <Button size="compact" variant="ghost" onClick={() => retry((n) => n + 1)}>
              {files('retry')}
            </Button>
          </>
        ) : null}
      </div>
    ) : null;
  return { line, continued };
}
