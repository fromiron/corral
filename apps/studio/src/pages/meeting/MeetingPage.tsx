import {
  type CompletionRef,
  type MeetingAnswerReference,
  type MeetingAnswerSource,
  type MeetingHandoffReceipt,
  type MeetingView,
  SECRETARY_ID,
} from '@corral/contracts';
import type { MeetingResult, WorkSession } from '@corral/core';
import {
  Button,
  cn,
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
  fontWeights,
  formatClock,
  Tooltip,
} from '@corral/react/components';
import { MessagesSquare, Presentation, Undo2, X } from '@corral/react/icons';
import { useSearch } from '@tanstack/react-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { registeredCommands } from '../../commandRegistry.ts';
import { useServices } from '../../services.tsx';
import { newCommandId } from '../../sessionActions.ts';
import { ArchivedSessionNotice } from '../../workbench/ArchivedSessionNotice.tsx';
import { ChatView, placeChatRow } from '../../workbench/ChatView.tsx';
import { OUTLINE_COMMAND } from '../../workbench/ConversationOutline.tsx';
import type { FileReference } from '../../workbench/FilePanel.tsx';
import { MeetingHandoffLinks, refreshHandoffs } from '../../workbench/MeetingHandoff.tsx';
import { MeetingParticipants } from '../../workbench/MeetingParticipants.tsx';
import {
  activeMeetingRound,
  canReadStage,
  collaborationRounds,
  stageTimes,
} from '../../workbench/meetingActivity.ts';
import { faceIn } from '../../workbench/meetingBots.ts';
import {
  answerOrder,
  limitLines,
  roundOrder,
  startedAnswer,
  stopLines,
} from '../../workbench/meetingTimeline.ts';
import { sessionRunMode } from '../../workbench/modelChoice.ts';
import { openNewMeeting } from '../../workbench/newMeetingRequest.ts';
import { takeMeetingArrival } from '../../workbench/quoteHome.ts';
import { markPassage } from '../../workbench/ReplySelection.tsx';
import { reveal } from '../../workbench/reviewNavigation.ts';
import { Composer } from '../../workbench/session/Composer.tsx';
import { nameOf } from '../../workbench/session/composer/meeting.tsx';
import { OriginalDocumentTab } from '../../workbench/session/OriginalDocumentTab.tsx';
import { useFolderAccess } from '../../workbench/WorkFolderNotice.tsx';
import { useRemembered } from '../Workbench.tsx';
import { AnswerCard } from './AnswerCard.tsx';
import { BlindDeck } from './BlindDeck.tsx';
import {
  boardLanes,
  cardForLink,
  decisionGate,
  decisionTrail,
  type LaneId,
  meetingCandidates,
} from './board/boardModel.ts';
import { DecisionGate } from './board/DecisionGate.tsx';
import { AnchorWidget, type DecisionJump, DecisionStrip } from './board/DecisionRail.tsx';
import { type BoardFocus, MeetingBoard } from './board/MeetingBoard.tsx';
import { RoundNotes } from './board/RoundNotes.tsx';
import { useBoardCommand } from './board/useBoardCommand.ts';
import { CollaborationSources, type Reading } from './CollaborationSources.tsx';
import { MeetingActions } from './MeetingActions.tsx';
import { MeetingMessage } from './MeetingMessage.tsx';
import { meetingOutline, sealed } from './meetingOutline.ts';
import { WaitingStage } from './WaitingStage.tsx';
import { canWiden, widenedMeeting } from './widenMeeting.ts';

type Round = MeetingView['rounds'][number];
type Answer = Round['answers'][number];

const nextFrame = (work: () => void) => requestAnimationFrame(work);

