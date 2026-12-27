import { describe, expect, it } from 'vitest';
import { readMeetingAddress } from '../src/meeting-address.ts';
import { isClosing } from '../src/meeting-follow-up.ts';

describe('who is asked to speak in an ongoing meeting', () => {
  const everyone = ['아키텍트', '구현', '검증', '루프', '핀'];
  const roster = everyone.map((name) => ({
    participantId: name,
    name,
    aliases: name === '핀' ? ['Pin', 'ピン'] : [],
  }));
  const judge: string[] = [];
  const cases: [string, string[] | 'closing', string[]?][] = [
    ['검증 없이 배포해도 될까요?', judge],
    ['구현은 언제 시작할까요?', judge],
    ['검증은 생략해도 된다고 생각해?', judge],
    ['검증은 필요하냐?', judge],
    ['검증 혹시 생략할 수 있나요?', judge],
    ['검증과 구현을 생략해줘', judge],
    ['검증 답변은 어디에 저장되나요?', judge],
    ['루프 없이 구현할 수 있나요?', judge],
    ['핀은 어디에 저장되나요?', judge],
    ['핀은 어떻게 보관하나요?', judge],
    ['검증 빼고 배포하면 어때?', judge],
    ['Except Pin.', judge],
    ['Can we edit everything except Pin?', judge],
    ['Pin your message to the top.', judge],
    ['ピンはどこに保存されますか？', judge],
    ['검증님', ['검증']],
    ['구현은 어떻게 생각해?', ['구현']],
    ['Pin, what do you think?', ['핀']],
    ['ピンさんはどう思う？', ['핀']],
    ['검증 말고 답해줘', judge, ['검증']],
    ['검증님 빼고 구현이 답해줘', ['구현'], ['검증']],
    ['ピンは答えないで。', judge, ['핀']],
    ['사용자 각자 설정을 저장하면 어떨까요?', judge],
    ['사용자 각자 설정은 어때요?', judge],
    ['사용자 각자 의견은 어디에 저장되나요?', judge],
    ['다들 설정을 바꿀 수 있나요?', judge],
    ['Can everyone edit the file?', judge],
    ['Can everyone except Pin edit the file?', judge],
    ['みんなの設定を…', judge],
    ['みんなの設定を変えてもいいですか？', judge],
    ['みんなの設定はどう思いますか？', judge],
    ['みんながそう思う理由は？', judge],
    ['검증 없이 배포해도 될지 각자 의견 줘', everyone],
    ['다들 검증 없이 배포하면 어때요?', everyone],
    ['다들 검증 빼고 배포하면 어때요?', everyone],
    ['Everyone, please answer. Keep every file except Pin.', everyone],
    ['여러분, 이 설계 어때요?', everyone],
    ['다들 이 안에 동의해?', everyone],
    ['각자 생각은 어때?', everyone],
    ['Can everyone share their thoughts?', everyone],
    ['What does everyone except Pin think?', everyone.filter((name) => name !== '핀'), ['핀']],
    ['みんなはどう思う？', everyone],
    ['みんな、この案はどう思いますか？', everyone],
    ['皆さんの意見を聞かせてください', everyone],
    ['감사합니다 👍', 'closing'],
    ['감사합니다^^', 'closing'],
    ['감사해요', 'closing'],
    ['회의 마칠게요', 'closing'],
    ['회의 끝낼게요', 'closing'],
    ['ありがとうございました', 'closing'],
    ['今日はここまで', 'closing'],
    ["That's all for today", 'closing'],
    ['감사합니다. 이걸로 진행하죠', judge],
    ['감사합니다. 그런데 비용은요?', judge],
    ['ありがとうございました。次の手順を教えてください', judge],
  ];
  it.each(cases)('%s', (text, expected, excluded = []) => {
    const address = readMeetingAddress(text, roster);
    expect(address.excluded).toEqual(excluded);
    expect(address.participantIds).toEqual(expected === 'closing' ? [] : expected);
    expect(isClosing(text)).toBe(expected === 'closing');
  });

  it.each([
    ['검증 말고 나머지는 각자 의견 주세요', '검증', '검증 말고'],
    ['검증 빼고 다들 어때요?', '검증', '검증 빼고'],
    ['다들 의견 주세요. 검증은 빼고요.', '검증', '검증은 빼고요'],
    ['다들 이 안에 동의해, 검증 빼고?', '검증', '검증 빼고'],
    ['이 안에 각자 의견 줘, 검증 빼고.', '검증', '검증 빼고'],
    ['Everyone, answer the question except Pin.', '핀', 'except Pin'],
    ['Everyone, please answer. Except Pin.', '핀', 'Except Pin'],
    ['Everyone, please answer. Except Pin, please.', '핀', 'Except Pin'],
    ['다들 의견 주세요. 핀은 제외해 주세요.', '핀', '핀은 제외'],
    ['다들 의견 주세요. 핀은 빼 주세요.', '핀', '핀은 빼'],
    ['다들 핀 빼고 답변하면 어때요?', '핀', '핀 빼고'],
    ['Except Pin, can everyone share their thoughts?', '핀', 'Except Pin'],
    ['ピン以外のみんな、この案はどう思いますか？', '핀', 'ピン以外'],
    ['みんな、答えてください。ピン以外。', '핀', 'ピン以外'],
    ['みんな、この案はどう思いますか、ピン以外。', '핀', 'ピン以外'],
  ])('applies the exclusion to the group request in %s', (text, excluded, phrase) => {
    expect(readMeetingAddress(text, roster)).toEqual({
      participantIds: everyone.filter((name) => name !== excluded),
      everyone: true,
      excluded: [excluded],
      exclusions: [{ participantIds: [excluded], phrase }],
    });
  });
});

