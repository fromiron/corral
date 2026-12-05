import { render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { IntlProvider } from 'use-intl';
import { describe, expect, it } from 'vitest';
import { ExternalAccess } from '../src/components/ExternalAccess.tsx';
import { Provenance } from '../src/components/Provenance.tsx';
import { TrustMark } from '../src/components/TrustMark.tsx';
import { Badge } from '../src/components/ui/badge.tsx';
import en from '../src/messages/en.json' with { type: 'json' };
import ko from '../src/messages/ko.json' with { type: 'json' };

const wrap = (node: ReactNode, messages: typeof en = en) =>
  render(
    <IntlProvider locale="en" messages={messages} timeZone="UTC">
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

describe('ExternalAccess', () => {
  it.each([
    ['read_only', 'Read-only review', 'lucide-eye', 'gray'],
    ['brokered_write', 'Writes through Corral', 'lucide-shield-check', 'gray'],
    ['write_denied', 'Write unavailable', 'lucide-shield-off', 'amber'],
  ] as const)('marks %s as "%s"', (level, label, icon, color) => {
    const mark = wrap(<ExternalAccess level={level} />).querySelector(`[data-access="${level}"]`);
    expect(text(mark)).toBe(label);
    expect(mark?.querySelector(`svg.${icon}`)).not.toBeNull();
    expect(mark?.getAttribute('style')).toBe(tint(color));
  });

  it('never calls a brokered write verified in Korean', () => {
    const mark = wrap(<ExternalAccess level="brokered_write" />, ko as typeof en);
    expect(text(mark)).toBe('Corral 경유 쓰기');
    expect(text(mark)).not.toContain('검증됨');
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

  it('falls back to the unobserved area sentence when the agent is not named', () => {
    const mark = wrap(<Provenance provenance={{ kind: 'unobserved' }} />);
    expect(text(mark.querySelector('.sr-only'))).toBe(
      "Unobserved. Corral does not see this agent's model requests, provider cost or per-call permits.",
    );
  });
});
