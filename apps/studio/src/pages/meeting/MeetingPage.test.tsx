// @vitest-environment jsdom
import type { MeetingRoundRequest, MeetingView } from '@corral/contracts';
import { createTextAttachment, type WorkSession } from '@corral/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NEW_MEETING, type NewMeetingRequest } from '../../workbench/newMeetingRequest.ts';

const translate = vi.hoisted(
  () => (key: string, values?: { variant?: string }) => `${key}${values?.variant ?? ''}`,
);
const services = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
const liveAnswer = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
const search = vi.hoisted(() => ({ current: {} as Record<string, string> }));
const chatRows = vi.hoisted(() => ({ placed: [] as string[] }));
vi.mock('use-intl', () => ({
  useLocale: () => 'en',
  useTranslations: () => translate,
  useFormatter: () => ({ dateTime: () => 'local-date' }),
}));
vi.mock('../../services.tsx', () => ({ useServices: () => services.current }));
vi.mock('../../workbench/useSessionAge.ts', () => ({ useSessionAge: () => () => 'now' }));
vi.mock('../../workbench/useModels.ts', () => ({ useModelProfiles: () => null }));
vi.mock('../../workbench/useCorralChat.ts', () => ({
  useCorralRun: () => ({ state: { projection: null, streams: {}, ...liveAnswer.current } }),
}));
vi.mock('../../workbench/MeetingEvidence.tsx', () => ({
  MeetingEvidencePicker: ({ value, onChange }: any) => (
    <button
      type="button"
      onClick={() =>
        onChange([...value, createTextAttachment('brief.txt', 'text/plain', 'Selected evidence')])
      }
    >
      attachEvidence
    </button>
  ),
}));
vi.mock('../../workbench/ChatView.tsx', () => ({
  useChatDensityRow: () => () => null,
  placeChatRow: (_sessionId: string, rowId: string) => chatRows.placed.push(rowId),
  ChatView: ({
    items,
    composer,
    header,
    children,
    expandedHeader,
    sent,
    tray,
    outline,
    outlineExtra,
  }: any) => (
    <div data-sent={sent}>
      {outline?.length ? (
        <ConversationOutline
          items={outline}
          current={null}
          overflows
          view={{ current: null }}
          onJump={(id: string) => {
            const item = outline.find((one: any) => one.id === id);
            chatRows.placed.push([item.row, item.part].filter(Boolean).join(' > '));
          }}
          {...outlineExtra}
        />
      ) : null}
      {header}
      <section data-testid="chat-timeline" tabIndex={-1} hidden={expandedHeader}>
        {children}
        {items.map((item: any) => (
          <div key={item.id} data-chat-item={item.id}>
            {item.content}
          </div>
        ))}
        {tray}
      </section>
      <div data-testid="chat-composer">{composer}</div>
    </div>
  ),
}));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: any) => <a href="#run">{children}</a>,
  useRouter: () => ({ invalidate: async () => {} }),
  useSearch: () => search.current,
}));
vi.mock('../../workbench/session/OriginalDocumentTab.tsx', () => ({
  OriginalDocumentTab: ({ path }: any) => <p data-testid="original-document">{path}</p>,
}));
vi.mock('@corral/react/components', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@corral/react/components')>()),
  FailureNotice: ({ message }: any) => <p data-testid="provider-failure">{message}</p>,
  CopyTextButton: ({ text }: any) => (
    <button type="button" aria-label="copyMessage" data-copy={text} />
  ),
  Button: ({ children, variant: _v, size: _s, ...props }: any) => (
    <button {...props}>{children}</button>
  ),
}));

const { ConversationOutline } = await import('../../workbench/ConversationOutline.tsx');
const { MeetingPage } = await import('./MeetingPage.tsx');
const { writeComposerDraft } = await import('../../workbench/sessionDraft.ts');
const { preferences } = await import('../../workbench/preferences.ts');
const { TopbarSlotContext } = await import('../../workbench/TopbarSlot.tsx');
const { registeredCommands } = await import('../../commandRegistry.ts');
const { meetingDecisionEdits } = await import('./board/decisionDraft.ts');

const config = {
  version: 1 as const,
  participants: [
    { participantId: 'p1', name: 'Architect', prompt: 'Structure.', modelProfile: 'model-a' },
    { participantId: 'p2', name: 'Builder', prompt: 'Delivery.', modelProfile: 'model-b' },
  ],
  secretary: { modelProfile: 'model-a' },
};
const answer = (
  participantId: string,
  status: 'running' | 'answered' | 'failed',
  said = `${participantId} says yes`,
) => ({
  participantId,
  runId: `run_${participantId}`,
  status,
  text: status === 'answered' ? said : null,
  detail: status === 'failed' ? 'provider unavailable' : null,
  usage: { modelCalls: 1, outputTokens: 12, unknown: status === 'failed' },
});
function view(change: Partial<MeetingView> = {}): MeetingView {
  return {
    sessionId: 'session_1',
    revision: 2,
    config,
    rounds: [
      {
        roundId: 'round_1',
        commandId: 'c1',
        kind: 'all',
        message: 'Ship it?',
        basedOnRoundId: null,
        rebuttalNo: null,
        participantIds: ['p1', 'p2'],
        createdAt: 'x',
        stoppedAt: null,
        active: false,
        answers: [answer('p1', 'answered'), answer('p2', 'failed')],
      },
    ],
    queued: null,
    rebuttal: { basedOnRoundId: 'round_1', rebuttalNo: 1 },
    ...change,
  };
}

/** The decision trail beside the final decision, in the conversation's place. */
const whiteboard = () => document.body.querySelector<HTMLElement>('[data-meeting-whiteboard]');
const chat = () => document.body.querySelector<HTMLElement>('[data-meeting-chat]');
const stage = () => document.body.querySelector<HTMLElement>('[data-meeting-stage]');
const timeline = () => document.body.querySelector<HTMLElement>('[data-testid="chat-timeline"]');
function must<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) throw new Error(`Missing ${what}`);
  return value;
}
const firstRound = () => must(view().rounds[0], 'the fixture round');
/** Types into a field the way React hears it. */
async function fill(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const prototype =
    field instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const minutesWithCandidate = {
  minutesId: 'minutes_1',
  roundId: 'round_1',
  createdAt: 'x',
  error: null,
  document: {
    issues: ['Whether to ship'],
    claims: [],
    agreements: [],
    remainingDissent: [],
    unverifiedFacts: [],
    candidates: [
      {
        candidateId: 'ship',
        content: {
          goal: 'Ship the change',
          scope: [],
          excludedScope: [],
          acceptanceCriteria: [],
          remainingDissent: [],
          evidence: [],
          risks: [],
          actions: [],
          rejectedAlternatives: [],
        },
      },
    ],
  },
};

const boardOf = (cards: Record<string, unknown>[]) =>
  ({
    cards: cards.map((card) => ({ sourceRefs: [], ...card })),
    alternativeGroups: [],
    challenges: [],
    cardDispositions: [],
    commands: [],
  }) as unknown as NonNullable<MeetingView['board']>;

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  preferences.setState({ chatDensity: 'basic', sendKey: 'enter' });
  liveAnswer.current = {};
  search.current = {};
  chatRows.placed = [];
  localStorage.clear();
  meetingDecisionEdits.setState({}, true);
});

async function mount(
  current: MeetingView,
  sessionChange: Partial<WorkSession> = {},
  {
    narrow = false,
    compact = false,
    extra = {},
  }: { narrow?: boolean; compact?: boolean; extra?: Record<string, unknown> } = {},
) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const screen = { narrow };
  const listeners = new Set<() => void>();
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() {
      if (query === '(max-width: 639px)') return compact;
      return query === '(max-width: 1023px)' ? screen.narrow : false;
    },
    media: query,
    addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
  }));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const animations = Object.getOwnPropertyDescriptor(Element.prototype, 'getAnimations');
  Object.defineProperty(Element.prototype, 'getAnimations', {
    configurable: true,
    value: () => [],
  });
  cleanups.push(async () => {
    if (animations) Object.defineProperty(Element.prototype, 'getAnimations', animations);
    else Reflect.deleteProperty(Element.prototype, 'getAnimations');
  });
  const meetings = {
    view: vi.fn(async () => current),
    send: vi.fn(async (_sessionId: string, _request: MeetingRoundRequest) => ({
      ok: true,
      outcome: 'started',
    })),
    stop: vi.fn(async () => ({ ok: true, outcome: 'updated' })),
    sendQueued: vi.fn(async () => ({ ok: true, outcome: 'started' })),
    dropQueued: vi.fn(async () => ({ ok: true, outcome: 'updated' })),
    editQueued: vi.fn(async () => ({ ok: true, outcome: 'updated' })),
    board: undefined as undefined | ((...args: any[]) => Promise<unknown>),
  };
  const session = {
    sessionId: current.sessionId,
    title: 'Review',
    revision: 3,
    ...sessionChange,
  } as WorkSession;
  const repository = {
    getSession: vi.fn(
      async (_sessionId: string): Promise<WorkSession | null> => ({
        ...session,
        revision: current.revision,
      }),
    ),
    updateSession: vi.fn(async () => ({ ok: true })),
  };
  services.current = {
    meetings,
    mode: 'browser',
    live: false,
    repository,
    ...extra,
  };
  // The page's toolbar portals into the top bar, which sits beside the page.
  const container = document.createElement('div');
  const toolbar = document.createElement('div');
  const page = document.createElement('div');
  container.append(toolbar, page);
  document.body.append(container);
  const root = createRoot(page);
  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  const render = () =>
    root.render(
      <TopbarSlotContext.Provider value={{ actions: toolbar, crumbs: null }}>
        <MeetingPage session={session} />
      </TopbarSlotContext.Provider>,
    );
  await act(async () => render());
  // Icon buttons (the kit's send arrow) are named by their label.
  const button = (text: string) =>
    [...document.body.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === text || b.getAttribute('aria-label') === text,
    );
  const box = container.querySelector('textarea')!;
  const type = async (text: string) =>
    act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
      setter.call(box, text);
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
  /** The row above the card: its pressed chips are whom the next message is for. */
  const recipients = (scope: ParentNode = container) =>
    scope.querySelector<HTMLElement>('[data-slot="recipient-chips"]');
  const chips = (scope: ParentNode) => [
    ...(recipients(scope)?.querySelectorAll<HTMLButtonElement>('button[data-recipient]') ?? []),
  ];
  const nameOn = (chip: Element) =>
    chip.querySelector('[data-slot="recipient-name"]')?.textContent ?? '';
  const recipientItem = (label: string, scope: ParentNode = container) =>
    chips(scope).find((chip) => nameOn(chip) === label);
  /** The pressed chips' names, in the row's order. */
  const chosen = (scope: ParentNode = container) =>
    chips(scope)
      .filter((chip) => chip.getAttribute('aria-pressed') === 'true')
      .map(nameOn)
      .join(', ');
  /** Presses a chip as the keyboard does; the focus stays where it was. */
  const chooseRecipient = async (label: string, scope: ParentNode = container) =>
    act(async () => must(recipientItem(label, scope), `the ${label} chip`).click());
  /** Presses a key in the box; whether the page took it. */
  const press = async (init: KeyboardEventInit) => {
    const event = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
      ...init,
    });
    await act(async () => {
      box.dispatchEvent(event);
    });
    return event.defaultPrevented;
  };
  /** Opens the composer's add menu and chooses Attach result. */
  const openEvidence = async () => {
    await act(async () => button('attachmentActions')?.click());
    let item: HTMLElement | undefined;
    await vi.waitFor(() => {
      item = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (entry) => entry.getAttribute('aria-label') === 'evidenceResults',
      );
      expect(item).toBeDefined();
    });
    await act(async () => item?.click());
  };
  return {
    container,
    meetings,
    repository,
    button,
    box,
    type,
    recipients,
    recipientItem,
    chooseRecipient,
    chosen,
    press,
    openEvidence,
    resize: (next: { narrow: boolean }) =>
      act(async () => {
        screen.narrow = next.narrow;
        for (const listener of listeners) listener();
      }),
    hide: () => act(async () => root.render(null)),
    show: () =>
      act(async () => {
        services.current = { meetings, mode: 'browser', live: false };
        render();
      }),
  };
}

it('calls the secretary by the name the meeting was made with, and only by its place without one', async () => {
  const older = await mount(view());
  expect(older.recipientItem('secretary')).toBeDefined();
  const named = view();
  const f = await mount({
    ...named,
    config: { ...named.config, secretary: { ...named.config.secretary, name: '코리' } },
  });
  await f.chooseRecipient('코리');
  expect(f.chosen()).toBe('코리');
});

it('shows each answer in participant order and sends a conversational follow-up with mentions', async () => {
  const f = await mount(view());
  const articles = [...f.container.querySelectorAll('article')].map((a) =>
    a.getAttribute('aria-label'),
  );
  expect(articles).toEqual(['Architect', 'Builder']);
  expect(f.container.textContent).toContain('p1 says yes');
  expect(f.container.textContent).toContain('status.failed');
  expect(f.container.textContent).toContain('provider unavailable');
  expect(f.container.textContent).not.toContain('usageUnknown');
  await f.chooseRecipient('Builder');
  expect(f.recipientItem('Builder')?.getAttribute('aria-pressed')).toBe('true');
  // The secretary is called on its own.
  await f.chooseRecipient('secretary');
  expect(f.recipientItem('Builder')?.getAttribute('aria-pressed')).toBe('false');
  await f.chooseRecipient('Builder');
  expect(f.recipientItem('secretary')?.getAttribute('aria-pressed')).toBe('false');
  await f.type('What would it cost?');
  await act(async () => f.button('send')?.click());
  expect(f.meetings.send).toHaveBeenCalledExactlyOnceWith(
    'session_1',
    expect.objectContaining({ kind: 'message', text: 'What would it cost?', mentions: ['p2'] }),
  );
  expect(f.button('rebuttal')).toBeUndefined();
  await f.type('Why do you think that?');
  await act(async () => f.button('send')?.click());
  expect(f.meetings.send).toHaveBeenLastCalledWith(
    'session_1',
    expect.objectContaining({ kind: 'message', text: 'Why do you think that?' }),
  );
});

it('a participant waiting for its turn has no row in the timeline: the activity bar says it', async () => {
  const current = view();
  current.rounds[0]!.active = true;
  current.rounds[0]!.answers[0] = answer('p1', 'running');
  current.rounds[0]!.answers[1] = {
    ...answer('p2', 'running'),
    status: 'waiting',
    runId: null,
    usage: null,
  };
  const f = await mount(current);
  expect(f.container.querySelector('article[aria-label="Builder"]')).toBeNull();
  expect(f.container.querySelector('[data-chat-item="round_1:p2"]')).toBeNull();
  // The running answer's row is there; the bar counts the one waiting.
  expect(f.container.querySelector('article[aria-label="Architect"]')).not.toBeNull();
  expect(f.container.querySelector('[data-activity-bar]')?.textContent).toContain(
    'activity.waiting',
  );
});

