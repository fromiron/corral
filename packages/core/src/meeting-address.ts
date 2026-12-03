import { type CallableParticipant, type ModelNames, meetingCallings } from './meeting-callings.ts';

// What a message itself says about who should answer. Only display names, aliases and model
// callings count, so the secretary is never addressed here. Anything unclear is left to the selector.

export interface MeetingAddress {
  /** Who the message asks; empty when it does not say. */
  participantIds: string[];
  /** Who the message rules out; nothing may call them for this message. */
  excluded: string[];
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
  topic: /^(?:이는|은|는|도)/u,
  toldToAnswer:
    /^(?:(?:이|가|께서)\s*|\s+)(?:답해|답변해|답\s?좀|대답(?:해|하|\s?좀)|말해|설명해|얘기해|이야기해|알려|정리해)/u,
  viewAsked:
    /^\s+(?:의견|생각|입장|견해|느낌|판단|선택|취향|추천|한마디|답|대답|답변)\s*(?:은|는|도)(?![\p{L}])/u,
  askedOutright:
    /^\s+(?:어때|어떄|어떻|어떨|어땠|뭐|뭘|뭔|무슨|무엇|어느|어떤|어디|언제|왜|혹시|너는|넌|너도|너라면|네\s?생각|니\s?생각|괜찮|(?:동의|찬성|반대|추천|가능)(?:해|하|할|합|함|이야|인가|\s?좀|\s*[?？]))/u,
  question: `냐|니|나요|까|까요|가요|죠|어때|어때요|어떄|어떻게|어떤가|뭐야|뭐예요|뭐에요|뭔데|뭐지`,
  request: `봐|봐라|봐요|줘|주세요|주라|해라|하세요|할래|답해|말해`,
  opinion: /어때|어떄|어떻|생각|의견|한마디|동의|찬성|반대|추천|답해|대답|말해/u,
  everyoneFirst: /^(?:다들|너희|너네|니들)/u,
  allFirst: /^모두(?:들)?\s*(?:[,:]|어때|어떄|어떻|생각|의견|답|한마디|동의|찬성|반대|말해|얘기)/u,
  everyone: '각자|여러분',
  others: '나머지|다른\\s*(?:사람|분)',
  ruledOut: (chain: string) => [
    `${MARK.letterBefore}${chain}\\s*(?:은|는|이|가|을|를|만|도)?\\s*(?:말고|빼고|빼면|제외(?:하고)?|없이)`,
    `${MARK.letterBefore}${chain}\\s*(?:은|는|이|가)?\\s*(?:(?:대답|답|말)(?:하지|은\\s*하지)\\s*마\\S*|빠져\\S*)`,
  ],
};

const EN = {
  toldToAnswer:
    /^\s+(?:what|how|why|do you|did you|are you|have you|can you|could you|would you|will you|your|please|answer|tell|explain)\b/iu,
  askedWithQuestionMark:
    /^\s+(?:thoughts?|opinions?|any (?:thoughts|ideas|opinions|suggestions)|agree|disagree|right|is (?:it|that|this|there)|should we|which|who|where|when|does)(?![\p{L}\p{N}])/iu,
  opinion: /\b(?:what|how|why|think|thoughts?|opinions?|agree|disagree|answer|recommend)\b/iu,
  everyone: '\\b(?:everyone|everybody|all of you|each of you|you all)\\b',
  others: '\\b(?:the others|the rest)\\b',
  ruledOut: (chain: string) => [`\\b(?:except(?:\\s+for)?|other than|besides|but not)\\s+${chain}`],
};

const JA = {
  honorific: new RegExp(`^${MARK.honorific}`, 'u'),
  topic: /^\s*[はも]/u,
  viewAsked: /^\s*の\s*(?:意見|考え|感想|見解|立場|おすすめ|オススメ|お勧め|好み|答え)\s*[はも]/u,
  askedOutright:
    /^\s*(?:どう|どれ|どっち|どちら|どの|どこ|何|なに|いつ|なぜ|どうして|なんで|教えて|答えて|説明して|話して|言って|聞かせて|お願い|賛成|反対|同意)/u,
  question: 'ですか|ますか|でしょうか|かな',
  request: 'て|で|ください|お願い|お願いします',
  opinion: /どう|思う|思います|意見|考え|感想|賛成|反対|同意|おすすめ|教えて|答えて/u,
  everyone: 'みんな|みなさん|皆さん|皆様|みなさま|全員|各自',
  others:
    '他の(?:人|方|みんな|皆さん)|ほかの(?:人|方|みんな|皆さん)|残り|以外(?:は|の(?:人|方|みんな|皆さん))',
  ruledOut: (chain: string) => [
    `${MARK.notLatinOrHangulBefore}${chain}${MARK.honorific}?\\s*(?:以外|抜きで|抜き|を除いて|を除き|を除く|は除いて|なしで)`,
    `${MARK.notLatinOrHangulBefore}${chain}${MARK.honorific}?\\s*(?:は|も)?\\s*(?:答えないで|答えなくて(?:いい)?|返事しないで|黙って)`,
  ],
};

