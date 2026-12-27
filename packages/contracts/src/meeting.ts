import { z } from 'zod';
import { ImageAttachments, TextAttachments } from './attachments.ts';
import { ResourcePath } from './harness.ts';
import { Identifier } from './ids.ts';
import { ModelChoice } from './model-choice.ts';
import { ReasoningPolicy } from './reasoning.ts';
import { CheckQueueReason, RunStatus, WorkPhase } from './states.ts';

// a meeting is a group chat with optional roles. Legacy reply batches keep their
// persisted IDs for history, cancellation and replay; they are not a conversation limit.

/** The participant ID that addresses the secretary in mentions and answers. */
export const SECRETARY_ID = 'secretary';

const meetingModel = {
  modelProfile: Identifier,
  reasoning: ReasoningPolicy.optional(),
  externalAgent: ModelChoice.shape.externalAgent,
};

export const MEETING_BOT_FACES = [
  'horse',
  'rabbit',
  'cat',
  'bear',
  'owl',
  'penguin',
  'fox',
  'turtle',
  'dog',
  'frog',
  'koala',
] as const;
export const DrawnFace = z.enum(MEETING_BOT_FACES);
export type DrawnFace = z.infer<typeof DrawnFace>;
export const PetFace = z.templateLiteral(['pet:', z.string().regex(/^[a-f0-9]{64}$/)]);
export type PetFace = z.infer<typeof PetFace>;
export const MeetingBotFace = z.union([DrawnFace, PetFace]);
export type MeetingBotFace = z.infer<typeof MeetingBotFace>;

export const MeetingParticipant = z.strictObject({
  participantId: Identifier,
  botId: Identifier.optional(),
  face: MeetingBotFace.optional(),
  name: z.string().trim().min(1).max(40),
  /** What the person also calls them; messages may address them by these as by the name. */
  aliases: z.array(z.string().trim().min(1).max(40)).max(8).optional(),
  /** Short label shown beside the name. The prompt is the longer role description. */
  role: z.string().trim().min(1).max(40).optional(),
  /** Optional role guidance; an empty string means an ordinary chat participant. */
  prompt: z.string().trim().max(4000),
  ...meetingModel,
});
export type MeetingParticipant = z.infer<typeof MeetingParticipant>;

const judgeModel = {
  provider: z.string().min(1).max(128),
  modelId: z.string().min(1).max(256),
};
const chatJudge = z.strictObject({ kind: z.literal('chat'), ...judgeModel, profileId: Identifier });
const classifier = z.strictObject({ kind: z.literal('classifier'), ...judgeModel });
export const MeetingJudge = z.discriminatedUnion('kind', [chatJudge, classifier]);
export type MeetingJudge = z.infer<typeof MeetingJudge>;
const MeetingJudgeUse = z.discriminatedUnion('kind', [
  chatJudge.extend({ applied: z.boolean() }),
  classifier.extend({ applied: z.boolean() }),
]);
export interface MeetingJudgeOption {
  judge: MeetingJudge;
  name: string;
  providerName: string;
  releaseDate?: string;
  price?: { input: number; output: number };
  subscription?: boolean;
}
export const MeetingJudgeUpdate = z.strictObject({
  expectedRevision: z.int().positive(),
  judge: MeetingJudge.nullable(),
});
export type MeetingJudgeUpdate = z.infer<typeof MeetingJudgeUpdate>;

/** Host input. External judges get only the question, public turns, names and roles. */
export interface MeetingSelectionInput {
  message: string;
  participants: {
    participantId: string;
    name?: string;
    aliases?: string[];
    role?: string;
    prompt: string;
  }[];
  history: { id?: string; participantId: string | null; text: string }[];
}

export const MEETING_HISTORY_LIMIT = 12;

