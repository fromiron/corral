// @vitest-environment jsdom
import type { MeetingView } from '@corral/contracts';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({ services: {} as any }));
const translate = vi.hoisted(() =>
  Object.assign(
    (key: string, values?: Record<string, unknown>) =>
      values ? `${key}(${Object.values(values).join(',')})` : key,
    { has: () => true },
  ),
);
vi.mock('use-intl', () => ({
  useTranslations: () => translate,
  useFormatter: () => ({ dateTime: () => 'local-date' }),
}));
vi.mock('../../../services.tsx', () => ({ useServices: () => fixture.services }));

const { MeetingBoard } = await import('./MeetingBoard.tsx');
const { BoardPulse } = await import('./BoardPulse.tsx');
const { cardForLink } = await import('./boardModel.ts');
const { meetingDecisionEdits } = await import('./decisionDraft.ts');
type BoardProps = Parameters<typeof MeetingBoard>[0];

const ref = (roundId: string, participantId: string) => ({ roundId, participantId });
const content = {
  goal: 'Ship safely',
  scope: ['web'],
  excludedScope: [],
  acceptanceCriteria: ['tests pass', 'docs updated'],
  remainingDissent: [],
  evidence: [],
  risks: [],
  actions: [],
  rejectedAlternatives: [],
};
const view = {
  sessionId: 'meeting',
  revision: 3,
  config: {
    version: 1,
    participants: [
      { participantId: 'p1', name: 'Architect' },
      { participantId: 'p2', name: 'Tester' },
    ],
    secretary: { modelProfile: 'a' },
  },
  rounds: [
    {
      roundId: 'round_1',
      commandId: 'cmd_1',
      kind: 'all',
      participantIds: ['p1', 'p2'],
      active: false,
      answers: [
        { participantId: 'p1', status: 'answered', text: 'We could Ship on Friday after tests' },
        { participantId: 'p2', status: 'answered', text: 'the exact words matter' },
      ],
    },
    {
      roundId: 'round_2',
      commandId: 'cmd_2',
      kind: 'mention',
      challengeCardId: 'c_claim',
      participantIds: ['p2'],
      active: false,
      answers: [{ participantId: 'p2', status: 'answered', text: 'Friday is too soon' }],
    },
  ],
  minutes: [
    {
      minutesId: 'm1',
      roundId: 'round_1',
      createdAt: 'now',
      error: null,
      document: {
        issues: ['Release date'],
        claims: [],
        agreements: [],
        remainingDissent: [],
        unverifiedFacts: [],
        candidates: [{ candidateId: 'cand_1', content }],
      },
    },
  ],
  decisions: [],
  board: {
    cards: [
      { cardId: 'c_candidate', kind: 'candidate', text: 'Ship safely', sourceRefs: [] },
      {
        cardId: 'c_unverified',
        kind: 'unverified',
        title: 'Size',
        text: 'Migration size',
        sourceRefs: [],
      },
      { cardId: 'c_issue', kind: 'issue', text: 'Release date', sourceRefs: [] },
      {
        cardId: 'c_claim',
        kind: 'claim',
        text: 'Ship on Friday',
        sourceRefs: [ref('round_1', 'p1')],
      },
      {
        cardId: 'c_claim2',
        kind: 'claim',
        text: 'Wait a week',
        sourceRefs: [ref('round_1', 'p2')],
      },
      { cardId: 'c_pin', kind: 'pin', text: 'exact words', sourceRefs: [ref('round_1', 'p2')] },
      {
        cardId: 'c_agree',
        kind: 'agreement',
        text: 'Tests first',
        sourceRefs: [ref('round_1', 'p1'), ref('round_1', 'p2')],
      },
      {
        cardId: 'c_dissent',
        kind: 'dissent',
        text: 'Rollout timing',
        sourceRefs: [ref('round_1', 'p2')],
      },
      {
        cardId: 'c_open',
        kind: 'dissent',
        text: 'Too early to ship',
        sourceRefs: [ref('round_1', 'p2')],
      },
    ],
    alternativeGroups: [],
    challenges: [{ cardId: 'c_claim', roundId: 'round_2', participantIds: ['p2'] }],
    cardDispositions: [{ disposition: 'rejected', cardId: 'c_dissent', itemId: 'item_dissent' }],
    commands: [],
  },
  queued: null,
  rebuttal: null,
} as unknown as MeetingView;
const withBoard = (change: Record<string, unknown>, rest: Record<string, unknown> = {}) =>
  ({ ...view, ...rest, board: { ...view.board, ...change } }) as unknown as MeetingView;