it('a running answer says how long it has been answering', async () => {
  const current = view();
  current.rounds[0]!.active = true;
  current.rounds[0]!.answers[0] = {
    ...answer('p1', 'running'),
    startedAt: new Date(Date.now() - 57_000).toISOString(),
  };
  const f = await mount(current);
  expect(f.container.querySelector('article[aria-label="Architect"] header')?.textContent).toMatch(
    /status\.running0:5[78]$/,
  );
});

it('exposes individual chat messages without a work panel or round controls', async () => {
  const f = await mount(view());
  const items = [...f.container.querySelectorAll('[data-chat-item]')];
  expect(items).toHaveLength(3);
  expect(items[0]?.textContent).toContain('Ship it?');
  expect(items[1]?.textContent).toContain('p1 says yes');
  expect(items[2]?.textContent).toContain('provider unavailable');
  expect(whiteboard()).toBeNull();
  expect(f.button('rebuttal')).toBeUndefined();
  expect(f.container.textContent).not.toContain('noLimits');
  expect(f.container.textContent).not.toContain('openRun');
  await act(async () => preferences.setState({ chatDensity: 'detailed' }));
  expect(f.container.textContent).toContain('openRun');
  expect(f.container.textContent).toContain('usageUnknown');
});

it('shows in-progress model text before the completed answer arrives', async () => {
  liveAnswer.current = {
    projection: { modelCalls: { call_1: { finished: false } } },
    streams: { call_1: { text: 'I would choose kimchi stew', broken: false, completed: false } },
  };
  const f = await mount(
    view({ rounds: [{ ...view().rounds[0]!, active: true, answers: [answer('p1', 'running')] }] }),
  );
  expect(f.container.textContent).toContain('I would choose kimchi stew');
  expect(f.container.textContent).toContain('status.running');
});

it('does not present a broken stream as a complete answer', async () => {
  liveAnswer.current = {
    projection: { modelCalls: { call_1: { finished: false } } },
    streams: { call_1: { text: 'Missing a middle chunk', broken: true, completed: false } },
  };
  const f = await mount(
    view({ rounds: [{ ...view().rounds[0]!, active: true, answers: [answer('p1', 'running')] }] }),
  );
  expect(f.container.textContent).not.toContain('Missing a middle chunk');
});

it('only shows stream text associated with the current answer run', async () => {
  liveAnswer.current = {
    projection: { modelCalls: {} },
    streams: { old_call: { text: 'Another run response', broken: false, completed: false } },
  };
  const f = await mount(
    view({ rounds: [{ ...view().rounds[0]!, active: true, answers: [answer('p1', 'running')] }] }),
  );
  expect(f.container.textContent).not.toContain('Another run response');
});

it('interleaved human messages and agent mentions display in their posted order', async () => {
  const first = view().rounds[0]!;
  const f = await mount(
    view({
      rounds: [
        {
          ...first,
          order: 0,
          answers: [
            { ...answer('p1', 'answered'), order: 1 },
            { ...answer('p2', 'answered'), order: 4 },
          ],
        },
        {
          ...first,
          roundId: 'mention',
          message: null,
          replyTo: { roundId: first.roundId, participantId: 'p1' },
          order: 2,
          answers: [{ ...answer('p1', 'answered'), text: 'Tagged reply', order: 3 }],
        },
      ],
    }),
  );
  expect(
    [...f.container.querySelectorAll('[data-chat-item]')].map((item) =>
      item.getAttribute('data-chat-item'),
    ),
  ).toEqual(['round_1:message', 'round_1:p1', 'mention:p1', 'round_1:p2']);
});

it('sending from a stale meeting tab leaves the newer draft available after reopening', async () => {
  const f = await mount(view());
  await f.type('First');
  localStorage.setItem('corral:session-draft-revision:session_1', 'other');
  localStorage.setItem('corral:session-draft:session_1', 'Second');
  await act(async () => f.button('send')?.click());
  expect(f.box.value).toBe('');
  await f.hide();
  await f.show();
  expect(f.container.querySelector('textarea')?.value).toBe('Second');
});

it('typing while a send receipt is pending preserves the next draft', async () => {
  const f = await mount(view());
  let finish!: (result: any) => void;
  f.meetings.send.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await f.type('First');
  await act(async () => f.button('send')?.click());
  expect(f.box.disabled).toBe(false);
  await f.type('Second');
  await act(async () => finish({ ok: true, outcome: 'started' }));
  expect(f.box.value).toBe('Second');
  await act(async () => f.button('send')?.click());
  expect(f.meetings.send).toHaveBeenLastCalledWith(
    'session_1',
    expect.objectContaining({ text: 'Second' }),
  );
});

it('Enter while composing with an IME does not send, and a lost answer keeps its command ID', async () => {
  const f = await mount(view());
  await f.type('한글 입력');
  await act(async () => {
    f.box.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true }),
    );
  });
  expect(f.meetings.send).not.toHaveBeenCalled();
  f.meetings.send.mockRejectedValueOnce(new Error('connection lost'));
  await act(async () => f.button('send')?.click());
  await act(async () => f.button('send')?.click());
  const [first, second] = f.meetings.send.mock.calls.map(
    (call) => call[1] as { commandId: string },
  );
  expect(second?.commandId).toBe(first?.commandId);
});

it('a running round can be stopped and a waiting message is shown, sendable only when idle', async () => {
  const running = view({
    rounds: [
      {
        ...view().rounds[0]!,
        active: true,
        answers: [answer('p1', 'running'), answer('p2', 'running')],
      },
    ],
    queued: { commandId: 'q', mode: 'mock', text: 'next question', mentions: [] },
    rebuttal: null,
  });
  const f = await mount(running);
  expect(f.button('rebuttal')).toBeUndefined();
  expect(f.button('sendQueued')).toBeUndefined();
  expect(f.container.textContent).toContain('next question');
  await act(async () => f.button('stopRound')?.click());
  expect(f.meetings.stop).toHaveBeenCalledWith('session_1', 'round_1');
  // The conversation's queue line: the waiting message is a card of the kit's queue stack.
  expect(f.button('removeQueuedMessage')).toBeDefined();
  expect(f.button('editQueuedMessage')).toBeDefined();
  await act(async () => f.button('removeQueuedMessage')?.click());
  expect(f.meetings.dropQueued).toHaveBeenCalledWith('session_1');
});

it('/반론 is sent to the round service and an uncertain retry keeps its command ID', async () => {
  const f = await mount(view());
  await f.type('/반론');
  f.meetings.send.mockRejectedValueOnce(new Error('connection lost'));
  await act(async () => f.button('send')?.click());
  expect(f.container.querySelector('[role="alert"]')?.textContent).toBe('connection lost');
  await act(async () => f.button('send')?.click());
  const requests = f.meetings.send.mock.calls.map((call) => call[1] as any);
  expect(requests[0]?.text).toBe('/반론');
  expect(requests[1]?.commandId).toBe(requests[0]?.commandId);
});

it('active replies and a legacy draft never block new messages; editing preserves that draft identity', async () => {
  const current = view({
    rounds: [{ ...view().rounds[0]!, active: true }],
    queued: { commandId: 'queued_1', mode: 'mock', text: 'First draft', mentions: ['p1'] },
    rebuttal: null,
  });
  const f = await mount(current);
  await f.type('Keep my next draft');
  await act(async () =>
    f.box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
  );
  expect(f.meetings.send).toHaveBeenCalledWith(
    'session_1',
    expect.objectContaining({ text: 'Keep my next draft' }),
  );
  await f.type('Another message while models answer');
  await act(async () => f.button('send')?.click());
  expect(f.meetings.send).toHaveBeenCalledTimes(2);
  await f.type('Keep my next draft');
  expect(f.button('editQueuedMessage')).toBeDefined();
  await act(async () => f.button('editQueuedMessage')?.click());
  const queuedBox = f.container.querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="queued"]',
  )!;
  // The waiting message chooses its recipients with the same row as the composer.
  const queuedEditor = queuedBox.closest('[data-slot="textarea-control"]')!.parentElement!;
  expect(f.chosen(queuedEditor)).toBe('Architect');
  await f.chooseRecipient('Architect', queuedEditor);
  await f.chooseRecipient('Builder', queuedEditor);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
      queuedBox,
      'Revised question',
    );
    queuedBox.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => f.button('saveQueued')?.click());
  expect(f.meetings.editQueued).toHaveBeenCalledExactlyOnceWith('session_1', {
    commandId: 'queued_1',
    mode: 'mock',
    text: 'Revised question',
    mentions: ['p2'],
  });
  expect(f.box.value).toBe('Keep my next draft');
});

it('a stopped round is identified even when completed answers are retained', async () => {
  const f = await mount(
    view({ rounds: [{ ...view().rounds[0]!, stoppedAt: '2026-10-23T00:00:00Z' }] }),
  );
  expect(f.container.textContent).toContain('roundStopped');
  expect(f.container.textContent).toContain('p1 says yes');
});

it('asking the secretary to summarise preserves the unsent draft', async () => {
  const f = await mount(view());
  await f.type('Do not erase this question');
  await act(async () => f.button('summarise')?.click());
  expect(f.box.value).toBe('Do not erase this question');
  expect(f.meetings.send).toHaveBeenCalledWith('session_1', {
    kind: 'request_minutes',
    commandId: expect.any(String),
    mode: expect.any(String),
  });
});

it('distinguishes a minutes action from a typed message to the secretary, even with identical words', async () => {
  const line = 'selection.reason.request_minutes';
  const round = {
    ...firstRound(),
    kind: 'secretary' as const,
    participantIds: ['secretary'],
    answers: [answer('secretary', 'answered')],
  };
  await mount(
    view({
      rounds: [
        { ...round, message: line },
        {
          ...round,
          roundId: 'round_2',
          commandId: 'ask',
          message: null,
          selection: { strategy: 'explicit', reason: 'request_minutes' },
        },
      ],
    }),
  );
  expect(timeline()?.textContent?.split(line)).toHaveLength(3);
  expect(timeline()?.querySelectorAll('.chat-turn .sr-only')).toHaveLength(1);
  expect(timeline()?.querySelector('.chat-turn p')?.textContent).toBe(line);
});

it('offers the same minutes action on the board and in the composer after replies finish', async () => {
  const busy = await mount(
    view({ rounds: [{ ...firstRound(), active: true, answers: [answer('p1', 'running')] }] }),
  );
  expect(busy.button('summarise')?.hasAttribute('disabled')).toBe(true);
  await act(async () => busy.button('views.board')?.click());
  expect(whiteboard()?.querySelector<HTMLButtonElement>('[data-gate-ask]')?.disabled).toBe(true);
  await act(async () => busy.button('views.chat')?.click());
  await busy.hide();
  const ready = await mount(view());
  ready.meetings.send.mockRejectedValueOnce(new Error('connection lost'));
  await act(async () => ready.button('summarise')?.click());
  await act(async () => ready.button('views.board')?.click());
  await act(async () => whiteboard()?.querySelector<HTMLButtonElement>('[data-gate-ask]')?.click());
  const first = ready.meetings.send.mock.calls[0]?.[1];
  expect(first).toMatchObject({ kind: 'request_minutes' });
  expect(ready.meetings.send.mock.calls[1]?.[1]).toEqual(first);
});

it('only explicitly attached evidence is sent, and a failed send preserves it', async () => {
  const f = await mount(view());
  await f.openEvidence();
  await act(async () => f.button('attachEvidence')?.click());
  await f.type('Review this evidence');
  f.meetings.send.mockRejectedValueOnce(new Error('connection lost'));
  await act(async () => f.button('send')?.click());
  await act(async () => f.button('send')?.click());
  const [first, second] = f.meetings.send.mock.calls.map((call) => call[1]);
  expect(first).toMatchObject({ attachments: [{ name: 'brief.txt', text: 'Selected evidence' }] });
  expect(second).toEqual(first);
  await f.type('Now without the evidence');
  await act(async () => f.button('send')?.click());
  expect(f.meetings.send.mock.calls.at(-1)?.[1]).not.toHaveProperty('attachments');
});

it('starts with a compact composer; evidence is attached from its add menu and stays in view', async () => {
  const f = await mount(view());
  const composer = must(
    f.container.querySelector<HTMLElement>('[data-testid="chat-composer"]'),
    'the composer',
  );
  const chosen = () => composer.querySelector('[aria-label="evidenceSelected"]');
  // The conversation's composer, at its height: one row until the text grows.
  expect(composer.querySelector('[data-slot="composer-shell"]')).not.toBeNull();
  expect(f.box.rows).toBe(1);
  // The picker is not laid out in the composer; the add menu opens it.
  expect(f.button('attachEvidence')).toBeUndefined();
  expect(composer.querySelector('details')).toBeNull();
  expect(chosen()).toBeNull();
  await f.openEvidence();
  // The same handler as before: the picker's choice becomes the message's evidence.
  await act(async () => f.button('attachEvidence')?.click());
  expect(chosen()?.textContent).toContain('brief.txt');
  await f.type('Review this');
  f.meetings.send.mockRejectedValueOnce(new Error('connection lost'));
  await act(async () => f.button('send')?.click());
  expect(chosen()?.textContent).toContain('brief.txt');
  await act(async () => f.button('send')?.click());
  expect(f.meetings.send.mock.calls.at(-1)?.[1]).toMatchObject({
    attachments: [{ name: 'brief.txt' }],
  });
  expect(chosen()).toBeNull();
  // A chosen item can be taken off before sending.
  await f.openEvidence();
  await act(async () => f.button('attachEvidence')?.click());
  await act(async () => f.button('removeEvidence')?.click());
  expect(chosen()).toBeNull();
});

