import type { ConversationBranchDraft } from '@corral/contracts';
import { TERMINAL_RUN_STATUSES } from '@corral/contracts';
import { queuedEntriesInStartOrder, type RunSummary, type WorkSession } from '@corral/core';
import { type AnswerAsRequest, Button, cn, fontWeights, useSize } from '@corral/react/components';
import { ArrowLeft } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useBinding } from '../../pages/FilesViews.tsx';
import { sessionRoute } from '../../router.tsx';
import { useServices } from '../../services.tsx';
import { BranchDraftOrigin, BranchHistoryTurn } from '../BranchDraftHistory.tsx';
import { ChatView } from '../ChatView.tsx';
import { branchRow, outlineItems } from '../conversationOutline.ts';
import { DelegationConversation } from '../DelegationLines.tsx';
import { forgetDelegationReturn, readDelegationReturn } from '../delegationReturn.ts';
import type { FileReference } from '../FilePanel.tsx';
import { GoalHead } from '../GoalHead.tsx';
import { IMPORTED_HISTORY_ROW, ImportedHistory } from '../ImportedHistory.tsx';
import { MeetingHandoffLinks } from '../MeetingHandoff.tsx';
import type { SeenMemory } from '../panel/memory.ts';
import type { SessionPanel } from '../panels/registry.ts';
import type { SessionSearch } from '../panels/routes.ts';
import { READING_TOP_PAD } from '../ported/readingLanding.ts';
import { ReplySelection, runRow } from '../ReplySelection.tsx';
import { useFolderAccess } from '../WorkFolderNotice.tsx';
import { AttemptGroupRow, sentFrom, useAttemptGroups } from './AttemptGroups.tsx';
import { Composer } from './Composer.tsx';
import { ConversationFind } from './ConversationFind.tsx';
import { unseenAnswerRun } from './entryLanding.ts';
import { inConversation, placeEntries, type SteerRecord } from './entryMeta.ts';
import { OutgoingBubble, useOutgoingMessage } from './OutgoingMessage.tsx';
import { PendingTray } from './PendingTray.tsx';
import { useRunRecords } from './runRecords.ts';
import { EntryCard, RunCard } from './SessionEntries.tsx';
import {
  pendingWork,
  type ResultActions,
  useWorkResponse,
  WorkResponseContext,
} from './WorkResponse.tsx';

const NO_READS = { read: 0, started: () => 0 };

/**
 * The runs requests name that the run list does not list yet. A request's entry can come before
 * the list lists its run; the run is on its way until two session reads asked after the request
 * was first drawn so come back without it (each read lists the runs first), and the conversation
 * keeps its row's place meanwhile. A run still missing then is not coming.
 */
function useArrivingRuns(
  entries: WorkSession['entries'],
  runs: RunSummary[],
  reads: { read: number; started: () => number },
): ReadonlySet<string> {
  // The reads asked when each missing run was first drawn. Set once per run, so drawing again
  // (or twice, as StrictMode does) keeps it.
  const seen = useRef(new Map<string, number>());
  const listed = new Set(runs.map((run) => run.runId));
  const arriving = new Set<string>();
  for (const entry of entries) {
    if (!entry.runId || entry.intent === 'steer' || listed.has(entry.runId)) continue;
    let asked = seen.current.get(entry.runId);
    if (asked === undefined) {
      asked = reads.started();
      seen.current.set(entry.runId, asked);
    }
    if (reads.read - asked < 2) arriving.add(entry.runId);
  }
  return arriving;
}

