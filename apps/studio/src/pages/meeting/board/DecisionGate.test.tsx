// @vitest-environment jsdom
import { Identifier, type MeetingView } from '@corral/contracts';
import type { WorkSession } from '@corral/core';
import { act, cloneElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({ services: {} as any }));
vi.mock('../../../services.tsx', () => ({ useServices: () => fixture.services }));
vi.mock('use-intl', () => ({
  useTranslations:
    () => (key: string, values?: { number?: number; goal?: string; count?: number }) =>
      `${key}${values?.number ?? ''}${values?.goal ?? ''}${values?.count === undefined ? '' : `:${values.count}`}`,
}));
vi.mock('../../../workbench/MeetingHandoff.tsx', () => ({
  MeetingHandoff: ({ beside, startOpen, onClose }: any) => (
    <div>
      <p>handoff-action</p>
      {startOpen ? <p>handoff-form</p> : null}
      {onClose ? (
        <button type="button" onClick={onClose}>
          handoff-close
        </button>
      ) : null}
      {beside}
    </div>
  ),
}));
vi.mock('@corral/react/components', () => ({
  fontWeights: { normal: '', semibold: '', bold: '' },
  cn: (...names: unknown[]) => names.filter(Boolean).join(' '),
  focusRing: '',
  useShape: () => ({ container: '' }),
  Elevated: ({ children, offset: _o, ...props }: any) => <div {...props}>{children}</div>,
  Badge: ({ children, variant: _v, color: _c, ...props }: any) => (
    <span {...props}>{children}</span>
  ),
  Textarea: (props: any) => <textarea {...props} />,
  Button: ({ children, variant: _v, size: _s, tone: _t, ...props }: any) => (
    <button {...props}>{children}</button>
  ),
  Menu: ({ children }: any) => <>{children}</>,
  MenuTrigger: ({ render, children }: any) => cloneElement(render, {}, children),
  MenuPopup: ({ children }: any) => <div role="menu">{children}</div>,
  MenuItem: ({ children, variant: _v, ...props }: any) => (
    <button role="menuitem" {...props}>
      {children}
    </button>
  ),
  Select: ({ label, value, options, onValueChange }: any) => (
    <select aria-label={label} value={value} onChange={(e) => onValueChange(e.target.value)}>
      {options.map((o: any) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  ),
}));
const { DecisionGate } = await import('./DecisionGate.tsx');
const { meetingDecisionEdits } = await import('./decisionDraft.ts');
// jsdom does not scroll; a form that opens asks to be brought into view.
Element.prototype.scrollIntoView ??= () => {};
const content = {
  goal: 'Ship safely',
  scope: ['web'],
  excludedScope: ['mobile'],
  acceptanceCriteria: ['tests pass'],
  remainingDissent: ['rollout timing'],
  evidence: ['round_1'],
  risks: ['migration'],
  actions: ['build', 'verify'],
  rejectedAlternatives: ['rewrite'],
};
const decision = {
  versionId: 'v1',
  commandId: 'adopt1',
  minutesId: 'm1',
  candidateId: 'c1',
  supersedesVersionId: null,
  content,
  createdAt: 'now',
};
const view = {
  sessionId: 'meeting',
  revision: 1,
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
      participantIds: ['p1', 'p2'],
      answers: [
        { participantId: 'p1', status: 'answered' },
        { participantId: 'p2', status: 'failed', detail: 'offline' },
      ],
    },
  ],
  minutes: [
    {
      minutesId: 'm1',
      roundId: 'round_1',
      createdAt: 'now',
      error: null,
      document: {
        issues: ['release'],
        claims: [{ roundId: 'round_1', participantId: 'p1', text: 'Ship' }],
        agreements: [],
        remainingDissent: [{ roundId: 'round_1', participantId: 'p1', text: 'rollout timing' }],
        unverifiedFacts: ['migration size'],
        candidates: [{ candidateId: 'c1', content }],
      },
    },
  ],
  decisions: [],
  decisionWithdrawals: [],
} as unknown as MeetingView;
const withCandidates = (...candidates: { candidateId: string; content: typeof content }[]) => {
  const minutes = view.minutes?.[0];
  if (!minutes?.document) throw new Error('The minutes fixture is missing');
  return {
    ...view,
    minutes: [{ ...minutes, document: { ...minutes.document, candidates } }],
  } as MeetingView;
};
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const f of cleanup.splice(0)) await f();
  vi.restoreAllMocks();
  meetingDecisionEdits.setState({}, true);
});
async function mount(current = view, extra: Partial<Parameters<typeof DecisionGate>[0]> = {}) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.spyOn(crypto, 'randomUUID').mockReturnValue('00000000-0000-4000-8000-000000000000');
  const adopt = vi.fn(async (_sessionId: string, _request: { commandId: string }) => ({
    ok: true,
    decision,
  }));
  const withdraw = vi.fn(async (_sessionId: string, _request: { commandId: string }) => ({
    ok: true,
  }));
  fixture.services = { meetings: { adopt, withdraw } };
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const onChange = vi.fn(async () => {});
  await act(async () =>
    root.render(
      <DecisionGate
        session={{ sessionId: 'meeting', projectId: 'project' } as WorkSession}
        view={current}
        onChange={onChange}
        {...extra}
      />,
    ),
  );
  cleanup.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  const button = (text: string) =>
    [...container.querySelectorAll('button')].find((b) => b.textContent === text)!;
  const gate = () => container.querySelector<HTMLElement>('[data-decision-gate]')!;
  return { container, adopt, withdraw, button, gate, onChange };
}
const type = async (box: Element, text: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(box, text);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });

