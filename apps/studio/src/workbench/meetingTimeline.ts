import type { MeetingView } from '@corral/contracts';

// Where a meeting's items stand in its timeline (workbench.md, the meeting): an answer from when it
// started speaking; one never started has no row, whatever became of it; one stop, one line, at
// the end of the timeline as it was when the person stopped.

type Round = MeetingView['rounds'][number];
type Answer = Round['answers'][number];

/** What tells whether an answer started. */
export type StartLike = Pick<Answer, 'status' | 'runId'> & { order?: number | undefined };

/** A round's message's place (kept before rounds had a place of their own: by its index). */
export const roundOrder = (round: Round, index: number) => round.order ?? index * 7;

/**
 * Whether an answer ever started: it has its place in the transcript, which it takes when it
 * starts (or is refused as it starts), or a run (records kept before answers had a place).
 */
export const startedAnswer = (answer: StartLike) =>
  answer.status !== 'waiting' && (answer.order !== undefined || answer.runId !== null);

/** A started answer's place: when it started, or (kept before that) after its round's message. */
export const answerOrder = (round: Round, index: number, answer: Answer, n: number) =>
  answer.order ?? roundOrder(round, index) + n + 1;

export function chainLimitOrder(round: Round, index: number) {
  const n = round.answers.findIndex(
    (answer) => answer.participantId === round.chainLimit?.participantId,
  );
  const answer = round.answers[n];
  return answer ? answerOrder(round, index, answer, n) + 0.5 : null;
}

interface LimitLine {
  id: string;
  order: number;
  chain: boolean;
  budget?: NonNullable<Round['budgetLimit']>;
  collaboration?: Round;
}

export function limitLines(view: MeetingView) {
  const lines: LimitLine[] = [];
  let current: LimitLine | undefined;
  for (const [index, round] of view.rounds.entries()) {
    if (!round.replyTo) current = undefined;
    const chain = chainLimitOrder(round, index);
    const budget = round.budgetLimit;
    if (chain === null && !budget) continue;
    if (!current) {
      current = { id: `${round.roundId}:chain-limit`, order: 0, chain: false };
      lines.push(current);
    }
    if (chain !== null) {
      current.order = Math.max(current.order, chain);
      current.chain = true;
    }
    if (budget) {
      const last = round.answers.reduce(
        (order, answer, n) =>
          startedAnswer(answer) ? Math.max(order, answerOrder(round, index, answer, n)) : order,
        roundOrder(round, index),
      );
      current.id = `${round.roundId}:budget-limit`;
      current.order = Math.max(current.order, last + 0.75);
      current.budget = budget;
      if (round.collaboration) current.collaboration = round;
    }
  }
  return lines;
}

export interface StopLine {
  /** The first round the stop stopped. */
  roundId: string;
  order: number;
}

/**
 * A collaboration stops only its own stages. Ordinary replies stop together,
 * including earlier messages that were still waiting when the stop arrived.
 */
export function stopLines(view: MeetingView): StopLine[] {
  const stopped = view.rounds
    .map((round, index) => ({ round, index, at: round.stoppedAt }))
    .filter((item): item is { round: Round; index: number; at: string } => item.at !== null)
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.index - b.index));
  const stops: { at: string; first: { round: Round; index: number } }[] = [];
  const stoppedQuestions = new Set<string>();
  for (const item of stopped) {
    if (item.round.collaboration) {
      const root = item.round.basedOnRoundId ?? item.round.roundId;
      if (!stoppedQuestions.has(root)) stops.push({ at: item.at, first: item });
      stoppedQuestions.add(root);
      continue;
    }
    const last = stops.at(-1);
    if (last && !last.first.round.collaboration && item.round.createdAt <= last.at) {
      if (item.index < last.first.index) last.first = item;
    } else stops.push({ at: item.at, first: item });
  }
  return stops.map(({ at, first }) => {
    // What there was when it came: the messages made by then and the answers that had started.
    const places = view.rounds.flatMap((round, index) =>
      round.createdAt <= at || round === first.round
        ? [
            roundOrder(round, index),
            ...round.answers.flatMap((answer, n) =>
              startedAnswer(answer) ? [answerOrder(round, index, answer, n)] : [],
            ),
          ]
        : [],
    );
    return { roundId: first.round.roundId, order: Math.max(...places) + 0.75 };
  });
}
