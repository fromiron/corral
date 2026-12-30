// @vitest-environment jsdom
import type { WorkspacePreview } from '@corral/client';
import { act, type ComponentProps } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { registeredCommands } from '../../commandRegistry.ts';
import { FRESH_TREE, treeState, updateTreeState } from '../../workbench/fileTreeState.ts';
import { panelMemoryKey, serializePanelMemory } from '../../workbench/panel/memory.ts';
import type { PanelTab, TabKey } from '../../workbench/panel/tabs.ts';
import { planFile, resultBundle, wholeCopyPlan } from '../../workbench/runResult.fixture.ts';
import { holdReview, reviewOpeningState } from '../../workbench/runReview.ts';
import { readWorkspaceAgain } from '../../workbench/workspaceEvents.ts';
import { briefView, criteriaBlock } from '../changes/brief/brief.fixture.tsx';
import {
  createShellWorld,
  type MountedShell,
  mountShell,
  NARROW,
  type ShellWorld,
  settle,
  stubBrowser,
  WIDE,
} from './sessionShell.fixture.tsx';

// The session shell on the whole app (features/session-panel.md): the conversation always on
// screen, one panel of tabs beside it, and run controls standing in one operable place. These
// run the real router, the real cancel-confirmation hook over this window's sessionStorage,
// and an in-process runtime with scripted agents; only the work area's width is given.

// The composer's whole-run confirmation, watched as it renders: a test can tell it never
// mounted open, not only that it is gone once React settles.
const stopDialog = vi.hoisted(() => ({ openRenders: 0, open: false }));
vi.mock('../../workbench/session/composer/dialogs.tsx', async (original) => {
  const actual = await original<typeof import('../../workbench/session/composer/dialogs.tsx')>();
  return {
    ...actual,
    StopRunDialog: (props: ComponentProps<typeof actual.StopRunDialog>) => {
      stopDialog.open = props.open;
      if (props.open) stopDialog.openRenders += 1;
      return <actual.StopRunDialog {...props} />;
    },
  };
});

// The editor and the terminal's screen are leaves: what they draw is their own specs' business,
// and jsdom runs neither Monaco nor xterm. The stores beneath them are the real ones.
// The settings dialog's general section, standing in for a form with unsaved changes.
const unsavedSettings = vi.hoisted(() => ({ dirty: false }));
vi.mock('../settings/AppearanceSettings.tsx', async () => {
  const { useSettingsForm } = await import('../../workbench/SettingsLifecycle.tsx');
  return {
    AppearanceSettings: () => {
      useSettingsForm({ dirty: unsavedSettings.dirty });
      return <p data-testid="settings-form">form</p>;
    },
  };
});

// The Git view with something staged: its commit message field on screen.
const gitStaged = vi.hoisted(() => ({ on: false }));
vi.mock('../../workbench/GitPanel.tsx', async (original) => {
  const actual = await original<typeof import('../../workbench/GitPanel.tsx')>();
  return {
    ...actual,
    GitPanel: (props: ComponentProps<typeof actual.GitPanel>) =>
      gitStaged.on ? (
        <textarea id="git-commit-message" aria-label={messages.Git.commitMessage} />
      ) : (
        <actual.GitPanel {...props} />
      ),
  };
});

// A document may hold a link into this conversation (a run named by a preview lease, a writer
// held by a run): a test sets it here.
const documentLink = vi.hoisted(() => ({
  current: null as { sessionId: string; search: Record<string, unknown> } | null,
}));
vi.mock('../../workbench/DockDocumentPanel.tsx', async () => {
  const { Link } = await import('@tanstack/react-router');
  return {
    DockDocumentPanel: ({ path }: { path: string }) => (
      <div data-testid="document-leaf">
        {path}
        {documentLink.current ? (
          <Link
            to="/sessions/$sessionId"
            params={{ sessionId: documentLink.current.sessionId }}
            search={documentLink.current.search as never}
            data-testid="document-link"
          >
            link
          </Link>
        ) : null}
      </div>
    ),
  };
});
// While `attached` is false the terminal's screen has not attached yet: a way that names the
// terminal is left waiting for it.
const terminalScreen = vi.hoisted(() => ({ attached: true }));
vi.mock('../../workbench/terminals/TerminalView.tsx', () => ({
  TerminalView: ({ terminalId }: { terminalId: string }) =>
    terminalScreen.attached ? (
      <section data-testid="terminal-leaf" data-terminal-screen="" tabIndex={-1}>
        {terminalId}
      </section>
    ) : (
      <section data-testid="terminal-leaf">{terminalId}</section>
    ),
}));

// The desktop shell, for a test that sends its menu commands: absent otherwise, as in a browser.
const desktopShell = vi.hoisted(() => ({
  commands: null as ((id: string) => void)[] | null,
}));
vi.mock('../../desktop.tsx', async (original) => {
  const actual = await original<typeof import('../../desktop.tsx')>();
  const bridge = new Proxy(
    {},
    {
      get: (_target, name) =>
        name === 'then'
          ? undefined
          : typeof name === 'string' && name.startsWith('on')
            ? (callback: (id: string) => void) => {
                if (name === 'onCommand') desktopShell.commands?.push(callback);
                return () => {
                  if (name !== 'onCommand') return;
                  const listening = desktopShell.commands;
                  const at = listening?.indexOf(callback) ?? -1;
                  if (at >= 0) listening?.splice(at, 1);
                };
              }
            : async () => undefined,
    },
  );
  return {
    ...actual,
    get desktop() {
      return desktopShell.commands ? bridge : undefined;
    },
  };
});

// Words from the catalogue.
const W = {
  files: messages.Docking.files,
  changes: messages.Docking.changes,
  results: messages.Docking.artifacts,
  run: messages.Docking.run,
  stop: messages.Activity.stop,
  cancelRun: messages.RunCommands.cancelRun,
  pause: messages.RunCommands.pause,
  composerPause: messages.Activity.pause,
  cancelRunExplain: messages.RunCommands.cancelRunExplain,
  settings: messages.Desktop.settings,
  byAgent: messages.RunMonitor.byAgent,
  toggle: messages.SessionPanel.toggle,
  maximize: messages.SessionPanel.maximize,
  add: messages.SessionPanel.add,
  runHistory: messages.Docking.run,
};

// Each case waits a while for what today's screen never shows.
vi.setConfig({ testTimeout: 20_000 });

const cleanups: (() => Promise<void> | void)[] = [];
beforeEach(() => {
  terminalScreen.attached = true;
  desktopShell.commands = null;
  gitStaged.on = false;
  documentLink.current = null;
  unsavedSettings.dirty = false;
  stopDialog.openRenders = 0;
  stopDialog.open = false;
  cleanups.push(stubBrowser());
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// --- the app -----------------------------------------------------------------------------------

async function open(world: ShellWorld, address: string, width = WIDE) {
  const shell = await mountShell(world, [address], { width });
  cleanups.push(() => shell.unmount());
  return shell;
}

async function reload(shell: MountedShell) {
  const next = await shell.reload();
  cleanups.push(() => next.unmount());
  await settle();
  return next;
}

/** What the conversation remembers, written as the panel writes it. */
function remember(
  sessionId: string,
  tabs: PanelTab[],
  selected: TabKey | null,
  openPanel = true,
): void {
  window.localStorage.setItem(
    panelMemoryKey(sessionId),
    serializePanelMemory({ tabs, selected, open: openPanel }),
  );
}

/**
 * Goes to a conversation as the sidebar's links do: an in-app link with neither panel nor
 * compose. (The sidebar's rows are virtualized and none mount in jsdom.)
 */
async function sidebarLink(shell: MountedShell, sessionId: string) {
  await act(async () => {
    void shell.router.navigate({ to: '/sessions/$sessionId', params: { sessionId } });
  });
  await settle();
}

async function back(shell: MountedShell) {
  await act(async () => shell.history.back());
  await settle();
}

const search = (shell: MountedShell) =>
  shell.router.state.location.search as Record<string, unknown>;

/** Waits, a little at a time, until `check` holds; the caller asserts it after. */
async function until(check: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
}

// --- what is on screen -------------------------------------------------------------------------

/** Text a person reads: the kit draws some labels twice, once hidden to reserve their width. */
function readText(element: Element) {
  const copy = element.cloneNode(true) as Element;
  for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) hidden.remove();
  return copy.textContent?.trim();
}

const frame = () => document.querySelector<HTMLElement>('[data-slot="side-panel-frame"]');
const presentation = () => frame()?.getAttribute('data-presentation') ?? null;
const side = () => document.querySelector<HTMLElement>('[data-slot="side-panel-side"]');
/** The bottom dock's region, under the conversation and the panel. */
const bottomDock = () => document.querySelector<HTMLElement>('[data-slot="side-panel-bottom"]');
const main = () => document.querySelector<HTMLElement>('[data-slot="side-panel-main"]');

function tabs(): HTMLElement[] {
  const strip = side()?.querySelector(
    `[role="tablist"][aria-label="${messages.SessionPanel.tabs}"]`,
  );
  return [...(strip?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])];
}
function tabName(tab: HTMLElement) {
  return (
    tab.querySelector('[data-slot="tabs-closable-label"]')?.textContent ??
    tab.textContent ??
    ''
  ).trim();
}
const tabNames = () => tabs().map(tabName);
const selectedTab = () => tabs().find((tab) => tab.getAttribute('aria-selected') === 'true');
const selectedName = () => {
  const tab = selectedTab();
  return tab ? tabName(tab) : null;
};
const tabNamed = (name: string) => tabs().find((tab) => tabName(tab) === name) ?? null;

/** Visible words of an element, without its aria-hidden parts (the kit doubles some labels). */
function spoken(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
  if (node instanceof Element && node.getAttribute('aria-hidden') === 'true') return '';
  return [...node.childNodes].map(spoken).join('');
}
function nameOf(element: Element) {
  return (element.getAttribute('aria-label') ?? spoken(element)).trim();
}
function buttons(name: string, scope: ParentNode | null = document): HTMLElement[] {
  if (!scope) return [];
  return [
    ...scope.querySelectorAll<HTMLElement>(
      'button, [role="button"], [role="menuitem"], [role="tab"]',
    ),
  ].filter((element) => nameOf(element) === name);
}

/** Shown, reachable and enabled: not inside an inert, hidden or aria-hidden region. */
function operable(element: HTMLElement) {
  if ((element as HTMLButtonElement).disabled) return false;
  for (let node: HTMLElement | null = element; node; node = node.parentElement) {
    if (node.inert || node.hasAttribute('inert') || node.hidden) return false;
    if (node.getAttribute('aria-hidden') === 'true') return false;
    if (node.style.visibility === 'hidden') return false;
  }
  return true;
}

const toggleButton = () => buttons(W.toggle).find((button) => button.hasAttribute('aria-pressed'));
const maximizeButton = () => {
  const head = side();
  return head ? buttons(W.maximize, head)[0] : undefined;
};
const composer = () => document.querySelector<HTMLElement>('[data-testid="chat-composer"]');
const composerStop = () => {
  const box = composer();
  return box ? buttons(W.stop, box)[0] : undefined;
};
const runHeader = () => side()?.querySelector<HTMLElement>('[data-testid="run-header"]') ?? null;
/** The selected run tab's record, once its run has loaded (beside, its head may be absent). */
const runRecord = () => side()?.querySelector<HTMLElement>('[data-testid="run-monitor"]') ?? null;
/** Whether the selected run tab shows its results view (the run screen's results pane). */
const resultsShown = () => {
  const panel = [...(side()?.querySelectorAll<HTMLElement>('[role="tabpanel"]') ?? [])].find(
    (element) => !element.hidden && element.id.startsWith('session-panel-panel-run:'),
  );
  const pane = panel?.querySelector<HTMLElement>('[data-testid="run-document"]');
  return Boolean(pane && !pane.hidden);
};
/**
 * Inside a whole-run confirmation: the head's popover or the composer's dialog. Its own button
 * carries the stop's name but is the answer to the question, not a second stop.
 */
const inConfirmation = (element: HTMLElement) => {
  const dialog = element.closest('[role="dialog"]');
  return Boolean(
    dialog &&
      (dialog.getAttribute('aria-label') === W.cancelRun ||
        dialog.textContent?.includes(W.cancelRunExplain)),
  );
};
/** The run controls on the screen (a run head's), where a whole-run stop by that name stands. */
const runControls = () => [
  ...document.querySelectorAll<HTMLElement>(
    `section[aria-label="${messages.RunCommands.runControls}"]`,
  ),
];
/**
 * Every operable whole-run stop on the screen: the composer's Stop and any run head's stop.
 * A paused step's "Stop the run" answers its approval and is not counted; nor is a
 * confirmation's own button.
 */
const operableStops = () =>
  [
    ...new Set([
      ...buttons(W.stop),
      ...runControls().flatMap((controls) => buttons(W.cancelRun, controls)),
    ]),
  ].filter((button) => operable(button) && !inConfirmation(button));

/** Whole-run command receipts on the screen, by where they stand. */
const receipts = (scope: ParentNode | null) => [
  ...(scope?.querySelectorAll<HTMLElement>('[data-testid^="receipt-"]') ?? []),
];

/** The run tab head's confirmation: its popover beside the head's cancel. */
const headAsks = () =>
  Boolean(document.querySelector(`[role="dialog"][aria-label="${W.cancelRun}"]`));
/** The composer's confirmation: its modal dialog. */
const composerAsks = () =>
  stopDialog.open &&
  [...document.querySelectorAll('[role="dialog"]')].some(
    (dialog) =>
      !dialog.hasAttribute('aria-label') && dialog.textContent?.includes(W.cancelRunExplain),
  );
const pending = (runId: string) =>
  window.sessionStorage.getItem(`corral:cancel-confirmation:${runId}`) === 'pending';
const cancels = (world: ShellWorld) =>
  world.commands.filter((command) => command.type === 'cancel');

// --- doing things ------------------------------------------------------------------------------

async function press(element: HTMLElement | null | undefined) {
  expect(element, 'the control to press is on screen').toBeTruthy();
  const target = element as HTMLElement;
  await act(async () => {
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0 });
      target.dispatchEvent(event);
      // As a browser does: a press on a control that is not prevented focuses it.
      if (type === 'mousedown' && !event.defaultPrevented) target.focus();
    }
    target.click();
  });
  await settle();
}

async function key(target: EventTarget, init: KeyboardEventInit & { key: string }) {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  await act(async () => {
    target.dispatchEvent(event);
  });
  await settle();
  return event;
}
const STOP_KEY = { key: '.', ctrlKey: true };
const TOGGLE_KEY = { key: 'b', ctrlKey: true, altKey: true };

async function middleClick(element: HTMLElement) {
  await act(async () => {
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'auxclick'])
      element.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 1 }));
  });
  await settle();
}

/** A request with parallel investigations: every stop asks before it stops it. */
async function busyRun() {
  const world = await createShellWorld({});
  const runId = await world.startRun({ investigate: true });
  await world.working(runId, 2);
  return { world, runId };
}

/** A conversation turn with one working execution: every stop stops it at once. */
async function quietRun(options: { folder?: boolean } = {}) {
  const world = await createShellWorld(options);
  const runId = await world.startRun();
  await world.working(runId, 1);
  return { world, runId };
}

async function openRunTab(request?: number) {
  await until(() => Boolean(toggleButton()));
  if (presentation() === 'closed' || presentation() === 'withdrawn') await press(toggleButton());
  if (tabNamed(W.run)) await press(tabNamed(W.run));
  else {
    const plus = buttons(W.add, side())[0];
    if (plus) {
      await press(plus);
      await until(() => document.querySelectorAll('[role="menuitem"]').length > 0);
      await press(
        [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
          (item) => readText(item) === W.run,
        ),
      );
    } else await press(buttons(W.run, side())[0]);
  }
  await until(() => selectedName() === W.run);
  expect(selectedName()).toBe(W.run);
  if (request) await chooseRequest(request);
}

const headCancelButton = () => {
  const header = runHeader();
  return header
    ? buttons(W.cancelRun, header).find((button) => !inConfirmation(button))
    : undefined;
};

it('대조: 대화를 열면 컴포저가 있다 (오늘도 통과한다)', async () => {
  const { world } = await quietRun();
  await open(world, `/sessions/${world.sessionId}`);
  expect(composer()).not.toBeNull();
});

// --- the composer's confirmation and the panel ------------------------------------------------

it('keeps the stop confirmation in chat when Back closes a linked trace', async () => {
  const { world, runId } = await busyRun();
  const shell = await open(world, `/sessions/${world.sessionId}`);
  await act(async () => {
    void shell.router.navigate({
      to: '/sessions/$sessionId',
      params: { sessionId: world.sessionId },
      search: { panel: 'run', run: runId, view: 'run' } as never,
    });
  });
  await until(() => selectedName() === W.run);
  expect(presentation()).toBe('beside');
  await until(() => Boolean(composerStop() && operable(composerStop() as HTMLElement)));
  await press(composerStop());
  await until(composerAsks);
  expect(composerAsks()).toBe(true);

  await back(shell);

  expect(presentation()).toBe('closed');
  expect(pending(runId)).toBe(true);
  expect(composerAsks()).toBe(true);
  expect(cancels(world)).toEqual([]);
});

it('파일 탭이 선택된 패널이 옆이고 트레이스로 실행 탭을 연 뒤 컴포저가 전체 중지 확인을 묻고 있다 → 뒤로 가기로 파일 탭이 다시 선택된다 → 확인 대기는 남고 취소는 보내지지 않았다', async () => {
  const { world, runId } = await busyRun();
  remember(world.sessionId, [{ kind: 'files' }], 'files');
  const shell = await open(world, `/sessions/${world.sessionId}`);
  await until(() => selectedName() === W.files);
  await openRunTab();
  await until(() => Boolean(runRecord()));
  await until(() => Boolean(composerStop() && operable(composerStop() as HTMLElement)));
  await press(composerStop());
  await until(composerAsks);

  await back(shell);
  await until(() => selectedName() === W.files);

  expect(pending(runId)).toBe(true);
  expect(composerAsks()).toBe(true);
  expect(cancels(world)).toEqual([]);
});

it('패널이 옆이고 확인이 떠 있지 않다 → 패널 여닫기 단축키 → 패널은 닫힘이 된다 (아래 경우의 대조)', async () => {
  const { world } = await busyRun();
  await open(world, `/sessions/${world.sessionId}`);
  await openRunTab();
  expect(presentation()).toBe('beside');

  // Pressed where the case below presses it: on whatever holds the focus.
  await key(document.activeElement ?? window, TOGGLE_KEY);

  expect(presentation()).toBe('closed');
});

it('패널이 옆이고 병렬 조사 중인 실행 #1에 대해 컴포저가 전체 중지 확인을 묻고 있다 → 패널 여닫기 단축키 → 패널의 상태는 바뀌지 않고, 확인을 거둔 뒤 같은 단축키는 패널을 닫는다', async () => {
  const { world } = await busyRun();
  await open(world, `/sessions/${world.sessionId}`);
  await openRunTab();
  expect(presentation()).toBe('beside');
  await until(() => Boolean(composerStop() && operable(composerStop() as HTMLElement)));
  await press(composerStop());
  await until(composerAsks);
  expect(composerAsks()).toBe(true);

  await key(document.activeElement ?? window, TOGGLE_KEY);

  expect(presentation()).toBe('beside');
  expect(composerAsks()).toBe(true);
  // The same key, once the confirmation is dismissed, does what the control case does.
  await key(document.activeElement ?? window, { key: 'Escape' });
  await until(() => !composerAsks());
  expect(composerAsks()).toBe(false);
  await key(document.activeElement ?? window, TOGGLE_KEY);
  expect(presentation()).toBe('closed');
});

it('패널이 옆이고 병렬 조사 중인 실행 #1의 탭이 선택돼 있다 → 컴포저의 중지를 누른다 → 컴포저가 묻고 실행 #1 탭은 묻지 않는다', async () => {
  const { world, runId } = await busyRun();
  await open(world, `/sessions/${world.sessionId}`);
  await openRunTab();
  expect(presentation()).toBe('beside');

  await until(() => Boolean(composerStop() && operable(composerStop() as HTMLElement)));
  await press(composerStop());
  await until(composerAsks);
  await until(
    () => readText(document.activeElement as Element) === messages.RunCommands.keepRunning,
  );

  expect(composerAsks()).toBe(true);
  expect(headAsks()).toBe(false);
  expect(pending(runId)).toBe(true);
  expect(readText(document.activeElement as Element)).toBe(messages.RunCommands.keepRunning);
});

it('패널이 옆이고 탭이 열려 있다 → 넓히기를 누른다 → 넓히기 버튼의 이름과 아이콘은 그대로이고 눌림 상태와 눌린 모양이 넓혔음을 말한다', async () => {
  const { world } = await busyRun();
  await open(world, `/sessions/${world.sessionId}`);
  await openRunTab();
  const surface = () => maximizeButton()?.querySelector('span')?.className;
  const icon = maximizeButton()?.querySelector('svg')?.outerHTML;
  expect(icon).toBeTruthy();
  expect(maximizeButton()?.getAttribute('aria-pressed')).toBe('false');

  await press(maximizeButton());

  expect(presentation()).toBe('maximized');
  expect(maximizeButton()?.getAttribute('aria-pressed')).toBe('true');
  expect(maximizeButton()?.querySelector('svg')?.outerHTML).toBe(icon);
  expect(surface()).toContain('group-aria-pressed:bg-active');
});