it('opens a superseded decision and focuses the referenced criterion when no source card exists', async () => {
  const past = {
    ...decision,
    itemMetadata: [
      { field: 'acceptanceCriteria' as const, index: 0, itemId: 'past_item', sourceRefs: [] },
    ],
  };
  const latest = {
    ...decision,
    versionId: 'v2',
    supersedesVersionId: 'v1',
    content: { ...content, acceptanceCriteria: ['sign off'] },
  };
  const f = await mount({ ...view, decisions: [past, latest] }, { focusItem: 'past_item' });
  const history = f.container.querySelector('details[data-decision-history]');
  expect(history?.hasAttribute('open')).toBe(true);
  expect(history?.querySelector('details[open] [aria-current=true]')).toBe(document.activeElement);
  expect(document.activeElement?.textContent).toBe('tests pass');
});
it('directs a meeting without discussion back to chat to start', async () => {
  const f = await mount({ ...view, rounds: [], minutes: [] });
  expect(f.gate().dataset.decisionGate).toBe('waiting');
  expect(f.gate().textContent).toBe('startDiscussion');
  expect(f.container.querySelector('button')).toBeNull();
});

it('a candidate stands in the gate with its summary, and adopts only the edited human selection', async () => {
  const f = await mount();
  expect(f.gate().dataset.decisionGate).toBe('candidates');
  expect(f.container.querySelector('[data-gate-state]')?.textContent).toBe('proposed');
  expect(f.container.querySelector('h3')?.textContent).toBe('Ship safely');
  expect(f.container.textContent).toContain('tests pass');
  expect(f.container.textContent).not.toContain('handoff-action');
  expect(f.container.querySelectorAll('button').length).toBe(1);
  await act(async () => f.button('editCandidate').click());
  expect(f.gate().dataset.decisionGate).toBe('draft');
  await type(f.container.querySelector('textarea[name="actions"]')!, 'verify');
  await act(async () => f.button('adopt').click());
  expect(Identifier.safeParse(f.adopt.mock.calls[0]?.[1].commandId).success).toBe(true);
  expect(f.adopt).toHaveBeenCalledWith(
    'meeting',
    expect.objectContaining({
      minutesId: 'm1',
      candidateId: 'c1',
      content: expect.objectContaining({
        actions: ['verify'],
        remainingDissent: ['rollout timing'],
      }),
    }),
  );
});

