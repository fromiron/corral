import type { AdviceSeverity } from '@corral/contracts';
import { type RunProjection, type RunSnapshot, unreadAdvice } from '@corral/core';
import { useCallback } from 'react';
import { useTranslations } from 'use-intl';
import { type DeliveryState, deliveryState } from './delivery.ts';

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

export function useSeverityName() {
  const t = useTranslations('Advice');
  return useCallback(
    (severity: string) => (t.has(`severity.${severity}`) ? t(`severity.${severity}`) : severity),
    [t],
  );
}

/** An advice as its line shows it. */
export interface AdviceEntry {
  adviceId: string;
  observerExecutionId: string;
  targetExecutionId: string;
  severity: AdviceSeverity;
  text: string;
  criterion?: { criterionId: string; criteriaVersionId: string };
  /** Where in the run's record it was accepted. */
  seq: number;
}

/**
 * An advice on its way to its target, delivered, or not delivered: its line in the target's work.
 * `notDelivered` is an advice its target ended before reading, whose line stays where it stood.
 */
export interface DeliveredAdvice extends AdviceEntry {
  state: DeliveryState | 'notDelivered';
}

/**
 * The advice given to one execution that its work shows, in the order it was accepted: on its
 * way, delivered, or ended before its target read it, whose line stays in place saying it was not
 * delivered (a concern or a blocker is also on the run row's tail, `unreadAdviceOf`; a note only
 * here). Dropped advice is never advice here (it has no line in the conversation).
 */
export function deliveredAdvice(
  projection: RunProjection,
  targetExecutionId: string,
): DeliveredAdvice[] {
  return Object.values(projection.advice ?? {})
    .filter((item) => item.targetExecutionId === targetExecutionId && item.directiveId)
    .sort((a, b) => a.acceptedSeq - b.acceptedSeq)
    .flatMap((item) => {
      const directive = projection.directives[item.directiveId ?? ''];
      if (!directive) return [];
      if (directive.status === 'rejected') return [];
      const delivery = deliveryState(projection, directive);
      const state = delivery === 'ended' ? 'notDelivered' : delivery;
      return [
        {
          adviceId: item.adviceId,
          observerExecutionId: item.observerExecutionId,
          targetExecutionId: item.targetExecutionId,
          severity: item.severity,
          text: directive.text,
          ...(item.criterion ? { criterion: item.criterion } : {}),
          seq: item.acceptedSeq,
          state,
        },
      ];
    });
}

/**
 * The run's advice no target read: kept because its target had ended, or a concern or blocker
 * its target ended before reading (core `unreadAdvice`, the same list Needs you holds).
 */
export function unreadAdviceOf(projection: RunProjection): AdviceEntry[] {
  return unreadAdvice(projection).map((item) => {
    const recorded = projection.advice?.[item.adviceId];
    return {
      adviceId: item.adviceId,
      observerExecutionId: item.observerExecutionId,
      targetExecutionId: item.targetExecutionId,
      severity: item.severity,
      text: item.text,
      ...(recorded?.criterion ? { criterion: recorded.criterion } : {}),
      seq: recorded?.acceptedSeq ?? 0,
    };
  });
}

/** An advice's first line that has text: a model's reply may open with blank lines. */
export function firstLine(text: string): string {
  return (
    text
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? ''
  );
}

const RANK: Record<string, number> = { nit: 0, concern: 1, blocker: 2 };

/** The most serious of several advice, which names them together. */
export function gravest(items: readonly Pick<AdviceEntry, 'severity'>[]): AdviceSeverity | null {
  return items.reduce<AdviceSeverity | null>(
    (worst, item) =>
      worst === null || (RANK[item.severity] ?? -1) > (RANK[worst] ?? -1) ? item.severity : worst,
    null,
  );
}