const alternatives = withBoard({
  alternativeGroups: [
    {
      groupId: 'g1',
      label: 'Release day',
      cardIds: ['c_claim', 'c_claim2'],
      proposedBy: 'secretary',
    },
  ],
});

let root: Root | null = null;
let host: HTMLElement;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.getAnimations ??= () => [];
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host?.remove();
  meetingDecisionEdits.setState({}, true);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function mount(
  props: { current?: MeetingView } & Partial<
    Pick<BoardProps, 'arrangement' | 'focus' | 'seen'>
  > = {},
) {
  const current = props.current ?? view;
  const board = vi.fn(async (_sessionId: string, _request: any) => ({ ok: true }));
  const meetings = {
    board,
    view: vi.fn(async () => ({ ...current, revision: 4 })),
    adopt: vi.fn(),
  };
  fixture.services = { meetings };
  const onChanged = vi.fn(async () => {});
  const onShowAnswer = vi.fn();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  const render = (next: Partial<BoardProps> = {}) =>
    act(() =>
      root?.render(
        <MeetingBoard
          view={current}
          mode="mock"
          arrangement={props.arrangement ?? 'lanes'}
          focus={props.focus ?? null}
          seen={props.seen ?? current.board?.cards.length ?? 0}
          onChanged={onChanged}
          onShowAnswer={onShowAnswer}
          {...next}
        />,
      ),
    );
  render();
  return { meetings, board, onChanged, onShowAnswer, render };
}

const card = (id: string) => {
  const found = host.querySelector<HTMLElement>(`[data-board-card="${id}"]`);
  if (!found) throw new Error(`no card ${id}`);
  return found;
};
const lane = (id: string) => {
  const found = host.querySelector<HTMLElement>(`[data-board-lane="${id}"]`);
  if (!found) throw new Error(`no lane ${id}`);
  return found;
};
const cardsIn = (within: Element | null | undefined) =>
  [...(within?.querySelectorAll<HTMLElement>('[data-board-card]') ?? [])].map(
    (item) => item.dataset.boardCard,
  );
const button = (within: Element, name: string) => {
  const found = [...within.querySelectorAll<HTMLButtonElement>('button')].find(
    (item) => (item.getAttribute('aria-label') ?? item.textContent) === name,
  );
  if (!found) throw new Error(`no button ${name}`);
  return found;
};
const press = (target: Element | null | undefined) =>
  act(async () => (target as HTMLElement | null | undefined)?.click());
const choose = async (text: string) => {
  const box = host.querySelector<HTMLElement>(`[role="checkbox"][aria-label="select(${text})"]`);
  if (!box) throw new Error(`no checkbox ${text}`);
  await act(async () => box.click());
};
const toolbar = () => host.querySelector<HTMLElement>('[data-board-toolbar]');
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
const menuItems = () =>
  [...document.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]')].map(
    (item) => item.getAttribute('aria-label') ?? item.textContent,
  );
const menuItem = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (item) => (item.getAttribute('aria-label') ?? item.textContent) === name,
  );
