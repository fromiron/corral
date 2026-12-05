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
vi.mock('use-intl', () => ({ useTranslations: () => translate }));
vi.mock('../../../services.tsx', () => ({ useServices: () => fixture.services }));

const { MeetingBoard } = await import('./MeetingBoard.tsx');
const { meetingDecisionEdits } = await import('../../../workbench/MeetingDecisions.tsx');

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
      { cardId: 'c_unverified', kind: 'unverified', text: 'Migration size', sourceRefs: [] },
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
    ],
    alternativeGroups: [],
    challenges: [{ cardId: 'c_claim', roundId: 'round_2', participantIds: ['p2'] }],
    cardDispositions: [{ disposition: 'rejected', cardId: 'c_dissent', itemId: 'item_dissent' }],
    commands: [],
  },
  queued: null,
  rebuttal: null,
} as unknown as MeetingView;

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

function mount(props: { current?: MeetingView; focus?: string | null } = {}) {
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
  act(() =>
    root?.render(
      <MeetingBoard
        view={current}
        mode="mock"
        focus={props.focus ?? null}
        onChanged={onChanged}
        onShowAnswer={onShowAnswer}
      />,
    ),
  );
  return { meetings, board, onChanged, onShowAnswer };
}

const card = (id: string) => {
  const found = host.querySelector<HTMLElement>(`[data-board-card="${id}"]`);
  if (!found) throw new Error(`no card ${id}`);
  return found;
};
const choose = async (text: string) => {
  const box = host.querySelector<HTMLElement>(`[role="checkbox"][aria-label="${text}"]`);
  if (!box) throw new Error(`no checkbox ${text}`);
  await act(async () => box.click());
};
const toolbar = () => host.querySelector<HTMLElement>('[data-board-toolbar]');
const toolbarButton = (name: string) =>
  [...(toolbar()?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(
    (button) => button.textContent === name,
  );
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
const menuItems = () =>
  [...document.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]')].map(
    (item) => item.getAttribute('aria-label') ?? item.textContent,
  );
const closeMenus = () =>
  act(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 10));
  });

it('groups cards by type in a fixed order, with counts, sources, pins and dispositions', async () => {
  const f = mount();
  const groups = [...host.querySelectorAll<HTMLElement>('[data-board-group]')];
  expect(groups.map((group) => group.dataset.boardGroup)).toEqual([
    'issue',
    'position',
    'agreement',
    'dissent',
    'unverified',
    'candidate',
  ]);
  expect(groups[1]?.querySelector('h2')?.textContent).toBe('groups.position3');
  expect(card('c_claim').textContent).toContain('Architect');
  await act(async () => card('c_claim').querySelector<HTMLElement>('[data-board-source]')?.click());
  expect(f.onShowAnswer).toHaveBeenCalledWith(ref('round_1', 'p1'));
  expect(card('c_pin').textContent).toContain('pinned');
  expect(card('c_pin').querySelector('svg')).not.toBeNull();
  expect(card('c_dissent').textContent).toContain('rejected');
  expect(card('c_candidate').textContent).toContain('criteria(2)');
  const asked = card('c_claim').querySelector<HTMLElement>('[data-board-challenge]');
  expect(asked?.textContent).toContain('challengeAsked(Tester)');
  await act(async () => asked?.querySelector<HTMLElement>('[data-board-source]')?.click());
  expect(f.onShowAnswer).toHaveBeenLastCalledWith(ref('round_2', 'p2'));
});

it('the card menu, the context menu and the selection bar offer the same actions', async () => {
  mount();
  const expected = ['pin', 'group', 'challenge', 'adoptAs', 'reject'];
  await act(async () =>
    card('c_claim').querySelector<HTMLElement>('[data-board-card-menu]')?.click(),
  );
  await settle();
  expect(menuItems()).toEqual(expected);
  await closeMenus();
  await act(async () => {
    card('c_claim').dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 8, clientY: 8 }),
    );
  });
  await vi.waitFor(() => expect(menuItems()).toEqual(expected));
  await closeMenus();
  expect(toolbar()).toBeNull();
  await choose('Ship on Friday');
  expect(card('c_claim').dataset.selected).toBe('true');
  expect(
    [...(toolbar()?.querySelectorAll('button') ?? [])].map((button) => button.textContent),
  ).toEqual(expected);
});

