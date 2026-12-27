import { meetingTextKey } from '@corral/contracts';
import { dot } from './linear.ts';

export interface NoteCard {
  kind: string;
  text: string;
}

export function mentionsAlternatives(text: string) {
  return /(?:또는|아니면|어느\s*쪽|중에서|중(?:에)?\s*하나|\b(?:or|versus|vs)\b)/iu.test(text);
}

function isClarification(text: string) {
  const line = text.normalize('NFKC').trim();
  return (
    /^[^.!?。]+\?+$/u.test(line) &&
    !mentionsAlternatives(line) &&
    /(?:언제|어디|어떤|어느|무슨|무엇|누구|어떻게|몇\s|뜻인가|말씀인가)|\b(?:when|where|which|who|whose|what(?!\s+(?:about|if))|how (?:much|many|long)|do you mean|are you referring to|clarify)\b/iu.test(
      line,
    )
  );
}

export function noteSequence(replies: { speaker: string; text: string }[]) {
  const latest = replies.at(-1);
  const older = replies.slice(0, -1);
  const prior = older.filter(({ text }) => !isClarification(text));
  const speakers = new Set(prior.map(({ speaker }) => speaker));
  const [firstProposalSpeaker] = speakers;
  const substantive = latest && !isClarification(latest.text);
  const multiple =
    speakers.size > 1 ||
    Boolean(substantive && firstProposalSpeaker && firstProposalSpeaker !== latest.speaker);
  if (!substantive || !firstProposalSpeaker || speakers.size !== 1)
    return { latest, prior, multiple, clarification: !substantive };
  const asked = older.some((r) => r.speaker === latest.speaker && isClarification(r.text));
  return {
    latest,
    prior,
    multiple,
    contrastingAmounts:
      multiple && replies.length === 2 ? differentAmounts(prior[0]!.text, latest.text) : undefined,
    continuity: {
      firstProposalSpeaker,
      latestReplySpeaker: latest.speaker,
      sameSpeakerAsFirstProposal: firstProposalSpeaker === latest.speaker,
      ...(asked ? { latestSpeakerAskedForClarification: true } : {}),
    },
  };
}