const sectionsOf = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLElement>('[data-gate-content] [data-final-section]')].map(
    (section) =>
      `${section.dataset.finalSection}: ${[...section.querySelectorAll('li')]
        .map((item) => item.textContent)
        .join(' | ')}`,
  );

it('a plan is laid out in full, in reading order, with what it leaves out in one place', async () => {
  const long = {
    ...content,
    acceptanceCriteria: ['one', 'two', 'three', 'four', 'five'],
  };
  const f = await mount(withCandidates({ candidateId: 'c1', content: long }));
  expect(sectionsOf(f.container)).toEqual([
    'scope: web',
    'excluded: mobile | rewrite',
    'acceptanceCriteria: one | two | three | four | five',
    'actions: build | verify',
    'remainingDissent: rollout timing',
    'evidence: round_1',
    'risks: migration',
  ]);
  expect(f.container.querySelector('details[data-gate-content]')).toBeNull();
});

const everyday = {
  ...content,
  goal: 'Lunch at the noodle place',
  scope: ['The noodle place on 3rd'],
  evidence: ['Closest, and seats six'],
  rejectedAlternatives: ['The burger bar'],
  excludedScope: [],
  acceptanceCriteria: [],
  actions: [],
  remainingDissent: [],
  risks: [],
};

it('an everyday decision reads as what was chosen and why, and is decided in one press', async () => {
  const f = await mount(withCandidates({ candidateId: 'c1', content: everyday }));
  expect(sectionsOf(f.container)).toEqual([
    'chosen: The noodle place on 3rd',
    'reasons: Closest, and seats six',
    'notChosen: The burger bar',
  ]);
  await act(async () => f.container.querySelector<HTMLElement>('[data-gate-decide]')?.click());
  expect(f.container.querySelector('textarea')).toBeNull();
  expect(f.adopt.mock.calls[0]?.[1]).toMatchObject({
    minutesId: 'm1',
    candidateId: 'c1',
    content: everyday,
  });
  // It can still be reviewed field by field first.
  expect(f.button('editCandidate')).toBeDefined();
});

it('an everyday decision is copied, not handed off, until the person asks for the handoff', async () => {
  const writeText = vi.fn(async (_text: string) => {});
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  const f = await mount({
    ...view,
    decisions: [{ ...decision, content: everyday }],
  } as MeetingView);
  expect(f.container.textContent).not.toContain('handoff-action');
  await act(async () => f.button('copyDecision').click());
  expect(writeText).toHaveBeenCalledWith(
    [
      'Lunch at the noodle place',
      '',
      'chosen',
      '- The noodle place on 3rd',
      '',
      'reasons',
      '- Closest, and seats six',
      '',
      'notChosen',
      '- The burger bar',
    ].join('\n'),
  );
  expect(f.button('copied')).toBeDefined();
  await act(async () => f.button('open').click());
  expect(f.container.textContent).toContain('handoff-form');
  expect(f.button('copyDecision')).toBeUndefined();
  await act(async () => f.button('handoff-close').click());
  expect(f.container.textContent).not.toContain('handoff-action');
  expect(f.button('copied')).toBeDefined();
  expect(document.activeElement).toBe(f.container.querySelector('[data-gate-menu]'));
});

const ruledBoard = {
  cards: [
    {
      cardId: 'card_web',
      kind: 'claim',
      title: 'Web first',
      text: 'Ship web first',
      sourceRefs: [{ roundId: 'round_1', participantId: 'p1' }],
    },
  ],
  alternativeGroups: [],
  challenges: [],
  cardDispositions: [
    { disposition: 'adopted', cardId: 'card_web', itemId: 'item_web', field: 'scope' },
  ],
  commands: [],
};

