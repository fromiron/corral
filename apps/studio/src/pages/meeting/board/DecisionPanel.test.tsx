// @vitest-environment jsdom
import type { MeetingBoardAction, MeetingView } from '@corral/contracts';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { MeetingHandoffs } from '../../../workbench/meetingHandoffs.ts';
import { meetingLanes } from './boardModel.ts';
import type { PanelFocus, PanelLayout } from './DecisionPanel.tsx';

vi.mock('../../../services.tsx', () => ({ useServices: () => ({ mode: 'server' }) }));
vi.mock('use-intl', async (original) => ({
  ...(await original<typeof import('use-intl')>()),
  useLocale: () => 'en',
  useTranslations: () =>
    Object.assign(
      (key: string, values?: Record<string, string | number>) =>
        values
          ? `${key}(${Object.values(values)
              .filter((v) => v !== '')
              .join(', ')})`
          : key,
      { has: () => true },
    ),
}));
vi.mock('../../../workbench/useSessionAge.ts', () => ({ useSessionAge: () => () => 'now' }));
const { DecisionPanel } = await import('./DecisionPanel.tsx');

type Action = MeetingBoardAction;
const from = (participantId: string, roundId = 'r1') => ({ roundId, participantId });
const card = (cardId: string, change: object = {}) => ({
  cardId,
  kind: 'claim',
  text: `Text of ${cardId}`,
  sourceRefs: [from('p1')],
  ...change,
});
const cards = [
  card('a', { title: 'Server first' }),
  card('b', { title: 'Device first', sourceRefs: [from('p2')] }),
  card('agreed', {
    kind: 'agreement',
    text: 'Never overwrite',
    sourceRefs: [from('p1'), from('p2')],
  }),
  card('against', { kind: 'dissent', title: 'Too many screens' }),
  card('unsure', { kind: 'unverified', title: 'Clocks agree' }),
  card('issue', { kind: 'issue', text: 'Text gets lost' }),
  card('said', { text: 'Drafts are kept' }),
];
const point = {
  groupId: 'g',
  label: 'Which copy wins?',
  topic: 'Copies',
  cardIds: ['a', 'b'],
  roundId: 'r1',
};
const answer = (participantId: string, status = 'answered', text = 'Said') => ({
  participantId,
  runId: `run_${participantId}`,
  status,
  text: status === 'answered' ? text : null,
  detail: null,
  usage: null,
});
const round = (roundId: string, answers: object[]) => ({
  roundId,
  kind: 'all',
  message: 'Q',
  basedOnRoundId: null,
  participantIds: ['p1', 'p2'],
  createdAt: '2026-12-23T00:00:00.000Z',
  stoppedAt: null,
  active: false,
  answers,
});
const meeting = (board: object = {}, change: object = {}) =>
  ({
    sessionId: 'meeting',
    revision: 1,
    config: {
      participants: [
        { participantId: 'p1', name: 'Moa', prompt: '' },
        { participantId: 'p2', name: 'Loop', prompt: '' },
      ],
      secretary: { name: 'Cori' },
    },
    rounds: [round('r1', [answer('p1'), answer('p2')])],
    queued: null,
    decisions: [],
    minutes: [],
    board: {
      cards,
      alternativeGroups: [point],
      challenges: [],
      cardDispositions: [],
      commands: [],
      ...board,
    },
    ...change,
  }) as unknown as MeetingView;
const ruled = (cardId: string, field: string | null, roundId = 'r1') => ({
  cardId,
  itemId: `i-${cardId}`,
  roundId,
  ...(field ? { disposition: 'adopted', field } : { disposition: 'rejected' }),
});

const none = { available: true, receipts: [] } as unknown as MeetingHandoffs;
const cleanup: (() => Promise<void>)[] = [];
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  Element.prototype.scrollIntoView ??= () => {};
  window.matchMedia ??= (() => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  })) as unknown as typeof window.matchMedia;
});
afterEach(async () => {
  for (const done of cleanup.splice(0)) await done();
});

