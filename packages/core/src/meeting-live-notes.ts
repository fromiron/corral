import {
  type MeetingAnswerReference,
  type MeetingBoardState,
  type MeetingConfig,
  MeetingDecisionPoint,
  MeetingImportance,
  MeetingLiveDissent,
  type MeetingLiveNotesDocument,
  type MeetingNoteAction,
  MeetingNoteAgreement,
  MeetingNoteFact,
  type MeetingView,
  SECRETARY_ID,
} from '@corral/contracts';

export const SECRETARY_LIVE_NOTES_INSTRUCTIONS = `You are the meeting secretary keeping the meeting's whiteboard current while the conversation goes on. You receive the whiteboard as it stands and the conversation, with the newest replies marked. Judge whether the newest replies add anything the person has to decide, has to check, or can treat as settled.
Return only one JSON object (no prose or Markdown fences), with exactly these fields:
{"decisionPoints":[{"title":"the open choice as a short question","topic":"what is being chosen, in one to three words","importance":"core or detail","options":[{"title":"the alternative itself in a few words","text":"what choosing this means","sources":[{"roundId":"source round ID","participantId":"speaker ID"}]}]}],"agreements":[{"title":"short label","text":"what they agree on","importance":"core or detail","supporters":[{"roundId":"source round ID","participantId":"speaker ID"}]}],"remainingDissent":[{"title":"short label","roundId":"source round ID","participantId":"speaker ID","text":"the disagreement that is still open","contests":"whiteboard reference, only when it argues against that line"}],"unverifiedFacts":[{"title":"short label","text":"a statement nobody has verified","sources":[{"roundId":"source round ID","participantId":"speaker ID"}],"contests":"whiteboard reference, only when it puts that line in doubt"}]}
Add only what the newest replies introduce. Never repeat or reword anything already on the whiteboard, and never raise a decision point again once it is there, decided or open. Return empty arrays when the exchange is small talk, a greeting, or adds nothing new.
A decision point is an open choice with two to six concrete alternatives, each recommended by at least one participant; an option cites only the participants who recommended it, and naming an alternative to turn it down is not backing it. Do not invent alternatives. When every participant recommends the same answer there is nothing left to choose: record it as an agreement, not a decision point. Alternatives of one decision point answer the same question and exclude each other; two separate questions are two decision points. A choice the person already made on the whiteboard is settled: a follow-up choice inside it is a new, narrower decision point.
importance is "core" only for a choice or constraint that sets the direction of everything after it, so that later choices depend on it. A meeting usually has one or two; when unsure, use "detail".
Each whiteboard line starts with a reference such as [b3]. When a newest reply argues against a line the person decided or adopted, record it in remainingDissent or unverifiedFacts with "contests" set to that reference without the brackets. Leave "contests" out otherwise.
Use the actual roundId and participantId shown with the replies, in those fields only: inside a title or text, name the speaker and never write an ID. Only participants whose replies appear in the conversation may be cited; silence or a failed reply is never agreement, and an agreement lists only participants who said so.
A title is at most eight words and a topic at most three; text is one or two sentences. Write in the language of the conversation.
Notes are proposals for the person to review. Never say something was decided or adopted, and never tell anyone to start work.`;

const LIVE_NOTES_ONE_VIEW =
  'This meeting has one participant. One person’s view is not an agreement: return an empty agreements array. A single recommendation is not a decision point; record one only when that participant set out two or more alternatives for the person to choose between, citing them as the source of each.';

const focus = {
  decisionPoints:
    'Keep the competing options separate and credit each to the participant who proposed it.',
  agreements:
    "Check whether two different participants support the same concrete proposal. A person proposing it counts as a supporter even if they invite feedback or say consensus is still pending. If another participant explicitly endorses that proposal later, record the agreement with both speakers and their own round IDs in supporters. Asking a question, reporting someone else's opinion or considering an idea does not imply support. Never turn one person's repetitions into an agreement.",
  remainingDissent:
    'Identify the objection and its author. If it challenges an existing choice, use the matching whiteboard reference in contests.',
  unverifiedFacts:
    'Record only concrete claims that need checking and cite the participant who made each claim. Do not convert a preference into a fact.',
} satisfies Record<Exclude<MeetingNoteAction, 'skip' | 'defer'>, string>;