export function meetingTextKey(text: string) {
  const tokens = text
    .normalize('NFKC')
    .toLowerCase()
    .replaceAll('−', '-')
    .match(/[\p{L}\p{M}]+|\p{N}+(?:[.,:/]\p{N}+)*|!=|-(?=\s*\p{N})|[\p{Sm}\p{Sc}%‰°]/gu);
  return tokens?.join(' ') ?? '';
}

export function meetingJudgeHistory(input: MeetingSelectionInput) {
  const eligible = new Set(input.participants.map((p) => p.participantId));
  const history = input.history.filter(({ text }) => text.trim()).slice(-MEETING_HISTORY_LIMIT);
  const lastSpeaker = history.findLast(
    ({ participantId }) => participantId !== null && eligible.has(participantId),
  )?.participantId;
  return { history, lastSpeaker };
}

/** One participant's selector score; higher fits the message better. */
export const MeetingSelectionScore = z.strictObject({
  participantId: Identifier,
  score: z.number(),
});
export type MeetingSelectionScore = z.infer<typeof MeetingSelectionScore>;

/**
 * What a selector returns: a score per participant and, optionally, how much the message needs a
 * reply at all. Who answers, and how many, is the selection policy's call, not the selector's.
 */
export interface MeetingSelectorResult {
  scores: { participantId: string; score: number }[];
  needsReply?: number;
}

/** The reason codes each selection strategy may record; the screen words them. */
export const MEETING_SELECTION_REASONS = {
  explicit: ['composer_recipients', 'request_minutes', 'rebuttal', 'saved_recipients'],
  mention: ['mention', 'participant_mention'],
  address: ['addressed', 'everyone', 'follow_up', 'closing'],
  selector: ['top_score', 'continuity', 'no_reply_needed'],
  fallback: [
    'reply_target',
    'recent_speaker',
    'rotation',
    'nobody_available',
    'analysis_off',
    'only_participant',
  ],
} as const;
type SelectionStrategy = keyof typeof MEETING_SELECTION_REASONS;
export type MeetingSelectionReason<S extends SelectionStrategy = SelectionStrategy> =
  (typeof MEETING_SELECTION_REASONS)[S][number];

/** How a round's recipients were chosen, kept with the round. */
export const MeetingSelection = z
  .strictObject({
    judge: MeetingJudgeUse.optional(),
    exclusions: z
      .array(
        z.strictObject({
          participantIds: z.array(Identifier).min(1).max(6),
          phrase: z.string().min(1),
        }),
      )
      .max(6)
      .optional(),
    /** explicit: chosen by the person; mention: @mention; address: the message's address rules;
     * selector: selector scores and the policy; fallback: the fallback rule. */
    strategy: z.enum(['explicit', 'mention', 'address', 'selector', 'fallback']),
    /** The selector's usable scores, when it was consulted. */
    scores: z.array(MeetingSelectionScore).max(6).optional(),
    reason: z.enum(
      Object.values(MEETING_SELECTION_REASONS).flat() as [
        MeetingSelectionReason,
        ...MeetingSelectionReason[],
      ],
    ),
  })
  .refine(
    ({ strategy, reason }) =>
      (MEETING_SELECTION_REASONS[strategy] as readonly string[]).includes(reason),
    'The selection reason does not belong to its strategy',
  );
export type MeetingSelection = z.infer<typeof MeetingSelection>;