const people = [
  { participantId: 'p1', name: 'OpenAI · GPT-6 Luna', aliases: ['루나', 'Luna'] },
  { participantId: 'p2', name: 'OpenAI · GPT-6.1 Sol', aliases: ['솔', 'Sol'] },
  { participantId: 'p3', name: 'Hive · deepseek', aliases: ['딥시크'] },
];

// Message, who it asks, who it rules out.
const CASES: [string, string[], string[]?][] = [
  ['솔직히 말하면 별로야', []],
  ['솔이 말한 메뉴 어때?', []],
  ['솔은 어때?', ['p2']],
  ['루나, 답해줘', ['p1']],
  ['루나야 넌 어때', ['p1']],
  ['솔아', ['p2']],
  ['솔?', ['p2']],
  ['솔 님 의견 주세요', ['p2']],
  ['그럼 루나는?', ['p1']],
  ['루나는 배안고프냐', ['p1']],
  ['솔도배고프냐', ['p2']],
  ['솔이랑 루나랑 스무고개해봐라', ['p1', 'p2']],
  ['솔 불러봐', []],
  ['넌 루나 불러봐', []],
  ['솔이 답해줘', ['p2']],
  ['루나가 대답해봐', ['p1']],
  ['어떻게 생각해, 솔?', ['p2']],
  ['Luna, what do you think?', ['p1']],
  ['Sol and Luna, what do you think?', ['p1', 'p2']],
  ['what do you think, Sol?', ['p2']],
  ['Sol what do you think', ['p2']],
  ['다들 어때?', ['p1', 'p2', 'p3']],
  ['모두 어떻게 생각해?', ['p1', 'p2', 'p3']],
  ['모두 삭제해줘', []],
  ['요즘 다들 AI 쓰더라', []],
  ['각자 의견 줘', ['p1', 'p2', 'p3']],
  ['What does everyone think?', ['p1', 'p2', 'p3']],
  ['솔 말고 답해줘', [], ['p2']],
  ['솔 빼고 다들 어때?', ['p1', 'p3'], ['p2']],
  ['솔은 빼고 루나는 어때?', ['p1'], ['p2']],
  ['솔 말고 루나가 답해줘', ['p1'], ['p2']],
  ['솔이랑 루나 빼고 어때?', [], ['p1', 'p2']],
  ['솔은 답하지 마', [], ['p2']],
  ['everyone except Sol, what do you think?', ['p1', 'p3'], ['p2']],
  ['솔아 어때? 솔은 빼고', [], ['p2']],
  ['루나 말고 나머지는 어때?', ['p2', 'p3'], ['p1']],
  ['셋 다 빼고: 솔, 루나, 딥시크 빼고', [], []],
  ['비서야 정리해줘', []],
  ['secretary, summarize', []],
];