it('병렬 조사 실행의 전체 중지 확인이 남아 있다 → trace 없는 실행 탭 주소를 연다 → 컴포저만 이어 묻는다', async () => {
  const { world, runId } = await busyRun();
  window.sessionStorage.setItem(`corral:cancel-confirmation:${runId}`, 'pending');
  const shell = await open(world, `/sessions/${world.sessionId}?panel=run&run=${runId}`);
  await until(composerAsks);

  expect(presentation()).toBe('beside');
  expect(selectedName()).toBe(W.run);
  expect(pending(runId)).toBe(true);
  expect(composerAsks()).toBe(true);
  // The tab's run has loaded, its head without controls, and the composer still asks.
  await until(() => Boolean(runRecord()));
  expect(runRecord()).not.toBeNull();
  expect(headCancelButton()).toBeUndefined();
  await settle();
  expect(composerAsks()).toBe(true);
  expect(headAsks()).toBe(false);
  expect(cancels(world)).toEqual([]);
  expect(search(shell).panel).toBe('run');
});

// --- one operable place -------------------------------------------------------------------------

async function composerPause() {
  const available = () =>
    registeredCommands().find((command) => command.id === 'run:pause' && !command.disabled);
  await until(() => Boolean(available()));
  const pause = available();
  if (!pause) throw new Error('No pause command');
  await act(async () => {
    await pause.run();
  });
}
const retryButton = (scope: ParentNode | null) =>
  scope ? buttons(messages.RunCommands.retrySameCommand, scope as HTMLElement) : [];

it('shows a pending command in the conversation only, and removes it on settlement', async () => {
  const { world, runId } = await busyRun();
  await open(world, `/sessions/${world.sessionId}`);
  await openRunTab();
  expect(presentation()).toBe('beside');
  await until(() => Boolean(runRecord()));
  // A pause waits for the active work to settle: the command is accepted, not applied.
  await composerPause();
  await until(() => world.commands.some((command) => command.type === 'pause'));
  await until(() => receipts(main()).length > 0);

  expect(receipts(main())).toHaveLength(1);
  expect(buttons(W.pause, runHeader())).toEqual([]);
  expect(buttons(W.cancelRun, runHeader())).toEqual([]);
  await until(() => operableStops().length === 1);
  expect(composer()?.contains(operableStops()[0] as HTMLElement)).toBe(true);

  // Applied: nothing is left to confirm.
  await world.releaseReplies();
  await world.runReaches(runId, ['paused']);
  await until(() => receipts(main()).length === 0);
  expect(receipts(main())).toEqual([]);
  expect(buttons(W.pause, runHeader())).toEqual([]);
});

it('recovers a lost pause from the conversation with the original command ID', async () => {
  const { world } = await quietRun();
  await open(world, `/sessions/${world.sessionId}`);
  await openRunTab();
  await until(() => Boolean(runRecord()));
  world.loseNextAnswer();
  await composerPause();
  await until(() => retryButton(main()).length > 0);

  expect(retryButton(main())).toHaveLength(1);
  expect(buttons(W.pause, runHeader())).toEqual([]);
  expect(buttons(W.cancelRun, runHeader())).toEqual([]);
  const [lost] = world.commands;
  await press(retryButton(main())[0]);
  await until(() => world.commands.length > 1);
  expect(world.commands.map(({ type, commandId }) => ({ type, commandId }))).toEqual([
    { type: 'pause', commandId: lost?.commandId },
    { type: 'pause', commandId: lost?.commandId },
  ]);
});

it('keeps the original pause receipt in the reply when work already ended', async () => {
  const { world, runId } = await quietRun();
  await open(world, `/sessions/${world.sessionId}`);
  world.loseNextAnswer();
  await composerPause();
  await until(() => world.commands.some((command) => command.type === 'pause'));
  await world.releaseReplies();
  await world.runReaches(runId, ['succeeded']);
  await openRunTab();
  expect(presentation()).toBe('beside');
  await until(() => retryButton(main()).length > 0);

  expect(retryButton(main())).toHaveLength(1);
  expect(buttons(W.pause, runHeader())).toEqual([]);
  expect(buttons(W.cancelRun, runHeader())).toEqual([]);
});

it.each([WIDE, NARROW])(
  'keeps Trace read-only over the conversation at width %s',
  async (width) => {
    const { world } = await busyRun();
    await open(world, `/sessions/${world.sessionId}`, width);
    await openRunTab();
    if (width === WIDE) await press(maximizeButton());
    await until(() => Boolean(runRecord()));
    expect(headCancelButton()).toBeUndefined();
    expect(buttons(W.pause, runRecord())).toHaveLength(0);
    expect(cancels(world)).toEqual([]);
  },
);

it('실행 #1을 컴포저에서 일시정지했다가 재개했고 그 receipt 둘이 적용된 뒤 실행이 끝났다 → 대화 옆의 그 탭 머리에 조작도 receipt도 없다', async () => {
  const { world, runId } = await quietRun();
  await open(world, `/sessions/${world.sessionId}`);
  const control = (name: string) => buttons(name, main()).find(operable);
  await composerPause();
  await world.releaseReplies();
  await world.runReaches(runId, ['paused']);
  await until(() => Boolean(control(messages.Activity.resume)));
  await press(control(messages.Activity.resume));
  await world.releaseReplies();
  await world.runReaches(runId, ['succeeded']);
  expect(world.commands.map((command) => command.type)).toEqual(['pause', 'resume']);
  await openRunTab();
  expect(presentation()).toBe('beside');
  await until(() => Boolean(runRecord()));

  expect(runRecord()).not.toBeNull();
  // Applied receipts need no confirmation and the controls are the composer's: beside, the
  // finished run's tab has nothing for its head to hold (execution-monitor.md), so it has none.
  expect(runHeader()).toBeNull();
  expect(buttons(W.pause, runRecord() as HTMLElement)).toEqual([]);
  expect(buttons(W.cancelRun, runRecord() as HTMLElement)).toEqual([]);
  expect(receipts(runRecord())).toEqual([]);
});

// --- the stop command ---------------------------------------------------------------------------

it('routes the stop shortcut from Trace to the active conversation and confirms parallel work once', async () => {
  const { world, runId } = await busyRun();
  await open(world, `/sessions/${world.sessionId}`);
  await openRunTab();
  await press(maximizeButton());
  await until(() => Boolean(runRecord()));
  await key(document.activeElement ?? window, STOP_KEY);
  await until(composerAsks);
  expect(presentation()).toBe('beside');
  expect(pending(runId)).toBe(true);
  expect(headAsks()).toBe(false);
  expect(cancels(world)).toEqual([]);
});

it('패널이 넓힘이고 파일 탭이 선택돼 있으며 병렬 조사 중인 실행 #1이 진행 중이다 → 중지 단축키 → 넓히기가 풀리고 컴포저가 전체 중지 확인을 묻는다', async () => {
  const { world, runId } = await busyRun();
  remember(world.sessionId, [{ kind: 'files' }], 'files');
  await open(world, `/sessions/${world.sessionId}`);
  await until(() => selectedName() === W.files);
  expect(selectedName()).toBe(W.files);
  await press(maximizeButton());
  expect(presentation()).toBe('maximized');

  await key(document.activeElement ?? window, STOP_KEY);
  await until(composerAsks);

  expect(presentation()).toBe('beside');
  expect(selectedName()).toBe(W.files);
  expect(composerAsks()).toBe(true);
  expect(pending(runId)).toBe(true);
  expect(cancels(world)).toEqual([]);
});

it('패널이 넓힘이고 파일 탭이 선택돼 있으며 대화 턴인 실행 #1이 진행 중이다 → 중지 단축키 → 넓히기가 풀리고 컴포저는 묻지 않고 그 실행의 취소 하나를 바로 보낸다', async () => {
  const { world, runId } = await quietRun();
  remember(world.sessionId, [{ kind: 'files' }], 'files');
  await open(world, `/sessions/${world.sessionId}`);
  await until(() => selectedName() === W.files);
  await press(maximizeButton());
  expect(presentation()).toBe('maximized');

  await key(document.activeElement ?? window, STOP_KEY);
  await until(() => cancels(world).length > 0, 10_000);

  expect(presentation()).toBe('beside');
  expect(selectedName()).toBe(W.files);
  expect(cancels(world).map((command) => command.runId)).toEqual([runId]);
  expect(stopDialog.openRenders).toBe(0);
  expect(pending(runId)).toBe(false);
});

it('패널이 넓힘이고 대화 턴인 진행 중인 실행 #1의 탭이 선택돼 있다 → 중지 단축키 → 탭 머리는 묻지 않고 그 실행의 취소 하나를 바로 보낸다', async () => {
  const { world, runId } = await quietRun();
  await open(world, `/sessions/${world.sessionId}`);
  await openRunTab();
  await press(maximizeButton());
  expect(presentation()).toBe('maximized');
  await until(() => Boolean(headCancelButton()));

  await key(document.activeElement ?? window, STOP_KEY);
  await until(() => cancels(world).length > 0, 10_000);

  expect(cancels(world).map((command) => command.runId)).toEqual([runId]);
  expect(headAsks()).toBe(false);
  expect(stopDialog.openRenders).toBe(0);
  expect(pending(runId)).toBe(false);
});

// --- respond -----------------------------------------------------------------------------------

const respondButton = () => side()?.querySelector<HTMLElement>('[data-testid="run-respond"]');
const trayFocused = () => Boolean(document.activeElement?.closest('[data-pending-tray]'));

it('패널이 넓힘이고 응답을 기다리는 실행 #1의 탭이 선택돼 있다 → 확인 필요가 읽기로 열리고 그 응답하기를 누른다 → 넓히기가 풀리고 대화의 지금 필요한 것이 보인다', async () => {
  const world = await createShellWorld();
  const runId = await world.startRun({ ask: true });
  await world.runReaches(runId, ['awaiting_user']);
  const shell = await open(world, `/sessions/${world.sessionId}`);
  await openRunTab();
  await press(maximizeButton());
  expect(presentation()).toBe('maximized');
  await until(() => Boolean(respondButton()));
  await press(respondButton());
  await until(trayFocused);

  expect(presentation()).toBe('beside');
  expect(selectedName()).toBe(W.run);
  expect(search(shell).panel).toBe('run');
  expect(trayFocused()).toBe(true);
});

it('패널이 옆이고 응답을 기다리는 실행 #1의 탭이 선택돼 있다 → 그 탭의 응답하기 → 패널과 탭 선택과 주소의 panel은 그대로이고 대화의 지금 필요한 것이 보인다', async () => {
  const world = await createShellWorld();
  const runId = await world.startRun({ ask: true });
  await world.runReaches(runId, ['awaiting_user']);
  const shell = await open(world, `/sessions/${world.sessionId}`);
  await openRunTab();
  expect(presentation()).toBe('beside');
  await until(() => Boolean(respondButton()));

  await press(respondButton());
  await until(trayFocused);

  expect(presentation()).toBe('beside');
  expect(selectedName()).toBe(W.run);
  expect(search(shell)).toMatchObject({ panel: 'run', run: runId });
  expect(trayFocused()).toBe(true);
});

// --- closing is hiding --------------------------------------------------------------------------

it('진행 중인 실행 #1의 탭을 닫고 패널을 여닫는다 → 명령은 보내지지 않고 실행은 계속된다', async () => {
  const { world, runId } = await quietRun();
  remember(world.sessionId, [{ kind: 'files' }, { kind: 'run', runId }], `run:${runId}`);
  const shell = await open(world, `/sessions/${world.sessionId}`);
  await until(() => selectedName() === W.run);
  expect(tabNames()).toEqual([W.files, W.run]);

  await key(tabNamed(W.run) as HTMLElement, { key: 'Delete' });
  expect(tabNames()).toEqual([W.files]);
  await press(toggleButton());
  expect(presentation()).toBe('closed');
  await press(toggleButton());
  expect(presentation()).toBe('beside');

  expect(world.commands).toEqual([]);
  const { projection } = await world.transport.getSnapshot(runId);
  expect(projection.status).toBe('running');
  expect(search(shell).panel).toBe('files');
});

it('파일 · 실행 #1 탭이 열려 있고 파일 탭이 선택돼 있으며 컴포저에 글을 쓰는 중이다 → 실행 #1 탭을 가운데 버튼으로 닫는다 → 실행 #1 탭이 닫히고 포커스와 입력 위치는 컴포저에 그대로 있다', async () => {
  const { world, runId } = await quietRun();
  remember(world.sessionId, [{ kind: 'files' }, { kind: 'run', runId }], 'files');
  await open(world, `/sessions/${world.sessionId}`);
  await until(() => selectedName() === W.files);
  expect(tabNames()).toEqual([W.files, W.run]);
  const input = composer()?.querySelector('textarea') as HTMLTextAreaElement;
  await act(async () => {
    input.focus();
    input.setSelectionRange(0, 0);
  });

  await middleClick(tabNamed(W.run) as HTMLElement);

  expect(tabNames()).toEqual([W.files]);
  expect(document.activeElement).toBe(input);
  expect(input.selectionStart).toBe(0);
});

it('프로젝트 폴더가 연결되고 실행이 있는 대화에서 파일 · 실행 #1 탭이 열려 있고 포커스가 선택된 파일 탭에 있다 → Delete를 두 번 → 두 탭이 닫히고 패널은 열린 채 본문에 목록을 보이며 포커스는 "파일"에 있다', async () => {
  const { world, runId } = await quietRun({ folder: true });
  remember(world.sessionId, [{ kind: 'files' }, { kind: 'run', runId }], 'files');
  await open(world, `/sessions/${world.sessionId}`);
  await until(() => selectedName() === W.files);
  expect(tabNames()).toEqual([W.files, W.run]);
  await act(async () => tabNamed(W.files)?.focus());

  await key(document.activeElement as HTMLElement, { key: 'Delete' });
  await key(document.activeElement as HTMLElement, { key: 'Delete' });

  expect(tabNames()).toEqual([]);
  expect(presentation()).toBe('beside');
  const body = side() as HTMLElement;
  const items = [W.files, W.changes, W.runHistory, W.results].map(
    (name) => buttons(name, body)[0] ?? null,
  );
  expect(items.every(Boolean)).toBe(true);
  expect(document.activeElement).toBe(items[0]);
  expect(buttons(W.add, body)).toEqual([]);
});

it('파일 · 실행 #1 탭이 열려 있고 실행 #1 탭이 선택돼 있으며 포커스가 그 닫기 조작에 있다 → 그 닫기 조작을 누른다 → 탭이 닫히고 포커스는 이어서 선택된 "파일" 탭에 있다', async () => {
  const { world, runId } = await quietRun();
  remember(world.sessionId, [{ kind: 'files' }, { kind: 'run', runId }], `run:${runId}`);
  await open(world, `/sessions/${world.sessionId}`);
  await until(() => selectedName() === W.run);
  // A screen reader can move real focus onto the close control, which leaves with its tab.
  const close = buttons(
    messages.SessionPanel.close.replace('{name}', W.run),
    side(),
  )[0] as HTMLElement;
  await act(async () => close.focus());
  expect(document.activeElement).toBe(close);

  await act(async () => close.click());
  await settle();

  expect(tabNames()).toEqual([W.files]);
  expect(document.activeElement).toBe(tabNamed(W.files));
});

it('폴더가 연결되고 파일 · 변경 · 실행 #1 탭이 열려 있으며 파일 탭이 선택돼 있고 포커스가 변경 탭에 있다 → Delete → 변경 탭이 닫히고 포커스는 탭 줄의 그 자리 이웃 "실행 #1"에 있으며 선택은 파일 그대로다', async () => {
  const { world, runId } = await quietRun({ folder: true });
  remember(
    world.sessionId,
    [{ kind: 'files' }, { kind: 'changes' }, { kind: 'run', runId }],
    'files',
  );
  await open(world, `/sessions/${world.sessionId}`);
  await until(() => selectedName() === W.files);
  expect(tabNames()).toEqual([W.files, W.changes, W.run]);
  await act(async () => tabNamed(W.changes)?.focus());

  await key(document.activeElement as HTMLElement, { key: 'Delete' });

  expect(tabNames()).toEqual([W.files, W.run]);
  expect(selectedName()).toBe(W.files);
  expect(document.activeElement).toBe(tabNamed(W.run));
});

it('하단 도크에서 터미널이 돌고 있고 빠른 열기로 연 문서 탭에 저장하지 않은 변경이 있다 → 파일 탭을 닫는다 → 문서 탭은 그 내용과 함께 그대로이고, 터미널은 계속 돌며 명령은 보내지지 않는다', async () => {
  const world = await createShellWorld({ server: true, folder: true });
  const server = world.server as NonNullable<ShellWorld['server']>;
  const name = server.path.split('/').at(-1) as string;
  // The terminal, from its address: its tab in the bottom dock; the panel as remembered.
  remember(world.sessionId, [{ kind: 'files' }], 'files');
  await open(world, `/sessions/${world.sessionId}?panel=terminal`);
  await until(() => Boolean(bottomDock()?.querySelector('[data-testid="terminal-leaf"]')));
  await until(() => selectedName() === W.files);
  // A document, from quick open: its own tab, selected.
  await act(async () => {
    window.dispatchEvent(new Event('corral:quick-open'));
  });
  await settle();
  const option = () =>
    [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((row) =>
      row.textContent?.includes(server.path),
    );
  await until(() => Boolean(option()));
  await press(option());
  await until(() => selectedName() === name);
  expect(tabNames()).toEqual([W.files, name]);
  await until(() => Boolean(side()?.querySelector('[data-testid="document-leaf"]')));
  expect(side()?.querySelector('[data-testid="document-leaf"]')?.textContent).toBe(server.path);
  // Edited, not saved.
  const docKey = Object.keys(server.documents.getState().documents)[0] as string;
  await until(() => Boolean(server.documents.getState().documents[docKey]?.model));
  await act(async () => {
    server.documents.getState().documents[docKey]?.model?.setValue('first line\nedited\n');
  });
  await until(() => server.documents.getState().documents[docKey]?.dirty === true);

  await key(tabNamed(W.files) as HTMLElement, { key: 'Delete' });
  expect(tabNames()).toEqual([name]);
  await until(
    () => !document.querySelector('[role="alertdialog"], [data-slot="dialog-popup"]'),
    10_000,
  );

  // Closing 파일 asked nothing of the document, the terminal or the host.
  expect(document.querySelector('[role="alertdialog"], [data-slot="dialog-popup"]')).toBeNull();
  expect(server.terminalCalls).toEqual([]);
  expect(server.saves).toEqual([]);
  expect(world.commands).toEqual([]);
  const buffer = server.documents.getState().documents[docKey];
  expect(buffer?.dirty).toBe(true);
  expect(buffer?.model?.getValue()).toBe('first line\nedited\n');
  expect(bottomDock()?.querySelector('[data-testid="terminal-leaf"]')?.textContent).toBe(
    server.terminalId,
  );
  expect(server.terminals.getState().terminals[server.terminalId]?.terminal.state).toBe('running');
});

it('파일 탭과 저장하지 않은 문서 탭, 변경 탭이 열려 있고 문서 탭이 선택돼 있다 → 변경 탭의 오른쪽 버튼 메뉴에서 "다른 탭 닫기" → 파일 탭은 닫히고, 문서 탭은 그 내용과 함께 열린 채 확인 대화상자는 뜨지 않으며, 변경 탭이 선택되고 포커스는 그 탭에 있다', async () => {
  const world = await createShellWorld({ server: true, folder: true });
  const server = world.server as NonNullable<ShellWorld['server']>;
  const name = server.path.split('/').at(-1) as string;
  remember(world.sessionId, [{ kind: 'files' }, { kind: 'changes' }], 'files');
  await open(world, `/sessions/${world.sessionId}`);
  await until(() => selectedName() === W.files);
  await act(async () => {
    window.dispatchEvent(new Event('corral:quick-open'));
  });
  await settle();
  const option = () =>
    [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((row) =>
      row.textContent?.includes(server.path),
    );
  await until(() => Boolean(option()));
  await press(option());
  await until(() => selectedName() === name);
  const docKey = Object.keys(server.documents.getState().documents)[0] as string;
  await until(() => Boolean(server.documents.getState().documents[docKey]?.model));
  await act(async () => {
    server.documents.getState().documents[docKey]?.model?.setValue('first line\nedited\n');
  });
  await until(() => server.documents.getState().documents[docKey]?.dirty === true);
  expect(tabNames().sort()).toEqual([W.files, W.changes, name].sort());

  await act(async () => {
    tabNamed(W.changes)?.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 8, clientY: 8 }),
    );
  });
  const others = () =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (row) => spoken(row).trim() === messages.SessionPanel.closeOthers,
    );
  await until(() => Boolean(others()));
  await press(others());
  await until(() => !tabNames().includes(W.files));
  await settle(20);
  await until(
    () =>
      !document.querySelector('[role="alertdialog"], [data-slot="dialog-popup"]') &&
      document.activeElement === tabNamed(W.changes),
    10_000,
  );

  expect(tabNames().sort()).toEqual([W.changes, name].sort());
  expect(document.querySelector('[role="alertdialog"], [data-slot="dialog-popup"]')).toBeNull();
  expect(server.saves).toEqual([]);
  const buffer = server.documents.getState().documents[docKey];
  expect(buffer?.dirty).toBe(true);
  expect(buffer?.model?.getValue()).toBe('first line\nedited\n');
  expect(selectedName()).toBe(W.changes);
  expect(document.activeElement).toBe(tabNamed(W.changes));
});

/** A conversation that remembers a document tab of its worktree, with the panel closed. */
async function rememberedDocument() {
  const world = await createShellWorld({ server: true, folder: true });
  const server = world.server as NonNullable<ShellWorld['server']>;
  remember(
    world.sessionId,
    [{ kind: 'document', source: 'copy', path: server.path }],
    `document:copy:${server.path}`,
    false,
  );
  return { world, server, name: server.path.split('/').at(-1) as string };
}

