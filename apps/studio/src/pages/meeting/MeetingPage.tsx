import { type MeetingAnswerReference, type MeetingView, SECRETARY_ID } from '@corral/contracts';
import type { MeetingResult, WorkSession } from '@corral/core';
import {
  Button,
  cn,
  Dialog,
  DialogContent,
  DialogTitle,
  fontWeights,
} from '@corral/react/components';
import { useSearch } from '@tanstack/react-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import { ArchivedSessionNotice } from '../../workbench/ArchivedSessionNotice.tsx';
import { sessionRunMode } from '../../workbench/autoChoice.ts';
import { ChatView } from '../../workbench/ChatView.tsx';
import { MeetingContinue } from '../../workbench/MeetingContinue.tsx';
import { MeetingHandoffLinks } from '../../workbench/MeetingHandoff.tsx';
import {
  MeetingRecordsDrawer,
  MeetingRecordsPanel,
  useNarrowScreen,
} from '../../workbench/MeetingRecords.tsx';
import {
  answerOrder,
  continuedOrder,
  roundOrder,
  startedAnswer,
  stopLines,
} from '../../workbench/meetingTimeline.ts';
import { reveal } from '../../workbench/reviewNavigation.ts';
import { Composer } from '../../workbench/session/Composer.tsx';
import { nameOf } from '../../workbench/session/composer/meeting.tsx';
import { OriginalDocumentTab } from '../../workbench/session/OriginalDocumentTab.tsx';
import { carryAnswerToDraft } from '../../workbench/sessionDraft.ts';
import { useFolderAccess } from '../../workbench/WorkFolderNotice.tsx';
import { useRemembered } from '../Workbench.tsx';
import { AnswerCard } from './AnswerCard.tsx';
import { BoardPulse } from './board/BoardPulse.tsx';
import { cardForLink } from './board/boardModel.ts';
import { DecisionGate } from './board/DecisionGate.tsx';
import { type BoardFocus, MeetingBoard } from './board/MeetingBoard.tsx';
import { useBoardCommand } from './board/useBoardCommand.ts';
import { MeetingActions } from './MeetingActions.tsx';
import { MeetingMessage } from './MeetingMessage.tsx';

const lastContinue = (view: MeetingView) =>
  view.rounds.findLast((round) => round.continued)?.commandId;

const UNSETTLED = new Set(['waiting', 'running']);
const sealed = (round: MeetingView['rounds'][number]) =>
  Boolean(round.blind) && round.answers.some((answer) => UNSETTLED.has(answer.status));