it('the add menu attaches images, files and a result each in one step, and images go with the message', async () => {
  const image = {
    kind: 'image_attachment' as const,
    imageId: 'image_screen',
    name: 'screen.png',
    mime: 'image/png' as const,
    bytes: 3,
    sha256: 'a'.repeat(64),
    width: 1,
    height: 1,
  };
  writeComposerDraft('session_1', {
    text: '',
    references: [],
    images: [image],
  });
  const f = await mount(view(), {}, { extra: { mode: 'server', workspaces: {} } });
  const picked = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {});
  cleanups.push(async () => picked.mockRestore());
  const menuItem = async (label: string) => {
    if (!document.body.querySelector('[role="menuitem"]'))
      await act(async () => f.button('attachmentActions')?.click());
    let found: HTMLElement | undefined;
    await vi.waitFor(() => {
      const items = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')];
      expect(items.map((item) => item.getAttribute('aria-label') ?? item.textContent)).toEqual([
        'attachImages',
        'attachText',
        'evidenceResults',
        'earlierPins',
      ]);
      found = items.find((item) => (item.getAttribute('aria-label') ?? item.textContent) === label);
    });
    await act(async () => found?.click());
  };
  await menuItem('attachText');
  expect(picked).toHaveBeenCalledOnce();
  expect((picked.mock.contexts[0] as HTMLInputElement).accept).toContain('.pdf');
  await menuItem('attachImages');
  expect(picked).toHaveBeenCalledTimes(2);
  expect((picked.mock.contexts[1] as HTMLInputElement).accept).toContain('image/gif');
  await f.openEvidence();
  expect(f.button('attachEvidence')).toBeDefined();
  await act(async () => f.button('attachEvidence')?.click());
  await f.type('What is on this screen?');
  await act(async () => f.button('send')?.click());
  expect(f.meetings.send).toHaveBeenLastCalledWith(
    'session_1',
    expect.objectContaining({
      images: [image],
      attachments: [expect.objectContaining({ name: 'brief.txt' })],
    }),
  );
});

it('names the reviewed minutes once, where the secretary posted them, and not in the composer', async () => {
  const f = await mount(
    view({
      rounds: [
        firstRound(),
        {
          ...firstRound(),
          roundId: 'round_2',
          commandId: 'c2',
          kind: 'secretary',
          message: 'summaryRequest',
          participantIds: ['secretary'],
          answers: [{ ...answer('secretary', 'answered'), text: '{}' }],
        },
      ],
      minutes: [{ ...minutesWithCandidate, roundId: 'round_2' }],
    }),
  );
  const reviews = [...document.body.querySelectorAll('button')].filter(
    (item) => item.textContent?.trim() === 'viewMinutes',
  );
  expect(reviews).toHaveLength(1);
  expect(reviews[0]?.closest('[data-chat-item]')?.getAttribute('data-chat-item')).toBe(
    'round_2:secretary',
  );
  // The button under the secretary's name says it; no sentence above it says it again.
  expect(reviews[0]?.closest('[data-chat-item]')?.textContent).not.toContain('minutesReady');
  const composer = must(
    f.container.querySelector<HTMLElement>('[data-testid="chat-composer"]'),
    'the composer',
  );
  // No prompt row restating the next step, and the recipients' rule is not a visible sentence.
  expect(composer.textContent).not.toContain('handoffNeeds');
  expect([...composer.querySelectorAll('p')].some((p) => p.textContent === 'everyone')).toBe(false);
  // Asking the secretary to summarize stays one quiet action beside Send.
  expect(f.button('summarise')?.closest('[data-testid="chat-composer"]')).toBe(composer);
});

// features/advisor.md "두는 곳" (대화): the advisor is a conversation's setting; a meeting's composer
// draws no advisor control.
it('draws no advisor control in the meeting composer', async () => {
  const f = await mount(view());
  const composer = must(
    f.container.querySelector<HTMLElement>('[data-testid="chat-composer"]'),
    'the composer',
  );
  expect(composer.querySelector('[data-slot="composer-shell"]')).not.toBeNull();
  expect(document.querySelector('[data-slot="composer-advisor"]')).toBeNull();
});

it('reads an answer as prose under its participant, and the person’s message as a sent bubble', async () => {
  const f = await mount(view());
  const architect = must(
    f.container.querySelector<HTMLElement>('article[aria-label="Architect"]'),
    'the answer',
  );
  // The turn is headed by the participant's name, then the answer, then a quiet copy action.
  expect(architect.querySelector('header')?.textContent).toContain('Architect');
  expect(architect.textContent).toContain('p1 says yes');
  expect(architect.querySelector('[aria-label="copyMessage"]')?.getAttribute('data-copy')).toBe(
    'p1 says yes',
  );
  const message = must(
    f.container.querySelector<HTMLElement>('[data-chat-item="round_1:message"]'),
    'the message',
  );
  expect(message.textContent).toContain('Ship it?');
  expect(message.querySelector('article')).toBeNull();
  expect(message.querySelector('[aria-label="copyMessage"]')?.getAttribute('data-copy')).toBe(
    'Ship it?',
  );
});

it('a late refresh cannot replace a newer round view', async () => {
  const current = view({ rounds: [{ ...view().rounds[0]!, active: true }] });
  const f = await mount(current);
  let finish: (value: MeetingView) => void = () => {};
  const delayed = new Promise<MeetingView>((resolve) => {
    finish = resolve;
  });
  f.meetings.view.mockReturnValueOnce(delayed);
  f.meetings.view.mockResolvedValueOnce(
    view({ revision: 3, rounds: [{ ...view().rounds[0]!, message: 'Latest question' }] }),
  );
  // Stop, from Send's place while nothing is written: the meeting is read after it, slowly.
  await act(async () => {
    f.button('stopRound')?.click();
  });
  // A message sent meanwhile reads it again, and that answer comes first.
  await f.type('Latest question');
  await act(async () => f.button('send')?.click());
  expect(f.container.querySelector('[data-chat-item]')?.textContent).toContain('Latest question');
  await act(async () => finish(current));
  expect(f.container.querySelector('[data-chat-item]')?.textContent).toContain('Latest question');
});

it('slow polling waits for the pending response before requesting another', async () => {
  // Only the poll's clock: jsdom's animation frames run on intervals, and a faked one would not
  // come back for the tests after this.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const f = await mount(view({ rounds: [{ ...view().rounds[0]!, active: true }] }));
  let finish: (value: MeetingView) => void = () => {};
  f.meetings.view.mockReturnValueOnce(
    new Promise<MeetingView>((resolve) => {
      finish = resolve;
    }),
  );
  await act(async () => vi.advanceTimersByTimeAsync(2000));
  expect(f.meetings.view).toHaveBeenCalledTimes(2);
  await act(async () =>
    finish(
      view({ revision: 3, rounds: [{ ...view().rounds[0]!, message: 'Slow answer arrived' }] }),
    ),
  );
  expect(f.container.textContent).toContain('Slow answer arrived');
});

it('parsed secretary minutes stand as a card that opens the whiteboard, not as their storage JSON', async () => {
  const raw = '{"issues":["Meeting issue"],"claims":[],"candidates":[]}';
  const f = await mount(
    view({
      rounds: [
        {
          ...view().rounds[0]!,
          kind: 'secretary',
          participantIds: ['secretary'],
          answers: [{ ...answer('secretary', 'answered'), text: raw }],
        },
      ],
      minutes: [
        {
          minutesId: 'minutes_1',
          roundId: 'round_1',
          createdAt: 'x',
          error: null,
          document: {
            issues: ['Meeting issue'],
            claims: [],
            agreements: [],
            remainingDissent: [],
            unverifiedFacts: [],
            candidates: [],
          },
        },
      ],
      board: boardOf([{ cardId: 'card_issue', kind: 'issue', text: 'Meeting issue' }]),
    }),
  );
  expect(f.container.querySelector('article[aria-label="secretary"]')?.textContent).not.toContain(
    raw,
  );
  expect(f.container.querySelector('[data-minutes-card]')?.textContent).toContain('minutesCard');
  expect(whiteboard()).toBeNull();
  await act(async () => f.button('viewMinutes')?.click());
  expect(whiteboard()?.hidden).toBe(false);
  expect(whiteboard()?.textContent).toContain('Meeting issue');
  // With no decision to review, the reader lands on the full minutes, opened.
  const archive = whiteboard()?.querySelector<HTMLDetailsElement>('details[data-board-record]');
  expect(archive?.open).toBe(true);
  expect(document.activeElement).toBe(archive?.querySelector('summary'));
});

it('the minutes card always lands on the final decision, also when the whiteboard is already open', async () => {
  const f = await mount(
    view({
      rounds: [
        {
          ...firstRound(),
          kind: 'secretary',
          participantIds: ['secretary'],
          answers: [{ ...answer('secretary', 'answered'), text: '{}' }],
        },
      ],
      minutes: [minutesWithCandidate],
    }),
  );
  const gate = () => whiteboard()?.querySelector<HTMLElement>('[data-decision-gate]');
  await act(async () => f.button('viewMinutes')?.click());
  expect(whiteboard()?.hidden).toBe(false);
  await vi.waitFor(() => expect(document.activeElement).toBe(gate()));
  // The conversation stays beside the open whiteboard; reading on, the card is pressed again.
  await act(async () => f.button('chatBeside')?.click());
  f.box.focus();
  await act(async () => f.button('viewMinutes')?.click());
  expect(whiteboard()?.hidden).toBe(false);
  await vi.waitFor(() => expect(document.activeElement).toBe(gate()));
});

it('an answer whose text was not kept says so instead of showing an empty card', async () => {
  const f = await mount(
    view({
      rounds: [{ ...view().rounds[0]!, answers: [{ ...answer('p1', 'answered'), text: '' }] }],
    }),
  );
  expect(f.container.querySelector('article[aria-label="Architect"]')?.textContent).toContain(
    'answerNotKept',
  );
});

it('an unparsed secretary answer stays available for recovery', async () => {
  const f = await mount(
    view({
      rounds: [
        {
          ...view().rounds[0]!,
          kind: 'secretary',
          participantIds: ['secretary'],
          answers: [{ ...answer('secretary', 'answered'), text: 'Incomplete summary' }],
        },
      ],
      minutes: [
        {
          minutesId: 'minutes_1',
          roundId: 'round_1',
          createdAt: 'x',
          error: 'Invalid minutes',
          document: null,
        },
      ],
    }),
  );
  expect(f.container.querySelector('article[aria-label="secretary"]')?.textContent).toContain(
    'Incomplete summary',
  );
  expect(f.button('viewMinutes')).toBeUndefined();
});

it('keeps the meeting draft across navigation and remounts, isolated from other sessions', async () => {
  const f = await mount(view());
  await f.type('Keep this exact meeting draft.');
  await f.chooseRecipient('Builder');
  await f.openEvidence();
  await act(async () => f.button('attachEvidence')?.click());
  await f.hide();
  const other = await mount(view({ sessionId: 'another_meeting' }));
  expect(other.box.value).toBe('');
  await other.type('Another draft');
  await other.hide();
  await f.show();
  expect(f.container.querySelector('textarea')?.value).toBe('Keep this exact meeting draft.');
  expect(f.chosen()).toBe('Builder');
  expect(f.container.querySelector('[aria-label="evidenceSelected"]')?.textContent).toContain(
    'brief.txt',
  );
  // Each part of the draft is cleared where it is: the text in the box, the recipients by
  // Auto, the evidence by its chip's ×. There is no separate Clear draft.
  expect(f.button('clearDraft')).toBeUndefined();
  await fill(must(f.container.querySelector('textarea'), 'the box'), '');
  await f.chooseRecipient('recipients.auto');
  await act(async () => f.button('removeEvidence')?.click());
  expect(f.container.querySelector('textarea')?.value).toBe('');
  expect(f.chosen()).toBe('recipients.auto');
  expect(f.container.querySelector('[aria-label="evidenceSelected"]')).toBeNull();
  await f.hide();
  await f.show();
  expect(f.container.querySelector('textarea')?.value).toBe('');
  expect(f.chosen()).toBe('recipients.auto');
  expect(f.container.querySelector('[aria-label="evidenceSelected"]')).toBeNull();
});

it('clears only a successfully sent draft and preserves edits made while sending', async () => {
  const f = await mount(view());
  await f.type('First request');
  f.meetings.send.mockRejectedValueOnce(new Error('offline'));
  await act(async () => f.button('send')?.click());
  await f.hide();
  await f.show();
  expect(f.container.querySelector('textarea')?.value).toBe('First request');
  let finish: (value: { ok: boolean; outcome: string }) => void = () => {};
  f.meetings.send.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  await act(async () => {
    f.button('send')?.click();
  });
  const box = f.container.querySelector('textarea')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
      box,
      'Next request',
    );
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => finish({ ok: true, outcome: 'started' }));
  await f.hide();
  await f.show();
  expect(f.container.querySelector('textarea')?.value).toBe('Next request');
  await act(async () => f.button('send')?.click());
  await f.hide();
  await f.show();
  expect(f.container.querySelector('textarea')?.value).toBe('');
});

it('keeps only the latest minutes error visible outside the collapsed panel with recovery', async () => {
  const f = await mount(
    view({
      minutes: [
        {
          minutesId: 'old',
          roundId: 'round_1',
          createdAt: 'a',
          document: null,
          error: 'Old failure',
        },
        {
          minutesId: 'new',
          roundId: 'round_1',
          createdAt: 'b',
          document: null,
          error: 'Latest failure',
        },
      ],
    }),
  );
  // The whiteboard is closed; the failure and its recovery are still in view.
  expect(whiteboard()).toBeNull();
  const alerts = [...f.container.querySelectorAll('[role="alert"]')];
  expect(alerts).toHaveLength(1);
  expect(alerts[0]?.closest('details')).toBeNull();
  expect(alerts[0]?.closest('[data-testid="chat-composer"]')).not.toBeNull();
  expect(f.container.textContent).not.toContain('Old failure');
  expect(f.button('retrySummary')).toBeDefined();
  await act(async () => f.button('retrySummary')?.click());
  expect(f.meetings.send.mock.calls.at(-1)?.[1]).toMatchObject({
    kind: 'request_minutes',
  });
  // With no minutes to adopt, the next step is the composer's own request to the secretary.
  expect(f.button('summarise')?.hasAttribute('disabled')).toBe(false);
});

it('uses the chosen send key and preserves IME confirmation keys', async () => {
  preferences.setState({ sendKey: 'mod-enter' });
  const f = await mount(view());
  await f.type('Do not send on plain Enter');
  const press = async (init: KeyboardEventInit) => {
    const event = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
      ...init,
    });
    await act(async () => {
      f.box.dispatchEvent(event);
    });
    return event.defaultPrevented;
  };
  expect(await press({})).toBe(false);
  expect(f.meetings.send).not.toHaveBeenCalled();
  expect(await press({ ctrlKey: true, isComposing: true })).toBe(false);
  expect(await press({ ctrlKey: true, keyCode: 229 })).toBe(false);
  expect(f.meetings.send).not.toHaveBeenCalled();
  expect(await press({ ctrlKey: true })).toBe(true);
  expect(f.meetings.send).toHaveBeenCalledTimes(1);
  await f.type('Send on Command Enter');
  expect(await press({ metaKey: true })).toBe(true);
  expect(f.meetings.send).toHaveBeenCalledTimes(2);
  // The interrupt key and Alt+Enter send to the meeting too.
  await f.type('Send on Command Shift Enter');
  expect(await press({ metaKey: true, shiftKey: true })).toBe(true);
  await f.type('Send on Alt Enter');
  expect(await press({ altKey: true })).toBe(true);
  expect(f.meetings.send).toHaveBeenCalledTimes(4);
  preferences.setState({ sendKey: 'enter' });
  await f.type('Keep shift Enter as a newline');
  expect(await press({ shiftKey: true })).toBe(false);
  expect(await press({})).toBe(true);
  expect(f.meetings.send).toHaveBeenCalledTimes(5);
});

