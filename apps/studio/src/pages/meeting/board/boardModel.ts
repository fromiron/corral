import type {
  MeetingBoardState,
  MeetingDecisionContent,
  MeetingMinutesDocument,
  MeetingView,
} from '@corral/contracts';

export type BoardCard = MeetingBoardState['cards'][number];
export type BoardGroup =
  | 'issue'
  | 'position'
  | 'agreement'
  | 'dissent'
  | 'unverified'
  | 'candidate';
export type DecisionField = Exclude<keyof MeetingDecisionContent, 'goal'>;

export const GROUP_ORDER: readonly BoardGroup[] = [
  'issue',
  'position',
  'agreement',
  'dissent',
  'unverified',
  'candidate',
];

export const ADOPT_FIELDS: readonly DecisionField[] = [
  'scope',
  'excludedScope',
  'acceptanceCriteria',
  'remainingDissent',
  'evidence',
  'risks',
  'actions',
];

export const groupOf = (card: BoardCard): BoardGroup =>
  card.kind === 'claim' || card.kind === 'pin' ? 'position' : card.kind;

export const letter = (index: number) => String.fromCharCode(65 + (index % 26));

export function boardLayout(board: MeetingBoardState) {
  const grouped = new Set<string>();
  const alternatives = board.alternativeGroups.flatMap((group) => {
    const cards = group.cardIds.flatMap((id) => {
      const card = board.cards.find((c) => c.cardId === id);
      if (!card || grouped.has(id)) return [];
      grouped.add(id);
      return [card];
    });
    return cards.length ? [{ groupId: group.groupId, cardIds: group.cardIds, cards }] : [];
  });
  const columns = GROUP_ORDER.flatMap((group) => {
    const cards = board.cards.filter(
      (card) => !grouped.has(card.cardId) && groupOf(card) === group,
    );
    return cards.length ? [{ group, cards }] : [];
  });
  return { alternatives, columns };
}

export function cardForLink(view: MeetingView, link: string | null | undefined): string | null {
  if (!link) return null;
  const board = view.board;
  if (board?.cards.some((card) => card.cardId === link)) return link;
  const disposed = board?.cardDispositions.find((d) => d.itemId === link)?.cardId;
  if (disposed) return disposed;
  for (const decision of view.decisions ?? [])
    for (const meta of decision.itemMetadata ?? [])
      if (meta.itemId === link && meta.boardCardId) return meta.boardCardId;
  return null;
}

export function candidateOf(view: MeetingView, card: BoardCard) {
  for (const minutes of view.minutes ?? [])
    for (const candidate of (minutes.document as MeetingMinutesDocument | null)?.candidates ?? [])
      if (candidate.content.goal === card.text) return { minutesId: minutes.minutesId, candidate };
  return null;
}

export function decisionNumber(view: MeetingView, minutesId: string, candidateId: string) {
  const index =
    view.decisions?.findIndex(
      (decision) => decision.minutesId === minutesId && decision.candidateId === candidateId,
    ) ?? -1;
  return index < 0 ? null : index + 1;
}
