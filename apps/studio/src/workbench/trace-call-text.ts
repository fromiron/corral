import type { TraceCall } from '@corral/react';
import { useTranslations } from 'use-intl';
import { useWorkName } from './workKinds.ts';

export const traceCallKey = (call: Pick<TraceCall, 'executionId' | 'kind' | 'callId'>) =>
  JSON.stringify([call.executionId, call.kind, call.callId]);

export function useTraceCallName() {
  const t = useTranslations('RunSummary');
  const workName = useWorkName();
  const harness = useTranslations('Harness');
  return (call: TraceCall, told = false, action?: string) => {
    if (call.kind === 'model') return t('modelRequest');
    const label = call.reportedKind
      ? t(`reportedTool.${call.reportedKind}`)
      : call.name
        ? workName({ name: call.name, action })
        : t('toolCall');
    const order = told || action ? undefined : call.occurrence;
    const name = order ? t('numberedTool', { label, ...order }) : label;
    return call.reportedKind ? t('reportedName', { name, source: harness('agentReported') }) : name;
  };
}

export function useTraceCallState() {
  const presence = useTranslations('Presence.state');
  const trace = useTranslations('RunSummary.call');
  return (status: TraceCall['status']) =>
    status === 'unknown'
      ? trace('outcomeUnknown')
      : presence(status === 'running' ? 'working' : status);
}
