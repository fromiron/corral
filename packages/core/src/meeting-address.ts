import type { MeetingSelection } from '@corral/contracts';
import { type CallableParticipant, type ModelNames, meetingCallings } from './meeting-callings.ts';

// What a message itself says about who should answer. Only display names, aliases and model
// callings count, so the secretary is never addressed here. Anything unclear is left to the selector.

export interface MeetingAddress {
  /** Who the message asks; empty when it does not say. */
  participantIds: string[];
  /** Who the message rules out; nothing may call them for this message. */
  excluded: string[];
  exclusions: NonNullable<MeetingSelection['exclusions']>;
  everyone: boolean;
}

const escaped = (name: string) => name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

const MARK = {
  comma: '[,，、]',
  pause: '[,，、:：]',
  closing: '[\\s?？!！.。~…]',
  boundary: '(?=[\\s,，、.。:：!！?？~]|$)',
  letterBefore: '(?<![\\p{L}\\p{N}_])',
  notLatinOrHangulBefore: '(?<![\\p{Script=Latin}\\p{Script=Hangul}\\p{N}_])',
  honorific: '(?:さん|くん|君|ちゃん|様|さま)',
  join: '\\s*(?:,|，|、|/|&|이랑|랑|하고|와|과|및|と|や|\\band\\b)\\s*',
};
const CLOSING = '\\s*[.!~ㅋㅎ。！…]*$';

const LEAD_IN = new RegExp(
  [
    '^(?:(?:그럼|그러면|그런데|근데|그래서|그리고|아니|자|음|저기|일단|우선|이번엔|이번에는|이제|또|야|hey|hi|hello|ok|okay|so|and|well|yo)[,，、\\s]+',
    '(?:じゃあ|じゃ|では|それでは|それじゃ|ところで|さて|ねえ|ねぇ|あの|えっと|えーと|次に|今度は)[、,，\\s]*)+',
  ].join('|'),
  'iu',
);
const CALLED = new RegExp(`^(?:\\s*${MARK.pause}|${MARK.closing}*$)`, 'u');

const KO = {
  vocative: new RegExp(`^(?:이?[야아]${MARK.boundary}|\\s?(?:님|씨)${MARK.boundary})`, 'u'),
  topic: /^(?:이는|은|는|도)\s*/u,
  speaker: /^(?:(?:이|가|께서)\s*|\s+)/u,
  conditional: /^(?!(?:대?답|답변|말|설명|얘기|이야기)(?:하|해))\p{Script=Hangul}+면[\s,，、]/u,
  answer:
    /^(?:(?:대?답|답변|말|설명|얘기|이야기)해|알려|대?답\s?좀)(?:\s*(?:줘요?|주세요|봐요?|주라))?(?!\p{L})/u,
  view: /^(?:어때요?|어떄|어떠세요|어떻게\s*(?:생각|보시|봐)\S*|(?:동의|찬성|반대|추천)해(?:요|줘)?)[?？!！.。~…]*$/u,
  share: /^(?:의견|생각|한마디|답변)(?:을|를|씩|도)?\s*(?:줘|주세요|부탁|말해|들려|알려|해)/u,
  viewAsked:
    /^\s+(?:의견|생각|입장|견해|느낌|판단|선택|취향|추천|한마디|답|대답|답변)\s*(?:은|는|도)(?![\p{L}])/u,
  personal: /^(?:너는|넌|너도|너라면|네\s?생각|니\s?생각|(?:혹시\s+.*)?괜찮|정리해)/u,
  request: '봐|봐라|봐요|줘|주세요|주라|해라|하세요|할래|답해|말해',
  everyone: '(?:다들|너희|너네|니들|모두들?|각자|여러분)(?:은|는|도|이|가)?',
  others: '(?:나머지|다른\\s*(?:사람|분))(?:은|는|도)?',
  silence: /(?:(?:대답|답|말)(?:하지|은\s*하지)\s*마(?:세요|요)?|빠져(?:줘|주세요)?)(?!\p{L})/u,
};

const EN = {
  toldToAnswer:
    /^\s+(?:(?:(?:what|how|why) )?(?:do|did|are|have|can|could|would|will) you|your (?:take|thoughts?|opinion)|please|answer|tell|explain)\b/iu,
  askedWithQuestionMark:
    /^\s+(?:thoughts?|opinions?|any (?:thoughts|ideas|opinions|suggestions)|agree|disagree|right|is (?:it|that|this|there)|should we)(?![\p{L}\p{N}])/iu,
  answer:
    /^(?:what do you think|how do you feel|(?:any )?(?:thoughts?|opinions?)(?=\s*[?？])|(?:please )?(?:answer|respond|reply|speak|weigh in|share (?:your |their )?(?:thoughts|views|opinions)))\b/iu,
  everyone: '\\b(?:everyone|everybody|all of you|each of you|you all)\\b',
  others: '\\b(?:the others|the rest)\\b',
};

