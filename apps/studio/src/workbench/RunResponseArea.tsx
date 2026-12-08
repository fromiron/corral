import { pendingInteractions } from '@corral/core';
import { type RunSessionStore, restartableTasks } from '@corral/react';
import {
  ApprovalPanel,
  Button,
  CommandReceipts,
  ContinueDecisions,
  isContinueDecision,
  RequestAreaContext,
  RequestRunContext,
  RestartCancelledTasks,
  SecretRequestCard,
} from '@corral/react/components';
import { type ReactNode, type Ref, useContext } from 'react';
import { useTranslations } from 'use-intl';
import { useStore } from 'zustand';
import { useJoinBranches, useMergeInGit } from './mergeInGit.ts';

/**
 * A run's one response area: its approvals, questions, extension requests and continue-or-stop
 * decisions, answered through the run store's command, receipt and revision path. The Run page,
 * Needs you and a conversation's needed-now tray all render it under their own frame, so it adds
 * no visible heading of its own.
 * `receipts` adds the run's open receipts and lost-response retry where no run header shows them.
 * `action` is a control of the host's frame (the Run page's close): it sits at the end of the
 * area's first row, so it never takes a row of its own.
 * `onRespond` makes the area read-only: another place on the same screen answers the run (a
 * session's run record, whose conversation holds the response place), and "Respond" goes there.
 */
export function RunResponseArea({
  session,
  onOpenArtifact,
  focusRef,
  receipts = false,
  action,
  policySettingsAction,
  onRespond,
  sessionId,
  secretsShown = true,
  onStopRun,
}: {
  session: RunSessionStore;
  onOpenArtifact: (artifactVersionId: string) => void;
  /** The focus target for "respond" and for notification clicks. */
  focusRef?: Ref<HTMLDivElement>;
  receipts?: boolean;
  action?: ReactNode;
  /** A way out of a tool card to the rules of later runs; navigation only. */
  policySettingsAction?: ReactNode;
  onRespond?: () => void;
  sessionId?: string | null;
  secretsShown?: boolean;
  onStopRun?: (() => void) | undefined;
}) {
  const tp = useTranslations('Presence');
  const m = useTranslations('RunMonitor');
  const runId = useStore(session, (s) => s.projection?.runId);
  // Where several runs' areas stand together (the tray), each is named by its run.
  const run = useContext(RequestRunContext);
  const waiting = useStore(
    session,
    (s) =>
      pendingInteractions(s.events, s.projection).length + restartableTasks(s.projection).length,
  );
  const onMergeInGit = useMergeInGit(runId, sessionId);
  const joinWaiting = useStore(session, (s) =>
    Object.values(s.projection?.approvals ?? {}).some(
      (approval) => approval.status === 'pending' && approval.joinWorktrees,
    ),
  );
  const joinBranches = useJoinBranches(joinWaiting ? runId : undefined);
  return (
    <section
      data-testid="run-needs-you"
      aria-label={run ? m('runWaiting', { run: run.name }) : tp('state.awaiting_user')}
    >
      <RequestAreaContext.Provider value={true}>
        <div ref={focusRef} data-run-response={runId} tabIndex={-1} className="outline-none">
          <ApprovalPanel
            session={session}
            showPlan={false}
            headed={false}
            onOpenArtifact={onOpenArtifact}
            readOnly={Boolean(onRespond)}
            {...(onRespond ? {} : { skip: isContinueDecision })}
            {...(action ? { action } : {})}
            {...(policySettingsAction && !onRespond ? { policySettingsAction } : {})}
            {...(onMergeInGit ? { onMergeInGit, joinBranches } : {})}
          />
          {secretsShown ? (
            <SecretRequestCard session={session} readOnly={Boolean(onRespond)} />
          ) : null}
          {onRespond ? (
            waiting > 0 ? (
              <div className="mt-2 flex justify-end">
                <Button variant="primary" data-testid="respond-in-conversation" onClick={onRespond}>
                  {m('respond', { count: waiting })}
                </Button>
              </div>
            ) : null
          ) : (
            <>
              <ContinueDecisions session={session} />
              <RestartCancelledTasks session={session} onStopRun={onStopRun} />
            </>
          )}
          {receipts && runId ? (
            <CommandReceipts session={session} target={`run:${runId}`} openOnly />
          ) : null}
        </div>
      </RequestAreaContext.Provider>
    </section>
  );
}