it('every send key sends to the meeting, Alt+Enter too, and an IME composition never does', async () => {
  const f = await mount(view());
  const sent = () => f.meetings.send.mock.calls.map((call) => (call[1] as { text: string }).text);
  await f.type('Enter sends');
  expect(await f.press({})).toBe(true);
  await f.type('The interrupt key sends');
  expect(await f.press({ ctrlKey: true })).toBe(true);
  await f.type('Alt Enter sends');
  expect(await f.press({ altKey: true })).toBe(true);
  expect(sent()).toEqual(['Enter sends', 'The interrupt key sends', 'Alt Enter sends']);
  for (const request of f.meetings.send.mock.calls.map((call) => call[1]))
    expect(request).toMatchObject({ kind: 'message' });
  // A composition's confirming keys, by flag or Safari's keyCode, send nothing.
  await f.type('한글');
  for (const init of [
    { isComposing: true },
    { keyCode: 229 },
    { ctrlKey: true, isComposing: true },
    { altKey: true, isComposing: true },
  ])
    await f.press(init);
  await act(async () => {
    f.box.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
  });
  await f.press({});
  await act(async () => {
    f.box.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
  });
  expect(f.meetings.send).toHaveBeenCalledTimes(3);
  expect(f.box.value).toBe('한글');
  // One meaning, said by Send's own name: no key line repeats it, and there is no send menu
  // (it would never open). Send sits where a conversation's does.
  expect(f.container.querySelector('[data-slot="composer-keys"]')).toBeNull();
  expect(f.container.querySelector('[data-slot="composer-send-menu"]')).toBeNull();
  expect(f.button('sendMenu')).toBeUndefined();
  expect(f.container.querySelector('[data-slot="composer-send-menu-place"]')).toBeNull();
  // Send says only its name: no description repeating it.
  expect(f.button('send')?.hasAttribute('aria-description')).toBe(false);
  // A meeting has no `/` command or `@` reference menu: its box is a plain text box, and
  // `/반론` or `@name` is text the meeting reads.
  expect(f.box.getAttribute('role')).toBeNull();
  expect(f.box.hasAttribute('aria-autocomplete')).toBe(false);
});

it('the recipients row sends to whoever the meeting picks or to the chosen, and offers no way to send to no one', async () => {
  const three = {
    ...config,
    participants: [
      ...config.participants,
      { participantId: 'p3', name: 'Critic', prompt: 'Risks.', modelProfile: 'model-a' },
    ],
  };
  const f = await mount(view({ config: three }));
  const last = () => f.meetings.send.mock.calls.at(-1)?.[1] as MeetingRoundRequest;
  const sendNow = async (text: string) => {
    await f.type(text);
    await act(async () => f.button('send')?.click());
  };
  // Auto: no recipients in the request; the meeting picks who answers.
  expect(f.chosen()).toBe('recipients.auto');
  await sendNow('Who should answer?');
  expect(last()).not.toHaveProperty('mentions');
  expect(last()).not.toHaveProperty('recipients');
  // One participant: its chip is the pressed one.
  await f.chooseRecipient('Builder');
  expect(f.chosen()).toBe('Builder');
  await sendNow('Builder only');
  expect(last()).toMatchObject({ mentions: ['p2'] });
  expect(last()).not.toHaveProperty('recipients');
  // A sent message's recipients go with it: the next one is the meeting's pick again.
  expect(f.chosen()).toBe('recipients.auto');
  // Several: each is pressed where it stands, and the request keeps the order they were pressed in.
  await f.chooseRecipient('Builder');
  await f.chooseRecipient('Architect');
  expect(f.chosen()).toBe('Architect, Builder');
  await f.chooseRecipient('Critic');
  expect(f.chosen()).toBe('Architect, Builder, Critic');
  await sendNow('All three of you');
  expect(last()).toMatchObject({ mentions: ['p2', 'p1', 'p3'] });
  // Auto clears the names. Nothing in the row sends a message nobody is to answer.
  expect(f.recipients()?.querySelector('[data-recipient="none"]')).toBeNull();
  await f.chooseRecipient('Critic');
  await f.chooseRecipient('recipients.auto');
  expect(f.chosen()).toBe('recipients.auto');
  await sendNow('Back to auto');
  expect(last()).not.toHaveProperty('mentions');
  expect(last()).not.toHaveProperty('recipients');
});

it('retires an archive refusal when the meeting round finishes', async () => {
  const f = await mount(view({ rounds: [{ ...firstRound(), active: true }] }));
  const denied = { ok: false, error: 'run_active', message: 'Active round' };
  f.repository.updateSession.mockResolvedValueOnce(denied);
  const archive = must(
    registeredCommands().find((command) => command.id === 'session:archive'),
    'the archive command',
  );
  await act(async () => archive.run());
  expect(f.container.textContent).toContain('archiveActive');
  f.meetings.view.mockResolvedValue(view({ revision: 3 }));
  await act(async () => must(f.button('stopRound'), 'the stop button').click());
  expect(f.container.textContent).not.toContain('archiveActive');
});

it.each(['notice', 'command'])(
  'restores an archived meeting from its %s without changing its draft',
  async (entry) => {
    const f = await mount(view({ revision: 9 }), { archivedAt: '2026-10-28T00:00:00Z' });
    await f.type('Archived draft');
    expect(f.container.textContent).toContain('archivedSending');
    if (entry === 'notice') {
      await act(async () => must(f.button('restoreSession'), 'the restore button').click());
    } else {
      const restore = must(
        registeredCommands().find((command) => command.id === 'session:archive'),
        'the restore command',
      );
      expect(restore.title).toBe('restore');
      await act(async () => restore.run());
    }
    expect(f.repository.getSession).toHaveBeenCalledWith('session_1');
    expect(f.repository.updateSession).toHaveBeenCalledExactlyOnceWith('session_1', {
      archived: false,
      expectedRevision: 9,
    });
    expect(f.box.value).toBe('Archived draft');
  },
);

it('shows a readable failed-answer reason and keeps technical details collapsed and copyable', async () => {
  const round = view().rounds[0];
  if (!round) throw new Error('The meeting fixture needs a round');
  const f = await mount(
    view({
      rounds: [
        {
          ...round,
          answers: [{ ...answer('p2', 'failed'), detail: 'HTTP 500: provider unavailable' }],
        },
      ],
    }),
  );
  expect(f.container.textContent).toContain('requestFailed');
  const diagnostic = f.container.querySelector<HTMLDetailsElement>('article details');
  expect(diagnostic?.open).toBe(false);
  expect(diagnostic?.textContent).toContain('HTTP 500: provider unavailable');
  expect(diagnostic?.querySelector('button')?.textContent).toBe('copyDiagnostics');
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  await act(async () => diagnostic?.querySelector('button')?.click());
  expect(writeText).toHaveBeenCalledWith('HTTP 500: provider unavailable');
  expect(diagnostic?.querySelector('button')?.textContent).toBe('diagnosticsCopied');
});

it('does not update an archived meeting that disappeared before the restore click', async () => {
  const f = await mount(view(), { archivedAt: '2026-10-28T00:00:00Z' });
  const repository = services.current.repository as any;
  repository.getSession.mockResolvedValueOnce(null);
  await act(async () => f.button('restoreSession')?.click());
  expect(repository.updateSession).not.toHaveBeenCalled();
  expect(f.container.textContent).toContain('notFound');
});

it('the whiteboard takes the conversation’s place and keeps the composer draft, a decision draft and the place read', async () => {
  const f = await mount(view({ minutes: [minutesWithCandidate] }));
  const conversation = must(timeline(), 'the conversation');
  Object.defineProperty(conversation, 'scrollTop', {
    configurable: true,
    writable: true,
    value: 420,
  });
  await f.type('A question for later');
  expect(stage()?.dataset.meetingStage).toBe('chat');
  await act(async () => f.button('views.board')?.click());
  expect(stage()?.dataset.meetingStage).toBe('board');
  expect(chat()?.dataset.meetingChat).toBe('kept');
  await act(async () => f.button('editCandidate')?.click());
  const draftedGoal = must(decisionGoal(), 'the decision goal');
  await fill(draftedGoal, 'Ship after one more check');
  expect(f.box.isConnected).toBe(true);
  await act(async () => f.button('views.chat')?.click());
  expect(whiteboard()?.hidden).toBe(true);
  expect(chat()?.dataset.meetingChat).toBe('stage');
  expect(timeline()).toBe(conversation);
  expect(conversation.scrollTop).toBe(420);
  expect(f.box.value).toBe('A question for later');
  await act(async () => f.button('views.board')?.click());
  expect(decisionGoal()).toBe(draftedGoal);
  expect(decisionGoal()?.value).toBe('Ship after one more check');
});

it('the view switch in the toolbar opens and closes the whiteboard, which stays open per meeting', async () => {
  const f = await mount(view({ minutes: [minutesWithCandidate] }));
  await f.type('Unsent while reading');
  await f.chooseRecipient('Builder');
  const toBoard = must(f.button('views.board'), 'the whiteboard switch');
  expect(toBoard.closest('[data-testid="chat-composer"]')).toBeNull();
  expect(toBoard.getAttribute('aria-pressed')).toBe('false');
  expect(f.button('views.chat')?.getAttribute('aria-pressed')).toBe('true');
  expect(whiteboard()).toBeNull();
  await act(async () => toBoard.click());
  expect(f.button('views.board')?.getAttribute('aria-pressed')).toBe('true');
  expect(f.button('views.chat')?.getAttribute('aria-pressed')).toBe('false');
  expect(whiteboard()?.hidden).toBe(false);
  expect(whiteboard()?.contains(f.box)).toBe(false);
  expect(f.box.isConnected).toBe(true);
  expect(f.box.value).toBe('Unsent while reading');
  expect(f.chosen()).toBe('Builder');
  // Its open state belongs to this meeting.
  await f.hide();
  await f.show();
  expect(whiteboard()?.hidden).toBe(false);
  await f.hide();
  const other = await mount(view({ sessionId: 'another_meeting' }));
  expect(whiteboard()).toBeNull();
  await other.hide();
  await f.show();
  await act(async () => f.button('views.chat')?.click());
  expect(whiteboard()?.hidden).toBe(true);
  expect(f.button('views.board')?.getAttribute('aria-pressed')).toBe('false');
  expect(f.container.querySelector('textarea')?.value).toBe('Unsent while reading');
});

it('the whiteboard sets the final decision beside the decision trail, and prints a candidate’s goal once', async () => {
  const f = await mount(
    view({
      minutes: [minutesWithCandidate],
      board: boardOf([
        { cardId: 'card_issue', kind: 'issue', text: 'Whether to ship' },
        { cardId: 'card_candidate', kind: 'candidate', text: 'Ship the change' },
      ]),
    }),
  );
  await act(async () => f.button('views.board')?.click());
  const panel = must(whiteboard(), 'the whiteboard');
  expect(panel.textContent).not.toContain('candidateHint');
  expect(panel.textContent?.split('Ship the change')).toHaveLength(2);
  const gate = must(panel.querySelector('[data-board-final] [data-decision-gate]'), 'the gate');
  expect(gate.getAttribute('data-decision-gate')).toBe('candidates');
  expect(gate.querySelector('h3')?.textContent).toBe('Ship the change');
  expect(panel.querySelector('[data-board-trail]')?.textContent).toContain('Whether to ship');
  expect(panel.querySelector('[aria-label="aboutDecisions"]')).toBeNull();
  // It is a view of the page on every screen, never a panel or a drawer over it.
  expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  expect(panel.closest('aside')).toBeNull();
});

it('the conversation can stand beside the whiteboard, and that choice holds for every meeting', async () => {
  const f = await mount(view({ minutes: [minutesWithCandidate] }));
  await act(async () => f.button('views.board')?.click());
  expect(chat()?.dataset.meetingChat).toBe('kept');
  const beside = must(f.button('chatBeside'), 'the alongside toggle');
  expect(beside.getAttribute('aria-pressed')).toBe('false');
  await act(async () => beside.click());
  expect(f.button('chatBeside')?.getAttribute('aria-pressed')).toBe('true');
  expect(chat()?.dataset.meetingChat).toBe('beside');
  await f.hide();
  const other = await mount(view({ sessionId: 'another_meeting' }));
  await act(async () => other.button('views.board')?.click());
  expect(chat()?.dataset.meetingChat).toBe('beside');
});

const strip = () => document.body.querySelector<HTMLElement>('[data-decision-strip]');

it('the decision line at the end of the conversation counts what is open and opens the whiteboard; cards seen there stop being new', async () => {
  localStorage.setItem('corral:meeting-board-seen:v1:session_1', '1');
  const f = await mount(
    view({
      board: boardOf([
        { cardId: 'card_dissent', kind: 'dissent', text: 'Too early' },
        { cardId: 'card_fact', kind: 'unverified', text: 'Load unknown' },
      ]),
    }),
  );
  // It scrolls with the conversation, right above the input: no fixed line is added.
  expect(timeline()?.lastElementChild?.contains(strip())).toBe(true);
  expect(strip()?.querySelector('[data-strip-open]')?.textContent).toBe('strip.open');
  expect(strip()?.querySelector('[data-strip-fresh]')).not.toBeNull();
  expect(whiteboard()).toBeNull();
  await act(async () => strip()?.querySelector<HTMLElement>('[data-strip-board]')?.click());
  expect(whiteboard()?.hidden).toBe(false);
  // The whiteboard is the line's larger form: while it is open the line steps aside.
  expect(strip()).toBeNull();
  await vi.waitFor(() => expect(document.activeElement?.tagName).toBe('H2'));
  expect(whiteboard()?.contains(document.activeElement)).toBe(true);
  await act(async () => f.button('views.chat')?.click());
  expect(strip()?.querySelector('[data-strip-fresh]')).toBeNull();
});

it('a first core decision arriving while the meeting is read does not move the conversation: the widget waits for the next message', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const widget = () => document.body.querySelector<HTMLElement>('[data-anchor-widget]');
  const f = await mount(
    view({
      liveNotes: { available: true, paused: false, readingRoundId: 'round_1', readings: [] },
    }),
  );
  expect(widget()).toBeNull();
  f.meetings.view.mockResolvedValue(releaseDay());
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(decisionPoint()).not.toBeNull();
  expect(widget()).toBeNull();
  expect(stage()?.dataset.rail).toBeUndefined();
  expect(strip()?.querySelector('[data-strip-anchors]')?.textContent).toBe('anchors.title 1');
  await f.type('Go on');
  await f.press({});
  expect(f.meetings.send).toHaveBeenCalledTimes(1);
  expect(widget()).not.toBeNull();
  expect(stage()?.dataset.rail).toBe('open');
});

