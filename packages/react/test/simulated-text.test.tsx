import { simulatedMeetingNotes, simulatedReply } from '@corral/testkit';
import { renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { IntlProvider } from 'use-intl';
import { expect, it } from 'vitest';
import ko from '../src/messages/ko.json' with { type: 'json' };
import { useSimulatedText } from '../src/run/simulated-text.ts';

const wrapper = ({ children }: { children: ReactNode }) => (
  <IntlProvider locale="ko" messages={ko} timeZone="UTC">
    {children}
  </IntlProvider>
);
const sayAs = (mode: 'mock' | 'live') =>
  renderHook(() => useSimulatedText(mode), { wrapper }).result.current;
const asked = (name: string, prompt = '') =>
  ({ agent: { name, prompt }, meeting: {} }) as unknown as Parameters<typeof simulatedReply>[1];

const sentences = (value: unknown): string[] =>
  typeof value === 'string'
    ? value.includes(' ')
      ? [value]
      : []
    : value && typeof value === 'object'
      ? Object.values(value).flatMap(sentences)
      : [];

it('says every sentence the simulated agents write in Korean', () => {
  const say = sayAs('mock');
  const written = [
    simulatedReply(1, asked('Builder')),
    ...sentences(
      JSON.parse(simulatedReply(1, asked('Secretary', 'Synthesize one answer "unverified"'))),
    ),
    ...sentences(JSON.parse(simulatedReply(1, asked('Secretary')))),
    ...sentences(
      JSON.parse(
        simulatedMeetingNotes({
          roundId: 'round',
          answers: ['Architect', 'Builder'].map((name) => ({
            roundId: 'round',
            participantId: name,
            name,
          })),
          board: { cards: [] } as unknown as Parameters<typeof simulatedMeetingNotes>[0]['board'],
        }),
      ),
    ),
  ];
  expect(written.length).toBeGreaterThan(12);
  expect(written.filter((text) => !/[가-힣]/.test(say(text)))).toEqual([]);
});

it('leaves other text, and every text of a live run, as written', () => {
  const reply = simulatedReply(1, asked('Builder'));
  expect(sayAs('mock')('All claims are checked.')).toBe('All claims are checked.');
  expect(sayAs('live')(reply)).toBe(reply);
});
