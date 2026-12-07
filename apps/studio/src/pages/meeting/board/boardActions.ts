import type { BoardCard } from './boardModel.ts';
import { applyBoardDisposition, clearBoardDisposition } from './decisionDraft.ts';
import type { useBoardCommand } from './useBoardCommand.ts';

export type BoardCommand = ReturnType<typeof useBoardCommand>;

export async function chooseAlternative(
  command: BoardCommand,
  sessionId: string,
  groupId: string,
  cards: readonly BoardCard[],
  chosen: BoardCard,
) {
  const field = 'scope';
  const picked = await command.send({
    kind: 'choose_alternative',
    groupId,
    cardId: chosen.cardId,
    field,
  });
  if (!picked) return false;
  for (const card of cards)
    applyBoardDisposition(
      sessionId,
      card,
      card.cardId === chosen.cardId ? field : 'rejectedAlternatives',
    );
  return true;
}

export async function reopenCards(
  command: BoardCommand,
  sessionId: string,
  cardIds: readonly string[],
) {
  if (!cardIds.length) return false;
  if (!(await command.send({ kind: 'clear_card_disposition', cardIds: [...cardIds] })))
    return false;
  for (const id of cardIds) clearBoardDisposition(sessionId, id);
  return true;
}