describe('meeting address rules', () => {
  it.each(CASES)('%s', (text, asked, excluded = []) => {
    const address = readMeetingAddress(text, people);
    expect(address.participantIds).toEqual(asked);
    expect(address.excluded.toSorted()).toEqual(excluded);
  });

  it('matches a display name without aliases, whatever its case or punctuation', () => {
    const roster = [
      { participantId: 'a', name: 'GPT-6.1 (Sol)' },
      { participantId: 'b', name: '아키텍트' },
    ];
    expect(readMeetingAddress('gpt-6.1 (sol), 어때?', roster).participantIds).toEqual(['a']);
    expect(readMeetingAddress('아키텍트님 의견 주세요', roster).participantIds).toEqual(['b']);
    expect(readMeetingAddress('GPT-6.1 Sol, 어때?', roster).participantIds).toEqual([]);
  });

  it('prefers the longest name when one contains another', () => {
    const roster = [
      { participantId: 'a', name: '솔' },
      { participantId: 'b', name: '솔라' },
    ];
    expect(readMeetingAddress('솔라야 어때', roster).participantIds).toEqual(['b']);
  });

  it('never addresses the secretary', () => {
    const roster = [...people, { participantId: 'secretary', name: 'x', aliases: [] }];
    expect(readMeetingAddress('비서야 회의록 정리해줘', roster).participantIds).toEqual([]);
  });
});

const duo = [
  {
    participantId: 'sol',
    name: '솔',
    aliases: ['ソル', 'Sol'],
    modelProfile: 'openai-codex:gpt-6.1-sol',
  },
  {
    participantId: 'luna',
    name: '루나',
    aliases: ['달', 'ルナ', 'Luna'],
    modelProfile: 'openai-codex:gpt-6-luna',
  },
];
const shown: Record<string, string[]> = {
  'openai-codex:gpt-6-luna': ['OpenAI · GPT-6 Luna', 'gpt-6-luna', 'GPT-6 Luna'],
  'openai-codex:gpt-6.1-sol': ['OpenAI · GPT-6.1 Sol', 'gpt-6.1-sol', 'GPT-6.1 Sol'],
};
const modelNames = (profileId: string) => shown[profileId] ?? [];

const UNMARKED: [string, string[], string[]?][] = [
  ['루나 어떻게 생각해?', ['luna']],
  ['루나 의견은?', ['luna']],
  ['달 생각은 어때?', ['luna']],
  ['루나 입장은 뭐야?', ['luna']],
  ['달 동의해?', ['luna']],
  ['루나 너는 어때?', ['luna']],
  ['루나 혹시 매운 거 괜찮아?', ['luna']],
  ['루나 추천해줘', ['luna']],
  ['루나 정리해줘', ['luna']],
  ['그럼 루나 어떻게 생각해?', ['luna']],
  ['루나，어떻게 생각해？', ['luna']],
  ['루나　어떻게 생각해?', ['luna']],
  ['루나가 말한 메뉴 어때?', []],
  ['솔이 말한 메뉴 어때?', []],
  ['루나 의견 어때?', []],
  ['루나 답변 어때?', []],
  ['루나 대답 어때?', []],
  ['루나 추천 메뉴 어때?', []],
  ['루나 생각은 다르대', []],
  ['솔직히 말하면 별로야', []],
  ['솔 불러봐', []],
  ['넌 루나 불러봐', []],
  ['달 사진 추천해줘', []],
  ['솔답해줘', []],

  ['Luna thoughts?', ['luna']],
  ['Luna opinion?', ['luna']],
  ['Luna any thoughts?', ['luna']],
  ['Luna your take?', ['luna']],
  ['Luna can you pick one?', ['luna']],
  ['Luna could you explain', ['luna']],
  ['Luna are you sure?', ['luna']],
  ['Luna did you mean pasta?', ['luna']],
  ['Luna agree?', ['luna']],
  ['Luna right?', ['luna']],
  ['Luna is it too spicy?', ['luna']],
  ['what Luna said is fine', []],
  ["Luna's menu looks good", []],
  ['ask Luna', []],
  ['Sol is wrong about that', []],
  ['Sol could be right', []],
  ['Luna agrees with me', []],
  ['Luna thoughts are welcome', []],

  ['ルナさん', ['luna']],
  ['ルナくん、どう？', ['luna']],
  ['ルナちゃんはどう思う？', ['luna']],
  ['ルナ様', ['luna']],
  ['ルナ、どう思う？', ['luna']],
  ['ルナ：どう思う？', ['luna']],
  ['ルナは？', ['luna']],
  ['ルナはどう思う？', ['luna']],
  ['ルナもそう思う？', ['luna']],
  ['ルナの意見は？', ['luna']],
  ['ルナの考えは？', ['luna']],
  ['ルナ どう思う？', ['luna']],
  ['ルナどう思う？', ['luna']],
  ['ルナ教えて', ['luna']],
  ['ルナ答えて', ['luna']],
  ['どう思う、ルナ？', ['luna']],
  ['どう思う、ルナさん？', ['luna']],
  ['じゃあルナはどう？', ['luna']],
  ['ルナとソル、どう思う？', ['sol', 'luna']],
  ['ルナ、どう思う？ソルは？', ['sol', 'luna']],
  ['ルナが言ったメニューどう？', []],
  ['ルナの回答どう思う？', []],
  ['ルナを呼んで', []],
  ['ルナティックな話どう？', []],
  ['ルナは賢い', []],

  ['みんなどう思う？', ['sol', 'luna']],
  ['皆さん、意見ください', ['sol', 'luna']],
  ['全員答えて', ['sol', 'luna']],
  ['各自どう？', ['sol', 'luna']],
  ['最近みんなAIを使ってる', []],
  ['ルナ以外どう思う？', [], ['luna']],
  ['ルナ以外はどう思う？', ['sol'], ['luna']],
  ['じゃあルナ以外はどう？', ['sol'], ['luna']],
  ['ルナ以外みんなどう思う？', ['sol'], ['luna']],
  ['ソル抜きで、みなさんどう？', ['luna'], ['sol']],
  ['ソルを除いて全員答えて', ['luna'], ['sol']],
  ['ルナは答えないで', [], ['luna']],
];