it('실행이 둘인 대화의 파일 탭에서 문서 안의 링크가 실행 #1을 가리킨다 → 그 링크를 누른다 → 가장 새 실행이 아니라 실행 #1의 탭이 열려 선택된다', async () => {
  const world = await createShellWorld({ server: true, folder: true });
  const server = world.server as NonNullable<ShellWorld['server']>;
  const older = await world.startRun();
  await world.working(older, 1);
  await world.releaseReplies();
  await world.runReaches(older, ['succeeded']);
  const newer = await world.startRun();
  await world.working(newer, 1);
  documentLink.current = {
    sessionId: world.sessionId,
    search: { panel: 'run', run: older, view: 'run' },
  };
  await open(world, `/sessions/${world.sessionId}`);
  await act(async () => {
    window.dispatchEvent(new Event('corral:quick-open'));
  });
  await settle();
  const option = () =>
    [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((row) =>
      row.textContent?.includes(server.path),
    );
  await until(() => Boolean(option()));
  await press(option());
  await until(() => Boolean(side()?.querySelector('[data-testid="document-link"]')));

  await press(side()?.querySelector<HTMLElement>('[data-testid="document-link"]'));
  await until(() => selectedName() !== W.files);

  expect(selectedName()).toBe(W.run);
});

it('패널이 닫힌 대화에서 이 대화 안의 링크가 panel=run과 실행 #1을 가리킨다 → 그 링크를 따라간다 → 실행 #1 탭이 열리고 포커스가 그 탭에 있으며, 뒤로 가기는 포커스를 옮기지 않는다', async () => {
  const { world, runId } = await quietRun();
  const shell = await open(world, `/sessions/${world.sessionId}`);
  expect(presentation()).toBe('closed');

  await act(async () => {
    void shell.router.navigate({
      to: '/sessions/$sessionId',
      params: { sessionId: world.sessionId },
      search: { panel: 'run', run: runId, view: 'run' } as never,
    });
  });
  await settle();
  await until(() => selectedName() === W.run);
  await until(() => document.activeElement === tabNamed(W.run));
  expect(document.activeElement).toBe(tabNamed(W.run));

  const input = document.querySelector<HTMLTextAreaElement>(
    '[data-testid="chat-composer"] textarea',
  );
  await act(async () => input?.focus());
  await back(shell);
  await settle();
  expect(document.activeElement).toBe(input);
});

it.each([
  ['패널이 열리고 탭이 있는 대화 A', 'open'],
  ['패널이 닫혔지만 탭이 있는 대화 A', 'closed'],
  ['다른 화면', 'screen'],
] as const)(
  '%s에서 앱 안의 링크가 다른 대화의 panel=run과 실행 #1을 가리킨다 → 그 링크를 따라간다 → 실행 #1 탭이 열리고 포커스가 그 탭에 있다',
  async (_from, start) => {
    const { world, runId } = await quietRun({ folder: true });
    const other = await world.createConversation('Other');
    remember(other, [{ kind: 'changes' }], 'changes', start === 'open');
    const shell = await open(
      world,
      start === 'screen' ? `/projects/${world.projectId}` : `/sessions/${other}`,
    );
    if (start === 'open') await until(() => selectedName() === W.changes);

    await act(async () => {
      void shell.router.navigate({
        to: '/sessions/$sessionId',
        params: { sessionId: world.sessionId },
        search: { panel: 'run', run: runId, view: 'run' } as never,
      });
    });
    await settle();
    await until(() => pathname(shell) === `/sessions/${world.sessionId}`);
    await until(() => selectedName() === W.run);
    await until(() => document.activeElement === tabNamed(W.run));

    expect(document.activeElement).toBe(tabNamed(W.run));
  },
);

it('폴더가 연결된 대화에서 패널이 닫혀 있다 → 이 대화 안의 링크가 panel=terminal을 가리킨다 → 하단 도크에 그 터미널의 탭이 열리고 포커스는 그 터미널에 있으며 패널은 닫힌 채다', async () => {
  const world = await createShellWorld({ server: true, folder: true });
  const shell = await open(world, `/sessions/${world.sessionId}`);
  const server = world.server as NonNullable<ShellWorld['server']>;
  await act(async () => {
    void shell.router.navigate({
      to: '/sessions/$sessionId',
      params: { sessionId: world.sessionId },
      search: { panel: 'terminal', terminal: server.terminalId } as never,
    });
  });
  await settle();
  const terminal = () =>
    bottomDock()?.querySelector<HTMLElement>('[data-testid="terminal-leaf"]') ?? null;
  await until(() => Boolean(terminal()) && document.activeElement === terminal());

  expect(document.activeElement).toBe(terminal());
  expect(presentation()).toBe('closed');
  expect(tabNames()).toEqual([]);
});

it('대화 A에서 앱 안의 링크가 폴더가 연결된 다른 대화의 panel=terminal을 가리킨다 → 그 링크를 따라간다 → 그 대화의 하단 도크에 그 터미널의 탭이 열리고 포커스는 그 터미널에 있다', async () => {
  const world = await createShellWorld({ server: true, folder: true });
  const other = await world.createConversation('Other');
  const shell = await open(world, `/sessions/${other}`);
  const server = world.server as NonNullable<ShellWorld['server']>;
  await act(async () => {
    void shell.router.navigate({
      to: '/sessions/$sessionId',
      params: { sessionId: world.sessionId },
      search: { panel: 'terminal', terminal: server.terminalId } as never,
    });
  });
  await settle();
  await until(() => pathname(shell) === `/sessions/${world.sessionId}`);
  const terminal = () =>
    bottomDock()?.querySelector<HTMLElement>('[data-testid="terminal-leaf"]') ?? null;
  await until(() => Boolean(terminal()) && document.activeElement === terminal());

  expect(document.activeElement).toBe(terminal());
  expect(tabNames()).toEqual([]);
});

it('대화의 기억에 문서 탭이 선택돼 있다 → 새 페이지를 panel=tools 주소로 연다 → 작업 탭이 열려 선택되고 주소는 그대로다', async () => {
  const { world, name } = await rememberedDocument();
  const shell = await open(world, `/sessions/${world.sessionId}?panel=tools`);
  await until(() => selectedName() === messages.Docking.tools);

  expect(selectedName()).toBe(messages.Docking.tools);
  expect(tabNames()).toEqual([name, messages.Docking.tools]);
  expect(search(shell).panel).toBe('tools');
});

it('대화의 기억에 문서 탭이 있고 패널은 닫혀 있다 → 새 페이지를 panel=terminal 주소로 연다 → 패널은 기억대로 닫힌 채 터미널은 하단 도크에 열리고, 패널을 열면 그 문서 탭이 선택돼 그 문서를 보인다', async () => {
  const { world, server, name } = await rememberedDocument();
  await open(world, `/sessions/${world.sessionId}?panel=terminal`);
  await until(() => Boolean(bottomDock()?.querySelector('[data-testid="terminal-leaf"]')));

  expect(presentation()).toBe('closed');
  await press(toggleButton());
  await until(() => selectedName() === name);
  await until(() => Boolean(side()?.querySelector('[data-testid="document-leaf"]')));
  expect(side()?.querySelector('[data-testid="document-leaf"]')?.textContent).toBe(server.path);
});

it('폴더가 연결되고 실행이 있는 대화에서 실행 #1 탭만 열려 있다 → "+"를 누른다 → 목록은 파일 · 변경 · 실행 기록 · 결과 순이고, 결과를 고르면 결과 탭이 열려 선택되고 포커스가 그 탭에 있다', async () => {
  const { world, runId } = await quietRun({ folder: true });
  remember(world.sessionId, [{ kind: 'run', runId }], `run:${runId}`);
  await open(world, `/sessions/${world.sessionId}`);
  await until(() => selectedName() === W.run);
  const plus = buttons(W.add, side())[0];

  await press(plus);
  await until(() => document.querySelectorAll('[role="menuitem"]').length > 0);
  const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  expect(items.map(readText)).toEqual([W.files, W.changes, W.runHistory, W.results]);
  // Each row is the kit's: its icon in the row's own icon column, its label holding only words.
  for (const item of items) {
    const name = readText(item);
    const words = [...item.querySelectorAll('span')].filter(
      (span) => span.children.length === 0 && span.textContent === name,
    );
    expect(words.length, `the label of "${name}" holds only its words`).toBeGreaterThan(0);
    for (const word of words) expect(word.parentElement?.querySelector('svg')).toBeNull();
    expect(item.querySelector('svg')).not.toBeNull();
  }
  await press(items[3]);
  await until(() => selectedName() === W.results);

  expect(tabNames()).toEqual([W.run, W.results]);
  expect(document.activeElement).toBe(tabNamed(W.results));
});

it('"+"의 목록이 열려 있다 → Escape → 목록이 닫히고 포커스는 "+"로 돌아온다', async () => {
  const { world, runId } = await quietRun();
  remember(world.sessionId, [{ kind: 'run', runId }], `run:${runId}`);
  await open(world, `/sessions/${world.sessionId}`);
  await until(() => selectedName() === W.run);
  const plus = buttons(W.add, side())[0] as HTMLElement;
  await press(plus);
  await until(() => document.querySelectorAll('[role="menuitem"]').length > 0);
  // Without a folder the list holds only what can be opened now.
  expect([...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].map(readText)).toEqual([
    W.runHistory,
    W.results,
  ]);

  await key(document.activeElement ?? document.body, { key: 'Escape' });
  await until(() => document.querySelectorAll('[role="menuitem"]').length === 0);

  expect(document.querySelectorAll('[role="menuitem"]')).toHaveLength(0);
  expect(document.activeElement).toBe(plus);
  expect(presentation()).toBe('beside');
});

/** A conversation with three runs: two ended, the newest working. */
async function threeRuns() {
  const world = await createShellWorld();
  const ids: string[] = [];
  for (let i = 0; i < 2; i++) {
    const runId = await world.startRun();
    await world.releaseReplies();
    await world.runReaches(runId, ['succeeded']);
    ids.push(runId);
  }
  const newest = await world.startRun();
  await world.working(newest, 1);
  ids.push(newest);
  return { world, ids };
}
/** The run history's rows: the kit draws a row's label twice, once hidden to hold its width. */
const runRows = () => [
  ...new Set(
    [...document.querySelectorAll<HTMLElement>('[data-run-history-row]')].map(
      (row) => row.closest<HTMLElement>('[role="menuitem"]') ?? row,
    ),
  ),
];
async function chooseRequest(n: number) {
  const trigger = () => side()?.querySelector<HTMLElement>('[data-trace-requests]');
  await until(() => Boolean(trigger()));
  await press(trigger());
  await until(() => runRows().length >= n);
  await press(runRows().at(-n));
  await until(() => runRows().length === 0);
}

it('clears the Compare return when changing requests in Trace without growing browser history', async () => {
  const { world, ids } = await threeRuns();
  const [first, second] = ids;
  if (!first || !second) throw new Error('Two runs required');
  remember(
    world.sessionId,
    [
      { kind: 'run', runId: first },
      { kind: 'run', runId: second },
    ],
    `run:${first}`,
  );
  const compare = {
    sourceRunIds: ids,
    pickedRunIds: [first, second],
    diffMode: true,
    filterQuery: 'writer',
  };
  const params = new URLSearchParams({
    panel: 'run',
    run: first,
    trace: 'true',
    compare: JSON.stringify(compare),
  });
  const shell = await open(world, `/sessions/${world.sessionId}?${params}`);
  await until(() => selectedName() === W.run);
  expect(search(shell).compare).toEqual(compare);
  const length = shell.history.length;
  await chooseRequest(2);
  expect(search(shell).run).toBe(second);
  expect(search(shell).compare).toBeUndefined();
  expect(shell.history.length).toBe(length);
});

it('lets the reader select a prior request from a single Trace while a newer request runs', async () => {
  const { world, ids } = await threeRuns();
  const shell = await open(world, `/sessions/${world.sessionId}?panel=run&run=${ids[0]}`);
  await until(() => selectedName() === W.run);
  await chooseRequest(2);
  await until(() => search(shell).run === ids[1]);
  expect(tabNames()).toEqual([W.run]);
  expect(search(shell)).toMatchObject({ panel: 'run', run: ids[1] });
});

it('진행 중인 실행의 탭이 열려 있다 → 그 탭의 아이콘 자리에 실행의 상태 표시가 있고, 접근 이름은 "실행 #1"이며 상태는 탭의 설명이다', async () => {
  const { world, runId } = await quietRun();
  remember(world.sessionId, [{ kind: 'run', runId }], `run:${runId}`);
  await open(world, `/sessions/${world.sessionId}`);
  await until(() => Boolean(tabNamed(W.run)?.querySelector('[data-slot="tabs-closable-mark"]')));
  const tab = tabNamed(W.run);
  expect(tab?.querySelector('[data-slot="tabs-closable-mark"] [data-presence]')).not.toBeNull();
  expect(tab?.getAttribute('aria-description')).toBe(messages.Presence.state.working);
});

it('offers the current run in Trace whether or not it already has a tab', async () => {
  const world = await createShellWorld();
  const first = await world.startRun();
  await world.releaseReplies();
  await world.runReaches(first, ['succeeded']);
  const second = await world.startRun();
  await world.working(second, 1);
  remember(
    world.sessionId,
    [
      { kind: 'run', runId: first },
      { kind: 'run', runId: second },
    ],
    `run:${first}`,
  );
  await open(world, `/sessions/${world.sessionId}`);
  await until(() => selectedName() === W.run);
  await press(maximizeButton());
  await until(() => presentation() === 'maximized');
  await until(() => Boolean(runRecord()));
  const line = () => side()?.querySelector('[data-testid="run-active-elsewhere"]') ?? null;
  expect(line()?.textContent).toContain('Back to current work');
  await press(line() as HTMLElement);
  await until(() => !line());
  expect(tabNames()).toEqual([W.run]);
});

const changesChip = () =>
  composer()?.querySelector<HTMLButtonElement>('button[data-testid="run-changes-chip"]');

it('활동 바의 변경 칩에서 전체 검토를 연다 → 변경 탭이 보이는 동안 칩은 없다 → 패널을 닫으면 포커스는 패널 여닫기 버튼으로 간다', async () => {
  const { world, runId } = await quietRun({ folder: true });
  // The run changed one file of the conversation's copy.
  const workspaces = giveCopy(world);
  workspaces.changes = async () => ({
    files: [{ path: 'notes.md', status: 'modified', additions: 1, deletions: 0 }],
    unavailable: false,
  });
  const shell = await open(world, `/sessions/${world.sessionId}`);
  await until(() => Boolean(changesChip()));
  const chip = changesChip();
  expect(chip?.textContent).toContain('+1');
  expect(chip?.textContent).not.toContain('−0');
  await press(chip);
  const popup = document.getElementById(chip?.getAttribute('aria-controls') ?? '');
  const review = [...(popup?.querySelectorAll('a') ?? [])].find(
    (link) => link.textContent === messages.Widgets.reviewAll,
  );
  await press(review);
  await until(() => selectedName() === W.changes);
  expect(search(shell)).toMatchObject({ panel: 'changes', review: true, scope: 'run', runId });
  expect(search(shell).file).toBeUndefined();
  expect(presentation()).toBe('beside');
  await until(() => !changesChip());
  expect(popup?.isConnected).toBe(false);
  expect(composer()?.querySelector('[data-testid="run-changes-chip"]')).toBeNull();

  await key(document.activeElement ?? document.body, TOGGLE_KEY);
  await until(() => presentation() === 'closed');
  expect(presentation()).toBe('closed');
  expect(document.activeElement).toBe(toggleButton());
  // Closed, the changes tab is not on screen: the chip is back.
  await until(() => Boolean(changesChip()));
  expect(changesChip()?.getAttribute('aria-expanded')).toBe('false');
});

it('활동 바에서 추가 조회 없이 실행의 변경 파일을 열고 Escape로 돌아가거나 고른 파일을 검토한다', async () => {
  const { world, runId } = await quietRun({ folder: true });
  const changes = vi.fn(async () => ({
    files: [
      { path: 'notes.md', status: 'modified', additions: 1, deletions: 0 },
      { path: 'docs/draft #1.md', status: 'added', additions: 3, deletions: 0 },
    ],
    unavailable: null,
  }));
  giveCopy(world).changes = changes;
  const shell = await open(world, `/sessions/${world.sessionId}`);
  await until(() => Boolean(changesChip()));
  const trigger = changesChip();
  const reads = changes.mock.calls.length;
  await press(trigger);
  const picker = () => document.getElementById(trigger?.getAttribute('aria-controls') ?? '');
  expect(picker()?.textContent).toContain(messages.Widgets.changesProvisional);
  expect(picker()?.textContent).toContain('notes.md');
  const draft = () => picker()?.querySelector<HTMLElement>('a[title="docs/draft #1.md"]');
  expect(draft()?.textContent).toContain('+3');
  await act(async () => draft()?.focus());
  await key(document.activeElement ?? document.body, { key: 'Escape' });
  await until(() => document.activeElement === trigger);
  expect(document.activeElement).toBe(trigger);
  expect(trigger?.getAttribute('aria-expanded')).toBe('false');

  await press(trigger);
  expect(changes).toHaveBeenCalledTimes(reads);
  await press(draft());
  await until(() => selectedName() === W.changes);
  expect(pathname(shell)).toBe(`/sessions/${world.sessionId}`);
  expect(search(shell)).toMatchObject({
    panel: 'changes',
    review: true,
    scope: 'run',
    runId,
    file: 'docs/draft #1.md',
  });
  expect(picker()).toBeNull();
  expect(composer()?.querySelector('[data-testid="run-changes-chip"]')).toBeNull();
});

it('실행이 끝나면 활동 바는 접히고 현황의 변경 요약에서 해당 실행의 검토를 연다', async () => {
  const { world, runId } = await quietRun({ folder: true });
  giveCopy(world).changes = async () => ({
    files: [{ path: 'notes.md', status: 'modified', additions: 8, deletions: 3 }],
    unavailable: null,
  });
  const shell = await open(world, `/sessions/${world.sessionId}`);
  await until(() => Boolean(changesChip()));
  await act(async () => {
    await world.releaseReplies();
    await world.runReaches(runId, ['succeeded']);
  });
  const overview = () =>
    document.querySelector<HTMLElement>('[data-testid="session-summary-trigger"]');
  await until(() => !changesChip());
  expect(changesChip()).toBeFalsy();
  expect(document.querySelector('[data-activity-bar]')?.getAttribute('data-state')).toBe('none');
  await press(overview());
  const changes = () => document.querySelector('[data-overview-widget="changes"]');
  await until(() => Boolean(changes()?.textContent?.includes('+8')));
  expect(changes()?.textContent).toContain('−3');
  await press(buttons(messages.Widgets.overview.openChanges, changes())[0]);
  await until(() => selectedName() === W.changes);
  expect(search(shell)).toMatchObject({ panel: 'changes', review: true, scope: 'run', runId });
});

it('자리가 없어 변경 탭이 선택된 패널이 물러남이다 → 변경 탭이 화면에 없으니 활동 바의 변경 칩이 있다', async () => {
  const { world } = await quietRun({ folder: true });
  const workspaces = giveCopy(world);
  workspaces.changes = async () => ({
    files: [{ path: 'notes.md', status: 'modified', additions: 1, deletions: 0 }],
    unavailable: false,
  });
  const shell = await open(world, `/sessions/${world.sessionId}?panel=changes`, NARROW);
  expect(presentation()).toBe('withdrawn');
  expect(search(shell).panel).toBe('changes');
  await until(() => Boolean(changesChip()));
  expect(changesChip()).toBeTruthy();
  expect(presentation()).toBe('withdrawn');
});

// --- restoring, and what restoring never brings back -------------------------------------------

it('대화 A의 파일 탭에서 트리를 걸러 보고 있다 → 사이드바에서 대화 B로 갔다가 대화 A로 돌아온다 → 되살린 파일 탭의 트리는 처음 연 것처럼 시작한다', async () => {
  const world = await createShellWorld({ folder: true });
  const other = await world.createConversation('Other');
  const shell = await open(world, `/sessions/${world.sessionId}?panel=files`);
  await until(() => selectedName() === W.files);
  await act(async () => updateTreeState(world.sessionId, { query: 'src', resultsOn: true }));
  expect(treeState(world.sessionId).query).toBe('src');

  await sidebarLink(shell, other);
  await sidebarLink(shell, world.sessionId);
  await until(() => selectedName() === W.files);

  expect(tabNames()).toEqual([W.files]);
  expect(treeState(world.sessionId)).toBe(FRESH_TREE);
});

it('대화 A의 기억은 파일 · 실행 #1 탭과 실행 #1 선택이 있는 열린 패널이다 → 사이드바에서 대화 A를 연다 → 패널이 옆으로 열리고 파일 · 실행 #1 탭이 이 순서로 있으며 실행 #1이 선택돼 있다', async () => {
  const { world, runId } = await quietRun();
  const other = await world.createConversation('Other');
  remember(world.sessionId, [{ kind: 'files' }, { kind: 'run', runId }], `run:${runId}`);
  const shell = await open(world, `/sessions/${other}`);
  expect(presentation()).toBe('closed');

  await sidebarLink(shell, world.sessionId);
  await until(() => selectedName() === W.run);

  expect(presentation()).toBe('beside');
  expect(tabNames()).toEqual([W.files, W.run]);
  expect(search(shell)).toMatchObject({ panel: 'run', run: runId });
});

it('대화 A에서 패널이 넓힘이다 → 사이드바에서 대화 B로 갔다가 대화 A로 돌아온다 → 넓힘은 되살아나지 않고 옆이다', async () => {
  const { world } = await quietRun();
  const other = await world.createConversation('Other');
  const shell = await open(world, `/sessions/${world.sessionId}`);
  await openRunTab();
  await press(maximizeButton());
  expect(presentation()).toBe('maximized');

  await sidebarLink(shell, other);
  expect(presentation()).toBe('closed');
  await sidebarLink(shell, world.sessionId);
  await until(() => selectedName() === W.run);

  expect(presentation()).toBe('beside');
});

it('자리가 없고 대화 A에서 서랍이 떠 있다 → 사이드바에서 대화 B로 갔다가 대화 A로 돌아온다 → 패널은 물러남이고 서랍은 뜨지 않으며 주소는 panel=run을 갖는다', async () => {
  const { world } = await quietRun();
  const other = await world.createConversation('Other');
  const shell = await open(world, `/sessions/${world.sessionId}`, NARROW);
  await openRunTab();
  expect(presentation()).toBe('drawer');

  await sidebarLink(shell, other);
  await sidebarLink(shell, world.sessionId);
  await until(() => search(shell).panel === 'run');

  expect(presentation()).toBe('withdrawn');
  expect(search(shell).panel).toBe('run');
  expect(toggleButton()?.getAttribute('aria-pressed')).toBe('false');
});

it('자리가 없어 패널이 물러남이다 → 틀이 주소를 바꿔 쓰고, 설정을 열고 닫는다 → 서랍은 뜨지 않는다', async () => {
  const { world, runId } = await quietRun();
  // The address names a run this conversation does not have: once the run list answers, the
  // frame rewrites it to the newest run on its own.
  const shell = await open(
    world,
    `/sessions/${world.sessionId}?panel=run&run=run_elsewhere`,
    NARROW,
  );
  expect(presentation()).toBe('withdrawn');
  await until(() => search(shell).run === runId);
  expect(search(shell).run).toBe(runId);
  expect(presentation()).toBe('withdrawn');

  await press(buttons(W.settings).find(operable));
  await until(() => search(shell).settings !== undefined);
  expect(search(shell).settings).toBeDefined();
  expect(presentation()).toBe('withdrawn');
  await key(document.activeElement ?? window, { key: 'Escape' });
  await until(() => search(shell).settings === undefined);

  expect(presentation()).toBe('withdrawn');
});

// --- what a tab draws ---------------------------------------------------------------------------

it('되살렸지만 아직 고르지 않은 탭은 고를 때까지 그리지 않는다', async () => {
  const { world, runId } = await quietRun();
  remember(world.sessionId, [{ kind: 'files' }, { kind: 'run', runId }], 'files');
  await open(world, `/sessions/${world.sessionId}`);
  await until(() => selectedName() === W.files);
  expect(tabNames()).toEqual([W.files, W.run]);
  await settle();

  expect(document.querySelector('[data-testid="run-monitor"]')).toBeNull();

  await press(tabNamed(W.run));
  await until(() => Boolean(runRecord()));
  expect(runRecord()).not.toBeNull();
});

it('닫았다가 다시 연 실행 탭은 처음 연 것처럼 시작한다', async () => {
  const { world } = await quietRun();
  await open(world, `/sessions/${world.sessionId}`);
  await openRunTab();
  const openTrace = () =>
    document.querySelector<HTMLButtonElement>('[data-session-trace-toggle]') ?? undefined;
  const timeline = () => buttons(W.byAgent, side()).find(operable);
  await until(() => Boolean(openTrace()));
  await press(openTrace());
  await until(() => Boolean(buttons('Timeline', side()).find(operable)));
  await press(buttons('Timeline', side()).find(operable));
  await until(() => Boolean(timeline()));
  await press(timeline());
  expect(timeline()?.getAttribute('aria-selected')).toBe('true');

  await key(selectedTab() as HTMLElement, { key: 'Delete' });
  expect(tabNames()).toEqual([]);
  await openRunTab();
  await until(() => selectedName() === W.run);
  await until(() => Boolean(openTrace()));
  await press(openTrace());
  await until(() => Boolean(side()?.querySelector('[data-testid="run-summary-tab"]')));
  expect(timeline()).toBeUndefined();
  expect(
    side()?.querySelector('[data-testid="run-summary-tab"]')?.getAttribute('aria-selected'),
  ).toBe('true');
});

it('follows the next request in one Trace tab, pins a selected request, and returns to live work', async () => {
  const { world, runId: first } = await quietRun();
  const shell = await open(world, `/sessions/${world.sessionId}`);
  const trace = () =>
    document.querySelector<HTMLButtonElement>('[data-session-trace-toggle]') ?? undefined;
  await until(() => Boolean(trace()));
  await press(trace());
  expect(search(shell)).toMatchObject({ run: first, trace: true });

  await world.releaseReplies();
  await world.runReaches(first, ['succeeded']);
  const second = await world.startRun();
  await world.working(second, 1);
  await until(() => search(shell).run === second);
  expect(search(shell)).toMatchObject({ run: second, trace: true });
  expect(tabNames()).toEqual([messages.SessionPanel.trace]);
  expect(document.querySelector('[data-testid="turn-run"], [data-panel-link]')).toBeNull();
  expect(buttons(messages.Compare.heading, side())).toHaveLength(0);

  await press(side()?.querySelector<HTMLElement>('[data-trace-requests]') ?? undefined);
  await until(() => runRows().length === 2);
  expect(runRows().map((row) => row.querySelector('time')?.dateTime)).toHaveLength(2);
  expect(
    runRows().every(
      (row) => row.querySelector('time')?.dateTime && !/Run #\d/.test(readText(row) ?? ''),
    ),
  ).toBe(true);
  await press(runRows().at(-1));
  await until(() => search(shell).run === first);
  await world.releaseReplies();
  await world.runReaches(second, ['succeeded']);
  const third = await world.startRun();
  await world.working(third, 1);
  const current = () => buttons('Back to current work').find(operable);
  await until(() => Boolean(current()));
  expect(search(shell)).toMatchObject({ run: first, trace: true });
  expect(tabNames()).toEqual([messages.SessionPanel.trace]);
  await press(current());
  await until(() => search(shell).run === third);
  expect(search(shell)).toMatchObject({ run: third, trace: true });
});

it('실행 #1 탭이 선택돼 있고 실행 #2가 진행 중이다 → 실행 #2가 끝나고 실행 #3이 시작한다 → 탭이 열리거나 닫히지 않고 선택도 패널의 상태도 바뀌지 않는다', async () => {
  const world = await createShellWorld();
  const first = await world.startRun();
  await world.releaseReplies();
  await world.runReaches(first, ['succeeded']);
  const second = await world.startRun();
  await world.working(second, 1);
  const shell = await open(world, `/sessions/${world.sessionId}`);
  await openRunTab(1);
  expect(presentation()).toBe('beside');
  const before = { ...search(shell) };

  await world.releaseReplies();
  await world.runReaches(second, ['succeeded']);
  const third = await world.startRun();
  await world.working(third, 1);
  // The page has learned of the third run: its answer row is in the conversation.
  await until(() => !!document.querySelector(`[data-testid="run-card-${third}"]`));
  expect(document.querySelector('[data-testid="turn-run"]')).toBeNull();

  expect(tabNames()).toEqual([W.run]);
  expect(selectedName()).toBe(W.run);
  expect(presentation()).toBe('beside');
  expect(search(shell)).toEqual(before);
});

it('방금 시작한 실행을 가리키는 주소로 들어왔고 실행 목록이 아직 답하지 않았다 → 탭은 그 실행을 보이고 이름은 "실행"이다', async () => {
  const world = await createShellWorld();
  const release = world.holdListings();
  const runId = await world.startRun();
  const shell = await open(world, `/sessions/${world.sessionId}?panel=run&run=${runId}`);
  await until(() => tabNames().length > 0);

  expect(tabNames()).toEqual([W.run]);
  expect(search(shell).run).toBe(runId);

  await act(async () => release());
  await until(() => selectedName() === W.run);
  expect(selectedName()).toBe(W.run);
});

// --- the drawer ---------------------------------------------------------------------------------

it('자리가 없고 패널이 닫힘이다 → "실행 #1"을 누른다 → 패널이 서랍으로 뜨고, 대화는 어두워진 채 조작을 받지 않으며, 상단 줄은 조작할 수 있다', async () => {
  const { world } = await quietRun();
  await open(world, `/sessions/${world.sessionId}`, NARROW);
  await openRunTab();

  expect(presentation()).toBe('drawer');
  expect(document.querySelector('[data-slot="side-panel-scrim"]')).not.toBeNull();
  expect(main()?.hasAttribute('inert')).toBe(true);
  expect(operable(toggleButton() as HTMLElement)).toBe(true);
  expect(toggleButton()?.getAttribute('aria-pressed')).toBe('true');
});

it('"실행 #1"을 눌러 연 서랍에 포커스가 있다 → Escape → 패널은 닫힘이 되고 탭은 남으며 포커스는 "실행 #1"로 돌아오고 주소는 compose다', async () => {
  const { world } = await quietRun();
  const shell = await open(world, `/sessions/${world.sessionId}`, NARROW);
  const link = toggleButton();
  await openRunTab();
  expect(presentation()).toBe('drawer');
  expect(side()?.contains(document.activeElement)).toBe(true);

  await key(document.activeElement as HTMLElement, { key: 'Escape' });

  expect(presentation()).toBe('closed');
  expect(document.activeElement).toBe(link);
  expect(search(shell).compose).toBe(true);
  await press(toggleButton());
  expect(tabNames()).toEqual([W.run]);
});

// --- addresses that arrive, per-conversation state, and the entry ----------------------------

it('패널이 넓힘이고 응답을 기다리는 실행 #1의 탭이 선택돼 있다 → 이 대화의 결정 알림(운영체제 알림)을 누른다 → 탭은 더 열리지 않고 넓히기가 풀리며 지금 필요한 것이 보이고 주소의 respond는 쓰고 버려진다', async () => {
  const world = await createShellWorld();
  const runId = await world.startRun({ ask: true });
  await world.runReaches(runId, ['awaiting_user']);
  const shell = await open(world, `/sessions/${world.sessionId}`);
  await openRunTab();
  await press(maximizeButton());
  expect(presentation()).toBe('maximized');

  // The notification's entry carries this entry's state (with the frame's own mark) plus
  // `corralEntry: 'outside'`.
  await shell.arriveFromOutside(`/sessions/${world.sessionId}?panel=run&run=${runId}&respond=true`);
  await until(() => presentation() === 'beside');

  expect(presentation()).toBe('beside');
  expect(tabNames()).toEqual([W.run]);
  expect(selectedName()).toBe(W.run);
  await until(() => search(shell).respond === undefined);
  expect(search(shell).respond).toBeUndefined();
  expect(search(shell)).toMatchObject({ panel: 'run', run: runId });
  await until(trayFocused);
  expect(trayFocused()).toBe(true);
});

it('폴더가 연결된 같은 프로젝트에서 대화 A의 변경 탭이 검토 중이다 → 사이드바로 변경 탭이 되살아나되 선택되지 않은 대화 B에 가서 변경 탭을 고른다 → B의 주소에 A의 검토 상태가 실리지 않는다', async () => {
  const world = await createShellWorld({ folder: true });
  const other = await world.createConversation('Other');
  remember(world.sessionId, [{ kind: 'changes' }], 'changes');
  remember(other, [{ kind: 'changes' }, { kind: 'files' }], 'files');
  const shell = await open(world, `/sessions/${world.sessionId}`);
  await until(() => selectedName() === W.changes);
  // In A, the 변경 tab goes to a review of the session's copy (an in-app link).
  await act(async () => {
    void shell.router.navigate({
      to: '/sessions/$sessionId',
      params: { sessionId: world.sessionId },
      search: { panel: 'changes', review: true, scope: 'session', file: 'a.md' } as never,
    });
  });
  await settle();
  expect(search(shell)).toMatchObject({ panel: 'changes', review: true });

  await sidebarLink(shell, other);
  await until(() => selectedName() === W.files);
  expect(tabNames()).toEqual([W.changes, W.files]);
  await press(tabNamed(W.changes));
  await until(() => search(shell).panel === 'changes');

  expect(search(shell).panel).toBe('changes');
  expect(search(shell).review).toBeUndefined();
  expect(search(shell).scope).toBeUndefined();
  expect(search(shell).file).toBeUndefined();
});

it('실행 #1 탭이 결과 보기에 있고 패널이 옆이다 → 패널을 닫았다가 다시 연다 → 주소와 탭은 결과 보기를 지킨다', async () => {
  const { world, runId } = await quietRun();
  remember(world.sessionId, [{ kind: 'run', runId }], `run:${runId}`);
  const shell = await open(world, `/sessions/${world.sessionId}`);
  await until(() => selectedName() === W.run);
  await act(async () => {
    void shell.router.navigate({
      to: '/sessions/$sessionId',
      params: { sessionId: world.sessionId },
      search: { panel: 'run', run: runId, view: 'results' } as never,
    });
  });
  await settle();
  expect(search(shell)).toMatchObject({ panel: 'run', run: runId, view: 'results' });
  await until(() => resultsShown());
  expect(resultsShown()).toBe(true);

  await press(toggleButton());
  expect(presentation()).toBe('closed');
  await press(toggleButton());

  expect(presentation()).toBe('beside');
  expect(search(shell)).toMatchObject({ panel: 'run', run: runId, view: 'results' });
  await until(() => resultsShown());
  expect(resultsShown()).toBe(true);
});

it('changes requests without leaking the old result selection to the new Trace', async () => {
  const { world, ids } = await threeRuns();
  const shell = await open(
    world,
    `/sessions/${world.sessionId}?panel=run&run=${ids[0]}&view=results`,
  );
  await until(resultsShown);
  await chooseRequest(2);
  await until(() => search(shell).run === ids[1]);
  expect(search(shell).view).not.toBe('results');
  expect(tabNames()).toEqual([W.run]);
});

it('대화의 기억은 실행 #1 탭이 있는 열린 패널이다 → 다른 화면에서 respond 주소로 들어오고 작업 영역의 폭은 그 뒤에 잰다 → 패널은 기억대로 옆이고 기억은 남는다', async () => {
  const { world, runId } = await quietRun();
  remember(world.sessionId, [{ kind: 'run', runId }], `run:${runId}`);
  const shell = await mountShell(
    world,
    [`/projects/${world.projectId}`, `/sessions/${world.sessionId}?respond=true`],
    { width: null },
  );
  cleanups.push(() => shell.unmount());
  await settle();

  await shell.setWidth(WIDE);
  await until(() => presentation() === 'beside');

  expect(presentation()).toBe('beside');
  expect(tabNames()).toEqual([W.run]);
  expect(window.localStorage.getItem(panelMemoryKey(world.sessionId))).toContain(runId);
});

it('자리가 없어 실행 #1 탭이 서랍으로 떠 있다 → 머리에 넓히기가 없다', async () => {
  const { world } = await quietRun();
  await open(world, `/sessions/${world.sessionId}`, NARROW);
  await openRunTab();

  expect(presentation()).toBe('drawer');
  expect(maximizeButton()).toBeUndefined();
});

it.each([
  ['"+"', () => buttons(W.add, side())[0]],
  ['넓히기', () => maximizeButton()],
] as const)(
  '실행 #1 탭 하나만 열려 있고 포커스가 머리의 %s에 있다 → 그 탭을 가운데 버튼으로 닫는다 → 머리의 조작이 사라지고 포커스는 대화의 입력란으로 간다',
  async (_name, control) => {
    const { world, runId } = await quietRun();
    remember(world.sessionId, [{ kind: 'run', runId }], `run:${runId}`);
    await open(world, `/sessions/${world.sessionId}`);
    await until(() => selectedName() === W.run);
    const target = control() as HTMLElement;
    await act(async () => target.focus());
    expect(document.activeElement).toBe(target);

    await middleClick(tabNamed(W.run) as HTMLElement);

    expect(tabNames()).toEqual([]);
    expect(target.isConnected).toBe(false);
    expect(document.activeElement).toBe(composer()?.querySelector('textarea'));
  },
);

it('파일 · 실행 #1 탭이 열려 있고 실행 #1 탭이 선택돼 있다 → 트레이스을 누르고, 입력란에 들어가 파일 탭을 가운데 버튼으로 닫는다 → 포커스는 누른 때 그 탭으로 갔고, 닫은 뒤에는 입력란에 그대로 있다', async () => {
  const { world, runId } = await quietRun();
  remember(world.sessionId, [{ kind: 'files' }, { kind: 'run', runId }], `run:${runId}`);
  await open(world, `/sessions/${world.sessionId}`);
  await until(() => selectedName() === W.run);

  await press(tabNamed(W.run));
  expect(document.activeElement).toBe(tabNamed(W.run));
  const input = composer()?.querySelector('textarea') as HTMLTextAreaElement;
  await act(async () => input.focus());
  await middleClick(tabNamed(W.files) as HTMLElement);

  expect(tabNames()).toEqual([W.run]);
  expect(document.activeElement).toBe(input);
});

// --- what the removed file viewer's tests pinned ----------------------------------------------

/** Types into the conversation's input as a person does: the field's own value, then input. */
async function typeDraft(text: string) {
  const input = composer()?.querySelector('textarea') as HTMLTextAreaElement;
  await act(async () => {
    input.focus();
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    setter?.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
  return input;
}
const draft = () => (composer()?.querySelector('textarea') as HTMLTextAreaElement | null)?.value;

it.each(['Then check keyboard access', 'Check the color contrast'])(
  'shows a request before preparation returns and keeps a new draft of "%s" through confirmation',
  async (next) => {
    const world = await createShellWorld();
    const ready = Promise.withResolvers<void>();
    const prepare = world.transport.prepareRun;
    world.transport.prepareRun = async (...args) => {
      await ready.promise;
      return prepare(...args);
    };
    await open(world, `/sessions/${world.sessionId}`);
    const input = await typeDraft('Check the color contrast');
    const timeline = () => document.querySelector('[data-testid="chat-timeline"]');
    await key(input, { key: 'Enter' });
    expect(timeline()?.textContent).toContain('Check the color contrast');
    expect(draft()).toBe('');
    await typeDraft(next);
    expect(draft()).toBe(next);
    await act(async () => ready.resolve());
    await until(() => !!timeline()?.querySelector('[data-testid^="entry-"]'));
    expect(timeline()?.textContent?.match(/Check the color contrast/g)).toHaveLength(1);
    expect(draft()).toBe(next);
  },
);

it('restores the original draft and removes the tentative message on preparation refusal', async () => {
  const world = await createShellWorld();
  const ready = Promise.withResolvers<void>();
  world.transport.prepareRun = async () => {
    await ready.promise;
    return {
      ready: false,
      problems: [{ code: 'RESOURCE_CAPACITY', field: 'model', message: 'No capacity' }],
    };
  };
  await open(world, `/sessions/${world.sessionId}`);
  const input = await typeDraft('Check this request');
  const timeline = () => document.querySelector('[data-testid="chat-timeline"]');
  await key(input, { key: 'Enter' });
  expect(timeline()?.textContent).toContain('Check this request');
  await act(async () => ready.resolve());
  await until(() => draft() === 'Check this request');
  expect(timeline()?.textContent).not.toContain('Check this request');
});

it('attaches a paste beyond the remaining budget and preserves the draft on refusal', async () => {
  const world = await createShellWorld();
  await open(world, `/sessions/${world.sessionId}`);
  const input = composer()?.querySelector('textarea') as HTMLTextAreaElement;
  const paste = async (text: string) => {
    const event = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', {
      value: { getData: (type: string) => (type === 'text/plain' ? text : '') },
    });
    await act(async () => input.dispatchEvent(event));
    return event.defaultPrevented;
  };
  await typeDraft('Keep this draft.');
  expect(await paste('x'.repeat(21_000))).toBe(true);
  expect(draft()).toBe('Keep this draft.');
  expect(composer()?.textContent).toContain('pasted-text.txt');
  expect(world.commands).toHaveLength(0);

  expect(await paste('한'.repeat(22_000))).toBe(true);
  expect(draft()).toBe('Keep this draft.');
  expect(composer()?.textContent).toContain('64 KiB');
  expect(composer()?.textContent?.match(/pasted-text\.txt/g)).toHaveLength(1);
});

it('opens the redacted diagnostic summary as an editable new conversation draft', async () => {
  const world = await createShellWorld();
  const mounted = await open(world, `/sessions/${world.sessionId}?settings=about`);
  const start = () => buttons('Start investigation draft')[0];
  await until(() => Boolean(start()));
  await press(start());
  await until(() => Boolean(draft()?.startsWith('Corral diagnostics')));
  expect(mounted.router.state.location.pathname).not.toBe(`/sessions/${world.sessionId}`);
  expect(draft()).toContain('Server: Browser demo');
  expect(draft()).not.toMatch(/demo:\/\/|\/home\/|token|secret/i);
  await typeDraft('Review these diagnostics before sending.');
  expect(draft()).toBe('Review these diagnostics before sending.');
  expect(world.commands).toHaveLength(0);
});

it('shares preview lifecycle reads between the panel and Overview and distinguishes read failure', async () => {
  const world = await createShellWorld({ server: true });
  const workspaces = world.services.workspaces;
  if (!workspaces) throw new Error('workspaces client missing');
  let items: WorkspacePreview[] = [];
  let readFailed = false;
  let changed = () => {};
  const read = vi.fn(async () => {
    if (readFailed) throw new Error('preview list unavailable');
    return items;
  });
  workspaces.previews = read;
  workspaces.watchPreviews = (_session, handlers) => {
    let active = true;
    changed = handlers.changed;
    queueMicrotask(() => {
      if (active) handlers.changed();
    });
    return () => {
      active = false;
      changed = () => {};
    };
  };
  await open(world, `/sessions/${world.sessionId}`);
  await settle();
  expect(read).toHaveBeenCalledTimes(1);

  items = [
    {
      leaseId: 'local_preview',
      sessionId: world.sessionId,
      kind: 'service',
      owner: { kind: 'user' },
      provenance: 'live_worktree',
      state: 'ready',
      path: '/fixture.html?token=private-query#private-fragment',
      url: 'http://127.0.0.2:4100/fixture.html',
      origin: 'http://127.0.0.2:4100',
      createdAt: '2026-11-10T00:00:00.000Z',
    },
  ];
  await act(async () => changed());
  await press(toggleButton());
  expect(side()?.textContent).toContain('fixture.html');
  expect(side()?.textContent).toContain(messages.Preview.ownerUser);
  expect(side()?.textContent).toContain(messages.Preview.liveWorktree);
  expect(side()?.querySelector('[title="/fixture.html"]')).not.toBeNull();
  expect(side()?.innerHTML).not.toMatch(/private-query|private-fragment/);
  await press(document.querySelector<HTMLElement>('[data-testid="session-summary-trigger"]'));
  const overview = () => document.querySelector('[data-testid="session-summary-popup"]');
  expect(overview()?.textContent).toContain('fixture.html');
  expect(overview()?.querySelector('[title="/fixture.html"]')).not.toBeNull();
  expect(overview()?.innerHTML).not.toMatch(/private-query|private-fragment/);
  expect(read).toHaveBeenCalledTimes(2);

  readFailed = true;
  await act(async () => changed());
  expect(overview()?.textContent).toContain(messages.Preview.readFailed);
  expect(overview()?.textContent).not.toContain('fixture.html');
  readFailed = false;
  items = [];
  await act(async () => changed());
  expect(side()?.textContent).not.toContain('fixture.html');
  expect(side()?.textContent).not.toContain(messages.Preview.readFailed);
  expect(read).toHaveBeenCalledTimes(4);
});

it('대화 입력란에 쓰던 글이 있고 실행 #1 탭이 옆에 있다 → 넓히기, 옆으로, 패널 닫기 → 쓰던 글은 그대로다', async () => {
  const { world } = await quietRun();
  await open(world, `/sessions/${world.sessionId}`);
  await openRunTab();
  await typeDraft('half a request');
  expect(draft()).toBe('half a request');

  await press(maximizeButton());
  expect(presentation()).toBe('maximized');
  expect(draft()).toBe('half a request');
  await press(maximizeButton());
  expect(presentation()).toBe('beside');
  expect(draft()).toBe('half a request');
  await press(toggleButton());
  expect(presentation()).toBe('closed');

  expect(draft()).toBe('half a request');
});

it('자리가 없어 실행 #1 탭이 서랍으로 떠 있다 → 어두워진 대화를 누른다 → 서랍이 닫히고 패널은 닫힘이며 탭은 남는다', async () => {
  const { world } = await quietRun();
  await open(world, `/sessions/${world.sessionId}`, NARROW);
  await openRunTab();
  expect(presentation()).toBe('drawer');

  await press(document.querySelector<HTMLElement>('[data-slot="side-panel-scrim"]'));

  expect(presentation()).toBe('closed');
  await press(toggleButton());
  expect(tabNames()).toEqual([W.run]);
});

it('자리가 없어 실행 #1 탭이 서랍으로 떠 있고 그 머리의 "+" 목록이 열려 있다 → Escape → 목록만 닫히고 서랍은 떠 있다', async () => {
  const { world } = await quietRun();
  await open(world, `/sessions/${world.sessionId}`, NARROW);
  await openRunTab();
  expect(presentation()).toBe('drawer');
  await press(buttons(W.add, side())[0]);
  await until(() => document.querySelectorAll('[role="menuitem"]').length > 0);
  expect(document.querySelectorAll('[role="menuitem"]').length).toBeGreaterThan(0);

  await key(document.activeElement ?? document.body, { key: 'Escape' });
  await until(() => document.querySelectorAll('[role="menuitem"]').length === 0);

  expect(document.querySelectorAll('[role="menuitem"]')).toHaveLength(0);
  expect(presentation()).toBe('drawer');
});

// --- the 변경 tab's front follows its address -------------------------------------------------

/** The view the 변경 tab shows. */
const changesView = () =>
  side()?.querySelector<HTMLElement>('[data-view]:not([hidden])')?.dataset.view ?? null;
const showChecks = async () => {
  await until(() => buttons(messages.Review.more, side()).length > 0);
  await chooseChanges(messages.ReviewFiles.menuChecks);
};
const chooseChanges = async (name: string) => {
  await press(buttons(messages.Review.more, side())[0]);
  const item = () =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (entry) => readText(entry) === name,
    );
  await until(() => Boolean(item()));
  await press(item());
};