export function MeetingPage({
  session,
  onDisplayedAnswers,
}: {
  session: WorkSession;
  onDisplayedAnswers?: (refs: CompletionRef[]) => void;
}) {
  const services = useServices();
  const { meetings } = services;
  const t = useTranslations('Meetings');
  const common = useTranslations('Common');
  const tb = useTranslations('MeetingBoard');
  const th = useTranslations('MeetingsHandoff');
  const to = useTranslations('Outline');
  const [view, setView] = useState<MeetingView | null>(null);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const refreshId = useRef(0);
  const sessionId = session.sessionId;
  const [sent, setSent] = useState(0);
  const [reading, setReading] = useState<Reading | null>(null);
  const [boardStored, rememberBoard] = useRemembered<boolean>(
    `corral:meeting-records:v1:${sessionId}`,
    false,
  );
  const [beside, rememberBeside] = useRemembered<boolean>('corral:meeting-chat-beside:v1', false);
  const [railFolded, rememberRail] = useRemembered<boolean>('corral:meeting-rail-folded:v1', false);
  const [deferred, rememberDeferred] = useRemembered<string[]>(
    `corral:meeting-deferred:v1:${sessionId}`,
    [],
  );
  const search = useSearch({ strict: false }) as { card?: string; item?: string };
  const link = search.card ?? search.item ?? null;
  const [linkSeen, setLinkSeen] = useState<string | null>(null);
  const [linkOpen, setLinkOpen] = useState(false);
  const [seenCards, rememberSeenCards] = useRemembered<number>(
    `corral:meeting-board-seen:v1:${sessionId}`,
    0,
  );
  const [freshFrom, setFreshFrom] = useState(seenCards);
  const [boardFocus, setBoardFocus] = useState<BoardFocus | null>(null);
  const [dock, setDock] = useState<{ sessionId: string; on: boolean } | null>(null);
  if (link && link !== linkSeen) {
    setLinkSeen(link);
    setBoardFocus(null);
    setLinkOpen(true);
  }
  const board = boardStored === true || linkOpen;
  const [boardKept, setBoardKept] = useState(false);
  if (board && !boardKept) setBoardKept(true);
  const boardHeading = useRef<HTMLHeadingElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const focusCount = useRef(0);
  const asking = useRef<{ key: string; commandId: string } | null>(null);
  const [requestingMinutes, setRequestingMinutes] = useState(false);
  const [handoffFocus, setHandoffFocus] = useState<{ key: string; commandId: string }>();
  const [left, setLeft] = useState(false);
  const [people, setPeople] = useState(false);
  const [handoffs, setHandoffs] = useState<{
    sessionId: string;
    list: MeetingHandoffReceipt[];
    failed: boolean;
  } | null>(null);
  const known = handoffs?.sessionId === sessionId ? handoffs : null;
  const heardHandoffs = (list: MeetingHandoffReceipt[] | null) =>
    setHandoffs((current) => {
      const before = current?.sessionId === sessionId ? current : null;
      const next = { sessionId, list: list ?? before?.list ?? [], failed: list === null };
      return JSON.stringify(next) === JSON.stringify(current) ? current : next;
    });
  const readHandoffs = () => {
    if (!services.meetingHandoffs) return;
    if (boardKept) return refreshHandoffs();
    services.meetingHandoffs.list(sessionId).then(
      (result) => heardHandoffs(result.handoffs),
      () => heardHandoffs(null),
    );
  };
  const showView = (next: 'chat' | 'board') => {
    setLeft(false);
    if (next === 'board' && !board) setFreshFrom(seenCards);
    if (next === 'chat') setLinkOpen(false);
    rememberSeenCards(view?.board?.cards.length ?? seenCards);
    rememberBoard(next === 'board');
  };
  const openBoard = (target: { card: string | null; lane: LaneId | null } | null = null) => {
    focusCount.current += 1;
    setBoardFocus(target ? { key: `open:${focusCount.current}`, ...target } : null);
    showView('board');
    if (!target) nextFrame(() => boardHeading.current?.focus());
  };
  const refresh = useCallback(async () => {
    const requestId = ++refreshId.current;
    try {
      const next = await meetings.view(sessionId);
      if (requestId !== refreshId.current) return;
      setView(next);
      if (next && onDisplayedAnswers) {
        onDisplayedAnswers(
          next.rounds.flatMap<CompletionRef>((round) =>
            round.completion
              ? [round.completion.runId ?? { roundId: round.basedOnRoundId! }]
              : (round.collaboration &&
                    (round.kind !== 'synthesis' || round.completion === null || round.stoppedAt)) ||
                  sealed(round)
                ? []
                : round.answers.flatMap((answer) =>
                    answer.runId && (answer.status === 'answered' || answer.status === 'failed')
                      ? [answer.runId]
                      : [],
                  ),
          ),
        );
      }
      setLoadError(next ? '' : t('loadFailed'));
    } catch (failure) {
      if (requestId !== refreshId.current) return;
      setLoadError(failure instanceof Error ? failure.message : t('loadFailed'));
    }
  }, [meetings, sessionId, t, onDisplayedAnswers]);
  useEffect(() => {
    void refresh();
    return () => {
      refreshId.current += 1;
    };
  }, [refresh]);
  const busy = Boolean(
    view?.rounds.some((round) => round.active) || view?.queued || view?.liveNotes?.readingRoundId,
  );
  const command = useBoardCommand(sessionId, view?.revision ?? 1, refresh);
  const folder = useFolderAccess(sessionId, session.projectId, '');
  const [openFile, setOpenFile] = useState<string | null>(null);
  const [reference, setReference] = useState<FileReference | null>(null);
  const inStage = <T extends HTMLElement>(selector: string) =>
    stage.current?.querySelector<T>(selector) ?? null;
  const bringChat = (rowId: string, selector: string, passage?: string) => {
    if (board) showView('chat');
    nextFrame(() => {
      placeChatRow(sessionId, rowId, 96);
      nextFrame(() => {
        const target = inStage<HTMLElement>(selector);
        reveal(target);
        target?.focus({ preventScroll: true });
        if (target && passage) markPassage(target, passage);
      });
    });
  };
  const readStage = (roundId: string, source?: MeetingAnswerSource) => {
    const round = view?.rounds.find((r) => r.roundId === roundId);
    if (!view || !round || !canReadStage(round)) return;
    setReading({
      roundId,
      opener: document.activeElement,
      pending: collaborationRounds(view, round).some((r) => r.active),
      ...(source ? { source } : {}),
    });
  };
  const showConclusion = (roundId: string) => {
    setReading(null);
    bringChat(`${roundId}:result`, `[data-team-result="${CSS.escape(roundId)}"]`);
  };
  const showAnswer = (ref: MeetingAnswerReference, passage?: string) => {
    const round = view?.rounds.find((item) => item.roundId === ref.roundId);
    if (round?.collaboration) {
      if (round.kind === 'synthesis') showConclusion(round.roundId);
      else readStage(round.roundId);
      return;
    }
    bringChat(
      `${ref.roundId}:${round?.blind ? 'blind' : ref.participantId}`,
      `[data-meeting-answer="${CSS.escape(`${ref.roundId}:${ref.participantId}`)}"]`,
      passage,
    );
  };
  const arrive = () => {
    const arrived = view?.sessionId === sessionId ? takeMeetingArrival(sessionId) : null;
    if (arrived) showAnswer(arrived.source, arrived.text);
  };
  const jump = ({ roundId, pointId, cardId }: DecisionJump) => {
    if (!roundId) return openBoard({ card: cardId, lane: null });
    const id = CSS.escape(pointId);
    bringChat(`${roundId}:notes`, `[data-decision-point="${id}"], [data-raised-note="${id}"]`);
  };
  const pinPassage = (source: MeetingAnswerReference, text: string) =>
    command.send({ kind: 'pin_passage', source, text });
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
  const active = activeMeetingRound(view);
  const activeIndex = active?.collaboration ? view.rounds.indexOf(active) : -1;
  const readButton = (round: Round) => {
    const group = collaborationRounds(view, round);
    const available = group.find(canReadStage);
    if (!available) return null;
    const start = stageTimes(group[0]!).startedAt;
    const end = stageTimes(group.at(-1)!).endedAt;
    return (
      <span className="flex flex-wrap items-center gap-2 text-caption text-muted-foreground">
        {start && end ? tb('duration', { time: formatClock(end - start) }) : null}
        <Button variant="ghost" onClick={() => readStage(available.roundId)}>
          {tb('openSources')}
        </Button>
      </span>
    );
  };
  const trail = decisionTrail(view);
  const lanes = boardLanes(view).lanes;
  const anchored = trail.anchors.length > 0;
  if (dock?.sessionId !== sessionId) setDock({ sessionId, on: anchored });
  else if (dock.on && !anchored) setDock({ sessionId, on: false });
  const railOpen = anchored && dock?.sessionId === sessionId && dock.on && !railFolded;
  const dockRail = () => {
    rememberRail(false);
    setDock({ sessionId, on: true });
  };
  const unseen = seenCards > 0 && (view.board?.cards.length ?? 0) > seenCards;
  const linkFocus: BoardFocus | null = link
    ? { key: `link:${link}`, card: cardForLink(view, link), lane: null, emphasis: true }
    : null;
  const reviewMinutes = () => {
    if (decisionGate(view).kind === 'waiting') return openBoard({ card: null, lane: 'record' });
    openBoard();
    nextFrame(() => {
      const gate = inStage<HTMLElement>('[data-decision-gate]');
      reveal(gate);
      gate?.focus({ preventScroll: true });
    });
  };
  const onSent = () => {
    setSent((count) => count + 1);
    if (anchored) setDock({ sessionId, on: true });
  };
  const minutesDisabled = Boolean(active) || requestingMinutes || !view.rounds.length;
  const askSecretary = async () => {
    if (minutesDisabled) return;
    const key = JSON.stringify([sessionId, mode, view.rounds.at(-1)?.roundId]);
    if (asking.current?.key !== key) asking.current = { key, commandId: newCommandId() };
    const { commandId } = asking.current;
    setRequestingMinutes(true);
    onSent();
    try {
      const result = await act(() =>
        meetings.send(sessionId, { kind: 'request_minutes', commandId, mode }),
      );
      if (result?.ok) asking.current = null;
    } finally {
      setRequestingMinutes(false);
    }
  };
  const minutesSummary = [
    [tb('pulse.candidate'), meetingCandidates(view).length],
    [tb('lanes.decide'), lanes.decide.length],
    [tb('lanes.verify'), lanes.verify.length],
  ]
    .flatMap(([name, count]) => (count ? [`${name} ${count}`] : []))
    .join(' · ');
  const widen = (round: Round, answer: Answer) => (passage: string | null) => {
    const seed = widenedMeeting({ view, round, answer, passage, title: session.title });
    if (seed) openNewMeeting(session.projectId, seed);
    return seed !== null;
  };
  const answerCard = (round: Round, answer: Answer, embedded: boolean) => (
    <AnswerCard
      answer={answer}
      sourceLink={(source) => ({
        name: nameOf(view.config, source.participantId, t('secretary')),
        stage: tb(
          view.rounds.find((item) => item.roundId === source.roundId)?.kind === 'review'
            ? 'reviewLabel'
            : 'analysisLabel',
        ),
        open: () => readStage(source.roundId, source),
      })}
      reading={round.kind === 'synthesis' ? readButton(round) : null}
      stopped={round.stoppedAt !== null}
      face={faceIn(view.config, answer.participantId)}
      name={
        round.kind === 'synthesis'
          ? tb('jointAnswer')
          : nameOf(view.config, answer.participantId, t('secretary'))
      }
      anchor={`${round.roundId}:${answer.participantId}`}
      embedded={embedded}
      onOpenFile={folder.access === 'direct' || folder.access === 'copy' ? setOpenFile : undefined}
      onPin={
        answer.participantId !== SECRETARY_ID && command.available
          ? (text) =>
              pinPassage({ roundId: round.roundId, participantId: answer.participantId }, text)
          : undefined
      }
      onWiden={canWiden(view, answer) ? widen(round, answer) : undefined}
      minutes={
        answer.participantId === SECRETARY_ID &&
        view.minutes?.some((minutes) => minutes.roundId === round.roundId && minutes.document)
          ? { summary: minutesSummary, onOpen: reviewMinutes }
          : undefined
      }
    />
  );
  const waitedFor = active?.collaboration ? active : null;
  const items = [
    ...(waitedFor
      ? [
          {
            id: `${waitedFor.basedOnRoundId ?? waitedFor.roundId}:waiting`,
            order: roundOrder(waitedFor, activeIndex) + 0.5,
            content: (
              <WaitingStage
                stage={waitedFor}
                nameOf={(id) => nameOf(view.config, id, t('secretary'))}
                faceOf={(id) => faceIn(view.config, id)}
              />
            ),
          },
        ]
      : []),
    ...view.rounds.flatMap((round, index) => {
      const started = round.answers.flatMap((answer, n) =>
        startedAnswer(answer) ? [{ answer, order: answerOrder(round, index, answer, n) }] : [],
      );
      if (round.kind === 'synthesis') {
        if (round.active || round.stoppedAt) return [];
        const group = collaborationRounds(view, round);
        if (group.some((part) => part.budgetLimit)) return [];
        const result = started[0];
        const missing = group
          .filter((part) => part.kind !== 'synthesis')
          .flatMap((part) =>
            part.answers
              .filter((answer) => answer.status !== 'answered' || !answer.text?.trim())
              .map((answer) =>
                tb('missingStage', {
                  stage: tb(part.kind === 'review' ? 'reviewLabel' : 'analysisLabel'),
                  name: nameOf(view.config, answer.participantId, t('secretary')),
                }),
              ),
          );
        const failed = group.find(
          (part) =>
            part.kind !== 'synthesis' &&
            part.answers.length &&
            part.answers.every((a) => a.status === 'failed' || a.status === 'refused'),
        );
        return [
          {
            id: `${round.roundId}:result`,
            order: roundOrder(group[0] ?? round, index) + 0.5,
            content: (
              <div data-team-result={round.roundId} tabIndex={-1}>
                {result && missing.length ? (
                  <p className="text-caption text-warning">
                    {tb('partialReview')} {missing.join(' · ')}
                  </p>
                ) : null}
                {result ? (
                  answerCard(round, result.answer, false)
                ) : (
                  <div className="chat-turn text-caption text-muted-foreground">
                    {failed
                      ? tb('noStageReply', {
                          stage: tb(failed.kind === 'review' ? 'reviewLabel' : 'analysisLabel'),
                        })
                      : tb('incomplete')}
                    {readButton(round)}
                  </div>
                )}
              </div>
            ),
          },
        ];
      }
      const hidden = sealed(round);
      const notes = hidden ? undefined : trail.rounds.get(round.roundId);
      const noted =
        notes &&
        (notes.points.length > 0 ||
          notes.raised.length > 0 ||
          Object.values(notes.counts).some((count) => count > 0));
      return [
        ...(round.message === null && round.selection?.reason !== 'request_minutes'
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
                    queuedBehindTeam={
                      activeIndex >= 0 &&
                      index > activeIndex &&
                      round.answers.some((answer) => answer.status === 'waiting')
                    }
                  />
                ),
              },
            ]),
        ...(round.collaboration
          ? []
          : round.blind
            ? started.length
              ? [
                  {
                    id: `${round.roundId}:blind`,
                    order: Math.min(...started.map((item) => item.order)),
                    content: (
                      <BlindDeck
                        answers={hidden ? round.answers : started.map((item) => item.answer)}
                        sealed={hidden}
                        nameOf={(id) => nameOf(view.config, id, t('secretary'))}
                        faceOf={(id) => faceIn(view.config, id)}
                      >
                        {(answer) => answerCard(round, answer, true)}
                      </BlindDeck>
                    ),
                  },
                ]
              : []
            : started.map(({ answer, order }) => ({
                id: `${round.roundId}:${answer.participantId}`,
                order,
                content: answerCard(round, answer, false),
              }))),
        ...(notes && noted
          ? [
              {
                id: `${round.roundId}:notes`,
                order:
                  Math.max(roundOrder(round, index), ...started.map((item) => item.order)) + 0.25,
                content: (
                  <RoundNotes
                    view={view}
                    notes={notes}
                    command={command}
                    deferred={deferred}
                    onDefer={(pointId, later) =>
                      rememberDeferred(
                        later
                          ? [...deferred.filter((id) => id !== pointId), pointId]
                          : deferred.filter((id) => id !== pointId),
                      )
                    }
                    onOpenBoard={(card) => openBoard(card ? { card, lane: null } : null)}
                    onPinned={dockRail}
                  />
                ),
              },
            ]
          : []),
      ];
    }),
    ...limitLines(view).map(({ id, order, budget, chain, collaboration }) => ({
      id,
      order,
      content: budget ? (
        <div
          role="status"
          className="mb-5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-caption"
        >
          <span className="text-muted-foreground">
            {t(
              budget.kind === 'total'
                ? chain
                  ? 'callAndMentionLimit'
                  : 'callLimit'
                : chain
                  ? 'concurrentAndMentionLimit'
                  : 'concurrentLimit',
              { count: budget.limit },
            )}
          </span>
          <Button variant="ghost" onClick={() => openBoard()}>
            <Presentation />
            {t('budgetBoard')}
          </Button>
          {collaboration ? readButton(collaboration) : null}
        </div>
      ) : (
        <p role="status" className="mb-5 text-caption text-muted-foreground">
          {t('chainLimit')}
        </p>
      ),
    })),
    ...stopLines(view).map((stop) => {
      const part = view.rounds.find((r) => r.roundId === stop.roundId);
      return {
        id: `${stop.roundId}:stopped`,
        order: stop.order,
        content: (
          <div role="status" className="mb-5 text-caption text-muted-foreground">
            {part?.collaboration ? (
              <>
                {tb('heldAnswer')}
                {readButton(part)}
              </>
            ) : (
              t('roundStopped')
            )}
          </div>
        ),
      };
    }),
  ].sort((a, b) => a.order - b.order);
  const outline = meetingOutline({
    view,
    trail,
    rows: items.map((item) => item.id),
    handoffs: known?.list ?? [],
    words: { none: tb('decide.none'), state: (state) => th(`state.${state}`) },
  });
  const goToBoard = (id: string) => {
    const item = outline.find((item) => item.id === id);
    if (!item) return;
    if (item.handoff) {
      focusCount.current += 1;
      setHandoffFocus({ key: `open:${focusCount.current}`, commandId: item.handoff });
      setBoardFocus(null);
      showView('board');
    } else openBoard({ card: item.card ?? null, lane: null });
    setLeft(true);
  };
  const comeBack = () => {
    showView('chat');
    nextFrame(() =>
      inStage<HTMLElement>('[data-testid="chat-timeline"]')?.focus({ preventScroll: true }),
    );
  };
  return (
    <>
      <MeetingActions
        session={session}
        activeRoundId={active?.roundId ?? null}
        board={board}
        onView={showView}
        onParticipants={() => setPeople(true)}
      />
      <MeetingParticipants
        view={view}
        projectId={session.projectId}
        open={people}
        onOpenChange={setPeople}
      />
      <div
        ref={stage}
        data-meeting-stage={board ? 'board' : 'chat'}
        data-rail={railOpen && !board ? 'open' : undefined}
        className="relative flex h-full min-h-0 min-w-0 flex-1"
      >
        {boardKept ? (
          <div
            data-meeting-whiteboard
            hidden={!board}
            className={cn('min-h-0 min-w-0 flex-1 flex-col', board ? 'flex' : 'hidden')}
          >
            <MeetingBoard
              view={view}
              mode={mode}
              focus={boardFocus ?? linkFocus}
              seen={freshFrom}
              onChanged={refresh}
              onShowAnswer={showAnswer}
              headingRef={boardHeading}
              actions={
                <>
                  {left ? (
                    <Button variant="tertiary" leadingIcon={Undo2} onClick={comeBack}>
                      {to('back')}
                    </Button>
                  ) : null}
                  <Tooltip content={t('chatBeside')}>
                    <Button
                      variant={beside ? 'secondary' : 'ghost'}
                      size="icon"
                      data-chat-beside
                      aria-label={t('chatBeside')}
                      aria-pressed={beside}
                      className="hidden lg:inline-flex"
                      onClick={() => rememberBeside(!beside)}
                    >
                      <MessagesSquare />
                    </Button>
                  </Tooltip>
                </>
              }
              final={(trailLink) => (
                <>
                  <DecisionGate
                    session={session}
                    view={view}
                    onChange={refresh}
                    link={trailLink}
                    focusItem={
                      linkFocus && !linkFocus.card && !boardFocus ? search.item : undefined
                    }
                    onAskSecretary={view.rounds.length ? () => void askSecretary() : undefined}
                    askDisabled={minutesDisabled}
                  />
                  <MeetingHandoffLinks
                    sessionId={sessionId}
                    meeting={view}
                    focus={handoffFocus}
                    onRead={heardHandoffs}
                    onRediscuss={refresh}
                  />
                </>
              )}
            />
          </div>
        ) : null}
        <div
          ref={(node) => {
            if (node) arrive();
          }}
          data-meeting-chat={!board ? 'stage' : beside ? 'beside' : 'kept'}
          className={cn(
            'flex min-h-0 min-w-0 flex-col transition-none',
            !board && 'flex-1',
            board && 'invisible absolute inset-0 -z-10',
            board &&
              beside &&
              'lg:visible lg:static lg:z-auto lg:w-104 lg:shrink-0 lg:border-l lg:border-border',
          )}
        >
          <ChatView
            centerEmpty
            sessionId={sessionId}
            sent={sent}
            header={<ArchivedSessionNotice session={session} />}
            items={items}
            outline={board ? undefined : outline}
            outlineExtra={{
              rail: !railOpen,
              onOpen: readHandoffs,
              onElsewhere: goToBoard,
              onRetryHandoffs: known?.failed ? readHandoffs : undefined,
            }}
            tray={
              board ? null : (
                <DecisionStrip
                  trail={trail}
                  fresh={unseen}
                  onJump={jump}
                  onOpenBoard={() => openBoard()}
                  onExpand={anchored && !railOpen ? dockRail : undefined}
                />
              )
            }
            composer={
              <Composer
                key={sessionId}
                meeting={{
                  projectId: session.projectId,
                  reference,
                  onReferenceUsed: () => setReference(null),
                  view,
                  mode,
                  error: error || loadError || command.error,
                  onReadStage: readStage,
                  onStop: active
                    ? () => act(() => meetings.stop(sessionId, active.roundId))
                    : undefined,
                  onSent,
                  requestMinutes: askSecretary,
                  minutesDisabled,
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
        {railOpen && !board ? (
          <AnchorWidget
            trail={trail}
            fresh={unseen}
            onJump={jump}
            onOpenBoard={() => openBoard()}
            onOutline={() =>
              void registeredCommands()
                .find((command) => command.id === OUTLINE_COMMAND)
                ?.run()
            }
            onCollapse={() => rememberRail(true)}
          />
        ) : null}
      </div>
      {reading ? (
        <CollaborationSources
          view={view}
          reading={reading}
          close={() => setReading(null)}
          showConclusion={showConclusion}
        />
      ) : null}
      <Dialog
        open={openFile !== null}
        onOpenChange={(open) => {
          if (!open) setOpenFile(null);
        }}
      >
        <DialogContent
          size="xl"
          showCloseButton={false}
          className="flex h-[80vh] flex-col gap-0 overflow-hidden p-0"
        >
          <DialogTitle className="sr-only">{openFile}</DialogTitle>
          {openFile ? (
            <OriginalDocumentTab
              projectId={session.projectId}
              sessionId={sessionId}
              path={openFile}
              noCopy={folder.access === 'direct'}
              endAction={
                <DialogClose asChild>
                  <Button variant="ghost" size="icon" aria-label={common('close')}>
                    <X />
                  </Button>
                </DialogClose>
              }
              onReference={(selection) => {
                setReference(selection);
                setOpenFile(null);
              }}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
