import { createHash } from 'node:crypto';
import {
  type DecisionCancellation,
  type MeetingNoteAction,
  type MeetingSelectionInput,
  type MeetingSelectorResult,
  meetingJudgeHistory,
  type Scheduler,
} from '@corral/contracts';
import type { Bundle } from '../bundle.ts';
import type { EmbedRequest, EmbedTask } from '../engine/engine.ts';
import { coefficients, dot, embeddingSize } from './linear.ts';
import { type NoteContext, noteEncoder, rankContext } from './notes.ts';
import english from './participant-en.json' with { type: 'json' };
import participant from './participant-ko.json' with { type: 'json' };

export const MEETING_PREPROCESS_VERSION = 'meeting-text-v2';
/** The share of a score that comes from name and role; the rest is the person's own turns. */
const ROLE_WEIGHT = 0.25;
/** Enough for a six-person meeting's roles and history several times over. */
const CACHED_VECTORS = 512;

const clean = (text: string) => [...text.trim()].slice(0, 1800).join('');

function meetingLanguage(text: string) {
  if (/\p{Script=Hangul}/u.test(text)) return 'ko';
  return /[a-z]{2}/iu.test(text) &&
    !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)
    ? 'en'
    : null;
}

/** The message, then each participant's name, aliases, role and the turns they posted. */
export function meetingTexts(input: MeetingSelectionInput) {
  const { history, lastSpeaker } = meetingJudgeHistory(input);
  const allowed = new Set(input.participants.map((person) => person.participantId));
  const firstSpeaker =
    history.find((turn) => turn.participantId !== null && allowed.has(turn.participantId))
      ?.participantId ?? null;
  return {
    firstSpeaker,
    lastSpeaker,
    message: clean(input.message),
    participants: input.participants.map((person) => ({
      participantId: person.participantId,
      role: clean(
        [person.name, ...(person.aliases ?? []), person.role, person.prompt]
          .filter((part) => part?.trim())
          .join('\n'),
      ),
      turns: history
        .filter((turn) => turn.participantId === person.participantId)
        .map((turn) => clean(turn.text))
        .filter(Boolean),
    })),
  };
}

interface ParticipantSimilarity {
  participantId: string;
  role: number | null;
  history: number | null;
}

/**
 * Each participant's score from role and history similarity. Someone without turns has
 * `history: null` and stands on their role, or whoever spoke first would keep every turn; someone
 * without a role has `role: null` and stands on their turns. Who answers is the policy's call.
 */
export function blendedScores(scores: ParticipantSimilarity[]): MeetingSelectorResult['scores'] {
  return scores.map(({ participantId, role, history }) => ({
    participantId,
    score:
      role === null
        ? (history ?? 0)
        : history === null
          ? role
          : ROLE_WEIGHT * role + (1 - ROLE_WEIGHT) * history,
  }));
}

const intent = coefficients(
  participant.intent.coefficients,
  participant.intent.scale,
  embeddingSize + 8,
);
const closing = coefficients(
  participant.closing.coefficients,
  [participant.closing.scale],
  embeddingSize + 2,
)[0]!;
const englishIntent = coefficients(
  english.intent.coefficients,
  english.intent.scale,
  embeddingSize + 1,
);