const closeMenus = () =>
  act(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
const tabName = (tab: Element | null | undefined) =>
  tab?.querySelector('[aria-hidden="true"]')?.textContent ?? '';
const lastAction = (board: ReturnType<typeof mount>['board']) =>
  board.mock.calls.at(-1)?.[1].action;

it('files each card in one lane by what the person does next; the rest folds under the minutes', async () => {
  const f = mount();
  expect(
    [...host.querySelectorAll<HTMLElement>('[data-board-lane]')].map((l) => l.dataset.boardLane),
  ).toEqual(['decide', 'verify', 'settled']);
  expect(cardsIn(lane('decide'))).toEqual(['c_open']);
  expect(cardsIn(lane('verify'))).toEqual(['c_unverified']);
  expect(cardsIn(lane('settled'))).toEqual(['c_agree', 'c_dissent']);
  // The candidate is the gate's; it is not a card on the board.
  expect(host.querySelector('[data-board-card="c_candidate"]')).toBeNull();
  const record = host.querySelector<HTMLDetailsElement>('details[data-board-record]');
  expect(record?.open).toBe(false);
  expect(record?.querySelector('summary')?.firstChild?.textContent).toBe('lanes.record 4');
  // The fold carries when the secretary last wrote the minutes, in the reader's own time.
  const written = record?.querySelector('summary time');
  expect(written?.getAttribute('datetime')).toBe('now');
  expect(written?.textContent).toBe('local-date');
  expect(cardsIn(record?.querySelector('[data-board-group="issue"]'))).toEqual(['c_issue']);
  expect(cardsIn(record?.querySelector('[data-board-speaker="p1"]'))).toEqual(['c_claim']);
  expect(cardsIn(record?.querySelector('[data-board-speaker="p2"]'))).toEqual([
    'c_claim2',
    'c_pin',
  ]);
  expect(card('c_unverified').querySelector('h4')?.textContent).toBe('Size');
  // Under its speaker a card names only the round; elsewhere it names the speaker too.
  const source = card('c_claim').querySelector<HTMLElement>('[data-board-source]');
  expect(source?.textContent).toBe('source(1)');
  expect(card('c_open').querySelector('[data-board-source]')?.textContent).toBe(
    'sourceBy(Tester,1)',
  );
  await press(source);
  expect(f.onShowAnswer).toHaveBeenCalledWith(ref('round_1', 'p1'));
  expect(card('c_pin').textContent).toContain('pinned');
  expect(card('c_dissent').querySelector('[data-board-rejected]')?.textContent).toBe('rejected');
  const asked = card('c_claim').querySelector<HTMLElement>('[data-board-challenge]');
  expect(asked?.textContent).toContain('challengeAsked(Tester)');
  await press(asked?.querySelector('[data-board-source]'));
  expect(f.onShowAnswer).toHaveBeenLastCalledWith(ref('round_2', 'p2'));
});

it('a card under challenge waits in the check lane until someone has answered', () => {
  const waiting = {
    ...withBoard({}),
    rounds: [
      view.rounds[0],
      { ...view.rounds[1], active: true, answers: [{ participantId: 'p2', status: 'running' }] },
    ],
  } as unknown as MeetingView;
  mount({ current: waiting });
  expect(cardsIn(lane('verify'))).toEqual(['c_unverified', 'c_claim']);
  expect(cardsIn(host.querySelector('[data-board-speaker="p1"]'))).toEqual([]);
});

it('beside the conversation the lanes are tabs with counts, opened on the first one with work', async () => {
  mount({ arrangement: 'tabs', current: withBoard({ cardDispositions: [] }) });
  const tabs = [...host.querySelectorAll<HTMLElement>('[role="tab"]')];
  expect(tabs.map(tabName)).toEqual(['lanes.decide 2', 'lanes.verify 1', 'lanes.settled 1']);
  expect(tabs.map((tab) => tab.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false']);
  expect(cardsIn(host)).toContain('c_open');
  await press(tabs[2]);
  expect(cardsIn(host.querySelector('[data-board-lane="settled"]'))).toEqual(['c_agree']);
});

it('a tab with nothing in it has no count, and the first tab with cards opens', () => {
  mount({
    arrangement: 'tabs',
    current: withBoard({
      cardDispositions: [
        { disposition: 'rejected', cardId: 'c_dissent', itemId: 'item_dissent' },
        { disposition: 'rejected', cardId: 'c_open', itemId: 'item_open' },
      ],
    }),
  });
  const tabs = [...host.querySelectorAll<HTMLElement>('[role="tab"]')];
  expect(tabs.map(tabName)).toEqual(['lanes.decide', 'lanes.verify 1', 'lanes.settled 3']);
  expect(tabs[1]?.getAttribute('aria-selected')).toBe('true');
});

it('one press adopts a card into the field its kind suggests, or rejects it', async () => {
  const f = mount();
  await press(button(card('c_unverified'), 'adopt'));
  expect(f.board.mock.calls[0]?.[1]).toMatchObject({
    expectedRevision: 4,
    action: {
      kind: 'set_card_disposition',
      cardId: 'c_unverified',
      disposition: 'adopted',
      field: 'risks',
    },
  });
  await press(button(card('c_claim'), 'adopt'));
  expect(lastAction(f.board)).toMatchObject({ cardId: 'c_claim', field: 'evidence' });
  await press(button(card('c_agree'), 'adopt'));
  expect(lastAction(f.board)).toMatchObject({ cardId: 'c_agree', field: 'scope' });
  await press(button(card('c_open'), 'reject'));
  expect(lastAction(f.board)).toEqual({
    kind: 'set_card_disposition',
    cardId: 'c_open',
    disposition: 'rejected',
  });
  expect(f.onChanged).toHaveBeenCalled();
});

it('a ruling is filed again from its chip and reopened with undo', async () => {
  const f = mount({
    current: withBoard({
      cardDispositions: [
        { disposition: 'rejected', cardId: 'c_dissent', itemId: 'item_dissent' },
        { disposition: 'adopted', cardId: 'c_agree', itemId: 'item_agree', field: 'scope' },
      ],
    }),
  });
  const chip = card('c_agree').querySelector<HTMLElement>('[data-board-filed="scope"]');
  expect(chip?.textContent).toBe('adopted(scope)');
  expect(card('c_agree').textContent).not.toContain('reject');
  await press(chip);
  await settle();
  expect(menuItems()).toEqual([
    'scope',
    'excludedScope',
    'acceptanceCriteria',
    'remainingDissent',
    'evidence',
    'risks',
    'actions',
  ]);
  await press(menuItem('acceptanceCriteria'));
  expect(lastAction(f.board)).toEqual({
    kind: 'set_card_disposition',
    cardId: 'c_agree',
    disposition: 'adopted',
    field: 'acceptanceCriteria',
  });
  await closeMenus();
  await press(card('c_dissent').querySelector('[data-board-undo]'));
  expect(lastAction(f.board)).toEqual({ kind: 'clear_card_disposition', cardIds: ['c_dissent'] });
});

it('alternatives are a pick-one card: choosing one settles the group, and it can be reopened', async () => {
  const f = mount({ current: alternatives });
  const group = lane('decide').querySelector<HTMLElement>('[data-board-alternatives="g1"]');
  expect(group?.querySelector('h4')?.textContent).toBe('Release day');
  expect(group?.textContent).toContain('bySecretary');
  expect(cardsIn(group)).toEqual(['c_claim', 'c_claim2']);
  // The options left the minutes: a card stands in one place.
  expect(cardsIn(host.querySelector('[data-board-speaker="p1"]'))).toEqual([]);
  expect(card('c_claim').textContent).toContain('A');
  expect(card('c_claim2').querySelector('[role="checkbox"]')).toBeNull();
  await press(button(card('c_claim2'), 'choose'));
  expect(lastAction(f.board)).toEqual({
    kind: 'choose_alternative',
    groupId: 'g1',
    cardId: 'c_claim2',
    field: 'scope',
  });
  await press(group?.querySelector('[data-board-group-menu]'));
  await settle();
  await press(menuItem('ungroup'));
  expect(lastAction(f.board)).toEqual({ kind: 'ungroup_alternatives', groupId: 'g1' });
});

it('a group with every option ruled on stands under settled and offers to choose again', async () => {
  const f = mount({
    current: withBoard({
      alternativeGroups: [
        { groupId: 'g1', label: 'Release day', cardIds: ['c_claim', 'c_claim2'] },
      ],
      cardDispositions: [
        { disposition: 'rejected', cardId: 'c_claim', itemId: 'item_a' },
        { disposition: 'adopted', cardId: 'c_claim2', itemId: 'item_b', field: 'scope' },
      ],
    }),
  });
  const group = lane('settled').querySelector<HTMLElement>('[data-board-alternatives="g1"]');
  expect(group?.dataset.boardSettled).toBe('true');
  expect(group?.textContent).not.toContain('bySecretary');
  expect(card('c_claim').querySelector('[data-board-rejected]')).not.toBeNull();
  expect(card('c_claim').querySelector('[data-board-undo]')).toBeNull();
  const again = card('c_claim2').querySelector<HTMLElement>('[data-board-undo]');
  expect(again?.getAttribute('aria-label')).toBe('chooseAgain');
  await press(again);
  expect(lastAction(f.board)).toEqual({
    kind: 'clear_card_disposition',
    cardIds: ['c_claim', 'c_claim2'],
  });
});

it('the card menu, the context menu and the selection bar act on the same cards', async () => {
  mount();
  // Pinning is offered only where the card is a passage of a successful answer.
  const single = ['pin', 'challenge', 'adoptAs', 'reject'];
  await press(card('c_claim').querySelector('[data-board-card-menu]'));
  await vi.waitFor(() => expect(menuItems()).toEqual(single));
  await closeMenus();
  await press(card('c_claim2').querySelector('[data-board-card-menu]'));
  await vi.waitFor(() => expect(menuItems()).toEqual(['challenge', 'adoptAs', 'reject']));
  await closeMenus();
  await press(card('c_dissent').querySelector('[data-board-card-menu]'));
  await vi.waitFor(() => expect(menuItems()).toEqual(['challenge', 'adoptAs', 'reject', 'undo']));
  await closeMenus();
  await act(async () => {
    card('c_claim').dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 8, clientY: 8 }),
    );
  });
  await vi.waitFor(() => expect(menuItems()).toEqual(single));
  await closeMenus();
  expect(toolbar()).toBeNull();
  await choose('Ship on Friday');
  await choose('Wait a week');
  expect(card('c_claim').dataset.selected).toBe('true');
  expect(
    [...(toolbar()?.querySelectorAll('button') ?? [])].map((item) => item.textContent),
  ).toEqual(['group', 'challenge', 'adoptAs', 'reject', 'clearSelection']);
  await press(card('c_claim').querySelector('[data-board-card-menu]'));
  await vi.waitFor(() => expect(menuItems()).toEqual(['group', 'challenge', 'adoptAs', 'reject']));
  await closeMenus();
  await press(button(toolbar() as HTMLElement, 'clearSelection'));
  expect(toolbar()).toBeNull();
});