it('groups checked cards as alternatives, resending the same command after a lost response', async () => {
  const f = mount();
  await choose('Ship on Friday');
  expect(toolbarButton('group')?.disabled).toBe(true);
  await choose('Wait a week');
  expect(toolbar()?.textContent).toContain('selected(2)');
  f.board.mockRejectedValueOnce(new Error('connection lost'));
  await act(async () => toolbarButton('group')?.click());
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('connection lost');
  await act(async () => toolbarButton('group')?.click());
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

it('shows grouped alternatives together under their letters', () => {
  const grouped = {
    ...view,
    board: {
      ...view.board,
      alternativeGroups: [{ groupId: 'g1', label: 'x', cardIds: ['c_claim', 'c_claim2'] }],
    },
  } as MeetingView;
  mount({ current: grouped });
  const group = host.querySelector<HTMLElement>('[data-board-alternatives="g1"]');
  expect(group?.textContent).toContain('alternatives(A·B)');
  expect(group?.querySelector('[data-board-card="c_claim"]')?.textContent).toContain('A');
  expect(group?.querySelector('[data-board-card="c_claim2"]')).not.toBeNull();
  const positions = host.querySelector('[data-board-group="position"]');
  expect(positions?.querySelector('[data-board-card="c_claim"]')).toBeNull();
});

it('asks chosen participants to challenge a card', async () => {
  const f = mount();
  await choose('Wait a week');
  await act(async () => toolbarButton('challenge')?.click());
  await settle();
  const dialog = document.querySelector<HTMLElement>('[data-board-challenge-form]');
  expect(dialog).not.toBeNull();
  const send = [...(dialog?.querySelectorAll('button') ?? [])].find(
    (b) => b.textContent === 'send',
  );
  expect(send?.disabled).toBe(true);
  await act(async () => dialog?.querySelector<HTMLElement>('[data-recipient="p1"]')?.click());
  expect(send?.disabled).toBe(false);
  await act(async () => send?.click());
  expect(f.board).toHaveBeenCalledWith(
    'meeting',
    expect.objectContaining({
      action: { kind: 'challenge_card', cardId: 'c_claim2', participantIds: ['p1'], mode: 'mock' },
    }),
  );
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
  await act(async () => toolbarButton('adoptAs')?.click());
  await settle();
  const scope = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (item) => item.getAttribute('aria-label') === 'scope',
  );
  await act(async () => scope?.click());
  expect(f.board).toHaveBeenLastCalledWith(
    'meeting',
    expect.objectContaining({
      action: {
        kind: 'set_card_disposition',
        cardId: 'c_claim',
        disposition: 'adopted',
        field: 'scope',
      },
    }),
  );
  expect(meetingDecisionEdits.getState().meeting?.draft?.content.scope).toEqual([
    'web',
    'Ship on Friday',
  ]);
  await closeMenus();
  await act(async () => toolbarButton('reject')?.click());
  const draft = meetingDecisionEdits.getState().meeting?.draft;
  expect(draft?.content.scope).toEqual(['web']);
  expect(draft?.content.rejectedAlternatives).toEqual(['Ship on Friday']);
  expect(f.meetings.adopt).not.toHaveBeenCalled();
});

it.each([
  ['a card ID', 'c_issue', 'c_issue'],
  ['a disposed item ID', 'item_dissent', 'c_dissent'],
  ['an adopted decision item ID', 'item_agree', 'c_agree'],
])('a deep link by %s reveals, focuses and marks only its card', (_link, focus, target) => {
  const decided = {
    ...view,
    decisions: [
      {
        itemMetadata: [{ itemId: 'item_agree', field: 'scope', index: 0, boardCardId: 'c_agree' }],
      },
    ],
  } as unknown as MeetingView;
  const revealed: Element[] = [];
  vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) {
    revealed.push(this);
  });
  mount({ current: decided, focus });
  expect(revealed).toEqual([card(target)]);
  expect(document.activeElement).toBe(card(target));
  expect(
    [...host.querySelectorAll<HTMLElement>('[data-board-linked]')].map(
      (linked) => `${linked.dataset.boardCard}:${linked.dataset.boardLinked}`,
    ),
  ).toEqual([`${target}:true`]);
});

it('a link that names no card marks nothing and leaves focus alone', () => {
  mount({ focus: 'item_unknown' });
  expect(host.querySelector('[data-board-linked]')).toBeNull();
  expect(document.activeElement).toBe(document.body);
});