export const MeetingConfig = z
  .strictObject({
    version: z.literal(1),
    judge: MeetingJudge.optional(),
    participants: z.array(MeetingParticipant).min(1).max(6),
    secretary: z.strictObject({
      ...meetingModel,
      name: z.string().trim().min(1).max(40).optional(),
      prompt: z.string().trim().min(1).max(4000).optional(),
    }),
  })
  .refine(
    ({ judge, participants }) => !judge || participants.length > 1,
    'Choosing a speaker requires at least two participants.',
  )
  .refine(
    ({ participants, secretary }) =>
      [...participants, secretary].every((model) => !model.externalAgent || !model.reasoning),
    'Set ACP reasoning on the external model',
  )
  .refine(({ participants, secretary }) => {
    const reserved = [
      SECRETARY_ID,
      '비서',
      ...(secretary.name ? [secretary.name.toLowerCase()] : []),
    ];
    const calledBy = (p: MeetingParticipant) =>
      [p.name, ...(p.aliases ?? [])].map((name) => name.toLowerCase());
    const callings = participants.flatMap(calledBy);
    return (
      new Set(participants.map((p) => p.participantId.toLowerCase())).size ===
        participants.length &&
      new Set(callings).size === callings.length &&
      participants.every(
        (p) =>
          !reserved.includes(p.participantId.toLowerCase()) &&
          !calledBy(p).some((name) => reserved.includes(name)) &&
          !participants.some(
            (other) => other !== p && calledBy(p).includes(other.participantId.toLowerCase()),
          ),
      )
    );
  }, 'Participants need distinct IDs, names and aliases, and none may be the secretary');
export type MeetingConfig = z.infer<typeof MeetingConfig>;

/** What was recorded when a round asked one participant; its progress is the Run's. */
export const MeetingAnswer = z.strictObject({
  contextOrder: z.int().min(0).optional(),
  contextStanding: z.boolean().optional(),
  /** Completion/mention processing is durable even when parallel answers finish out of order. */
  followed: z.boolean().optional(),
  participantId: Identifier,
  runId: Identifier.nullable(),
  /** Position in the shared transcript when this speaker starts. Absent in legacy records. */
  order: z.int().min(0).optional(),
  /** queued: waiting for its turn; started: Run exists; refused: rejected; not_started: legacy. */
  state: z.enum(['queued', 'started', 'refused', 'not_started']),
  detail: z.string().max(2000).nullable(),
});
export type MeetingAnswer = z.infer<typeof MeetingAnswer>;

const Collaboration = z.enum(['synthesize', 'verify']);

export const MeetingWorkResult = z.strictObject({
  diagnostics: z.strictObject({
    decisionVersionId: Identifier,
    targetSessionId: Identifier,
    runId: Identifier,
    artifactVersionId: Identifier.nullable(),
  }),
  phase: WorkPhase,
  status: RunStatus,
  round: z.int().positive(),
  text: z.string().max(16_000).nullable(),
  shortened: z.boolean(),
  points: z.array(z.string()),
  checks: z.array(
    z.strictObject({
      name: z.string().optional(),
      verdict: z.enum(['pass', 'fail', 'unverified', 'not run']),
      reason: z.string().optional(),
    }),
  ),
  additionalChecks: z
    .array(
      z.strictObject({
        name: z.string(),
        reason: CheckQueueReason.nullable(),
        missingCommand: z.string().optional(),
      }),
    )
    .optional(),
  review: z.string().optional(),
  goal: z.string().optional(),
  adoption: z.string().optional(),
  reason: z.string().optional(),
});
export type MeetingWorkResult = z.infer<typeof MeetingWorkResult>;