const JA = {
  honorific: new RegExp(`^${MARK.honorific}`, 'u'),
  topic: /^\s*[はも]\s*/u,
  viewAsked: /^\s*の\s*(?:意見|考え|感想|見解|立場|おすすめ|オススメ|お勧め|好み|答え)\s*[はも]/u,
  answer:
    /^(?:どう(?:ですか|考えますか)?|(?:どう|そう)思(?:う|いますか)|(?:の?(?:意見|考え|感想)を?)?(?:ください|教えて|聞かせて)|答えて|説明して|話して|言って|賛成|反対|同意)(?:ください)?[?？!！.。~…]*$/u,
  request: 'て|で|ください|お願い|お願いします',
  everyone: '(?:みんな|みなさん|皆さん|皆様|みなさま|全員|各自)[はもが]?',
  others: '(?:他の|ほかの|の)(?:人|方|みんな|皆さん)[はも]?|残りは?|は',
  silence: /(?:答えないで|答えなくて(?:いい)?|返事しないで|黙って)(?!\p{L})/u,
};

const REQUEST = new RegExp(`(?:${KO.request}|${JA.request})${CLOSING}`, 'u');
const GROUP = new RegExp(`^(?:${KO.everyone}|${JA.everyone}|${EN.everyone})`, 'iu');
const AFTER_TOPIC = new RegExp(`(?<=[\\s,，、])${KO.everyone}`, 'gu');
const OTHERS = new RegExp(`^(?:${KO.others}|${JA.others}|${EN.others})`, 'iu');
const THINK = new RegExp(`^what (?:does|do) ${EN.everyone}\\s+think\\b`, 'iu');
const CAN_EVERYONE = new RegExp(`^(?:can|could|will|would) ${EN.everyone}\\s+`, 'iu');
const afterPause = (text: string) => text.replace(/^[\s,，、:：]+/u, '');
const asksForReply = (text: string) =>
  KO.answer.test(text) ||
  KO.view.test(text) ||
  KO.share.test(text) ||
  EN.answer.test(text) ||
  JA.answer.test(text);

function asksView(text: string) {
  const view = KO.viewAsked.exec(text) ?? JA.viewAsked.exec(text);
  if (!view) return false;
  const question = text.slice(view[0].length).trimStart();
  return (
    /^(?:[?？]+|(?:뭐야|뭐예요|뭐에요|뭔데|뭐지)[?？]*)$/u.test(question) ||
    KO.view.test(question) ||
    JA.answer.test(question)
  );
}

const POLITE_END = /^(?:(?:해\s*)?(?:주세요|줘요?)|please)?[.!。！]*$/iu;
const directlyAsks = (after: string) => asksForReply(afterPause(after)) || asksView(after);

function asksGroup(text: string, group = GROUP) {
  const subject = group.exec(text);
  if (!subject) return false;
  const after = text.slice(subject[0].length);
  if (directlyAsks(after)) return true;
  const request = afterPause(after);
  if (group === OTHERS && asksGroup(request)) return true;
  if (after.startsWith('の')) return false;
  for (const { index } of request.matchAll(/(?<=[\sはを])/gu)) {
    const predicate = request.slice(index);
    if (KO.view.test(predicate) || JA.answer.test(predicate)) return true;
  }
  return false;
}

function callsEveryone(text: string) {
  if (THINK.test(text) || asksGroup(text) || asksGroup(text, CAN_EVERYONE)) return true;
  // A request can follow its topic, as in “배포해도 될지 각자 의견 줘”.
  for (const match of text.matchAll(AFTER_TOPIC))
    if (directlyAsks(text.slice(match.index + match[0].length))) return true;
  return false;
}

function callsFirstName(after: string) {
  if (CALLED.test(after) || KO.vocative.test(after) || EN.toldToAnswer.test(after)) return true;
  if (EN.askedWithQuestionMark.test(after) && /[?？]/u.test(after)) return true;
  if (asksView(after)) return true;
  const topic = KO.topic.exec(after) ?? JA.topic.exec(after);
  if (topic) {
    const predicate = after.slice(topic[0].length);
    return (
      /^[?？]+$/u.test(predicate) || /고프냐[?？!！.]*$/u.test(predicate) || asksForReply(predicate)
    );
  }
  const predicate = after.replace(KO.speaker, '');
  if (JA.answer.test(after)) return true;
  return (
    predicate !== after &&
    (asksForReply(predicate) ||
      (KO.personal.test(predicate) && (/[?？]/u.test(after) || REQUEST.test(after))))
  );
}