it('groups checked cards as alternatives, resending the same command after a lost response', async () => {
  const f = mount();
  await choose('Ship on Friday');
  expect(button(toolbar() as HTMLElement, 'group').disabled).toBe(true);
  await choose('Wait a week');
  expect(toolbar()?.textContent).toContain('selected(2)');
  f.board.mockRejectedValueOnce(new Error('connection lost'));
  await press(button(toolbar() as HTMLElement, 'group'));
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('connection lost');
  await press(button(toolbar() as HTMLElement, 'group'));
  expect(f.board).toHaveBeenCalledTimes(2);
  const [first, second] = f.board.mock.calls.map((call) => call[1]);
  expect(second).toEqual(first);
  expect(first).toMatchObject({
    expectedRevision: 4,
    action: {
      kind: 'group_alternatives',
      cardIds: ['c_claim', 'c_claim2'],
      label: 'alternatives(A·B)',
    },
  });
  expect(f.onChanged).toHaveBeenCalled();
});

it('a card to check asks chosen participants for a challenge from the card itself', async () => {
  const f = mount();
  expect(card('c_open').textContent).not.toContain('challengeShort');
  await press(button(card('c_unverified'), 'challengeShort'));
  await settle();
  const dialog = document.querySelector<HTMLElement>('[data-board-challenge-form]');
  expect(dialog?.textContent).toContain('challengeTitle(Migration size)');
  const send = button(dialog as HTMLElement, 'send');
  expect(send.disabled).toBe(true);
  await press(dialog?.querySelector('[data-recipient="p1"]'));
  expect(send.disabled).toBe(false);
  await press(send);
  expect(lastAction(f.board)).toEqual({
    kind: 'challenge_card',
    cardId: 'c_unverified',
    participantIds: ['p1'],
    mode: 'mock',
  });
});