const MeetingRoundFields = z.strictObject({
  workResult: MeetingWorkResult.optional(),
  reportVersion: z.literal(2).optional(),
  completion: z
    .union([
      z.strictObject({
        runId: Identifier,
        outcome: z.enum(['succeeded', 'failed']),
        at: z.string(),
      }),
      z.strictObject({ runId: z.null(), outcome: z.literal('failed'), at: z.string() }),
    ])
    .nullable()
    .optional(),
  collaboration: Collaboration.optional(),
  blind: z.boolean().optional(),
  challengeCardId: Identifier.optional(),
  roundId: Identifier,
  commandId: Identifier,
  mode: z.enum(['mock', 'live']).optional(),
  attachments: TextAttachments.optional(),
  images: ImageAttachments.optional(),
  /** all: no mention; mention: only the mentioned; rebuttal: answers the round before; secretary. */
  kind: z.enum(['all', 'mention', 'rebuttal', 'secretary', 'review', 'synthesis']),
  /** The person's message. An action or a reply without a new message has none. */
  message: z.string().min(1).max(20000).nullable(),
  order: z.int().min(0).optional(),
  /** An agent's explicit mention; no additional human message is fabricated. */
  replyTo: z.strictObject({ roundId: Identifier, participantId: Identifier }).optional(),
  /** Original question for review/synthesis, or the parent of a legacy reply request. */
  basedOnRoundId: Identifier.nullable(),
  rebuttalNo: z.int().min(1).nullable(),
  participantIds: z.array(Identifier).max(6),
  answers: z.array(MeetingAnswer).max(6),
  /** How the recipients were chosen. Absent in records saved before it was kept. */
  selection: MeetingSelection.optional(),
  chainLimit: z.strictObject({ participantId: Identifier }).optional(),
  createdAt: z.string(),
  stoppedAt: z.string().nullable(),
});
const validRoundRecipients = (round: {
  kind: string;
  collaboration?: string | undefined;
  blind?: boolean | undefined;
  basedOnRoundId: string | null;
  message: string | null;
  selection?: MeetingSelection | undefined;
  participantIds: string[];
  answers: unknown[];
}) => {
  if (round.kind === 'review' || round.kind === 'synthesis') {
    if (!round.collaboration || !round.blind || !round.basedOnRoundId || round.message !== null)
      return false;
    return round.kind === 'review'
      ? round.participantIds.length >= 2 && !round.participantIds.includes(SECRETARY_ID)
      : round.participantIds.length === 1 && round.participantIds[0] === SECRETARY_ID;
  }
  if (round.collaboration)
    return (
      round.kind === 'all' &&
      !!round.blind &&
      round.message !== null &&
      round.basedOnRoundId === null &&
      round.participantIds.length >= 2
    );
  if (round.selection?.reason === 'request_minutes')
    return (
      round.kind === 'secretary' &&
      round.message === null &&
      round.participantIds.length === 1 &&
      round.participantIds[0] === SECRETARY_ID
    );
  return round.participantIds.length > 0 || (round.kind === 'all' && round.answers.length === 0);
};

export const MeetingRound = MeetingRoundFields.refine(validRoundRecipients, {
  message: 'Only a general message with no answers may have no recipients',
});
export type MeetingRound = z.infer<typeof MeetingRound>;

export function reviewWithoutAdditions(kind: MeetingRound['kind'], text: string): boolean {
  return (
    kind === 'review' &&
    ['NO_CHANGE', '변경 없음', '추가 의견 없음'].includes(
      text.normalize('NFC').trim().replace(/\s+/gu, ' '),
    )
  );
}

export const QueuedMeetingMessage = z.strictObject({
  commandId: Identifier,
  mode: z.enum(['mock', 'live']),
  text: z.string().min(1).max(20000),
  attachments: TextAttachments.optional(),
  images: ImageAttachments.optional(),
  mentions: z.array(Identifier).max(7),
});
export type QueuedMeetingMessage = z.infer<typeof QueuedMeetingMessage>;

/** Secretary statements cite an actual answer, so failure and silence cannot become agreement. */
export const MeetingAnswerReference = z.strictObject({
  roundId: Identifier,
  participantId: Identifier,
});
export type MeetingAnswerReference = z.infer<typeof MeetingAnswerReference>;

export const DECISION_LINE_MAX = 4000 + 120 + 4000 + 5;
const DecisionLines = z.array(z.string().trim().min(1).max(DECISION_LINE_MAX)).max(100);
export const MeetingDecisionContent = z.strictObject({
  goal: z.string().trim().min(1).max(4000),
  scope: DecisionLines,
  agreements: DecisionLines.optional(),
  excludedScope: DecisionLines,
  acceptanceCriteria: DecisionLines,
  remainingDissent: DecisionLines,
  evidence: DecisionLines,
  risks: DecisionLines,
  actions: DecisionLines,
  rejectedAlternatives: DecisionLines,
});
export type MeetingDecisionContent = z.infer<typeof MeetingDecisionContent>;

