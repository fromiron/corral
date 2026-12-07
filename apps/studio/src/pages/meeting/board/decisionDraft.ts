import type {
  MeetingAnswerReference,
  MeetingBoardState,
  MeetingDecisionContent,
  MeetingDecisionItemMeta,
  MeetingDecisionVersion,
  MeetingView,
} from '@corral/contracts';
import { meetingBoardDraft } from '@corral/core';
import { createStore } from 'zustand/vanilla';
import type { BoardCard, Candidate, DecisionField } from './boardModel.ts';

export const DECISION_FIELDS: readonly DecisionField[] = [
  'scope',
  'excludedScope',
  'acceptanceCriteria',
  'remainingDissent',
  'evidence',
  'risks',
  'actions',
  'rejectedAlternatives',
];

interface BoardItem {
  boardCardId: string;
  field: DecisionField;
  text: string;
  sourceRefs: MeetingAnswerReference[];
}
export interface DecisionDraft {
  minutesId: string;
  candidateId: string;
  content: MeetingDecisionContent;
  supersedesVersionId?: string;
  boardItems?: BoardItem[];
}
export interface DecisionWithdrawal {
  versionId: string;
  reason: string;
}
export interface DecisionEdit {
  draft: DecisionDraft | null;
  withdrawal: DecisionWithdrawal | null;
  command: { key: string; id: string } | null;
  reveal?: HTMLElement | null;
}

export const meetingDecisionEdits = createStore<Record<string, DecisionEdit>>(() => ({}));
const noEdit: DecisionEdit = { draft: null, withdrawal: null, command: null };

export function changeDecisionEdit(sessionId: string, change: Partial<DecisionEdit>) {
  meetingDecisionEdits.setState((all) => {
    const next = { ...(all[sessionId] ?? noEdit), ...change };
    const { [sessionId]: _previous, ...others } = all;
    return next.draft || next.withdrawal || next.command
      ? { ...others, [sessionId]: next }
      : others;
  }, true);
}

function boardDraft(
  content: MeetingDecisionContent,
  board: MeetingBoardState | undefined,
  prior: readonly MeetingDecisionItemMeta[] = [],
) {
  if (!board) return { content, boardItems: [] };
  const known = new Set(prior.map((item) => item.itemId));
  const projected = meetingBoardDraft(content, {
    ...board,
    cardDispositions: board.cardDispositions.filter((d) => !known.has(d.itemId)),
  });
  return {
    content: projected.content,
    boardItems: projected.itemMetadata.map((item) => ({
      boardCardId: item.boardCardId ?? '',
      field: item.field,
      text: projected.content[item.field][item.index] ?? '',
      sourceRefs: item.sourceRefs ?? [],
    })),
  };
}

export const candidateDraft = (
  view: MeetingView,
  minutesId: string,
  candidate: Candidate,
): DecisionDraft => ({
  minutesId,
  candidateId: candidate.candidateId,
  ...boardDraft(candidate.content, view.board),
});

export function openCandidateDraft(
  view: MeetingView,
  minutesId: string,
  candidate: Candidate,
  opener: HTMLElement,
) {
  changeDecisionEdit(view.sessionId, {
    draft: candidateDraft(view, minutesId, candidate),
    withdrawal: null,
    reveal: opener,
  });
}

export function openRevisionDraft(
  view: MeetingView,
  decision: MeetingDecisionVersion,
  opener: HTMLElement,
) {
  changeDecisionEdit(view.sessionId, {
    draft: {
      minutesId: decision.minutesId,
      candidateId: decision.candidateId,
      ...boardDraft(decision.content, view.board, decision.itemMetadata),
      supersedesVersionId: decision.versionId,
    },
    withdrawal: null,
    reveal: opener,
  });
}

function withoutItem(draft: DecisionDraft, cardId: string) {
  const items = draft.boardItems ?? [];
  const previous = items.find((item) => item.boardCardId === cardId);
  const content = { ...draft.content };
  if (previous) {
    const lines = [...content[previous.field]];
    const at = lines.indexOf(previous.text);
    if (at >= 0) lines.splice(at, 1);
    content[previous.field] = lines;
  }
  return { content, items: items.filter((item) => item.boardCardId !== cardId) };
}

export function applyBoardDisposition(sessionId: string, card: BoardCard, field: DecisionField) {
  const draft = meetingDecisionEdits.getState()[sessionId]?.draft;
  if (!draft) return;
  const { content, items } = withoutItem(draft, card.cardId);
  content[field] = [...content[field], card.text];
  changeDecisionEdit(sessionId, {
    draft: {
      ...draft,
      content,
      boardItems: [
        ...items,
        { boardCardId: card.cardId, field, text: card.text, sourceRefs: card.sourceRefs },
      ],
    },
  });
}

export function clearBoardDisposition(sessionId: string, cardId: string) {
  const draft = meetingDecisionEdits.getState()[sessionId]?.draft;
  if (!draft?.boardItems?.some((item) => item.boardCardId === cardId)) return;
  const { content, items } = withoutItem(draft, cardId);
  changeDecisionEdit(sessionId, { draft: { ...draft, content, boardItems: items } });
}

export function claimedItems(
  content: MeetingDecisionContent,
  items: readonly BoardItem[],
  board: MeetingBoardState | undefined,
): MeetingDecisionItemMeta[] {
  const taken = new Set<string>();
  return items.flatMap((item) => {
    const disposition = board?.cardDispositions.find((d) => d.cardId === item.boardCardId);
    if (!disposition) return [];
    const field =
      disposition.disposition === 'rejected' ? 'rejectedAlternatives' : disposition.field;
    const index = content[field].findIndex(
      (line, i) => line === item.text.trim() && !taken.has(`${field}:${i}`),
    );
    if (field !== item.field || index < 0) return [];
    taken.add(`${field}:${index}`);
    return [
      {
        itemId: disposition.itemId,
        field,
        index,
        boardCardId: item.boardCardId,
        ...(item.sourceRefs.length ? { sourceRefs: item.sourceRefs } : {}),
      },
    ];
  });
}