export function MeetingPage({ session }: { session: WorkSession }) {
  const services = useServices();
  const { meetings } = services;
  const t = useTranslations('Meetings');
  const [view, setView] = useState<MeetingView | null>(null);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const refreshId = useRef(0);
  const sessionId = session.sessionId;
  const [sent, setSent] = useState(0);
  const narrow = useNarrowScreen();
  const [panelOpen, rememberPanel] = useRemembered<boolean>(
    `corral:meeting-records:v1:${sessionId}`,
    false,
  );
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [widened, setWidened] = useState(false);
  const search = useSearch({ strict: false }) as { card?: string; item?: string };
  const link = search.card ?? search.item ?? null;
  const [linkSeen, setLinkSeen] = useState<string | null>(null);
  const [linkOpen, setLinkOpen] = useState(false);
  const [seenCards, rememberSeenCards] = useRemembered<number>(
    `corral:meeting-board-seen:v1:${sessionId}`,
    0,
  );
  const [freshFrom, setFreshFrom] = useState(seenCards);
  const [pulseFocus, setPulseFocus] = useState<BoardFocus | null>(null);
  if (link && link !== linkSeen) {
    setLinkSeen(link);
    setPulseFocus(null);
    if (narrow) setDrawerOpen(true);
    else setLinkOpen(true);
  }
  const recordsOpen = narrow ? drawerOpen : panelOpen === true || linkOpen;
  // Once opened, the side panel stays mounted while closed so a decision draft survives.
  const [panelKept, setPanelKept] = useState(false);
  if (!narrow && recordsOpen && !panelKept) setPanelKept(true);
  const recordsHeading = useRef<HTMLHeadingElement>(null);
  const recordsToggle = useRef<HTMLButtonElement>(null);
  const focusRecords = useRef(false);
  const showRecords = (open: boolean) => {
    if (open) setFreshFrom(seenCards);
    else {
      setWidened(false);
      setLinkOpen(false);
    }
    rememberSeenCards(view?.board?.cards.length ?? seenCards);
    if (narrow) setDrawerOpen(open);
    else rememberPanel(open);
  };
  const openRecords = () => {
    if (recordsOpen && !narrow) {
      recordsHeading.current?.focus();
      return;
    }
    focusRecords.current = true;
    showRecords(true);
  };
  useEffect(() => {
    if (!recordsOpen || !focusRecords.current) return;
    focusRecords.current = false;
    if (!narrow) recordsHeading.current?.focus();
  }, [recordsOpen, narrow]);
  const refresh = useCallback(async () => {
    const requestId = ++refreshId.current;
    try {
      const next = await meetings.view(sessionId);
      if (requestId !== refreshId.current) return;
      setView(next);
      setLoadError(next ? '' : t('loadFailed'));
    } catch (failure) {
      if (requestId !== refreshId.current) return;
      setLoadError(failure instanceof Error ? failure.message : t('loadFailed'));
    }
  }, [meetings, sessionId, t]);
  useEffect(() => {
    void refresh();
    return () => {
      refreshId.current += 1;
    };
  }, [refresh]);
  const busy = Boolean(
    view?.rounds.some((round) => round.active) || view?.queued || view?.liveNotes?.readingRoundId,
  );
  const pinCommand = useBoardCommand(sessionId, view?.revision ?? 1, refresh);
  const folder = useFolderAccess(sessionId, session.projectId, '');
  const [openFile, setOpenFile] = useState<string | null>(null);
  const showAnswer = (ref: MeetingAnswerReference) => {
    if (narrow) {
      setDrawerOpen(false);
      rememberSeenCards(view?.board?.cards.length ?? seenCards);
    }
    setWidened(false);
    requestAnimationFrame(() => {
      const answer = document.querySelector<HTMLElement>(
        `[data-meeting-answer="${CSS.escape(`${ref.roundId}:${ref.participantId}`)}"]`,
      );
      reveal(answer);
      answer?.focus({ preventScroll: true });
    });
  };
  const pinPassage = async (source: MeetingAnswerReference, text: string) => {
    const pinned = await pinCommand.send({ kind: 'pin_passage', source, text });
    if (pinned) openRecords();
    return pinned;
  };
  useEffect(() => {
    if (!busy) return;
    let mounted = true;
    let timer = window.setTimeout(poll, 1000);
    async function poll() {
      await refresh();
      if (mounted) timer = window.setTimeout(poll, 1000);
    }
    return () => {
      mounted = false;
      window.clearTimeout(timer);
    };
  }, [busy, refresh]);
  const act = async (work: () => Promise<MeetingResult>) => {
    try {
      const result = await work();
      if (!result.ok) setError(result.message);
      else setError('');
      return result;
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      return null;
    } finally {
      await refresh();
    }
  };
  if (!view)
    return (
      <div role={loadError ? 'alert' : 'status'} className="flex flex-col gap-2 p-4 text-body">
        <p>{loadError || '…'}</p>
        {loadError ? (
          <Button variant="tertiary" onClick={() => void refresh()}>
            {t('retry')}
          </Button>
        ) : null}
      </div>
    );
  const mode = sessionRunMode(services.mode, services.live);
  const active = view.rounds.find((round) => round.active);
  const recordsWide = !narrow && recordsOpen && widened;
  const linkFocus: BoardFocus | null = link
    ? { key: `link:${link}`, card: cardForLink(view, link), lane: null, emphasis: true }
    : null;
  const records = (
    <div className="flex min-w-0 flex-col gap-4">
      <DecisionGate session={session} view={view} onChange={refresh} />
      <MeetingBoard
        view={view}
        mode={mode}
        arrangement={recordsWide ? 'lanes' : 'tabs'}
        focus={pulseFocus ?? linkFocus}
        seen={freshFrom}
        onChanged={refresh}
        onShowAnswer={showAnswer}
      />
      <MeetingHandoffLinks sessionId={sessionId} meeting={view} onRediscuss={refresh} />
    </div>
  );
  return (
    <>
      <MeetingActions
        session={session}
        recordsOpen={recordsOpen}
        recordsToggle={recordsToggle}
        onToggleRecords={() => showRecords(!recordsOpen)}
      />
      <div className="flex h-full min-h-0 min-w-0 flex-1">
        <div
          className={cn('flex min-h-0 min-w-0 flex-col', recordsWide ? 'w-88 shrink-0' : 'flex-1')}
        >
          <ChatView
            centerEmpty
            expandedHeader={recordsWide}
            sessionId={sessionId}
            sent={sent}
            header={<ArchivedSessionNotice session={session} />}
            items={[
              ...view.rounds.flatMap((round, index) => [
                ...(round.continued
                  ? [
                      {
                        id: `${round.roundId}:continued`,
                        order: continuedOrder(round, index),
                        content: (
                          <p role="status" className="mb-5 text-caption text-muted-foreground">
                            {t('continued')}
                          </p>
                        ),
                      },
                    ]
                  : []),
                ...(round.message === null
                  ? []
                  : [
                      {
                        id: `${round.roundId}:message`,
                        order: roundOrder(round, index),
                        content: (
                          <MeetingMessage
                            sessionId={sessionId}
                            round={round}
                            config={view.config}
                          />
                        ),
                      },
                    ]),
                ...round.answers.flatMap((answer, n) =>
                  !startedAnswer(answer) || sealed(round)
                    ? []
                    : [
                        {
                          id: `${round.roundId}:${answer.participantId}`,
                          order: answerOrder(round, index, answer, n),
                          content: (
                            <AnswerCard
                              answer={answer}
                              stopped={round.stoppedAt !== null}
                              name={nameOf(view.config, answer.participantId, t('secretary'))}
                              anchor={`${round.roundId}:${answer.participantId}`}
                              blind={Boolean(round.blind)}
                              onOpenFile={
                                folder.access === 'direct' || folder.access === 'copy'
                                  ? setOpenFile
                                  : undefined
                              }
                              onPin={
                                answer.participantId !== SECRETARY_ID && pinCommand.available
                                  ? (text) =>
                                      pinPassage(
                                        {
                                          roundId: round.roundId,
                                          participantId: answer.participantId,
                                        },
                                        text,
                                      )
                                  : undefined
                              }
                              onOpenMinutes={
                                answer.participantId === SECRETARY_ID &&
                                view.minutes?.some(
                                  (minutes) =>
                                    minutes.roundId === round.roundId && minutes.document,
                                )
                                  ? openRecords
                                  : undefined
                              }
                            />
                          ),
                        },
                      ],
                ),
              ]),
              ...stopLines(view).map((stop) => ({
                id: `${stop.roundId}:stopped`,
                order: stop.order,
                content: (
                  <p role="status" className="mb-5 text-caption text-muted-foreground">
                    {t('roundStopped')}
                  </p>
                ),
              })),
            ].sort((a, b) => a.order - b.order)}
            tray={
              <>
                {view.hold ? (
                  <div data-pending-tray className="pb-4">
                    <MeetingContinue
                      // A hold is where the chain stopped and the continue before it: held again
                      // at the same place after a continue, it is a new card with a new command.
                      key={`${view.hold.after}/${lastContinue(view) ?? ''}`}
                      hold={view.hold}
                      continueChain={(commandId) =>
                        meetings.continueChain(sessionId, { commandId })
                      }
                      onSettled={refresh}
                    />
                  </div>
                ) : null}
                {recordsOpen ? null : (
                  <BoardPulse
                    view={view}
                    seen={seenCards}
                    onOpen={(target) => {
                      setPulseFocus({ key: `pulse:${Date.now()}`, ...target });
                      if (target.card) showRecords(true);
                      else openRecords();
                    }}
                  />
                )}
              </>
            }
            composer={
              <Composer
                key={sessionId}
                meeting={{
                  projectId: session.projectId,
                  view,
                  mode,
                  error: error || loadError || pinCommand.error,
                  onStop: active
                    ? () => act(() => meetings.stop(sessionId, active.roundId))
                    : undefined,
                  onSent: () => setSent((count) => count + 1),
                  send: (request) => act(() => meetings.send(sessionId, request)),
                  sendQueued: () => act(() => meetings.sendQueued(sessionId)),
                  dropQueued: () => act(() => meetings.dropQueued(sessionId)),
                  editQueued: (message) => act(() => meetings.editQueued(sessionId, message)),
                }}
              />
            }
          >
            {view.rounds.length === 0 ? (
              <h3
                className="py-5 text-center text-title"
                style={{ fontVariationSettings: fontWeights.semibold }}
              >
                {t('empty')}
              </h3>
            ) : null}
          </ChatView>
        </div>
        {narrow ? null : panelKept ? (
          <MeetingRecordsPanel
            open={recordsOpen}
            widened={widened}
            onWiden={setWidened}
            onClose={() => {
              showRecords(false);
              recordsToggle.current?.focus();
            }}
            headingRef={recordsHeading}
          >
            {records}
          </MeetingRecordsPanel>
        ) : null}
      </div>
      {narrow ? (
        <MeetingRecordsDrawer
          open={drawerOpen}
          onClose={() => showRecords(false)}
          headingRef={recordsHeading}
        >
          {records}
        </MeetingRecordsDrawer>
      ) : null}
      <Dialog
        open={openFile !== null}
        onOpenChange={(open) => {
          if (!open) setOpenFile(null);
        }}
      >
        <DialogContent size="xl" className="flex h-[80vh] flex-col gap-0 overflow-hidden p-0">
          <DialogTitle className="sr-only">{openFile}</DialogTitle>
          {openFile ? (
            <OriginalDocumentTab
              projectId={session.projectId}
              sessionId={sessionId}
              path={openFile}
              noCopy={folder.access === 'direct'}
              onReference={(reference) => {
                carryAnswerToDraft(
                  sessionId,
                  `${reference.path}:${reference.start}-${reference.end}`,
                );
                setOpenFile(null);
              }}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
