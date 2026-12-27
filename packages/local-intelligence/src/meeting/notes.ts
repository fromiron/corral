import { MeetingNoteAction } from '@corral/contracts';
import { coefficients, dot, embeddingSize } from './linear.ts';
import {
  boardFeatures,
  diffSpans,
  hasClaimPolarityFlip,
  hasContrastiveSelf,
  hasEndorsement,
  hasExplicitDissent,
  isDirectionSwap,
  isExactBoardDuplicate,
  isVerifyQuestion,
  type NoteCard,
  proposalFeatures,
  relevantCards,
  replyFeatures,
} from './note-features.ts';
import weights from './secretary-ko.json' with { type: 'json' };

export interface NoteContext {
  replies: { speaker: string; text: string }[];
  board: NoteCard[];
  userMessage?: string;
}

const zero4 = [0, 0, 0, 0];
const zeroVec = new Float32Array(embeddingSize);
const labels = weights.action.actions.map((value) => MeetingNoteAction.parse(value));
const actionRows = coefficients(
  weights.action.coefficients,
  weights.action.scale,
  1 + embeddingSize * 3 + 8,
);
const clarification = coefficients(
  weights.clarification.coefficients,
  [weights.clarification.scale],
  1 + embeddingSize * 2 + 3,
)[0]!;
const agreementGuard = coefficients(
  weights.agreementGuard.coefficients,
  [weights.agreementGuard.scale],
  1 + embeddingSize * 3 + 23,
)[0]!;
const pairVote = coefficients(
  weights.pairVote.coefficients,
  [weights.pairVote.scale],
  1 + embeddingSize * 5 + 7,
)[0]!;
const dupBias = weights.duplicate.bias;
const dupWeights = weights.duplicate.weights;
const dupRescueMargin = weights.duplicate.rescueMargin;

export const noteEncoder = weights.encoder;

function actionProbs(
  document: Float32Array,
  last: Float32Array,
  user: Float32Array,
  speakers: number[],
  queryFlags: number[],
) {
  const logits = actionRows.map(
    (row) =>
      row[0]! +
      dot(document, row, 1) +
      dot(last, row, 1 + embeddingSize) +
      dot(user, row, 1 + embeddingSize * 2) +
      dot(speakers, row, 1 + embeddingSize * 3) +
      dot(queryFlags, row, 1 + embeddingSize * 3 + 4),
  );
  const peak = Math.max(...logits);
  const exps = logits.map((v) => Math.exp(v - peak));
  const total = exps.reduce((sum, v) => sum + v, 0);
  return exps.map((v) => v / total);
}

function vecCosine(a: number[], b: number[]) {
  let num = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    num += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return num / Math.max(1e-6, Math.sqrt(na) * Math.sqrt(nb));
}

