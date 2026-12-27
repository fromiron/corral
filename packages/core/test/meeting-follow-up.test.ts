import { describe, expect, it } from 'vitest';
import { followsUp, isClosing } from '../src/meeting-follow-up.ts';

describe('ending an ongoing discussion', () => {
  it.each([
    '오늘은 여기까지 할게요.',
    '그럼 여기서 마치겠습니다. 다들 수고하셨어요!',
    '네, 수고 많으셨습니다.',
    '감사합니다! 이만 마칠게요.',
    '오늘 회의는 이쯤에서 마무리하죠.',
    '다들 고생 많았어. 오늘은 여기까지.',
    '알겠어, 고마워!',
    '일단 여기서 마치자.',
    '오케이 여기서 끝낼게. 내일 봐요',
    '나 먼저 나간다.',
    '다음에 얘기하자.',
    '오늘은 이쯤에서 마칠게.',
    'That’s all for today. Thanks, everyone!',
    "Thanks. Let's call it a day.",
    'I have all I need. Have a good evening.',
    'That answered my question. See you next time!',
    'That helped. No more questions, thanks.',
    'That clears things up. I have no further questions.',
  ])('finishes without another turn for %s', (text) => {
    expect(isClosing(text)).toBe(true);
  });

  it.each([
    '오늘은 여기까지 할까요?',
    '오늘은 여기까지 할게요. 다음 회의 일정 좀 잡아 줘',
    '오늘 회의는 이쯤에서 마무리하죠？',
    '다들 수고하셨어요. 아까 두 번째 안은 왜 뺀 거죠',
    '고맙습니다. 여기서 마치기 전에 반론을 더 들어 보자',
    '그럼 이만 정리해 줘',
    '네, 확인했습니다.',
    '발언하신 분은 여기까지 듣고 듣던 분이 이어주세요.',
    'Thanks. Can the other person weigh in?',
    'Before we call it a day, outline the main risks. Thank you.',
    'That’s all for now. Please send me the figures.',
    'That answered my question. Add the figures before we finish. See you next time!',
    'Thanks for the update. Explain the new estimate.',
    'No further questions. Could the other person summarize?',
    'I have no more questions. Please write up the result.',
  ])('passes requests and ambiguous acknowledgements through for %s', (text) => {
    expect(isClosing(text)).toBe(false);
  });
});

describe('a message that follows up on the last answer', () => {
  it.each([
    '왜?',
    '왜요?',
    '어째서?',
    '어떻게?',
    '진짜?',
    '그래서?',
    '왜 그렇게 생각해?',
    '자세히 알려줘',
    '좀 더 자세히',
    '더 알려줘',
    '구체적으로 말해줘',
    '예시 들어줘',
    '그거 맛있어?',
    '그건 어디서 팔아?',
    '그중에 뭐가 제일 나아?',
    '방금 말한 거 다시 말해줘',
    '아까 그 메뉴 이름이 뭐였지?',
    'why?',
    'Why not?',
    'how so?',
    'Really?',
    'more details please',
    'can you elaborate?',
    'tell me more',
    'that sounds good, where?',
    'It is spicy?',
    'those are expensive?',
    'なぜ？',
    'どうして？',
    'もう少し詳しく',
    '詳しく教えて',
    '具体的には？',
    'それはどこで買える？',
    'さっきのメニューは？',
  ])('%s', (text) => {
    expect(followsUp(text)).toBe(true);
  });

  it.each([
    '저녁 메뉴는 뭐가 좋을까?',
    '다른 메뉴는?',
    '디저트는?',
    '왜 하늘은 파래?',
    '더 맛있는 거 없어?',
    'What about dessert?',
    'Is it going to rain tomorrow?',
    'Why is the sky blue?',
    'This weekend, where should we go?',
    '明日の天気は？',
    'なぜ空は青いの？',
    'ルナどう思う？',
  ])('%s is a new question', (text) => {
    expect(followsUp(text)).toBe(false);
  });
});
