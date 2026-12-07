import { createTranslator } from 'use-intl';
import { describe, expect, it } from 'vitest';
import en from '../src/messages/en.json' with { type: 'json' };
import ko from '../src/messages/ko.json' with { type: 'json' };

// The Korean catalog (roadmap UX-A5): same keys as English, same arguments, valid ICU.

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

/**
 * Argument names of an ICU message: `{name}` and `{name, type, …}` at text level, and the
 * arguments inside plural/select option bodies. Option bodies themselves are text, not names.
 */
function parseIcu(message: string): { names: string[]; text: string } {
  const names = new Set<string>();
  let plain = '';
  let i = 0;
  const text = (): void => {
    while (i < message.length && message[i] !== '}') {
      if (message[i] === '{') argument();
      else plain += message[i++];
    }
    plain += ' ';
  };
  const argument = (): void => {
    i++; // {
    const name = /^\s*([A-Za-z_]\w*)\s*/.exec(message.slice(i));
    if (!name) return;
    names.add(name[1] as string);
    i += name[0].length;
    if (message[i] === '}') {
      i++;
      return;
    }
    i++; // ,
    const type = /^\s*(\w+)\s*/.exec(message.slice(i));
    i += type?.[0].length ?? 0;
    if (type && ['plural', 'select', 'selectordinal'].includes(type[1] as string)) {
      if (message[i] === ',') i++;
      while (i < message.length && message[i] !== '}') {
        if (message[i] === '{') {
          i++;
          text();
          i++; // }
        } else i++;
      }
      i++;
      return;
    }
    // number/date/time with an optional style: skip to the closing brace.
    while (i < message.length && message[i] !== '}') i++;
    i++;
  };
  while (i < message.length) {
    text();
    i++;
  }
  return { names: [...names].sort(), text: plain };
}

const argumentsOf = (message: string) => parseIcu(message).names;

const sample = (message: string) =>
  Object.fromEntries(
    argumentsOf(message).map((name) => [
      name,
      new RegExp(`\\{\\s*${name}\\s*,\\s*(plural|number)`).test(message) ? 2 : 'x',
    ]),
  );

const enLeaves = leaves(en as Tree);
const koLeaves = leaves(ko as Tree);