it('adopting or rejecting a card edits only the open draft; adoption stays a separate step', async () => {
  const f = mount();
  meetingDecisionEdits.setState(
    {
      meeting: {
        draft: { minutesId: 'm1', candidateId: 'cand_1', content, boardItems: [] },
        withdrawal: null,
        command: null,
      },
    },
    true,
  );
  await choose('Ship on Friday');
  await press(button(toolbar() as HTMLElement, 'adoptAs'));
  await settle();
  await press(menuItem('scope'));
  expect(lastAction(f.board)).toEqual({
    kind: 'set_card_disposition',
    cardId: 'c_claim',
    disposition: 'adopted',
    field: 'scope',
  });
  expect(meetingDecisionEdits.getState().meeting?.draft?.content.scope).toEqual([
    'web',
    'Ship on Friday',
  ]);
  await closeMenus();
  await press(button(toolbar() as HTMLElement, 'reject'));
  const draft = meetingDecisionEdits.getState().meeting?.draft;
  expect(draft?.content.scope).toEqual(['web']);
  expect(draft?.content.rejectedAlternatives).toEqual(['Ship on Friday']);
  expect(f.meetings.adopt).not.toHaveBeenCalled();
});

it.each([
  ['a card ID', 'c_issue', 'c_issue', 'record'],
  ['a disposed item ID', 'item_dissent', 'c_dissent', 'settled'],
  ['an adopted decision item ID', 'item_agree', 'c_agree', 'settled'],
])(
  'a deep link by %s opens its lane, and reveals, focuses and marks only its card',
  (_link, link, target, where) => {
    const decided = {
      ...view,
      decisions: [
        {
          itemMetadata: [
            { itemId: 'item_agree', field: 'scope', index: 0, boardCardId: 'c_agree' },
          ],
        },
      ],
    } as unknown as MeetingView;
    const revealed: Element[] = [];
    vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) {
      revealed.push(this);
    });
    mount({
      current: decided,
      arrangement: 'tabs',
      focus: { key: `link:${link}`, card: cardForLink(decided, link), lane: null, emphasis: true },
    });
    expect(revealed).toEqual([card(target)]);
    expect(document.activeElement).toBe(card(target));
    expect(
      [...host.querySelectorAll<HTMLElement>('[data-board-linked]')].map(
        (linked) => `${linked.dataset.boardCard}:${linked.dataset.boardLinked}`,
      ),
    ).toEqual([`${target}:true`]);
    if (where === 'record')
      expect(host.querySelector<HTMLDetailsElement>('details[data-board-record]')?.open).toBe(true);
    else
      expect(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain(
        `lanes.${where}`,
      );
  },
);

