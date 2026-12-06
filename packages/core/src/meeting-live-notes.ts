import {
  type MeetingAnswerReference,
  type MeetingBoardState,
  type MeetingConfig,
  MeetingDecisionPoint,
  type MeetingLiveNotesDocument,
  MeetingNoteAgreement,
  MeetingNoteFact,
  MeetingNoteStatement,
  type MeetingView,
  SECRETARY_ID,
} from '@corral/contracts';

export const SECRETARY_LIVE_NOTES_INSTRUCTIONS = `You are the meeting secretary keeping the meeting's whiteboard current while the conversation goes on. You receive the whiteboard as it stands and the conversation, with the newest replies marked. Judge whether the newest replies add anything the person has to decide, has to check, or can treat as settled.
Return only one JSON object (no prose or Markdown fences), with exactly these fields:
{"decisionPoints":[{"title":"the open choice as a short question","options":[{"title":"short label","text":"what choosing this means","sources":[{"roundId":"source round ID","participantId":"speaker ID"}]}]}],"agreements":[{"title":"short label","text":"what they agree on","supporters":[{"roundId":"source round ID","participantId":"speaker ID"}]}],"remainingDissent":[{"title":"short label","roundId":"source round ID","participantId":"speaker ID","text":"the disagreement that is still open"}],"unverifiedFacts":[{"title":"short label","text":"a statement nobody has verified","sources":[{"roundId":"source round ID","participantId":"speaker ID"}]}]}
Add only what the newest replies introduce. Never repeat or reword anything already on the whiteboard. Return empty arrays when the exchange is small talk, a greeting, or adds nothing new.
A decision point is an open choice with two to six concrete alternatives that participants actually raised; each option cites who raised or backed it. Do not invent alternatives.
Use the actual roundId and participantId shown with the replies. Only participants whose replies appear in the conversation may be cited; silence or a failed reply is never agreement, and an agreement lists only participants who said so.
A title is at most eight words; text is one or two sentences. Write in the language of the conversation.
Notes are proposals for the person to review. Never say something was decided or adopted, and never tell anyone to start work.`;

export interface MeetingNotesRequest {
  sessionId: string;
  roundId: string;
  mode: 'mock' | 'live';
  modelProfile: string;
  systemPrompt: string;
  content: string;
  answers: { roundId: string; participantId: string; name: string; text: string }[];
  board: MeetingBoardState;
}

type RoundView = MeetingView['rounds'][number];
const EARLIER_ROUNDS = 6;
const EARLIER_TEXT = 1500;
const NEWEST_TEXT = 6000;
const BOARD_CARDS = 80;
const BOARD_TEXT = 300;

const clip = (text: string, limit: number) =>
  text.length > limit ? `${text.slice(0, limit)}…` : text;
const refKey = (ref: MeetingAnswerReference) => `${ref.roundId}/${ref.participantId}`;
const settled = (round: RoundView) =>
  round.answers.every((answer) =>
    ['answered', 'failed', 'refused', 'stopped', 'interrupted'].includes(answer.status),
  );

export function readableRound(round: RoundView) {
  return (
    round.kind !== 'secretary' &&
    !round.stoppedAt &&
    Boolean(round.mode) &&
    settled(round) &&
    round.answers.some((answer) => answer.status === 'answered' && answer.text)
  );
}

function boardLines(board: MeetingBoardState) {
  const grouped = new Set(board.alternativeGroups.flatMap((group) => group.cardIds));
  const state = (cardId: string) =>
    board.cardDispositions.find((d) => d.cardId === cardId)?.disposition ?? 'open';
  const line = (card: MeetingBoardState['cards'][number]) =>
    clip(card.title ? `${card.title}: ${card.text}` : card.text, BOARD_TEXT);
  const lines = [
    ...board.alternativeGroups.map(
      (group) =>
        `- [decision point] ${clip(group.label, BOARD_TEXT)}: ${group.cardIds
          .flatMap((id) => board.cards.find((card) => card.cardId === id) ?? [])
          .map((card) => `(${state(card.cardId)}) ${line(card)}`)
          .join(' | ')}`,
    ),
    ...board.cards
      .filter((card) => !grouped.has(card.cardId))
      .map((card) => `- [${card.kind}, ${state(card.cardId)}] ${line(card)}`),
  ].slice(-BOARD_CARDS);
  return lines.length ? lines : ['The whiteboard is empty.'];
}