/** The conversation has a copy of its folder (a worktree) in the folder-only world. */
function giveCopy(world: ShellWorld) {
  const workspaces = world.services.workspaces as unknown as Record<string, unknown>;
  workspaces.worktree = async () => ({
    sessionId: world.sessionId,
    bindingId: 'binding',
    copyGeneration: 1,
    baseCommit: 'base',
    createdAt: '2026-11-17T00:00:00Z',
    removedAt: null,
    reviewed: false,
    missing: false,
  });
  return workspaces;
}

async function followGit(shell: MountedShell, world: ShellWorld) {
  await act(async () => {
    void shell.router.navigate({
      to: '/sessions/$sessionId',
      params: { sessionId: world.sessionId },
      search: { panel: 'git' } as never,
    });
  });
  await settle();
  await until(() => selectedName() === W.changes && changesView() === 'git');
}

it('폴더가 연결된 대화에서 이 대화 안의 링크가 panel=git을 가리킨다 → 변경 탭이 열리고 Git 보기가 앞에 있으며 주소는 panel=git이다; 커밋할 것이 없으면 포커스는 변경 탭에 있다', async () => {
  const world = await createShellWorld({ server: true, folder: true });
  const shell = await open(world, `/sessions/${world.sessionId}`);
  await followGit(shell, world);

  expect(changesView()).toBe('git');
  expect(search(shell).panel).toBe('git');
  await until(() => document.activeElement === tabNamed(W.changes));
  expect(document.activeElement).toBe(tabNamed(W.changes));
});

