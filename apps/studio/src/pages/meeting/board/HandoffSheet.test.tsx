// @vitest-environment jsdom
import { ApiError } from '@corral/client';
import {
  type MeetingAdoptDecisionRequest,
  type MeetingHandoffReceipt,
  MeetingHandoffRequest,
  type MeetingView,
} from '@corral/contracts';
import type { WorkSession } from '@corral/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readDraft, writeDraft } from '../../../workbench/sessionDraft.ts';
import { handoffBases } from './handoffDraft.ts';

const fixture = vi.hoisted(() => ({ services: {} as Record<string, unknown> }));
vi.mock('../../../services.tsx', () => ({ useServices: () => fixture.services }));
vi.mock('use-intl', async (original) => ({
  ...(await original<typeof import('use-intl')>()),
  useLocale: () => 'en',
  useTranslations: () =>
    Object.assign(
      (key: string, values?: { names: string }) => (values?.names ? key + ' ' + values.names : key),
      { has: () => true },
    ),
  useFormatter: () => ({ dateTime: (date: Date) => date.toISOString() }),
}));
vi.mock('../../../workbench/useSessionAge.ts', () => ({ useSessionAge: () => () => 'now' }));
vi.mock('../../../workbench/useModels.ts', () => ({ useModelProfiles: () => null }));
vi.mock('../../../workbench/AutoModelMenu.tsx', () => ({
  AutoModelMenu: ({
    onChange,
    missingName,
    showReasoning,
  }: {
    onChange(choice: object): void;
    missingName?: string;
    showReasoning: boolean;
  }) => (
    <button
      type="button"
      onClick={() =>
        onChange({
          modelProfile: 'model-b',
          ...(missingName && showReasoning ? { reasoning: { mode: 'fixed', level: 'high' } } : {}),
        })
      }
    >
      {missingName ? 'switchAdvisor' : 'switchModel'}
    </button>
  ),
}));
vi.mock('../../../workbench/PermissionModePicker.tsx', () => ({
  PermissionModePicker: ({ value, onChange }: { value?: string; onChange(mode: string): void }) => (
    <button type="button" data-permission={value} onClick={() => onChange('accept_checks')}>
      acceptChecks
    </button>
  ),
}));
vi.mock('@corral/react/components', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@corral/react/components')>()),
  Select: ({
    label,
    value,
    options,
    disabled,
    onValueChange,
  }: {
    label: string;
    value: string;
    options: { value: string; label: string }[];
    disabled?: boolean;
    onValueChange(value: string): void;
  }) => (
    <select
      aria-label={label}
      value={value}
      disabled={disabled}
      onChange={(event) => onValueChange(event.target.value)}
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  ),
}));
const { HandoffSheet } = await import('./HandoffSheet.tsx');

const receipt = {
  commandId: 'h',
  sourceSessionId: 'meeting',
  decisionVersionId: 'v1',
  targetSessionId: 'work',
  action: 'start',
  mode: 'mock',
  brief: 'Do work',
  state: 'started',
  detail: null,
  runId: 'run',
  createdAt: '2026-12-23T00:00:00.000Z',
  result: null,
} as unknown as MeetingHandoffReceipt;

const card = (cardId: string, change: object = {}) => ({
  cardId,
  kind: 'claim',
  text: `Text of ${cardId}`,
  sourceRefs: [],
  ...change,
});
const board = {
  cards: [
    card('a', { title: 'Server first' }),
    card('b', { title: 'Device first' }),
    card('agreed', { kind: 'agreement', title: 'Safety', text: 'Never overwrite' }),
    card('unsure', { kind: 'unverified', text: 'Clocks agree' }),
  ],
  alternativeGroups: [
    { groupId: 'g', label: 'Which copy wins?', topic: 'Copies', cardIds: ['a', 'b'] },
  ],
  challenges: [],
  cardDispositions: [
    { cardId: 'a', itemId: 'ia', disposition: 'adopted', field: 'scope' },
    { cardId: 'b', itemId: 'ib', disposition: 'rejected' },
  ],
  commands: [],
};
const minutes = (
  minutesId: string,
  goal: string,
  criteria: string[] = [],
  change: object = {},
) => ({
  minutesId,
  roundId: 'r1',
  createdAt: `2026-12-23T00:00:0${minutesId.length}.000Z`,
  error: null,
  document: {
    candidates: [
      {
        candidateId: 'c1',
        content: {
          goal,
          scope: [],
          excludedScope: [],
          acceptanceCriteria: criteria,
          remainingDissent: [],
          evidence: [],
          risks: [],
          actions: [],
          rejectedAlternatives: [],
          ...change,
        },
      },
    ],
  },
});
const meeting = (change: object = {}) =>
  ({
    sessionId: 'meeting',
    revision: 1,
    config: { participants: [], secretary: { modelProfile: 'model-a' } },
    rounds: [],
    queued: null,
    decisions: [],
    minutes: [],
    board,
    ...change,
  }) as unknown as MeetingView;