export function noteFocus(action: keyof typeof focus) {
  return `\nFocus on ${action} in the newest replies. Include other supported changes if relevant. Do not force an item when there is no evidence.\n${focus[action]}`;
}

export interface MeetingNotesRequest {
  sessionId: string;
  roundId: string;
  mode: 'mock' | 'live';
  modelProfile: string;
  externalAgent?: MeetingConfig['secretary']['externalAgent'];
  reasoning?: MeetingConfig['secretary']['reasoning'];
  systemPrompt: string;
  content: string;
  review: {
    board: string[];
    cards: { kind: MeetingBoardState['cards'][number]['kind'] | 'decision point'; text: string }[];
    newest: { message: string; replies: { speaker: string; name: string; text: string }[] }[];
  };
  answers: { roundId: string; participantId: string; name: string; text: string }[];
  board: MeetingBoardState;
  boardRefs: { ref: string; targetId: string }[];
}

type RoundView = MeetingView['rounds'][number];

export function repeatsRecordedReport(request: MeetingNotesRequest, previous?: RoundView) {
  if (!previous || request.review.newest.length !== 1) return false;
  const current = request.answers.filter((a) => a.roundId === request.roundId);
  const [reply] = current;
  if (current.length !== 1 || !reply || /[?？]/u.test(reply.text)) return false;
  const source = previous.answers.find((a) => a.participantId === reply.participantId);
  if (!source || !isParticipantReply(source) || source.text.trim() !== reply.text.trim())
    return false;
  return request.board.cards.some(
    ({ kind, sourceRefs }) =>
      kind === 'unverified' &&
      sourceRefs.length === 1 &&
      sourceRefs[0]?.roundId === previous.roundId &&
      sourceRefs[0].participantId === reply.participantId,
  );
}

const EARLIER_ROUNDS = 6;
const EARLIER_TEXT = 1500;
const NEWEST_TEXT = 6000;
const BOARD_CARDS = 80;
const BOARD_TEXT = 300;
const REVIEW_CARDS = 12;
type Answer = RoundView['answers'][number];

function isParticipantReply(answer: Answer): answer is Answer & { text: string } {
  return (
    answer.participantId !== SECRETARY_ID &&
    answer.status === 'answered' &&
    Boolean(answer.text?.trim())
  );
}

const clip = (text: string, limit: number) =>
  text.length > limit ? `${text.slice(0, limit)}…` : text;
const refKey = (ref: MeetingAnswerReference) => `${ref.roundId}/${ref.participantId}`;
const settled = (round: RoundView) =>
  round.answers.every((answer) =>
    ['answered', 'failed', 'refused', 'stopped', 'interrupted'].includes(answer.status),
  );

export const sealedBlindRound = (round: RoundView) => Boolean(round.blind) && !settled(round);

export function readableRound(round: RoundView) {
  return (
    round.kind !== 'secretary' &&
    !round.stoppedAt &&
    Boolean(round.mode) &&
    settled(round) &&
    round.answers.some(isParticipantReply)
  );
}