it('폴더가 연결되고 스테이징한 것이 있는 대화에서 이 대화 안의 링크가 panel=git을 가리킨다 → 포커스는 커밋 메시지 입력에 있다', async () => {
  gitStaged.on = true;
  const world = await createShellWorld({ server: true, folder: true });
  const shell = await open(world, `/sessions/${world.sessionId}`);
  await followGit(shell, world);

  const commit = () => document.getElementById('git-commit-message');
  await until(() => Boolean(commit()) && document.activeElement === commit());
  expect(document.activeElement).toBe(commit());
});

it('폴더가 연결된 대화의 변경 탭에서 Git 보기를 손으로 고른다 → 주소는 panel=git이다', async () => {
  const world = await createShellWorld({ server: true, folder: true });
  remember(world.sessionId, [{ kind: 'changes' }], 'changes');
  const shell = await open(world, `/sessions/${world.sessionId}`);
  await until(() => buttons(messages.Review.more, side()).length > 0);

  await chooseChanges(messages.Git.title);
  await until(() => search(shell).panel === 'git');

  expect(search(shell).panel).toBe('git');
  expect(changesView()).toBe('git');
});

it('폴더가 연결되고 파일 · 변경 탭이 열려 있으며 변경 탭이 검사를 보인다 → 변경 탭을 닫고 "+"로 다시 연다 → 다시 연 변경 탭은 처음부터 검토를 보이고 검사를 거치지 않는다', async () => {
  const world = await createShellWorld({ folder: true });
  remember(world.sessionId, [{ kind: 'files' }, { kind: 'changes' }], 'changes');
  const shell = await open(world, `/sessions/${world.sessionId}`);
  await showChecks();
  await until(() => search(shell).panel === 'checks');
  await act(async () => tabNamed(W.changes)?.focus());
  await key(document.activeElement as HTMLElement, { key: 'Delete' });
  expect(tabNames()).toEqual([W.files]);

  const seen: (string | null)[] = [];
  const watch = new MutationObserver(() => seen.push(changesView()));
  watch.observe(document.body, { subtree: true, childList: true, attributes: true });
  cleanups.push(() => watch.disconnect());
  await press(buttons(W.add, side())[0]);
  await until(() => document.querySelectorAll('[role="menuitem"]').length > 0);
  await press(
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (item) => readText(item) === W.changes,
    ),
  );
  await until(() => selectedName() === W.changes && changesView() !== null);
  await settle();
  watch.disconnect();

  expect(changesView()).toBe('review');
  expect(seen.filter((view) => view === 'checks')).toEqual([]);
});

/** In a 변경 tab: 검사 first, then back to the review, as a person goes. */
async function checksThenReview() {
  await showChecks();
  await until(() => changesView() === 'checks');
  await press(
    buttons(messages.ReviewFiles.back, side()).find(
      (button) => button.tagName === 'BUTTON' && button.getAttribute('role') !== 'tab',
    ),
  );
  await until(() => changesView() === 'review');
  expect(changesView()).toBe('review');
}

async function answerReview({
  readOnlyPr = false,
  replaced = false,
  setup = false,
  scanned = false,
  failedLink = false,
} = {}) {
  const world = await createShellWorld({ folder: true, server: true });
  const { sessionId, projectId } = world;
  const first = await world.startRun();
  await world.releaseReplies();
  await world.runReaches(first, ['succeeded']);
  let last = first;
  if (!replaced) {
    last = await world.startRun();
    await world.releaseReplies();
    await world.runReaches(last, ['succeeded']);
  }
  const from = 'a'.repeat(40);
  const then = 'b'.repeat(40);
  const now = 'c'.repeat(40);
  const entry = (runId: string) => ({
    index: 1,
    text: runId === first ? 'Check checkout' : 'Check cart',
    reviewFindings: [],
    counterFindings: [],
    linkedChecks: [],
  });
  const changes = (past: boolean) => ({
    from,
    to: past ? then : now,
    unavailable: null,
    files: [
      {
        path: past ? 'checkout.ts' : 'cart.ts',
        status: 'added' as const,
        additions: null,
        deletions: null,
        binary: true,
        beforeBlob: null,
        afterBlob: 'd'.repeat(40),
        provenance: 'managed_agent' as const,
      },
    ],
  });
  const plan = wholeCopyPlan([planFile('cart.ts')]);
  const workspaces = world.services.workspaces;
  if (!workspaces) throw new Error('Missing workspace fixture');
  const copy = await workspaces.worktree(sessionId);
  const target = { ...plan.target, projectId, sessionId };
  const candidates = vi.fn(async () => ({
    bindingId: target.bindingId,
    checksRevision: 0,
    packageManager: 'pnpm' as const,
    candidates: [
      { name: 'test', argv: ['pnpm', 'run', 'test'] },
      { name: 'lint', argv: ['pnpm', 'run', 'lint'] },
      { name: 'bad', argv: ['pnpm', 'run', 'oops\nNew = other'] },
    ],
  }));
  const configure = vi.fn();
  if (setup) {
    const bound = await workspaces.binding(projectId);
    Object.assign(workspaces, {
      binding: async () => ({
        ...bound,
        projectId,
        bindingId: target.bindingId,
        checksRevision: 0,
        verifyCommands: [],
        path: 'project',
        isGit: true,
        missing: false,
      }),
      checkCandidates: candidates,
      configure,
    });
  }
  const scan = {
    verdict: 'pass' as const,
    files: 1,
    errors: 0,
    unsupported: 0,
    rules: [],
    findings: [],
  };
  const recordedAt = '2026-01-01T00:00:00Z';
  const current = { ...target, copyGeneration: replaced ? 2 : 1 };
  Object.assign(workspaces, {
    ...(failedLink ? { pullRequestPassive: async () => ({ kind: 'read_failed' }) } : {}),
    worktree: async () => ({
      ...copy,
      ...(setup ? { bindingId: target.bindingId } : {}),
      copyGeneration: current.copyGeneration,
    }),
    runResultBundle: async (_id: string, runId: string) =>
      resultBundle({
        sessionId,
        runId,
        target,
        ...(readOnlyPr && runId === first
          ? {
              source: 'pr_review' as const,
              reviewComparison: {
                baseTree: from,
                headTree: then,
                baseSha: '1'.repeat(40),
                headSha: '2'.repeat(40),
                mergeBase: '3'.repeat(40),
              },
              changes: { kind: 'snapshot' as const, from: then, to: then, files: [] },
            }
          : { changes: { kind: 'snapshot' as const, ...changes(runId === first) } }),
        criteria: {
          versionId: runId,
          candidateVersionId: null,
          rows: setup ? [{ ...entry(runId), isDefault: true }] : [entry(runId)],
          latestVerdict: null,
        },
        verdict: {
          runStatus: 'succeeded',
          retriedBeforeSuccess: false,
          unresolvedToolFailures: 0,
          changedFilesCount: 1,
          checks: { kind: 'unconfigured' },
          usageCompleteness: 'complete',
          evidenceAuthority: 'host_verified',
          nextAction: 'review_changes',
        },
      }),
    proofBrief: async () =>
      briefView({
        sessionId,
        baseTree: from,
        headTree: now,
        criteriaRef: { runId: last, versionId: last },
        latestVerdict: null,
        criteriaMatrix: criteriaBlock({ rows: [entry(last)] }),
        ...(setup
          ? {
              checksCompare: {
                kind: 'checks_compare',
                rows: [],
                ...(scanned
                  ? {
                      provenance: {
                        kind: 'observed',
                        sourceKind: 'structural_scan',
                        sourceId: 'scan',
                        recordedAt,
                        tree: now,
                      },
                      structural: {
                        sourceId: 'scan',
                        baseTree: from,
                        headTree: now,
                        recordedAt,
                        base: scan,
                        head: scan,
                        changes: { added: [], existing: [], resolved: [] },
                      },
                    }
                  : { provenance: { kind: 'unavailable', reason: 'not_run' } }),
              },
            }
          : {}),
      }),
    changes: async (_id: string, scope: { kind: string; runId?: string }) =>
      changes(scope.kind === 'run' && scope.runId === first),
    fileVersions: async () => ({ before: { kind: 'absent' }, after: { kind: 'binary' } }),
    wholeCopyPlan: async (_id: string, runId?: string) => {
      if (replaced && runId) throw new Error('Previous worktree');
      return { ...plan, target: current, copyTree: now, scope: { kind: 'whole_copy', runId } };
    },
  });
  const shell = await open(world, `/sessions/${sessionId}`);
  const answer = () => main()?.querySelector<HTMLElement>('[data-testid="run-result"]');
  await until(() => Boolean(answer()));
  const activateCompletion = async (runId: string) => {
    const run = await (
      workspaces.runResultBundle as (
        session: string,
        id: string,
      ) => Promise<ReturnType<typeof resultBundle>>
    )(sessionId, runId);
    if (run.changes.kind !== 'snapshot') throw new Error('Expected a comparison');
    const state = holdReview({
      ...run,
      evidence: true,
      notice: null,
      from: run.changes.from,
      to: run.changes.to,
    });
    await act(async () => {
      await shell.router.navigate({
        to: '/sessions/$sessionId',
        params: { sessionId },
        search: { panel: 'changes', review: true, scope: 'run', runId } as never,
        state: (prior) => ({ ...prior, ...state, corralEntry: 'outside' }),
      });
    });
    await settle();
  };
  return {
    shell,
    first,
    last,
    answer,
    workspaces,
    sessionId,
    candidates,
    configure,
    activateCompletion,
  };
}

const briefHeading = () => side()?.querySelector<HTMLElement>('[data-testid="review-evidence"] h3');
const lastBrief = () =>
  [...(main()?.querySelectorAll<HTMLElement>('[data-testid="run-result-brief"]') ?? [])].at(-1);

it('the desktop View menu opens the active session’s checks, changes and Brief', async () => {
  desktopShell.commands = [];
  const world = await createShellWorld({ server: true, folder: true });
  giveCopy(world);
  const shell = await open(world, `/sessions/${world.sessionId}`, NARROW);
  for (const [id, panel] of [
    ['panel:checks', 'checks'],
    ['panel:changes', 'changes'],
    ['view.brief', 'changes'],
  ] as const) {
    await act(async () => {
      for (const listener of [...(desktopShell.commands ?? [])]) listener(id);
    });
    await settle();
    expect(search(shell).panel).toBe(panel);
    expect(!!search(shell).brief).toBe(id === 'view.brief');
  }
});

it('keeps /review distinct and routes /brief to the same linked PR as the details card', async () => {
  const world = await createShellWorld({ server: true, folder: true });
  const copy = giveCopy(world);
  Object.assign(world.services, {
    automation: { prImages: async () => ({ originRepository: 'acme/widgets' }) },
  });
  const pullRequestPassive = vi.fn(async () => ({
    kind: 'open',
    branch: 'feature',
    base: 'main',
    head: 'a'.repeat(40),
    pr: { number: 12, url: 'https://github.com/acme/widgets/pull/12', title: 'Fix' },
  }));
  Object.assign(copy, { pullRequestPassive });
  const shell = await open(world, `/sessions/${world.sessionId}`, NARROW);
  const commands = registeredCommands();
  const command = commands.find((c) => c.slash === 'brief');
  expect(command?.shortcutId).toBe('view.brief');
  expect(command?.disabled).toBeFalsy();
  expect(commands.find((c) => c.slash === 'review')?.id).toBe('session:review');
  await act(async () => command?.run());
  await settle();
  expect(search(shell)).toMatchObject({
    panel: 'pr',
    repository: 'acme/widgets',
    pr: 12,
    prView: 'brief',
  });
  expect(presentation()).toBe('drawer');
  expect(pullRequestPassive).toHaveBeenCalledTimes(1);
});

it('places focus beyond the drawer container at the Brief on a narrow direct link', async () => {
  const world = await createShellWorld({ server: true, folder: true });
  const api = giveCopy(world);
  Object.assign(api, {
    proofBrief: async () => briefView({ sessionId: world.sessionId }),
    changes: async () => ({ files: [], from: 'a'.repeat(40), to: 'b'.repeat(40) }),
    verifications: async () => [],
    decisions: async () => [],
  });
  await open(world, `/sessions/${world.sessionId}?panel=changes&brief=true`, NARROW);
  await until(() => !!briefHeading());
  expect(presentation()).toBe('drawer');
  expect(document.activeElement).toBe(briefHeading());
});

it('lands at the Brief once per explicit opening, including the same address', async () => {
  const { shell } = await answerReview();
  await press(lastBrief());
  await until(() => !!briefHeading());
  expect(search(shell)).toMatchObject({ panel: 'changes', brief: true });
  expect(document.activeElement).toBe(briefHeading());
  const checks = side()?.querySelector<HTMLElement>('[data-evidence="checks"] button');
  await press(checks);
  expect(document.activeElement).toBe(checks);
  await press(lastBrief());
  expect(document.activeElement).toBe(briefHeading());
});

it('keeps user focus when a pending Brief arrives after the user returned to the composer', async () => {
  const { workspaces } = await answerReview();
  const pending = Promise.withResolvers<ReturnType<typeof briefView>>();
  const read = vi.fn(() => pending.promise);
  Object.assign(workspaces, { proofBrief: read });
  await press(lastBrief());
  await until(() => read.mock.calls.length > 0);
  expect(read).toHaveBeenCalled();
  const input = composer()?.querySelector('textarea');
  await act(async () => input?.focus());
  await act(async () => pending.resolve(briefView()));
  expect(briefHeading()).toBeTruthy();
  expect(document.activeElement).toBe(input);
});

it('opens the old files with their criterion and restores current evidence on View all changes', async () => {
  const { shell, first, answer } = await answerReview();
  await press(answer()?.querySelector<HTMLElement>('[data-testid="run-result-line"]'));
  await press(answer()?.querySelector<HTMLElement>('[data-criterion="1"]'));
  const selected = () => side()?.querySelector('[data-evidence="criteria"] [aria-current="true"]');
  await until(() => Boolean(selected()));
  expect(selected()?.textContent).toContain('Check checkout');
  expect(search(shell)).toMatchObject({ scope: 'run', runId: first });
  expect(side()?.querySelector('[data-review-file="checkout.ts"]')).not.toBeNull();
  expect(side()?.querySelector('[data-review-file="cart.ts"]')).toBeNull();
  await press(buttons(messages.ReviewBar.openWhole, side())[0]);
  await until(() => Boolean(side()?.querySelector('[data-review-file="cart.ts"]')));
  expect(search(shell).scope).toBe('session');
  expect(selected()).toBeNull();
  expect(side()?.textContent).not.toContain('Check checkout');
});

it('opens evidence from a completion in an active conversation and on repeated navigation to the same run', async () => {
  const { first, activateCompletion } = await answerReview();
  await activateCompletion(first);
  expect(briefHeading()?.textContent).toBe('Evidence from Run #1');
  expect(document.activeElement).toBe(briefHeading());
  await act(async () => composer()?.querySelector('textarea')?.focus());
  await activateCompletion(first);
  expect(document.activeElement).toBe(briefHeading());
});

it('keeps a recorded Brief withdrawn while opening and closing settings', async () => {
  const { shell, first, sessionId } = await answerReview();
  await act(async () => {
    await shell.router.navigate({
      to: '/sessions/$sessionId',
      params: { sessionId },
      search: { panel: 'changes', review: true, scope: 'run', runId: first } as never,
      state: reviewOpeningState(first),
    });
  });
  await until(() => briefHeading()?.textContent === 'Evidence from Run #1');
  await shell.setWidth(NARROW);
  expect(presentation()).toBe('withdrawn');
  await press(buttons(W.settings).find(operable));
  await until(() => search(shell).settings !== undefined);
  expect(presentation()).toBe('withdrawn');
  await key(document.activeElement ?? window, { key: 'Escape' });
  await until(() => search(shell).settings === undefined);
  expect(presentation()).toBe('withdrawn');
});

async function checkFirstRunCriteria() {
  const row = side()?.querySelector<HTMLElement>('[data-evidence="criteria"]');
  await press(row?.querySelector<HTMLElement>('button[aria-expanded="false"]'));
  expect(row?.textContent).toContain('Check checkout');
  expect(row?.textContent).not.toContain('Check cart');
}