const cleanup: (() => Promise<void>)[] = [];
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  window.matchMedia ??= (() => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  })) as unknown as typeof window.matchMedia;
});
afterEach(async () => {
  for (const done of cleanup.splice(0)) await done();
  window.localStorage.clear();
  vi.restoreAllMocks();
});

async function mount(first: MeetingView = meeting(), sessions: object[] = []) {
  const api = {
    send: vi.fn(async (_id: string, _request: MeetingHandoffRequest) => ({ handoff: receipt })),
    receipt: vi.fn(async () => ({ handoff: null as MeetingHandoffReceipt | null })),
  };
  const adopt = vi.fn(async (_id: string, _request: MeetingAdoptDecisionRequest) => ({
    ok: true as boolean,
    message: '',
    decision: { versionId: 'v1' },
  }));
  let current = first;
  const latest = vi.fn(async () => current);
  fixture.services = {
    mode: 'server',
    meetings: { adopt, view: latest },
    meetingHandoffs: api,
    repository: {
      listSessions: vi.fn(async () =>
        [
          { sessionId: 'work', title: 'Work', updatedAt: '2026-12-01T00:00:00.000Z' },
          ...sessions,
        ].map((item) => ({ projectId: 'project', archivedAt: null, ...item })),
      ),
    },
  };
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const onOpen = vi.fn();
  const onMinutes = vi.fn();
  const show = (view: MeetingView) => {
    current = view;
    return act(async () =>
      root.render(
        <HandoffSheet
          session={{ sessionId: 'meeting', projectId: 'project', title: 'Recovery' } as WorkSession}
          view={view}
          mode="mock"
          open
          onOpen={onOpen}
          onChange={async () => {}}
          minutesDisabled={false}
          onMinutes={onMinutes}
        />,
      ),
    );
  };
  await show(first);
  cleanup.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  const button = (text: string) => {
    const found = [...document.querySelectorAll('button')].find((b) => b.textContent === text);
    if (!found) throw new Error(`no button ${text}`);
    return found;
  };
  const press = (text: string) => act(async () => button(text).click());
  const field = (id: 'goal' | 'criteria') =>
    document.querySelector<HTMLTextAreaElement>(`#handoff-${id}`)!;
  const editCriteria = () =>
    act(async () => document.querySelector<HTMLElement>('[data-edit-criteria]')?.click());
  const criteria = () => field('criteria')?.value ?? lines('criteria').join('\n');
  const write = async (id: 'goal' | 'criteria', text: string) => {
    if (id === 'criteria') await editCriteria();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
        field(id),
        text,
      );
      field(id).dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  const details = () =>
    act(async () => {
      const node = document.querySelector<HTMLDetailsElement>('[data-handoff-details]')!;
      node.open = true;
      node.dispatchEvent(new Event('toggle'));
    });
  const target = () => document.querySelector<HTMLSelectElement>('select[aria-label="target"]')!;
  const aim = (value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set?.call(
        target(),
        value,
      );
      target().dispatchEvent(new Event('change', { bubbles: true }));
    });
  const candidate = (goal: string) =>
    act(async () => {
      const select = document.querySelector<HTMLSelectElement>('select[aria-label="candidate"]')!;
      const key = goal === 'First goal' ? 'm/c1' : 'mm/c1';
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set?.call(select, key);
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
  const lines = (id: string) =>
    [...document.querySelectorAll(`[data-handoff-lines="${id}"] li`)].map((li) => li.textContent);
  const alert = () => document.querySelector('[role="alert"]')?.textContent ?? null;
  return {
    candidate,
    api,
    adopt,
    onOpen,
    onMinutes,
    latest,
    show,
    button,
    press,
    field,
    criteria,
    write,
    details,
    target,
    aim,
    lines,
    alert,
  };
}

it('opens with the start in hand, and nothing left to fill in', async () => {
  const sheet = await mount();
  await vi.waitFor(() => expect(document.activeElement).toBe(sheet.button('start')));
  expect(sheet.criteria()).toBe('');
  expect(sheet.field('criteria')).toBeNull();
  const held = new KeyboardEvent('keydown', {
    key: 'Enter',
    repeat: true,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => sheet.button('start').dispatchEvent(held));
  expect(held.defaultPrevented).toBe(true);
  await sheet.write('criteria', 'A lost draft opens');
  await sheet.press('start');
  expect(sheet.adopt.mock.calls[0]?.[1].content.acceptanceCriteria).toEqual(['A lost draft opens']);
  expect(sheet.adopt.mock.calls[0]?.[1].generatedGoal).toBe(true);
});

it('hands off what the panel shows: the choices, the agreements and what is still open', async () => {
  const sheet = await mount();
  expect(sheet.field('goal').value).toBe('decidedGoal Server first');
  expect(sheet.lines('decided')).toEqual(['Which copy wins?: Server first (Text of a)']);
  expect(sheet.lines('agreed')).toEqual(['Safety (Never overwrite)']);
  expect(sheet.lines('undecided')).toEqual(['Clocks agree']);
  await sheet.write('goal', 'Bring lost text back');
  await sheet.write('criteria', 'A lost draft opens\n\nNothing is overwritten');
  await sheet.press('start');
  const adopted = sheet.adopt.mock.calls[0]?.[1];
  expect(adopted?.content).toMatchObject({
    goal: 'Bring lost text back',
    acceptanceCriteria: ['A lost draft opens', 'Nothing is overwritten'],
    remainingDissent: ['Clocks agree'],
    rejectedAlternatives: ['Which copy wins?: Device first (Text of b)'],
    scope: ['Which copy wins?: Server first (Text of a)'],
    agreements: ['Safety (Never overwrite)'],
  });
  expect(adopted?.minutesId).toBeUndefined();
  expect(adopted?.generatedGoal).toBeUndefined();
  const sent = sheet.api.send.mock.calls[0]?.[1];
  expect(MeetingHandoffRequest.safeParse(sent).success).toBe(true);
  expect(sent).toMatchObject({
    decisionVersionId: 'v1',
    action: 'start',
    target: { kind: 'new', title: 'Bring lost text back' },
  });
  expect(sheet.onOpen).toHaveBeenCalledWith(false, true);
});

it('a draft that arrives fills only the fields the person left alone', async () => {
  const sheet = await mount();
  await sheet.write('goal', 'My own words');
  await sheet.press('askDraft');
  expect(sheet.onMinutes).toHaveBeenCalledOnce();
  await sheet.show(meeting({ minutes: [minutes('m', 'Drafted goal', ['Drafted criterion'])] }));
  expect(sheet.field('goal').value).toBe('My own words');
  expect(sheet.criteria()).toBe('Drafted criterion');
  await sheet.press('start');
  expect(sheet.adopt.mock.calls[0]?.[1]).toMatchObject({ minutesId: 'm', candidateId: 'c1' });
});

it('keeps what the person wrote on each draft while they look at another', async () => {
  const sheet = await mount(
    meeting({
      minutes: [minutes('m', 'First goal', ['One']), minutes('mm', 'Second goal', ['Two'])],
    }),
  );
  expect(sheet.field('goal').value).toBe('Second goal');
  await sheet.write('goal', 'My second');
  await sheet.write('criteria', '');
  await sheet.candidate('First goal');
  expect(sheet.field('goal').value).toBe('First goal');
  await sheet.write('goal', 'My first');
  await sheet.candidate('Second goal');
  expect(sheet.field('goal').value).toBe('My second');
  expect(sheet.criteria()).toBe('');
  await sheet.candidate('First goal');
  expect(sheet.field('goal').value).toBe('My first');
  expect(sheet.criteria()).toBe('One');
});

it('the rest of a draft goes along unless the person leaves it out', async () => {
  const drafted = meeting({ minutes: [minutes('m', 'Goal', [], { risks: ['Slow sync'] })] });
  const sheet = await mount(drafted);
  await sheet.press('leaveOutRest');
  await sheet.press('start');
  expect(sheet.adopt.mock.calls[0]?.[1].content.risks).toEqual([]);
  await sheet.press('leaveOutRest');
  await sheet.press('keepRest');
  await sheet.press('start');
  expect(sheet.adopt.mock.calls[1]?.[1].content.risks).toEqual(['Slow sync']);
});

it('the same content is handed off again without a second version', async () => {
  const sheet = await mount();
  await sheet.write('criteria', 'It works');
  await sheet.press('start');
  const { commandId: _command, ...adopted } = sheet.adopt.mock.calls[0]![1];
  await sheet.show(
    meeting({
      decisions: [
        { ...adopted, versionId: 'v7', createdAt: '2026-12-23T01:00:00.000Z', withdrawn: null },
      ],
    }),
  );
  await sheet.press('start');
  expect(sheet.adopt).toHaveBeenCalledTimes(1);
  expect(sheet.api.send.mock.calls[1]?.[1].decisionVersionId).toBe('v7');
  await sheet.write('criteria', 'It works offline');
  await sheet.press('start');
  expect(sheet.adopt.mock.calls[1]?.[1].supersedesVersionId).toBe('v7');
});

it('sends every criterion in full and only blocks an empty goal', async () => {
  const sheet = await mount();
  const criteria = ['x'.repeat(201), ...Array.from({ length: 6 }, (_, n) => `Criterion ${n}`)];
  await sheet.write('criteria', criteria.join('\n'));
  expect(sheet.alert()).toBeNull();
  await sheet.press('start');
  expect(sheet.adopt.mock.calls[0]?.[1].content.acceptanceCriteria).toEqual(criteria);
  await sheet.write('criteria', '');
  expect(sheet.button('start').disabled).toBe(false);
  await sheet.write('goal', '  ');
  expect(sheet.button('start').disabled).toBe(true);
});

it('a refused decision or start says why and keeps what was written', async () => {
  const sheet = await mount();
  await sheet.write('goal', 'My own words');
  sheet.adopt.mockResolvedValueOnce({ ok: false, message: 'refused', decision: { versionId: '' } });
  await sheet.press('start');
  expect(sheet.alert()).toBe('refused');
  expect(sheet.api.send).not.toHaveBeenCalled();
  sheet.api.send.mockResolvedValueOnce({ handoff: { ...receipt, state: 'refused' } });
  await sheet.press('start');
  expect(sheet.alert()).toBe('state.refused');
  expect(sheet.field('goal').value).toBe('My own words');
  expect(sheet.onOpen).not.toHaveBeenCalled();
});

it('offers the project’s open conversations, tells same titles apart, and keeps unsent input', async () => {
  writeDraft('work', 'Keep this request');
  const sheet = await mount(meeting(), [
    { sessionId: 'twin', title: 'Work', updatedAt: '2026-12-02T00:00:00.000Z' },
    { sessionId: 'notes', title: 'Notes', updatedAt: '2026-12-02T00:00:00.000Z' },
    { sessionId: 'meeting2', title: 'Other meeting', meeting: {} },
    { sessionId: 'archived', title: 'Archived', archivedAt: 'date' },
    { sessionId: 'foreign', title: 'Other project', projectId: 'foreign' },
  ]);
  await sheet.details();
  expect([...sheet.target().options].map((option) => option.textContent)).toEqual([
    'newSession',
    'Work · 2026-12-01T00:00:00.000Z',
    'Work · 2026-12-02T00:00:00.000Z',
    'Notes',
  ]);
  await sheet.aim('work');
  await sheet.press('start');
  expect(sheet.api.send.mock.calls[0]?.[1]).toMatchObject({
    target: { kind: 'existing', sessionId: 'work' },
    targetHasDraft: true,
  });
  expect(readDraft('work')).toBe('Keep this request');
});

it('sends the chosen model, permissions and an Advisor only when it was turned on', async () => {
  const sheet = await mount();
  await sheet.press('switchModel');
  await sheet.press('start');
  expect(sheet.api.send.mock.calls[0]?.[1].execution).toEqual({
    choice: { modelProfile: 'model-b' },
  });
  await act(async () => document.querySelector<HTMLElement>('[role="switch"]')?.click());
  await sheet.press('switchAdvisor');
  await sheet.press('acceptChecks');
  await sheet.press('draft');
  expect(sheet.api.send.mock.calls[1]?.[1]).toMatchObject({
    action: 'draft',
    permissionMode: 'accept_checks',
    execution: {
      advisor: { modelProfile: 'model-b', reasoning: { mode: 'fixed', level: 'high' } },
    },
  });
});

it('closes and clears the pending request as soon as the server accepts preparation', async () => {
  const sheet = await mount();
  sheet.api.send.mockResolvedValueOnce({
    handoff: { ...receipt, state: 'starting', preparingCopy: true },
  });
  await sheet.press('start');
  expect(sheet.onOpen).toHaveBeenCalledWith(false, true);
  for (const done of cleanup.splice(0)) await done();
  const again = await mount();
  expect(again.button('start').disabled).toBe(false);
  expect(again.api.send).not.toHaveBeenCalled();
});

it('a lost answer is checked first and repeated as the same command, also after coming back', async () => {
  const sheet = await mount();
  sheet.api.send.mockRejectedValueOnce(new Error('connection lost'));
  sheet.api.receipt.mockRejectedValueOnce(new Error('offline'));
  await sheet.press('start');
  const first = sheet.api.send.mock.calls[0]?.[1];
  expect(sheet.api.receipt).toHaveBeenCalledWith('meeting', first?.commandId);
  expect(() => sheet.button('start')).toThrow();
  for (const done of cleanup.splice(0)) await done();
  const again = await mount();
  expect(() => again.button('start')).toThrow();
  await again.press('retry');
  expect(again.api.receipt).toHaveBeenCalledTimes(1);
  expect(again.api.send.mock.calls[0]?.[1]).toEqual(first);
  expect(again.adopt).not.toHaveBeenCalled();
});

const criterion = {
  cards: [...board.cards, card('late', { text: 'Survives a restart' })],
  cardDispositions: [
    ...board.cardDispositions,
    { cardId: 'late', itemId: 'il', disposition: 'adopted', field: 'acceptanceCriteria' },
  ],
};

it('speaks of an unconfirmed handoff only once the reply was lost, not while it is on its way', async () => {
  const sheet = await mount();
  const reply = Promise.withResolvers<never>();
  sheet.api.send.mockReturnValueOnce(reply.promise);
  sheet.api.receipt.mockRejectedValueOnce(new Error('offline'));
  await sheet.press('start');
  expect(sheet.button('start').disabled).toBe(true);
  expect(document.body.textContent).not.toContain('pending');
  await act(async () => reply.reject(new Error('connection lost')));
  expect(sheet.button('retry').disabled).toBe(false);
  expect(document.body.textContent).toContain('pending');
});

it('freezes the visible board when starting even if another ruling arrives', async () => {
  const sheet = await mount(meeting({ board: { ...board, cardDispositions: [] } }));
  expect(sheet.field('goal').value).toBe('agreedGoal Safety');
  await sheet.write('goal', 'My own words');
  await sheet.write('criteria', 'My criterion');
  sheet.latest.mockResolvedValue(meeting({ board: { ...board, ...criterion } }));
  await sheet.press('start');
  const content = sheet.adopt.mock.calls[0]?.[1].content;
  expect(content).toMatchObject({
    goal: 'My own words',
    acceptanceCriteria: ['My criterion'],
    scope: [],
    rejectedAlternatives: [],
    remainingDissent: ['Which copy wins? (Server first / Device first)', 'Clocks agree'],
  });
  expect(sheet.api.send).toHaveBeenCalledOnce();
});

it('merges bare minutes with ruled options and honors removal of a named criterion', async () => {
  const sheet = await mount(
    meeting({
      board: {
        ...board,
        cardDispositions: [
          { ...board.cardDispositions[0], field: 'acceptanceCriteria' },
          board.cardDispositions[1],
        ],
      },
      minutes: [
        minutes('m', 'Declared goal', ['TEXT OF A.'], {
          scope: ['Text of a', 'Never overwrite'],
          rejectedAlternatives: ['Text of b'],
        }),
      ],
    }),
  );
  expect(sheet.criteria()).toBe('Which copy wins?: Server first (Text of a)');
  await sheet.write('criteria', 'Only this');
  await sheet.press('start');
  expect(sheet.adopt.mock.calls[0]?.[1].content).toMatchObject({
    scope: [],
    agreements: ['Safety (Never overwrite)'],
    acceptanceCriteria: ['Only this'],
    rejectedAlternatives: ['Which copy wins?: Device first (Text of b)'],
  });
});

it('shows a criterion settled elsewhere, and takes one away that was undone there', async () => {
  const sheet = await mount();
  await sheet.write('criteria', 'My criterion');
  await sheet.show(meeting({ board: { ...board, ...criterion } }));
  expect(sheet.criteria()).toBe('My criterion\nSurvives a restart');
  await sheet.write('criteria', 'My criterion\nSurvives a restart\nAnother');
  await sheet.show(meeting());
  expect(sheet.criteria()).toBe('My criterion\nAnother');
});

it('a criterion undone after a handoff does not come back in the next, and words written there stay', async () => {
  const ruled = meeting({ board: { ...board, ...criterion } });
  const sheet = await mount(ruled);
  await sheet.write('criteria', 'My criterion\nSurvives a restart');
  await sheet.press('start');
  const adopted = sheet.adopt.mock.calls[0]![1];
  const decisions = [
    {
      ...adopted,
      versionId: 'v7',
      supersedesVersionId: null,
      createdAt: '2026-12-23T01:00:00.000Z',
      withdrawn: null,
    },
  ];
  const [base] = handoffBases(meeting({ decisions }), () => 'Title');
  expect(base.criteria).toEqual(['My criterion']);
  const [kept] = handoffBases({ ...ruled, decisions }, () => 'Title');
  expect(kept.criteria).toEqual(['My criterion', 'Survives a restart']);
});

it('shows the handoff that is still being checked, not the defaults', async () => {
  const sheet = await mount();
  sheet.api.send.mockRejectedValueOnce(new Error('connection lost'));
  sheet.api.receipt.mockRejectedValueOnce(new Error('offline'));
  await sheet.write('goal', 'My own words');
  await sheet.write('criteria', 'My criterion');
  await sheet.details();
  await sheet.aim('work');
  await sheet.press('acceptChecks');
  await act(async () => document.querySelector<HTMLElement>('[role="switch"]')?.click());
  await sheet.press('draft');
  const { commandId: _command, ...adopted } = sheet.adopt.mock.calls[0]![1];
  for (const done of cleanup.splice(0)) await done();
  const again = await mount(
    meeting({
      decisions: [{ ...adopted, versionId: 'v1', createdAt: '2026-12-23T01:00:00.000Z' }],
      minutes: [minutes('later', 'A newer draft')],
    }),
  );
  expect(document.querySelector<HTMLDetailsElement>('[data-handoff-details]')?.open).toBe(true);
  await again.details();
  expect(again.target().value).toBe('work');
  expect(again.target().selectedOptions[0]?.textContent).toBe('Work');
  expect(document.querySelector('[data-permission]')?.getAttribute('data-permission')).toBe(
    'accept_checks',
  );
  expect(document.querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('true');
  expect(again.field('goal').value).toBe('My own words');
  expect(again.criteria()).toBe('My criterion');
  expect(document.querySelector('[data-edit-criteria]')).toBeNull();
  await vi.waitFor(() => expect(document.activeElement).toBe(again.button('retry')));
});

it('a pending start does not overtake input written in the target since', async () => {
  const sheet = await mount();
  sheet.api.send.mockRejectedValueOnce(new Error('connection lost'));
  sheet.api.receipt.mockRejectedValueOnce(new Error('offline'));
  await sheet.details();
  await sheet.aim('work');
  await sheet.press('start');
  writeDraft('work', 'New input');
  await sheet.press('retry');
  expect(sheet.api.send).toHaveBeenCalledTimes(1);
  expect(sheet.alert()).toBe('draftChanged');
});

it('a definite rejection with no receipt unlocks the sheet', async () => {
  const sheet = await mount();
  sheet.api.send.mockRejectedValueOnce(new ApiError(400, 'SCHEMA_INVALID', 'Invalid fields'));
  await sheet.press('start');
  expect(sheet.api.receipt).toHaveBeenCalledOnce();
  expect(sheet.button('start').disabled).toBe(false);
  expect(sheet.alert()).toBe('invalid');
});

const ruled = (cardId: string, field?: string) => ({
  cardId,
  itemId: `i${cardId}`,
  ...(field ? { disposition: 'adopted', field } : { disposition: 'rejected' }),
});
const deciding = (...cardDispositions: object[]) =>
  meeting({ board: { ...board, cardDispositions } });
const handedOff = (sheet: Awaited<ReturnType<typeof mount>>, versionId = 'v1') => {
  const { commandId: _command, ...adopted } = sheet.adopt.mock.calls.at(-1)![1];
  return { ...adopted, versionId, createdAt: '2026-12-23T01:00:00.000Z' };
};

it.each([
  ['evidence', 'evidence'],
  ['risks', 'risks'],
  ['actions', 'decided'],
  ['acceptanceCriteria', 'criteria'],
] as const)('hands the same fact off only as %s', async (field, section) => {
  const sheet = await mount(deciding(ruled('unsure', field)));
  expect(sheet.lines(section)).toEqual(['Clocks agree']);
  expect(sheet.criteria()).toBe(field === 'acceptanceCriteria' ? 'Clocks agree' : '');
  expect(sheet.field('goal').value).toBe(
    field === 'actions' ? 'decidedGoal Clocks agree' : 'agreedGoal Safety',
  );
  await sheet.press('start');
  expect(sheet.adopt).toHaveBeenCalledOnce();
  const request = sheet.adopt.mock.calls[0]?.[1];
  if (!request) throw Error('Missing adoption request');
  const { content, itemMetadata } = request;
  expect(content[field]).toEqual(['Clocks agree']);
  expect(itemMetadata?.filter((item) => item.boardCardId === 'unsure')).toEqual([
    { field, index: 0, itemId: 'iunsure', boardCardId: 'unsure', sourceRefs: [] },
  ]);
});

it.each([['risks'], ['evidence'], ['remainingDissent'], ['excludedScope']])(
  'never asks for a card filed under %s as the work to do',
  async (field) => {
    const sheet = await mount(deciding(ruled('unsure', field)));
    expect(sheet.field('goal').value).toBe('agreedGoal Safety');
    await sheet.show(
      meeting({
        board: {
          ...board,
          cards: board.cards.slice(3),
          cardDispositions: [ruled('unsure', field)],
        },
      }),
    );
    expect(sheet.field('goal').value).toBe('Recovery');
    await sheet.show(deciding(ruled('a', 'scope'), ruled('b'), ruled('unsure', field)));
    expect(sheet.field('goal').value).toBe('decidedGoal Server first');
  },
);

it.each([
  ['a choice', [ruled('a', 'scope'), ruled('b')]],
  ['the agreements', []],
])('a goal made from %s follows the board after a handoff', async (_from, before) => {
  const sheet = await mount(deciding(...before));
  await sheet.press('start');
  const decisions = [handedOff(sheet)];
  const later = deciding(ruled('a'), ruled('b', 'scope'));
  await sheet.show({ ...later, decisions } as MeetingView);
  expect(sheet.field('goal').value).toBe('decidedGoal Device first');
  await sheet.press('start');
  expect(sheet.adopt.mock.calls[1]?.[1]).toMatchObject({
    supersedesVersionId: 'v1',
    generatedGoal: true,
    content: {
      goal: 'decidedGoal Device first',
      scope: ['Which copy wins?: Device first (Text of b)'],
    },
  });
});

it('refreshes a generated goal when a card is renamed or the language changes', async () => {
  const sheet = await mount();
  await sheet.press('start');
  const decisions = [handedOff(sheet)];
  const renamed = meeting({
    decisions,
    board: { ...board, cards: [card('a', { title: 'Remote first' }), ...board.cards.slice(1)] },
  });
  await sheet.show(renamed);
  expect(sheet.field('goal').value).toBe('decidedGoal Remote first');
  const [translated] = handoffBases(
    meeting({ decisions }),
    ({ chosen }) => `선택한 안은 ${chosen}`,
  );
  expect(translated.goal).toBe('선택한 안은 Server first');
});

it('updates a generated meeting title when the meeting is renamed', async () => {
  const sheet = await mount(meeting({ board: undefined }));
  await sheet.press('start');
  const view = meeting({ board: undefined, decisions: [handedOff(sheet)] });
  expect(handoffBases(view, () => 'Renamed meeting')[0].goal).toBe('Renamed meeting');
});

it('preserves a secretary goal even when it matches the previous suggestion', async () => {
  const sheet = await mount(meeting({ minutes: [minutes('m', 'decidedGoal Server first')] }));
  await sheet.press('start');
  const decision = handedOff(sheet);
  expect(decision.generatedGoal).toBeUndefined();
  const later = deciding(ruled('a'), ruled('b', 'scope'));
  await sheet.show({ ...later, decisions: [decision] } as MeetingView);
  expect(sheet.field('goal').value).toBe('decidedGoal Server first');
});

it('keeps an edited goal even if the person restores the suggested wording', async () => {
  const sheet = await mount();
  await sheet.press('start');
  await sheet.show(meeting({ decisions: [handedOff(sheet)] }));
  await sheet.write('goal', 'My words');
  await sheet.write('goal', 'decidedGoal Server first');
  await sheet.press('start');
  expect(sheet.adopt.mock.calls[1]?.[1]?.supersedesVersionId).toBe('v1');
  expect(handedOff(sheet, 'v2').generatedGoal).toBeUndefined();
});

it('a goal the person wrote outlives a changed choice, before and after a handoff', async () => {
  const sheet = await mount();
  await sheet.write('goal', 'My own words');
  const later = deciding(ruled('a'), ruled('b', 'scope'));
  await sheet.show(later);
  expect(sheet.field('goal').value).toBe('My own words');
  await sheet.press('start');
  await sheet.show(meeting({ decisions: [handedOff(sheet)] }));
  expect(sheet.field('goal').value).toBe('My own words');
});

it('shows every line it sends, the decision first and the rest as background', async () => {
  const view = meeting({
    board: {
      ...board,
      cards: [
        ...board.cards,
        card('later', {
          kind: 'unverified',
          title: 'Drop the table',
          text: 'Delete the live data',
        }),
        card('c', { title: 'Hourly' }),
        card('d', { title: 'Nightly' }),
      ],
      alternativeGroups: [
        ...board.alternativeGroups,
        { groupId: 'h', label: 'How often?', cardIds: ['c', 'd'] },
      ],
      cardDispositions: [...board.cardDispositions, ruled('later', 'risks')],
    },
    minutes: [
      minutes('m', 'Goal', ['Works offline'], {
        scope: ['Text of a', 'Settings page'],
        excludedScope: ['Billing'],
        actions: ['Write a guide'],
        evidence: ['A crash log'],
      }),
    ],
  });
  const sheet = await mount(view);
  const shown = () =>
    Object.fromEntries(
      [...document.querySelectorAll<HTMLElement>('[data-handoff-lines]')].map((part) => [
        part.dataset['handoffLines'],
        sheet.lines(part.dataset['handoffLines']!),
      ]),
    );
  const background = () =>
    [...document.querySelectorAll<HTMLElement>('[data-draft-rest] [data-handoff-lines]')].map(
      (part) => part.dataset['handoffLines'],
    );
  const before = shown();
  await sheet.press('start');
  const sent = sheet.adopt.mock.calls[0]![1].content;
  expect(before).toEqual({
    decided: ['Which copy wins?: Server first (Text of a)'],
    agreed: sent.agreements,
    criteria: sent.acceptanceCriteria,
    scope: ['Settings page'],
    actions: sent.actions,
    undecided: sent.remainingDissent,
    risks: sent.risks,
    evidence: sent.evidence,
    excludedScope: sent.excludedScope,
    rejectedAlternatives: sent.rejectedAlternatives,
  });
  expect(sent.scope.toSorted()).toEqual([...before['decided']!, ...before['scope']!].toSorted());
  expect(sent.risks).toEqual(['Drop the table (Delete the live data)']);
  expect(sent.remainingDissent).toEqual(['How often? (Hourly / Nightly)', 'Clocks agree']);
  expect(background()).toEqual([
    'scope',
    'actions',
    'undecided',
    'risks',
    'evidence',
    'excludedScope',
    'rejectedAlternatives',
  ]);
  await sheet.press('leaveOutRest');
  const without = shown();
  await sheet.press('start');
  const lean = sheet.adopt.mock.calls[1]![1].content;
  expect(lean).toMatchObject({ actions: [], evidence: [], excludedScope: [] });
  expect(without).toEqual({
    decided: lean.scope,
    agreed: lean.agreements,
    criteria: lean.acceptanceCriteria,
    undecided: lean.remainingDissent,
    risks: lean.risks,
    rejectedAlternatives: lean.rejectedAlternatives,
  });
});

it('an unconfirmed handoff shows and repeats what was sent after the board has changed', async () => {
  const sheet = await mount();
  sheet.api.send.mockRejectedValueOnce(new Error('connection lost'));
  sheet.api.receipt.mockRejectedValueOnce(new Error('offline'));
  await sheet.press('start');
  const decisions = [handedOff(sheet)];
  const later = deciding(ruled('a'), ruled('b', 'scope'), ruled('unsure', 'risks'));
  await sheet.show({ ...later, decisions } as MeetingView);
  expect(sheet.field('goal').value).toBe('decidedGoal Server first');
  expect(sheet.lines('decided')).toEqual(['Which copy wins?: Server first (Text of a)']);
  expect(sheet.lines('undecided')).toEqual(['Clocks agree']);
  expect(sheet.lines('rejectedAlternatives')).toEqual([
    'Which copy wins?: Device first (Text of b)',
  ]);
  await sheet.press('retry');
  expect(sheet.api.send.mock.calls[1]?.[1]).toEqual(sheet.api.send.mock.calls[0]?.[1]);
  expect(sheet.adopt).toHaveBeenCalledOnce();
});