const QUESTION = new RegExp(`[?？]|(?:${KO.question}|${JA.question})${CLOSING}`, 'u');
const REQUEST = new RegExp(`(?:${KO.request}|${JA.request})${CLOSING}`, 'u');
const EVERYONE_ANYWHERE = new RegExp(`${KO.everyone}|${JA.everyone}|${EN.everyone}`, 'iu');
const THE_OTHERS = new RegExp(`${KO.others}|${JA.others}|${EN.others}`, 'iu');

const asksGroup = (sentence: string) =>
  QUESTION.test(sentence) ||
  KO.opinion.test(sentence) ||
  EN.opinion.test(sentence) ||
  JA.opinion.test(sentence);
const asksSomeone = (sentence: string) => asksGroup(sentence) || REQUEST.test(sentence);
const asksDirectly = (sentence: string) => QUESTION.test(sentence) || REQUEST.test(sentence);

const callsFirstName = (after: string, sentence: string) =>
  CALLED.test(after) ||
  KO.vocative.test(after) ||
  KO.toldToAnswer.test(after) ||
  EN.toldToAnswer.test(after) ||
  (EN.askedWithQuestionMark.test(after) && /[?？]/u.test(sentence)) ||
  ([KO.topic, KO.askedOutright, JA.topic, JA.askedOutright].some((rule) => rule.test(after)) &&
    asksSomeone(sentence)) ||
  ((KO.viewAsked.test(after) || JA.viewAsked.test(after)) && asksDirectly(sentence));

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

  const ruledOut = new RegExp(
    [...KO.ruledOut(chain), ...EN.ruledOut(chain), ...JA.ruledOut(chain)].join('|'),
    'giu',
  );
  const message = text.normalize('NFC');
  const excluded = new Set<string>();
  for (const [found] of message.matchAll(ruledOut)) for (const id of idsIn(found)) excluded.add(id);
  // Everyone ruled out says nothing usable about who should answer.
  if (excluded.size >= participants.length) return { participantIds: [], excluded: [] };

  const startsWithChain = new RegExp(`^${chain}`, 'iu');
  const endsWithChain = new RegExp(
    `${MARK.comma}\\s*(${chain})(?:이?[야아]|\\s?(?:님|씨)|${MARK.honorific})?${MARK.closing}*$`,
    'iu',
  );
  const asked = new Set<string>();
  let everyone = excluded.size > 0 && THE_OTHERS.test(message);
  const sentences = message
    .replace(ruledOut, (found) => (excluded.size ? ' ' : found))
    .split(/(?<=[.!?？！…])\s+|(?<=[。？！])|\n+/u);
  for (const whole of sentences) {
    const sentence = whole.trim().replace(LEAD_IN, '');
    if (!sentence) continue;
    if (
      (EVERYONE_ANYWHERE.test(sentence) && asksGroup(sentence)) ||
      (KO.everyoneFirst.test(sentence) && asksGroup(sentence)) ||
      KO.allFirst.test(sentence)
    )
      everyone = true;
    const first = startsWithChain.exec(sentence)?.[0];
    if (first) {
      const ids = idsIn(first);
      const after = sentence.slice(first.length).replace(JA.honorific, '');
      if (callsFirstName(after, sentence) || (ids.length > 1 && asksSomeone(sentence)))
        for (const id of ids) asked.add(id);
    }
    const last = endsWithChain.exec(sentence)?.[1];
    if (last) for (const id of idsIn(last)) asked.add(id);
  }

  if ([...asked].some((id) => excluded.has(id)))
    return { participantIds: [], excluded: [...excluded] };
  const participantIds = participants
    .map(({ participantId }) => participantId)
    .filter((id) => !excluded.has(id) && (everyone || asked.has(id)));
  return { participantIds, excluded: [...excluded] };
}
