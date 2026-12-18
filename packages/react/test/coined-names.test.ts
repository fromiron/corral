import { describe, expect, it } from 'vitest';
import en from '../src/messages/en.json' with { type: 'json' };
import ko from '../src/messages/ko.json' with { type: 'json' };

type Tree = { [key: string]: string | Tree };

function leaves(tree: Tree, prefix = ''): Map<string, string> {
  const out = new Map<string, string>();
  for (const [key, value] of Object.entries(tree)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === 'string') out.set(path, value);
    else for (const [p, v] of leaves(value, path)) out.set(p, v);
  }
  return out;
}

describe('the names and meanings in the glossary', () => {
  it.each([
    [
      'execution',
      'Execution',
      '실행 단위',
      'One attempt by an agent to complete a task.',
      '에이전트가 작업 하나를 처리하는 한 번의 시도입니다.',
    ],
    [
      'harness',
      'Harness',
      '하네스',
      'A saved set of skills, extensions and tools an agent can use.',
      '에이전트가 사용할 스킬·확장·도구를 한 묶음으로 저장한 것입니다.',
    ],
    [
      'outrider',
      'Advisor',
      '어드바이저',
      'An Advisor watches the work and offers suggestions. Independent review gives a separate verdict.',
      '작업을 지켜보고 조언합니다. 독립 검토는 별도로 판정을 내립니다.',
    ],
    [
      'paddock',
      'Worktree',
      '워크트리',
      'A separate Git worktree for this conversation, so runs never touch the project source folder.',
      '프로젝트 원본 폴더를 건드리지 않고 실행이 일하도록 대화마다 따로 두는 Git 워크트리입니다.',
    ],
    [
      'reins',
      'Run controls',
      '실행 제어',
      'Send instructions, pause, resume or stop a run in progress.',
      '진행 중인 실행에 지시를 보내거나 실행을 일시정지·재개·중지할 수 있습니다.',
    ],
  ])(
    '%s has its name and meaning in both languages',
    (id, enName, koName, enMeaning, koMeaning) => {
      const enTerms = en.Terms as unknown as Record<string, { name: string; meaning: string }>;
      const koTerms = ko.Terms as unknown as Record<string, { name: string; meaning: string }>;
      expect(enTerms[id]).toEqual({ name: enName, meaning: enMeaning });
      expect(koTerms[id]).toEqual({ name: koName, meaning: koMeaning });
    },
  );

  it('keeps no hint under the retired ids', () => {
    for (const terms of [en.Terms, ko.Terms]) {
      expect(Object.keys(terms)).not.toContain('workStyle');
      expect(Object.keys(terms)).not.toContain('advisor');
    }
  });
});

const RETIRED: [string, RegExp][] = [
  ['work style', /work[ -]styles?/i],

  ['Outrider', /\boutriders?\b/i],
  ['아웃라이더', /아웃라이더/],
  ['Reins', /\breins\b/i],
  ['레인즈', /레인즈/],
  ['감독', /감독/],
  ['working copy', /working[ -]cop(?:y|ies)/i],
  ['작업 사본', /작업 사본/],
  ['Paddock', /Paddocks?/],
  ['패독', /패독/],
  ['코랄', /코랄/],
];

/**
 * The words of an ICU message a person reads: its text and the text of every select and plural
 * branch. An argument's name ({advisor}), its type and a branch's selector are code, not text.
 */
function screenText(message: string): string {
  let i = 0;
  let out = '';
  const text = (): void => {
    while (i < message.length && message[i] !== '}') {
      if (message[i] === '{') argument();
      else out += message[i++];
    }
    out += ' ';
  };
  const skipTo = (stop: string) => {
    while (i < message.length && !stop.includes(message[i] as string)) i++;
  };
  const argument = (): void => {
    i++; // {
    skipTo(',}'); // the argument's name
    if (message[i] === '}') {
      i++;
      return;
    }
    i++; // ,
    const type = /^\s*(\w+)\s*/.exec(message.slice(i));
    i += type?.[0].length ?? 0;
    if (!type || !['plural', 'select', 'selectordinal'].includes(type[1] as string)) {
      skipTo('}'); // number, date and time styles
      i++;
      return;
    }
    if (message[i] === ',') i++;
    while (i < message.length && message[i] !== '}') {
      skipTo('{}'); // a selector such as one, =0, other or offset:1
      if (message[i] === '{') {
        i++;
        text();
        i++; // }
      }
    }
    i++;
  };
  while (i < message.length) {
    text();
    if (message[i] === '}') out += message[i++];
  }
  return out;
}

describe('the Korean spelling of the coined names', () => {
  it('writes Harness, Run controls, Advisor, Playbook and Worktree in Korean on Korean screens', () => {
    const found: string[] = [];
    for (const [key, value] of leaves(ko as unknown as Tree)) {
      if (/Harness|Run controls|Advisor|Playbook|Crew|Worktree/.test(screenText(value)))
        found.push(`${key}: ${value}`);
    }
    expect(found).toEqual([]);
  });

  it('uses Corral for the product and 작업 방식 for Playbooks', () => {
    expect(ko.Inbox.empty).toBe('Corral이 조용합니다');
    expect(ko.Playbooks.title).toBe('작업 방식');
    expect(en.Playbooks.title).toBe('Playbooks');
  });
});

describe('the retired screen names', () => {
  it('reads the words of every select and plural branch, but no argument name', () => {
    const says = (message: string) =>
      RETIRED.some(([, pattern]) => pattern.test(screenText(message)));
    expect(says('{count, plural, one {Outrider} other {Outriders}}')).toBe(true);
    expect(says('{x, select, a {working copy} other {ok}}')).toBe(true);
    expect(says('{n, plural, offset:1 =0 {none} other {# 작업 사본}}')).toBe(true);
    expect(says('<isolate>{outrider}</isolate> advised {node}')).toBe(false);
    expect(says('{outrider, select, other {Advisor}}')).toBe(false);
  });

  it.each(RETIRED)('no screen text says "%s"', (_word, pattern) => {
    const found: string[] = [];
    for (const catalog of [en, ko]) {
      for (const [key, value] of leaves(catalog as unknown as Tree)) {
        if (pattern.test(screenText(value))) found.push(`${key}: ${value}`);
      }
    }
    expect(found).toEqual([]);
  });
});
