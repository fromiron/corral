import type { RunProjection } from '@corral/core';
import { executionViewPresence, runDelegations } from '@corral/react';
import { cn, focusRing, fontWeights, Tooltip } from '@corral/react/components';
import { Link } from '@tanstack/react-router';
import { useTranslations } from 'use-intl';
import { PresenceMark } from './PresenceMark.tsx';

const SHOWN = 5;
const LINE = 'flex h-6 max-w-full min-w-0 items-center gap-1.5 rounded-sm text-caption';

export function DelegationLines({
  projection,
  runId,
  sessionId,
  label,
}: {
  projection: RunProjection;
  runId: string;
  sessionId: string;
  label: (nodeId: string) => string;
}) {
  const t = useTranslations('Turn');
  const tp = useTranslations('Presence');
  const delegations = runDelegations(projection);
  if (!delegations.length) return null;
  const leadTask = projection.executions[projection.executionOrder[0] ?? '']?.taskId;
  const shown = delegations.slice(0, SHOWN);
  const rest = delegations.length - shown.length;
  return (
    <ul className="flex min-w-0 flex-col">
      {shown.map((delegation) => {
        const execution = projection.executions[delegation.executionId];
        const presence = execution ? executionViewPresence(execution) : null;
        const state = presence
          ? [tp(presence.labelKey), presence.detailKey ? tp(presence.detailKey) : null]
              .filter(Boolean)
              .join(' · ')
          : '';
        const giver = label(delegation.giverNodeId);
        const receiver = label(delegation.nodeId);
        const passedOn = projection.executions[delegation.giverExecutionId]?.taskId !== leadTask;
        const head = passedOn ? `${giver} → ${receiver}` : receiver;
        const name = [
          delegation.label ? `${head}: ${delegation.label}` : head,
          passedOn ? null : t('delegatedBy', { giver }),
          state,
        ]
          .filter(Boolean)
          .join(' · ');
        return (
          <li
            key={delegation.taskId}
            data-chat-part={`delegation:${delegation.taskId}`}
            className="flex min-w-0"
          >
            <Tooltip content={state} side="right">
              <Link
                to="/sessions/$sessionId"
                params={{ sessionId }}
                search={{
                  panel: 'run' as const,
                  run: runId,
                  view: 'run',
                  execution: delegation.executionId,
                }}
                aria-label={name}
                className={cn(LINE, 'group', focusRing)}
              >
                <PresenceMark presence={presence} named={false} />
                <span
                  className="max-w-1/2 shrink-0 truncate text-foreground"
                  style={{ fontVariationSettings: fontWeights.semibold }}
                >
                  {head}
                </span>
                {delegation.label ? ' ' : null}
                {delegation.label ? (
                  <span
                    dir="auto"
                    className="min-w-0 truncate text-muted-foreground group-hover:text-foreground"
                  >
                    {delegation.label}
                  </span>
                ) : null}
              </Link>
            </Tooltip>
          </li>
        );
      })}
      {rest > 0 ? (
        <li data-chat-part="delegation-more" className="flex min-w-0">
          <Link
            to="/sessions/$sessionId"
            params={{ sessionId }}
            search={{ panel: 'run' as const, run: runId, view: 'run' }}
            className={cn(LINE, 'text-muted-foreground hover:text-foreground', focusRing)}
          >
            <PresenceMark presence={null} />
            {t('delegationsMore', { count: rest })}
          </Link>
        </li>
      ) : null}
    </ul>
  );
}