it('a link that names no card marks nothing and leaves focus alone', () => {
  mount({
    arrangement: 'tabs',
    focus: { key: 'link:x', card: cardForLink(view, 'item_unknown'), lane: null, emphasis: true },
  });
  expect(host.querySelector('[data-board-linked]')).toBeNull();
  expect(document.activeElement).toBe(document.body);
});

it('opened from the live widget, the board lands on that lane and its new card, without a mark', () => {
  const revealed: Element[] = [];
  vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) {
    revealed.push(this);
  });
  const f = mount({ arrangement: 'tabs', focus: { key: 'pulse:1', card: null, lane: 'settled' } });
  expect(tabName(host.querySelector('[role="tab"][aria-selected="true"]'))).toBe('lanes.settled 2');
  expect(revealed).toEqual([lane('settled')]);
  f.render({ focus: { key: 'pulse:2', card: 'c_unverified', lane: 'verify' } });
  expect(tabName(host.querySelector('[role="tab"][aria-selected="true"]'))).toBe('lanes.verify 1');
  expect(document.activeElement).toBe(card('c_unverified'));
  expect(host.querySelector('[data-board-linked]')).toBeNull();
  // The same request does not pull the view again when the board redraws.
  revealed.length = 0;
  f.render({ focus: { key: 'pulse:2', card: 'c_unverified', lane: 'verify' } });
  expect(revealed).toEqual([]);
});

it('cards added since the board was last seen carry a mark', () => {
  mount({ seen: 7 });
  expect(
    [...host.querySelectorAll<HTMLElement>('[data-board-fresh]')].map(
      (mark) => mark.closest<HTMLElement>('[data-board-card]')?.dataset.boardCard,
    ),
  ).toEqual(['c_open', 'c_dissent']);
  expect(card('c_open').querySelector('[data-board-fresh]')?.textContent).toBe('fresh');
});

it('a board that was never seen marks no card, since every card is new', () => {
  mount({ seen: 0 });
  expect(host.querySelectorAll('[data-board-card]').length).toBeGreaterThan(0);
  expect(host.querySelector('[data-board-fresh]')).toBeNull();
});

it('with nothing in the lanes the minutes start unfolded, and no empty tabs are drawn', () => {
  mount({
    arrangement: 'tabs',
    current: withBoard({
      cards: [{ cardId: 'c_issue', kind: 'issue', text: 'Release date', sourceRefs: [] }],
      challenges: [],
      cardDispositions: [],
    }),
  });
  expect(host.querySelector('[role="tab"]')).toBeNull();
  expect(host.querySelector<HTMLDetailsElement>('details[data-board-record]')?.open).toBe(true);
});

