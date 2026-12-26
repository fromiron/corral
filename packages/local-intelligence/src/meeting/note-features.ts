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
  return {
    question,
    speakers: [multiple, same, other, same * multiple],
    claim: [question, number, question * number],
  };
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

export function meetingTextOverlap(first: string, second: string) {
  return overlap(grams(compact(first)), grams(compact(second)));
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
  /([-+]?\d+(?:[.,]\d+)*)(?:[ \t]*(%p?|시간|개월|분|초|시|일|월|년|주|개|대|회|명|[천만억]?원|건|도|장|마리|그루|권|곳|톤|(?:km|cm|mm|ms|kg|mg|mb|gb|m|g)(?![a-z])))?/g;

function measurements(text: string) {
  const normalized = text.normalize('NFKC').toLowerCase().replaceAll('−', '-');
  return Array.from(normalized.matchAll(quantity), (match) => ({
    value: match[1]! + (match[2] ?? ''),
    unit: match[2] ?? '',
    match,
  }));
}

export function meetingQuantities(text: string) {
  return measurements(text).map(({ value }) => value);
}

export function proposalFeatures(first: string, last: string, similarity: number) {
  const a = meetingQuantities(first);
  const b = meetingQuantities(last);
  const changed = a.length > 0 && b.length > 0 && a.join(' ') !== b.join(' ');
  const left = compact(first);
  const right = compact(last);
  const length = Math.min(left.length, right.length);
  let suffix = 0;
  if (left !== right || changed) {
    while (suffix < length && left.at(-1 - suffix) === right.at(-1 - suffix)) suffix++;
  }
  return [similarity, suffix / Math.max(1, length), Number(changed)];
}

type Measurements = ReturnType<typeof measurements>;

function referencesEstimate(current: Measurements, previous: Measurements) {
  const known = new Set(previous.map(({ value }) => value));
  if (!current.some(({ value }) => known.has(value))) return false;
  const units = new Set(previous.map(({ unit }) => unit));
  return current.every(({ value, unit }) => known.has(value) || !units.has(unit));
}

function measurementMatch(current: Measurements, previous: Measurements) {
  const [latest] = current;
  const [stored] = previous;
  if (
    !latest ||
    !stored ||
    current.length !== 1 ||
    previous.length !== 1 ||
    latest.value !== stored.value
  )
    return null;
  const before = (m: RegExpExecArray) => compact(m.input.slice(0, m.index));
  const after = (m: RegExpExecArray) => compact(m.input.slice(m.index + m[0].length));
  const subject = before(stored.match);
  const predicate = after(stored.match).slice(0, 3);
  return {
    latest,
    stored,
    before: subject.length >= 2 && before(latest.match).endsWith(subject),
    after: predicate.length === 3 && after(latest.match).startsWith(predicate),
  };
}

function compareClaim(incoming: Measurements, board: Measurements[]) {
  if (incoming.length !== 1 || incoming[0]?.match.input.includes('?')) return;
  const matches = board.map((card) => measurementMatch(incoming, card)).filter((m) => m !== null);
  const [match] = matches;
  if (!match || matches.length !== 1 || match.before === match.after) return;
  const phrase = (m: RegExpExecArray) =>
    match.before
      ? m.input
          .slice(m.index + m[0].length)
          .trim()
          .slice(0, 40)
      : m.input.slice(0, m.index).trim().slice(-40);
  const onBoard = phrase(match.stored.match);
  const inReply = phrase(match.latest.match);
  if (!onBoard || !inReply || compact(onBoard) === compact(inReply)) return;
  return {
    value: match.latest.value,
    check: match.before ? 'outcome' : 'subject',
    onBoard,
    inReply,
  };
}

export function meetingQuantityContext(replies: { text: string }[], cards: NoteCard[]) {
  const board = cards.map(({ text }) => measurements(text));
  const known = new Set(board.flat().map(({ value }) => value));
  if (!known.size) return { newQuantities: [], quantityComparison: undefined };
  const incoming = replies.flatMap(({ text }) => measurements(text));
  const values = incoming.map(({ value }) => value);
  return {
    newQuantities: [...new Set(values.filter((value) => !known.has(value)))].slice(-12),
    quantityComparison: replies.length === 1 ? compareClaim(incoming, board) : undefined,
  };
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
  const lastAmounts = measurements(last);
  const current = lastAmounts.map(({ value }) => value).join(' ');
  let previous: Measurements = [];
  let referenced = false;
  for (const card of cards) {
    const a = dot(document, card.vector);
    const b = dot(reply, card.vector);
    const quantities = measurements(card.text);
    if (lastAmounts.length && quantities.length)
      referenced ||= referencesEstimate(lastAmounts, quantities);
    if (a + b > nearest) {
      nearest = a + b;
      closest = card;
      previous = quantities;
    }
    discussion = Math.max(discussion, 2 * a - 1);
    const amount = quantities.map(({ value }) => value).join(' ');
    if (current && amount && current !== amount) continue;
    if (value && value === compact(card.text) && current === amount) exact = 1;
    strength = Math.max(strength, Math.min(1, 2 * b - 1));
  }
  if (!closest) return null;
  const proposed = new Set([
    ...meetingQuantities(message),
    ...lastAmounts.map(({ value }) => value),
  ]);
  const comparable = proposed.size > 0 && previous.length > 0;
  const same = comparable && previous.every(({ value }) => proposed.has(value));
  const structured = ['agreement', 'dissent', 'unverified', 'issue', 'decision point'].includes(
    closest.kind,
  );
  const match = measurementMatch(lastAmounts, previous);
  return {
    referenced,
    matchingSides: match ? Number(match.before) + Number(match.after) : 0,
    exact,
    reply: strength,
    discussion,
    sameAmounts: Number(same),
    differentAmounts: Number(comparable && !same),
    structured: Number(structured),
  };
}