it('a meeting with nothing noted or decided shows no decision line and no core decisions', async () => {
  await mount(view());
  expect(strip()).toBeNull();
  expect(document.body.querySelector('[data-anchor-widget]')).toBeNull();
  expect(stage()?.dataset.rail).toBeUndefined();
});

const releaseDay = (change: Partial<MeetingView> = {}) =>
  view({
    board: {
      ...boardOf([
        {
          cardId: 'card_fri',
          kind: 'claim',
          title: 'Friday',
          text: 'Ship on Friday',
          sourceRefs: [{ roundId: 'round_1', participantId: 'p1' }],
        },
        {
          cardId: 'card_mon',
          kind: 'claim',
          title: 'Monday',
          text: 'Ship on Monday',
          sourceRefs: [{ roundId: 'round_1', participantId: 'p2' }],
        },
      ]),
      alternativeGroups: [
        {
          groupId: 'group_day',
          label: 'Which day do we release?',
          topic: 'Release day',
          cardIds: ['card_fri', 'card_mon'],
          proposedBy: 'secretary',
          importance: 'core',
          roundId: 'round_1',
        },
      ],
    } as NonNullable<MeetingView['board']>,
    liveNotes: {
      available: true,
      paused: false,
      readingRoundId: null,
      readings: [
        { roundId: 'round_1', createdAt: 'x', cardIds: ['card_fri', 'card_mon'], error: null },
      ],
    },
    ...change,
  });
const decisionPoint = () =>
  document.body.querySelector<HTMLElement>('[data-decision-point="group_day"]');

it('a decision the round raised sits right under that round and is chosen in the conversation', async () => {
  const f = await mount(releaseDay());
  const board = vi.fn(async (_sessionId: string, _request: unknown) => ({
    ok: true,
    outcome: 'updated',
  }));
  f.meetings.board = board;
  await f.hide();
  await f.show();
  expect(
    [...f.container.querySelectorAll('[data-chat-item]')].map((item) =>
      item.getAttribute('data-chat-item'),
    ),
  ).toEqual(['round_1:message', 'round_1:p1', 'round_1:p2', 'round_1:notes']);
  expect(decisionPoint()?.dataset.decisionState).toBe('open');
  expect(whiteboard()).toBeNull();
  await act(async () =>
    decisionPoint()
      ?.querySelector<HTMLElement>('[data-decision-option="card_mon"] button')
      ?.click(),
  );
  expect(board).toHaveBeenCalledWith(
    'session_1',
    expect.objectContaining({
      expectedRevision: 2,
      action: {
        kind: 'choose_alternative',
        groupId: 'group_day',
        cardId: 'card_mon',
        field: 'scope',
      },
    }),
  );
  // Choosing stays in the conversation.
  expect(whiteboard()).toBeNull();
  // Put off, it folds to one line for this meeting, also after the page is left.
  await act(async () =>
    decisionPoint()?.querySelector<HTMLElement>('[data-decision-later]')?.click(),
  );
  expect(decisionPoint()?.dataset.decisionState).toBe('later');
  await f.hide();
  await f.show();
  expect(decisionPoint()?.dataset.decisionState).toBe('later');
  await f.hide();
  await mount(releaseDay({ sessionId: 'another_meeting' }));
  expect(decisionPoint()?.dataset.decisionState).toBe('open');
});

it('answering a decision in the person’s own words adds its question to the box on screen, after what is written, and gives it the focus', async () => {
  const f = await mount(releaseDay());
  await f.type('Before that,');
  const elsewhere = new CustomEvent('corral:carry-answer', {
    detail: { sessionId: 'another_meeting', text: 'Not for this box' },
    cancelable: true,
  });
  await act(async () => window.dispatchEvent(elsewhere));
  expect(elsewhere.defaultPrevented).toBe(false);
  expect(f.box.value).toBe('Before that,');
  await act(async () =>
    decisionPoint()?.querySelector<HTMLElement>('[data-decision-answer]')?.click(),
  );
  expect(f.box.value).toBe('Before that,\n\ndecide.answerDraft');
  await vi.waitFor(() => expect(document.activeElement).toBe(f.box));
  expect(f.box.selectionStart).toBe(f.box.value.length);
});

const doubted = () => {
  const current = releaseDay();
  const board = must(current.board, 'the fixture board');
  return {
    ...current,
    board: {
      ...board,
      cards: [
        ...board.cards,
        {
          cardId: 'card_doubt',
          kind: 'dissent',
          title: 'Friday is a holiday',
          text: 'Nobody is in',
          sourceRefs: [{ roundId: 'round_1', participantId: 'p2' }],
          contests: 'group_day',
        },
      ],
    },
    liveNotes: {
      available: true,
      paused: false,
      readingRoundId: null,
      readings: [
        {
          roundId: 'round_1',
          createdAt: 'x',
          cardIds: ['card_fri', 'card_mon', 'card_doubt'],
          error: null,
        },
      ],
    },
  } as MeetingView;
};

it('pinning a line in the conversation opens the core decisions at once, where an arriving one would wait', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const widget = () => document.body.querySelector<HTMLElement>('[data-anchor-widget]');
  const f = await mount(
    view({
      liveNotes: { available: true, paused: false, readingRoundId: 'round_1', readings: [] },
    }),
  );
  const board = vi.fn(async (_sessionId: string, _request: unknown) => ({
    ok: true,
    outcome: 'updated',
  }));
  f.meetings.board = board;
  f.meetings.view.mockResolvedValue(doubted());
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(widget()).toBeNull();
  await act(async () =>
    document.body
      .querySelector<HTMLElement>('[data-raised-note="card_doubt"] [data-decision-pin]')
      ?.click(),
  );
  expect(board).toHaveBeenCalledWith(
    'session_1',
    expect.objectContaining({
      action: { kind: 'set_anchor', targetId: 'card_doubt', anchored: true },
    }),
  );
  expect(widget()).not.toBeNull();
  expect(stage()?.dataset.rail).toBe('open');
});

it('a sealed blind round shows no notes or decisions of its own until it opens', async () => {
  await mount(
    releaseDay({
      rounds: [
        {
          ...firstRound(),
          blind: true,
          active: true,
          answers: [answer('p1', 'answered'), answer('p2', 'running')],
        },
      ],
    }),
  );
  expect(document.querySelector('[data-chat-item="round_1:notes"]')).toBeNull();
  expect(decisionPoint()).toBeNull();
});

it('core decisions stand beside the conversation, fold into the decision line, and lead back to their round', async () => {
  const f = await mount(releaseDay());
  const widget = () => document.body.querySelector<HTMLElement>('[data-anchor-widget]');
  expect(stage()?.dataset.rail).toBe('open');
  expect(widget()?.querySelector('[data-anchor="group_day"]')?.textContent).toBe(
    'Release dayanchors.choosing',
  );
  await act(async () => widget()?.querySelector<HTMLElement>('[data-anchor="group_day"]')?.click());
  await vi.waitFor(() => expect(document.activeElement).toBe(decisionPoint()));
  expect(chatRows.placed).toEqual(['round_1:notes']);
  // Beside the widget the decision line would only repeat it.
  expect(strip()?.querySelector('[data-strip-anchors]')).toBeNull();
  await act(async () => f.button('anchors.collapse')?.click());
  expect(widget()).toBeNull();
  expect(stage()?.dataset.rail).toBeUndefined();
  expect(strip()?.querySelector('[data-strip-anchors]')?.textContent).toBe('anchors.title 1');
  await act(async () => f.button('anchors.expand')?.click());
  expect(widget()).not.toBeNull();
  // The whiteboard holds every decision: the widget steps aside while it is open.
  await act(async () => widget()?.querySelector<HTMLElement>('[data-anchor-board]')?.click());
  expect(whiteboard()?.hidden).toBe(false);
  expect(widget()).toBeNull();
});

it('the meeting is read again while the secretary takes its notes, though no answer is running', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const reading = view({
    liveNotes: { available: true, paused: false, readingRoundId: 'round_1', readings: [] },
  });
  const f = await mount(reading);
  expect(f.meetings.view).toHaveBeenCalledTimes(1);
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(f.meetings.view).toHaveBeenCalledTimes(2);
  f.meetings.view.mockResolvedValue(
    view({
      liveNotes: {
        available: true,
        paused: false,
        readingRoundId: null,
        readings: [{ roundId: 'round_1', createdAt: 'x', cardIds: [], error: null }],
      },
    }),
  );
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  const settled = f.meetings.view.mock.calls.length;
  await act(async () => vi.advanceTimersByTimeAsync(3000));
  expect(f.meetings.view).toHaveBeenCalledTimes(settled);
});

const decisionGoal = () =>
  whiteboard()?.querySelector<HTMLTextAreaElement>('textarea[name="goal"]') ?? null;

it('a decision being edited survives leaving the whiteboard and the page; another meeting does not see it', async () => {
  const f = await mount(view({ minutes: [minutesWithCandidate] }), {}, { narrow: true });
  await act(async () => f.button('views.board')?.click());
  await act(async () => f.button('editCandidate')?.click());
  await fill(must(decisionGoal(), 'the decision goal'), 'Ship after a look');
  await act(async () => f.button('views.chat')?.click());
  await f.hide();
  const other = await mount(
    view({ sessionId: 'another_meeting', minutes: [minutesWithCandidate] }),
    {},
    { narrow: true },
  );
  await act(async () => other.button('views.board')?.click());
  expect(decisionGoal()).toBeNull();
  await other.hide();
  await f.show();
  await act(async () => f.button('views.board')?.click());
  expect(decisionGoal()?.value).toBe('Ship after a look');
  // Cancelling is what discards it.
  await act(async () => f.button('cancel')?.click());
  expect(decisionGoal()).toBeNull();
  await f.hide();
  await f.show();
  expect(decisionGoal()).toBeNull();
});

it('a chip chooses whom the message is for and writes nothing into the box', async () => {
  const f = await mount(view());
  await f.type('Ask now');
  await f.chooseRecipient('Builder');
  expect(f.box.value).toBe('Ask now');
  expect(f.chosen()).toBe('Builder');
  expect(f.meetings.send).not.toHaveBeenCalled();
  // The row holds only the chips; who is in the meeting opens from the meeting's own actions.
  expect(
    f.recipients()?.querySelectorAll('button:not([data-recipient]), svg:not([data-recipient] svg)'),
  ).toHaveLength(0);
  expect(document.body.querySelector('ul[aria-label="participants"]')).toBeNull();
  const people = must(
    registeredCommands().find((command) => command.id === 'session:participants'),
    'the participants command',
  );
  await act(async () => void people.run());
  await vi.waitFor(() =>
    expect(
      [...document.body.querySelectorAll('ul[aria-label="participants"] [data-participant]')].map(
        (item) => item.getAttribute('data-participant'),
      ),
    ).toEqual(['p1', 'p2', 'secretary']),
  );
  expect(f.box.value).toBe('Ask now');
});

it('the chips stand as Auto, everyone and the secretary, and say nothing of answering, waiting or failing', async () => {
  const idle = await mount(view());
  expect(idle.recipientItem('Builder')?.textContent).not.toContain('status.failed');
  await idle.hide();
  const f = await mount(
    view({
      rounds: [
        {
          ...firstRound(),
          active: true,
          answers: [
            answer('p1', 'running'),
            { ...answer('p2', 'running'), status: 'waiting', runId: null, usage: null },
          ],
        },
      ],
    }),
  );
  const row = [...must(f.recipients(), 'the row').querySelectorAll('button[data-recipient]')];
  expect(row.map((chip) => chip.getAttribute('data-recipient'))).toEqual([
    'auto',
    'p1',
    'p2',
    'secretary',
  ]);
  for (const chip of row) {
    expect(chip.textContent).not.toMatch(/status\./);
    expect(chip.hasAttribute('data-state')).toBe(false);
  }
});

it('Stop ends the answering and waiting turns through the meeting command while Send stays available', async () => {
  const f = await mount(
    view({
      rounds: [
        { ...firstRound(), active: true, answers: [answer('p1', 'running')] },
        {
          ...firstRound(),
          roundId: 'round_2',
          commandId: 'c2',
          message: 'And the rollout?',
          active: true,
          answers: [{ ...answer('p2', 'running'), status: 'waiting', runId: null, usage: null }],
        },
      ],
    }),
  );
  await f.type('One more thing');
  expect(f.button('send')?.hasAttribute('disabled')).toBe(false);
  expect(f.button('stopRound')).toBeDefined();
  expect(f.container.querySelector('[data-activity-bar] [data-testid="composer-stop"]')).toBeNull();
  expect(
    f.container.querySelectorAll('[data-slot="composer-host"] [data-testid="composer-stop"]'),
  ).toHaveLength(1);
  expect(f.button('stop')).toBeUndefined();
  let finish: (value: { ok: boolean; outcome: string }) => void = () => {};
  f.meetings.stop.mockImplementationOnce(
    () =>
      new Promise<{ ok: boolean; outcome: string }>((resolve) => {
        finish = resolve;
      }),
  );
  await act(async () => f.button('stopRound')?.click());
  // On its way: not sent again.
  expect(f.button('stopRound')?.hasAttribute('disabled')).toBe(true);
  await act(async () => f.button('stopRound')?.click());
  await act(async () => finish({ ok: true, outcome: 'updated' }));
  expect(f.meetings.stop).toHaveBeenCalledExactlyOnceWith('session_1', 'round_1');
  expect(f.meetings.send).not.toHaveBeenCalled();
  expect(f.box.value).toBe('One more thing');
});