it('before the secretary has written, the gate shows what is decided so far and can ask for the minutes', async () => {
  const onAskSecretary = vi.fn();
  const f = await mount({ ...view, minutes: [], board: ruledBoard } as unknown as MeetingView, {
    onAskSecretary,
  });
  expect(f.gate().dataset.decisionGate).toBe('waiting');
  expect(f.container.querySelector('h3')?.textContent).toBe('soFar');
  expect(sectionsOf(f.container)).toEqual(['chosen: Ship web first']);
  await act(async () => f.container.querySelector<HTMLElement>('[data-gate-ask]')?.click());
  expect(onAskSecretary).toHaveBeenCalledTimes(1);
  for (const unmount of cleanup.splice(0)) await unmount();
  const busy = await mount({ ...view, minutes: [] } as unknown as MeetingView, {
    onAskSecretary,
    askDisabled: true,
  });
  expect(busy.gate().textContent).toBe('waitingaskSecretary');
  expect(busy.container.querySelector<HTMLButtonElement>('[data-gate-ask]')?.disabled).toBe(true);
});

it('a line made from a board card names the card and leads back to it; other lines are plain', async () => {
  const onHot = vi.fn();
  const onShowCard = vi.fn();
  const current = { ...view, board: ruledBoard } as unknown as MeetingView;
  const f = await mount(current, { link: { hot: null, onHot, onShowCard } });
  const lines = f.container.querySelectorAll<HTMLElement>('[data-final-line]');
  expect([...lines].map((line) => `${line.dataset.finalLine}:${line.textContent}`)).toEqual([
    'card_web:Web first — Ship web first',
  ]);
  expect(lines[0]?.dataset.finalHot).toBeUndefined();
  await act(async () => lines[0]?.focus());
  expect(onHot).toHaveBeenLastCalledWith('card_web');
  await act(async () => lines[0]?.click());
  expect(onShowCard).toHaveBeenLastCalledWith('card_web');
  for (const unmount of cleanup.splice(0)) await unmount();
  const lit = await mount(current, { link: { hot: 'card_web', onHot, onShowCard } });
  expect(lit.container.querySelector<HTMLElement>('[data-final-line]')?.dataset.finalHot).toBe(
    'true',
  );
});

it('open dissent and unverified cards are counted as open items, never as a block', async () => {
  const board = {
    cards: [
      { cardId: 'd1', kind: 'dissent', text: 'Too early', sourceRefs: [] },
      { cardId: 'u1', kind: 'unverified', text: 'Load unknown', sourceRefs: [] },
      { cardId: 'u2', kind: 'unverified', text: 'Cost unknown', sourceRefs: [] },
    ],
    alternativeGroups: [],
    challenges: [],
    cardDispositions: [{ disposition: 'rejected', cardId: 'u2', itemId: 'item_u2' }],
    commands: [],
  };
  const f = await mount({ ...view, board } as unknown as MeetingView);
  expect(f.gate().textContent).toContain('openDissent:1 · openUnverified:1');
  expect(f.button('editCandidate').disabled).toBe(false);
});

it('opening a candidate for adoption brings its form into view, focused on the goal', async () => {
  const reveal = vi.spyOn(Element.prototype, 'scrollIntoView');
  const f = await mount();
  f.button('editCandidate').focus();
  await act(async () => f.button('editCandidate').click());
  expect(document.activeElement).toBe(f.container.querySelector('textarea[name="goal"]'));
  expect(reveal).toHaveBeenCalled();
  // Cancelling returns focus to the gate's action, which the form had replaced.
  await act(async () => f.button('cancel').click());
  expect(f.container.querySelector('textarea[name="goal"]')).toBeNull();
  expect(document.activeElement).toBe(f.button('editCandidate'));
});