async function mount(first: MeetingView, options: { layout?: PanelLayout } = {}) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const send = vi.fn(async (_action: Action) => true);
  const on = {
    showAnswer: vi.fn(),
    handOff: vi.fn(),
    close: vi.fn(),
    layout: vi.fn(),
    minutes: vi.fn(),
  };
  const show = (view: MeetingView, focus: PanelFocus | null = null) =>
    act(async () =>
      root.render(
        <DecisionPanel
          view={view}
          lanes={meetingLanes(view)}
          layout={options.layout ?? 'beside'}
          shown
          stageWide
          mode="mock"
          command={{ available: true, busy: false, error: '', send }}
          focus={focus}
          handoffs={none}
          handoffFocus={null}
          headingRef={null}
          minutesDisabled={false}
          onMinutes={on.minutes}
          onLayout={on.layout}
          onClose={on.close}
          onShowAnswer={on.showAnswer}
          onHandOff={on.handOff}
        />,
      ),
    );
  await show(first);
  cleanup.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  const entry = (id: string) => container.querySelector<HTMLElement>(`[data-decision="${id}"]`)!;
  const press = (within: ParentNode, text: string) =>
    act(async () => {
      const found = [...within.querySelectorAll<HTMLElement>('button, [role="menuitem"]')].find(
        (b) => b.textContent?.includes(text) || b.getAttribute('aria-label') === text,
      );
      if (!found) throw new Error(`no control ${text}`);
      found.click();
    });
  const lane = (id: string) =>
    [...container.querySelectorAll(`[data-decision-lane="${id}"] [data-decision]`)].map((node) =>
      node.getAttribute('data-decision'),
    );
  const footer = () => container.querySelector('footer')?.textContent ?? null;
  return { container, send, on, show, entry, press, lane, footer };
}

it('files what waits for the person first, keeps participant agreements separate, and folds the rest', async () => {
  const panel = await mount(meeting());
  expect(panel.lane('decide')).toEqual(['g', 'against']);
  expect(panel.lane('verify')).toEqual(['unsure']);
  expect(panel.lane('settled')).toEqual([]);
  expect(panel.lane('agreed')).toEqual(['agreed']);
  const record = panel.container.querySelector<HTMLDetailsElement>('[data-meeting-record]');
  expect(record?.open).toBe(false);
  expect(
    [...(record?.querySelectorAll('[data-decision]') ?? [])].map((node) =>
      node.getAttribute('data-decision'),
    ),
  ).toEqual(['issue', 'said']);
  expect(panel.footer()).toContain('decidedCount(0) openCount(2)');
  await panel.press(panel.container.querySelector('footer')!, 'handOff');
  expect(panel.on.handOff).toHaveBeenCalledOnce();
});

it('one press on an option settles the point; undo opens it again', async () => {
  const panel = await mount(meeting());
  await panel.press(panel.entry('g'), 'Device first');
  expect(panel.send).toHaveBeenLastCalledWith({
    kind: 'choose_alternative',
    groupId: 'g',
    cardId: 'b',
    field: 'scope',
  });
  await panel.show(meeting({ cardDispositions: [ruled('a', null), ruled('b', 'scope')] }));
  expect(panel.lane('decide')).toEqual(['against']);
  expect(panel.entry('g').getAttribute('aria-label')).toBe('Copies: Device first');
  await panel.press(panel.entry('g'), 'undoOf(Device first)');
  expect(panel.send).toHaveBeenLastCalledWith({
    kind: 'clear_card_disposition',
    cardIds: ['a', 'b'],
  });
});

it('brings the control that takes focus after a choice into view', async () => {
  const seen: Element[] = [];
  const scroll = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (
    this: Element,
  ) {
    seen.push(this);
  });
  const panel = await mount(meeting());
  const saved = Promise.withResolvers<boolean>();
  panel.send.mockReturnValueOnce(saved.promise);
  await panel.press(panel.entry('g'), 'Device first');
  await panel.show(meeting({ cardDispositions: [ruled('a', null), ruled('b', 'scope')] }));
  await act(async () => {
    saved.resolve(true);
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  expect(document.activeElement?.closest('[data-decision]')).toBe(panel.entry('g'));
  expect(seen).toEqual([document.activeElement]);
  scroll.mockRestore();
});

it('an answer in the person’s own words settles the point, and Escape puts the box away', async () => {
  const panel = await mount(meeting());
  await panel.press(panel.entry('g'), 'write');
  const input = () => panel.entry('g').querySelector('input');
  const type = (text: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
        input(),
        text,
      );
      input()?.dispatchEvent(new Event('input', { bubbles: true }));
    });
  await type('Ask only on a conflict');
  await panel.show(meeting({}, { revision: 2 }));
  expect(input()?.value).toBe('Ask only on a conflict');
  await act(async () => input()?.form?.requestSubmit());
  expect(panel.send).toHaveBeenLastCalledWith({
    kind: 'write_alternative',
    groupId: 'g',
    text: 'Ask only on a conflict',
  });
  if (!input()) await panel.press(panel.entry('g'), 'write');
  await act(async () =>
    input()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
  );
  expect(input()).toBeNull();
});