it('a cancelled PR lookup leaves the older answer’s evidence intact', async () => {
  const { shell, first, answer } = await answerReview({ failedLink: true });
  await press(answer()?.querySelector<HTMLElement>('[data-testid="run-result-brief"]'));
  await until(() => briefHeading()?.textContent === 'Evidence from Run #1');
  await press(lastBrief());
  await until(() => !!buttons(messages.SessionDetails.localBrief).length);
  const alert = buttons(messages.SessionDetails.localBrief)[0]?.closest('[role="alert"]');
  await press(buttons(messages.Sessions.cancel, alert)[0]);
  expect(search(shell)).toMatchObject({ scope: 'run', runId: first });
  expect(briefHeading()?.textContent).toBe('Evidence from Run #1');
  await checkFirstRunCriteria();
});

it('restores each run’s recorded evidence across history between completion notifications', async () => {
  const { shell, first, last, activateCompletion } = await answerReview();
  await activateCompletion(first);
  expect(briefHeading()?.textContent).toBe('Evidence from Run #1');
  await activateCompletion(last);
  expect(briefHeading()?.textContent).toBe('Evidence from Run #2');
  const input = composer()?.querySelector('textarea');
  await act(async () => input?.focus());
  await back(shell);
  expect(search(shell)).toMatchObject({ scope: 'run', runId: first });
  expect(briefHeading()?.textContent).toBe('Evidence from Run #1');
  expect(document.activeElement).toBe(input);
  await checkFirstRunCriteria();
  await act(async () => input?.focus());
  await act(async () => shell.history.forward());
  await settle();
  expect(briefHeading()?.textContent).toBe('Evidence from Run #2');
  expect(document.activeElement).toBe(input);
  await press(lastBrief());
  await until(() => search(shell).brief === true);
  expect(search(shell).brief).toBe(true);
  await back(shell);
  expect(search(shell)).toMatchObject({ scope: 'run', runId: last });
  expect(briefHeading()?.textContent).toBe('Evidence from Run #2');
});

it('proposes safe checks under only the latest changed answer and fills an unsaved, discardable draft', async () => {
  const { candidates, configure } = await answerReview({ setup: true });
  const rows = () => main()?.querySelectorAll('[data-testid="run-result-setup"]');
  await until(() => rows()?.length === 1);
  expect(rows()).toHaveLength(1);
  const setup = rows()?.[0];
  expect(setup?.closest('[data-testid=run-result]')).toBe(
    lastBrief()?.closest('[data-testid=run-result]'),
  );
  expect(candidates).toHaveBeenCalledTimes(1);
  const result = setup?.closest('[data-testid="run-result"]');
  await press(result?.querySelector<HTMLElement>('[data-testid="run-result-line"]'));
  expect(result?.querySelector('[data-testid="run-result-set-up-checks"]')).toBeNull();
  await press(buttons('Set criteria for the next request', setup)[0]);
  const dialog = () => document.querySelector('[role=dialog]');
  await until(() => !!dialog()?.querySelector('textarea'));
  expect(dialog()?.querySelector('textarea')?.value).toBe('');
  expect(dialog()?.textContent).toContain('Applies from the next request.');
  await press(buttons('Cancel', dialog())[0]);
  await press(buttons('Review 2 suggested checks', setup)[0]);
  const field = () =>
    document.querySelector<HTMLTextAreaElement>('[data-settings-row=checks] textarea');
  await until(() => !!field()?.value);
  expect(field()?.value).toBe('test = pnpm run test\nlint = pnpm run lint');
  const area = field();
  if (!area) throw new Error('Missing check draft');
  expect(area.value.slice(area.selectionStart, area.selectionEnd)).toBe('test = pnpm run test');
  const group = area.closest('[data-settings-row=checks]');
  expect(group?.querySelector('[role=status]')?.textContent).toContain(
    'Added 2 checks from package.json. Not saved.',
  );
  expect(group?.querySelector('[role=switch][aria-checked=true]')).toBeNull();
  await press(buttons('Discard draft', group)[0]);
  expect(field()?.value).toBe('');
  expect(group?.querySelector('[role=status]')).toBeNull();
  expect(configure).not.toHaveBeenCalled();
});

it('keeps suggested checks available after the background structural scan finishes', async () => {
  await answerReview({ setup: true, scanned: true });
  const topbar = document.querySelector<HTMLElement>('[data-session-brief]');
  await press(topbar);
  await until(() => !!briefHeading());
  expect(topbar?.getAttribute('aria-label')).toContain('Checks not configured');
  expect(buttons('Review 2 suggested checks', side())).toHaveLength(1);
  const toggle = side()?.querySelector<HTMLElement>(
    '[data-evidence="checks"] button[aria-expanded]',
  );
  await press(toggle);
  expect(side()?.querySelector('[data-testid="brief-checks"]')?.textContent).toContain(
    'Structural checks',
  );
});

it('offers the same unsaved suggestions in an unconfigured Brief and the empty Checks view', async () => {
  const { candidates, configure } = await answerReview({ setup: true });
  const api = document.querySelector<HTMLElement>('[data-session-brief]');
  await press(api);
  await until(() => !!briefHeading());
  const entry = () => buttons('Review 2 suggested checks', side())[0];
  await until(() => !!entry());
  expect(entry()).toBeDefined();
  expect(candidates).toHaveBeenCalledTimes(1);
  await showChecks();
  const link = () => side()?.querySelector<HTMLElement>('[data-testid=checks-empty] a');
  await until(() => !!link());
  expect(link()?.textContent).toContain('Review 2 suggested checks');
  await press(link());
  const field = () =>
    document.querySelector<HTMLTextAreaElement>('[data-settings-row=checks] textarea');
  await until(() => !!field()?.value);
  expect(field()?.value).toBe('test = pnpm run test\nlint = pnpm run lint');
  expect(configure).not.toHaveBeenCalled();
});

it('reopens the Brief directly without fetching a file from the Changes view in between', async () => {
  const { shell, workspaces } = await answerReview();
  const files = vi.spyOn(workspaces, 'fileVersions');
  const read = vi.spyOn(workspaces, 'proofBrief');
  const copy = vi.spyOn(workspaces, 'worktree');
  const brief = () => document.querySelector<HTMLButtonElement>('[data-session-brief]');
  await until(() => !!brief());
  await press(brief());
  await until(() => !!briefHeading() && !!side()?.querySelector('[data-review-file]'));
  expect(copy).toHaveBeenCalledTimes(1);
  await press(toggleButton());
  await until(() => !search(shell).brief);
  await press(brief());
  await until(() => !!search(shell).brief && !!briefHeading());
  expect(files).not.toHaveBeenCalled();
  expect(read).toHaveBeenCalledTimes(2);
  expect(copy).toHaveBeenCalledTimes(2);
});

it('opens the Brief from the bar without requesting a hidden projection or reusing a failed refresh', async () => {
  const world = await createShellWorld({ server: true, folder: true });
  const api = giveCopy(world);
  const read = vi
    .fn()
    .mockResolvedValueOnce(briefView({ sessionId: world.sessionId }))
    .mockRejectedValueOnce(new Error('offline'));
  Object.assign(api, {
    proofBrief: read,
    changes: async () => ({ files: [], from: 'a'.repeat(40), to: 'b'.repeat(40) }),
    verifications: async () => [],
  });
  const shell = await open(world, `/sessions/${world.sessionId}`);
  const button = () => document.querySelector<HTMLButtonElement>('[data-session-brief]');
  await until(() => !!button());
  expect(read).not.toHaveBeenCalled();
  expect(button()?.getAttribute('aria-label')).toBe('Open Brief');
  await press(button());
  await until(() => !!briefHeading());
  expect(document.activeElement).toBe(briefHeading());
  expect(search(shell)).toMatchObject({ panel: 'changes', brief: true });
  expect(button()?.getAttribute('aria-label')).toBe('Open Brief, Checks not configured');
  expect(read).toHaveBeenCalledTimes(1);
  await act(async () => readWorkspaceAgain());
  await settle();
  expect(read).toHaveBeenCalledTimes(2);
  expect(button()?.getAttribute('aria-label')).toBe('Open Brief');
});

it('returning from the reader does not refresh unchanged PR links twice for a settled run', async () => {
  const world = await createShellWorld({ server: true, folder: true });
  const runId = await world.startRun();
  await world.releaseReplies();
  await world.runReaches(runId, ['succeeded']);
  const api = giveCopy(world);
  const passive = vi.fn(async () => ({ kind: 'hidden', reason: 'not_github' }));
  const pullRequest = vi.fn(async () => ({ kind: 'hidden', reason: 'not_github' }));
  Object.assign(api, {
    pullRequestPassive: passive,
    pullRequest,
    proofBrief: async () => briefView({ sessionId: world.sessionId }),
    changes: async () => ({ files: [], from: 'a'.repeat(40), to: 'b'.repeat(40) }),
    verifications: async () => [],
  });
  const shell = await open(world, `/review/${world.sessionId}`);
  await until(() => !!document.querySelector('[data-testid="proof-brief"]'));
  await act(async () => {
    await shell.router.navigate({
      to: '/sessions/$sessionId',
      params: { sessionId: world.sessionId },
      search: { panel: 'changes', brief: true },
    });
  });
  await until(() => !!briefHeading());
  await settle();
  expect(passive).toHaveBeenCalledTimes(1);
  expect(pullRequest).toHaveBeenCalledTimes(1);
});

it('shares the live Brief between Changes and session details and invalidates on a new workspace version', async () => {
  const world = await createShellWorld({ server: true, folder: true });
  const api = giveCopy(world);
  const proof = vi.fn(async () => briefView({ sessionId: world.sessionId }));
  Object.assign(api, {
    proofBrief: proof,
    changes: async () => ({ files: [], from: 'a'.repeat(40), to: 'b'.repeat(40) }),
    verifications: async () => [],
    decisions: async () => [],
  });
  await open(world, `/sessions/${world.sessionId}?panel=changes&brief=true`);
  await until(() => !!briefHeading());
  await pressDetails();
  await until(() => !!document.querySelector('[data-session-details] [data-details-brief]'));
  expect(proof).toHaveBeenCalledTimes(1);
  expect(proof).toHaveBeenCalledWith(world.sessionId, 'en', {
    readOnly: true,
    includeDetails: true,
  });
  await act(async () => readWorkspaceAgain());
  await settle();
  expect(proof).toHaveBeenCalledTimes(2);
});

it.each(['current', 'replaced', 'unavailable', 'read-only PR'])(
  'opens a previous answer at that run’s evidence with the live copy %s',
  async (live) => {
    const { shell, first, answer, sessionId, workspaces } = await answerReview({
      readOnlyPr: live === 'read-only PR',
    });
    if (live === 'replaced') {
      const copy = await workspaces.worktree(sessionId);
      if (!copy) throw new Error('Missing current copy');
      Object.assign(workspaces, {
        worktree: async () => ({ ...copy, copyGeneration: copy.copyGeneration + 1 }),
      });
    } else if (live === 'unavailable') {
      Object.assign(workspaces, {
        worktree: async () => {
          throw new Error('Disconnected folder');
        },
        changes: async () => {
          throw new Error('Disconnected folder');
        },
      });
    }
    const read = vi.fn(async () => ({
      ...briefView({ sessionId, baseTree: 'a'.repeat(40), headTree: 'b'.repeat(40) }),
      details: {
        files: [
          {
            path: 'checkout.ts',
            status: 'added',
            binary: true,
            provenance: 'managed_agent',
            additions: null,
            deletions: null,
            beforeBlob: null,
            afterBlob: 'd'.repeat(40),
          },
        ],
        workingHead: null,
        reports: [],
        scenarios: [],
        presentation: {
          run: { runId: first, status: 'succeeded', matches: true },
          provisional: false,
          sources: [],
          excerpts: [
            {
              path: 'checkout.ts',
              before: [],
              after: [{ line: 1, text: 'confirmOrder()' }],
              partial: false,
            },
          ],
        },
      },
    }));
    Object.assign(workspaces, { proofBrief: read });
    await press(answer()?.querySelector<HTMLElement>('[data-testid="run-result-brief"]'));
    await until(() => search(shell).panel === 'changes');
    expect(search(shell)).toMatchObject({
      panel: 'changes',
      review: true,
      scope: 'run',
      runId: first,
    });
    await until(
      () => !!briefHeading() && !!side()?.querySelector('[data-review-file="checkout.ts"]'),
    );
    expect(side()?.querySelector('[data-review-file="checkout.ts"]')).not.toBeNull();
    expect(side()?.querySelector('[data-review-file="cart.ts"]')).toBeNull();
    expect(document.activeElement).toBe(briefHeading());
    await settle();
    expect(read).toHaveBeenCalledExactlyOnceWith(sessionId, 'en', {
      readOnly: true,
      includeDetails: true,
      runId: first,
    });
    expect(side()?.querySelector('[data-testid="brief-comparison"]')?.textContent).toContain(
      'confirmOrder()',
    );
    expect(
      side()?.querySelector('[data-review-file="checkout.ts"]')?.getAttribute('aria-expanded'),
    ).toBe('false');
    expect(
      side()
        ?.querySelector('[data-testid="review-stream"]')
        ?.firstElementChild?.getAttribute('data-testid'),
    ).toBe('review-evidence');
  },
);

it.each(['Checkout.tsx', 'server.ts'])(
  'opens a recorded comparison from the combined Brief only on request and returns from %s',
  async (path) => {
    const { first, last, sessionId, shell, workspaces } = await answerReview();
    const read = vi.fn(async (_id: string, _locale: string, options?: { runId?: string }) => {
      const historical = options?.runId === first;
      return {
        ...briefView({
          sessionId,
          baseTree: 'a'.repeat(40),
          headTree: (historical ? 'b' : 'c').repeat(40),
        }),
        details: {
          reports: [],
          scenarios: [],
          workingHead: null,
          files: [{ path, status: 'modified' }],
          presentation: {
            provisional: false,
            excerpts: [],
            sources: [],
            run: { runId: historical ? first : last, status: 'succeeded', matches: historical },
            ...(historical
              ? { explanation: 'Updated the checkout form.' }
              : {
                  combined: true,
                  recentEdits: [
                    { runId: last, number: 2 },
                    { runId: first, number: 1 },
                  ],
                }),
          },
        },
      };
    });
    Object.assign(workspaces, { proofBrief: read });
    await press(document.querySelector<HTMLElement>('[data-session-brief]'));
    await until(() => !!side()?.querySelector('[data-testid="brief-comparison"]'));
    expect(side()?.textContent).toContain('Combined changes');
    expect(side()?.textContent).not.toContain('Updated the checkout form.');
    const trigger = side()?.querySelector<HTMLElement>('[data-testid="brief-runs"] summary');
    expect(trigger).toBeTruthy();
    await press(trigger);
    expect(read.mock.calls.some(([, , options]) => options?.runId)).toBe(false);
    await press(side()?.querySelector<HTMLElement>(`[data-brief-run="${first}"]`));
    await until(() => Boolean(side()?.textContent?.includes('Updated the checkout form.')));
    expect(search(shell)).toMatchObject({ scope: 'run', runId: first });
    expect(briefHeading()?.textContent).toBe('Evidence from Run #1');
    expect(side()?.querySelector('[data-testid="brief-runs"]')).toBeNull();
    expect
      .soft(
        side()
          ?.querySelector('[data-evidence="history"]')
          ?.textContent?.includes('A capture compares the entire conversation'),
      )
      .toBe(path.endsWith('.tsx'));
    const history = side()?.querySelector('[data-evidence="history"]');
    expect(history?.textContent?.includes('Open project settings')).toBe(path.endsWith('.tsx'));
    expect
      .soft(
        buttons(messages.ReviewBar.openWhole, side())[0]?.closest(
          '[data-testid="review-decision"]',
        ),
      )
      .toBeTruthy();
    expect(buttons(messages.ReviewBar.openWhole, side())).toHaveLength(1);
    await press(buttons(messages.ReviewBar.openWhole, side())[0]);
    await until(() => Boolean(side()?.querySelector('[data-testid="brief-runs"]')));
    expect(search(shell)).toMatchObject({ panel: 'changes', brief: true });
    expect(side()?.textContent).not.toContain('Updated the checkout form.');
  },
);

it('returns from the answer comparison to the whole Brief with its current controls and focus', async () => {
  const { shell, answer, first } = await answerReview();
  await press(answer()?.querySelector<HTMLElement>('[data-testid="run-result-brief"]'));
  await until(() => !!briefHeading());
  expect(search(shell)).toMatchObject({ scope: 'run', runId: first });
  await press(buttons(messages.ReviewBar.openWhole, side())[0]);
  await until(() => Boolean(side()?.querySelector('[data-review-file="cart.ts"]')));
  expect(search(shell)).toMatchObject({ panel: 'changes', brief: true });
  expect(search(shell).runId).toBeUndefined();
  expect(side()?.querySelector('[data-evidence="history"]')).toBeNull();
  expect(
    side()
      ?.querySelector('[data-testid="review-stream"]')
      ?.firstElementChild?.getAttribute('data-testid'),
  ).toBe('review-evidence');
  expect(document.activeElement).toBe(briefHeading());
});

it('never reports an empty change set while a recorded PR comparison is unavailable', async () => {
  const { answer, workspaces } = await answerReview({ readOnlyPr: true });
  const delayed = Promise.withResolvers<null>();
  Object.assign(workspaces, { proofBrief: () => delayed.promise });
  await press(answer()?.querySelector<HTMLElement>('[data-testid="run-result-brief"]'));
  await until(() => !!briefHeading());
  expect(side()?.textContent).toContain(messages.ProofBrief.reading);
  expect(side()?.textContent).not.toContain(messages.Files.runChangedNothing);
  await act(async () => delayed.resolve(null));
  await until(() => !!side()?.textContent?.includes(messages.BriefChange.noRun));
  expect(side()?.textContent).toContain(messages.BriefChange.noRun);
  expect(side()?.textContent).not.toContain(messages.Files.runChangedNothing);
  expect(side()?.querySelector('[data-review-file="cart.ts"]')).toBeNull();
});

it('does not substitute the latest Brief if a previous run requested an unavailable comparison', async () => {
  const { first, activateCompletion, workspaces, sessionId } = await answerReview();
  Object.assign(workspaces, {
    proofBrief: async () => ({
      ...briefView({ sessionId, baseTree: 'a'.repeat(40), headTree: 'c'.repeat(40) }),
      details: {
        presentation: {
          run: { runId: first, status: 'succeeded', matches: true },
          provisional: false,
          sources: [],
          excerpts: [
            {
              path: 'cart.ts',
              before: [],
              after: [{ line: 1, text: 'currentCart()' }],
              partial: false,
            },
          ],
        },
      },
    }),
  });
  await activateCompletion(first);
  await until(() => !!briefHeading());
  expect(side()?.textContent).toContain(messages.BriefChange.noRun);
  expect(side()?.textContent).not.toContain('currentCart()');
  expect(side()?.querySelector('[data-review-file="checkout.ts"]')).toBeTruthy();
});

it('keeps the replacement warning and a current apply plan after Checks and Back', async () => {
  const { answer } = await answerReview({ replaced: true });
  await press(buttons(messages.RunVerdict.review, answer() ?? null)[0]);
  const apply = () => side()?.querySelector<HTMLButtonElement>('[data-testid="apply-original"]');
  await until(() => Boolean(apply()));
  expect(side()?.textContent).toContain(messages.ReviewScope.opening.replaced);
  expect(apply()?.disabled).toBe(false);
  await checksThenReview();
  expect(side()?.textContent).toContain(messages.ReviewScope.opening.replaced);
  expect(apply()?.disabled).toBe(false);
});

it('폴더가 연결되고 변경 · 파일 탭이 열려 있다 → 변경 탭에서 검사를 보고 검토로 돌아온 뒤 파일 탭을 골랐다가 변경 탭을 다시 고른다 → 변경 탭은 검토를 보이고 주소도 검토다', async () => {
  const world = await createShellWorld({ folder: true });
  remember(world.sessionId, [{ kind: 'changes' }, { kind: 'files' }], 'changes');
  const shell = await open(world, `/sessions/${world.sessionId}`);
  await until(() => selectedName() === W.changes);
  await checksThenReview();
  expect(search(shell)).toMatchObject({ panel: 'changes', review: true });

  await press(tabNamed(W.files));
  await press(tabNamed(W.changes));

  expect(changesView()).toBe('review');
  expect(search(shell)).toMatchObject({ panel: 'changes', review: true });
});

it('폴더가 연결되고 변경 탭이 열려 있다 → 검사를 보고 검토로 돌아온 뒤 패널을 닫았다가 다시 연다 → 변경 탭은 검토를 보이고 주소도 검토다', async () => {
  const world = await createShellWorld({ folder: true });
  remember(world.sessionId, [{ kind: 'changes' }], 'changes');
  const shell = await open(world, `/sessions/${world.sessionId}`);
  await until(() => selectedName() === W.changes);
  await checksThenReview();

  await press(toggleButton());
  expect(presentation()).toBe('closed');
  await press(toggleButton());

  expect(presentation()).toBe('beside');
  expect(changesView()).toBe('review');
  expect(search(shell)).toMatchObject({ panel: 'changes', review: true });
});

it('폴더가 연결되고 대화 A의 변경 탭이 검사를 보인다 → 사이드바로 대화 B에 갔다가 아무것도 하지 않고 대화 A로 돌아온다 → 되살린 변경 탭은 처음 연 것처럼 검토에서 시작한다', async () => {
  const world = await createShellWorld({ folder: true });
  const other = await world.createConversation('Other');
  remember(world.sessionId, [{ kind: 'changes' }], 'changes');
  const shell = await open(world, `/sessions/${world.sessionId}`);
  await until(() => selectedName() === W.changes);
  await showChecks();
  await until(() => changesView() === 'checks');

  await sidebarLink(shell, other);
  await sidebarLink(shell, world.sessionId);
  await until(() => selectedName() === W.changes);

  expect(search(shell).panel).toBe('changes');
  await until(() => changesView() === 'review');
  expect(changesView()).toBe('review');
});