function englishAddressee(message: string) {
  const subject =
    /^(?:(?:thanks|thank you)[!.,]?\s+)?(?:(?:can|could|would|will|please)\s+)?(?:the\s+)?(last|previous|same|other|another|different)\s+(?:participant|speaker|person)\b(?!['’]s)/iu.exec(
      message,
    );
  if (subject) {
    const last = /^(?:last|previous|same)$/iu.test(subject[1]!);
    const excluded =
      /^[,\s]*(?:please\s+)?(?:sit (?:this|that)(?: one| turn)? out|step aside|stand down|(?:wait and )?let (?:someone else|(?:the )?other (?:speaker|participant|person)) (?:answer|respond|speak))\b/iu.test(
        message.slice(subject[0].length),
      );
    return last === excluded ? 'other' : 'last';
  }
  if (
    /\b(?:from|could|can|will|would) (?:the (?:person|one|participant) who|whoever) (?:did not|didn['’]t) (?:just (?:speak|answer|respond|reply)|(?:speak|answer|respond|reply) last)\b/iu.test(
      message,
    ) ||
    /\bhear from (?:the )?(?:listener|(?:one|person) who (?:was listening|stayed quiet|hasn['’]t spoken))\b/iu.test(
      message,
    )
  )
    return 'other';
  return null;
}

function inferredTurn(
  same: number,
  other: number,
  limits: { continueMargin: number; otherMargin: number },
  end = 0,
) {
  if (other - Math.max(0, same, end) > limits.otherMargin) return 'other';
  if (same - Math.max(0, other, end) <= limits.continueMargin) return 'topic';
  return same < limits.continueMargin + 2.5 ? 'likelyLast' : 'last';
}

function englishTurn(message: string, query: Float32Array) {
  const explicit = englishAddressee(message);
  if (explicit) return explicit;
  const [same, other, end] = englishIntent.map((row) => row[0]! + dot(query, row, 1)) as [
    number,
    number,
    number,
  ];
  if (end - Math.max(0, same, other) > english.intent.closingMargin) return 'close';
  return inferredTurn(same, other, english.intent, end);
}

const LAST_ANCHOR =
  '(?:방금|직전(?:에)?|바로\\s*전(?:에)?|바로\\s*앞(?:에서?)?|지금|마지막(?:으로|에)?|맨\\s*뒤(?:에)?|끝에|최근(?:에)?)';
const PERSON = '(?:분|사람|쪽|발언자|편|측|명|본인)';
const NEG_LAST = new RegExp(
  `(?:${LAST_ANCHOR}(?:\\s+\\S+){0,4}\\s*(?:안\\s*한|(?:지\\s*)?않(?:은|으신|았던|으셨던)|못\\s*한|아닌)\\s*${PERSON}` +
    `|${LAST_ANCHOR}(?:\\s+\\S+){0,3}\\s*(?:${PERSON}|발언|말)(?:은|는|을|를|도|이|가)?\\s*(?:말고|빼고|제외하고|대신|외에|아닌\\s*${PERSON})` +
    `|그\\s*분(?:은|는|을|를|도)?\\s*(?:말고|빼고|제외하고|대신|외에)` +
    `|(?:${LAST_ANCHOR}(?:\\s+\\S+){0,3}\\s*${PERSON}|발언하신\\s*분)(?:은|는)?\\s*(?:잠깐|잠시|우선|여기까지|먼저)?\\s*(?:잠깐만|잠시만)?\\s*(?:쉬|기다려|기다리|멈추|빠지|여기까지\\s*듣고|듣고\\s*계))`,
  'u',
);
const OTHER_BASE =
  '(?:다른\\s*(?:분들?|사람들?|쪽|팀원|참여자|동료|편|한\\s*(?:분|사람|명)|직군\\s*사람)|나머지\\s*(?:분들?|사람들?|쪽|한\\s*(?:분|사람|명))|옆(?:에\\s*있는)?\\s*(?:분|사람)|함께\\s*있는\\s*(?:분|사람)|상대(?:\\s*방|\\s*쪽|\\s*편)?|듣(?:고\\s*(?:있던|계신|계시던)|던)\\s*(?:분|사람|쪽)|반대편)';
const OTHER_NON_ADDR = new RegExp(
  `${OTHER_BASE}(?:` +
    `(?:의|\\s+)(?:의견|반론|시각|관점|입장|생각|지적|우려|제안|아이디어|안|말|얘기|이야기|결론|눈|반응)(?:을|를|에도|에|은|는|과|와|도|까지|부터|보다|에서|으로|로|중)?` +
    `|(?:이|가)\\s*(?:한\\s*말|낸\\s*의견|말한|제안한|질문하면|질문해도|반대하면|반대해도|물으면|물어보면|이해하기|해도\\s*될|볼\\s*때|보면|[^,.\\n]{1,14}(?:하면|해도|한다면|더라도))` +
    `|(?:은|는|들|들은|도)?\\s*(?:됐고|말고|빼고|제외하고|대신|보다|외에|에게도|한테도))`,
  'gu',
);
const OTHER_VIEW_REQ =
  /(?:(?:반대편|다른\s*편|상대(?:\s*방|\s*쪽|\s*편)?|나머지\s*한\s*(?:분|사람|명))\s*(?:의\s*)?(?:생각|의견|입장|시각|관점)(?:을|를|은|는|이)?\s*(?:들|들어|물어|궁금|얘기|말해|어때|어떠|뭐)|상대(?:\s*방|\s*쪽|\s*편)?\s*입장에서\s*(?:반박|반대|답|얘기|말해|설명))/u;
const OTHER_ADDR = new RegExp(
  `${OTHER_BASE}(?:이|가|은|는|께서|께|에게|한테|도|만|에서(?:는|도)|쪽에서|쪽이)?(?:\\s|,|\\.|!|\\?|$)`,
  'u',
);
const LAST_ADDR = new RegExp(
  `(?:${LAST_ANCHOR}(?:\\s+\\S+){0,3}\\s*(?:${PERSON}|입장)(?:이|가|은|는|께서|께|에게서|에게|한테서|한테|만|에서|에서도|의(?=.{0,30}(?:듣|들어|부탁|궁금)))?(?:\\s|,|\\.|!|\\?|$)` +
    `|${LAST_ANCHOR}(?:\\s+\\S+){0,2}\\s*(?:(?:하신|한|해\\s*주신|해\\s*준|그)\\s*)?(?:말|대답|설명|의견|생각|방법|제안|얘기|이야기|게|것)(?:을|를|은|는|에서|이|가|\\s+말고)?(?:\\s|,|$)` +
    `|당신(?:이|은|는)\\s)`,
  'u',
);
const FIRST_REF =
  /(?:처음(?:에)?|최초(?:에)?|맨\s*처음(?:에)?|첫\s*번째(?:로)?)\s*(?:말한|답한|제안한|얘기한|꺼낸|제시한|설명한|분|사람)/u;
const SWITCH_VERB =
  /(?:바꿔서|교대|차례(?:를|가)?\s*(?:넘|바)|넘겨서|넘어가서|이번엔\s*다른|이번에는\s*다른|주고받아)/u;
const ACTIVE_REQUEST =
  /(?:(?:주|봐|해)\s*(?:세요|세|줘|주실|주시겠|주시면|줄래|볼래)|(?:보|듣|들|알|묻|물어)\s*고\s*싶|부탁(?:해요|드립|합|해)|질문\s*(?:있|하나|드릴)|넘길게요|넘겨|한마디\s*해|의견(?:을|도)?\s*(?:줘|주세|들려|말해|내|듣고)|생각(?:을|은|도)?\s*(?:말해|들려|알려|어때|어떠)|어떻게\s*(?:할|하|보|생각)|어떨까|(?:다른|나머지|옆에\s*있는|동료)\s*(?:분|사람|쪽)|상대(?:방|쪽|편)\s*(?:은|이|가|의견|생각|입장)|(?:방금|직전|마지막)\s*(?:말한|말씀하신|답한|설명한|발언한)\s*(?:분|사람)|다만\s+)/u;
const REQUEST_ENDING =
  /(?:줘(?:요)?|달라|부탁(?:드립니다)?|바랍니다|줄래(?:요)?)(?=[\s.,!~。]|$)|\b(?:please|could you|can you|would you)\b/iu;
const SHORT_CLOSING_TAIL =
  /^(?:(?:다들|모두|둘\s*다|두\s*분)\s+)?(?:감사합니다|감사해요|감사했습니다|고맙습니다|고마워요?|수고(?:들)?\s*(?:하|많으)셨(?:습니다|어요|네요?)|수고(?:들)?\s*(?:했어(?:요)?|많았어(?:요)?)|고생(?:들)?\s*(?:하|많으)셨(?:습니다|어요|네요?)|고생(?:들)?\s*(?:했어(?:요)?|많았어(?:요)?)|편한\s*(?:저녁|밤|주말)\s*보내세요|(?:내일|다음에)\s*(?:또\s*)?(?:뵈어요|뵙겠습니다|만나요|봐요|봅시다|얘기하자)|(?:오늘은\s*)?(?:여기까지|이만|여기서|이쯤에서)\s*(?:하죠|할게요?|하겠습니다|마칠게요?|마치겠습니다|마치죠|마무리할게요?|마무리하죠|끝낼게요?|들어갈게요?|들어가\s*보겠습니다|나갈게요?|나간다)|(?:나\s*)?먼저\s*(?:갈게요?|나갈게요?|나간다))$/u;

function parseKoreanAddressee(message: string) {
  const m = message.normalize('NFKC').trim();
  const negLast = NEG_LAST.test(m);
  const withoutNeg = m.replace(new RegExp(NEG_LAST.source, 'gu'), ' [OTHER_NEG_LAST] ');
  const otherViewReq =
    OTHER_VIEW_REQ.test(withoutNeg) ||
    /다른\s*(?:분|사람|쪽)의\s*(?:생각|의견|입장|관점)(?:을|도)?\s*부탁/u.test(withoutNeg);
  const withoutObj = withoutNeg.replace(OTHER_NON_ADDR, ' [OTHER_OBJ] ');
  const otherAddr = otherViewReq || OTHER_ADDR.test(withoutObj);
  const lastAddr = LAST_ADDR.test(withoutObj.replace(OTHER_ADDR, ' [OTHER_ADDR] '));
  const firstRef = FIRST_REF.test(m) && !negLast && !otherAddr;
  const switchVerb = SWITCH_VERB.test(withoutObj);
  let turn: 'last' | 'other' | null = null;
  if (negLast || (otherAddr && !lastAddr)) turn = 'other';
  else if (!firstRef && lastAddr && !otherAddr) turn = 'last';
  return {
    turn,
    firstRef,
    vec: [
      Number(negLast),
      Number(lastAddr),
      Number(otherAddr),
      Number(firstRef),
      Number(switchVerb),
      Number(lastAddr && !negLast && !otherAddr),
      Number(negLast || (otherAddr && !lastAddr) || switchVerb),
    ],
  };
}

export function meetingTurnReference(message: string) {
  return meetingLanguage(message) === 'ko'
    ? parseKoreanAddressee(message).turn
    : englishAddressee(message);
}

function closingScore(vector: Float32Array) {
  return closing[0]! + dot(vector, closing, 1);
}

async function isLocalClosing(
  query: Float32Array,
  message: string,
  vector: (text: string, task?: EmbedTask) => Promise<Float32Array>,
) {
  const norm = message.normalize('NFKC').trim();
  if (norm.includes('?') || ACTIVE_REQUEST.test(norm) || REQUEST_ENDING.test(norm)) return false;
  const directive = norm.match(/[^.!~。\n]+해(?=\s*(?:[.,!~。]|$))/u)?.[0]?.trim();
  if (directive && closingScore(await vector(directive)) <= 0) return false;
  if (closingScore(query) > 0) return true;
  const sentences = norm
    .split(/[.!~。]+/u)
    .map((part) => part.trim())
    .filter((part) => part.length >= 3);
  if (sentences.length < 2) return false;
  const tail = sentences.at(-1)!;
  const normalizedTail = tail.replace(/[\s,、]+/gu, ' ').trim();
  if (SHORT_CLOSING_TAIL.test(normalizedTail)) return true;
  return closingScore(await vector(tail)) > 0.2;
}

function rankParticipants(
  scores: ParticipantSimilarity[],
  query: Float32Array,
  message: string,
  lastSpeaker: string,
  firstSpeaker: string | null,
  turn: ReturnType<typeof englishTurn> | null,
) {
  const base = blendedScores(scores);
  const selectOnly = (targetId: string) =>
    scores.map(({ participantId }) => ({
      participantId,
      score: Number(participantId === targetId),
    }));
  const excludeLast = () =>
    base.map(({ participantId, score }) => ({
      participantId,
      score: participantId === lastSpeaker ? -1 : score,
    }));
  if (!turn) {
    const addr = parseKoreanAddressee(message);
    if (addr.firstRef && firstSpeaker) return selectOnly(firstSpeaker);
    const scoreRow = (row: Float64Array) =>
      row[0]! + dot(query, row, 1) + dot(addr.vec, row, 1 + embeddingSize);
    turn =
      addr.turn ?? inferredTurn(scoreRow(intent[0]!), scoreRow(intent[1]!), participant.intent);
  }
  if (turn === 'other') return excludeLast();
  if (turn === 'last') return selectOnly(lastSpeaker);
  if (turn === 'likelyLast') {
    const [top, next] = base.toSorted((a, b) => b.score - a.score);
    if (!top || !next || top.participantId === lastSpeaker || top.score - next.score <= 0.03)
      return selectOnly(lastSpeaker);
  }
  return base;
}

/** The part of the embedding engine the selector uses. */
export interface MeetingEngine {
  readonly bundle?: Bundle;
  available(): true | string;
  embed(request: EmbedRequest, cancellation?: DecisionCancellation): Promise<Float32Array[]>;
}

const realTimers: Scheduler = {
  after(ms, fn) {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
};

export class LocalMeetingSelector {
  private readonly engine: MeetingEngine;
  private readonly release: string;
  private readonly timers: Scheduler;
  /** Keyed by a hash so that no meeting text stays in memory; oldest use goes first. */
  private readonly vectors = new Map<string, Float32Array>();

  constructor(engine: MeetingEngine, release: string, timers: Scheduler = realTimers) {
    this.engine = engine;
    this.release = release;
    this.timers = timers;
  }

  private supports(encoder: string, query: Float32Array) {
    return this.engine.bundle?.models.meeting.sha256 === encoder && query.length === embeddingSize;
  }

  private cacheKey(task: EmbedTask, text: string) {
    return createHash('sha256')
      .update(`${task}\0${MEETING_PREPROCESS_VERSION}\0${this.release}\0${text}`)
      .digest('hex');
  }

  private async vector(
    text: string,
    cancellation: DecisionCancellation,
    task: EmbedTask = 'classification',
  ) {
    if (cancellation.aborted) throw new Error('meeting analysis cancelled');
    const key = this.cacheKey(task, text);
    const known = this.vectors.get(key);
    if (known) {
      this.vectors.delete(key);
      this.vectors.set(key, known);
      return known;
    }
    const [vector] = await this.engine.embed(
      { texts: [text], task, overflow: 'truncate' },
      cancellation,
    );
    if (!vector || !vector.every(Number.isFinite)) throw new Error('unusable meeting embedding');
    this.vectors.set(key, vector);
    if (this.vectors.size > CACHED_VECTORS) {
      for (const oldest of this.vectors.keys()) {
        this.vectors.delete(oldest);
        break;
      }
    }
    return vector;
  }

  private async compare<T>(
    message: string,
    rank: (
      query: Float32Array,
      vector: (text: string, task?: EmbedTask) => Promise<Float32Array>,
    ) => Promise<T>,
    parent?: DecisionCancellation,
  ): Promise<T | null> {
    if (!message || parent?.aborted || this.engine.available() !== true) return null;
    const abort = new AbortController();
    const off = parent?.onCancel(() => abort.abort());
    const stop = this.timers.after(1500, () => abort.abort());
    const cancellation: DecisionCancellation = {
      get aborted() {
        return abort.signal.aborted;
      },
      onCancel(fn) {
        abort.signal.addEventListener('abort', fn);
        return () => abort.signal.removeEventListener('abort', fn);
      },
    };
    try {
      const query = await this.vector(message, cancellation);
      const result = await rank(query, (text, task) => this.vector(text, cancellation, task));
      return abort.signal.aborted ? null : result;
    } catch {
      return null;
    } finally {
      stop();
      off?.();
    }
  }

  rankNotes(
    message: string,
    examples: Partial<Record<MeetingNoteAction, string | string[]>>,
    cancellation: DecisionCancellation,
    context?: NoteContext,
  ) {
    return this.compare(
      clean(message),
      async (query, vector) => {
        const language = meetingLanguage(context?.replies.at(-1)?.text ?? message);
        if (context && language && this.supports(noteEncoder[language], query))
          return rankContext(message, query, vector, context, language);
        const scores = [];
        for (const action of Object.keys(examples) as MeetingNoteAction[]) {
          const value = examples[action];
          if (!value?.length) continue;
          const choices = typeof value === 'string' ? [value] : value;
          let score = -Infinity;
          for (const text of choices) score = Math.max(score, dot(query, await vector(text)));
          scores.push({ action, score });
        }
        return scores.sort((a, b) => b.score - a.score);
      },
      cancellation,
    );
  }

  /** Scores participants and reports `needsReply: 0` only on confident closings. */
  async select(input: MeetingSelectionInput): Promise<MeetingSelectorResult | null> {
    if (input.participants.length < 2) return null;
    const { message, participants, firstSpeaker, lastSpeaker } = meetingTexts(input);
    const described = input.participants.map((person) =>
      Boolean(person.prompt.trim() || person.role?.trim()),
    );
    // Without any role only turns tell people apart, and someone yet to speak has none to compare.
    if (!described.some(Boolean) && participants.some((person) => !person.turns.length))
      return null;
    return this.compare(message, async (query, vector) => {
      const language = meetingLanguage(message);
      const koreanClassifier = language === 'ko' && this.supports(participant.encoder, query);
      const turn =
        language === 'en' && this.supports(english.encoder, query)
          ? englishTurn(message, query)
          : null;
      if (
        (turn === 'close' &&
          !message.normalize('NFKC').includes('?') &&
          !REQUEST_ENDING.test(message)) ||
        (koreanClassifier && (await isLocalClosing(query, message, vector)))
      ) {
        return {
          scores: participants.map(({ participantId }, index) => ({
            participantId,
            score: Number(index === 0),
          })),
          needsReply: 0,
        };
      }
      const cached = (text: string, task: EmbedTask = 'classification') =>
        this.vectors.has(this.cacheKey(task, text));
      const uncachedClsRoles = participants.filter(
        ({ role }, index) => described[index] && !cached(role),
      ).length;
      const uncachedTurns = participants.reduce(
        (sum, person) => sum + person.turns.filter((turn) => !cached(turn)).length,
        0,
      );
      const coldLimit = uncachedClsRoles + uncachedTurns > 12;
      const uncachedDocRoles = participants.filter(
        ({ role }, index) => described[index] && !cached(role, 'document'),
      ).length;
      const uncachedDocTurns = participants.reduce(
        (sum, person) => sum + person.turns.filter((turn) => !cached(turn, 'document')).length,
        0,
      );
      const useRoleRetrieval =
        koreanClassifier &&
        described.some(Boolean) &&
        !coldLimit &&
        (uncachedDocRoles === 0 || uncachedClsRoles + uncachedTurns + uncachedDocRoles + 1 <= 14);
      const useHistRetrieval =
        koreanClassifier &&
        !coldLimit &&
        (uncachedDocTurns === 0 ||
          uncachedClsRoles +
            uncachedTurns +
            (useRoleRetrieval ? uncachedDocRoles : 0) +
            uncachedDocTurns +
            1 <=
            14);
      const retrievalQuery =
        useRoleRetrieval || useHistRetrieval ? await vector(message, 'query') : null;
      const { roleAlign, histAlign } = participant;

      const similarity = async (text: string) => dot(query, await vector(text));
      const scores: ParticipantSimilarity[] = [];
      for (const [index, { participantId, role, turns }] of participants.entries()) {
        // A name or alias alone says nothing about what someone can answer.
        let roleScore: number | null = null;
        if (described[index]) {
          const clsRole = await similarity(role);
          if (useRoleRetrieval && retrievalQuery) {
            const qdRole = dot(retrievalQuery, await vector(role, 'document'));
            const aligned = roleAlign.clsMean + (qdRole - roleAlign.qdMean) * roleAlign.qdScale;
            roleScore = (1 - roleAlign.qdBlend) * clsRole + roleAlign.qdBlend * aligned;
          } else {
            roleScore = clsRole;
          }
        }
        const keptTurns = coldLimit
          ? turns.filter((turn, turnIndex) => cached(turn) || turnIndex === turns.length - 1)
          : turns;
        const turnScores = [];
        const docTurnScores = [];
        for (const turn of keptTurns) {
          turnScores.push(await similarity(turn));
          if (useHistRetrieval && retrievalQuery) {
            docTurnScores.push(dot(retrievalQuery, await vector(turn, 'document')));
          }
        }
        let historyScore = turnScores.length ? Math.max(...turnScores) : null;
        if (historyScore !== null && docTurnScores.length) {
          const qdHist = Math.max(...docTurnScores);
          const aligned = histAlign.clsMean + (qdHist - histAlign.qdMean) * histAlign.qdScale;
          historyScore = (1 - histAlign.qdBlend) * historyScore + histAlign.qdBlend * aligned;
        }
        scores.push({
          participantId,
          role: roleScore,
          history: historyScore,
        });
      }
      if (lastSpeaker && (koreanClassifier || turn)) {
        return {
          scores: rankParticipants(scores, query, message, lastSpeaker, firstSpeaker, turn),
        };
      }
      return { scores: blendedScores(scores) };
    });
  }
}