it('a revision form opens in view and focused, and a draft restored on remount takes no focus', async () => {
  const reveal = vi.spyOn(Element.prototype, 'scrollIntoView');
  const decided = { ...view, decisions: [decision] } as MeetingView;
  const first = await mount(decided);
  await act(async () => first.button('revise').click());
  expect(document.activeElement).toBe(first.container.querySelector('textarea[name="goal"]'));
  await act(async () => first.button('cancel').click());
  expect(document.activeElement).toBe(first.container.querySelector('[data-gate-menu]'));
  await act(async () => first.button('revise').click());
  for (const unmount of cleanup.splice(0)) await unmount();
  reveal.mockClear();
  (document.activeElement as HTMLElement | null)?.blur();
  const second = await mount(decided);
  expect(second.container.querySelector('textarea[name="goal"]')).not.toBeNull();
  expect(document.activeElement).toBe(document.body);
  expect(reveal).not.toHaveBeenCalled();
});

it('several candidates are switched in the gate, in the order the secretary wrote them', async () => {
  const other = { candidateId: 'c2', content: { ...content, goal: 'Rewrite later' } };
  const f = await mount(withCandidates({ candidateId: 'c1', content }, other));
  expect(f.container.querySelector('h3')?.textContent).toBe('Ship safely');
  const picker = f.container.querySelector('select');
  expect([...(picker?.options ?? [])].map((option) => option.textContent)).toEqual([
    'candidateOf1:2',
    'candidateOf2:2',
  ]);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set?.call(
      picker,
      'm1/c2',
    );
    picker?.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(f.container.querySelector('h3')?.textContent).toBe('Rewrite later');
  await act(async () => f.button('editCandidate').click());
  await act(async () => f.button('adopt').click());
  expect(f.adopt.mock.calls[0]?.[1]).toMatchObject({ candidateId: 'c2' });
});

it('an active decision takes the gate with the handoff; other candidates wait in the history', async () => {
  const other = { candidateId: 'c2', content: { ...content, goal: 'Rewrite later' } };
  const f = await mount({
    ...withCandidates({ candidateId: 'c1', content }, other),
    decisions: [decision],
  } as MeetingView);
  expect(f.gate().dataset.decisionGate).toBe('decision');
  expect(f.container.querySelector('[data-gate-state]')?.textContent).toBe('version1');
  expect(f.container.querySelector('h3')?.textContent).toBe('Ship safely');
  expect(f.container.textContent).toContain('handoff-action');
  const history = f.container.querySelector<HTMLDetailsElement>('details[data-decision-history]');
  expect(history?.open).toBe(false);
  expect(history?.querySelector('summary')?.textContent).toBe('history:1');
  // The adopted candidate is the decision above; only the one not adopted is listed.
  expect(history?.querySelector('[data-candidate="c1"]')).toBeNull();
  const pending = history?.querySelector('[data-candidate="c2"]');
  expect(pending?.textContent).toContain('Rewrite later');
  await act(async () => pending?.querySelector('button')?.click());
  expect(f.container.querySelector<HTMLTextAreaElement>('textarea[name="goal"]')?.value).toBe(
    'Rewrite later',
  );
});

it('withdrawn and superseded versions cannot hand off and are kept in the history', async () => {
  const f = await mount({
    ...view,
    decisions: [decision, { ...decision, versionId: 'v2', supersedesVersionId: 'v1' }],
    decisionWithdrawals: [
      { commandId: 'w', versionId: 'v2', reason: 'Changed mind', createdAt: 'now' },
    ],
  } as MeetingView);
  expect(f.gate().dataset.decisionGate).toBe('candidates');
  expect(f.container.textContent).not.toContain('handoff-action');
  const history = f.container.querySelector('details[data-decision-history]');
  const labels = [...(history?.querySelectorAll('h4') ?? [])].map((item) => item.textContent);
  expect(labels).toContain('decisionLabel1Ship safely');
  expect(labels).toContain('decisionLabel2Ship safely');
  expect(history?.textContent).toContain('supersededBy2');
  expect(history?.textContent).toContain('withdrawn: Changed mind');
  // Internal IDs stay folded in the diagnostics.
  expect(labels.some((label) => label?.includes(decision.versionId))).toBe(false);
  const ids = [...(history?.querySelectorAll('details') ?? [])].find((item) =>
    item.querySelector('pre')?.textContent?.includes(decision.versionId),
  );
  expect(ids?.open).toBe(false);
});

