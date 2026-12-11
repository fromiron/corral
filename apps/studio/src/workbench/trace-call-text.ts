import type { TraceCall } from '@corral/react';
import { useTranslations } from 'use-intl';

export function useTraceCallState() {
  const presence = useTranslations('Presence.state');
  const trace = useTranslations('RunSummary.call');
  return (status: TraceCall['status']) =>
    status === 'unknown'
      ? trace('outcomeUnknown')
      : presence(status === 'running' ? 'working' : status);
}
