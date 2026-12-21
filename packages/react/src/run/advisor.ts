import type { RunProjection, RunSnapshot } from '@corral/core';
import { useCallback } from 'react';
import { useTranslations } from 'use-intl';

export function agentName(
  snapshot: RunSnapshot | null | undefined,
  purpose: string,
  advisorWord: string,
): string {
  if (purpose === 'advisor') return advisorWord;
  return purpose === 'main' ? (snapshot?.main.name ?? 'Assistant') : purpose;
}

export function useAgentName(snapshot: RunSnapshot | null | undefined) {
  const t = useTranslations('Advice');
  return useCallback(
    (purpose: string, recorded?: string) => {
      if (purpose === 'advisor') return t('advisor');
      if (recorded && recorded !== 'Assistant' && recorded !== 'Investigator') return recorded;
      if (purpose === 'main' && snapshot?.main.name && snapshot.main.name !== 'Assistant')
        return snapshot.main.name;
      return t.has(`purpose.${purpose}`) ? t(`purpose.${purpose}`) : purpose;
    },
    [snapshot, t],
  );
}

export function useExecutionLabel(projection: RunProjection | null, snapshot: RunSnapshot | null) {
  const nameOf = useAgentName(snapshot);
  const t = useTranslations('Run');
  const usage = useTranslations('Usage');
  return useCallback(
    (id: string) => {
      const execution = projection?.executions[id];
      if (!execution) return usage('unknownRole');
      const label = projection?.tasks[execution.taskId]?.label;
      return [
        nameOf(execution.purpose, execution.name),
        label,
        execution.attemptNo > 1 ? t('attempt', { no: execution.attemptNo }) : null,
      ]
        .filter(Boolean)
        .join(' · ');
    },
    [nameOf, t, usage, projection],
  );
}

export function firstLine(text: string): string {
  return (
    text
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? ''
  );
}