it('a lost adoption response reuses the command ID', async () => {
  const f = await mount();
  f.adopt.mockRejectedValueOnce(new Error('offline'));
  await act(async () => f.button('editCandidate').click());
  await act(async () => f.button('adopt').click());
  expect(f.container.querySelector('[role="alert"]')?.textContent).toContain('offline');
  await act(async () => f.button('adopt').click());
  expect(f.adopt.mock.calls[0]?.[1].commandId).toBe(f.adopt.mock.calls[1]?.[1].commandId);
});

it('an edited decision and its unanswered adoption survive a remount of the records', async () => {
  let issued = 0;
  const distinctIds = () =>
    vi
      .spyOn(crypto, 'randomUUID')
      .mockImplementation(
        () => `00000000-0000-4000-8000-${String(++issued).padStart(12, '0')}` as const,
      );
  const first = await mount();
  distinctIds();
  first.adopt.mockRejectedValueOnce(new Error('offline'));
  await act(async () => first.button('editCandidate').click());
  const goal = first.container.querySelector<HTMLTextAreaElement>('textarea[name="goal"]');
  if (!goal) throw new Error('The decision form is missing');
  await type(goal, 'Ship after review');
  await act(async () => first.button('adopt').click());
  // The records close (the drawer, or the panel moving across the breakpoint) and reopen.
  for (const unmount of cleanup.splice(0)) await unmount();
  const second = await mount();
  distinctIds();
  expect(second.container.querySelector<HTMLTextAreaElement>('textarea[name="goal"]')?.value).toBe(
    'Ship after review',
  );
  await act(async () => second.button('adopt').click());
  expect(second.adopt.mock.calls[0]?.[1].commandId).toBe(first.adopt.mock.calls[0]?.[1].commandId);
  expect(second.container.querySelector('textarea[name="goal"]')).toBeNull();
  // Adopted, it is gone for good.
  for (const unmount of cleanup.splice(0)) await unmount();
  const third = await mount();
  expect(third.container.querySelector('textarea[name="goal"]')).toBeNull();
});

it('a half-typed withdrawal reason survives a remount until it is withdrawn or cancelled', async () => {
  const decided = { ...view, decisions: [decision] } as MeetingView;
  const reasonBox = (container: HTMLElement) =>
    container.querySelector<HTMLTextAreaElement>('textarea:not([name])');
  const first = await mount(decided);
  await act(async () => first.button('withdraw').click());
  const reason = reasonBox(first.container);
  if (!reason) throw new Error('The withdrawal form is missing');
  await type(reason, 'Scope chan');
  for (const unmount of cleanup.splice(0)) await unmount();
  const second = await mount(decided);
  expect(reasonBox(second.container)?.value).toBe('Scope chan');
  // Cancelling discards it for good.
  await act(async () => second.button('cancel').click());
  expect(reasonBox(second.container)).toBeNull();
  for (const unmount of cleanup.splice(0)) await unmount();
  const third = await mount(decided);
  expect(reasonBox(third.container)).toBeNull();
  // A confirmed withdrawal does too.
  await act(async () => third.button('withdraw').click());
  const again = reasonBox(third.container);
  if (!again) throw new Error('The withdrawal form is missing');
  await type(again, 'Scope changed');
  await act(async () => third.button('confirmWithdraw').click());
  expect(third.withdraw).toHaveBeenCalledWith(
    'meeting',
    expect.objectContaining({ versionId: 'v1', reason: 'Scope changed' }),
  );
  for (const unmount of cleanup.splice(0)) await unmount();
  const fourth = await mount(decided);
  expect(reasonBox(fourth.container)).toBeNull();
});

