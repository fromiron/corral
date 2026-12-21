// @vitest-environment jsdom
import type { PortCandidate, TerminalView } from '@corral/contracts';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { type LivePreviews, LivePreviewsContext } from '../livePreviews.tsx';
import type { TerminalStore } from './store.ts';
import { TerminalScreen } from './TerminalScreen.tsx';

// A terminal tab's screen (workbench.md 사용자 터미널): one terminal, no head row; its state is the
// tab's to say, ending it is closing the tab, and the rest is in the ⋯ menu before the screen.

vi.mock('./TerminalView.tsx', () => ({
  TerminalView: ({ onExit }: { onExit?: () => void }) => (
    <section data-testid="terminal-leaf" data-terminal-screen="">
      <textarea aria-label="terminal input" />
      <button type="button" onClick={onExit}>
        Leave terminal
      </button>
    </section>
  ),
}));

const T = messages.Terminals;
const target = {
  hostId: 'local',
  projectId: 'project',
  bindingId: 'binding',
  sessionId: 'session',
  copyGeneration: 1,
};
const view = (over: Partial<TerminalView> = {}): TerminalView => ({
  terminalId: 'terminal',
  target,
  generation: 'generation',
  shellId: 'bash',
  state: 'running',
  initialCols: 80,
  initialRows: 24,
  cols: 80,
  rows: 24,
  lastSequence: 2,
  replayAvailable: true,
  controllerGeneration: 1,
  controller: null,
  exitCode: null,
  error: null,
  foreground: 'idle',
  ...over,
});
type Entry = ReturnType<TerminalStore['getState']>['terminals'][string];

function fakeStore(terminal: TerminalView, entry: Partial<Entry> = {}) {
  const state = {
    sessions: {
      session: {
        list: {
          target,
          available: true,
          reason: null,
          shells: [{ id: 'bash', label: 'Bash' }],
          terminals: [terminal],
        },
        loading: false,
        error: null,
        pendingCreate: null,
        canRetryCreate: false,
      },
    },
    terminals: {
      terminal: {
        terminal,
        connection: 'connected',
        controlling: false,
        inputUnknown: false,
        inputOverflow: false,
        rateLimited: false,
        error: null,
        busy: false,
        appliedSequence: 0,
        hasSelection: false,
        ...entry,
      },
    },
  } as unknown as ReturnType<TerminalStore['getState']>;
  return {
    getState: () => state,
    getInitialState: () => state,
    subscribe: () => () => {},
    refresh: vi.fn(async () => {}),
    claim: vi.fn(async () => {}),
    release: vi.fn(async () => {}),
    reconnect: vi.fn(async () => {}),
    checkInput: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
    captureSelection: vi.fn(async () => null),
  } as unknown as TerminalStore & Record<string, ReturnType<typeof vi.fn>>;
}

const cleanups: (() => Promise<void>)[] = [];
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  Element.prototype.getAnimations ??= () => [];
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.unstubAllGlobals();
});

async function mount(
  store: TerminalStore,
  props: Partial<Parameters<typeof TerminalScreen>[0]> = {},
  previews: LivePreviews | null = null,
) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <LivePreviewsContext.Provider value={previews}>
          <TerminalScreen
            store={store}
            sessionId="session"
            terminalId="terminal"
            move={{ to: 'dock', onMove: vi.fn() }}
            onExitToTab={vi.fn()}
            {...props}
          />
        </LivePreviewsContext.Provider>
      </IntlProvider>,
    ),
  );
  return container;
}
const press = async (element: Element | null | undefined) => {
  expect(element).toBeTruthy();
  await act(async () => (element as HTMLElement).click());
};
const more = (container: HTMLElement) =>
  container.querySelector<HTMLElement>(`button[aria-label="${T.actions}"]`);
const rows = () =>
  [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].map((row) => row.textContent);
const row = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) =>
    item.textContent?.startsWith(name),
  );

it('has no head row: the ⋯ button comes first, then the screen, and there is no stop or state line', async () => {
  const container = await mount(fakeStore(view(), { controlling: true }));
  const focusable = [...container.querySelectorAll<HTMLElement>('button, textarea')];
  expect(focusable[0]).toBe(more(container));
  expect(focusable[1]?.getAttribute('aria-label')).toBe('terminal input');
  expect(container.textContent).not.toContain(T.stop);
  expect(container.textContent).not.toContain(T.state.running);
  expect(container.querySelector('[role="combobox"]')).toBeNull();
});