describe('Stop that just took Send’s place', () => {
  afterEach(() => {
    vi.useRealTimers();
  });
  const stopPlace = (f: { container: HTMLElement }) =>
    f.container.querySelector<HTMLButtonElement>('[data-testid="composer-stop"]');

  for (const reduced of [false, true])
    it(`is not pressed by a press meant for Send for 0.6 s${reduced ? ', reduced motion' : ''}`, async () => {
      const f = await mount(view());
      if (reduced) {
        const media = window.matchMedia;
        vi.stubGlobal('matchMedia', (query: string) =>
          query.includes('prefers-reduced-motion')
            ? { matches: true, media: query, addEventListener() {}, removeEventListener() {} }
            : media(query),
        );
      }
      // Sent: the meeting now answers, so Send's place, with nothing written, is Stop.
      f.meetings.view.mockResolvedValue(
        view({ rounds: [{ ...firstRound(), active: true, answers: [answer('p1', 'running')] }] }),
      );
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      await f.type('Ship it today?');
      await act(async () => f.button('send')?.click());
      await act(async () => {});
      const place = must(stopPlace(f), 'Stop in Send’s place');
      // The second press of a double click, and presses a moment later: nothing stops.
      for (const wait of [0, 300, 150, 100]) {
        await act(async () => vi.advanceTimersByTime(wait));
        expect(stopPlace(f)?.disabled).toBe(true);
        await act(async () => stopPlace(f)?.click());
      }
      expect(f.meetings.stop).not.toHaveBeenCalled();
      // From 0.6 s on, Stop.
      await act(async () => vi.advanceTimersByTime(60));
      expect(place.isConnected && stopPlace(f)?.disabled).toBe(false);
      await act(async () => stopPlace(f)?.click());
      expect(f.meetings.stop).toHaveBeenCalledExactlyOnceWith('session_1', 'round_1');
    });

  it('while a stop is on its way, is not pressable', async () => {
    const f = await mount(
      view({ rounds: [{ ...firstRound(), active: true, answers: [answer('p1', 'running')] }] }),
    );
    let finish: (value: { ok: boolean; outcome: string }) => void = () => {};
    f.meetings.stop.mockImplementationOnce(
      () =>
        new Promise<{ ok: boolean; outcome: string }>((resolve) => {
          finish = resolve;
        }),
    );
    await act(async () => stopPlace(f)?.click());
    expect(stopPlace(f)?.disabled).toBe(true);
    await act(async () => finish({ ok: true, outcome: 'updated' }));
  });

  it('keeps Stop fixed while typing or clearing and returns focus to the message box', async () => {
    const answering = view({
      rounds: [{ ...firstRound(), active: true, answers: [answer('p1', 'running')] }],
    });
    const f = await mount(answering);
    // Pressed by keys: the browser keeps the focus on it until it leaves or is disabled.
    const place = must(stopPlace(f), 'Stop in Send’s place');
    place.focus();
    await act(async () => place.click());
    await act(async () => {});
    expect(document.activeElement).toBe(f.box);
    await f.type('One more thing');
    expect(stopPlace(f)).toBe(place);
    expect(f.button('send')).toBeDefined();
    await f.type('');
    expect(stopPlace(f)?.disabled).toBe(false);
    await f.type('Still editing');
    place.focus();
    await act(async () => place.click());
    await act(async () => {});
    expect(document.activeElement).toBe(f.box);
  });
});

it('renames the displayed meeting revision and pins the latest revision', async () => {
  const f = await mount(view({ revision: 12 }));
  const repository = services.current.repository as any;
  // A meeting has no completion criteria: its menus offer none.
  expect(registeredCommands().some((command) => command.id === 'session:criteria')).toBe(false);
  const pin = registeredCommands().find((command) => command.id === 'session:pin');
  expect(pin?.title).toBe('pin');
  await act(async () => pin?.run());
  expect(repository.getSession).toHaveBeenCalledWith('session_1');
  expect(repository.updateSession).toHaveBeenLastCalledWith('session_1', {
    pinned: true,
    expectedRevision: 12,
  });
  const rename = registeredCommands().find((command) => command.id === 'session:rename');
  expect(rename).toBeDefined();
  await act(async () => rename?.run());
  const title = must(
    document.body.querySelector<HTMLInputElement>('input[aria-label="sessionTitle"]'),
    'the rename field',
  );
  expect(title.value).toBe('Review');
  await fill(title, 'Release review');
  await act(async () => f.button('save')?.click());
  expect(repository.updateSession).toHaveBeenLastCalledWith('session_1', {
    title: 'Release review',
    expectedRevision: 3,
  });
  // A rejected revision is reported, not retried.
  repository.updateSession.mockResolvedValueOnce({ ok: false, message: 'changed elsewhere' });
  await act(async () => pin?.run());
  expect(repository.updateSession).toHaveBeenCalledTimes(3);
  expect(f.container.textContent).toContain('changed elsewhere');
});

it('uses the shared recovery explanation for recorded provider failures', async () => {
  const f = await mount(
    view({
      rounds: [
        {
          ...view().rounds[0]!,
          answers: [
            { ...answer('p2', 'failed'), detail: 'the model request failed: HTTP 401 (AUTH)' },
          ],
        },
      ],
    }),
  );
  expect(f.container.querySelector('[data-testid="provider-failure"]')?.textContent).toContain(
    'HTTP 401 (AUTH)',
  );
});

it('a chip pressed by the pointer gives the focus to the box; pressed by the keyboard, the chip keeps it', async () => {
  const f = await mount(view());
  const chip = must(f.recipientItem('Builder'), 'the Builder chip');
  await act(async () => {
    chip.focus();
    chip.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
  });
  expect(f.chosen()).toBe('Builder');
  expect(document.activeElement).toBe(f.box);
  await act(async () => {
    chip.focus();
    chip.click();
  });
  expect(f.chosen()).toBe('recipients.auto');
  expect(document.activeElement).toBe(chip);
});

it('a waiting message is edited for Auto or names, with the composer’s row of chips', async () => {
  const f = await mount(
    view({
      rounds: [{ ...firstRound(), active: true }],
      queued: { commandId: 'queued_1', mode: 'mock', text: 'First draft', mentions: ['p1'] },
      rebuttal: null,
    }),
  );
  await act(async () => f.button('editQueuedMessage')?.click());
  const editor = must(
    f.container
      .querySelector<HTMLTextAreaElement>('textarea[aria-label="queued"]')
      ?.closest('[data-slot="textarea-control"]')?.parentElement,
    'the waiting message editor',
  );
  expect(f.chosen(editor)).toBe('Architect');
  expect(f.recipientItem('recipients.auto', editor)).toBeDefined();
  // The list of who is in the meeting is the composer's, not the editor's.
  expect(editor.querySelector('button[aria-label="participants"]')).toBeNull();
});

it('a kept draft forgets recipients the meeting no longer has', async () => {
  const kept = (text: string, meetingMentions: string[]) => ({
    text,
    meetingMentions,
    references: [],
  });
  writeComposerDraft('session_1', kept('Still for Builder', ['gone', 'p2']));
  const f = await mount(view());
  expect(f.chosen()).toBe('Builder');
  await act(async () => f.button('send')?.click());
  expect(f.meetings.send.mock.calls.at(-1)?.[1]).toMatchObject({ mentions: ['p2'] });
  await f.hide();
  writeComposerDraft('session_2', kept('For no one left', ['gone']));
  const other = await mount(view({ sessionId: 'session_2' }));
  expect(other.box.value).toBe('For no one left');
  expect(other.chosen()).toContain('recipients.auto');
  await act(async () => other.button('send')?.click());
  expect(other.meetings.send.mock.calls.at(-1)?.[1]).not.toHaveProperty('mentions');
});

it('the box is described by its recipients, holds 20,000 characters, and opens no list', async () => {
  const f = await mount(view());
  const described = f.box.getAttribute('aria-describedby');
  expect(described).toBeTruthy();
  expect(document.getElementById(described ?? '')).toBe(f.recipients());
  expect(f.recipients()?.getAttribute('aria-label')).toBe('recipients.label');
  expect(f.box.maxLength).toBe(20000);
  // `/` and `@` are text here: typed in the focused box, they open no command or reference list.
  await act(async () => f.box.focus());
  for (const text of ['/', '/반론', '@', '@Bui']) {
    await f.type(text);
    expect(document.body.querySelector('[role="listbox"]')).toBeNull();
  }
});

it('Send waits for text; the recipients hold still while a send is in flight', async () => {
  const f = await mount(view());
  expect(f.button('send')?.hasAttribute('disabled')).toBe(true);
  await f.type('   ');
  expect(f.button('send')?.hasAttribute('disabled')).toBe(true);
  await f.type('Ready');
  expect(f.button('send')?.hasAttribute('disabled')).toBe(false);
  let finish!: (result: { ok: boolean; outcome: string }) => void;
  f.meetings.send.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await act(async () => f.button('send')?.click());
  const held = () =>
    ['recipients.auto', 'Architect', 'Builder', 'secretary'].every((label) => {
      const chip = f.recipientItem(label);
      return Boolean(
        chip?.hasAttribute('disabled') || chip?.getAttribute('aria-disabled') === 'true',
      );
    });
  expect(held()).toBe(true);
  await f.chooseRecipient('Builder');
  expect(f.chosen()).toBe('recipients.auto');
  await act(async () => finish({ ok: true, outcome: 'started' }));
  expect(held()).toBe(false);
});

it('the recipients row: Auto is pressed alone, and releasing the last name is Auto', async () => {
  const f = await mount(view());
  const pressed = (label: string) => f.recipientItem(label)?.getAttribute('aria-pressed');
  expect(pressed('recipients.auto')).toBe('true');
  // Auto pressed while it is pressed stays.
  await f.chooseRecipient('recipients.auto');
  expect(f.chosen()).toBe('recipients.auto');
  // A name pressed and released again leaves the meeting's pick, not an empty list.
  await f.chooseRecipient('Builder');
  expect(pressed('recipients.auto')).toBe('false');
  await f.chooseRecipient('Builder');
  expect(f.chosen()).toBe('recipients.auto');
  await f.type('Whoever fits');
  await act(async () => f.button('send')?.click());
  expect(f.meetings.send.mock.calls.at(-1)?.[1]).not.toHaveProperty('mentions');
});

it('a send follows the end of the conversation again, and Stop is offered only while someone answers', async () => {
  const f = await mount(view());
  const sent = () => Number(f.container.querySelector('[data-sent]')?.getAttribute('data-sent'));
  const before = sent();
  await f.type('Follow me');
  await act(async () => f.button('send')?.click());
  expect(sent()).toBe(before + 1);
  await act(async () => f.button('summarise')?.click());
  expect(sent()).toBe(before + 2);
  expect(f.button('stopRound')).toBeUndefined();
});

it('on a narrow tool line the tools keep one width whatever the meeting is doing', async () => {
  const idle = await mount(view(), {}, { compact: true });
  // Nobody answers: no Stop. The plan request is an icon with its name.
  expect(idle.button('stopRound')).toBeUndefined();
  const plan = must(idle.button('summarise'), 'the plan request');
  expect(plan.textContent?.trim()).toBe('');
  // The recipients are not on the tool line, so no choice of them moves its wrapping.
  expect(idle.container.querySelector('[data-slot="composer-target"]')).toBeNull();
  await idle.hide();
  const answering = await mount(
    view({ rounds: [{ ...firstRound(), active: true, answers: [answer('p1', 'running')] }] }),
    {},
    { compact: true },
  );
  // Stop takes Send's place, as a conversation's: nothing on the tool line changes width.
  const stop = must(answering.button('stopRound'), 'Stop');
  expect(stop.getAttribute('data-testid')).toBe('composer-stop');
  await act(async () => stop.click());
  expect(answering.meetings.stop).toHaveBeenCalledWith('session_1', 'round_1');
});

it('pressing chips leaves every chip’s own classes as they were, so the row holds still', async () => {
  const f = await mount(view());
  const sized = () =>
    [...must(f.recipients(), 'the row').querySelectorAll('button')].map((chip) => chip.className);
  const before = sized();
  for (const label of ['Builder', 'Architect', 'secretary', 'recipients.auto']) {
    await f.chooseRecipient(label);
    expect(sized(), label).toEqual(before);
  }
});

it('an earlier version’s waiting message stands in the conversation’s queue line, sent now only when idle', async () => {
  const waiting = {
    commandId: 'queued_1',
    mode: 'mock' as const,
    text: 'Left over',
    mentions: ['p2'],
  };
  const idle = await mount(view({ queued: waiting, rebuttal: null }));
  const card = must(idle.button('editQueuedMessage')?.closest('section'), 'the queue line');
  expect(card.getAttribute('aria-label')).toBe('queueHeading');
  expect(idle.container.querySelectorAll('[data-slot="queue-summary"]')).toHaveLength(1);
  expect(card.textContent).toContain('Left over');
  // Whom it is for, on its card; and no line of explanation under it.
  expect(card.textContent).toContain('to');
  expect(idle.container.textContent).not.toContain('queuedHint');
  expect(idle.container.textContent).not.toContain('queuedIdle');
  await act(async () =>
    [...idle.container.querySelectorAll('button')]
      .find((button) => button.textContent === 'sendQueued')
      ?.click(),
  );
  expect(idle.meetings.sendQueued).toHaveBeenCalledWith('session_1');
});

it('a blind round is one deck: sealed until all settle, then every answer side by side under one header', async () => {
  const blindRound = (answers: ReturnType<typeof answer>[]) =>
    view({ rounds: [{ ...firstRound(), blind: true, answers }] });
  const deck = () =>
    document.querySelector<HTMLElement>('[data-chat-item="round_1:blind"] [data-blind-deck]');
  await mount(blindRound([answer('p1', 'answered'), answer('p2', 'running')]));
  expect(document.querySelector('[data-chat-item="round_1:p1"]')).toBeNull();
  expect(document.querySelector('[data-chat-item="round_1:p2"]')).toBeNull();
  expect(timeline()?.textContent).not.toContain('p1 says yes');
  expect(deck()?.dataset.blindDeck).toBe('sealed');
  expect(deck()?.querySelector('h3')?.textContent).toBe('deck.sealed');
  expect(deck()?.querySelector('[data-blind-sealed="p1"]')?.textContent).toMatch(
    /Architect.*deck\.sealedAnswer$/,
  );
  expect(deck()?.querySelector('[data-blind-sealed="p2"]')?.textContent).toContain(
    'status.running',
  );
  for (const cleanup of cleanups.splice(0)) await cleanup();
  const f = await mount(blindRound([answer('p1', 'answered'), answer('p2', 'answered')]));
  expect(deck()?.dataset.blindDeck).toBe('revealed');
  expect(deck()?.dataset.columns).toBe('2');
  expect(
    [...(deck()?.querySelectorAll('article') ?? [])].map((item) => item.getAttribute('aria-label')),
  ).toEqual(['Architect', 'Builder']);
  expect(deck()?.textContent).toContain('p1 says yes');
  expect(deck()?.textContent).toContain('p2 says yes');
  // The round is marked blind once, in the deck's header, not on every answer.
  expect(deck()?.textContent?.split('deck.revealed')).toHaveLength(2);
  expect(deck()?.querySelector('article')?.textContent).not.toMatch(/blind/i);
  // How the answers are set out is the reader's choice, and is remembered.
  expect(deck()?.dataset.layout).toBe('columns');
  await act(async () => f.button('deck.stack')?.click());
  expect(deck()?.dataset.layout).toBe('stack');
  expect(f.button('deck.stack')?.getAttribute('aria-pressed')).toBe('true');
  await f.hide();
  await f.show();
  expect(deck()?.dataset.layout).toBe('stack');
});

