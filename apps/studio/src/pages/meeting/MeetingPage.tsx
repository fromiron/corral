import {
  type CompletionRef,
  type MeetingAnswerReference,
  type MeetingAnswerSource,
  type MeetingView,
  SECRETARY_ID,
} from '@corral/contracts';
import type { MeetingResult, WorkSession } from '@corral/core';
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
  fontWeights,
  formatClock,
} from '@corral/react/components';
import { X } from '@corral/react/icons';
import { useRouter, useSearch } from '@tanstack/react-router';
import {
  type CSSProperties,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { useTranslations } from 'use-intl';
import { projectsChanged } from '../../projects.ts';
import { useServices } from '../../services.tsx';
import { newCommandId } from '../../sessionActions.ts';
import { ArchivedSessionNotice } from '../../workbench/ArchivedSessionNotice.tsx';
import { ChatView, placeChatRow } from '../../workbench/ChatView.tsx';
import type { FileReference } from '../../workbench/FilePanel.tsx';
import { useWorkWords } from '../../workbench/handoffOutcome.tsx';
import type { HandoffFocus } from '../../workbench/MeetingHandoff.tsx';
import { MeetingParticipants } from '../../workbench/MeetingParticipants.tsx';
import {
  activeMeetingRound,
  answerLabel,
  canReadStage,
  collaborationRounds,
  stageTimes,
} from '../../workbench/meetingActivity.ts';
import { refreshHandoffs, useMeetingHandoffs } from '../../workbench/meetingHandoffs.ts';
import { useMeetingPeople } from '../../workbench/meetingPeople.ts';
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
import { watchRefresh } from '../../workbench/refresh.ts';
import { reveal } from '../../workbench/reviewNavigation.ts';
import { Composer } from '../../workbench/session/Composer.tsx';
import { received } from '../../workbench/session/composer/meetingRecovery.ts';
import { OriginalDocumentTab } from '../../workbench/session/OriginalDocumentTab.tsx';
import { OutgoingBubble, useOutgoingMessage } from '../../workbench/session/OutgoingMessage.tsx';
import { useFolderAccess } from '../../workbench/WorkFolderNotice.tsx';
import { useRemembered } from '../Workbench.tsx';
import { AnswerCard } from './AnswerCard.tsx';
import { BlindDeck } from './BlindDeck.tsx';
import { type BoardEntry, cardForLink, meetingLanes, roundNotes } from './board/boardModel.ts';
import { DecisionPanel, noting, type PanelFocus } from './board/DecisionPanel.tsx';
import { DecisionStrip } from './board/DecisionStrip.tsx';
import { HandoffSheet } from './board/HandoffSheet.tsx';
import { useBoardCommand } from './board/useBoardCommand.ts';
import { CollaborationSources, type Reading } from './CollaborationSources.tsx';
import { MeetingActions } from './MeetingActions.tsx';
import { MeetingMessage } from './MeetingMessage.tsx';
import { meetingOutline, sealed } from './meetingOutline.ts';
import { recordedPassage, useShownMeeting } from './simulatedMeeting.ts';
import { DecidedLines, HandedLine, NoteLine, SecretaryLine } from './TalkLines.tsx';
import { WaitingStage } from './WaitingStage.tsx';
import { canWiden, widenedMeeting } from './widenMeeting.ts';

type Round = MeetingView['rounds'][number];
type Answer = Round['answers'][number];

type PanelChoice = 'beside' | 'wide' | 'closed';
type Act = (
  work: () => Promise<MeetingResult>,
  recoverMessage?: boolean,
) => Promise<MeetingResult | null>;

const nextFrame = (work: () => void) => requestAnimationFrame(work);
const STAGE_WIDE = 992;

const anchorOf = (round: Round, answer: Answer) => `${round.roundId}:${answer.participantId}`;

function useStageWide() {
  const [wide, setWide] = useState(() => window.innerWidth >= STAGE_WIDE);
  const stage = useRef<HTMLDivElement>(null);
  const measured = useCallback((node: HTMLDivElement | null) => {
    stage.current = node;
    if (!node || typeof ResizeObserver === 'undefined') return;
    const read = () => setWide(node.clientWidth >= STAGE_WIDE);
    read();
    const observer = new ResizeObserver(read);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return [wide, stage, measured] as const;
}

export function MeetingPage({
  session,
  onDisplayedAnswers,
}: {
  session: WorkSession;
  onDisplayedAnswers?: (refs: CompletionRef[]) => void;
}) {
  const { meetings } = useServices();
  const router = useRouter();
  const unnamed = session.autoTitle === true;
  const t = useTranslations('Meetings');
  const [view, setView] = useState<MeetingView | null>(null);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const refreshId = useRef(0);
  const sessionId = session.sessionId;
  const readMeeting = useCallback(
    async (checkingReceipt: boolean) => {
      const requestId = ++refreshId.current;
      try {
        const next = await meetings.view(sessionId);
        if (requestId !== refreshId.current || (!next && checkingReceipt)) return null;
        setView(next);
        if (unnamed && next?.rounds.some((round) => round.message)) {
          projectsChanged();
          void router.invalidate();
        }
        if (next && onDisplayedAnswers) {
          onDisplayedAnswers(
            next.rounds.flatMap<CompletionRef>((round) =>
              round.completion
                ? [round.completion.runId ?? { roundId: round.basedOnRoundId! }]
                : (round.collaboration &&
                      (round.kind !== 'synthesis' ||
                        round.completion === null ||
                        round.stoppedAt)) ||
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
        return next;
      } catch (failure) {
        if (requestId === refreshId.current && !checkingReceipt)
          setLoadError(failure instanceof Error ? failure.message : t('loadFailed'));
        return null;
      }
    },
    [meetings, sessionId, t, onDisplayedAnswers, unnamed, router],
  );
  const refresh = useCallback(async () => {
    await readMeeting(false);
  }, [readMeeting]);
  const checkReceipt = useCallback(() => readMeeting(true), [readMeeting]);
  useEffect(() => {
    const watch = watchRefresh(refresh, null);
    return () => {
      watch.dispose();
      refreshId.current += 1;
    };
  }, [refresh]);
  const busy = Boolean(
    view?.rounds.some((round) => round.active) || view?.queued || view?.liveNotes?.readingRoundId,
  );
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
  const act: Act = async (work, recoverMessage) => {
    let result = null;
    try {
      result = await work();
      if (recoverMessage && !result.ok && result.error === 'storage_unavailable') {
        setError('');
        return null;
      }
      if (!result.ok) setError(result.message);
      else setError('');
    } catch (failure) {
      if (recoverMessage) {
        setError('');
        return null;
      }
      setError(failure instanceof Error ? failure.message : String(failure));
    }
    await refresh();
    return result;
  };
  if (view?.sessionId === sessionId)
    return (
      <MeetingRoom
        key={sessionId}
        session={session}
        view={view}
        error={error || loadError}
        refresh={refresh}
        checkReceipt={checkReceipt}
        act={act}
      />
    );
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
}

function MeetingRoom({
  session,
  view: recorded,
  error,
  refresh,
  checkReceipt,
  act,
}: {
  session: WorkSession;
  view: MeetingView;
  error: string;
  refresh(): Promise<void>;
  checkReceipt(): Promise<MeetingView | null>;
  act: Act;
}) {
  const services = useServices();
  const { meetings } = services;
  const t = useTranslations('Meetings');
  const common = useTranslations('Common');
  const tb = useTranslations('MeetingBoard');
  const workWords = useWorkWords();
  const mode = sessionRunMode(services.mode, services.live);
  const view = useShownMeeting(recorded, mode);
  const { nameOf, faceOf } = useMeetingPeople(view.config);
  const { sessionId } = session;
  const lanes = meetingLanes(view);
  const notes = roundNotes(view, lanes);
  const handoffs = useMeetingHandoffs(sessionId, refresh);
  const { sent, onSent, outgoing, commandId } = useOutgoingMessage(sessionId, (id) =>
    received(view, id, mode),
  );
  const [reading, setReading] = useState<Reading | null>(null);
  const [people, setPeople] = useState(false);
  const [sheet, setSheet] = useState(false);
  const canHandOff = handoffs.available;
  const asking = useRef<{ key: string; commandId: string } | null>(null);
  const [requestingMinutes, setRequestingMinutes] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);

  const [stageWide, stage, measured] = useStageWide();
  const [choice, remember] = useRemembered<PanelChoice>('corral:meeting-decisions:v1', 'beside');
  const [called, setCalled] = useState(false);
  const shown = called || (stageWide && choice !== 'closed');
  const wide = shown && stageWide && choice === 'wide';
  const layout = !stageWide ? 'over' : wide ? 'wide' : 'beside';
  const covered = shown && !stageWide;
  const faceSize = wide ? 24 : 32;

  const focusCount = useRef(0);
  const [panelFocus, setPanelFocus] = useState<PanelFocus | null>(null);
  const [handoffFocus, setHandoffFocus] = useState<HandoffFocus | null>(null);
  const search = useSearch({ strict: false }) as { card?: string; item?: string };
  const link = search.card ?? search.item ?? null;
  const [linkSeen, setLinkSeen] = useState<string | null>(null);
  if (link && link !== linkSeen) {
    setLinkSeen(link);
    setPanelFocus(null);
    setHandoffFocus(null);
    setCalled(true);
  }
  const linkCard = cardForLink(view, link);
  const linkFocus: PanelFocus | null = linkCard
    ? { key: `link:${link}`, card: linkCard, emphasis: true }
    : null;
  const linkDecision = linkCard
    ? null
    : view.decisions?.findLast((decision) =>
        decision.itemMetadata?.some((meta) => meta.itemId === link),
      );
  const linkReceipt = handoffs.receipts.find(
    (receipt) => receipt.decisionVersionId === linkDecision?.versionId,
  );
  const linkHandoff: HandoffFocus | null =
    link && linkReceipt
      ? { key: `link:${link}`, commandId: linkReceipt.commandId, item: link }
      : null;

  const bringPanel = () => {
    if (!stageWide) setCalled(true);
    else if (choice === 'closed') remember('beside');
  };
  const openPanel = (card: string | null = null) => {
    setPanelFocus({ key: `open:${++focusCount.current}`, card });
    bringPanel();
    if (!card) nextFrame(() => heading.current?.focus());
  };
  const closePanel = () => {
    setCalled(false);
    if (stageWide) remember('closed');
    nextFrame(() =>
      (
        document.querySelector<HTMLElement>('[data-decision-strip]') ??
        inStage('[data-testid="chat-timeline"]')
      )?.focus({ preventScroll: true }),
    );
  };

  const [unfolded, setUnfolded] = useState<Readonly<Record<string, boolean>>>({});
  const unfold = (anchor: string, open: boolean) =>
    setUnfolded((before) => ({ ...before, [anchor]: open }));
  const watched = view.rounds.flatMap((round) =>
    round.answers
      .filter((answer) => answer.status === 'running')
      .map((answer) => anchorOf(round, answer))
      .filter((anchor) => !(anchor in unfolded)),
  );
  if (watched.length)
    setUnfolded({ ...unfolded, ...Object.fromEntries(watched.map((anchor) => [anchor, true])) });
  const roleOf = (id: string) =>
    view.config.participants.find((person) => person.participantId === id)?.role;
  const board = useBoardCommand(sessionId, view.revision, refresh);
  const command: typeof board = {
    ...board,
    send: (action) =>
      board.send(
        action.kind === 'pin_passage'
          ? { ...action, text: recordedPassage(recorded, view, action.source, action.text) }
          : action,
      ),
  };
  const folder = useFolderAccess(sessionId, session.projectId, '');
  const [openFile, setOpenFile] = useState<string | null>(null);
  const [reference, setReference] = useState<FileReference | null>(null);
  const inStage = <T extends HTMLElement>(selector: string) =>
    stage.current?.querySelector<T>(selector) ?? null;
  const bringChat = (rowId: string, selector: string, passage?: string) => {
    if (covered) setCalled(false);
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
    const round = view.rounds.find((r) => r.roundId === roundId);
    if (!round || !canReadStage(round)) return;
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
    const round = view.rounds.find((item) => item.roundId === ref.roundId);
    if (round?.collaboration) {
      if (round.kind === 'synthesis') showConclusion(round.roundId);
      else readStage(round.roundId);
      return;
    }
    unfold(`${ref.roundId}:${ref.participantId}`, true);
    bringChat(
      `${ref.roundId}:${round?.blind ? 'blind' : ref.participantId}`,
      `[data-meeting-answer="${CSS.escape(`${ref.roundId}:${ref.participantId}`)}"]`,
      passage,
    );
  };
  const arrive = () => {
    const arrived = takeMeetingArrival(sessionId);
    if (arrived) showAnswer(arrived.source, arrived.text);
  };
  const recoveryScope =
    services.mode === 'server'
      ? JSON.stringify([services.mode, services.workspaceId, session.projectId, sessionId, mode])
      : null;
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
  const widen = (round: Round, answer: Answer) => (passage: string | null) => {
    const seed = widenedMeeting({ view, round, answer, passage, title: session.title });
    if (seed) openNewMeeting(session.projectId, seed);
    return seed !== null;
  };
  const answerCard = (round: Round, answer: Answer, embedded: boolean) => (
    <AnswerCard
      answer={answer}
      sourceLink={(source) => ({
        name: nameOf(source.participantId),
        stage: tb(
          view.rounds.find((item) => item.roundId === source.roundId)?.kind === 'review'
            ? 'reviewLabel'
            : 'analysisLabel',
        ),
        open: () => readStage(source.roundId, source),
      })}
      reading={round.kind === 'synthesis' ? readButton(round) : null}
      stopped={round.stoppedAt !== null}
      face={faceOf(answer.participantId)}
      faceSize={embedded ? 24 : faceSize}
      name={round.kind === 'synthesis' ? tb('jointAnswer') : nameOf(answer.participantId)}
      role={round.kind === 'synthesis' ? undefined : roleOf(answer.participantId)}
      anchor={anchorOf(round, answer)}
      embedded={embedded}
      fold={
        embedded || round.kind === 'synthesis'
          ? undefined
          : {
              open: unfolded[anchorOf(round, answer)] ?? false,
              onOpen: (open) => {
                unfold(anchorOf(round, answer), open);
                if (!open)
                  nextFrame(() =>
                    reveal(
                      inStage(`[data-meeting-answer="${CSS.escape(anchorOf(round, answer))}"]`),
                    ),
                  );
              },
            }
      }
      onOpenFile={folder.access === 'direct' || folder.access === 'copy' ? setOpenFile : undefined}
      onPin={
        answer.participantId !== SECRETARY_ID && command.available
          ? (text) =>
              command.send({
                kind: 'pin_passage',
                source: { roundId: round.roundId, participantId: answer.participantId },
                text,
              })
          : undefined
      }
      onWiden={canWiden(view, answer) ? widen(round, answer) : undefined}
    />
  );
  const minutesLine = (round: Round, answer: Answer): ReactNode => {
    if (answer.participantId !== SECRETARY_ID) return null;
    const asked = round.selection?.reason === 'request_minutes';
    const written = view.minutes?.find((item) => item.roundId === round.roundId)?.document;
    const said = { name: nameOf(SECRETARY_ID), face: faceOf(SECRETARY_ID) };
    if (answer.status === 'running' && asked)
      return (
        <SecretaryLine {...said} busy={answerLabel(answer.runId ?? round.roundId)}>
          {tb('liveNotes.reading')}
        </SecretaryLine>
      );
    if (answer.status !== 'answered' || !written) return null;
    const goal = written.candidates.at(-1)?.content.goal;
    return (
      <SecretaryLine
        {...said}
        onOpen={goal && canHandOff ? () => setSheet(true) : () => openPanel()}
      >
        {goal ? tb('talk.drafted', { goal }) : tb('talk.minutes')}
      </SecretaryLine>
    );
  };
  const roundEnds = view.rounds.map((round, index) =>
    Math.max(
      roundOrder(round, index),
      ...round.answers.flatMap((answer, n) =>
        startedAnswer(answer) ? [answerOrder(round, index, answer, n)] : [],
      ),
    ),
  );
  const decidedIn = new Map<string, BoardEntry[]>();
  for (const entry of lanes.settled.toReversed()) {
    const roundId = entry.kind === 'point' ? entry.ruledIn : entry.ruling?.roundId;
    if (roundId) decidedIn.set(roundId, [...(decidedIn.get(roundId) ?? []), entry]);
  }
  const waitedFor = active?.collaboration ? active : null;
  const items = [
    ...(waitedFor
      ? [
          {
            id: `${waitedFor.basedOnRoundId ?? waitedFor.roundId}:waiting`,
            order: roundOrder(waitedFor, activeIndex) + 0.5,
            content: (
              <WaitingStage stage={waitedFor} nameOf={nameOf} faceOf={faceOf} faceSize={faceSize} />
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
                  name: nameOf(answer.participantId),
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
                    alreadyShown={!!commandId && round.commandId === commandId}
                    config={view.config}
                    handoffs={handoffs.receipts}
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
                        nameOf={nameOf}
                        faceOf={faceOf}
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
                content: minutesLine(round, answer) ?? answerCard(round, answer, false),
              }))),
      ];
    }),
    ...view.rounds.flatMap((round, index) => {
      if (sealed(round)) return [];
      const end = roundEnds[index] ?? 0;
      const note = notes.get(round.roundId);
      const decided = decidedIn.get(round.roundId);
      return [
        ...(note
          ? [
              {
                id: `${round.roundId}:notes`,
                order: end + 0.25,
                content: (
                  <NoteLine
                    note={note}
                    name={nameOf(SECRETARY_ID)}
                    face={faceOf(SECRETARY_ID)}
                    onOpen={() => openPanel(note.target)}
                  />
                ),
              },
            ]
          : []),
        ...(decided
          ? [
              {
                id: `${round.roundId}:decided`,
                order: end + 0.3,
                content: <DecidedLines entries={decided} board={view.board} />,
              },
            ]
          : []),
      ];
    }),
    ...handoffs.receipts
      .filter((receipt) => receipt.sourceSessionId === sessionId)
      .toSorted((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((receipt) => ({
        id: `handoff:${receipt.commandId}`,
        order:
          (roundEnds[view.rounds.findLastIndex((round) => round.createdAt <= receipt.createdAt)] ??
            0) + 0.35,
        content: (
          <HandedLine
            receipt={receipt}
            result={
              shown
                ? null
                : {
                    view,
                    busy: handoffs.busy,
                    onAct: (action, askedId) => void handoffs.act(receipt, action, askedId),
                  }
            }
          />
        ),
      })),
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
          {shown ? null : (
            <Button variant="ghost" onClick={() => openPanel()}>
              {tb('title')}
            </Button>
          )}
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
    ...(outgoing
      ? [
          {
            id: `sending:${outgoing.commandId}`,
            order: Number.POSITIVE_INFINITY,
            content: <OutgoingBubble sessionId={sessionId} message={outgoing} />,
          },
        ]
      : []),
  ].sort((a, b) => a.order - b.order);
  const outline = meetingOutline({
    view,
    lanes,
    rows: items.map((item) => item.id),
    handoffs: handoffs.receipts,
    words: { none: tb('none'), state: workWords.receipt },
  });
  const goToPanel = (id: string) => {
    const item = outline.find((entry) => entry.id === id);
    if (!item) return;
    if (item.handoff) {
      setHandoffFocus({ key: `open:${++focusCount.current}`, commandId: item.handoff });
      bringPanel();
    } else openPanel(item.card);
  };
  return (
    <>
      <MeetingActions
        session={session}
        activeRoundId={active?.roundId ?? null}
        decisions={
          shown ? null : (
            <DecisionStrip
              lanes={lanes}
              handed={handoffs.receipts.length}
              noting={noting(view)}
              onOpen={() => openPanel()}
            />
          )
        }
        onDecisions={shown ? undefined : () => openPanel()}
        onParticipants={() => setPeople(true)}
      />
      <MeetingParticipants
        view={view}
        refresh={refresh}
        projectId={session.projectId}
        open={people}
        onOpenChange={setPeople}
      />
      {canHandOff ? (
        <HandoffSheet
          session={session}
          view={view}
          mode={mode}
          open={sheet}
          onOpen={(open, done) => {
            setSheet(open);
            if (done) onSent();
          }}
          onChange={refresh}
          minutesDisabled={minutesDisabled}
          onMinutes={() => void askSecretary()}
        />
      ) : null}
      <div
        ref={measured}
        data-meeting-stage={shown ? layout : 'chat'}
        className="relative flex h-full min-h-0 min-w-0 flex-1"
        style={{ '--answer-face': `${faceSize}px` } as CSSProperties}
      >
        <div
          ref={(node) => {
            if (node) arrive();
          }}
          data-meeting-chat
          inert={covered}
          className={
            wide
              ? 'flex min-h-0 w-93 min-w-0 shrink-0 flex-col border-l border-border-subtle'
              : 'flex min-h-0 min-w-0 flex-1 flex-col'
          }
        >
          <ChatView
            centerEmpty
            sessionId={sessionId}
            sent={sent}
            header={<ArchivedSessionNotice session={session} />}
            items={items}
            outline={outline}
            outlineExtra={{
              onElsewhere: goToPanel,
              onRetryHandoffs: handoffs.failed ? refreshHandoffs : undefined,
            }}
            composer={
              <Composer
                key={recoveryScope}
                meeting={{
                  projectId: session.projectId,
                  reference,
                  onReferenceUsed: () => setReference(null),
                  view,
                  mode,
                  error: error || (shown ? '' : command.error || handoffs.error),
                  onReadStage: readStage,
                  onStop: active
                    ? () => act(() => meetings.stop(sessionId, active.roundId))
                    : undefined,
                  onSent,
                  requestMinutes: askSecretary,
                  minutesDisabled,
                  recoveryScope,
                  checkReceipt,
                  send: (request) =>
                    act(() => meetings.send(sessionId, request), recoveryScope !== null),
                  sendQueued: () => act(() => meetings.sendQueued(sessionId)),
                  dropQueued: () => act(() => meetings.dropQueued(sessionId)),
                  editQueued: (message) => act(() => meetings.editQueued(sessionId, message)),
                }}
              />
            }
          >
            {view.rounds.length === 0 && !outgoing ? (
              <h3
                className="py-5 text-center text-title"
                style={{ fontVariationSettings: fontWeights.semibold }}
              >
                {t('empty')}
              </h3>
            ) : null}
          </ChatView>
        </div>
        <DecisionPanel
          view={view}
          lanes={lanes}
          layout={layout}
          shown={shown}
          stageWide={stageWide}
          mode={mode}
          command={command}
          focus={panelFocus ?? linkFocus}
          handoffs={handoffs}
          handoffFocus={handoffFocus ?? linkHandoff}
          headingRef={heading}
          minutesDisabled={minutesDisabled}
          onMinutes={() => void askSecretary()}
          onLayout={remember}
          onClose={closePanel}
          onShowAnswer={showAnswer}
          onHandOff={canHandOff ? () => setSheet(true) : undefined}
        />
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