export function replyFeatures(ids: string[], last: string, first = last) {
  const same = Number(ids.length > 1 && ids[0] === ids.at(-1));
  const other = Number(ids.length > 1 && ids[0] !== ids.at(-1));
  const multiple = Number(new Set(ids).size > 1);
  const normalized = last.normalize('NFKC');
  const question = Number(normalized.includes('?'));
  const number = Number(/[0-9]/.test(normalized));
  const firstQuestion = Number(first.normalize('NFKC').includes('?'));
  return {
    question,
    multiple: multiple > 0,
    speakers: [multiple, same, other, same * multiple],
    claim: [question, number, question * number],
    queryFlags: [question, number, question * number, firstQuestion],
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

function prefixSuffixRatio(first: string, second: string): [number, number] {
  const left = compact(first);
  const right = compact(second);
  const length = Math.min(left.length, right.length);
  if (length === 0) return [0, 0];
  if (left === right) return [1, 1];
  let prefix = 0;
  while (prefix < length && left[prefix] === right[prefix]) prefix++;
  let suffix = 0;
  while (suffix < length - prefix && left.at(-1 - suffix) === right.at(-1 - suffix)) suffix++;
  return [prefix / length, suffix / length];
}

export function isExactBoardDuplicate(
  replies: readonly { text: string }[],
  cards: readonly NoteCard[],
) {
  if (replies.length !== 1 || !cards.length) return false;
  const text = replies[0]!.text.trim();
  if (!text || text.normalize('NFKC').includes('?')) return false;
  const normalized = meetingTextKey(text);
  if (!normalized) return false;
  return cards.some((card) => meetingTextKey(card.text) === normalized);
}

const MAX_EMBEDDED_CARDS = 4;

export function relevantCards(board: NoteCard[], message: string, last: string) {
  if (board.length <= MAX_EMBEDDED_CARDS) return board;
  const full = grams(compact(message));
  const reply = meetingTextKey(last);
  const recent = grams(compact(last));
  return board
    .map((card, index) => {
      const terms = grams(compact(card.text));
      const score =
        meetingTextKey(card.text) === reply
          ? 2
          : Math.max(overlap(full, terms), overlap(recent, terms));
      return { card, index, score };
    })
    .sort((a, b) => b.score - a.score || b.index - a.index)
    .slice(0, MAX_EMBEDDED_CARDS)
    .map(({ card }) => card);
}

const quantity =
  /((?:(?:[<>!]=|[<>≤≥=])[ \t]*)?(?:\p{Sc}[ \t]*)?[-+]?\d+(?:[.,:/]\d+)*)(?:[ \t]*(%p?|시간|개월|분|초|시|일|월|년|주|개|대|회|명|[천만억조]?원|달러|건|도|장|마리|그루|권|곳|톤|배|층|호|번|쪽|페이지|석|(?:(?:second|minute|hour|day|week|month|year|sec|min|hr|dollar|euro)s?|km|cm|mm|ms|kg|mg|mb|gb|tb|kb|ml|m|g|l|s|h)(?![a-z])))?/gu;

const CLAIM_NEGATION =
  /(?:(?:검출|발견|발생|적용|포함|허용|해당)되지\s*않|미검출|불합격|탈락|전혀\s*없|하나도\s*없)/u;
const ENDORSEMENT =
  /(?:저도|나도|제\s*생각도|저\s*역시|마찬가지|동의(?:합|해|해요|합니다|입)|찬성(?:합|해|해요|합니다|입)|공감(?:합|해|해요)|지지(?:합|해|해요)|같은\s*(?:의견|생각|방향|쪽|안|방식)|그\s*(?:제안|안|방식|방향|의견|말씀|말)(?:에|도)?\s*(?:동의|찬성|좋|맞|따르|가죠|하죠|합시다)|그렇게\s*(?:하죠|합시다|가죠|할까요|하는\s*게\s*좋)|따르겠|그러죠|좋네요|좋은\s*(?:생각|안|제안|방향)|맞아요|맞습니다)/u;
const CONTRASTIVE_SELF =
  /(?:(?:^|[\s,.])(?:저는|전|저라면|제\s*생각(?:은|에는)|제\s*입장(?:은|에서는)|개인적으로는)|반면|오히려|차라리|대신\s+\S+)/u;
const VERIFY_QUESTION =
  /(?:확인해\s*(?:보|볼|보죠|보면|주|달)|대조해\s*(?:보|볼|보면)|재\s*볼|받아\s*(?:보|볼|보면)|검증해\s*(?:보|볼|보면)|점검해\s*(?:보|볼|보면)|맞는지\s*(?:확인|보)|확인\s*부탁|(?:비교|시험)해\s*보)/u;
const EXPLICIT_DISSENT =
  /(?:우려됩니다|우려돼요|우려가\s*큽니다|반대합니다|반대해요|곤란합니다|곤란해요|동의하기\s*어렵|찬성하기\s*어렵|받아들이기\s*어렵|문제가\s*생길\s*수\s*있어\s*우려|손해를\s*볼\s*수\s*있어)/u;
const DIRECTION_PHRASE =
  /([가-힣A-Za-z0-9]{2,})\s*에서\s+([가-힣A-Za-z0-9]{2,})(?:\s*쪽)?\s*(?:으로|로|까지)/u;

export function hasClaimPolarityFlip(first: string, second: string) {
  const negatesVerb = (text: string, other: string) => {
    const verb = /([가-힣]{2,})하지\s*(?:않|못)/u.exec(text)?.[1];
    if (!verb) return false;
    const start = other.indexOf(verb);
    return (
      start >= 0 &&
      /^(?:한[다답대]|합니|했|해요|함(?:\s|$))/u.test(other.slice(start + verb.length))
    );
  };
  return (
    CLAIM_NEGATION.test(first) !== CLAIM_NEGATION.test(second) ||
    negatesVerb(first, second) !== negatesVerb(second, first) ||
    negative(first) !== negative(second)
  );
}

export function hasEndorsement(text: string) {
  return (
    ENDORSEMENT.test(text) ||
    /\b(?:i (?:agree|support|second|back)|agreed|same here|in favor of|me too|works for me)\b/iu.test(
      text,
    )
  );
}

export function hasContrastiveSelf(text: string) {
  return CONTRASTIVE_SELF.test(text);
}

export function isVerifyQuestion(text: string) {
  return (
    text.normalize('NFKC').includes('?') &&
    (VERIFY_QUESTION.test(text) || /\b(?:confirm|verify|double[- ]check)\b/iu.test(text))
  );
}

const negative = (text: string) => /(?:\b(?:not|no|never|without)\b|n[’']t\b)/iu.test(text);

export function reportFeatures(before: string, after: string, similarity: number) {
  const terms = (text: string) =>
    (
      text
        .normalize('NFKC')
        .toLowerCase()
        .match(/[\p{L}\d]+/gu) ?? []
    )
      .filter(
        (t) =>
          !/^(?:an?|the|is|are|was|were|in|of|that|be|they|has|have|we|i|had|at|there|it|its|their|did|to|reports?|reported(?:ly)?|say|said|according)$/u.test(
            t,
          ),
      )
      .map((t) => t.replace(/(?<=[a-z]{4})(?:ed|es|s|e)$/u, ''));
  const common = (xs: string[], ys: string[]) => {
    const vocab = new Set(ys);
    return xs.filter((t) => vocab.has(t));
  };
  const a = terms(before);
  const b = terms(after);
  const left = common(a, b);
  const right = common(b, a);
  const replacements = Math.min(a.length - left.length, b.length - right.length);
  const words = (xs: string[]) => xs.filter((t) => !/^\d+$/u.test(t));
  const from = words(left);
  const to = words(right);
  return [
    2 * similarity - 1,
    meetingTextOverlap(before, after),
    Number(after.includes('?')),
    Number(/\b(?:verify|confirm|check|double-check)\b/iu.test(after)),
    Number(negative(before) !== negative(after)),
    left.length / Math.max(a.length, 1),
    right.length / Math.max(b.length, 1),
    Number(replacements === 0),
    Number(replacements === 1),
    Number(a.length === b.length),
    Number(left.join(' ') !== right.join(' ')),
    Number(from.join(' ') !== to.join(' ')),
    Number(from[0] !== to[0]),
    Number(from.at(-1) !== to.at(-1)),
    Number(a[0] === b[0]),
    Number(a.at(-1) === b.at(-1)),
  ];
}

export function hasExplicitDissent(text: string) {
  return (
    EXPLICIT_DISSENT.test(text) ||
    /걱정(?:됩니다|돼요)|\b(?:i disagree|i object|i oppose)\b/iu.test(text)
  );
}

export function isDirectionSwap(first: string, second: string) {
  const left = DIRECTION_PHRASE.exec(first);
  const right = DIRECTION_PHRASE.exec(second);
  if (!left || !right) {
    const route = /\bfrom (?:the )?([\p{L}-]+) to (?:the )?([\p{L}-]+)/u;
    const a = route.exec(first.toLowerCase());
    const b = route.exec(second.toLowerCase());
    return !!a && !!b && a[1] === b[2] && a[2] === b[1] && a[1] !== a[2];
  }
  const a1 = left[1]!.slice(0, 2);
  const a2 = left[2]!.slice(0, 2);
  const b1 = right[1]!.slice(0, 2);
  const b2 = right[2]!.slice(0, 2);
  return a1 === b2 && a2 === b1 && a1 !== a2;
}

export function diffSpans(first: string, second: string): [string, string, number] {
  const a = first.trim();
  const b = second.trim();
  const limit = Math.min(a.length, b.length);
  let i = 0;
  let j = 0;
  while (i < limit && a[i] === b[i]) i++;
  while (j < limit - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
  let a0 = i;
  let b0 = i;
  while (a0 > 0 && !/\s/.test(a[a0 - 1]!)) a0--;
  while (b0 > 0 && !/\s/.test(b[b0 - 1]!)) b0--;
  let a1 = a.length - j;
  let b1 = b.length - j;
  while (a1 < a.length && !/\s/.test(a[a1]!)) a1++;
  while (b1 < b.length && !/\s/.test(b[b1]!)) b1++;
  return [a.slice(a0, a1).trim(), b.slice(b0, b1).trim(), (i + j) / Math.max(1, limit)];
}

function measurements(text: string) {
  const normalized = text.normalize('NFKC').toLowerCase().replaceAll('−', '-');
  return Array.from(normalized.matchAll(quantity), (match) => ({
    value: match[1]!.replace(/[\s,]/gu, '') + (match[2] ?? ''),
    unit: match[2] ?? '',
    match,
  }));
}

function differentAmounts(first: string, second: string) {
  const [a, extraA] = measurements(first);
  const [b, extraB] = measurements(second);
  if (!a || !b || extraA || extraB || a.unit !== b.unit || a.value === b.value) return;
  return [a.value, b.value];
}

export function revisesMeasurement(text: string, board: NoteCard[]) {
  if (!/\d/u.test(text) || text.normalize('NFKC').includes('?')) return false;
  const frame = (s: string) =>
    meetingTextKey(s.normalize('NFKC').toLowerCase().replaceAll('−', '-').replace(quantity, ' 0 '));
  const pattern = frame(text);
  return board.some(
    (card) => card.kind === 'unverified' && /\d/u.test(card.text) && frame(card.text) === pattern,
  );
}

export function meetingQuantities(text: string) {
  return measurements(text).map(({ value }) => value);
}

export function proposalFeatures(
  first: string,
  last: string,
  similarity: number,
  multiReply: boolean,
) {
  if (!multiReply) return [1, 1, 1, 1, 2, 1, 0];
  const a = meetingQuantities(first);
  const b = meetingQuantities(last);
  const changed = Number(a.length > 0 && b.length > 0 && a.join(' ') !== b.join(' '));
  const [prefix, suffix] = prefixSuffixRatio(first, last);
  const dice = meetingTextOverlap(first, last);
  return [similarity, similarity * similarity, prefix, suffix, prefix + suffix, dice, changed];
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
  const latestBefore = before(latest.match);
  const latestAfter = after(latest.match);
  const storedAfter = after(stored.match);
  return {
    latest,
    stored,
    before: subject.length >= 2 && latestBefore.endsWith(subject),
    after: predicate.length === 3 && latestAfter.startsWith(predicate),
    winBefore: overlap(grams(latestBefore.slice(-10)), grams(subject.slice(-10))),
    winAfter: overlap(grams(latestAfter.slice(0, 8)), grams(storedAfter.slice(0, 8))),
  };
}

type QuantityComparison =
  | { value: string; check: 'direction' }
  | { value: string; check: 'outcome' | 'subject'; onBoard: string; inReply: string };

function compareClaim(
  incoming: Measurements,
  board: Measurements[],
): QuantityComparison | undefined {
  if (incoming.length !== 1 || incoming[0]?.match.input.includes('?')) return;
  const matches = board.map((card) => measurementMatch(incoming, card)).filter((m) => m !== null);
  const [match] = matches;
  if (!match || matches.length !== 1) return;
  if (isDirectionSwap(match.stored.match.input, match.latest.match.input))
    return { value: match.latest.value, check: 'direction' };
  if (match.before === match.after) return;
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

function sharedCard(incoming: Measurements, cards: NoteCard[], board: Measurements[]) {
  if (incoming.length !== 1 || incoming[0]?.match.input.includes('?')) return;
  const matches = board
    .map((card, index) => ({ card: cards[index]!, match: measurementMatch(incoming, card) }))
    .filter((entry) => entry.match !== null);
  const [only] = matches;
  if (!only?.match || matches.length !== 1) return;
  const onBoard = only.card.text.trim();
  if (!onBoard || compact(onBoard) === compact(incoming[0]!.match.input)) return;
  return {
    value: only.match.latest.value,
    onBoard: onBoard.slice(0, 160),
  };
}

export function meetingQuantityContext(replies: { text: string }[], cards: NoteCard[]) {
  const board = cards.map(({ text }) => measurements(text));
  const known = new Set(board.flat().map(({ value }) => value));
  if (!known.size)
    return { newQuantities: [], quantityComparison: undefined, sharedQuantityCard: undefined };
  const incoming = replies.flatMap(({ text }) => measurements(text));
  const values = incoming.map(({ value }) => value);
  const newQuantities = [...new Set(values.filter((value) => !known.has(value)))].slice(-12);
  const quantityComparison = replies.length === 1 ? compareClaim(incoming, board) : undefined;
  const sharedQuantityCard =
    replies.length === 1 && !newQuantities.length && !quantityComparison
      ? sharedCard(incoming, cards, board)
      : undefined;
  return { newQuantities, quantityComparison, sharedQuantityCard };
}

export function boardFeatures(
  message: string,
  last: string,
  document: Float32Array,
  reply: Float32Array,
  first: Float32Array,
  cards: (NoteCard & { vector: Float32Array })[],
) {
  if (!cards.length) return null;
  let bestIdx = 0;
  let bestSum = -Infinity;
  let cosDoc = -Infinity;
  let cosLast = -Infinity;
  let exact = 0;
  let diceLast = 0;
  let diceDoc = 0;
  let referenced = false;
  const lastKey = meetingTextKey(last);
  const lastAmounts = measurements(last);
  const allBoardQuantities = new Set<string>();
  const cardAmounts: Measurements[] = [];

  for (let i = 0; i < cards.length; i++) {
    const card = cards[i]!;
    const d = dot(document, card.vector);
    const l = dot(reply, card.vector);
    if (d + l > bestSum) {
      bestSum = d + l;
      bestIdx = i;
    }
    if (d > cosDoc) cosDoc = d;
    if (l > cosLast) cosLast = l;
    if (lastKey && lastKey === meetingTextKey(card.text)) exact = 1;
    diceLast = Math.max(diceLast, meetingTextOverlap(last, card.text));
    diceDoc = Math.max(diceDoc, meetingTextOverlap(message, card.text));
    const quantities = measurements(card.text);
    cardAmounts.push(quantities);
    for (const q of quantities) allBoardQuantities.add(q.value);
    if (lastAmounts.length && quantities.length)
      referenced ||= referencesEstimate(lastAmounts, quantities);
  }

  const best = cards[bestIdx]!;
  const bestAmounts = cardAmounts[bestIdx]!;
  const cosBestDoc = dot(document, best.vector);
  const cosBestLast = dot(reply, best.vector);
  const cosBestFirst = dot(first, best.vector);
  let meanNorm = 0;
  let meanDot = 0;
  for (let i = 0; i < first.length; i++) {
    const m = first[i]! + reply[i]!;
    meanNorm += m * m;
    meanDot += m * best.vector[i]!;
  }
  const cosMeanFirstLast = meanDot / Math.max(1e-6, Math.sqrt(meanNorm));
  const [preLast, sufLast] = prefixSuffixRatio(last, best.text);

  const setLast = new Set(lastAmounts.map(({ value }) => value));
  const setCard = new Set(bestAmounts.map(({ value }) => value));
  const comparable = setLast.size > 0 && setCard.size > 0;
  const exactSameQ = Number(
    comparable && setLast.size === setCard.size && [...setLast].every((v) => setCard.has(v)),
  );
  const hasNewQ = Number(comparable && [...setLast].some((v) => !setCard.has(v)));
  const hasUnseenQ = Number(
    setLast.size > 0 &&
      allBoardQuantities.size > 0 &&
      [...setLast].some((v) => !allBoardQuantities.has(v)),
  );
  const structured = Number(
    ['agreement', 'dissent', 'unverified', 'issue', 'decision point'].includes(best.kind),
  );
  const match = measurementMatch(lastAmounts, bestAmounts);
  const singleShared = Number(match !== null);
  const exactBefore = Number(match?.before ?? false);
  const exactAfter = Number(match?.after ?? false);
  const oneSide = Number(match !== null && match.before !== match.after);
  const bothSides = Number(match !== null && match.before && match.after);
  const winBefore = match?.winBefore ?? 0;
  const winAfter = match?.winAfter ?? 0;
  const words = (text: string) => text.trim().split(/\s+/).filter(Boolean);
  const sharedQuantitySpans = match
    ? {
        beforeLast: words(match.latest.match.input.slice(0, match.latest.match.index))
          .slice(-3)
          .join(' '),
        afterLast: words(
          match.latest.match.input.slice(match.latest.match.index + match.latest.match[0].length),
        )
          .slice(0, 3)
          .join(' '),
        beforeCard: words(match.stored.match.input.slice(0, match.stored.match.index))
          .slice(-3)
          .join(' '),
        afterCard: words(
          match.stored.match.input.slice(match.stored.match.index + match.stored.match[0].length),
        )
          .slice(0, 3)
          .join(' '),
      }
    : null;

  return {
    referenced,
    bestCardKind: best.kind,
    bestCardVector: best.vector,
    bestCardText: best.text,
    exactSameQuantity: exactSameQ > 0 && hasNewQ === 0 && hasUnseenQ === 0,
    singleShared: singleShared > 0,
    oneSide: oneSide > 0,
    cosBestLast,
    diceLast,
    sharedQuantitySpans,
    raw: [
      exact,
      2 * cosDoc - 1,
      2 * cosLast - 1,
      2 * cosBestDoc - 1,
      2 * cosBestLast - 1,
      2 * cosBestFirst - 1,
      2 * cosMeanFirstLast - 1,
      diceLast,
      diceDoc,
      preLast + sufLast,
      exactSameQ,
      hasNewQ,
      hasUnseenQ,
      structured,
      singleShared,
      exactBefore,
      exactAfter,
      oneSide,
      bothSides,
      winBefore,
      winAfter,
      Math.abs(winBefore - winAfter),
      Math.min(winBefore, winAfter),
    ],
  };
}