export const MeetingReadPath = ResourcePath;
export const DecisionField = MeetingDecisionContent.omit({ goal: true, agreements: true }).keyof();
export const DecisionItemField = MeetingDecisionContent.omit({ goal: true }).keyof();
export const MeetingDecisionItemMeta = z.strictObject({
  itemId: Identifier,
  field: DecisionItemField,
  index: z.int().min(0).max(99),
  sourceRefs: z.array(MeetingAnswerReference).max(200).optional(),
  boardCardId: Identifier.optional(),
});
export type MeetingDecisionItemMeta = z.infer<typeof MeetingDecisionItemMeta>;
const CardText = z.string().trim().min(1).max(4000);
const CardTitle = z.string().trim().min(1).max(120);
const DecisionTopic = z.string().trim().min(1).max(40);
export const MeetingImportance = z.enum(['core', 'detail']);
export type MeetingImportance = z.infer<typeof MeetingImportance>;
const BoardCard = z.strictObject({
  cardId: Identifier,
  kind: z.enum(['pin', 'issue', 'claim', 'agreement', 'dissent', 'unverified', 'candidate']),
  title: CardTitle.optional(),
  text: CardText,
  sourceRefs: z.array(MeetingAnswerReference),
  importance: MeetingImportance.optional(),
  contests: Identifier.optional(),
});
const AlternativeGroup = z.strictObject({
  groupId: Identifier,
  label: CardText,
  cardIds: z.array(Identifier).min(2),
  proposedBy: z.literal('secretary').optional(),
  topic: DecisionTopic.optional(),
  importance: MeetingImportance.optional(),
  roundId: Identifier.optional(),
});
const Challenge = z.strictObject({
  cardId: Identifier,
  roundId: Identifier,
  participantIds: z.array(Identifier).min(1).max(6),
});
const Disposition = z.discriminatedUnion('disposition', [
  z.strictObject({
    disposition: z.literal('adopted'),
    field: DecisionField,
    cardId: Identifier,
    itemId: Identifier,
    roundId: Identifier.optional(),
  }),
  z.strictObject({
    disposition: z.literal('rejected'),
    cardId: Identifier,
    itemId: Identifier,
    roundId: Identifier.optional(),
  }),
]);
export const MeetingBoardAction = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('pin_passage'),
    source: MeetingAnswerReference,
    text: CardText,
  }),
  AlternativeGroup.pick({ label: true, cardIds: true }).extend({
    kind: z.literal('group_alternatives'),
  }),
  z.strictObject({ kind: z.literal('ungroup_alternatives'), groupId: Identifier }),
  z.strictObject({
    kind: z.literal('choose_alternative'),
    groupId: Identifier,
    cardId: Identifier,
    field: DecisionField,
  }),
  z.strictObject({
    kind: z.literal('write_alternative'),
    groupId: Identifier,
    text: CardText,
  }),
  Challenge.omit({ roundId: true }).extend({
    kind: z.literal('challenge_card'),
    prompt: z.string().trim().min(1).max(200).optional(),
    mode: z.enum(['mock', 'live']),
  }),
  z.strictObject({
    kind: z.literal('set_card_disposition'),
    cardId: Identifier,
    disposition: z.enum(['adopted', 'rejected']),
    field: DecisionField.optional(),
  }),
  z.strictObject({
    kind: z.literal('clear_card_disposition'),
    cardIds: z.array(Identifier).min(1).max(100),
  }),
  z.strictObject({ kind: z.literal('set_live_notes'), paused: z.boolean() }),
]);
export type MeetingBoardAction = z.infer<typeof MeetingBoardAction>;
export const MeetingBoardRequest = z.strictObject({
  commandId: Identifier,
  expectedRevision: z.int().positive(),
  action: MeetingBoardAction,
});
export type MeetingBoardRequest = z.infer<typeof MeetingBoardRequest>;
export const MeetingBoardState = z.object({
  cards: z.array(BoardCard),
  alternativeGroups: z.array(AlternativeGroup),
  challenges: z.array(Challenge),
  cardDispositions: z.array(Disposition),
  order: z.array(Identifier).optional(),
  commands: z.array(
    z.strictObject({ commandId: Identifier, hash: z.string(), roundId: Identifier.optional() }),
  ),
});
export type MeetingBoardState = z.infer<typeof MeetingBoardState>;