it('revisions name the replaced version and withdrawal requires a human reason', async () => {
  const f = await mount({ ...view, decisions: [decision] } as MeetingView);
  await act(async () => f.button('revise').click());
  await act(async () => f.button('adopt').click());
  expect(f.adopt).toHaveBeenCalledWith(
    'meeting',
    expect.objectContaining({ supersedesVersionId: 'v1' }),
  );
  await act(async () => f.button('withdraw').click());
  expect(f.button('confirmWithdraw').disabled).toBe(true);
  const reason = f.container.querySelector('textarea') as HTMLTextAreaElement;
  await type(reason, 'Scope changed');
  await act(async () => f.button('confirmWithdraw').click());
  expect(f.withdraw).toHaveBeenCalledWith(
    'meeting',
    expect.objectContaining({ versionId: 'v1', reason: 'Scope changed' }),
  );
  expect(Identifier.safeParse(f.withdraw.mock.calls[0]?.[1].commandId).success).toBe(true);
});

it('a decision says what the automatic run will not take and which board rulings it lacks', async () => {
  const many = {
    ...content,
    acceptanceCriteria: ['a', 'b', 'c', 'd', 'e', 'f', 'g'],
  };
  const board = {
    cards: [{ cardId: 'card_web', kind: 'claim', text: 'Ship web first', sourceRefs: [] }],
    alternativeGroups: [],
    challenges: [],
    cardDispositions: [
      { disposition: 'adopted', cardId: 'card_web', itemId: 'item_web', field: 'scope' },
    ],
    commands: [],
  };
  const f = await mount({
    ...view,
    board,
    decisions: [{ ...decision, content: many }],
  } as unknown as MeetingView);
  expect(f.container.querySelector('[role="status"].text-warning')?.textContent).toBe(
    'criteriaLimit',
  );
  expect(f.gate().textContent).toContain('unfiled:1');
  expect(f.container.textContent).toContain('handoff-action');
});

it('hangs the gate lists: a wrapped item continues under its text, not under its bullet', async () => {
  const f = await mount();
  const lists = [...f.container.querySelectorAll('ul')].filter((list) => list.querySelector('li'));
  expect(lists.length).toBeGreaterThan(0);
  for (const list of lists) {
    // The bullet sits outside the text's box, in the list's own left padding.
    expect(list.className).toMatch(/\blist-outside\b/);
    expect(list.className).toMatch(/\bpl-\d/);
    expect(list.className).not.toMatch(/\blist-inside\b/);
  }
});

it('board choices fill the candidate draft and adopt with their item identity', async () => {
  const board = {
    cards: [
      {
        cardId: 'card_web',
        kind: 'claim',
        text: 'Ship web first',
        sourceRefs: [{ roundId: 'round_1', participantId: 'p1' }],
      },
      { cardId: 'card_rewrite', kind: 'issue', text: 'Full rewrite', sourceRefs: [] },
    ],
    alternativeGroups: [],
    challenges: [],
    cardDispositions: [
      { disposition: 'adopted', cardId: 'card_web', itemId: 'item_web', field: 'scope' },
      { disposition: 'rejected', cardId: 'card_rewrite', itemId: 'item_rewrite' },
    ],
    commands: [],
  };
  const f = await mount({ ...view, board } as unknown as MeetingView);
  await act(async () => f.button('editCandidate').click());
  expect(f.container.querySelector<HTMLTextAreaElement>('textarea[name="scope"]')?.value).toBe(
    'web\nShip web first',
  );
  await act(async () => f.button('adopt').click());
  expect(f.adopt.mock.calls[0]?.[1]).toMatchObject({
    content: {
      scope: ['web', 'Ship web first'],
      rejectedAlternatives: ['rewrite', 'Full rewrite'],
    },
    itemMetadata: [
      {
        itemId: 'item_web',
        field: 'scope',
        index: 1,
        boardCardId: 'card_web',
        sourceRefs: [{ roundId: 'round_1', participantId: 'p1' }],
      },
      {
        itemId: 'item_rewrite',
        field: 'rejectedAlternatives',
        index: 1,
        boardCardId: 'card_rewrite',
      },
    ],
  });
  expect(f.adopt.mock.calls[0]?.[1]).not.toHaveProperty('boardItems');
});