it('⋯ holds input control, attach selection, refresh and the move, named for where the tab goes', async () => {
  const store = fakeStore(view(), { hasSelection: true });
  const onMove = vi.fn();
  const container = await mount(store, { move: { to: 'panel', onMove }, onAttach: vi.fn() });
  await press(more(container));
  const expected = [T.claim, T.attachSelection, T.refresh, messages.Terminals.moveToPanel];
  expect(rows()).toHaveLength(expected.length);
  rows().forEach((text, index) => {
    expect(text).toContain(expected[index]);
  });
  await press(row(T.claim));
  expect(store.claim).toHaveBeenCalledWith('terminal', false);
  await press(more(container));
  await press(row(messages.Terminals.moveToPanel));
  expect(onMove).toHaveBeenCalledTimes(1);
});

it('offers take over in ⋯ when another view holds input, as one line with no explanation under it', async () => {
  const store = fakeStore(
    view({ controller: { attachmentId: 'another', generation: 1, acceptedSequence: 0 } }),
  );
  const container = await mount(store, { move: { to: 'panel', onMove: vi.fn() } });
  await press(more(container));
  // A row's second line is only an unavailable row's reason.
  expect(row(T.takeover)).not.toBeNull();
  expect(row(T.takeover)?.querySelector('[data-slot="menu-item-description"]')).toBeNull();
  expect(row(T.takeover)?.hasAttribute('aria-describedby')).toBe(false);
});

it('says “Read only” beside ⋯ while this view does not hold input, and pressing it takes input', async () => {
  const free = fakeStore(view());
  const container = await mount(free);
  const mark = () => container.querySelector<HTMLElement>('[data-terminal-read-only]');
  expect(mark()?.textContent).toBe(T.readOnlyMark);
  const focusable = [...container.querySelectorAll<HTMLElement>('button, textarea')];
  expect(focusable.slice(0, 2)).toEqual([mark(), more(container)]);
  await press(mark());
  expect(free.claim).toHaveBeenCalledWith('terminal', false);
  const held = fakeStore(
    view({ controller: { attachmentId: 'another', generation: 1, acceptedSequence: 0 } }),
  );
  const other = await mount(held);
  await press(other.querySelector('[data-terminal-read-only]'));
  expect(held.claim).toHaveBeenCalledWith('terminal', true);
  const own = await mount(fakeStore(view(), { controlling: true }));
  expect(own.querySelector('[data-terminal-read-only]')).toBeNull();
});

it('names the move to the bottom dock in the panel', async () => {
  const container = await mount(fakeStore(view()), { move: { to: 'dock', onMove: vi.fn() } });
  await press(more(container));
  expect(rows().some((text) => text?.includes(messages.Terminals.moveToDock))).toBe(true);
});

it('shows "연결이 끊겼습니다 · 다시 연결" only while the output connection is lost, never while detached', async () => {
  const lost = fakeStore(view(), { connection: 'disconnected' });
  const container = await mount(lost);
  const notice = container.querySelector('[data-terminal-disconnected]');
  expect(notice?.textContent).toContain(T.disconnected);
  await press(notice?.querySelector('button'));
  expect(lost.reconnect).toHaveBeenCalledWith('terminal');
  const detached = await mount(fakeStore(view(), { connection: 'idle' }));
  expect(detached.querySelector('[data-terminal-disconnected]')).toBeNull();
  expect(detached.textContent).not.toContain(T.reconnect);
});

it('an ended terminal says it ended and its exit code; a stopped one says so without the code', async () => {
  const ended = await mount(fakeStore(view({ state: 'exited', exitCode: 2 })));
  expect(ended.textContent).toContain(`${T.state.exited} · ${T.exitCode.replace('{code}', '2')}`);
  const stopped = await mount(fakeStore(view({ state: 'exited', exitCode: 0, stopped: true })));
  expect(stopped.textContent).toContain(T.stopped);
  expect(stopped.textContent).not.toContain(T.exitCode.replace('{code}', '0'));
});

it("Shift+Escape in the terminal goes to the terminal's tab", async () => {
  const onExitToTab = vi.fn();
  const container = await mount(fakeStore(view()), { onExitToTab });
  await press(
    [...container.querySelectorAll('button')].find((b) => b.textContent === 'Leave terminal'),
  );
  expect(onExitToTab).toHaveBeenCalledTimes(1);
});

it('keeps the recovery an unconfirmed end needs, told as closing the tab, with no stop button', async () => {
  const container = await mount(
    fakeStore(
      view({ state: 'uncertain', diagnostic: { phase: 'recovery', code: 'cleanup_unconfirmed' } }),
    ),
  );
  expect(container.textContent).toContain(T.diagnosticReason.cleanup_unconfirmed);
  expect(container.textContent).toContain(T.diagnosticCheck);
  expect(container.textContent).not.toContain(T.recheckTermination);
});