const Titled = { title: CardTitle.optional(), text: CardText };
const NoteLine = z.union([CardText, z.strictObject(Titled)]);
export type MeetingNoteLine = z.infer<typeof NoteLine>;
export const MeetingNoteStatement = MeetingAnswerReference.extend(Titled);
export const MeetingNoteAgreement = z.strictObject({
  ...Titled,
  supporters: z.array(MeetingAnswerReference).min(1).max(200),
  importance: MeetingImportance.optional(),
});
export const MeetingDecisionPoint = z.strictObject({
  title: z.string().trim().min(1).max(200),
  topic: DecisionTopic.optional(),
  importance: MeetingImportance.optional(),
  options: z
    .array(z.strictObject({ ...Titled, sources: z.array(MeetingAnswerReference).min(1).max(12) }))
    .min(2)
    .max(6),
});
export type MeetingDecisionPoint = z.infer<typeof MeetingDecisionPoint>;
const Weighed = { importance: MeetingImportance.optional(), contests: Identifier.optional() };
export const MeetingNoteFact = z.strictObject({
  ...Titled,
  sources: z.array(MeetingAnswerReference).max(12).optional(),
  ...Weighed,
});
export const MeetingLiveDissent = MeetingNoteStatement.extend(Weighed);

export const MeetingMinutesDocument = z.strictObject({
  issues: z.array(NoteLine).max(100),
  claims: z.array(MeetingNoteStatement).max(200),
  agreements: z.array(MeetingNoteAgreement).max(100),
  remainingDissent: z.array(MeetingNoteStatement).max(200),
  unverifiedFacts: z.array(NoteLine).max(100),
  decisionPoints: z.array(MeetingDecisionPoint).max(20).optional(),
  candidates: z
    .array(z.strictObject({ candidateId: Identifier, content: MeetingDecisionContent }))
    .max(30)
    .refine(
      (items) => new Set(items.map((item) => item.candidateId)).size === items.length,
      'Decision candidates need distinct IDs',
    ),
});
export type MeetingMinutesDocument = z.infer<typeof MeetingMinutesDocument>;

export const MeetingLiveNotesDocument = z.strictObject({
  decisionPoints: z.array(MeetingDecisionPoint).max(8),
  agreements: z.array(MeetingNoteAgreement).max(20),
  remainingDissent: z.array(MeetingLiveDissent).max(20),
  unverifiedFacts: z.array(MeetingNoteFact).max(20),
});
export type MeetingLiveNotesDocument = z.infer<typeof MeetingLiveNotesDocument>;

export const MeetingNoteAction = z.enum([
  'skip',
  'defer',
  'decisionPoints',
  'agreements',
  'remainingDissent',
  'unverifiedFacts',
]);
export type MeetingNoteAction = z.infer<typeof MeetingNoteAction>;
const LiveNotesReading = z.strictObject({
  action: MeetingNoteAction.optional(),
  judge: MeetingJudgeUse.optional(),
  roundId: Identifier,
  createdAt: z.string(),
  cardIds: z.array(Identifier),
  error: z.enum(['unavailable', 'unreadable']).nullable(),
});
export const MeetingLiveNotes = z.strictObject({
  paused: z.literal(true).optional(),
  readings: z.array(LiveNotesReading),
});
export type MeetingLiveNotes = z.infer<typeof MeetingLiveNotes>;