/** The conversation: what was asked, the runs it started, decisions waiting, and the input box. */
export function WorkTab({
  branch,
  session,
  runs,
  active,
  liveRunId,
  canOpenDelegation = false,
  conversationInoperable = false,
  onChange,
  sessionReads = NO_READS,
  aside,
  runsListed = true,
  reference,
  onReferenceUsed,
  onPanel,
  onPlace,
  seenAtEntry,
}: {
  aside?: ReactNode;
  branch?: ConversationBranchDraft | null | undefined;
  session: WorkSession;
  seenAtEntry?: SeenMemory | null;
  runs: RunSummary[];
  active: RunSummary | null;
  /** The run the conversation presents while it goes: the conversation follows it. */
  liveRunId: string | null;
  canOpenDelegation?: boolean;
  /** The panel is maximized or a drawer: the conversation takes no input (session-panel.md). */
  conversationInoperable?: boolean;
  onChange: () => void;
  /** The session reads: the number of the latest one back, and of the latest one asked for. */
  sessionReads?: { read: number; started: () => number };
  /** Whether the run list has been read since the page opened. */
  runsListed?: boolean;
  reference: FileReference | null;
  onReferenceUsed: () => void;
  onPanel: (panel: SessionPanel, run?: Partial<SessionSearch>) => void;
  /**
   * Moves the conversation to an item (its `message`), loading it when it is outside the window;
   * `undefined` lets the place go. Nothing else on the page changes.
   */
  onPlace?: (message: string | undefined) => void;
}) {
  const t = useTranslations('Sessions');
  const turn = useTranslations('Turn');
  const tRefusal = useTranslations('Refusal');
  const answers = useRef<AnswerAsRequest>(null);
  const resultRef = useRef<ResultActions>(null);
  const { runFor, sessionFor, retainRun, workspaces, workspaceId } = useServices();
  const { binding } = useBinding(session.projectId);
  const liveSession = liveRunId ? runFor(liveRunId) : sessionFor(session.sessionId);
  const currentSearch = sessionRoute.useSearch();
  const [departure, setDeparture] = useState(() => readDelegationReturn(session.sessionId));
  const [returnAddress, setReturnAddress] = useState(() =>
    departure && departure.message === currentSearch.message
      ? { message: departure.message }
      : undefined,
  );
  const atReturnAddress =
    returnAddress !== undefined && returnAddress.message === currentSearch.message;
  const capturedReturn = atReturnAddress ? departure : undefined;
  const linkedMessage = atReturnAddress ? undefined : currentSearch.message;
  if (returnAddress && !atReturnAddress) setReturnAddress(undefined);
  const [placedReturn, setPlacedReturn] = useState<string>();
  const addressedReturn =
    currentSearch.delegationRun && currentSearch.delegationTask
      ? { runId: currentSearch.delegationRun, taskId: currentSearch.delegationTask }
      : undefined;
  const returnKey = addressedReturn && `${addressedReturn.runId}/${addressedReturn.taskId}`;
  const returning = linkedMessage
    ? undefined
    : ((returnKey === placedReturn ? undefined : addressedReturn) ?? capturedReturn);
  const origin = session.delegationOrigin;
  const parentId = session.parentSessionId;
  const parentReturn = parentId ? readDelegationReturn(parentId) : undefined;
  const parentMessage =
    parentReturn &&
    origin?.sourceRunId === parentReturn.runId &&
    origin.sourceTaskId === parentReturn.taskId
      ? parentReturn.message
      : undefined;
  useEffect(() => {
    if (!liveRunId) return;
    const release = retainRun(liveRunId);
    void liveSession.getState().open(liveRunId);
    return release;
  }, [liveSession, liveRunId, retainRun]);
  const anchors = session.entries.filter(
    (entry) => entry.intent !== 'steer' && inConversation(entry) && entry.runId,
  );
  const named = new Map(anchors.map((entry) => [entry.runId, entry.entryId]));
  const anchorByRequest = new Map(
    runs
      .filter((run) => run.round === 1 && named.has(run.runId))
      .map((run) => [run.requestId, named.get(run.runId)!]),
  );
  const loose = runs.filter((run) => !named.has(run.runId));
  const followUps = new Map<string, RunSummary[]>();
  const unplaced = loose.filter((run) => {
    const anchor = run.round > 1 && anchorByRequest.get(run.requestId);
    if (!anchor) return true;
    const list = followUps.get(anchor) ?? [];
    list.push(run);
    followUps.set(anchor, list);
    return false;
  });
  for (const rounds of followUps.values()) rounds.sort((a, b) => a.round - b.round);
  // In the order they start: carried requests first (features/composer-flow.md).
  const queued = queuedEntriesInStartOrder(session);
  const arriving = useArrivingRuns(session.entries, runs, sessionReads);
  const artifactMetadataVersion = runs.findLast((run) => run.status === 'succeeded')?.runId ?? '';
  const td = useTranslations('Desktop');
  const size = useSize();
  const groups = useAttemptGroups(
    session.sessionId,
    `${session.revision}:${runs.map((run) => `${run.runId}:${run.status}`).join(',')}`,
  ).filter((reading) => sentFrom(session.sessionId, reading));
  // Nothing asked and nothing run: the conversation is the kit home composition.
  const { sent, onSent, outgoing, commandId } = useOutgoingMessage(session.sessionId, (id) =>
    session.entries.some((entry) => entry.commandId === id),
  );
  const home =
    !outgoing &&
    !branch &&
    !session.imported &&
    session.entries.length === 0 &&
    loose.length === 0 &&
    groups.length === 0;
  const [goalOpen, setGoalOpen] = useState(false);
  const folder = useFolderAccess(
    session.sessionId,
    session.projectId,
    runs.map((run) => `${run.runId}:${run.status}`).join(','),
  );
  const folderAccess = folder.access;
  const folderAction = folderAccess === 'unlinked' || folderAccess === 'missing';
  const rowOf = (runId: string) => runRow(anchors, loose, runId);
  const openArtifact = (run: string, artifact: string) =>
    onPanel('run', { run, view: 'run', artifact, result: undefined });
  const holder = runs.findLast(pendingWork);
  const work = useWorkResponse({
    run: holder && TERMINAL_RUN_STATUSES.has(holder.status) ? holder : undefined,
    onChange,
    openArtifact,
  });
  const [landing, setLanding] = useState<string | null | undefined>(undefined);
  if (landing === undefined && runsListed && seenAtEntry !== undefined) {
    const runId = unseenAnswerRun(runs, seenAtEntry);
    setLanding(runId ? (rowOf(runId) ?? null) : null);
  }
  // What became of each instruction, from its run's record (features/composer-flow.md). One
  // seen to expire unread asks for the session, which alone says whether it was carried.
  const { records, watched } = useRunRecords(
    session.entries.flatMap((e) => (e.intent === 'steer' && e.runId ? [e.runId] : [])),
    runs,
    { started: sessionReads.started, onWatchedExpiry: onChange },
  );
  const byCommand = new Map<string, Map<string, SteerRecord>>();
  const steerRecord = (entry: (typeof session.entries)[number]): SteerRecord | null | undefined => {
    if (!entry.runId) return undefined;
    const record = records.get(entry.runId);
    if (!record) return undefined;
    if (entry.commandId == null) return null;
    let commands = byCommand.get(entry.runId);
    if (!commands) {
      commands = new Map();
      for (const directive of Object.values(record.projection.directives)) {
        const id = directive.commandId;
        if (id != null && !commands.has(id)) commands.set(id, { ...record, directive });
      }
      byCommand.set(entry.runId, commands);
    }
    return commands.get(entry.commandId) ?? null;
  };
  const placement = placeEntries(session.entries, (entry) => {
    const record = steerRecord(entry);
    return record === undefined ? undefined : (record?.directive ?? null);
  });
  const steerProps = (entry: (typeof session.entries)[number]) => {
    const record = steerRecord(entry);
    const seen = record ? watched.get(record.directive.directiveId) : undefined;
    // Held with what it was until a session read asked after it saw the expiry comes back.
    const held = seen && sessionReads.read <= seen.at ? { heldAs: seen.before } : {};
    return { record, ...held };
  };
  const runItem = (run: RunSummary) => ({
    id: run.runId,
    content: (
      <RunCard
        resultRef={resultRef}
        run={run}
        runs={runs}
        artifactMetadataVersion={artifactMetadataVersion}
        onPanel={onPanel}
      />
    ),
  });
  const entryCard = (entry: (typeof session.entries)[number], runOnly: boolean): ReactNode => {
    const within =
      entry.intent !== 'steer' && entry.runId ? placement.readWithin.get(entry.runId) : undefined;
    return (
      <EntryCard
        key={entry.entryId}
        resultRef={resultRef}
        projectId={session.projectId}
        sessionId={session.sessionId}
        entry={entry}
        alreadyShown={!!commandId && entry.commandId === commandId}
        runs={runs}
        artifactMetadataVersion={artifactMetadataVersion}
        onPanel={onPanel}
        {...(entry.intent === 'steer' ? steerProps(entry) : {})}
        carried={placement.carriedOf.get(entry.entryId)}
        carriedHere={placement.carriesActions.has(entry.entryId)}
        runOnly={runOnly}
        sourceShown={placement.sourced.has(entry.entryId)}
        resendDropped={placement.resendDropped.get(entry.entryId)}
        runsListed={runsListed}
        arriving={Boolean(entry.runId && arriving.has(entry.runId))}
        failedStarts={placement.failedStarts.get(entry.entryId)}
        superseded={placement.superseded.has(entry.entryId)}
        readWithin={within?.map((steer) => ({
          entryId: steer.entryId,
          modelCallId: steerRecord(steer)?.directive.modelCallId ?? null,
          content: entryCard(steer, false),
        }))}
      />
    );
  };
  const groupItem = (reading: (typeof groups)[number]) => ({
    id: `attempts:${reading.group.groupId}`,
    content: <AttemptGroupRow sessionId={session.sessionId} reading={reading} />,
  });
  // A carried request drawn as nothing is reached through the message it came from.
  const messageId = returning
    ? rowOf(returning.runId)
    : ((linkedMessage && placement.emptyFor.get(linkedMessage)) ?? linkedMessage);
  return (
    <>
      {/* The conversation's one selection listener; its toolbar floats over the rows. */}
      {workspaceId ? (
        <ReplySelection
          target={{
            hostId: workspaceId,
            projectId: session.projectId,
            sessionId: session.sessionId,
          }}
          rowOf={rowOf}
        />
      ) : null}
      <DelegationConversation.Provider
        value={{ canOpen: canOpenDelegation, focus: returning, message: currentSearch.message }}
      >
        <WorkResponseContext.Provider value={work}>
          <ChatView
            aside={aside}
            centerEmpty={!branch}
            head={
              session.goal ? (
                <GoalHead
                  sessionId={session.sessionId}
                  goal={session.goal}
                  runStatus={runs.find((run) => run.runId === session.goal?.currentRunId)?.status}
                  revision={session.goalRevision ?? 0}
                  open={goalOpen}
                  onOpenChange={setGoalOpen}
                  onChange={onChange}
                />
              ) : undefined
            }
            key={session.sessionId}
            sessionId={session.sessionId}
            messageId={messageId}
            messagePart={returning ? `delegation:${returning.taskId}` : undefined}
            messageOffset={
              returning &&
              capturedReturn?.runId === returning.runId &&
              capturedReturn.taskId === returning.taskId
                ? capturedReturn.offset
                : linkedMessage
                  ? READING_TOP_PAD
                  : 0
            }
            onMessagePlaced={
              returning || (departure && linkedMessage)
                ? () => {
                    if (departure) {
                      forgetDelegationReturn(session.sessionId, departure);
                      setDeparture(undefined);
                    }
                    if (returning) setPlacedReturn(returnKey);
                  }
                : undefined
            }
            landOn={landing ?? null}
            outline={
              conversationInoperable
                ? undefined
                : outlineItems({
                    turns: branch?.turns ?? [],
                    entries: session.entries,
                    runOnly: placement.runOnly,
                  })
            }
            sent={sent}
            header={
              <>
                {branch ? <BranchDraftOrigin draft={branch} /> : null}
                {origin && parentId ? (
                  <Button
                    variant="ghost"
                    size="compact"
                    className="self-start"
                    render={
                      <Link
                        to="/sessions/$sessionId"
                        params={{ sessionId: parentId }}
                        search={{
                          compose: true,
                          delegationRun: origin.sourceRunId,
                          delegationTask: origin.sourceTaskId,
                          message: parentMessage,
                        }}
                      />
                    }
                  >
                    <ArrowLeft />
                    {turn('returnToDelegation')}
                  </Button>
                ) : null}
                <MeetingHandoffLinks
                  key={`handoffs:${session.sessionId}`}
                  sessionId={session.sessionId}
                />
              </>
            }
            items={[
              ...(branch?.turns.map((turn) => ({
                id: branchRow(turn.runId),
                content: <BranchHistoryTurn sessionId={session.sessionId} turn={turn} />,
              })) ?? []),
              ...(session.imported
                ? [
                    {
                      id: IMPORTED_HISTORY_ROW,
                      content: (
                        <ImportedHistory sessionId={session.sessionId} origin={session.imported} />
                      ),
                    },
                  ]
                : []),
              ...session.entries.filter(inConversation).flatMap((entry, index, entries) => [
                ...groups
                  .filter(
                    ({ group }) =>
                      group.createdAt < entry.createdAt &&
                      group.createdAt >= (entries[index - 1]?.createdAt ?? ''),
                  )
                  .map(groupItem),
                ...(placement.emptyFor.has(entry.entryId)
                  ? []
                  : [
                      {
                        id: entry.entryId,
                        content: entryCard(entry, placement.runOnly.has(entry.entryId)),
                      },
                    ]),
                ...(followUps.get(entry.entryId) ?? []).map(runItem),
              ]),
              ...unplaced.map(runItem),
              ...groups
                .filter(
                  ({ group }) =>
                    group.createdAt >=
                    (session.entries.filter(inConversation).at(-1)?.createdAt ?? ''),
                )
                .map(groupItem),
              ...(outgoing
                ? [
                    {
                      id: `sending:${outgoing.commandId}`,
                      content: <OutgoingBubble sessionId={session.sessionId} message={outgoing} />,
                    },
                  ]
                : []),
            ]}
            tray={
              <PendingTray
                key={session.sessionId}
                sessionId={session.sessionId}
                runs={runs}
                entries={session.entries}
                answerAsRequest={(requestId, text, answerLayout) =>
                  answers.current
                    ? answers.current(requestId, text, answerLayout)
                    : Promise.resolve(tRefusal('other'))
                }
                // A decision's subject opens as a document over the run record, as on the run page.
                onOpenArtifact={openArtifact}
                onViewRun={(run) => onPanel('run', { run })}
                decision={work?.decision}
              />
            }
            composer={
              <Composer
                work={work}
                answerRef={answers}
                resultRef={resultRef}
                {...(branch ? { branchDraft: branch } : {})}
                conversationInoperable={conversationInoperable}
                session={session}
                runs={runs}
                runsListed={runsListed}
                active={active}
                onViewRun={(run, execution) =>
                  onPanel('run', { run, ...(execution ? { execution } : {}) })
                }
                revealRun={(run) => {
                  if (!onPlace) return false;
                  // The conversation's own place for it: the request that started it, else the run.
                  const item = run
                    ? (session.entries.find((entry) => entry.runId === run)?.entryId ??
                      loose.find((summary) => summary.runId === run)?.runId)
                    : undefined;
                  if (run && !item) return false;
                  onPlace(item);
                  return true;
                }}
                queued={queued}
                onChange={onChange}
                onSent={onSent}
                onGoalShown={() => setGoalOpen(true)}
                reference={reference}
                onReferenceUsed={onReferenceUsed}
                folder={folder}
                {...(folderAction
                  ? { onFolderAction: () => onPanel('changes') }
                  : folderAccess === 'unknown' && home && workspaces && binding === null
                    ? { onWorkFolder: () => onPanel('changes') }
                    : {})}
              />
            }
          >
            <section aria-label={t('heading')}>
              {home ? (
                // The kit home composition: a centered title right above the composer.
                <div className="flex flex-col items-center gap-2 text-center">
                  <h2
                    className={cn(size.type.display, 'm-0 text-foreground')}
                    style={{ fontVariationSettings: fontWeights.bold }}
                  >
                    {td('homeTitle')}
                  </h2>
                  {/* The purpose given when the session was made, not an explanation. */}
                  {session.objective ? (
                    <p className="m-0 max-w-md text-body text-muted-foreground">
                      {session.objective}
                    </p>
                  ) : null}
                </div>
              ) : null}
            </section>
          </ChatView>
        </WorkResponseContext.Provider>
      </DelegationConversation.Provider>
      <ConversationFind
        key={session.sessionId}
        session={session}
        loose={loose}
        runOnly={placement.runOnly}
        readWithin={placement.readWithin}
        revision={artifactMetadataVersion}
      />
    </>
  );
}