it.each([true, false])(
  'only claims a reservation on an exclusive host (diagnostic %s)',
  async (diagnostic) => {
    const terminal = view({
      state: 'uncertain',
      ...(diagnostic
        ? { diagnostic: { phase: 'recovery', code: 'cleanup_unconfirmed' } as const }
        : {}),
    });
    const shared = await mount(fakeStore(terminal), { sharedDevelopment: true });
    const exclusive = await mount(fakeStore(terminal), { sharedDevelopment: false });
    const alert = (screen: HTMLElement) => screen.querySelector('[role="alert"]')?.textContent;
    expect(alert(shared)).toContain(messages.RuntimeRecovery.manualVerification);
    expect(alert(shared)).toMatch(/clos(e|ing) the tab/i);
    expect(alert(shared)).not.toMatch(/worktree/i);
    expect(alert(exclusive)).toMatch(/worktree/i);
  },
);

it('keeps the lost-input recovery and its two actions', async () => {
  const store = fakeStore(view(), { inputUnknown: true });
  const container = await mount(store);
  expect(container.textContent).toContain(T.inputUnknown);
  await press(
    [...container.querySelectorAll('button')].find((b) => b.textContent === T.checkInput),
  );
  expect(store.checkInput).toHaveBeenCalledWith('terminal');
  expect(
    [...container.querySelectorAll('button')].some((b) => b.textContent === T.restartInput),
  ).toBe(true);
});

// A save refused while this terminal holds the copy is waiting for it; one refused over another
// holder is not (api-contract.md 오류, `owner`).
it('says a save is waiting for this terminal only when the refusal names this terminal', async () => {
  const waiting = (owner: { kind: 'terminal' | 'run'; id: string }) =>
    ({
      getState: () => ({
        documents: {
          doc: {
            target,
            writerBusy: true,
            writerOwner: { ...owner, sessionId: 'session', state: 'active' },
          },
        },
      }),
      subscribe: () => () => {},
    }) as unknown as NonNullable<Parameters<typeof TerminalScreen>[0]['documents']>;
  const mine = await mount(fakeStore(view()), {
    documents: waiting({ kind: 'terminal', id: 'terminal' }),
  });
  expect(mine.querySelector('[data-testid="terminal-blocking"]')?.textContent).toBe(T.blockingSave);
  for (const owner of [
    { kind: 'terminal' as const, id: 'another' },
    { kind: 'run' as const, id: 'run_1' },
  ]) {
    const other = await mount(fakeStore(view()), { documents: waiting(owner) });
    expect(other.querySelector('[data-testid="terminal-blocking"]')).toBeNull();
  }
});

// session-panel.md: a terminal's own ports open from its ⋯ menu, first, before the move.
it('⋯ starts with “Open preview (:port)” for each port this terminal printed, and none for another terminal', async () => {
  const port = (id: string, ownerId: string, number: number): PortCandidate => ({
    id,
    ownerKind: 'terminal',
    ownerId,
    ownerLabel: 'Terminal 1',
    port: number,
    copyGeneration: 1,
    observedAt: '2026-12-08T00:00:00.000Z',
  });
  const mine = port('candidate_mine', 'terminal', 3000);
  const openCandidate = vi.fn();
  const previews: LivePreviews = {
    sessionId: 'session',
    state: 'ready',
    leases: [],
    candidates: [mine, port('candidate_other', 'terminal_2', 4000)],
    runIds: [],
    open: vi.fn(),
    retry: vi.fn(),
    openCandidate,
  };
  const container = await mount(fakeStore(view()), {}, previews);
  await press(more(container));
  expect(rows()[0]).toContain('Open preview (:3000)');
  expect(rows().join('|')).not.toContain(':4000');
  await press(row('Open preview (:3000)'));
  expect(openCandidate).toHaveBeenCalledWith(mine);
});

it('⋯ offers no port where a preview cannot open', async () => {
  const container = await mount(
    fakeStore(view()),
    {},
    {
      sessionId: 'session',
      state: 'ready',
      leases: [],
      candidates: [
        {
          id: 'candidate_mine',
          ownerKind: 'terminal',
          ownerId: 'terminal',
          ownerLabel: 'Terminal 1',
          port: 3000,
          copyGeneration: 1,
          observedAt: '2026-12-08T00:00:00.000Z',
        },
      ],
      runIds: [],
      open: vi.fn(),
      retry: vi.fn(),
    },
  );
  await press(more(container));
  expect(rows().join('|')).not.toContain('Open preview');
});