describe('Korean messages (UX-A5)', () => {
  it.each([0, 1, 2])('formats the checkpoint restore file count %i', (count) => {
    const t = createTranslator({ locale: 'en', messages: en });
    expect(t('Checkpoints.restoreExplain', { count })).toContain(
      `Restore ${count} changed ${count === 1 ? 'file in' : 'files in'}`,
    );
  });

  it('names the agent picker and replacement errors in both languages', () => {
    const keys = [
      'TeamEditor.agentPicker.add',
      'TeamEditor.agentPicker.replaceTitle',
      'TeamEditor.agentPicker.builtin',
      'TeamEditor.agentPicker.search',
      'TeamEditor.rejected.movePlanOwner',
      'TeamEditor.rejected.replacementCompileError',
      'TeamEditor.rejected.roleNeedsAgent',
    ];
    expect(keys.filter((key) => !enLeaves.has(key))).toEqual([]);
    expect(keys.filter((key) => !koLeaves.has(key))).toEqual([]);
  });

  it('names the unobserved area and what an agent reported apart from what a run confirmed', () => {
    const inKorean = createTranslator({ locale: 'ko', messages: ko });
    const inEnglish = createTranslator({ locale: 'en', messages: en });
    const at = { version: '1.4.0', time: '12월 6일' };
    expect(inKorean('Provenance.unobservedArea')).toBe('외부 에이전트 미관측 영역');
    expect(inEnglish('Provenance.unobservedArea')).toBe('External agent unobserved area');
    expect(inKorean('Provenance.agentReported', at)).toBe('에이전트 보고 · 1.4.0 · 12월 6일');
    expect(inEnglish('Provenance.agentReported', at)).toBe('Reported by agent · 1.4.0 · 12월 6일');
    expect(inKorean('Provenance.runConfirmed', at)).not.toBe(
      inKorean('Provenance.agentReported', at),
    );
    expect(inKorean('Connections.add')).toBe('공급자 추가');
    expect(inEnglish('Connections.add')).toBe('Add provider');
    expect(inKorean('ExternalAgents.observed.catalog.reported', { count: 3 })).toBe(
      '모델 3개 보고됨',
    );
  });

  it('has every English key and no other', () => {
    expect([...koLeaves.keys()].sort()).toEqual([...enLeaves.keys()].sort());
  });

  it('localizes handoff, import provenance, and quota availability', () => {
    const t = createTranslator({ locale: 'ko', messages: ko });
    expect(t('ProviderHandoff.title')).toBe('공급자 인계');
    expect(t('CliImport.provenance')).toBe('가져옴 · Corral 미관측');
    expect(t('CliImport.scan')).toBe('CLI 대화 검색');
    expect(t('ProviderQuota.notReported')).toBe('남은 한도가 보고되지 않았습니다.');
  });

  it('uses the same arguments as English in every message', () => {
    const mismatched = [...enLeaves].filter(
      ([key, message]) =>
        argumentsOf(message).join() !== argumentsOf(koLeaves.get(key) ?? '').join(),
    );
    expect(mismatched.map(([key]) => key)).toEqual([]);
  });

  it('every Korean message formats without an ICU error and is not left in English', () => {
    const errors: string[] = [];
    const t = createTranslator({
      locale: 'ko',
      messages: ko,
      onError: (error) => errors.push(error.message),
    });
    for (const [key, message] of koLeaves) {
      // A message that isolates part of itself in a tag is formatted with that tag.
      const tags = [...message.matchAll(/<([a-z]+)>/g)].map((match) => match[1] as string);
      if (tags.length > 0)
        (t.markup as unknown as (k: string, v: Record<string, unknown>) => string)(key, {
          ...sample(message),
          ...Object.fromEntries(tags.map((tag) => [tag, (chunks: string) => chunks])),
        });
      else
        (t as unknown as (k: string, v: Record<string, unknown>) => string)(key, sample(message));
    }
    expect(errors).toEqual([]);
    // Text that should be translated: anything with a lowercase English word of 4+ letters
    // outside placeholders, except product terms and technical tokens.
    // models.dev names the catalog source; translating its domain would hide attribution.
    // `auto` is the team selector's name for Corral's automatic team.
    const allowed =
      /\b(auto|Corral|Corrals|Run|Reins|Loop|Coordinator|Research|Writer|Reviewer|Helper|Source|Responder|JSON|corral|json|config|revision|control|http|https|Ctrl|Shift|Enter|codex|chmod|auth|models\.dev)\b/g;
    // A tag (`<isolate>…</isolate>`) is markup, not text.
    const untranslated = [...koLeaves].filter(([, message]) =>
      /\b[a-z]{4,}\b/.test(
        parseIcu(message)
          .text.replace(/<\/?[a-z]+>/g, '')
          .replace(allowed, ''),
      ),
    );
    expect(untranslated.map(([key]) => key)).toEqual([]);
  });

  // The product speaks in the 합니다/하세요 register; a 해요체 ending (해요, 돼요, 예요, 이에요,
  // 어요, 아요, 네요, 죠) is a slip. Nouns that end in 요 (필요, 중요, 주요, 개요) are not endings.
  const assistantQuestions = {
    'TeamAssistant.createPrompt': '이 팀이 어떤 일을 하면 좋을까요?',
    'TeamAssistant.editPrompt': '이 팀에서 무엇을 바꿀까요?',
  };
  it.each(Object.entries(assistantQuestions))(
    'preserves the specified invitation in %s',
    (key, text) => {
      expect(koLeaves.get(key)).toBe(text);
    },
  );
  it('ends sentences in the 합니다/하세요 register, never 해요체', () => {
    const word = /([가-힣]+[요죠])(?![가-힣])/g;
    const nouns = /(필요|중요|주요|개요|수요|소요|강요)$/;
    const slips = [...koLeaves]
      .filter(([key]) => !Object.hasOwn(assistantQuestions, key))
      .flatMap(([key, message]) =>
        [...parseIcu(message).text.matchAll(word)]
          .map((match) => match[1] as string)
          .filter((ending) => !ending.endsWith('세요') && !nouns.test(ending))
          .map((ending) => `${key}: ${ending}`),
      );
    expect(slips).toEqual([]);
  });
});
