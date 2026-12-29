import {
  type AttemptGroup,
  type AttemptGroupMember,
  TERMINAL_WORK_PHASES,
} from '@corral/contracts';
import { focusRingOutside } from '@corral/react/components';
import { Link } from '@tanstack/react-router';
import { Fragment } from 'react';
import { useTranslations } from 'use-intl';

export function updatingAttempts(group: AttemptGroup | null | undefined) {
  return !!group?.members.some((item) => item.phase && !TERMINAL_WORK_PHASES.has(item.phase));
}

export function latestAttempts(group: AttemptGroup): AttemptGroup {
  if (group.relation === 'sequence') return group;
  return {
    ...group,
    members: group.members.map((item) => ({ ...item, runId: item.roundIds?.at(-1) ?? item.runId })),
  };
}

export function AttemptRounds({ member }: { member: AttemptGroupMember }) {
  const t = useTranslations('Attempts');
  const { roundIds, sessionId } = member;
  if (!sessionId || !roundIds || roundIds.length < 2) return null;
  return (
    <nav
      data-testid="run-chain"
      aria-label={t('origin.request_round')}
      className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-caption tabular-nums"
    >
      {roundIds.map((runId, index) => {
        const before = roundIds[index - 1];
        return (
          <Fragment key={runId}>
            {before ? (
              <Link
                to="/sessions/$sessionId/review"
                params={{ sessionId }}
                search={{ scope: 'runs', runId: before, otherRunId: runId }}
                aria-label={t('between', { from: index, to: index + 1 })}
                className={`rounded-sm text-muted-foreground hover:text-foreground ${focusRingOutside}`}
              >
                →
              </Link>
            ) : null}
            <Link
              to="/sessions/$sessionId"
              params={{ sessionId }}
              search={{ panel: 'run', run: runId, trace: true }}
              className={`rounded-sm underline underline-offset-2 ${focusRingOutside}`}
              aria-label={t('round', { index: index + 1 })}
            >
              {index ? index + 1 : t('round', { index: 1 })}
            </Link>
          </Fragment>
        );
      })}
    </nav>
  );
}