it('a dissent is accepted or passed over, a fact checked now or during the work', async () => {
  const panel = await mount(meeting());
  const sent = async (id: string, label: string) => {
    await panel.press(panel.entry(id), label);
    const {
      kind: _kind,
      cardId: _card,
      ...rest
    } = (panel.send.mock.lastCall as [Action & { cardId: string }])[0];
    return rest;
  };
  expect(await sent('against', 'accept')).toEqual({ disposition: 'adopted', field: 'scope' });
  expect(await sent('against', 'pass')).toEqual({ disposition: 'rejected' });
  expect(await sent('unsure', 'ruled.checked')).toEqual({
    disposition: 'adopted',
    field: 'evidence',
  });
  expect(await sent('unsure', 'ruled.later')).toEqual({ disposition: 'adopted', field: 'risks' });
});

it('an agreement can be left out, and stands as left out without counting as decided', async () => {
  const panel = await mount(meeting());
  await panel.press(panel.entry('agreed'), 'dropOf(Never overwrite)');
  expect(panel.send).toHaveBeenLastCalledWith({
    kind: 'set_card_disposition',
    cardId: 'agreed',
    disposition: 'rejected',
  });
  await panel.show(meeting({ cardDispositions: [ruled('agreed', null)] }));
  expect(panel.entry('agreed').getAttribute('aria-label')).toBe('ruled.dropped: Never overwrite');
  expect(panel.footer()).toContain('decidedCount(0)');
});

it('a challenge goes to those who did not say it, shows who is asked and leads to the answer', async () => {
  const panel = await mount(meeting());
  await panel.press(panel.entry('against'), 'challenge');
  expect(panel.send).toHaveBeenLastCalledWith({
    kind: 'challenge_card',
    prompt: 'challengePrompt',
    cardId: 'against',
    participantIds: ['p2'],
    mode: 'mock',
  });
  const challenges = [{ cardId: 'against', roundId: 'r2', participantIds: ['p2'] }];
  const asked = (status: string) =>
    meeting(
      { challenges },
      { rounds: [round('r1', [answer('p1')]), round('r2', [answer('p2', status)])] },
    );
  await panel.show(asked('running'));
  expect(panel.entry('against').textContent).toContain('challengeAsked(Loop)');
  await panel.show(asked('failed'));
  expect(panel.entry('against').textContent).not.toContain('challengeAsked');
  await panel.show(asked('answered'));
  await panel.press(panel.entry('against'), 'challengeAnswered(Loop)');
  expect(panel.on.showAnswer).toHaveBeenCalledWith({ roundId: 'r2', participantId: 'p2' });
});

it('a later card that questions a settled point names it, and the point asks for another look', async () => {
  const panel = await mount(
    meeting({
      cards: [...cards, card('late', { kind: 'dissent', title: 'Sync is slow', contests: 'g' })],
      cardDispositions: [ruled('a', 'scope'), ruled('b', null)],
    }),
  );
  expect(panel.entry('late').textContent).toContain('contests(Copies)');
  expect(panel.entry('g').querySelector('[data-review]')).not.toBeNull();
});

it('a link focuses its card once, opening the minutes when the card stands there', async () => {
  const panel = await mount(meeting());
  await panel.show(meeting(), { key: 'link:said', card: 'said', emphasis: true });
  expect(document.activeElement).toBe(panel.entry('said'));
  expect(panel.container.querySelector<HTMLDetailsElement>('[data-meeting-record]')?.open).toBe(
    true,
  );
  await act(async () => (document.activeElement as HTMLElement).blur());
  await panel.show(meeting({}, { revision: 2 }), {
    key: 'link:said',
    card: 'said',
    emphasis: true,
  });
  expect(document.activeElement).not.toBe(panel.entry('said'));
});

