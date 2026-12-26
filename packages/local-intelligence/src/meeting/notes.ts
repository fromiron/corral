import { MeetingNoteAction } from '@corral/contracts';
import { coefficients, dot, embeddingSize } from './linear.ts';
import {
  boardFeatures,
  type NoteCard,
  relevantCards,
  repeatsQuantity,
  replyFeatures,
} from './note-features.ts';
import weights from './secretary-ko.json' with { type: 'json' };

export interface NoteContext {
  speakers: string[];
  last: string;
  board: NoteCard[];
}

const vectorEnd = 1 + embeddingSize * 2;
const speakerFeatureCount = 4;
const questionFeatureCount = 3;
const labels = weights.action.actions.map((value) => MeetingNoteAction.parse(value));
const rows = coefficients(
  weights.action.coefficients,
  weights.action.scale,
  vectorEnd + speakerFeatureCount,
);
const clarification = coefficients(
  weights.clarification.coefficients,
  [weights.clarification.scale],
  vectorEnd + speakerFeatureCount + questionFeatureCount,
)[0]!;

export const noteEncoder = weights.encoder;

export async function rankContext(
  message: string,
  document: Float32Array,
  vector: (text: string) => Promise<Float32Array>,
  input: NoteContext,
) {
  const read = async (text: string) => {
    const v = await vector(text);
    if (v.length !== embeddingSize) throw new Error('Unexpected meeting embedding size');
    return v;
  };
  const last = await read(input.last);
  const cards = [];
  for (const card of relevantCards(input.board, message, input.last)) {
    const text = card.text.trim();
    if (text) cards.push({ kind: card.kind, text, vector: await read(text) });
  }
  const board = boardFeatures(message, input.last, document, last, cards);
  if (board) {
    const w = weights.duplicate;
    const duplicate =
      w.bias +
      w.exact * board.exact +
      w.reply * board.reply +
      w.discussion * board.discussion +
      w.sameAmounts * board.sameAmounts +
      w.differentAmounts * board.differentAmounts +
      w.structured * board.structured;
    if (duplicate >= 0) return [{ action: 'skip' as const, score: 1 }];
  }
  const features = replyFeatures(input.speakers, input.last);
  const score = (row: Float64Array) =>
    row[0]! +
    dot(document, row.subarray(1)) +
    dot(last, row.subarray(1 + embeddingSize)) +
    dot(row.subarray(vectorEnd), features);
  const ranked = rows
    .map((row, index) => ({ action: labels[index]!, score: score(row) }))
    .sort((a, b) => b.score - a.score);
  if (
    ranked[0]?.action === 'unverifiedFacts' &&
    repeatsQuantity(input.last, cards) &&
    score(clarification) > 0
  ) {
    return [{ action: 'defer' as const, score: 1 }];
  }
  return ranked;
}