export function readMeetingAddress(
  text: string,
  participants: readonly CallableParticipant[],
  modelNames?: ModelNames,
): MeetingAddress {
  const callings = meetingCallings(participants, { modelNames });
  const name = callings.map(({ calling }) => escaped(calling)).join('|');
  const chain = `(?:${name})(?:${MARK.join}(?:${name}))*`;
  const idsIn = (written: string) => {
    const ids = new Set<string>();
    for (const [found] of written.toLowerCase().matchAll(new RegExp(name, 'giu')))
      ids.add(callings.find(({ calling }) => calling === found)!.participantId);
    return [...ids];
  };

  const startsWithChain = new RegExp(`^${chain}`, 'iu');
  const endsWithChain = new RegExp(
    `${MARK.comma}\\s*(${chain})(?:이?[야아]|\\s?(?:님|씨)|${MARK.honorific})?${MARK.closing}*$`,
    'iu',
  );
  const calledFirst = (sentence: string) => {
    const first = startsWithChain.exec(sentence)?.[0];
    if (!first) return [];
    const ids = idsIn(first);
    const after = sentence.slice(first.length).replace(JA.honorific, '');
    const together =
      ids.length > 1 && /^(?:이랑|랑|하고|와|과)\s/u.test(after) && REQUEST.test(after);
    return callsFirstName(after) || together ? ids : [];
  };

  const ruledOut = new RegExp(
    [
      `${MARK.letterBefore}(${chain})(?:\\s?(?:님|씨))?(?:\\s?(?:은|는|이|가|을|를|만|도))?\\s*(?:(?:말고|빼고|빼면|제외(?:하고)?)요?|빼(?=\\s*(?:주세요|줘))|없이|${KO.silence.source})`,
      `\\b(?:except(?:\\s+for)?|other than|besides|but not)\\s+(${chain})${MARK.boundary}`,
      `${MARK.notLatinOrHangulBefore}(${chain})${MARK.honorific}?\\s*(?:以外|抜きで?|を除いて|を除き|を除く|は除いて|なしで|[はも]?${JA.silence.source})`,
    ].join('|'),
    'giu',
  );
  const asked = new Set<string>();
  const excluded = new Set<string>();
  const exclusions: MeetingAddress['exclusions'] = [];
  let everyone = false;
  const sentences = text.normalize('NFC').split(/(?<=[.!?？！…])\s+|(?<=[。？！])|\n+/u);
  for (const whole of sentences) {
    const sentence = whole.trim().replace(LEAD_IN, '');
    if (!sentence) continue;
    const remaining = afterPause(
      sentence.replace(ruledOut, (phrase, ko, en, ja, index) => {
        const ids = idsIn(ko ?? en ?? ja);
        const tail = sentence.slice(index + phrase.length);
        const next = afterPause(tail);
        const without = afterPause(sentence.slice(0, index) + tail).replace(
          /[\s,，、]+(?=[.!?。？！]*$)/u,
          '',
        );
        const condition = /(?:없이|なしで)$/u.test(phrase) || (ko && KO.conditional.test(next));
        const group = asksGroup(next, OTHERS) || (!condition && callsEveryone(without));
        const correction =
          POLITE_END.test(next) && ((everyone && index === 0) || ids.some((id) => asked.has(id)));
        const explicit = KO.silence.test(phrase) || JA.silence.test(phrase) || correction;
        const reply = asksForReply(next) || asksGroup(next) || calledFirst(next).length > 0;
        if (!explicit && !group && !reply) return phrase;
        const participantIds = ids.filter((id) => !excluded.has(id));
        if (participantIds.length) exclusions.push({ participantIds, phrase });
        for (const id of participantIds) excluded.add(id);
        if (group) everyone = true;
        return ' ';
      }),
    );
    if (callsEveryone(remaining)) everyone = true;
    for (const id of calledFirst(remaining)) asked.add(id);
    const last = endsWithChain.exec(remaining)?.[1];
    if (last) for (const id of idsIn(last)) asked.add(id);
  }

  if (excluded.size >= participants.length)
    return { participantIds: [], excluded: [], exclusions: [], everyone: false };
  const conflict = [...asked].some((id) => excluded.has(id));
  const participantIds = conflict
    ? []
    : participants
        .map(({ participantId }) => participantId)
        .filter((id) => !excluded.has(id) && (everyone || asked.has(id)));
  return { participantIds, excluded: [...excluded], exclusions, everyone };
}
