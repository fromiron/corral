import type { TraceCall } from '@corral/react';
import { useTranslations } from 'use-intl';

export const traceCallKey = (call: Pick<TraceCall, 'executionId' | 'kind' | 'callId'>) =>
  JSON.stringify([call.executionId, call.kind, call.callId]);

export function useTraceCallName() {
  const t = useTranslations('RunSummary');
  const turn = useTranslations('Turn');
  const harness = useTranslations('Harness');
  return (call: TraceCall, told = false) => {
    if (call.kind === 'model') return t('modelRequest');
    const label = call.reportedKind
      ? t(`reportedTool.${call.reportedKind}`)
      : call.name && turn.has(`tool.${call.name}`)
        ? turn(`tool.${call.name}`)
        : (call.name ?? t('toolCall'));
    const order = told ? undefined : call.occurrence;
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
