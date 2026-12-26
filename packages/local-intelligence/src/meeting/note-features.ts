import { dot } from './linear.ts';

export interface NoteCard {
  kind: string;
  text: string;
}

export function replyFeatures(ids: string[], last: string) {
  const same = Number(ids.length > 1 && ids[0] === ids.at(-1));
  const other = Number(ids.length > 1 && ids[0] !== ids.at(-1));
  const multiple = Number(new Set(ids).size > 1);
  const normalized = last.normalize('NFKC');
  const question = Number(normalized.includes('?'));
  const number = Number(/[0-9]/.test(normalized));
  return [multiple, same, other, same * multiple, question, number, question * number];
}

function compact(text: string) {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');
}

function grams(text: string) {
  const pairs = new Set<string>();
  for (let i = 1; i < text.length; i++) pairs.add(text.slice(i - 1, i + 1));
  return pairs;
}

function overlap(a: Set<string>, b: Set<string>) {
  let hits = 0;
  for (const gram of a) if (b.has(gram)) hits++;
  return (2 * hits) / Math.max(1, a.size + b.size);
}

const MAX_EMBEDDED_CARDS = 4;

export function relevantCards(board: NoteCard[], message: string, last: string) {
  if (board.length <= MAX_EMBEDDED_CARDS) return board;
  const full = grams(compact(message));
  const reply = compact(last);
  const recent = grams(reply);
  return board
    .map((card, index) => {
      const normalized = compact(card.text);
      const terms = grams(normalized);
      const score =
        normalized === reply ? 2 : Math.max(overlap(full, terms), overlap(recent, terms));
      return { card, index, score };
    })
    .sort((a, b) => b.score - a.score || b.index - a.index)
    .slice(0, MAX_EMBEDDED_CARDS)
    .map(({ card }) => card);
}

const quantity =
  /[-+]?\d+(?:[.,]\d+)*(?:[ \t]*(?:%p?|시간|개월|분|초|시|일|월|년|주|개|대|회|명|[천만억]?원|건|도|장|(?:km|cm|mm|ms|kg|mg|mb|gb|m|g)(?![a-z])))?/g;

export function meetingQuantities(text: string) {
  const normalized = text.normalize('NFKC').toLowerCase().replaceAll('−', '-');
  return normalized.match(quantity)?.map((value) => value.replace(/[ \t]/g, '')) ?? [];
}

export function repeatsQuantity(last: string, cards: NoteCard[]) {
  const current = meetingQuantities(last);
  if (!current.length) return false;
  return cards.some((card) => {
    const known = new Set(meetingQuantities(card.text));
    return current.every((value) => known.has(value));
  });
}

export function boardFeatures(
  message: string,
  last: string,
  document: Float32Array,
  reply: Float32Array,
  cards: (NoteCard & { vector: Float32Array })[],
) {
  let exact = 0,
    strength = 0,
    discussion = 0,
    nearest = -Infinity;
  let closest: NoteCard | undefined;
  const value = compact(last);
  const lastAmounts = meetingQuantities(last);
  const current = lastAmounts.join(' ');
  for (const card of cards) {
    const a = dot(document, card.vector);
    const b = dot(reply, card.vector);
    if (a + b > nearest) {
      nearest = a + b;
      closest = card;
    }
    discussion = Math.max(discussion, 2 * a - 1);
    const amount = meetingQuantities(card.text).join(' ');
    if (current && amount && current !== amount) continue;
    if (value && value === compact(card.text) && current === amount) exact = 1;
    strength = Math.max(strength, Math.min(1, 2 * b - 1));
  }
  if (!closest) return null;
  const proposed = new Set([...meetingQuantities(message), ...lastAmounts]);
  const previous = meetingQuantities(closest.text);
  const comparable = proposed.size > 0 && previous.length > 0;
  const same = comparable && previous.every((n) => proposed.has(n));
  const structured = ['agreement', 'dissent', 'unverified', 'issue', 'decision point'].includes(
    closest.kind,
  );
  return {
    exact,
    reply: strength,
    discussion,
    sameAmounts: Number(same),
    differentAmounts: Number(comparable && !same),
    structured: Number(structured),
  };
}