export function liveNotesRequest(input: {
  sessionId: string;
  config: MeetingConfig;
  board: MeetingBoardState;
  rounds: RoundView[];
  coveredRoundIds: ReadonlySet<string>;
}): MeetingNotesRequest {
  const { config, rounds, board } = input;
  const target = rounds.at(-1)!;
  const nameOf = (participantId: string) =>
    config.participants.find((p) => p.participantId === participantId)?.name ?? participantId;
  const shown = rounds
    .filter((round) => !round.blind || settled(round))
    .slice(-(EARLIER_ROUNDS + 1));
  const newest = shown.filter(
    (round) =>
      round === target || (round.kind !== 'secretary' && !input.coveredRoundIds.has(round.roundId)),
  );
  const answers: MeetingNotesRequest['answers'] = [];
  const render = (round: RoundView, limit: number) => [
    ...(round.message === null
      ? []
      : [`[roundId=${round.roundId}] Person: ${clip(round.message, limit)}`]),
    ...round.answers.flatMap((answer) => {
      if (answer.participantId === SECRETARY_ID || answer.status !== 'answered' || !answer.text)
        return [];
      answers.push({
        roundId: round.roundId,
        participantId: answer.participantId,
        name: nameOf(answer.participantId),
        text: answer.text,
      });
      return [
        `[roundId=${round.roundId}] ${nameOf(answer.participantId)} [participantId=${answer.participantId}]: ${clip(answer.text, limit)}`,
      ];
    }),
  ];
  const earlier = shown
    .filter((round) => !newest.includes(round))
    .flatMap((round) => render(round, EARLIER_TEXT));
  const content = [
    'Whiteboard now:',
    ...boardLines(board),
    '',
    'Participants:',
    ...config.participants.map((p) => `- ${p.name} [participantId=${p.participantId}]`),
    '',
    ...(earlier.length ? ['Conversation so far:', ...earlier, ''] : []),
    'Newest replies:',
    ...newest.flatMap((round) => render(round, NEWEST_TEXT)),
  ].join('\n');
  return {
    sessionId: input.sessionId,
    roundId: target.roundId,
    mode: target.mode ?? 'mock',
    modelProfile: config.secretary.modelProfile,
    systemPrompt: `${SECRETARY_LIVE_NOTES_INSTRUCTIONS}${config.secretary.prompt ? `\n\n${config.secretary.prompt}` : ''}`,
    content,
    answers,
    board,
  };
}

export function readLiveNotes(
  text: string,
  request: Pick<MeetingNotesRequest, 'answers'>,
): MeetingLiveNotesDocument | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n```$/u, '$1'));
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const cited = new Set(request.answers.map(refKey));
  const real = (refs: readonly MeetingAnswerReference[]) =>
    refs.every((ref) => cited.has(refKey(ref)));
  const list = (key: string, limit: number) => {
    const value = (raw as Record<string, unknown>)[key];
    return Array.isArray(value) ? value.slice(0, limit) : [];
  };
  return {
    decisionPoints: list('decisionPoints', 8).flatMap((item) => {
      const point = MeetingDecisionPoint.safeParse(
        item && typeof item === 'object' && Array.isArray((item as { options?: unknown }).options)
          ? {
              ...item,
              options: (item as { options: unknown[] }).options.filter((option) => {
                const sources = (option as { sources?: unknown } | null)?.sources;
                return (
                  Array.isArray(sources) &&
                  sources.every(
                    (ref) =>
                      typeof ref?.roundId === 'string' &&
                      typeof ref?.participantId === 'string' &&
                      cited.has(refKey(ref)),
                  )
                );
              }),
            }
          : item,
      );
      return point.success ? [point.data] : [];
    }),
    agreements: list('agreements', 20).flatMap((item) => {
      const agreement = MeetingNoteAgreement.safeParse(item);
      return agreement.success && real(agreement.data.supporters) ? [agreement.data] : [];
    }),
    remainingDissent: list('remainingDissent', 20).flatMap((item) => {
      const statement = MeetingNoteStatement.safeParse(item);
      return statement.success && real([statement.data]) ? [statement.data] : [];
    }),
    unverifiedFacts: list('unverifiedFacts', 20).flatMap((item) => {
      const fact = MeetingNoteFact.safeParse(item);
      return fact.success && real(fact.data.sources ?? []) ? [fact.data] : [];
    }),
  };
}
