import { MeetingNoteAction } from '@corral/contracts';
import { coefficients, dot, embeddingSize } from './linear.ts';
import {
  boardFeatures,
  type NoteCard,
  proposalFeatures,
  relevantCards,
  replyFeatures,
} from './note-features.ts';
import weights from './secretary-ko.json' with { type: 'json' };

export interface NoteContext {
  replies: { speaker: string; text: string }[];
  board: NoteCard[];
}

const vectorEnd = 1 + embeddingSize * 2;
const speakerFeatureCount = 4;
const labels = weights.action.actions.map((value) => MeetingNoteAction.parse(value));
const rows = coefficients(
  weights.action.coefficients,
  weights.action.scale,
  vectorEnd + speakerFeatureCount,
);
function binaryRow(model: { coefficients: string; scale: number }, featureCount: number) {
  return coefficients(
    model.coefficients,
    [model.scale],
    vectorEnd + speakerFeatureCount + featureCount,
  )[0]!;
}
const clarification = binaryRow(weights.clarification, 3);
const agreement = binaryRow(weights.agreement, 3);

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
  const latest = input.replies.at(-1)?.text.trim();
  if (!latest) return null;
  const last = await read(latest);
  const cards = [];
  for (const card of relevantCards(input.board, message, latest)) {
    const text = card.text.trim();
    if (text) cards.push({ kind: card.kind, text, vector: await read(text) });
  }
  const authors = input.replies.map((reply) => reply.speaker);
  const { question, speakers, claim } = replyFeatures(authors, latest);
  const score = (row: Float64Array, extra?: number[]) =>
    row[0]! +
    dot(document, row, 1) +
    dot(last, row, 1 + embeddingSize) +
    dot(speakers, row, vectorEnd) +
    (extra ? dot(extra, row, vectorEnd + speakerFeatureCount) : 0);
  const board = boardFeatures(message, latest, document, last, cards);
  const clarify = board?.referenced && score(clarification, claim) > 0;
  if (board) {
    const w = weights.duplicate;
    let duplicate =
      w.bias +
      w.exact * board.exact +
      w.reply * board.reply +
      w.discussion * board.discussion +
      w.sameAmounts * board.sameAmounts +
      w.differentAmounts * board.differentAmounts +
      w.structured * board.structured;
    if (authors.length === 1 && !question && !clarify) {
      if (board.matchingSides === 2) duplicate += w.bothSides;
      if (board.matchingSides === 1) duplicate += w.oneSide;
    }
    if (duplicate >= 0) return [{ action: 'skip' as const, score: 1 }];
  }
  const ranked = rows
    .map((row, index) => ({ action: labels[index]!, score: score(row) }))
    .sort((a, b) => b.score - a.score);
  if (ranked[0]?.action === 'unverifiedFacts' && clarify) {
    return [{ action: 'defer' as const, score: 1 }];
  }
  if (ranked[0]?.action === 'agreements' && authors.length === 2 && authors[0] !== authors[1]) {
    const first = input.replies[0]!.text.trim();
    const pair = proposalFeatures(first, latest, dot(await read(first), last));
    if (score(agreement, pair) < 0) return [{ action: 'decisionPoints' as const, score: 1 }];
  }
  return ranked;
}
