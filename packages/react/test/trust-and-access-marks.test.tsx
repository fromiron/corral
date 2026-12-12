import { render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { IntlProvider } from 'use-intl';
import { describe, expect, it } from 'vitest';
import { Provenance } from '../src/components/Provenance.tsx';
import { TrustMark } from '../src/components/TrustMark.tsx';
import { Badge } from '../src/components/ui/badge.tsx';
import en from '../src/messages/en.json' with { type: 'json' };
import ko from '../src/messages/ko.json' with { type: 'json' };

const wrap = (node: ReactNode, messages: typeof en = en, locale = 'en') =>
  render(
    <IntlProvider locale={locale} messages={messages} timeZone="UTC">
      {node}
    </IntlProvider>,
  ).container;

const text = (element: Element | null | undefined) =>
  element?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

const tint = (color: 'gray' | 'amber') =>
  wrap(<Badge color={color}>x</Badge>)
    .querySelector('span')
    ?.getAttribute('style');

const HASH = '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b';

describe('TrustMark', () => {
  it('names each trust state in words beside an icon, never by color alone', () => {
    const marks = wrap(
      <>
        <TrustMark trust={{ state: 'untrusted' }} />
        <TrustMark trust={{ state: 'trusted', hash: HASH }} />
        <TrustMark trust={{ state: 'changed' }} />
      </>,
    );
    const [untrusted, trusted, changed] = [...marks.querySelectorAll('[data-trust]')];

    expect(text(untrusted)).toBe('Not trusted · not loaded');
    expect(untrusted?.className).toContain('border-dashed');
    expect(untrusted?.querySelector('svg.lucide-shield-off')).not.toBeNull();

    expect(text(trusted)).toBe(`Trusted · ${HASH.slice(0, 7)}`);
    expect(trusted?.querySelector('.font-mono')?.textContent).toBe(HASH.slice(0, 7));
    expect(trusted?.querySelector('svg.lucide-shield-check')).not.toBeNull();
    expect(trusted?.getAttribute('style')).toBe(tint('gray'));

    expect(text(changed)).toBe('Changed on disk');
    expect(changed?.querySelector('svg.lucide-history')).not.toBeNull();
    expect(tint('amber')).not.toBe(tint('gray'));
    expect(changed?.getAttribute('style')).toBe(tint('amber'));
  });

  it('says an unreadable config as a caption with no badge', () => {
    const mark = wrap(<TrustMark trust={{ state: 'unreadable' }} />).querySelector(
      '[data-trust="unreadable"]',
    );
    expect(text(mark)).toBe('Could not be read');
    expect(mark?.className).toContain('text-destructive');
    expect(mark?.querySelector('svg')).toBeNull();
  });
});

describe('Provenance unobserved', () => {
  it('marks an external turn as unobserved and names the agent in its detail', () => {
    const mark = wrap(
      <Provenance provenance={{ kind: 'unobserved', agent: 'Codex ACP' }} />,
    ).querySelector('[data-provenance="unobserved"]');
    expect(text(mark?.querySelector('[aria-hidden="true"]:not(svg)'))).toBe('Unobserved');
    expect(text(mark?.querySelector('.sr-only'))).toBe(
      'Unobserved. Codex ACP did this turn. Corral did not see its model requests, cost or per-call permits.',
    );
    expect(mark?.className).toContain('border-dashed');
    expect(mark?.querySelector('svg.lucide-eye-off')).not.toBeNull();
  });

  it.each([
    {
      locale: 'en',
      messages: en,
      expected:
        "Unobserved. Corral does not see this agent's model requests, provider cost or per-call permits.",
    },
    {
      locale: 'ko',
      messages: ko,
      expected:
        '관측하지 못함. Corral은 이 에이전트의 모델 요청, 공급자 비용, 호출별 허가를 보지 못합니다.',
    },
  ])(
    'reads the unobserved scope when the agent is unnamed ($locale)',
    ({ locale, messages, expected }) => {
      const mark = wrap(<Provenance provenance={{ kind: 'unobserved' }} />, messages, locale);
      expect(text(mark.querySelector('.sr-only'))).toBe(expected);
    },
  );
});