it('who did not answer is kept with the minutes, not counted as agreement', () => {
  const silent = {
    ...view,
    rounds: [
      {
        ...view.rounds[0],
        answers: [
          { participantId: 'p1', status: 'answered', text: 'We could Ship on Friday after tests' },
          { participantId: 'p2', status: 'failed', detail: 'offline' },
        ],
      },
    ],
  } as unknown as MeetingView;
  mount({ current: silent });
  const missing = host.querySelector('[data-board-nonresponse]');
  expect(missing?.textContent).toContain('record.nonresponse');
  expect(missing?.querySelector('li')?.textContent).toContain('Tester · answer.failed');
  expect(missing?.querySelector('pre')?.textContent).toBe('offline');
});

it('the live notes switch pauses the secretary and says when it is reading or missed a round', async () => {
  const notes = (liveNotes: Record<string, unknown>) =>
    ({
      ...view,
      liveNotes: {
        available: true,
        paused: false,
        readingRoundId: null,
        readings: [],
        ...liveNotes,
      },
    }) as unknown as MeetingView;
  const f = mount({ current: notes({ readingRoundId: 'round_2' }) });
  const footer = () => host.querySelector<HTMLElement>('[data-board-live-notes]');
  expect(footer()?.querySelector('[role="status"]')?.textContent).toBe('liveNotes.reading');
  const toggle = footer()?.querySelector<HTMLElement>('[role="switch"]');
  expect(toggle?.getAttribute('aria-checked')).toBe('true');
  await press(toggle);
  expect(lastAction(f.board)).toEqual({ kind: 'set_live_notes', paused: true });
  act(() => root?.unmount());
  host.remove();
  mount({
    current: notes({
      readings: [{ roundId: 'round_2', createdAt: 'now', cardIds: [], error: 'unavailable' }],
    }),
  });
  expect(footer()?.querySelector('[role="status"]')?.textContent).toBe('liveNotes.failed');
  act(() => root?.unmount());
  host.remove();
  mount();
  expect(footer()).toBeNull();
});

it('an empty board shows only the live notes switch, and nothing at all without live notes', () => {
  const empty = {
    ...view,
    minutes: [],
    board: { ...view.board, cards: [], challenges: [], cardDispositions: [] },
  } as unknown as MeetingView;
  mount({ current: empty });
  expect(host.querySelector('[data-meeting-board]')).toBeNull();
  act(() => root?.unmount());
  host.remove();
  mount({
    current: {
      ...empty,
      liveNotes: { available: true, paused: true, readingRoundId: null, readings: [] },
    } as unknown as MeetingView,
  });
  expect(host.querySelector('[data-board-lane]')).toBeNull();
  expect(
    host.querySelector('[data-board-live-notes] [role="switch"]')?.getAttribute('aria-checked'),
  ).toBe('false');
});

function mountPulse(current: MeetingView, seen: number) {
  const onOpen = vi.fn();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root?.render(<BoardPulse view={current} seen={seen} onOpen={onOpen} />));
  return onOpen;
}

it('the live widget counts each lane, marks what is new and opens the board on it', async () => {
  const onOpen = mountPulse(
    {
      ...view,
      liveNotes: { available: true, paused: false, readingRoundId: 'round_2', readings: [] },
    } as unknown as MeetingView,
    7,
  );
  const chips = [...host.querySelectorAll<HTMLElement>('[data-pulse-lane]')];
  expect(chips.map((chip) => `${chip.dataset.pulseLane}:${chip.textContent}`)).toEqual([
    'decide:freshlanes.decide1',
    'verify:lanes.verify1',
    'settled:freshlanes.settled2',
  ]);
  expect(host.querySelector('[data-pulse-gate]')?.textContent).toBe('pulse.candidate');
  expect(host.querySelector('[role="status"]')?.textContent).toBe('liveNotes.reading');
  await press(chips[0]);
  expect(onOpen).toHaveBeenLastCalledWith({ lane: 'decide', card: 'c_open' });
  await press(chips[1]);
  expect(onOpen).toHaveBeenLastCalledWith({ lane: 'verify', card: null });
  await press(host.querySelector('[data-pulse-gate]'));
  expect(onOpen).toHaveBeenLastCalledWith({ lane: null, card: null });
});

it('the live widget is absent while the board is empty and nothing is being read', () => {
  mountPulse(
    {
      ...view,
      minutes: [],
      board: { ...view.board, cards: [], cardDispositions: [] },
    } as unknown as MeetingView,
    0,
  );
  expect(host.innerHTML).toBe('');
});