describe('meeting address rules without particles, in English and in Japanese', () => {
  it.each(UNMARKED)('%s', (text, asked, excluded = []) => {
    const address = readMeetingAddress(text, duo);
    expect(address.participantIds).toEqual(asked);
    expect(address.excluded.toSorted()).toEqual(excluded);
  });
});

describe('meeting address by model', () => {
  it.each([
    ['GPT-6-Luna, 어떻게 생각해?', ['luna']],
    ['gpt-6-luna 어떻게 생각해?', ['luna']],
    ['GPT-6 Luna, 어때?', ['luna']],
    ['OpenAI · GPT-6 Luna, 어때?', ['luna']],
    ['openai-codex:gpt-6-luna, 어때?', ['luna']],
    ['gpt, 어때?', []],
    ['GPT-6, 어때?', []],
  ])('%s', (text, asked) => {
    expect(readMeetingAddress(text, duo, modelNames).participantIds).toEqual(asked);
  });

  it('rules out a participant called by model', () => {
    expect(readMeetingAddress('GPT-6-Luna 빼고 다들 어때?', duo, modelNames)).toEqual({
      participantIds: ['sol'],
      excluded: ['luna'],
      exclusions: [{ participantIds: ['luna'], phrase: 'GPT-6-Luna 빼고' }],
      everyone: true,
    });
  });

  it('knows only the profile ID when the host names no model', () => {
    expect(readMeetingAddress('openai-codex:gpt-6-luna, 어때?', duo).participantIds).toEqual([
      'luna',
    ]);
    expect(readMeetingAddress('GPT-6-Luna, 어때?', duo).participantIds).toEqual([]);
  });

  it('calls nobody by a model two participants share', () => {
    const twins = duo.map((person) => ({ ...person, modelProfile: 'openai-codex:gpt-6-luna' }));
    expect(readMeetingAddress('GPT-6-Luna, 어때?', twins, modelNames).participantIds).toEqual([]);
    expect(
      readMeetingAddress('openai-codex:gpt-6-luna, 어때?', twins, modelNames).participantIds,
    ).toEqual([]);
  });

  it('lets a name, alias or ID win over the same text as another participant’s model', () => {
    const aliased = [{ ...duo[0]!, aliases: ['gpt-6-luna'] }, duo[1]!];
    expect(readMeetingAddress('gpt-6-luna, 어때?', aliased, modelNames).participantIds).toEqual([
      'sol',
    ]);
    const named = [{ ...duo[0]!, name: 'GPT-6 Luna' }, duo[1]!];
    expect(readMeetingAddress('GPT-6 Luna, 어때?', named, modelNames).participantIds).toEqual([
      'sol',
    ]);
    const identified = [{ ...duo[0]!, participantId: 'gpt-6-luna' }, duo[1]!];
    expect(readMeetingAddress('gpt-6-luna, 어때?', identified, modelNames).participantIds).toEqual(
      [],
    );
  });

  it('never makes a model name of the secretary’s names', () => {
    const roster = [duo[0]!, { ...duo[1]!, modelProfile: '비서' }];
    expect(readMeetingAddress('비서야 어때?', roster, modelNames).participantIds).toEqual([]);
  });
});
