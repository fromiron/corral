const PROBE_ONLY =
  /^(?:왜|왜요|어째서|어떻게|어떻게요|진짜|진짜요|정말|정말요|그래서|그래서요|why|why not|how|how so|how come|really|so|meaning|なぜ|どうして|なんで|本当|ほんと|つまり|それで)[\s?？!！.。~…ㅋㅎ]*$/iu;

const ASKS_FOR_MORE = new RegExp(
  [
    '자세히|더\\s*(?:알려|말해|설명|얘기|이야기|자세|구체)|구체적|예시|예를\\s*들|부연|이유가?\\s*뭐|근거가?\\s*뭐|왜\\s*그렇|왜\\s*그런|어째서',
    '\\b(?:more details?|in more detail|elaborate|expand on|tell me more|explain (?:that|it|why|more)|give (?:me )?an example|for example|what do you mean|why (?:is that|not|so)|how so)\\b',
    '詳しく|もう少し|もっと|具体的|例えば|たとえば|例を|理由は|根拠は|どういう意味|なぜそう|どうしてそう',
  ].join('|'),
  'iu',
);

const POINTS_BACK =
  /^(?:그거|그건|그게|그걸|그것|그중|그 중|방금|아까|それ|その|そっち|そこ|さっき|今の)|^(?:that|it|those)\b/iu;

export const isBareProbe = (message: string) => PROBE_ONLY.test(message.normalize('NFC').trim());

const THANKS =
  '(?:(?:다들 |모두 )?(?:감사합니다|고맙습니다|고마워요?|(?:수고|고생) ?(?:하|많으)셨(?:습니다|어요))|(?:thanks|thank you)(?: everyone| all)?|ありがとう(?:ございます)?)';
const FINISH =
  '(?:(?:오늘은 |오늘 회의는 |회의는 )?(?:여기까지(?: 할게요?| 하죠| 하겠습니다|입니다)?|(?:이만|여기서|이쯤에서) (?:마치겠습니다|마칠게요?|마치죠|마무리하죠|마무리하겠습니다|끝낼게요?)))';
const CLOSING = new RegExp(
  '^(?:(?:네|넵|예|그럼|확인했습니다|알겠습니다|알겠어요|ok|okay|understood|got it|はい|了解です) )*' +
    `(?:${THANKS}(?: (?:${FINISH}|that's all|for now))?|${FINISH}(?: ${THANKS})?)$`,
  'iu',
);

export function isClosing(message: string): boolean {
  const text = message
    .normalize('NFKC')
    .replace(/[\s.,!~…。、]+/gu, ' ')
    .trim();
  return CLOSING.test(text);
}

export function followsUp(message: string): boolean {
  const text = message.normalize('NFC').trim();
  return PROBE_ONLY.test(text) || ASKS_FOR_MORE.test(text) || POINTS_BACK.test(text);
}
