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
import { cardName, type DecisionField, meetingLanes } from './boardModel.ts';

const REST_FIELDS = [
  'scope',
  'excludedScope',
  'actions',
  'evidence',
  'risks',
  'rejectedAlternatives',
] as const satisfies readonly DecisionField[];

const WORK_FIELDS = ['scope', 'actions'] as const satisfies readonly DecisionField[];
const BACKGROUND_FIELDS = [
  ...WORK_FIELDS,
  'remainingDissent',
  'risks',
  'evidence',
  'excludedScope',
  'rejectedAlternatives',
] as const satisfies readonly DecisionField[];

export const NOTHING: MeetingDecisionContent = {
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

export interface GoalNames {
  chosen: string;
  agreed: string;
}

function goalNames(
  view: MeetingView,
  items: readonly { cardId?: string | undefined; field?: string }[],
): GoalNames {
  const { cards } = boardOf(view);
  const under = (field: string) =>
    items.flatMap(
      (item) => cards.find((c) => item.field === field && c.cardId === item.cardId) ?? [],
    );
  return {
    chosen: shortList(WORK_FIELDS.flatMap(under).map(cardName)),
    agreed: shortList(
      under('agreements')
        .toSorted((a, b) => Number(b.importance === 'core') - Number(a.importance === 'core'))
        .map(cardName),
    ),
  };
}

const goalNamesOf = (view: MeetingView, version: MeetingDecisionVersion) =>
  goalNames(
    view,
    (version.itemMetadata ?? []).map(({ boardCardId, field }) => ({ cardId: boardCardId, field })),
  );

export function handoffBases(
  view: MeetingView,
  goalFrom: (names: GoalNames) => string,
): [HandoffBase, ...HandoffBase[]] {
  const active = activeDecision(view);
  const goal = goalFrom(goalNames(view, boardRulings(boardOf(view))));
  const written = active && active.content.goal !== goalFrom(goalNamesOf(view, active)).trim();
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
          goal: written ? active.content.goal : goal,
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
    : [{ key: 'title', goal, criteria: ruledCriteria(view), rest: NOTHING }];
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

function undecidedLines(view: MeetingView) {
  const lanes = meetingLanes(view);
  return [...lanes.decide, ...lanes.verify].map((entry) =>
    entry.kind === 'point'
      ? `${entry.question} (${entry.cards.map(cardName).join(' / ')})`
      : entry.card.text,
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
      remainingDissent: undecidedLines(view),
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

export const handoffPreview = (view: MeetingView, base: HandoffBase) =>
  handoffContent(view, base, NOTHING.goal, []);

export function handoffLines({
  content,
  itemMetadata = [],
}: Pick<MeetingDecisionVersion, 'content' | 'itemMetadata'>) {
  const under = (field: 'agreements' | DecisionField) =>
    (content[field] ?? []).map((text, index) => ({
      id: `${field}:${index}`,
      text,
      cardId: itemMetadata.find((item) => item.field === field && item.index === index)
        ?.boardCardId,
    }));
  const work = WORK_FIELDS.flatMap(under);
  const decided = work.filter((line) => line.cardId);
  const background = BACKGROUND_FIELDS.flatMap((field) => {
    const lines = under(field).filter((line) => !decided.some(({ id }) => id === line.id));
    return lines.length ? [{ field, lines }] : [];
  });
  return {
    decided,
    agreed: under('agreements'),
    background,
    backgroundCount: background.reduce((sum, { lines }) => sum + lines.length, 0),
    drafted: work.length > decided.length,
  };
}

export const sameContent = (a: MeetingDecisionContent, b: MeetingDecisionContent) =>
  JSON.stringify(Object.entries(a).toSorted()) === JSON.stringify(Object.entries(b).toSorted());