it('폴더가 연결되고 대화 A의 변경 탭이 검사를 보인다 → 사이드바로 변경 탭이 되살아나되 선택되지 않은 대화 B에 가서 변경 탭을 고른다 → B의 변경 탭은 검토에서 시작한다', async () => {
  const world = await createShellWorld({ folder: true });
  const other = await world.createConversation('Other');
  remember(world.sessionId, [{ kind: 'changes' }], 'changes');
  remember(other, [{ kind: 'changes' }, { kind: 'files' }], 'files');
  const shell = await open(world, `/sessions/${world.sessionId}`);
  await until(() => selectedName() === W.changes);
  await showChecks();
  await until(() => changesView() === 'checks');

  await sidebarLink(shell, other);
  await until(() => selectedName() === W.files);
  await press(tabNamed(W.changes));

  expect(search(shell).panel).toBe('changes');
  expect(changesView()).toBe('review');
});

it('이전 형식의 숫자 표시가 남은 기록 상태로 앱 안의 링크가 실행 #1 탭을 가리킨다 → 오류 없이 그 탭이 열린다', async () => {
  const { world, runId } = await quietRun();
  const shell = await open(world, `/sessions/${world.sessionId}`);
  // An error thrown while the frame reads the entry, however React reports it.
  const errors: unknown[] = [];
  const onError = (event: ErrorEvent) => errors.push(event.error);
  window.addEventListener('error', onError);
  const logged = vi.spyOn(console, 'error').mockImplementation((...args) => {
    if (args.some((arg) => arg instanceof TypeError)) errors.push(args);
  });
  cleanups.push(() => {
    window.removeEventListener('error', onError);
    logged.mockRestore();
  });
  await act(async () => {
    void shell.router.navigate({
      to: '/sessions/$sessionId',
      params: { sessionId: world.sessionId },
      search: { panel: 'run', run: runId } as never,
      state: ((previous: object) => ({ ...previous, corralPanelWrite: 7 })) as never,
    });
  });
  await settle();
  await until(() => selectedName() === W.run);

  expect(errors).toEqual([]);
  expect(selectedName()).toBe(W.run);
});

// --- shell integration, stage 2 ----------------------------------------------------------------

const pathname = (shell: MountedShell) => shell.router.state.location.pathname;

/** Every address the history reaches from now on, as path and search. */
function addressesReached(shell: MountedShell): string[] {
  const reached: string[] = [];
  const history = shell.history as unknown as {
    subscribe(
      listener: (args: { location: { pathname: string; search: string } }) => void,
    ): () => void;
  };
  cleanups.push(
    history.subscribe(({ location }) => {
      reached.push(`${location.pathname}${location.search}`);
    }),
  );
  return reached;
}
/** The conversation's first message (the request that started its first run). */
async function firstEntry(world: ShellWorld) {
  const session = await world.services.repository.getSession(world.sessionId);
  const entry = session?.entries[0]?.entryId;
  if (!entry) throw new Error('no entry');
  return entry;
}
/** The conversation's row the address placed it at, marked as the current location. */
const linkedRow = () => main()?.querySelector<HTMLElement>('[aria-current="location"]') ?? null;

it('다른 화면에서 대화에 속한 실행의 `/runs/:runId`로 간다 → 그 대화의 실행 #1 탭이 옆으로 열려 선택되고, 주소는 그 실행과 보기를 가지며 기록은 하나만 쌓인다', async () => {
  const { world, runId } = await quietRun();
  const shell = await open(world, '/projects');
  const before = shell.history.length;
  await act(async () => {
    void shell.router.navigate({
      to: '/runs/$runId',
      params: { runId },
      search: { view: 'results' },
    });
  });
  await settle();
  await until(() => selectedName() === W.run);

  expect(pathname(shell)).toBe(`/sessions/${world.sessionId}`);
  expect(selectedName()).toBe(W.run);
  expect(presentation()).toBe('beside');
  expect(search(shell)).toMatchObject({ panel: 'run', run: runId, view: 'results' });
  expect(shell.history.length).toBe(before + 1);
});

it('대화에 속한 실행의 `/runs/:runId` 주소로 앱을 연다 → 그 대화의 실행 #1 탭이 주소대로 옆에 열려 선택된다', async () => {
  const { world, runId } = await quietRun();
  const shell = await open(world, `/runs/${runId}`);
  await until(() => selectedName() === W.run);

  expect(pathname(shell)).toBe(`/sessions/${world.sessionId}`);
  expect(selectedName()).toBe(W.run);
  expect(presentation()).toBe('beside');
  expect(search(shell)).toMatchObject({ panel: 'run', run: runId });
});

it('폴더가 연결된 대화의 검토 주소(`/sessions/:id/review`)로 다른 화면에서 간다 → 변경 탭이 열려 검토를 보이고 주소는 검토다', async () => {
  const world = await createShellWorld({ folder: true });
  const shell = await open(world, '/projects');
  await act(async () => {
    void shell.router.navigate({
      to: '/sessions/$sessionId/review',
      params: { sessionId: world.sessionId },
    });
  });
  await settle();
  await until(() => selectedName() === W.changes);

  expect(pathname(shell)).toBe(`/sessions/${world.sessionId}`);
  expect(selectedName()).toBe(W.changes);
  expect(presentation()).toBe('beside');
  expect(search(shell)).toMatchObject({ panel: 'changes', review: true });
  await until(() => changesView() === 'review');
  expect(changesView()).toBe('review');
});

it('대화 A 안에서 파일 탭이 선택된 패널이 넓힘이다 → 메시지 검색 결과에서 대화 A의 메시지를 고른다 → 넓히기가 풀리고 탭과 선택은 그대로이며, 대화는 그 메시지에 있고 그 메시지가 강조되며 주소는 panel=files와 그 message를 갖는다', async () => {
  const { world } = await quietRun({ folder: true });
  const entry = await firstEntry(world);
  remember(world.sessionId, [{ kind: 'files' }], 'files');
  const shell = await open(world, `/sessions/${world.sessionId}`);
  await until(() => selectedName() === W.files);
  await press(maximizeButton());

  await act(async () => {
    void shell.router.navigate({
      to: '/sessions/$sessionId',
      params: { sessionId: world.sessionId },
      search: { message: entry } as never,
    });
  });
  await settle();
  await until(() => presentation() === 'beside');

  expect(presentation()).toBe('beside');
  expect(tabNames()).toEqual([W.files]);
  expect(search(shell)).toEqual({ panel: 'files', message: entry });
  await until(() => Boolean(linkedRow()));
  expect(linkedRow()?.getAttribute('data-chat-item')).toBe(entry);
});

it('다른 화면에 있고 대화 A의 기억은 파일 탭이 있는 열린 패널이다 → 검색 결과에서 message 주소로 대화 A에 들어온다 → 파일 탭이 있는 패널이 되살아나고, 대화는 그 메시지에 있으며 주소는 panel=files와 그 message를 갖는다', async () => {
  const { world } = await quietRun({ folder: true });
  const entry = await firstEntry(world);
  remember(world.sessionId, [{ kind: 'files' }], 'files');
  const shell = await open(world, `/projects/${world.projectId}`);
  await act(async () => {
    void shell.router.navigate({
      to: '/sessions/$sessionId',
      params: { sessionId: world.sessionId },
      search: { message: entry } as never,
    });
  });
  await settle();
  await until(() => selectedName() === W.files);

  expect(presentation()).toBe('beside');
  expect(search(shell)).toEqual({ panel: 'files', message: entry });
  await until(() => Boolean(linkedRow()));
  expect(linkedRow()?.getAttribute('data-chat-item')).toBe(entry);
});

/** Whether the run tab of `runId`, selected or not, shows its results view. */
const runTabShowsResults = (runId: string) => {
  const panel = document.getElementById(`session-panel-panel-run:${runId}`);
  const pane = panel?.querySelector<HTMLElement>('[data-testid="run-document"]');
  return Boolean(pane && !pane.hidden);
};

it('파일 · 실행 #1 탭이 열려 있다 → 이 대화의 링크가 실행 #1 탭을 결과 보기로 연 뒤 파일 탭을 고른다 → 가려진 실행 #1 탭은 결과 보기를 지키고, 다시 고르면 그대로다', async () => {
  const { world, runId } = await quietRun({ folder: true });
  remember(world.sessionId, [{ kind: 'files' }, { kind: 'run', runId }], 'files');
  const shell = await open(world, `/sessions/${world.sessionId}`);
  await until(() => selectedName() === W.files);
  await act(async () => {
    void shell.router.navigate({
      to: '/sessions/$sessionId',
      params: { sessionId: world.sessionId },
      search: { panel: 'run', run: runId, view: 'results' } as never,
    });
  });
  await settle();
  await until(() => runTabShowsResults(runId));
  expect(runTabShowsResults(runId)).toBe(true);

  await press(tabNamed(W.files));
  expect(search(shell).panel).toBe('files');
  // Hidden, it keeps what the link gave it.
  expect(runTabShowsResults(runId)).toBe(true);

  await press(tabNamed(W.run));
  expect(runTabShowsResults(runId)).toBe(true);
  expect(search(shell)).toMatchObject({ panel: 'run', run: runId, view: 'results' });
});

it('파일 · 실행 #1 탭에서 실행 #1이 결과 보기다 → 파일 탭을 고르고 뒤로 가기로 실행 #1 탭이 실행 보기였던 기록으로 간다 → 실행 #1 탭은 주소가 준 실행 보기를 보인다', async () => {
  const { world, runId } = await quietRun({ folder: true });
  remember(world.sessionId, [{ kind: 'files' }, { kind: 'run', runId }], 'files');
  const shell = await open(world, `/sessions/${world.sessionId}`);
  await until(() => selectedName() === W.files);
  for (const view of ['run', 'results'] as const) {
    await act(async () => {
      void shell.router.navigate({
        to: '/sessions/$sessionId',
        params: { sessionId: world.sessionId },
        search: { panel: 'run', run: runId, view } as never,
      });
    });
    await settle();
  }
  await until(() => runTabShowsResults(runId));
  await press(tabNamed(W.files));

  // Back to the entry where the link showed the run view: the run tab is selected with it.
  await back(shell);
  await until(() => selectedName() === W.run);
  expect(search(shell)).toMatchObject({ panel: 'run', run: runId, view: 'run' });
  expect(runTabShowsResults(runId)).toBe(false);
});

it('폴더가 연결되고 변경 · 파일 탭이 열려 있다 → 이 대화의 링크가 변경 탭의 검토를 연 뒤 파일 탭을 고른다 → 가려진 변경 탭은 검토를 지킨다', async () => {
  const world = await createShellWorld({ folder: true });
  remember(world.sessionId, [{ kind: 'changes' }, { kind: 'files' }], 'files');
  const shell = await open(world, `/sessions/${world.sessionId}`);
  await until(() => selectedName() === W.files);
  await act(async () => {
    void shell.router.navigate({
      to: '/sessions/$sessionId',
      params: { sessionId: world.sessionId },
      search: { panel: 'changes', review: true, scope: 'session' } as never,
    });
  });
  await settle();
  await until(() => changesView() === 'review');

  await press(tabNamed(W.files));
  expect(search(shell).panel).toBe('files');
  expect(changesView()).toBe('review');
});

it('패널이 옆이고 병렬 조사 중인 실행 #1에 대해 컴포저가 전체 중지 확인을 묻고 있다 → 명령 팔레트의 단축키와 패널 여닫기 단축키를 누른다 → 아무것도 열리거나 바뀌지 않고, Escape로 확인을 닫은 뒤에는 둘 다 동작한다', async () => {
  const { world } = await busyRun();
  await open(world, `/sessions/${world.sessionId}`);
  await openRunTab();
  expect(presentation()).toBe('beside');
  await until(() => Boolean(composerStop() && operable(composerStop() as HTMLElement)));
  await press(composerStop());
  await until(composerAsks);
  const palette = () =>
    document.querySelector<HTMLInputElement>(
      `input[role="combobox"][aria-label="${messages.CommandPalette.search}"]`,
    );

  // Global shortcuts are held back while the confirmation is up, the palette's own included.
  await key(document.activeElement ?? window, { key: 'k', ctrlKey: true });
  expect(palette()).toBeNull();
  await key(document.activeElement ?? window, TOGGLE_KEY);
  expect(presentation()).toBe('beside');
  expect(tabNames()).toEqual([W.run]);
  expect(composerAsks()).toBe(true);

  // Escape still reaches the dialog; once it is gone both shortcuts work again.
  await key(document.activeElement ?? window, { key: 'Escape' });
  await until(() => !composerAsks());
  expect(cancels(world)).toEqual([]);
  await key(document.activeElement ?? window, { key: 'k', ctrlKey: true });
  await until(() => Boolean(palette()));
  await key(palette() as HTMLInputElement, { key: 'Escape' });
  await until(() => !palette());
  await key(document.activeElement ?? window, TOGGLE_KEY);
  await until(() => presentation() === 'closed');
});

it('병렬 조사 중인 실행 #1에 대해 컴포저가 전체 중지 확인을 묻고 있다 → 뒤로 · 앞으로 가기를 단축키로도 데스크톱 메뉴로도 부른다 → 기록은 움직이지 않고, 확인을 닫은 뒤에는 둘 다 움직인다', async () => {
  desktopShell.commands = [];
  const { world } = await busyRun();
  await open(world, `/sessions/${world.sessionId}`);
  await openRunTab();
  await until(() => Boolean(composerStop() && operable(composerStop() as HTMLElement)));
  await press(composerStop());
  await until(composerAsks);
  const back = vi.spyOn(window.history, 'back').mockImplementation(() => {});
  const forward = vi.spyOn(window.history, 'forward').mockImplementation(() => {});
  const menu = async (id: string) =>
    act(async () => {
      for (const listener of [...(desktopShell.commands ?? [])]) listener(id);
    });
  expect(desktopShell.commands?.length).toBeGreaterThan(0);

  await key(document.activeElement ?? window, { key: '[', ctrlKey: true });
  await key(document.activeElement ?? window, { key: ']', ctrlKey: true });
  await menu('nav.back');
  await menu('nav.forward');
  expect(back).not.toHaveBeenCalled();
  expect(forward).not.toHaveBeenCalled();
  expect(composerAsks()).toBe(true);

  await key(document.activeElement ?? window, { key: 'Escape' });
  await until(() => !composerAsks());
  await act(async () => (document.activeElement as HTMLElement | null)?.blur());
  await key(document.body, { key: '[', ctrlKey: true });
  await key(document.body, { key: ']', ctrlKey: true });
  expect(back).toHaveBeenCalledTimes(1);
  expect(forward).toHaveBeenCalledTimes(1);
  await menu('nav.back');
  await menu('nav.forward');
  expect(back).toHaveBeenCalledTimes(2);
  expect(forward).toHaveBeenCalledTimes(2);
});

it('컴포저가 전체 중지 확인을 묻는 채로 다른 대화로 간다 → 확인은 사라지고, 붙잡힌 것이 남지 않아 명령 팔레트 단축키가 동작한다', async () => {
  const { world } = await busyRun();
  const other = await world.createConversation('Other');
  const shell = await open(world, `/sessions/${world.sessionId}`);
  await openRunTab();
  await until(() => Boolean(composerStop() && operable(composerStop() as HTMLElement)));
  await press(composerStop());
  await until(composerAsks);
  const palette = () =>
    document.querySelector<HTMLInputElement>(
      `input[role="combobox"][aria-label="${messages.CommandPalette.search}"]`,
    );

  await act(async () => {
    void shell.router.navigate({ to: '/sessions/$sessionId', params: { sessionId: other } });
  });
  await until(() => pathname(shell) === `/sessions/${other}`);
  await settle();
  expect(composerAsks()).toBe(false);

  await key(document.activeElement ?? window, { key: 'k', ctrlKey: true });
  await until(() => Boolean(palette()));
  expect(palette()).not.toBeNull();
});

it('파일 · 실행 #1 탭이 옆에 있고 컴포저가 전체 중지 확인을 묻고 있다 → 단축키가 아닌 길로 패널의 조작(여닫기 버튼, 파일 탭)에 닿는다 → 패널은 바뀌지 않는다', async () => {
  const { world } = await busyRun();
  remember(world.sessionId, [{ kind: 'files' }], 'files');
  await open(world, `/sessions/${world.sessionId}`);
  await until(() => selectedName() === W.files);
  await openRunTab();
  await until(() => Boolean(composerStop() && operable(composerStop() as HTMLElement)));
  await press(composerStop());
  await until(composerAsks);

  // The dialog takes the screen's other controls; reached anyway, they change nothing.
  await press(tabNamed(W.files));
  expect(selectedName()).toBe(W.run);
  await press(toggleButton());
  expect(presentation()).toBe('beside');
  expect(composerAsks()).toBe(true);
});

it('대화 A의 기억은 파일 탭이 있는 열린 패널이다 → 다른 화면에서 settings만 실은 주소로 대화 A에 들어온다 → 되살린 주소는 settings와 panel=files를 함께 갖는다', async () => {
  const world = await createShellWorld({ folder: true });
  remember(world.sessionId, [{ kind: 'files' }], 'files');
  const shell = await open(world, `/projects/${world.projectId}`);
  const reached = addressesReached(shell);
  await act(async () => {
    void shell.router.navigate({
      to: '/sessions/$sessionId',
      params: { sessionId: world.sessionId },
      search: { settings: 'shortcuts' } as never,
    });
  });
  await settle();
  await until(() => selectedName() === W.files && search(shell).panel === 'files');

  // Before the frame wrote: the address carried the settings it does not read.
  expect(new URLSearchParams(reached[0]?.split('?')[1]).get('settings')).toBe('shortcuts');
  expect(search(shell)).toMatchObject({ settings: 'shortcuts', panel: 'files' });
});

it('설정이 열린 채 실행 #1 탭이 옆에 있다 → 패널 여닫기로 틀이 주소를 쓴다 → 설정은 주소에 남고 열려 있다', async () => {
  const { world } = await quietRun();
  const shell = await open(world, `/sessions/${world.sessionId}`);
  await openRunTab();
  await act(async () => {
    void shell.router.navigate({
      to: '/sessions/$sessionId',
      params: { sessionId: world.sessionId },
      search: ((previous: Record<string, unknown>) => ({
        ...previous,
        settings: 'shortcuts',
      })) as never,
    });
  });
  await settle();
  await until(() => Boolean(document.querySelector('[data-settings-screen]')));
  expect(search(shell).settings).toBe('shortcuts');

  await press(toggleButton());
  await until(() => search(shell).compose === true);

  expect(search(shell)).toMatchObject({ settings: 'shortcuts', compose: true });
  expect(document.querySelector('[data-settings-screen]')).not.toBeNull();
});

it('저장하지 않은 바뀐 값이 있는 설정이 열린 채 실행 #1 탭이 옆에 있다 → 패널 여닫기로 틀이 주소를 쓴다 → 떠날지 묻지 않고, 설정은 열려 있으며 주소는 패널을 말한다', async () => {
  unsavedSettings.dirty = true;
  const { world } = await quietRun();
  const shell = await open(world, `/sessions/${world.sessionId}`);
  await openRunTab();
  await act(async () => {
    void shell.router.navigate({
      to: '/sessions/$sessionId',
      params: { sessionId: world.sessionId },
      search: ((previous: Record<string, unknown>) => ({
        ...previous,
        settings: 'general',
      })) as never,
    });
  });
  await settle();
  await until(() => Boolean(document.querySelector('[data-testid="settings-form"]')));

  await press(toggleButton());
  await settle();

  expect(document.querySelector('[data-settings-guard]')).toBeNull();
  expect(document.querySelector('[data-settings-screen]')).not.toBeNull();
  expect(presentation()).toBe('closed');
  await until(() => search(shell).compose === true);
  expect(search(shell)).toMatchObject({ settings: 'general', compose: true });
});

it('실행 #1 탭이 옆에 있다 → 주소 쓰기가 한 번 막힌 채 패널을 닫았다가 열고, 막힘이 풀린 뒤 다시 닫는다 → 주소는 compose다', async () => {
  const { world } = await quietRun();
  const shell = await open(world, `/sessions/${world.sessionId}`);
  await openRunTab();
  expect(presentation()).toBe('beside');
  // As a settings dialog with unsaved changes does when the person stays: the write is refused.
  const history = shell.history as unknown as {
    block(blocker: { blockerFn: () => boolean }): () => void;
  };
  const unblock = history.block({ blockerFn: () => true });
  await press(toggleButton());
  expect(presentation()).toBe('closed');
  unblock();
  await press(toggleButton());
  expect(presentation()).toBe('beside');

  await press(toggleButton());

  expect(presentation()).toBe('closed');
  await until(() => search(shell).compose === true);
  expect(search(shell)).toEqual({ compose: true });
});

