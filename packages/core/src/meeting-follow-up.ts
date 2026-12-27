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
  '(?:(?:다들 |모두 |둘 다 |두 분 )?(?:감사합니다|감사해요|고맙습니다|고마워요?|고맙네|(?:수고|고생)(?:들)? ?(?:하|많으)셨(?:습니다|어요|네요?)|(?:수고|고생)(?:들)? ?(?:했어(?:요)?|많았어(?:요)?|하셨어(?:요)?)|애쓰셨(?:습니다|어요))|(?:thanks|thank you)(?: everyone| all)?|ありがとう(?:ございます|ございました)?)';
const FINISH =
  '(?:今日はここまで|(?:오늘은 |오늘 회의는 |오늘 대화는 |회의는 |일단 |답은 )?(?:여기까지(?: 할게요?| 하죠| 하겠습니다|입니다|예요|에요)?|회의(?:를)? (?:마칠게요?|끝낼게요?|마치겠습니다)|(?:이만|여기서|이쯤에서|여기서 이만) (?:마치겠습니다|마칠게요?|마치죠|마쳐요|마치자|마무리하죠|마무리하겠습니다|마무리할게요?|끝낼게요?|끝내죠|접자|갈게요?|나갈게요?)|(?:나 )?(?:이만|먼저) (?:갈게요?|나갈게요?|나가겠습니다|나간다)|(?:그만하자|마무리할게요?)|다음에 (?:또 )?(?:만나요|봐요|봅시다|다시 뵈어요|얘기하자))(?: (?:내일 봐요|내일 봅시다|다음에 (?:또 )?(?:만나요|봐요|봅시다|다시 뵈어요|얘기하자)))?)';
const CLOSING = new RegExp(
  '^(?:(?:네|넵|예|응|그럼|오케이|좋아요|아주 좋아|확인했습니다|알겠습니다|알겠어요?|ok|okay|understood|got it|はい|了解です) )*' +
    `(?:${THANKS}(?: (?:${FINISH}|that's all|for now))?|${FINISH}(?: ${THANKS})?)$`,
  'iu',
);

const ENGLISH_FINISH =
  /^(?:(?:i have )?no (?:more|further) questions(?: (?:thanks|thank you))?|that(?:'s| is) (?:it|all)(?: for (?:me|today|now))?|let's (?:call it a day|wrap up|stop here)|have a (?:good|great|nice) (?:day|evening|weekend)|see you (?:tomorrow|later|next time))$/iu;
const ENGLISH_ACK =
  /^(?:(?:thanks|thank you)(?: everyone| all)?|i have (?:all|everything) i need|that (?:answer(?:s|ed) my question|help(?:s|ed)|clear(?:s|ed) things up(?: for me)?)|got it|okay|understood)$/iu;

export function isClosing(message: string): boolean {
  const normalized = message
    .normalize('NFKC')
    .replaceAll('’', "'")
    .replace(/(?:\^{2,}|[👍🙏👏😊🙂]\uFE0F?\p{Emoji_Modifier}?)(?=[\s.!~…。]*$)/u, '');
  if (normalized.includes('?')) return false;
  const text = normalized.replace(/[\s.,!~…。、]+/gu, ' ').trim();
  if (CLOSING.test(text)) return true;
  const parts = normalized
    .split(/[.!~…。]+/u)
    .map((part) => part.replace(/[\s,]+/gu, ' ').trim())
    .filter(Boolean);
  return (
    parts.some((part) => ENGLISH_FINISH.test(part)) &&
    parts.every((part) => ENGLISH_ACK.test(part) || ENGLISH_FINISH.test(part))
  );
}

export function followsUp(message: string): boolean {
  const text = message.normalize('NFC').trim();
  return PROBE_ONLY.test(text) || ASKS_FOR_MORE.test(text) || POINTS_BACK.test(text);
}