function argmax(values: number[]) {
  let best = 0;
  for (let i = 1; i < values.length; i++) if (values[i]! > values[best]!) best = i;
  return best;
}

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
  if (isExactBoardDuplicate(input.replies, input.board))
    return [{ action: 'skip' as const, score: 1 }];

  const firstText = input.replies[0]!.text.trim();
  const multiReply = input.replies.length >= 2;
  const last = await read(latest);
  const first = multiReply ? await read(firstText) : last;
  const userText = [...(input.userMessage ?? '').trim()].slice(0, 300).join('');
  const user = userText.length >= 2 ? await read(userText) : zeroVec;

  const cards = [];
  for (const card of relevantCards(input.board, message, latest)) {
    const text = card.text.trim();
    if (text) cards.push({ kind: card.kind, text, vector: await read(text) });
  }

  const authors = input.replies.map((reply) => reply.speaker);
  const { question, multiple, speakers, claim, queryFlags } = replyFeatures(
    authors,
    latest,
    firstText,
  );
  const probs = actionProbs(document, last, user, speakers, queryFlags);
  let pred = argmax(probs);
  if (labels[pred] === 'agreements' && !multiple) pred = labels.indexOf('defer');

  const board = boardFeatures(message, latest, document, last, first, cards);
  const clarifyScore =
    clarification[0]! +
    dot(document, clarification, 1) +
    dot(last, clarification, 1 + embeddingSize) +
    dot(claim, clarification, 1 + embeddingSize * 2);
  const clarify = Boolean(board?.referenced && clarifyScore > 0);
  if (labels[pred] === 'unverifiedFacts' && clarify) pred = labels.indexOf('defer');

  if (board) {
    const pLast = actionProbs(last, last, zeroVec, zero4, zero4);
    const pCard = actionProbs(board.bestCardVector, board.bestCardVector, zeroVec, zero4, zero4);
    let actL1 = 0;
    for (let i = 0; i < pLast.length; i++) actL1 += Math.abs(pLast[i]! - pCard[i]!);
    const dupFeatures = [
      ...board.raw,
      vecCosine(pLast, pCard),
      actL1,
      Number(argmax(pLast) === argmax(pCard)),
      vecCosine(probs, pCard),
      ...probs,
      ...claim,
      Number(multiple),
      Number(board.referenced),
      Number(clarifyScore > 0),
    ];
    const dupLogit = dupBias + dot(dupFeatures, dupWeights);
    let isDup = dupLogit >= 0;
    const verifyQ = isVerifyQuestion(latest);
    const polarityFlip = hasClaimPolarityFlip(board.bestCardText, latest);
    const borderlineSameQty =
      !isDup &&
      input.replies.length === 1 &&
      board.exactSameQuantity &&
      board.singleShared &&
      !board.oneSide &&
      !polarityFlip &&
      (!question || verifyQ) &&
      ((board.cosBestLast >= 0.87 && dupLogit >= dupRescueMargin) ||
        (board.cosBestLast >= 0.92 && board.diceLast >= 0.55 && verifyQ));
    if (borderlineSameQty && board.sharedQuantitySpans) {
      const { beforeLast, beforeCard, afterLast, afterCard } = board.sharedQuantitySpans;
      const spanCos = async (a: string, b: string) => {
        const left = [...a.trim()].slice(0, 300).join('');
        const right = [...b.trim()].slice(0, 300).join('');
        if (left.length < 2 || right.length < 2) return board.cosBestLast;
        return dot(await read(left), await read(right));
      };
      const semMin = Math.min(
        await spanCos(beforeLast, beforeCard),
        await spanCos(afterLast, afterCard),
      );
      if (
        (board.cosBestLast >= 0.87 && semMin >= 0.84 && dupLogit >= dupRescueMargin) ||
        (board.cosBestLast >= 0.92 && board.diceLast >= 0.55 && verifyQ && semMin >= 0.88)
      )
        isDup = true;
    }
    if (isDup && polarityFlip) isDup = false;
    if (isDup) return [{ action: 'skip' as const, score: 1 }];
  }

  if (labels[pred] === 'agreements' && multiple) {
    const simFirstLast = dot(first, last);
    const pair = proposalFeatures(firstText, latest, simFirstLast, multiReply);
    const pFirst = actionProbs(first, first, zeroVec, zero4, zero4);
    const pLast = actionProbs(last, last, zeroVec, zero4, zero4);
    const agScore =
      agreementGuard[0]! +
      dot(document, agreementGuard, 1) +
      dot(last, agreementGuard, 1 + embeddingSize) +
      dot(first, agreementGuard, 1 + embeddingSize * 2) +
      dot(pair, agreementGuard, 1 + embeddingSize * 3) +
      dot(pFirst, agreementGuard, 1 + embeddingSize * 3 + 7) +
      dot(pLast, agreementGuard, 1 + embeddingSize * 3 + 13) +
      dot(queryFlags, agreementGuard, 1 + embeddingSize * 3 + 19);
    if (agScore < 0) {
      const alt = [...probs];
      alt[pred] = -1;
      const skipIdx = labels.indexOf('skip');
      if (!board && alt[skipIdx]! < 0.3) alt[skipIdx] = -1;
      pred = argmax(alt);
    } else if (input.replies.length === 2) {
      let pvScore =
        pairVote[0]! +
        dot(document, pairVote, 1) +
        dot(last, pairVote, 1 + embeddingSize) +
        dot(first, pairVote, 1 + embeddingSize * 2) +
        dot(pair, pairVote, 1 + embeddingSize * 5);
      const prodOff = 1 + embeddingSize * 3;
      const diffOff = 1 + embeddingSize * 4;
      for (let i = 0; i < embeddingSize; i++) {
        pvScore += first[i]! * last[i]! * pairVote[prodOff + i]!;
        pvScore += Math.abs(first[i]! - last[i]!) * pairVote[diffOff + i]!;
      }
      if (pvScore < 0) pred = labels.indexOf('decisionPoints');
    }
    if (labels[pred] === 'agreements' && input.replies.length === 2 && !hasEndorsement(latest)) {
      const decisionIdx = labels.indexOf('decisionPoints');
      if (isDirectionSwap(firstText, latest)) {
        pred = decisionIdx;
      } else {
        const [diffA, diffB, cov] = diffSpans(firstText, latest);
        const spanA = [...diffA].slice(0, 300).join('');
        const spanB = [...diffB].slice(0, 300).join('');
        let diffDrop = 0;
        if (cov >= 0.55 && spanA.length >= 2 && spanB.length >= 2 && spanA !== spanB) {
          diffDrop = Math.max(0, simFirstLast - dot(await read(spanA), await read(spanB)));
        }
        if (
          (cov >= 0.8 && simFirstLast >= 0.95 && diffDrop >= 0.02) ||
          (cov >= 0.55 && diffDrop >= 0.08)
        )
          pred = decisionIdx;
        else if (hasContrastiveSelf(latest) && simFirstLast < 0.9) pred = decisionIdx;
      }
    }
  }

  const dissentIdx = labels.indexOf('remainingDissent');
  if (labels[pred] === 'defer' && hasExplicitDissent(latest) && probs[dissentIdx]! >= 0.12) {
    pred = dissentIdx;
  }

  return labels
    .map((action, index) => ({
      action,
      score: index === pred ? 1 + probs[index]! : probs[index]!,
    }))
    .sort((a, b) => b.score - a.score);
}
