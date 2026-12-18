import type { MeetingHandoffReceipt, ReviewSubmission } from '@corral/contracts';
import {
  CriteriaBoard,
  criteriaBoard,
  type RunSessionStore,
  useAgentName,
  useRunDisplay,
} from '@corral/react';
import { AccordionContent, AccordionItem, AccordionTrigger } from '@corral/react/components';
import { Link } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useStore } from 'zustand';
import { useServices } from '../services.tsx';

export function RunCriteria({
  session,
  review,
  earlierReviews,
  sessionId,
  onOpenArtifact,
  onOpenExecution,
}: {
  session: RunSessionStore;
  review?: ReviewSubmission | undefined;
  earlierReviews?: number | undefined;
  sessionId: string | null | undefined;
  onOpenArtifact: (artifactVersionId: string) => void;
  onOpenExecution: (executionId: string) => void;
}) {
  const t = useTranslations('Criteria');
  const { meetingHandoffs } = useServices();
  const projection = useRunDisplay(session, (s) => s.projection);
  const snapshot = useStore(session, (s) => s.snapshot);
  const runId = projection?.runId;
  const nameOf = useAgentName(snapshot);
  const [found, setFound] = useState<{
    runId: string;
    receipt: MeetingHandoffReceipt;
  } | null>(null);
  useEffect(() => {
    if (!meetingHandoffs || !sessionId || !runId) return;
    let live = true;
    meetingHandoffs.list(sessionId).then(
      ({ handoffs }) => {
        const receipt = handoffs.find(
          (item) => item.runId === runId && item.targetSessionId === sessionId,
        );
        if (live && receipt) setFound({ runId, receipt });
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [meetingHandoffs, sessionId, runId]);
  const board = criteriaBoard(
    projection,
    snapshot,
    found && found.runId === runId ? found.receipt : null,
    review,
    earlierReviews,
  );
  if (!board) return null;
  const flagged = board.lines.filter((line) => line.issues.length > 0).length;
  const from = board.decision;
  return (
    <AccordionItem value="criteria" data-testid="run-criteria">
      <AccordionTrigger>
        {flagged
          ? t('triggerFlagged', { count: board.lines.length, flagged })
          : t('trigger', { count: board.lines.length })}
      </AccordionTrigger>
      <AccordionContent>
        <CriteriaBoard
          board={board}
          onOpenReview={onOpenArtifact}
          onOpenAdvice={onOpenExecution}
          adviser={(executionId) => {
            const observer = projection?.executions[executionId];
            return observer ? nameOf(observer.purpose, observer.name) : executionId;
          }}
          decision={(label) =>
            from ? (
              <Link
                to="/sessions/$sessionId"
                params={{ sessionId: from.sourceSessionId }}
                className="underline"
              >
                {label}
              </Link>
            ) : (
              label
            )
          }
        />
      </AccordionContent>
    </AccordionItem>
  );
}