it('an answer lists the files it read; paths open only from a linked folder', async () => {
  const reading = view({
    rounds: [
      {
        ...firstRound(),
        answers: [{ ...answer('p1', 'answered'), readFiles: ['src/a.ts', 'docs/b.md'] }],
      },
    ],
  });
  await mount(reading);
  const chip = document.querySelector<HTMLDetailsElement>('details[data-read-files]');
  expect(chip?.open).toBe(false);
  expect(chip?.querySelector('summary')?.textContent).toBe('readFiles');
  expect(chip?.textContent).toContain('src/a.ts');
  expect(chip?.querySelector('[data-read-path]')).toBeNull();
  for (const cleanup of cleanups.splice(0)) await cleanup();
  await mount(
    reading,
    {},
    {
      extra: {
        mode: 'server',
        workspaces: {
          binding: vi.fn(async () => ({ missing: false, isGit: true })),
          worktree: vi.fn(async () => null),
        },
      },
    },
  );
  const path = await vi.waitFor(() =>
    must(document.querySelector<HTMLElement>('[data-read-path="docs/b.md"]'), 'the path button'),
  );
  await act(async () => path.click());
  expect(document.querySelector('[data-testid="original-document"]')?.textContent).toBe(
    'docs/b.md',
  );
});

it('a running answer says which file it read last, in the shimmer that stops for reduced motion', async () => {
  liveAnswer.current = {
    projection: { toolCalls: { call_1: { name: 'read_file', readPath: 'src/main.ts' } } },
  };
  await mount(
    view({ rounds: [{ ...firstRound(), active: true, answers: [answer('p1', 'running')] }] }),
  );
  const line = document.querySelector('[data-reading]');
  expect(line?.textContent).toBe('reading');
  expect(line?.classList.contains('shimmer-text')).toBe(true);
});

it('pins words selected in an answer to the board', async () => {
  const f = await mount(view());
  const board = vi.fn(async () => ({ ok: true, outcome: 'updated' }));
  f.meetings.board = board;
  await f.hide();
  await f.show();
  const text = must(
    [...document.querySelectorAll('[data-chat-item="round_1:p1"] p')].find(
      (node) => node.textContent === 'p1 says yes',
    ),
    'the answer text',
  );
  const range = document.createRange();
  range.setStart(must(text.firstChild, 'the text node'), 3);
  range.setEnd(must(text.firstChild, 'the text node'), 11);
  window.getSelection()?.removeAllRanges();
  window.getSelection()?.addRange(range);
  await act(async () =>
    document
      .querySelector<HTMLElement>('[data-chat-item="round_1:p1"] [data-pin-passage]')
      ?.click(),
  );
  expect(board).toHaveBeenCalledWith(
    'session_1',
    expect.objectContaining({
      expectedRevision: 2,
      action: {
        kind: 'pin_passage',
        source: { roundId: 'round_1', participantId: 'p1' },
        text: 'says yes',
      },
    }),
  );
});

it('a link to a board card opens the whiteboard and focuses that card', async () => {
  search.current = { card: 'card_ship' };
  await mount(
    view({
      minutes: [minutesWithCandidate],
      board: {
        cards: [{ cardId: 'card_ship', kind: 'issue', text: 'Whether to ship', sourceRefs: [] }],
        alternativeGroups: [],
        challenges: [],
        cardDispositions: [],
        commands: [],
      },
    }),
  );
  expect(whiteboard()?.hidden).toBe(false);
  expect(document.activeElement?.getAttribute('data-board-card')).toBe('card_ship');
});

it('opts into verification for one collaborative question and resets on success', async () => {
  const f = await mount(view());
  const collaborate = must(f.button('collaborate'), 'collaboration toggle');
  await act(async () => collaborate.click());
  const verify = must(f.button('verifyAnswer'), 'verification toggle');
  expect(verify.getAttribute('aria-pressed')).toBe('false');
  await act(async () => verify.click());
  await f.type('Ship it?');
  await act(async () => f.button('send')?.click());
  expect(f.meetings.send.mock.calls[0]?.[1]).toMatchObject({ collaboration: 'verify' });
  expect(collaborate.getAttribute('aria-pressed')).toBe('false');
  expect(f.button('verifyAnswer')).toBeFalsy();
});

it('shows one conclusion and the three verification sections, not a transcript of repeated replies', async () => {
  const base = { ...firstRound(), collaboration: 'verify' as const, blind: true };
  const summary = {
    ...answer('secretary', 'answered'),
    text: 'Wait for tests.',
    verification: {
      evidence: [{ source: 'log.txt', quote: 'Build passed.' }],
      dissent: ['Ship today'],
      unverified: ['Test outcome'],
    },
  };
  await mount(
    view({
      rounds: [
        base,
        { ...base, roundId: 'r2', kind: 'review', basedOnRoundId: base.roundId, message: null },
        {
          ...base,
          participantIds: ['secretary'],
          roundId: 'r3',
          kind: 'synthesis',
          basedOnRoundId: base.roundId,
          message: null,
          answers: [summary],
        },
      ],
    }),
  );
  const content = timeline()?.textContent;
  for (const text of ['Wait for tests.', 'log.txt', 'Build passed.', 'Ship today', 'Test outcome'])
    expect(content).toContain(text);
  expect(content).not.toContain('p1 says yes');
  expect(content).toContain('partialReview');
});

function collaborationView(complete: boolean) {
  const startedAt = '2026-10-15T00:00:00.000Z';
  const endedAt = '2026-10-15T00:00:07.600Z';
  const base = {
    ...firstRound(),
    mode: 'mock' as const,
    collaboration: 'verify' as const,
    blind: true,
    answers: [
      {
        ...answer('p1', 'answered'),
        text: '### Delivery\n\nThe **deadline** is unknown.\n\n| Stage | Time |\n| --- | --- |\n| Review | 2 days |',
        startedAt,
        endedAt,
      },
      { ...answer('p2', 'answered'), text: 'Six seats remain.', startedAt, endedAt },
    ],
  };
  const source = { roundId: base.roundId, participantId: 'p1', quote: '**deadline** is unknown' };
  const review = {
    ...base,
    roundId: 'review',
    kind: 'review' as const,
    message: null,
    basedOnRoundId: base.roundId,
    active: !complete,
    answers: [
      {
        ...answer('p1', 'answered'),
        text: complete ? '변경 없음' : 'Private until all are done',
        startedAt,
        endedAt,
      },
      {
        ...answer('p2', complete ? 'answered' : 'running'),
        startedAt,
        text: complete ? 'NO_CHANGE' : null,
      },
    ],
  };
  const result = {
    ...answer('secretary', 'answered'),
    text: 'Latest conclusion',
    verification: {
      evidence: [],
      dissent: [
        {
          issue: '**Open?**',
          positions: [
            { stance: 'Check *first*', sources: [source] },
            {
              stance: 'Enough space',
              sources: [{ roundId: base.roundId, participantId: 'p2', quote: 'Six seats' }],
            },
          ],
        },
      ],
      unverified: [{ text: 'Application **deadline**', sources: [source] }],
      incomplete: true as const,
    },
  };
  return view({
    rounds: [
      base,
      review,
      {
        ...base,
        roundId: 'result',
        kind: 'synthesis',
        participantIds: ['secretary'],
        message: null,
        basedOnRoundId: base.roundId,
        active: !complete,
        answers: complete
          ? [result]
          : [{ ...answer('secretary', 'running'), runId: null, status: 'waiting' }],
      },
    ],
  });
}

it('opens a cited passage in the public answer and keeps the other position and caveats', async () => {
  const f = await mount(collaborationView(true));
  const text = timeline()?.textContent;
  for (const line of [
    'Latest conclusion',
    'Open?',
    'Check first',
    'Enough space',
    'Application deadline',
    'unmatchedSources',
  ])
    expect(text).toContain(line);
  expect(text).not.toContain('The **deadline**');
  expect(
    [...document.querySelectorAll('dd strong, dd em')].map((item) => item.textContent),
  ).toEqual(['Open?', 'first', 'deadline']);
  const citation = must(
    [...document.querySelectorAll<HTMLButtonElement>('dd button')].find((button) =>
      button.textContent?.includes('Architect'),
    ),
    'source of the first position',
  );
  await act(async () => citation.click());
  const dialog = must(document.querySelector('[role=dialog]'), 'source reader');
  expect(f.button('oneReader')?.getAttribute('aria-pressed')).toBe('true');
  expect(dialog.querySelectorAll('article')).toHaveLength(1);
  expect(dialog.querySelector('h3')?.textContent).toBe('Architect');
  expect(dialog.querySelector('.typeset h3')?.textContent).toBe('Delivery');
  expect(dialog.querySelector('table')?.textContent).toContain('2 days');
  expect(dialog.querySelector('strong mark')?.textContent).toBe('deadline');
  expect([...dialog.querySelectorAll('mark')].map((item) => item.textContent).join('')).toBe(
    'deadline is unknown',
  );
  expect(dialog.textContent).not.toContain('**deadline**');
  const raw = must(f.button('rawSource'), 'show exact markdown');
  await act(async () => raw.click());
  expect(dialog.querySelector('mark')?.textContent).toBe('**deadline** is unknown');
  expect(dialog.textContent).toContain('The **deadline** is unknown.');
  await act(async () => must(f.button('formattedSource'), 'return to formatted view').click());
  expect(dialog.querySelector('[data-pin-passage]')).toBeNull();
  const review = must(
    [...dialog.querySelectorAll<HTMLButtonElement>('[role=tab]')].find((button) =>
      button.textContent?.includes('reviewLabel'),
    ),
    'review tab',
  );
  await act(async () => review.click());
  expect(dialog.textContent?.match(/noAddition/g)).toHaveLength(1);
  await act(async () => must(f.button('allReaders'), 'read together').click());
  expect(dialog.textContent?.match(/noAddition/g)).toHaveLength(2);
  expect(dialog.textContent).not.toContain('NO_CHANGE');
  const jump = must(
    dialog.querySelector<HTMLButtonElement>('button[aria-label="readAnalysisBy"]'),
    'read the original analysis',
  );
  await act(async () => jump.click());
  await vi.waitFor(() => expect(document.activeElement?.textContent).toBe('Architect'));
  expect(dialog.textContent).toContain('The deadline is unknown.');
});

it('keeps live profile IDs in a recorded collaboration when the current host simulates', async () => {
  const session = collaborationView(true);
  for (const round of session.rounds) round.mode = 'live';
  const f = await mount(session);
  await act(async () => must(f.button('openSources'), 'read the original answers').click());
  const articles = document.querySelector('[role="dialog"] [role="tabpanel"]:not([hidden])');
  expect(articles?.textContent).toContain('model-a');
  expect(articles?.textContent).toContain('model-b');
  expect(articles?.textContent).not.toContain('simulationVariant');
});

it('pairs each participant’s analysis and review across ordering and model reuse, keeping the selected reader', async () => {
  const session = collaborationView(true);
  session.config = {
    ...session.config,
    participants: session.config.participants.map((p) => ({ ...p, modelProfile: 'model-a' })),
  };
  session.rounds[1]!.answers.reverse();
  session.rounds[1]!.answers[0]!.text = 'The limit is lower.';
  const f = await mount(session);
  const click = async (name: string) => act(async () => must(f.button(name), name).click());
  await click('openSources');
  const dialog = must(document.querySelector('[role=dialog]'), 'reader');
  const articles = () =>
    [...dialog.querySelectorAll('[role="tabpanel"]:not([hidden]) article')].map(
      (article) => article.textContent,
    );
  const stage = async (label: string) => {
    const tab = must(
      [...dialog.querySelectorAll<HTMLButtonElement>('[role=tab]')].find((b) =>
        b.textContent?.includes(label),
      ),
      label,
    );
    await vi.waitFor(async () => {
      await act(async () => tab.click());
      expect(tab.getAttribute('aria-selected')).toBe('true');
    });
  };
  expect(articles()).toHaveLength(2);
  expect(articles().every((text) => text?.includes('simulationVariantA'))).toBe(true);
  await stage('compareStages');
  await vi.waitFor(() => expect(articles()[0]).toContain('noAddition'));
  expect(articles()[0]).toContain('The deadline is unknown.');
  expect(articles()[1]).toContain('Six seats remain.');
  expect(articles()[1]).toContain('The limit is lower.');
  await click('oneReader');
  await click('Builder · simulationVariantA');
  await click('stackSources');
  expect(articles()).toHaveLength(1);
  expect(articles()[0]).toContain('The limit is lower.');
  expect(articles()[0]).toContain('Six seats remain.');
  await stage('reviewLabel');
  expect(articles()[0]).not.toContain('Six seats remain.');
  expect(articles()[0]).toContain('The limit is lower.');
  await click('allReaders');
  expect(articles()).toHaveLength(2);
  await click('oneReader');
  expect(articles()[0]).toContain('The limit is lower.');
});

it('reads only the finished stage while waiting and stays open when the result arrives', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const f = await mount(collaborationView(false));
  const bar = must(f.container.querySelector('[data-activity-bar]'), 'activity bar');
  expect(bar.textContent).toContain('reviewStage');
  expect(bar.textContent).toContain('stageProgress');
  expect(bar.textContent).toContain('readAnalysis');
  await act(async () => bar.querySelector<HTMLButtonElement>('[data-activity-toggle]')?.click());
  expect(bar.textContent).toContain('0:07');
  expect(bar.textContent).not.toContain('readAnalysis');
  expect(bar.textContent).toContain('reviewLabel');
  expect(bar.querySelector('[data-activity-role="review/p2"]')?.textContent).toContain(
    'simulationVariantB',
  );
  const openers = bar.querySelectorAll<HTMLButtonElement>('[data-activity-role] button');
  expect(openers).toHaveLength(1);
  await act(async () => openers[0]!.click());
  const dialog = must(document.querySelector('[role=dialog]'), 'intermediate reader');
  expect(dialog.textContent).toContain('draftWarning');
  expect(dialog.textContent).not.toContain('compareStages');
  expect(dialog.textContent).toContain('Six seats remain');
  expect(document.body.textContent).not.toContain('Private until all are done');
  f.meetings.view.mockResolvedValueOnce(collaborationView(true));
  await act(async () => vi.advanceTimersByTimeAsync(1050));
  expect(dialog.isConnected).toBe(true);
  expect(dialog.textContent).toContain('goToConclusion');
  expect(dialog.textContent).toContain('Six seats remain');
  await act(async () => must(f.button('goToConclusion'), 'jump to conclusion').click());
  await vi.waitFor(() =>
    expect(document.activeElement?.getAttribute('data-team-result')).toBe('result'),
  );
  expect(chatRows.placed).toContain('result:result');
});