export const MeetingMinutes = z.strictObject({
  minutesId: Identifier,
  roundId: Identifier,
  createdAt: z.string(),
  document: MeetingMinutesDocument.nullable(),
  error: z.string().max(2000).nullable(),
});
export type MeetingMinutes = z.infer<typeof MeetingMinutes>;

export const MeetingDecisionVersion = z.strictObject({
  generatedGoal: z.literal(true).optional(),
  itemMetadata: z.array(MeetingDecisionItemMeta).max(900).optional(),
  adoptionHash: z.string().optional(),
  versionId: Identifier,
  commandId: Identifier,
  minutesId: Identifier.optional(),
  candidateId: Identifier.optional(),
  supersedesVersionId: Identifier.nullable(),
  content: MeetingDecisionContent,
  createdAt: z.string(),
});
export type MeetingDecisionVersion = z.infer<typeof MeetingDecisionVersion>;

export const MeetingDecisionWithdrawal = z.strictObject({
  commandId: Identifier,
  versionId: Identifier,
  reason: z.string().trim().min(1).max(4000),
  createdAt: z.string(),
});
export type MeetingDecisionWithdrawal = z.infer<typeof MeetingDecisionWithdrawal>;

export const MeetingAdoptDecisionRequest = z.strictObject({
  generatedGoal: MeetingDecisionVersion.shape.generatedGoal,
  itemMetadata: z.array(MeetingDecisionItemMeta).max(900).optional(),
  commandId: Identifier,
  minutesId: Identifier.optional(),
  candidateId: Identifier.optional(),
  content: MeetingDecisionContent,
  supersedesVersionId: Identifier.optional(),
});
export type MeetingAdoptDecisionRequest = z.infer<typeof MeetingAdoptDecisionRequest>;

export const MeetingWithdrawDecisionRequest = MeetingDecisionWithdrawal.omit({ createdAt: true });
export type MeetingWithdrawDecisionRequest = z.infer<typeof MeetingWithdrawDecisionRequest>;

export const MeetingState = z.strictObject({
  config: MeetingConfig,
  rounds: z.array(MeetingRound),
  /** Legacy unsent draft, retained for older clients. New human messages post immediately. */
  queued: QueuedMeetingMessage.nullable(),
  minutes: z.array(MeetingMinutes).optional(),
  decisions: z.array(MeetingDecisionVersion).optional(),
  board: MeetingBoardState.optional(),
  liveNotes: MeetingLiveNotes.optional(),
  decisionWithdrawals: z.array(MeetingDecisionWithdrawal).optional(),
});
export type MeetingState = z.infer<typeof MeetingState>;

/** Marks a Run as one meeting answer; only the meeting service sets it. */
export const MeetingRunOrigin = z.strictObject({
  blind: z.literal(true).optional(),
  messageRoundId: Identifier.optional(),
  sessionId: Identifier,
  roundId: Identifier,
  participantId: Identifier,
  contextSource: z
    .strictObject({
      runId: Identifier,
      checkpointId: Identifier,
      manifestHash: z.string().regex(/^[a-f0-9]{64}$/),
      contextHash: z.string().regex(/^[a-f0-9]{64}$/),
    })
    .optional(),
});
export type MeetingRunOrigin = z.infer<typeof MeetingRunOrigin>;

/** A message or an explicit minutes request; old clients may also request a rebuttal. */
export const MeetingRoundRequest = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('request_minutes'),
    commandId: Identifier,
    mode: z.enum(['mock', 'live']),
  }),
  z.strictObject({
    kind: z.literal('message'),
    blind: z.boolean().optional(),
    collaboration: Collaboration.optional(),
    commandId: Identifier,
    mode: z.enum(['mock', 'live']),
    text: z.string().trim().min(1).max(20000),
    attachments: TextAttachments.optional(),
    images: ImageAttachments.optional(),
    /** Participant IDs or the secretary chosen in the composer, besides `@name` in the text. */
    mentions: z.array(Identifier).max(7).optional(),
  }),
  z.strictObject({
    kind: z.literal('rebuttal'),
    commandId: Identifier,
    mode: z.enum(['mock', 'live']),
    mentions: z.array(Identifier).max(6).optional(),
  }),
]);
export type MeetingRoundRequest = z.infer<typeof MeetingRoundRequest>;