function boardLines(board: MeetingBoardState) {
  const grouped = new Set(board.alternativeGroups.flatMap((group) => group.cardIds));
  const state = (cardId: string) =>
    board.cardDispositions.find((d) => d.cardId === cardId)?.disposition ?? 'open';
  const line = (card: MeetingBoardState['cards'][number]) =>
    clip(card.title ? `${card.title}: ${card.text}` : card.text, BOARD_TEXT);
  const shown = [
    ...board.alternativeGroups.map((group) => {
      const text = `${clip(group.label, BOARD_TEXT)}: ${group.cardIds
        .flatMap((id) => board.cards.find((card) => card.cardId === id) ?? [])
        .map((card) => `(${state(card.cardId)}) ${line(card)}`)
        .join(' | ')}`;
      return {
        targetId: group.groupId,
        kind: 'decision point' as const,
        description: 'decision point',
        display: text,
        text,
      };
    }),
    ...board.cards
      .filter((card) => !grouped.has(card.cardId))
      .map((card) => ({
        targetId: card.cardId,
        kind: card.kind,
        description: `${card.kind}, ${state(card.cardId)}`,
        display: line(card),
        text: clip(card.text, BOARD_TEXT),
      })),
  ]
    .slice(-BOARD_CARDS)
    .map((item, index) => ({ ...item, ref: `b${index + 1}` }));
  return {
    lines: shown.length
      ? shown.map((item) => `- [${item.ref}] [${item.description}] ${item.display}`)
      : ['The whiteboard is empty.'],
    cards: shown.slice(-REVIEW_CARDS).map(({ kind, text }) => ({ kind, text })),
    refs: shown.map(({ ref, targetId }) => ({ ref, targetId })),
  };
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
    .filter((round) => !round.collaboration && !sealedBlindRound(round))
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
      if (!isParticipantReply(answer)) return [];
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
  const whiteboard = boardLines(board);
  const identities = new Map<string, string>();
  const speaker = (id: string) => {
    const label = identities.get(id) ?? `P${identities.size + 1}`;
    identities.set(id, label);
    return label;
  };
  const content = [
    'Whiteboard now:',
    ...whiteboard.lines,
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
    ...(config.secretary.externalAgent ? { externalAgent: config.secretary.externalAgent } : {}),
    ...(config.secretary.reasoning ? { reasoning: config.secretary.reasoning } : {}),
    systemPrompt: `${SECRETARY_LIVE_NOTES_INSTRUCTIONS}${config.participants.length === 1 ? `\n${LIVE_NOTES_ONE_VIEW}` : ''}${config.secretary.prompt ? `\n\n${config.secretary.prompt}` : ''}`,
    content,
    review: {
      board: whiteboard.lines.slice(-REVIEW_CARDS),
      cards: whiteboard.cards,
      newest: newest.map((round) => ({
        message: clip(round.message ?? '', 600),
        replies: round.answers.filter(isParticipantReply).map((answer) => ({
          speaker: speaker(answer.participantId),
          name: nameOf(answer.participantId),
          text: clip(answer.text, 1000),
        })),
      })),
    },
    answers,
    board,
    boardRefs: whiteboard.refs,
  };
}

const OPTIONAL_NOTE_FIELDS = {
  importance: MeetingImportance,
  topic: MeetingDecisionPoint.shape.topic,
} as const;

function withoutLooseExtras(item: unknown, refs: ReadonlyMap<string, string>) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
  const { contests, ...rest } = item as Record<string, unknown>;
  for (const [key, schema] of Object.entries(OPTIONAL_NOTE_FIELDS))
    if (key in rest && !schema.safeParse(rest[key]).success) delete rest[key];
  const target =
    typeof contests === 'string' ? refs.get(contests.replace(/^\[|\]$/gu, '').trim()) : undefined;
  return target ? { ...rest, contests: target } : rest;
}

export function readLiveNotes(
  text: string,
  request: Pick<MeetingNotesRequest, 'answers'> & Partial<Pick<MeetingNotesRequest, 'boardRefs'>>,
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
  const refs = new Map((request.boardRefs ?? []).map(({ ref, targetId }) => [ref, targetId]));
  const list = (key: string, limit: number) => {
    const value = (raw as Record<string, unknown>)[key];
    return Array.isArray(value)
      ? value.slice(0, limit).map((item) => withoutLooseExtras(item, refs))
      : [];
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
      if (!agreement.success || !real(agreement.data.supporters)) return [];
      const speakers = new Set(agreement.data.supporters.map((ref) => ref.participantId));
      return speakers.size >= 2 ? [agreement.data] : [];
    }),
    remainingDissent: list('remainingDissent', 20).flatMap((item) => {
      const statement = MeetingLiveDissent.safeParse(item);
      return statement.success && real([statement.data]) ? [statement.data] : [];
    }),
    unverifiedFacts: list('unverifiedFacts', 20).flatMap((item) => {
      const fact = MeetingNoteFact.safeParse(item);
      return fact.success && real(fact.data.sources ?? []) ? [fact.data] : [];
    }),
  };
}