it('says in the conversation whom a collaboration waits for, without what anyone has written', async () => {
  const current = collaborationView(false);
  current.rounds[1]!.answers[1]!.startedAt = new Date(Date.now() - 57_000).toISOString();
  await mount(current);
  const rows = () =>
    [...(timeline()?.querySelectorAll('[data-chat-item]') ?? [])].map((row) =>
      row.getAttribute('data-chat-item'),
    );
  expect(rows()).toEqual(['round_1:message', 'round_1:waiting']);
  const people = [...(timeline()?.querySelectorAll('[data-waiting-for]') ?? [])];
  expect(people.map((row) => row.getAttribute('data-waiting-for'))).toEqual(['p1', 'p2']);
  expect(people[0]?.textContent).toMatch(/Architectstatus\.answered$/);
  expect(people[1]?.textContent).toMatch(/Builderreviewing0:5[78]$/);
  expect(timeline()?.textContent).not.toContain('Private until all are done');
  for (const cleanup of cleanups.splice(0)) await cleanup();
  await mount(collaborationView(true));
  expect(rows()).toEqual(['round_1:message', 'result:result']);
});

it('shows one budget notice with the finished analysis, excluding an unstarted review', async () => {
  const session = collaborationView(false);
  for (const round of session.rounds.slice(1)) {
    round.active = false;
    round.answers = round.answers.map((a) => ({
      ...a,
      text: null,
      status: 'stopped',
      runId: null,
    }));
  }
  session.rounds[1]!.budgetLimit = { kind: 'total', limit: 2 };
  const f = await mount(session);
  expect(timeline()?.textContent).toContain('callLimit');
  expect(timeline()?.textContent).not.toContain('incomplete');
  expect(
    timeline()?.querySelector('[data-chat-item="review:budget-limit"]')?.textContent,
  ).toContain('openSources');
  await act(async () => must(f.button('openSources'), 'completed analysis').click());
  const reader = must(document.querySelector('[role=dialog]'), 'reader');
  expect(reader.textContent).toContain('Six seats remain.');
  expect(reader.textContent).not.toContain('reviewLabel');
});

it('keeps a separate stop and readable analysis for each queued collaboration', async () => {
  const stopped = (root: string, at: string) =>
    collaborationView(false).rounds.map((round, index) => ({
      ...round,
      roundId: index ? `${root}-${round.kind}` : root,
      basedOnRoundId: index ? root : null,
      createdAt: '2026-10-15T00:00:00Z',
      stoppedAt: index ? at : null,
      active: false,
      answers: index
        ? round.answers.map((reply) => ({ ...reply, status: 'stopped' as const, text: null }))
        : round.answers,
    }));
  await mount(
    view({
      rounds: [
        ...stopped('first', '2026-10-15T00:00:12Z'),
        ...stopped('second', '2026-10-15T00:00:25Z'),
      ],
    }),
  );
  const text = timeline()?.textContent;
  expect(text?.match(/heldAnswer/g)).toHaveLength(2);
  expect(text?.match(/openSources/g)).toHaveLength(2);
});

it('targets the collaboration shown on the bar when an earlier ordinary reply is still running', async () => {
  const current = collaborationView(false);
  const analysis = current.rounds[0]!;
  analysis.active = true;
  analysis.answers = [answer('p1', 'running'), answer('p2', 'running')];
  current.rounds[1]!.answers = analysis.answers.map((a) => ({
    ...a,
    status: 'waiting',
    runId: null,
  }));
  current.rounds.unshift({
    ...firstRound(),
    roundId: 'ordinary',
    active: true,
    answers: [{ ...answer('p1', 'running'), runId: 'other' }],
  });
  current.rounds.push({
    ...firstRound(),
    roundId: 'later',
    message: 'Later message',
    active: true,
    answers: [{ ...answer('p2', 'running'), status: 'waiting', runId: null }],
  });
  const f = await mount(current);
  expect(f.container.querySelector('[data-activity-bar]')?.textContent).toContain('analysisStage');
  expect(timeline()?.textContent).toContain('afterCollaboration');
  await act(async () => must(f.button('stopRound'), 'Stop').click());
  expect(f.meetings.stop).toHaveBeenCalledExactlyOnceWith('session_1', analysis.roundId);
});

it('keeps a follow-up visible and explains that it waits for this collaboration', async () => {
  const current = collaborationView(false);
  current.rounds.push({
    ...firstRound(),
    roundId: 'later',
    message: 'Later message',
    active: true,
    answers: [{ ...answer('p2', 'running'), status: 'waiting', runId: null }],
  });
  await mount(current);
  expect(timeline()?.textContent).toContain('Later message');
  expect(
    timeline()?.querySelector('[data-chat-item="later:message"] [data-chat-part="meta"]')
      ?.textContent,
  ).toContain('afterCollaboration');
});

it('a blind round goes to every participant: the chips lock, saying why, and the send is marked blind', async () => {
  const f = await mount(view());
  await f.chooseRecipient('Builder');
  const toggle = must(f.button('blindRound'), 'the blind round toggle');
  expect(toggle.getAttribute('aria-pressed')).toBe('false');
  await act(async () => toggle.click());
  expect(toggle.getAttribute('aria-pressed')).toBe('true');
  expect(f.chosen()).toBe('Architect, Builder');
  for (const chip of f.recipients()?.querySelectorAll('button[data-recipient]') ?? [])
    expect((chip as HTMLButtonElement).disabled).toBe(true);
  expect(f.recipients()?.getAttribute('aria-label')).toContain('blindLocked');
  await f.type('Each of you, alone: ship it?');
  await act(async () => f.button('send')?.click());
  const request = f.meetings.send.mock.calls[0]?.[1];
  expect(request).toMatchObject({ kind: 'message', blind: true });
  expect(request).not.toHaveProperty('mentions');
});

it('while a blind round runs, the bar counts the answers and the live region speaks only its start', async () => {
  const f = await mount(
    view({
      rounds: [
        {
          ...firstRound(),
          blind: true,
          active: true,
          answers: [answer('p1', 'answered'), answer('p2', 'running')],
        },
      ],
    }),
  );
  const bar = must(f.container.querySelector<HTMLElement>('[data-testid="activity-bar"]'), 'bar');
  expect(bar.dataset.line).toBe('blind');
  expect(bar.textContent).toContain('blindProgress');
  expect(bar.querySelector('[role="status"].sr-only')?.textContent).toBe('blindStarted');
  expect(f.button('summarise')?.hasAttribute('disabled')).toBe(true);
});

describe('a meeting with one participant', () => {
  const solo = (round: Partial<ReturnType<typeof firstRound>> = {}) => {
    const { config } = view();
    return view({
      config: { ...config, participants: config.participants.slice(0, 1) },
      rounds: [
        {
          ...firstRound(),
          message: 'Is a retry safe here?',
          participantIds: ['p1'],
          answers: [answer('p1', 'answered', 'Yes, retry once.')],
          ...round,
        },
      ],
    });
  };
  const widen = () =>
    act(async () => document.querySelector<HTMLElement>('button[aria-label="widen"]')?.click());
  async function asked() {
    const requests: NewMeetingRequest[] = [];
    const hear = (event: Event) =>
      void requests.push((event as CustomEvent<NewMeetingRequest>).detail);
    window.addEventListener(NEW_MEETING, hear);
    cleanups.push(async () => window.removeEventListener(NEW_MEETING, hear));
    await widen();
    return requests;
  }

  it('shows whom it goes to without Auto, and offers nothing that needs several people', async () => {
    const f = await mount(solo());
    const name = solo().config.participants[0]?.name;
    expect(f.recipientItem('recipients.auto')).toBeUndefined();
    expect(f.chosen()).toBe(name);
    expect(f.button('collaborate')).toBeUndefined();
    expect(f.button('blindRound')).toBeUndefined();
    await f.type('And twice?');
    await f.press({});
    expect(f.meetings.send.mock.calls[0]?.[1]).not.toHaveProperty('mentions');
    await f.type('Sum it up');
    await f.chooseRecipient('secretary');
    expect(f.chosen()).toBe('secretary');
    await f.press({});
    expect(f.meetings.send.mock.calls[1]?.[1]).toMatchObject({ mentions: ['secretary'] });
  });

  it('carries the question, its files and the answer to a new meeting with the same person', async () => {
    const file = createTextAttachment('notes.txt', 'text/plain', 'Orders');
    await mount(solo({ attachments: [file] }), { projectId: 'project_1' });
    const [request] = await asked();
    expect(request).toMatchObject({
      projectId: 'project_1',
      seed: {
        participants: solo().config.participants,
        secretary: solo().config.secretary,
        draft: { text: 'Is a retry safe here?' },
      },
    });
    expect(request?.seed?.draft?.attachments).toMatchObject([
      file,
      {
        text: 'Yes, retry once.',
        provenance: { kind: 'meeting_answer', roundId: 'round_1', participantId: 'p1' },
      },
    ]);
  });

  it('says why and opens nothing when the files leave no room for the answer', async () => {
    const files = [1, 2, 3, 4, 5].map((n) =>
      createTextAttachment(`${n}.txt`, 'text/plain', `file ${n}`),
    );
    await mount(solo({ attachments: files }));
    expect(await asked()).toEqual([]);
    expect(document.querySelector('[data-meeting-answer]')?.textContent).toContain('widenTooLarge');
  });

  it('is not offered once several people are in the meeting', async () => {
    await mount(view());
    expect(document.querySelector('button[aria-label="widen"]')).toBeNull();
  });
});

describe('the outline of a meeting', () => {
  const listed = () => document.querySelector<HTMLElement>('[data-testid="conversation-outline"]');
  const open = () =>
    act(async () => {
      registeredCommands()
        .find((command) => command.id === 'search:outline')
        ?.run();
    });
  const entries = () =>
    [...(listed()?.querySelectorAll('[data-outline-item]') ?? [])].map((row) =>
      row.getAttribute('data-outline-item'),
    );
  const choose = async (id: string) => {
    await open();
    await act(async () =>
      listed()
        ?.querySelector<HTMLElement>(`[data-outline-item="${CSS.escape(id)}"]`)
        ?.click(),
    );
  };
  const receipt = {
    commandId: 'handoff_1',
    sourceSessionId: 'session_1',
    decisionVersionId: 'v1',
    targetSessionId: 'work',
    targetTitle: 'Release work',
    execution: { choice: { modelProfile: 'model-a' } },
    state: 'started',
    detail: null,
    runId: null,
    result: null,
  };
  const disputed = () => {
    const base = releaseDay();
    return releaseDay({
      board: {
        ...base.board,
        cards: [
          ...(base.board?.cards ?? []),
          ...boardOf([
            {
              cardId: 'd_said',
              kind: 'dissent',
              title: 'Too soon',
              text: 'Friday is too soon',
              sourceRefs: [{ roundId: 'round_1', participantId: 'p1' }],
            },
            { cardId: 'd_board', kind: 'dissent', title: 'Too soon', text: 'Nobody is on call' },
          ]).cards,
        ],
      } as NonNullable<MeetingView['board']>,
    });
  };
  const handoffs = (list: () => Promise<unknown>) => ({ extra: { meetingHandoffs: { list } } });

  it('lists each kind once, narrows to one, and goes to the answer that raised a dissent', async () => {
    const list = vi.fn(async () => ({ handoffs: [receipt] }));
    const f = await mount(disputed(), {}, handoffs(list));
    expect(list).not.toHaveBeenCalled();
    await open();
    expect(list).toHaveBeenCalledOnce();
    expect(entries()).toEqual([
      'round_1:message',
      'dissent:d_said',
      'dissent:d_board',
      'handoff:session_1:handoff_1',
    ]);
    const kind = (name: string) => listed()?.querySelector<HTMLElement>(`[data-kind="${name}"]`);
    expect(kind('dissent')?.textContent).toBe('kind.dissent2');
    // An open decision is not a decision made.
    expect(kind('decision')).toBeNull();
    await act(async () => kind('dissent')?.click());
    expect(entries()).toEqual(['dissent:d_said', 'dissent:d_board']);
    await choose('dissent:d_said');
    expect(chatRows.placed).toEqual(['round_1:p1']);
    expect(whiteboard()).toBeNull();
    expect(f.meetings.send).not.toHaveBeenCalled();
  });

  it('goes to the very card on the whiteboard and comes back to the place left', async () => {
    const f = await mount(disputed());
    expect(stage()?.dataset.rail).toBe('open');
    await choose('dissent:d_board');
    await vi.waitFor(() =>
      expect(document.activeElement?.getAttribute('data-board-card')).toBe('d_board'),
    );
    expect(whiteboard()?.hidden).toBe(false);
    expect(registeredCommands().some((command) => command.id === 'search:outline')).toBe(false);
    await act(async () => f.button('back')?.click());
    expect(whiteboard()?.hidden).toBe(true);
    await vi.waitFor(() => expect(document.activeElement).toBe(timeline()));
    expect(stage()?.dataset.rail).toBe('open');
    expect(chatRows.placed).toEqual([]);
    // Opened by the view switch, the whiteboard has no place to go back to.
    await act(async () => f.button('views.board')?.click());
    expect(f.button('back')).toBeUndefined();
  });

  it('focuses the record of a handoff without opening or starting its work', async () => {
    const list = vi.fn(async () => ({ handoffs: [receipt] }));
    await mount(disputed(), {}, handoffs(list));
    await choose('handoff:session_1:handoff_1');
    await vi.waitFor(() =>
      expect(document.activeElement?.getAttribute('data-handoff')).toBe('handoff_1'),
    );
  });

  it('keeps the other kinds when the handoffs cannot be read, and reads only them again', async () => {
    const list = vi.fn<() => Promise<unknown>>().mockRejectedValueOnce(new Error('offline'));
    list.mockResolvedValue({ handoffs: [receipt] });
    const f = await mount(disputed(), {}, handoffs(list));
    const views = f.meetings.view.mock.calls.length;
    await open();
    expect(entries()).toEqual(['round_1:message', 'dissent:d_said', 'dissent:d_board']);
    expect(listed()?.textContent).toContain('handoffsFailed');
    await act(async () => f.button('retry')?.click());
    expect(entries()).toContain('handoff:session_1:handoff_1');
    expect(listed()?.textContent).not.toContain('handoffsFailed');
    expect(f.meetings.view.mock.calls.length).toBe(views);
  });

  it('gives way to the core decisions, which open the same list', async () => {
    const f = await mount(disputed());
    expect(stage()?.dataset.rail).toBe('open');
    expect(document.querySelector('[data-testid="outline-rail"]')).toBeNull();
    await act(async () =>
      document.querySelector<HTMLElement>('[data-anchor-widget] [data-anchor-outline]')?.click(),
    );
    expect(entries()).toContain('dissent:d_said');
    expect(f.meetings.send).not.toHaveBeenCalled();
  });
});