const Finding = z.string().trim().min(1).max(4000);
export const MeetingAnswerSource = MeetingAnswerReference.extend({ quote: Finding });
export type MeetingAnswerSource = z.infer<typeof MeetingAnswerSource>;
export const MeetingPosition = z.strictObject({
  stance: Finding,
  sources: z.array(MeetingAnswerSource).min(1),
});
export const MeetingDifference = z.strictObject({
  issue: Finding,
  positions: z.array(MeetingPosition).min(2),
});
export const MeetingUnknown = z.strictObject({
  text: Finding,
  sources: z.array(MeetingAnswerSource),
});
export const MeetingVerification = z.strictObject({
  evidence: z.array(z.strictObject({ source: Finding, quote: Finding })).max(20),
  dissent: z.array(z.union([Finding, MeetingDifference])).max(20),
  unverified: z.array(z.union([Finding, MeetingUnknown])).max(40),
  incomplete: z.literal(true).optional(),
});
export type MeetingVerification = z.infer<typeof MeetingVerification>;

/** One answer as the meeting shows it: the Run's state and, once finished, its text. */
export const MeetingAnswerView = z.strictObject({
  startedAt: z.iso.datetime().optional(),
  endedAt: z.iso.datetime().optional(),
  verification: MeetingVerification.optional(),
  readFiles: z.array(MeetingReadPath).optional(),
  participantId: Identifier,
  runId: Identifier.nullable(),
  order: z.int().min(0).optional(),
  status: z.enum([
    'waiting',
    'not_started',
    'refused',
    'running',
    'answered',
    'failed',
    'stopped',
    'interrupted',
  ]),
  text: z.string().nullable(),
  detail: z.string().nullable(),
  /** The answer's Run usage; `unknown` when some of it was never reported (never counted as 0). */
  usage: z
    .strictObject({
      modelCalls: z.int().min(0),
      outputTokens: z.int().min(0),
      unknown: z.boolean(),
    })
    .nullable(),
});
export type MeetingAnswerView = z.infer<typeof MeetingAnswerView>;

export const MeetingView = z.strictObject({
  sessionId: Identifier,
  revision: z.int().min(1),
  config: MeetingConfig,
  rounds: z.array(
    MeetingRoundFields.omit({ answers: true })
      .extend({
        active: z.boolean(),
        budgetLimit: z
          .strictObject({ kind: z.enum(['total', 'concurrent']), limit: z.int().positive() })
          .optional(),
        synthesisReady: z.boolean().optional(),
        answers: z.array(MeetingAnswerView),
      })
      .refine(validRoundRecipients, {
        message: 'Only a general message with no answers may have no recipients',
      }),
  ),
  queued: QueuedMeetingMessage.nullable(),
  minutes: z.array(MeetingMinutes).optional(),
  decisions: z.array(MeetingDecisionVersion).optional(),
  board: MeetingBoardState.optional(),
  liveNotes: z
    .strictObject({
      available: z.boolean(),
      paused: z.boolean(),
      readingRoundId: Identifier.nullable(),
      readings: MeetingLiveNotes.shape.readings,
    })
    .optional(),
  decisionWithdrawals: z.array(MeetingDecisionWithdrawal).optional(),
  /** Legacy reply-request metadata; new chat clients send ordinary follow-up messages. */
  rebuttal: z.strictObject({ basedOnRoundId: Identifier, rebuttalNo: z.int().min(1) }).nullable(),
});
export type MeetingView = z.infer<typeof MeetingView>;
