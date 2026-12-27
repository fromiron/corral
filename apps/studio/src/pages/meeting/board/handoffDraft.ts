import type {
  MeetingAdoptDecisionRequest,
  MeetingDecisionContent,
  MeetingDecisionVersion,
  MeetingView,
} from '@corral/contracts';
import {
  activeMeetingDecision,
  boardRulings,
  meetingBoardDraft,
  meetingCardLine,
  sameWords,
} from '@corral/core';
import { type DecisionField, type MeetingLanes, meetingLanes } from './boardModel.ts';

const REST_FIELDS = [
  'scope',
  'excludedScope',
  'actions',
  'evidence',
  'risks',
  'rejectedAlternatives',
] as const satisfies readonly DecisionField[];

const NOTHING: MeetingDecisionContent = {
  goal: '…',
  scope: [],
  excludedScope: [],
  acceptanceCriteria: [],
  remainingDissent: [],
  evidence: [],
  risks: [],
  actions: [],
  rejectedAlternatives: [],
};

export interface HandoffBase {
  key: string;
  goal: string;
  criteria: string[];
  rest: MeetingDecisionContent;
  minutesId?: string;
  candidateId?: string;
}

const noBoard = { cards: [], alternativeGroups: [], challenges: [], cardDispositions: [] };
const boardOf = (view: MeetingView) => view.board ?? { ...noBoard, commands: [] };

export function activeDecision(view: MeetingView): MeetingDecisionVersion | null {
  return (
    view.decisions?.findLast((decision) =>
      Boolean(activeMeetingDecision(view, decision.versionId)),
    ) ?? null
  );
}

function restOf(view: MeetingView, content: MeetingDecisionContent, linked: ReadonlySet<string>) {
  const board = boardOf(view);
  const ruled = new Set(
    boardRulings(board).flatMap((ruling) => {
      const card = board.cards.find((c) => c.cardId === ruling.cardId);
      return card ? [sameWords(card.text), sameWords(meetingCardLine(board, card))] : [];
    }),
  );
  return {
    ...NOTHING,
    ...Object.fromEntries(
      REST_FIELDS.map((field) => [
        field,
        content[field].filter(
          (line, index) => !linked.has(`${field}:${index}`) && !ruled.has(sameWords(line)),
        ),
      ]),
    ),
  };
}

export const ruledCriteria = (view: MeetingView) =>
  meetingBoardDraft(NOTHING, boardOf(view)).content.acceptanceCriteria;

function withRuled(view: MeetingView, lines: readonly string[]) {
  const { content } = meetingBoardDraft(
    { ...NOTHING, acceptanceCriteria: [...lines] },
    boardOf(view),
  );
  const unique = new Map<string, string>();
  for (const line of content.acceptanceCriteria) {
    const key = sameWords(line);
    if (!unique.has(key)) unique.set(key, line);
  }
  return [...unique.values()];
}

const shortList = (names: readonly string[]) => {
  const joined = names.join(', ').replace(/\s+/gu, ' ');
  return joined.length > 90 ? joined.slice(0, 89).replace(/[\uD800-\uDBFF]$/, '') + '…' : joined;
};

export function chosenNames(view: MeetingView) {
  const board = boardOf(view);
  return shortList(
    board.cardDispositions.flatMap((ruling) => {
      if (
        ruling.disposition !== 'adopted' ||
        ruling.field === 'excludedScope' ||
        ruling.field === 'rejectedAlternatives'
      )
        return [];
      const card = board.cards.find((c) => c.cardId === ruling.cardId);
      return card ? [card.title ?? card.text] : [];
    }),
  );
}

export const agreedNames = (lanes: MeetingLanes) =>
  shortList(lanes.agreed.map(({ card }) => card.title ?? card.text));