it('says who did not answer in the minutes, not as agreement', async () => {
  const panel = await mount(
    meeting({}, { rounds: [round('r1', [answer('p1'), answer('p2', 'failed')])] }),
  );
  expect(panel.container.querySelector('[data-record-silent]')?.textContent).toContain('Loop');
});

it('says when the secretary is taking notes, missed a round or was paused', async () => {
  const reading = {
    roundId: 'r1',
    cardIds: ['a'],
    createdAt: '2026-12-23T00:00:00.000Z',
    error: null,
  };
  const notes = (change: object) =>
    meeting(
      {},
      {
        liveNotes: {
          available: true,
          paused: false,
          readings: [reading],
          readingRoundId: null,
          ...change,
        },
      },
    );
  const panel = await mount(notes({}));
  const status = () =>
    panel.container.querySelector('[data-panel-status] [role="status"]')?.textContent;
  expect(status()).toBe('liveNotes.at(now)');
  await panel.show(notes({ readings: [{ ...reading, action: 'skip' }] }));
  expect(status()).toBe('liveNotes.skip');
  await panel.show(notes({ readings: [{ ...reading, action: 'defer' }] }));
  expect(status()).toBe('liveNotes.defer');
  await panel.show(notes({ readings: [{ ...reading, action: 'agreements', cardIds: [] }] }));
  expect(status()).toBe('liveNotes.noNewCards');
  await panel.show(
    notes({ readings: [{ ...reading, action: 'decisionPoints', cardIds: ['a', 'b'] }] }),
  );
  expect(status()).toBe('liveNotes.added(2, now)');
  await panel.show(notes({ readingRoundId: 'r1' }));
  expect(status()).toBe('liveNotes.reading');
  await panel.show(notes({ readings: [{ ...reading, error: 'bad' }] }));
  expect(status()).toBe('liveNotes.failed');
  await panel.show(notes({ paused: true }));
  expect(status()).toBe('liveNotes.paused');
});

it('an empty meeting says so in one line and offers nothing to hand off', async () => {
  const panel = await mount(meeting({ cards: [], alternativeGroups: [] }));
  expect(panel.container.querySelector('[data-panel-empty]')?.textContent).toBe('empty');
  expect(panel.footer()).toBeNull();
});

it('over the conversation, Escape closes it; the three columns name what they hold even when empty', async () => {
  const over = await mount(meeting(), { layout: 'over' });
  await act(async () =>
    over.entry('g').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
  );
  expect(over.on.close).toHaveBeenCalledOnce();
  const wide = await mount(meeting({ cards: [cards[2]], alternativeGroups: [] }), {
    layout: 'wide',
  });
  expect(wide.container.textContent).not.toContain('allDecided');
  expect(wide.lane('agreed')).toEqual(['agreed']);
  expect(wide.container.querySelector('[data-decision-lane="decide"]')?.textContent).toContain(
    'nothingToDecide',
  );
  await wide.press(wide.container.querySelector('footer')!, 'handOff');
  expect(wide.on.handOff).toHaveBeenCalledOnce();
  expect(wide.container.querySelector('[data-decision-lane="verify"]')?.textContent).toContain(
    'nothingToVerify',
  );
});

it('copies a card put off for later under its own word, not as something decided', async () => {
  const writeText = vi.fn(async (_text: string) => {});
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  cleanup.push(async () => void Reflect.deleteProperty(navigator, 'clipboard'));
  const panel = await mount(
    meeting({ cardDispositions: [ruled('against', 'scope'), ruled('unsure', 'risks')] }),
  );
  await panel.press(panel.container, 'panelActions');
  await panel.press(document, 'copyDecided');
  const copied = writeText.mock.calls[0]?.[0].split('\n');
  expect(copied).toHaveLength(2);
  expect(copied).toContain(`- ${cards.find((c) => c.cardId === 'against')?.text}`);
  expect(copied).toContain(`- ruled.later: ${cards.find((c) => c.cardId === 'unsure')?.text}`);
});