it.each([
  ['패널', 'panel'],
  ['하단 도크', 'dock'],
] as const)(
  '대화 A에서 앱 안의 panel=terminal 링크를 따라갔고 그 터미널의 탭은 %s에 있으며 터미널 화면이 아직 붙지 않았다 → 대화 B로 간다 → 그 기다림은 끝나서 남은 타이머가 없고, 포커스를 가져가지 않는다',
  async (_strip, strip) => {
    // The waits a way leaves for a place inside a tab, watched by the step that makes them.
    const live = new Set<unknown>();
    const realSet = window.setTimeout.bind(window);
    const realClear = window.clearTimeout.bind(window);
    vi.spyOn(window, 'setTimeout').mockImplementation(((
      handler: TimerHandler,
      delay?: number,
      ...rest: unknown[]
    ) => {
      if (typeof handler !== 'function' || handler.name !== 'attempt')
        return realSet(handler, delay, ...rest);
      const id: number = realSet(() => {
        live.delete(id);
        (handler as () => void)();
      }, delay);
      live.add(id);
      return id;
    }) as typeof window.setTimeout);
    vi.spyOn(window, 'clearTimeout').mockImplementation(((id?: number) => {
      live.delete(id);
      realClear(id);
    }) as typeof window.clearTimeout);
    const world = await createShellWorld({ server: true, folder: true });
    const other = await world.createConversation('Other');
    remember(other, [{ kind: 'files' }], 'files');
    const server = world.server as NonNullable<ShellWorld['server']>;
    if (strip === 'panel')
      remember(
        world.sessionId,
        [{ kind: 'terminal', terminalId: server.terminalId }],
        `terminal:${server.terminalId}`,
        false,
      );
    const shell = await open(world, `/sessions/${world.sessionId}`);
    terminalScreen.attached = false;
    await act(async () => {
      void shell.router.navigate({
        to: '/sessions/$sessionId',
        params: { sessionId: world.sessionId },
        search: { panel: 'terminal' } as never,
      });
    });
    const region = () => (strip === 'panel' ? side() : bottomDock());
    await until(() => Boolean(region()?.querySelector('[data-testid="terminal-leaf"]')));
    expect(live.size).toBe(1);

    await act(async () => {
      void shell.router.navigate({ to: '/sessions/$sessionId', params: { sessionId: other } });
    });
    await settle();
    await until(() => pathname(shell) === `/sessions/${other}`);

    expect(live.size).toBe(0);
    expect(document.activeElement?.closest('[data-testid="terminal-leaf"]') ?? null).toBeNull();
  },
);

it('패널이 닫힌 대화 A에서 빠른 열기로 문서를 고르고 그 문서가 열리기 전에 파일 탭이 있는 대화 B로 간다 → 빠른 열기는 대화가 바뀐 뒤에 열린 문서를 버려, 그 문서는 B의 파일 탭에 열리지 않는다', async () => {
  const world = await createShellWorld({ server: true, folder: true });
  const server = world.server as NonNullable<ShellWorld['server']>;
  const other = await world.createConversation('Other');
  remember(other, [{ kind: 'files' }], 'files');
  // Opening the document waits until the test lets it go.
  const realOpen = server.documents.open.bind(server.documents);
  let release = () => {};
  const opened = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.spyOn(server.documents, 'open').mockImplementation(async (...args) => {
    await opened;
    return realOpen(...args);
  });
  const shell = await open(world, `/sessions/${world.sessionId}`);
  expect(tabNames()).toEqual([]);
  await act(async () => {
    window.dispatchEvent(new Event('corral:quick-open'));
  });
  await settle();
  const option = () =>
    [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((row) =>
      row.textContent?.includes(server.path),
    );
  await until(() => Boolean(option()));
  await act(async () => option()?.click());

  await act(async () => {
    void shell.router.navigate({ to: '/sessions/$sessionId', params: { sessionId: other } });
  });
  await until(() => pathname(shell) === `/sessions/${other}`);
  await until(() => selectedName() === W.files);
  await settle();
  // A's document is ready only now, with B's dock on screen.
  await act(async () => release());
  await settle();

  expect(side()?.querySelector('[data-testid="document-leaf"]') ?? null).toBeNull();
});

it('실행 #1 탭이 옆에 있고 포커스가 그 탭에 있다 → 창이 좁아져 패널이 물러난다 → 포커스는 대화의 입력란으로 간다', async () => {
  const { world } = await quietRun();
  const shell = await open(world, `/sessions/${world.sessionId}`);
  await openRunTab();
  expect(document.activeElement).toBe(tabNamed(W.run));

  await shell.setWidth(NARROW);

  expect(presentation()).toBe('withdrawn');
  expect(document.activeElement).toBe(
    document.querySelector('[data-testid="chat-composer"] textarea'),
  );
});

it('대화 A 안에서 파일 탭이 선택된 패널이 넓힘이다 → 이 대화의 메시지 링크를 따라간다 → 포커스는 그 메시지에 있다', async () => {
  const { world } = await quietRun({ folder: true });
  const entry = await firstEntry(world);
  remember(world.sessionId, [{ kind: 'files' }], 'files');
  const shell = await open(world, `/sessions/${world.sessionId}`);
  await until(() => selectedName() === W.files);
  await press(maximizeButton());

  await act(async () => {
    void shell.router.navigate({
      to: '/sessions/$sessionId',
      params: { sessionId: world.sessionId },
      search: { message: entry } as never,
    });
  });
  await settle();
  await until(() => Boolean(linkedRow()) && document.activeElement === linkedRow());

  expect(presentation()).toBe('beside');
  expect(document.activeElement).toBe(linkedRow());
});

/** The run tab's instruction field for the execution the address names, opened from its side. */

const composerInput = () =>
  document.querySelector<HTMLTextAreaElement>('[data-testid="chat-composer"] textarea');

it.each([
  ['응답하기를 실은 panel=run 링크', 'respond'],
  ['실행이 없는 대화의 panel=run 링크', 'no-run'],
] as const)(
  '파일 탭이 선택돼 있고 포커스가 입력란에 있다 → %s를 따라간다 → 아무 탭도 열리거나 골라지지 않고 포커스는 입력란에 남는다',
  async (_link, kind) => {
    const world =
      kind === 'respond'
        ? (await quietRun({ folder: true })).world
        : await createShellWorld({ folder: true });
    const runId = kind === 'respond' ? (await world.transport.listRuns())[0]?.runId : undefined;
    remember(world.sessionId, [{ kind: 'files' }], 'files');
    const shell = await open(world, `/sessions/${world.sessionId}`);
    await until(() => selectedName() === W.files);
    await act(async () => composerInput()?.focus());
    expect(document.activeElement).toBe(composerInput());

    await act(async () => {
      void shell.router.navigate({
        to: '/sessions/$sessionId',
        params: { sessionId: world.sessionId },
        search: (kind === 'respond'
          ? { panel: 'run', run: runId, respond: true }
          : { panel: 'run' }) as never,
      });
    });
    await settle();
    await until(() => search(shell).panel === 'files');

    expect(selectedName()).toBe(W.files);
    expect(document.activeElement).toBe(composerInput());
  },
);

it('실행이 없는 대화에서 파일 탭이 선택돼 있고 포커스가 입력란에 있다 → 실행 탭을 여는 길(open, 실행 없음)을 부른다 → 포커스는 입력란에 남는다', async () => {
  const world = await createShellWorld({ folder: true });
  remember(world.sessionId, [{ kind: 'files' }], 'files');
  await open(world, `/sessions/${world.sessionId}`);
  await until(() => selectedName() === W.files);
  await act(async () => composerInput()?.focus());

  // The command way to the run tab, with no run in the conversation.
  const command = registeredCommands().find((entry) => entry.id === 'panel:run');
  expect(command).toBeDefined();
  await act(async () => {
    await command?.run();
  });
  await settle();

  expect(selectedName()).toBe(W.files);
  expect(document.activeElement).toBe(composerInput());
});

it('explains how to start the first run when /run has no run to open', async () => {
  const world = await createShellWorld();
  await open(world, '/run');
  const empty = () => document.querySelector('[data-testid="no-runs"]');
  await until(() => Boolean(empty()));
  expect(empty()?.textContent).toContain('No runs yet');
  expect(empty()?.querySelector('a')?.textContent).toContain('New conversation');
});

it('대화가 둘이고 포커스가 초안을 쓰던 입력란에 있다 → 다음 대화 단축키를 누른다 → 다른 대화가 열리고 포커스는 그 입력란에 있다 → 다시 누른다 → 처음 대화로 돌아오고 초안은 그대로다', async () => {
  const world = await createShellWorld();
  const other = await world.createConversation('Other');
  const shell = await open(world, `/sessions/${world.sessionId}`);
  await until(() => Boolean(composerInput()));
  await typeDraft('half a thought');
  const next = { key: ']', code: 'BracketRight', ctrlKey: true, altKey: true };
  const arrived = (sessionId: string) =>
    pathname(shell) === `/sessions/${sessionId}` && document.activeElement === composerInput();

  await key(composerInput() as HTMLElement, next);
  await until(() => arrived(other), 10_000);
  expect(pathname(shell)).toBe(`/sessions/${other}`);
  expect(document.activeElement).toBe(composerInput());
  expect(draft()).toBe('');

  await key(composerInput() as HTMLElement, next);
  await until(() => arrived(world.sessionId), 10_000);
  expect(pathname(shell)).toBe(`/sessions/${world.sessionId}`);
  expect(document.activeElement).toBe(composerInput());
  expect(draft()).toBe('half a thought');
});

it('파일 · 변경 탭이 열려 있고 변경 탭이 선택돼 있으며 포커스가 입력란에 있다 → 설정만 바뀐 주소로 간다 → 포커스는 변경 탭으로 옮겨지지 않는다', async () => {
  const world = await createShellWorld({ folder: true });
  remember(world.sessionId, [{ kind: 'files' }, { kind: 'changes' }], 'changes');
  const shell = await open(world, `/sessions/${world.sessionId}`);
  await until(() => selectedName() === W.changes);
  await until(() => search(shell).panel === 'changes');
  const shownSearch = { ...search(shell) };
  await act(async () => composerInput()?.focus());
  // The settings dialog takes the focus as it opens: the tab is watched for the focus instead.
  let tabFocused = 0;
  const watched = tabNamed(W.changes) as HTMLElement;
  const count = () => {
    tabFocused += 1;
  };
  watched.addEventListener('focus', count);

  await act(async () => {
    void shell.router.navigate({
      to: '/sessions/$sessionId',
      params: { sessionId: world.sessionId },
      search: { ...shownSearch, settings: 'shortcuts' } as never,
    });
  });
  await settle();
  watched.removeEventListener('focus', count);
  expect(search(shell).settings).toBe('shortcuts');
  expect(tabFocused).toBe(0);
});

it('대화의 행에서 연 실행 #1 탭이 옆에 있다 → 패널 밖의 링크가 지금 주소 그대로를 가리키고 그것을 따라간다 → 포커스는 탭으로 가지 않고, 그 뒤 패널을 닫으면 포커스는 행의 조작으로 간다', async () => {
  const { world } = await quietRun();
  const shell = await open(world, `/sessions/${world.sessionId}`);
  await openRunTab();
  const opener = toggleButton();
  // The entry shown is the frame's own write: following a link to it makes a new entry.
  expect(
    typeof (shell.router.state.location.state as unknown as Record<string, unknown>)
      .corralPanelWrite,
  ).toBe('string');
  const shownSearch = { ...search(shell) };
  const entries = shell.history.length;
  const link = document.createElement('a');
  link.href = '#';
  link.textContent = 'Same address';
  main()?.append(link);
  cleanups.push(() => link.remove());
  await act(async () => link.focus());
  let tabFocused = 0;
  const watched = tabNamed(W.run) as HTMLElement;
  const count = () => {
    tabFocused += 1;
  };
  watched.addEventListener('focus', count);

  await act(async () => {
    void shell.router.navigate({
      to: '/sessions/$sessionId',
      params: { sessionId: world.sessionId },
      search: shownSearch as never,
    });
  });
  await settle();
  watched.removeEventListener('focus', count);
  expect(shell.history.length).toBe(entries + 1);
  expect(tabFocused).toBe(0);
  expect(document.activeElement).toBe(link);

  // The opener is still the row's control: closing with the focus inside goes back to it.
  await act(async () => watched.focus());
  await key(watched, TOGGLE_KEY);
  await until(() => presentation() === 'closed');
  expect(document.activeElement).toBe(opener);
});

it('실행 #1 탭을 대화의 행에서 열었다가 닫았다 → 패널 밖의 링크로 다시 연다 → 포커스가 패널 안에 있을 때 패널을 닫으면 포커스는 그 링크로 간다', async () => {
  const { world, runId } = await quietRun();
  const shell = await open(world, `/sessions/${world.sessionId}`);
  // An earlier opening, from the answer row's control, still on screen afterwards.
  await openRunTab();
  await key(document.activeElement as HTMLElement, TOGGLE_KEY);
  await until(() => presentation() === 'closed');
  expect(document.activeElement).toBe(toggleButton());

  // A link outside the panel that keeps the focus after it is followed. (The conversation's own
  // panel links, in a role's row or a branch, do not appear in this fixture's runs.)
  const link = document.createElement('a');
  link.href = `/sessions/${world.sessionId}?panel=run&run=${runId}`;
  link.textContent = 'Run link';
  main()?.append(link);
  cleanups.push(() => link.remove());
  await act(async () => link.focus());
  await act(async () => {
    void shell.router.navigate({
      to: '/sessions/$sessionId',
      params: { sessionId: world.sessionId },
      search: { panel: 'run', run: runId } as never,
    });
  });
  await settle();
  await until(() => document.activeElement === tabNamed(W.run));

  await key(document.activeElement as HTMLElement, TOGGLE_KEY);
  await until(() => presentation() === 'closed');
  expect(document.activeElement).toBe(link);
});

it('닫히는 중인 대화상자의 조작으로 패널을 열었다 → 포커스가 패널 안에 있을 때 패널을 닫으면 포커스는 여닫기 버튼으로 간다', async () => {
  const { world, runId } = await quietRun();
  const shell = await open(world, `/sessions/${world.sessionId}`);
  const leaving = document.createElement('div');
  leaving.setAttribute('role', 'dialog');
  const choice = leaving.appendChild(document.createElement('button'));
  document.body.append(leaving);
  cleanups.push(() => leaving.remove());
  await act(async () => choice.focus());
  await act(async () => {
    void shell.router.navigate({
      to: '/sessions/$sessionId',
      params: { sessionId: world.sessionId },
      search: { panel: 'run', run: runId } as never,
    });
  });
  await settle();
  await until(() => document.activeElement === tabNamed(W.run));

  await key(document.activeElement as HTMLElement, TOGGLE_KEY);
  await until(() => presentation() === 'closed');
  expect(document.activeElement).toBe(toggleButton());
});

it.each([['빠른 열기로 열었고 그 목록은 닫혀 사라졌다']] as const)(
  '파일 탭의 문서 안의 링크로 실행 #1 탭을 연다(패널은 %s) → 패널 안의 링크는 패널을 연 조작을 바꾸지 않아, 포커스가 패널 안에 있을 때 패널을 닫으면 포커스는 그 조작으로, 없으면 여닫기 버튼으로 간다',
  async () => {
    const world = await createShellWorld({ server: true, folder: true });
    const server = world.server as NonNullable<ShellWorld['server']>;
    const runId = await world.startRun();
    await world.working(runId, 1);
    documentLink.current = { sessionId: world.sessionId, search: { panel: 'run', run: runId } };
    await open(world, `/sessions/${world.sessionId}`);
    await act(async () => {
      window.dispatchEvent(new Event('corral:quick-open'));
    });
    await settle();
    const option = () =>
      [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((row) =>
        row.textContent?.includes(server.path),
      );
    await until(() => Boolean(option()));
    await press(option());
    await until(() => Boolean(side()?.querySelector('[data-testid="document-link"]')));

    await press(side()?.querySelector<HTMLElement>('[data-testid="document-link"]'));
    await until(() => selectedName() === W.run);
    await until(() => document.activeElement === tabNamed(W.run));
    await key(document.activeElement as HTMLElement, TOGGLE_KEY);
    await until(() => presentation() === 'closed');

    expect(document.activeElement).toBe(toggleButton());
  },
);

it('실행 #1 탭이 선택돼 있고 포커스가 입력란에 있다 → 그 실행에 응답하기를 실은 panel=run 링크를 따라간다 → 탭을 연 것이 아니어서 포커스는 탭으로 가지 않는다', async () => {
  const { world, runId } = await quietRun();
  remember(world.sessionId, [{ kind: 'run', runId }], `run:${runId}`);
  const shell = await open(world, `/sessions/${world.sessionId}`);
  await until(() => selectedName() === W.run);
  await act(async () => composerInput()?.focus());
  let tabFocused = 0;
  const watched = tabNamed(W.run) as HTMLElement;
  const count = () => {
    tabFocused += 1;
  };
  watched.addEventListener('focus', count);

  await act(async () => {
    void shell.router.navigate({
      to: '/sessions/$sessionId',
      params: { sessionId: world.sessionId },
      search: { panel: 'run', run: runId, respond: true } as never,
    });
  });
  await settle();
  watched.removeEventListener('focus', count);

  expect(selectedName()).toBe(W.run);
  expect(tabFocused).toBe(0);
});

it.each([
  ['링크', 'link', 'composer'],
  ['링크', 'link', 'page'],
  ['링크', 'link', 'tab'],
  ['뒤로 가기', 'back', 'composer'],
  ['뒤로 가기', 'back', 'page'],
  ['뒤로 가기', 'back', 'tab'],
] as const)(
  '패널이 옆에 있는 대화에서 패널이 닫힌 채 되살아나는 다른 대화로 %s로 간다(%s, 포커스는 %s에) → 들어온 것은 패널을 닫은 것이 아니어서 포커스는 여닫기 버튼으로 가지 않는다',
  async (_how, how, where) => {
    const { world, runId } = await quietRun({ folder: true });
    const other = await world.createConversation('Other');
    // Both conversations have entries: the composer's own first focus does not stand in.
    await world.services.repository.addSessionEntry(other, {
      intent: 'next',
      text: 'Earlier request',
      state: 'refused',
      detail: 'Not now',
    });
    remember(other, [{ kind: 'changes' }], 'changes');
    remember(world.sessionId, [{ kind: 'run', runId }], `run:${runId}`, false);
    // Back: from the closed conversation to the open one first, then back.
    const shell = await open(world, `/sessions/${how === 'back' ? world.sessionId : other}`);
    if (how === 'back') await sidebarLink(shell, other);
    await until(() => selectedName() === W.changes);
    expect(presentation()).toBe('beside');
    if (where === 'composer') await act(async () => composerInput()?.focus());
    if (where === 'page') await act(async () => (document.activeElement as HTMLElement)?.blur());
    if (where === 'tab') await act(async () => tabNamed(W.changes)?.focus());

    if (how === 'back') await back(shell);
    else await sidebarLink(shell, world.sessionId);
    await until(() => pathname(shell) === `/sessions/${world.sessionId}`);
    await settle();

    expect(presentation()).toBe('closed');
    expect(document.activeElement).not.toBe(toggleButton());
  },
);

const titleMenu = () => document.querySelector<HTMLButtonElement>('[data-title-menu]');
async function pressDetails() {
  await press(titleMenu() ?? undefined);
  const item = () =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((row) =>
      row.textContent?.includes(messages.SessionDetails.title),
    );
  await until(() => Boolean(item()));
  await press(item());
}

it('does not claim the linked folder has no worktree before a successful worktree read', async () => {
  const world = await createShellWorld({ server: true, folder: true });
  const pending = Promise.withResolvers<null>();
  Object.assign(world.services.workspaces!, {
    binding: async () => ({ path: '/sample/repository', isGit: true, missing: false }),
    worktree: () => pending.promise,
  });
  await open(world, `/sessions/${world.sessionId}`, NARROW);
  await pressDetails();
  const details = () => document.querySelector('[data-session-details]')?.textContent;
  expect(details()).toContain('repository');
  expect(details()).not.toContain(messages.SessionDetails.direct);
  await act(async () => pending.reject(new Error('offline')));
  await settle();
  expect(details()).toContain(messages.SessionDetails.failed);
  expect(details()).not.toContain(messages.SessionDetails.direct);
});

it('opens a linked PR from session details, focuses its outer tab and restores the trigger after drawer dismissal', async () => {
  const world = await createShellWorld({ server: true });
  Object.assign(world.services, {
    automation: { prImages: async () => ({ originRepository: 'acme/widgets' }) },
  });
  Object.assign(world.services.workspaces!, {
    pullRequestPassive: async () => ({
      kind: 'open',
      branch: 'feature',
      base: 'main',
      head: 'c'.repeat(40),
      observedAt: new Date().toISOString(),
      pr: {
        number: 12,
        title: 'Fix the login check',
        state: 'open',
        url: 'https://github.com/acme/widgets/pull/12',
        headSha: 'c'.repeat(40),
      },
    }),
  });
  const shell = await open(world, `/sessions/${world.sessionId}`, NARROW);
  const trigger = () => titleMenu();
  await pressDetails();
  const pr = () =>
    [...document.querySelectorAll<HTMLButtonElement>('[data-session-details] button')].find((b) =>
      b.textContent?.includes('Fix the login check'),
    );
  await until(() => !!pr());
  await press(pr());
  expect(search(shell)).toMatchObject({ panel: 'pr', repository: 'acme/widgets', pr: 12 });
  expect(selectedName()).toContain('#12');
  expect(document.activeElement).toBe(selectedTab());
  await pressDetails();
  await key(document.activeElement!, { key: 'Escape' });
  expect(presentation()).toBe('drawer');
  expect(document.activeElement).toBe(trigger());
  expect(document.querySelector('[data-session-details]')).toBeNull();
  await act(async () => selectedTab()?.focus());
  expect(document.activeElement).toBe(selectedTab());
  const dismissed = await key(document.activeElement!, { key: 'Escape' });
  expect(dismissed.defaultPrevented).toBe(true);
  await until(() => presentation() === 'closed');
  expect(presentation()).toBe('closed');
  expect(document.activeElement).toBe(trigger());
});

it('restores the current details trigger when an inline action has lost its place to the panel', async () => {
  const original = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.parentElement?.hasAttribute('data-chat-view') &&
      this.classList.contains('pointer-events-none')
      ? new DOMRect(0, 0, 1400, 680)
      : original.call(this);
  });
  const world = await createShellWorld({ folder: true });
  await open(world, `/sessions/${world.sessionId}`);
  const inline = document.querySelector('aside[aria-label="Session details"]');
  await press(buttons('Open Changes', inline)[0]);
  expect(selectedTab()).toBeTruthy();
  expect(document.activeElement).toBe(selectedTab());
  await key(document.activeElement!, TOGGLE_KEY);
  await until(() => presentation() === 'closed');
  expect(document.activeElement).toBe(titleMenu());
});