export function handoffBases(view: MeetingView, title: string): [HandoffBase, ...HandoffBase[]] {
  const active = activeDecision(view);
  const linked = new Set(
    (active?.itemMetadata ?? [])
      .filter((item) => item.boardCardId)
      .map((item) => `${item.field}:${item.index}`),
  );
  const ruled = ruledCriteria(view);
  const drafts = (view.minutes ?? []).toReversed().flatMap((minutes) =>
    (minutes.document?.candidates ?? []).map(({ candidateId, content }) => ({
      createdAt: minutes.createdAt,
      base: {
        key: `${minutes.minutesId}/${candidateId}`,
        goal: content.goal,
        criteria: withRuled(view, content.acceptanceCriteria),
        rest: restOf(view, content, new Set()),
        minutesId: minutes.minutesId,
        candidateId,
      } satisfies HandoffBase,
    })),
  );
  const handed: HandoffBase[] = active
    ? [
        {
          key: active.versionId,
          goal: active.content.goal,
          criteria: withRuled(
            view,
            active.content.acceptanceCriteria.filter(
              (line, index) => !linked.has(`acceptanceCriteria:${index}`) || ruled.includes(line),
            ),
          ),
          rest: restOf(view, active.content, linked),
          ...(active.minutesId && active.candidateId
            ? { minutesId: active.minutesId, candidateId: active.candidateId }
            : {}),
        },
      ]
    : [];
  const newer = drafts.filter((draft) => !active || draft.createdAt > active.createdAt);
  const older = drafts.filter((draft) => !newer.includes(draft));
  const [first, ...others] = [
    ...newer.map((draft) => draft.base),
    ...handed,
    ...older.map((draft) => draft.base),
  ];
  return first
    ? [first, ...others]
    : [{ key: 'title', goal: title, criteria: ruledCriteria(view), rest: NOTHING }];
}

export interface CriteriaEdit {
  text: string;
  ruled: readonly string[];
}

export function editedCriteria(edit: CriteriaEdit, view: MeetingView) {
  const ruled = ruledCriteria(view);
  const added = ruled.filter((line) => !edit.ruled.includes(line));
  const undone = edit.ruled.filter((line) => !ruled.includes(line));
  if (!added.length && !undone.length) return edit.text;
  const kept = edit.text.split('\n').filter((line) => !undone.includes(line.trim()));
  return [...kept, ...added.filter((line) => !kept.includes(line))].join('\n');
}

export function undecidedLines(view: MeetingView) {
  const lanes = meetingLanes(view);
  return [...lanes.decide, ...lanes.verify].map((entry) =>
    entry.kind === 'point'
      ? {
          id: entry.id,
          text: entry.question,
          line: `${entry.question} (${entry.cards.map((card) => card.title ?? card.text).join(' / ')})`,
        }
      : {
          id: entry.id,
          text: entry.card.title ?? entry.card.text,
          line: entry.card.text,
        },
  );
}

export type Adoption = Omit<MeetingAdoptDecisionRequest, 'commandId'>;

export function handoffContent(
  view: MeetingView,
  base: HandoffBase,
  goal: string,
  criteria: readonly string[],
): Adoption {
  const board = boardOf(view);

  const { content, itemMetadata } = meetingBoardDraft(
    {
      ...base.rest,
      goal: goal.trim(),
      acceptanceCriteria: [...criteria],
      remainingDissent: undecidedLines(view).map(({ line }) => line),
    },
    board,
  );
  content.acceptanceCriteria = [...criteria];
  const included = itemMetadata.filter(
    (item) => item.field !== 'acceptanceCriteria' || item.index < criteria.length,
  );
  const active = activeDecision(view);
  return {
    content,
    ...(included.length ? { itemMetadata: included } : {}),
    ...(base.minutesId && base.candidateId
      ? { minutesId: base.minutesId, candidateId: base.candidateId }
      : {}),
    ...(active ? { supersedesVersionId: active.versionId } : {}),
  };
}

export const sameContent = (a: MeetingDecisionContent, b: MeetingDecisionContent) =>
  JSON.stringify(Object.entries(a).toSorted()) === JSON.stringify(Object.entries(b).toSorted());
