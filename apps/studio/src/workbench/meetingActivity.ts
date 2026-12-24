import { type MeetingView, SECRETARY_ID } from '@corral/contracts';
import type { PetActivity } from '@corral/react/components';
import { startedAnswer } from './meetingTimeline.ts';

// What a meeting's activity bar says (workbench.md, the meeting's composer;
// features/composer-flow.md "활동 바"): read from the meeting's view and from what is on screen.
// The closed line says the first of: an answer running out of view, the last replies' count once
// nothing runs. It says nothing a row on screen already says.

type Round = MeetingView['rounds'][number];
type Answer = Round['answers'][number];

export function activeMeetingRound(view: MeetingView) {
  return view.rounds.find((r) => r.collaboration && r.active) ?? view.rounds.find((r) => r.active);
}

export function collaborationRounds(view: MeetingView, stage: Round) {
  const root = stage.basedOnRoundId ?? stage.roundId;
  return view.rounds.filter(
    (r) => r.collaboration && (r.roundId === root || r.basedOnRoundId === root),
  );
}

export function canReadStage(stage: Round) {
  return Boolean(
    stage.collaboration &&
      stage.kind !== 'synthesis' &&
      !stage.stoppedAt &&
      !stage.active &&
      stage.answers.some((a) => a.status !== 'stopped') &&
      stage.answers.every(
        (answer) => !['waiting', 'running', 'not_started'].includes(answer.status),
      ),
  );
}

export function stageTimes(round: Round) {
  const starts = round.answers.flatMap((a) => (a.startedAt ? [Date.parse(a.startedAt)] : []));
  const ends = round.answers.flatMap((a) => (a.endedAt ? [Date.parse(a.endedAt)] : []));
  return {
    ...(starts.length && (round.active || ends.length) ? { startedAt: Math.min(...starts) } : {}),
    ...(!round.active && ends.length ? { endedAt: Math.max(...ends) } : {}),
  };
}

/** An answer that is not a reply (as the answer rows say it). */
const FAILED = new Set<Answer['status']>(['failed', 'refused', 'interrupted', 'not_started']);

/** A running answer's row on screen, as `data-presence-label`. */
export const answerLabel = (runId: string) => `run:${runId}` as const;

export type MeetingLine =
  /** An answer runs out of view: who answers. */
  | {
      kind: 'answering';
      participantId: string;
      runId: string;
      waiting: number;
      /** Its message was stopped and the answer has not ended yet. */
      stopping: boolean;
    }
  /** Answers run, and their rows say who: the line says only that something runs. */
  | { kind: 'busy'; waiting: number }
  /** Nothing runs: the last replies, and how many failed. */
  | { kind: 'summary'; answered: number; failed: number };

export interface MeetingRow {
  participantId: string;
  /** Answering now: its run. */
  runId: string | null;
  /** Its turns still to come. */
  waiting: number;
  /** Answering, but its message was stopped: it has not ended yet. */
  stopping: boolean;
}

/** The answers running, then those waiting their turn, in the order they were given. */
function answersOf(view: MeetingView) {
  const running: Answer[] = [];
  const waiting: Answer[] = [];
  // Running still, though its message was stopped: on its way to stopping.
  const stopping = new Set<Answer>();
  for (const round of view.rounds)
    for (const answer of round.answers) {
      if (answer.status === 'running') {
        running.push(answer);
        if (round.stoppedAt) stopping.add(answer);
      } else if (answer.status === 'waiting') waiting.push(answer);
    }
  return { running, waiting, stopping };
}

/**
 * The closed line; null while the meeting has nothing to say (nothing ran yet). `open`: the
 * rows of who answers and who waits are on screen, so the line does not say them again.
 */
export function meetingLine(
  view: MeetingView,
  { visible, open }: { visible: ReadonlySet<string>; open: boolean },
): MeetingLine | null {
  const { running, waiting, stopping } = answersOf(view);
  // People waiting to speak: each once, however many turns, and not one already answering.
  const answering = new Set(running.map((answer) => answer.participantId));
  const people = new Set(
    waiting
      .map((answer) => answer.participantId)
      .filter((participantId) => !answering.has(participantId)),
  );
  const count = open ? 0 : people.size;
  const unseen = open
    ? undefined
    : running.find((answer) => answer.runId && !visible.has(answerLabel(answer.runId)));
  if (unseen?.runId)
    return {
      kind: 'answering',
      participantId: unseen.participantId,
      runId: unseen.runId,
      waiting: count,
      stopping: stopping.has(unseen),
    };
  if (running.length || waiting.length) return { kind: 'busy', waiting: count };
  // At rest: the last message anyone was asked to answer. One for no one says so on its own
  // line, so it is not counted here.
  const last = view.rounds.findLast((round) => round.answers.length > 0);
  if (!last) return null;
  const answered = last.answers.filter((answer) => answer.status === 'answered').length;
  // One that never started (stopped or skipped before its turn) did not fail.
  const failed = last.answers.filter(
    (answer) => startedAnswer(answer) && FAILED.has(answer.status),
  ).length;
  // Nothing received: no count to say.
  if (!answered && !failed) return null;
  return { kind: 'summary', answered, failed };
}

/** One row per participant answering or waiting: the one answering first, then by first turn. */
export function meetingRows(view: MeetingView): MeetingRow[] {
  const { running, waiting, stopping } = answersOf(view);
  const rows = new Map<string, MeetingRow>();
  for (const answer of running)
    if (!rows.has(answer.participantId))
      rows.set(answer.participantId, {
        participantId: answer.participantId,
        runId: answer.runId,
        waiting: 0,
        stopping: stopping.has(answer),
      });
  for (const answer of waiting) {
    const row = rows.get(answer.participantId) ?? {
      participantId: answer.participantId,
      runId: null,
      waiting: 0,
      stopping: false,
    };
    row.waiting += 1;
    rows.set(answer.participantId, row);
  }
  return [...rows.values()];
}

export interface PersonActivity {
  activity: PetActivity;
  stopping: boolean;
  finished: string | undefined;
}

const isSealed = (round: Round) =>
  Boolean(round.blind) &&
  !round.collaboration &&
  round.answers.some(({ status }) => status === 'waiting' || status === 'running');

export function personActivity(view: MeetingView, participantId: string): PersonActivity {
  const turns = view.rounds.flatMap((round) =>
    round.answers
      .filter((answer) => answer.participantId === participantId)
      .map((answer) => ({ round, answer, sealed: isSealed(round) })),
  );
  const running = turns.find(({ answer }) => answer.status === 'running');
  const noting = participantId === SECRETARY_ID && Boolean(view.liveNotes?.readingRoundId);
  const last = turns.at(-1);
  const failed =
    last !== undefined &&
    view.rounds.indexOf(last.round) >=
      view.rounds.findLastIndex((round) => round.message !== null) &&
    startedAnswer(last.answer) &&
    FAILED.has(last.answer.status);
  const done = turns.findLast(({ answer, sealed }) => answer.status === 'answered' && !sealed);
  return {
    activity: running
      ? running.sealed
        ? 'drafting'
        : 'working'
      : noting
        ? 'working'
        : turns.some(({ answer, sealed }) => sealed && startedAnswer(answer))
          ? 'sealed'
          : failed
            ? 'failed'
            : 'rest',
    stopping: Boolean(running?.round.stoppedAt),
    finished: done?.round.roundId,
  };
}
