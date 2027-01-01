import { expect, type Locator, type Page } from '@playwright/test';
import en from '../../../packages/react/src/messages/en.json' with { type: 'json' };

/** The labels the search helpers use, from a locale's message catalog (English by default). */
type SearchLabels = {
  CommandPalette: {
    label: string;
    button: string;
    search: string;
    searchText: string;
    searchTextEmpty: string;
  };
  SessionSearch: { title: string };
};

// Shared user-facing steps: start a chat directly, or explicitly choose a saved Corral.

/**
 * Opens a library view from the sidebar's Library link. The link keeps the app loaded, as a
 * person moving around does (a browser demo's runs and its `?delay` last until a reload); a
 * window without the sidebar loads the view's address instead.
 */
export async function openLibrary(page: Page, view: 'Resources' | 'Skills') {
  const link = page.getByTestId('app-sidebar').getByRole('link', { name: 'Library', exact: true });
  const opener = page.getByRole('button', { name: 'Show the sidebar', exact: true });
  await expect(link.or(opener).first()).toBeVisible({ timeout: 20_000 });
  if (await link.isVisible()) await link.click();
  else await page.goto(new URL(`/library/${view.toLowerCase()}`, page.url()).href);
  const tab = page
    .getByRole('tablist', { name: 'Library views', exact: true })
    .getByRole('tab', { name: view, exact: true });
  if ((await tab.getAttribute('aria-selected')) !== 'true') await tab.click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
}

export async function openFreshWorkspace(page: Page, timeout = 30000) {
  await page.waitForURL(/^http:\/\/127\.0\.0\.1:\d+\/assistant$/, { timeout });
  const setup = page.getByRole('dialog', { name: /^(Assistant settings|비서 설정)$/ });
  await setup.getByRole('button', { name: /^(Start|이대로 시작)$/ }).click();
  await expect(setup).toBeHidden();
  await expect(page.getByTestId('app-sidebar')).toBeVisible();
  if (await page.getByRole('button', { name: '설정', exact: true }).isVisible()) {
    await page.getByRole('button', { name: '설정', exact: true }).click();
    await page.getByRole('combobox', { name: '언어', exact: true }).click();
    await page.getByRole('option', { name: 'English', exact: true }).click();
    await page.getByRole('button', { name: 'Close settings', exact: true }).click();
  }
}

/**
 * On a project page: starts an empty conversation from the page header, or by the shortcut while
 * the project is empty and its header has no such button.
 */
export async function newConversation(page: Page) {
  const start = page
    .getByRole('main')
    .getByRole('button', { name: /^(New conversation|새 대화)$/ });
  await expect(start.or(page.getByTestId('project-request')).first()).toBeVisible({
    timeout: 20_000,
  });
  if (await start.isVisible()) await start.click();
  else await page.keyboard.press('Control+Alt+n');
  await expect(page).toHaveURL(/\/sessions\/session_/);
}

export async function newConversationFromShortcut(page: Page) {
  await globalSearchButton(page).press('Control+Alt+n');
  await expect(page).toHaveURL(/\/sessions\/session_/);
}

/** From an open project pane, start a conversation in the project opened last. */
export async function newConversationFromSidebar(page: Page) {
  await page
    .getByTestId('app-sidebar')
    .getByRole('link', { name: 'New conversation', exact: true })
    .click();
  await expect(page).toHaveURL(/\/sessions\/session_/);
}

/** Open a project from its path picker, the project list or the current conversation’s folder. */
export async function openProject(page: Page, name?: string) {
  const switcher = page
    .getByRole('navigation', { name: 'Current location', exact: true })
    .getByRole('button', { name: /^Switch project: / });
  const hasPicker = await switcher.isVisible();
  if (!hasPicker && name) {
    if (new URL(page.url()).pathname !== '/projects') await openAllProjects(page);
    await page
      .getByRole('table', { name: 'Projects', exact: true })
      .getByRole('link', { name, exact: true })
      .click();
  } else if (!hasPicker) {
    await page
      .getByTestId('app-sidebar')
      .locator('[data-sidebar-index]')
      .filter({ has: page.locator('[data-session-row] a[aria-current="page"]') })
      .locator('a[data-project-row]')
      .click();
  } else {
    await switcher.click();
    await (name
      ? page.getByRole('menuitemradio', { name, exact: true })
      : page.getByRole('menuitemradio', { checked: true })
    ).click();
  }
  await expect(page).toHaveURL(/\/projects\/[^/?#]+(?:[?#].*)?$/);
}

export async function openAllProjects(page: Page) {
  const sidebar = page.getByTestId('app-sidebar');
  const menu = sidebar.getByRole('button', { name: /^Corral menu · / });
  if (await menu.isVisible()) {
    await menu.click();
    await page.getByRole('menuitem', { name: 'All projects', exact: true }).click();
  } else {
    await sidebar.getByRole('link', { name: 'All projects', exact: true }).click();
  }
  await expect(page).toHaveURL(/\/projects(?:[?#].*)?$/);
}

export async function createProjectFromList(page: Page, name: string) {
  await page.getByRole('button', { name: 'New project', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill(name);
  const created = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/v1/projects',
  );
  await dialog.getByRole('button', { name: 'Create project', exact: true }).click();
  const response = await created;
  expect(response.status()).toBe(201);
  const { project } = await response.json();
  expect(project).toMatchObject({ name, projectId: expect.stringMatching(/^project_[a-z0-9-]+$/) });
  const path = '/projects/' + project.projectId;
  await expect(page).toHaveURL(new URL(path, response.url()).href);
  return path;
}

/** Opens a project tab (Sessions, Runs, Environment, Instructions & memory) on a project page. */
export async function projectTab(page: Page, name: string) {
  const tab = page
    .getByRole('tablist', { name: 'Project views', exact: true })
    // A tab's name may carry its count (Sessions 3).
    .getByRole('tab', { name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`) });
  await tab.click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
}

/** The settings screen: its own list of pages in the sidebar's place, and the chosen page. */
export const settingsScreen = (page: Page) => page.locator('[data-settings-screen]');

/** Opens Settings from the sidebar and, with a name, the page of that name in its list. */
export async function openSettings(page: Page, section?: string) {
  await page
    .getByTestId('app-sidebar')
    .getByRole('button', { name: 'Settings', exact: true })
    .click();
  const screen = settingsScreen(page);
  await expect(screen).toBeVisible();
  if (section) {
    await screen
      .getByTestId('settings-sidebar')
      .getByRole('link', { name: section, exact: true })
      .click();
    await expect(
      screen.getByRole('heading', { level: 1, name: section, exact: true }),
    ).toBeVisible();
  }
  return screen;
}

/** Opens the command palette from the sidebar's search field; returns the palette and its field. */
export async function openSidebarSearch(page: Page, m: SearchLabels = en) {
  await page
    .getByTestId('app-sidebar')
    .getByRole('textbox', { name: m.CommandPalette.button, exact: true })
    .click();
  const palette = page.getByRole('dialog', { name: m.CommandPalette.label, exact: true });
  const input = palette.getByRole('combobox', {
    name: m.CommandPalette.search,
    exact: true,
  });
  await expect(input).toBeFocused();
  return { palette, input };
}

/**
 * Opens the search of message and result text (server mode): the palette's last entry for what
 * was typed in it. Returns the search dialog.
 */
export async function openTextSearch(page: Page, query = '', m: SearchLabels = en) {
  const { palette, input } = await openSidebarSearch(page, m);
  if (query) await input.fill(query);
  await palette
    .getByRole('option', {
      name: query
        ? m.CommandPalette.searchText.replace('{query}', query)
        : m.CommandPalette.searchTextEmpty,
    })
    .click();
  const dialog = page.getByRole('dialog', { name: m.SessionSearch.title, exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
}

/** A project's own settings page: its source folder, checks, tools, schedules and worktrees. */
export const openProjectSettings = (page: Page, project = 'My project') =>
  openSettings(page, project);

/** In Settings › Models: one of its groups; Connections says how many there are after its name. */
export async function modelSettingsGroup(
  page: Page,
  name: 'Connections' | 'Image generation' | 'Local AI',
) {
  const group = settingsScreen(page).getByRole('region', { name: new RegExp(`^${name}( \\d+)?$`) });
  await expect(group).toBeVisible();
  return group;
}

/**
 * In Settings › Models: opens Add provider from Connections and returns its dialog.
 * With `provider` (a name in its directory, such as `OpenAI` or `OpenAI-compatible address`),
 * picks it and returns the dialog on that provider's face, which is titled by its name.
 */
export async function addConnection(page: Page, provider?: string) {
  const panel = await modelSettingsGroup(page, 'Connections');
  await panel.getByRole('button', { name: 'Add provider', exact: true }).click();
  const directory = page.getByRole('dialog', { name: 'Add provider', exact: true });
  await expect(
    directory.getByRole('textbox', { name: 'Search providers', exact: true }),
  ).toBeFocused();
  if (!provider) return directory;
  const escaped = provider.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // A row reads its name, then how it connects (and whether it is connected already).
  await directory
    .getByRole('group', { name: 'Providers', exact: true })
    .getByRole('button', { name: new RegExp(`^${escaped}(?: |$)`) })
    .click();
  const face = page.getByRole('dialog', { name: provider, exact: true });
  await expect(face).toBeVisible();
  return face;
}

/**
 * Chooses a model in a form's model field (a meeting participant,
 * the Markdown agent import): the field opens the searchable list of models, whose search takes
 * the focus, and the option is picked by its name (the model's name, then the profile's when it
 * differs, then Image input when that is confirmed). Returns once the list has closed.
 */
export async function chooseModel(page: Page, field: string, option: string | RegExp) {
  const escaped = field.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  await page.getByRole('button', { name: new RegExp(`^${escaped}: `) }).click();
  const list = page.getByRole('dialog', { name: field, exact: true });
  await expect(
    list.getByRole('combobox', { name: en.ModelSelect.search, exact: true }),
  ).toBeFocused();
  await list
    .getByRole(
      'option',
      typeof option === 'string' ? { name: option, exact: true } : { name: option },
    )
    .click();
  await expect(list).toBeHidden();
}

/**
 * In Library › Harnesses, with a harness open: opens one of its parts (`MCP servers`, `Registered
 * checks`, `Allowed tool names`), each a row that says what it holds until it is opened.
 */
export async function openHarnessPart(page: Page, name: string) {
  const part = page.getByRole('button', { name: new RegExp(`^${name}\\b`), expanded: false });
  await part.click();
}

/** In Library › Harnesses: saves the open harness and waits for its revision. */
export async function saveHarness(page: Page, revision: number) {
  await page.getByRole('main').getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByTestId('harness-status')).toHaveText(`Saved revision ${revision}`);
}

/** Leaves settings and waits for the work behind them. */
export async function closeSettings(page: Page) {
  await settingsScreen(page).getByRole('button', { name: 'Close settings', exact: true }).click();
  await expect(settingsScreen(page)).toHaveCount(0);
}

export async function openQueue(page: Page) {
  const queue = page.getByRole('region', { name: 'Queued requests', exact: true });
  const summary = queue.getByRole('button', { name: /messages? queued/ });
  await expect(summary).toBeVisible();
  if ((await summary.getAttribute('aria-expanded')) === 'false') await summary.click();
  await expect(summary).toHaveAttribute('aria-expanded', 'true');
  return queue;
}

export async function disableQueueAutoStart(page: Page) {
  const queue = await openQueue(page);
  const auto = queue.getByRole('switch', {
    name: 'Start the next queued request when the run ends',
    exact: true,
  });
  await expect(auto).toBeChecked();
  await auto.click();
  await expect(auto).not.toBeChecked();
}

/** The mounted request box; hidden views are included for draft-preservation assertions. */
export const requestBox = (page: Page) =>
  page.getByRole('textbox', { name: 'Request', exact: true, includeHidden: true });

/** Runs a `/` command from the request box, keeping nothing else typed. */
export async function slash(page: Page, command: string) {
  const box = requestBox(page);
  await box.fill(`/${command}`);
  await expect(page.getByRole('listbox', { name: 'Commands' })).toBeVisible();
  await box.press('Enter');
}

// The session screen (features/session-panel.md): the conversation is always on screen, and the
// panel beside it holds closable tabs (Files, Changes, Trace, Results) with a "+" list. The
// panel is closed, beside, maximized, a drawer (no room) or withdrawn.

/** The panel beside the conversation: a region named Panel while it is on screen. */
export const sessionPanel = (page: Page) =>
  page.getByRole('region', { name: 'Panel', exact: true });

/** The panel's strip of open tabs. */
const panelStrip = (page: Page) =>
  sessionPanel(page).getByRole('tablist', { name: 'Panel tabs', exact: true });

/** One open tab of the panel by its name: Files, Changes, Results, Trace (one per conversation). */
export const panelTabNamed = (page: Page, name: string | RegExp) =>
  panelStrip(page).getByRole('tab', typeof name === 'string' ? { name, exact: true } : { name });

/** What the selected tab shows: the panel's tabpanel named after that tab. */
export const panelContent = (page: Page, name: string | RegExp) =>
  sessionPanel(page).getByRole(
    'tabpanel',
    typeof name === 'string' ? { name, exact: true } : { name },
  );

/** The top bar's panel toggle: pressed while the panel is on screen (beside, maximized, drawer). */
export const panelToggle = (page: Page) =>
  page.getByRole('banner').getByRole('button', { name: 'Show or hide the panel', exact: true });

const RUN_TAB = /^Trace$/;
/** The tab each item of the "+" list opens. */
const PLUS_TAB = { Files: 'Files', Changes: 'Changes', Trace: RUN_TAB, Results: 'Results' };

/** Waits until the panel's selected tab is the one named. */
async function tabSelected(page: Page, name: string | RegExp) {
  await expect(panelStrip(page).getByRole('tab', { selected: true })).toHaveAccessibleName(name);
}

export async function selectTraceRequest(page: Page, index?: number) {
  await tabSelected(page, 'Trace');
  if (index === undefined) return;
  const history = page.locator('[data-trace-requests]');
  if (index === 1 && !(await history.count())) return;
  await history.click();
  const rows = page.getByRole('menu', { name: 'Request history' }).getByRole('menuitem');
  await expect(rows.first()).toBeVisible();
  await rows.nth((await rows.count()) - index).click();
}

export async function openPanelTab(
  page: Page,
  item: keyof typeof PLUS_TAB,
  { run }: { run?: number } = {},
) {
  const toggle = panelToggle(page);
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute('aria-pressed')) !== 'true') await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  const panel = sessionPanel(page);
  // The panel shows one of two things, never both: its open tabs, whose head holds the "+" after
  // the last tab, or no tabs, and then its body leads with the same list under one line.
  const head = panel
    .locator('[data-slot="tabs-closable"]')
    .filter({ has: page.getByRole('tablist', { name: 'Panel tabs', exact: true }) });
  const empty = panel.getByText('Nothing is open beside the conversation', { exact: true });
  await expect(head.or(empty)).toBeVisible();
  if (item === 'Trace' && (await panelTabNamed(page, 'Trace').count())) {
    await panelTabNamed(page, 'Trace').click();
    return selectTraceRequest(page, run);
  }
  let entry: Locator;
  if (await head.isVisible()) {
    await head
      .locator('[data-slot="tabs-closable-trailing"]')
      .getByRole('button', { name: 'Open in panel', exact: true })
      .click();
    entry = page.getByRole('menuitem', { name: item, exact: true });
  } else
    entry = empty.locator('..').getByRole('list').getByRole('button', { name: item, exact: true });
  if (item === 'Trace') {
    await entry.click();
    return selectTraceRequest(page, run);
  }
  await entry.click();
  await tabSelected(page, PLUS_TAB[item]);
}

/**
 * Shows the folder tree: the tree column beside the selected document on a wide panel, else the
 * Files tab (features/session-panel.md 파일 탭과 트리 열).
 */
export async function showTree(page: Page) {
  const column = sessionPanel(page).getByRole('region', { name: 'Files', exact: true });
  if (await column.isVisible()) return;
  await selectPanelTab(page, 'Files');
}

/** Selects an open tab in the panel's strip. */
export async function selectPanelTab(page: Page, name: string | RegExp) {
  const tab = panelTabNamed(page, name);
  await tab.click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
}

/**
 * Maximizes the panel with its head's button: the panel takes the work area and the conversation
 * is hidden behind it. A maximized panel is left as it is.
 */
export async function maximizePanel(page: Page) {
  const maximize = sessionPanel(page).getByRole('button', { name: 'Maximize panel', exact: true });
  if ((await maximize.getAttribute('aria-pressed')) !== 'true') await maximize.click();
  await expect(maximize).toHaveAttribute('aria-pressed', 'true');
}

/** Opens the whole trace: the run tab, maximized. A drawer already shows all of it. */
export async function openTrace(page: Page) {
  await openPanelTab(page, 'Trace');
  const whole = page.getByTestId('run-header').filter({ visible: true });
  const maximize = sessionPanel(page).getByRole('button', { name: 'Maximize panel', exact: true });
  await expect(whole.or(maximize).first()).toBeVisible();
  if (await maximize.isVisible()) await maximizePanel(page);
}

/** Reads one of the trace's further views, kept under "More". */
export async function chooseMoreView(page: Page, name: string | RegExp) {
  const row = page.locator('[data-run-view-row]').filter({ visible: true });
  await row.getByRole('button', { name: /^(More|더 보기)$/ }).click();
  await page.getByRole('menuitem', { name }).click();
}

/** Unfolds the groups of quiet calls in the trace's ledger. */
export async function unfoldCalls(scope: Locator) {
  const folds = scope.locator('[data-record-group][aria-expanded="false"]');
  while (await folds.count()) await folds.first().click();
}

/** Opens one recorded call in the trace, unfolding the quiet calls it may stand among. */
export async function inspectCall(scope: Locator, callId: string) {
  const call = scope.locator(`[data-trace-call="${callId}"] button`).first();
  const folds = scope.locator('[data-record-group][aria-expanded="false"]');
  await expect(call.or(folds).first()).toBeVisible();
  if (!(await call.count())) await unfoldCalls(scope);
  const chosen = async () =>
    (await call.getAttribute('aria-pressed')) === 'true' ||
    (await call.getAttribute('aria-expanded')) === 'true';
  if (!(await chosen())) await call.press('Enter');
}

/** Restores a maximized panel beside the conversation with its head's button. */
export async function restorePanel(page: Page) {
  const maximize = sessionPanel(page).getByRole('button', { name: 'Maximize panel', exact: true });
  await expect(maximize).toHaveAttribute('aria-pressed', 'true');
  await maximize.click();
  await expect(maximize).toHaveAttribute('aria-pressed', 'false');
}

/**
 * Closes the panel by its toggle, so the conversation has the work area to itself; the tabs stay
 * for the next open. A panel already off screen (closed, or withdrawn for want of room) is left.
 */
export async function closePanel(page: Page) {
  const toggle = panelToggle(page);
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute('aria-pressed')) === 'true') await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(sessionPanel(page)).toBeHidden();
}

/** The bottom dock under the conversation and the panel (session-panel.md 하단 도크). */
export const bottomDock = (page: Page) =>
  page.getByRole('region', { name: 'Bottom dock', exact: true });
/** The top bar's button that opens and closes the bottom dock. */
export const dockToggle = (page: Page) =>
  page.getByRole('button', { name: 'Bottom dock', exact: true });

/** Opens the bottom dock with its button; an open dock is left as it is. */
export async function openDock(page: Page) {
  const toggle = dockToggle(page);
  if ((await toggle.getAttribute('aria-pressed')) !== 'true') await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
}

/**
 * The terminal tab's screen on screen, in the panel or the bottom dock: one terminal, its ⋯ menu
 * and what is happening to it now. Its tab says its state.
 */
export const terminalScreen = (page: Page) => page.locator('[data-terminal-tab-screen]:visible');

/** Chooses one of the terminal screen's ⋯ actions (Refresh terminals, Release input, …). */
export async function terminalAction(page: Page, name: string | RegExp) {
  await terminalScreen(page).getByRole('button', { name: 'Terminal actions', exact: true }).click();
  await page.getByRole('menuitem', { name }).click();
}

/** The one search entry in view: the sidebar's field or strip, or the narrow top bar's button. */
export const globalSearchButton = (page: Page) =>
  page.locator('[data-app-search]').filter({ visible: true });

export function commandPalette(page: Page) {
  const palette = page.getByRole('dialog', { name: en.CommandPalette.label, exact: true });
  const input = palette.getByRole('combobox', { name: en.CommandPalette.search, exact: true });
  return { palette, input };
}

/** The tab that holds each pane the palette opens; a terminal has its own. */
const PANE_TAB: Record<string, string | RegExp> = {
  Files: 'Files',
  Terminal: /^Terminal \d+$/,
  Tasks: 'Tasks',
  Preview: 'Tasks',
  Changes: 'Changes',
  Git: 'Changes',
  Checks: 'Changes',
  Problems: 'Changes',
  Results: 'Results',
  Trace: RUN_TAB,
};

/**
 * Opens a pane with the command palette's "Open …" (Files, Terminal, Tasks, Preview, Changes,
 * Git, Checks, Problems, Results, Run): the tab that holds it opens, or is selected, with
 * that pane in front. The palette is there whatever the panel's state, with or without a folder.
 * A terminal opens where its tab is (the panel or the bottom dock, made in the dock when it has
 * none). Preview is the Tasks tab with Preview in front.
 * Files beside an open document on a wide panel is the tree column, not a tab of the strip.
 */
export async function openPane(page: Page, name: keyof typeof PANE_TAB) {
  await page.keyboard.press('Control+k');
  const { palette, input } = commandPalette(page);
  await input.fill(`Open ${name}`);
  await palette
    .getByRole('option')
    .filter({ has: page.getByText(`Open ${name}`, { exact: true }) })
    .click();
  await expect(palette).toBeHidden();
  const tab = PANE_TAB[name] as string | RegExp;
  if (name === 'Terminal') {
    await expect(terminalScreen(page)).toBeVisible();
    return;
  }
  if (tab === 'Files') {
    // The Files tab selected, or the tree as the column beside the document selected instead.
    const column = sessionPanel(page).getByRole('region', { name: 'Files', exact: true });
    const selected = panelStrip(page).getByRole('tab', {
      name: 'Files',
      exact: true,
      selected: true,
    });
    await expect(selected.or(column)).toBeVisible();
    return;
  }
  await tabSelected(page, tab);
  if (tab === 'Tasks') {
    // The Tasks tab's own tabs: Tasks, or Preview in front.
    const inner = name === 'Preview' ? 'Preview' : 'Tasks';
    await expect(
      panelContent(page, 'Tasks')
        .getByRole('tablist', { name: 'Tasks', exact: true })
        .getByRole('tab', { name: inner, exact: true }),
    ).toHaveAttribute('aria-selected', 'true');
  } else if (tab === 'Changes') {
    // The Changes tab: the changes or a view chosen from its menu, or Problems in their place.
    // Changes alone names no view: one chosen there in the meantime stays.
    const changes = panelContent(page, 'Changes');
    const more = changes.getByRole('button', { name: 'More', exact: true });
    const problems = changes.getByRole('region', { name: 'Problems', exact: true });
    if (name === 'Problems') {
      await expect(problems).toBeVisible();
      await expect(more).toBeHidden();
    } else {
      await expect(more).toBeVisible();
      await expect(problems).toBeHidden();
      if (name !== 'Changes') await expect(changes.getByTestId('changes-view')).toHaveText(name);
    }
  }
}

const paddock = en.Terms.paddock;
const about = en.Terms.about.replace('{term}', paddock.name);
const popup = (page: Page) => page.locator('[data-term-popup]');

/** The term of each info icon on the screen, counted. */
async function icons(page: Page) {
  const all = await page
    .locator('[data-term-hint]')
    .evaluateAll((found) => found.map((icon) => (icon as HTMLElement).dataset.termHint ?? ''));
  const counts: Record<string, number> = {};
  for (const term of all) counts[term] = (counts[term] ?? 0) + 1;
  return counts;
}

/**
 * The icon is named for its term, reads the meaning when pressed, stands right after the title
 * outside it, and the title's line is as tall with it as without it.
 */
export async function expectWorktreeHint(page: Page, title: Locator) {
  await expect(page.getByRole('button', { name: about, exact: true })).toHaveCount(1);
  // Located by its term, so it is found while taken out of the line too.
  const icon = page.locator('[data-term-hint="paddock"]');
  await expect(icon).toHaveAccessibleDescription(paddock.meaning);
  expect(await title.evaluate((node) => node.nextElementSibling?.matches('[data-term-hint]'))).toBe(
    true,
  );
  const line = title.locator('xpath=..');
  const height = async () => (await line.boundingBox())?.height;
  const withIcon = await height();
  await icon.evaluate((node) => {
    (node as HTMLElement).style.display = 'none';
  });
  const without = await height();
  await icon.evaluate((node) => {
    (node as HTMLElement).style.display = '';
  });
  expect(withIcon).toBe(without);
  await icon.click();
  await expect(popup(page).locator('[data-term-meaning]')).toHaveText(paddock.meaning);
  await page.keyboard.press('Escape');
  await expect(popup(page)).toHaveCount(0);
  expect(await icons(page)).toEqual({ paddock: 1 });
}

/** After creation the Worktree offer is replaced by the conversation's review. */
export async function makeSessionWorktree(page: Page) {
  await expect(page).toHaveURL(/\/sessions\/session_/);
  const sessionId = new URL(page.url()).pathname.split('/')[2];
  if (!sessionId) throw new Error('The UI did not create a session');
  await openPanelTab(page, 'Changes');
  const panel = panelContent(page, 'Changes');
  await panel
    .getByRole('region', { name: 'Worktree' })
    .getByRole('button', { name: /Make a worktree from/ })
    .click();
  const reader = panel.getByRole('link', { name: en.ProofBrief.readingView, exact: true });
  await expect(reader).toBeVisible();
  await expect(reader).toHaveAttribute('href', `/review/${sessionId}`);
  return sessionId;
}

/** Opens the Changes tab from "+" and, from its menu, another view of the same changes. */
export async function openChangesView(
  page: Page,
  view: 'Changes' | 'Git' | 'Checkpoints' | 'Check records',
) {
  await openPanelTab(page, 'Changes');
  const panel = panelContent(page, 'Changes');
  const back = panel.getByRole('button', { name: 'Changes', exact: true });
  if (view === 'Changes') {
    if (await back.isVisible()) await back.click();
    await expect(panel.getByTestId('review-summary')).toBeVisible();
    return;
  }
  const title = panel.getByTestId('changes-view');
  if ((await title.isVisible()) && (await title.textContent()) === view) return;
  await panel.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: view, exact: true }).click();
  await expect(title).toHaveText(view);
}

/**
 * Opens a changed file where it is listed and returns its row: beside the conversation the row
 * holds the file's changes, and several files stay open at once.
 */
export async function openReviewFile(page: Page, name: RegExp) {
  const row = page
    .getByRole('navigation', { name: 'Review changes', exact: true })
    .getByRole('listitem')
    .filter({ has: page.locator('[data-review-file]').getByText(name) })
    .first();
  const head = row.locator('[data-review-file]');
  await expect(head).toBeVisible();
  if ((await head.getAttribute('aria-expanded')) !== 'true') await head.click();
  return row;
}

/** Shows the run workspace's Results view: every version the run made. */
export async function showResults(page: Page) {
  await page
    .getByTestId('run-column')
    .getByRole('tablist', { name: 'Run views' })
    .getByRole('tab', { name: 'Results', exact: true })
    .click();
  const view = page.getByTestId('run-column').locator('[data-run-workspace-view="results"]');
  await expect(view).toBeVisible();
  return view;
}

/**
 * Opens a final result from the workspace's Results view into the central document reader.
 */
export async function openResult(page: Page, name?: RegExp) {
  const view = await showResults(page);
  const final = view.getByRole('rowgroup', { name: 'Final results', exact: true });
  await (name ? final.getByRole('button', { name }) : final.getByRole('button').first()).click();
  await expect(page.getByTestId('run-document').getByTestId('run-results')).toBeVisible();
  await expect(page.getByTestId('run-side')).toBeHidden();
}

/**
 * The composer's activity bar (features/composer-flow.md "활동 바"). It says the run's state in
 * words only while no run row on screen does, so tests read its state from its attributes:
 * `data-run` (the presence kind), `data-live` (the session's run is going), `data-line` (what
 * the closed line says: none, summary, role, target, waiting, disconnected).
 */
export const activityBar = (page: Page) => page.getByTestId('activity-bar');

/**
 * The activity bar's closed line: what it says on screen, without its folded panel or its
 * screen-reader announcements.
 */
export const activityLine = (page: Page) => activityBar(page).locator('[data-activity-line]');

/** The session's run is going: the activity bar speaks of a live run. */
export const runGoing = (page: Page) => page.locator('[data-testid="activity-bar"][data-live]');

/** Opens the activity bar's panel, to inspect activity and reported plans. */
export async function openActivity(page: Page) {
  const toggle = activityBar(page).locator('[data-activity-toggle]');
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
}

/** The one control under the input that opens the overview: the context share, else its icon. */
export const overviewTrigger = (page: Page) =>
  page.locator(
    '[data-testid="composer-context-occupancy"], [data-testid="session-summary-trigger"]',
  );

/** Where the draft goes while a run works: stands beside Send while there are words to send. */
export const sendTo = (page: Page) => page.getByRole('combobox', { name: /^(Send to|보낼 곳)$/ });

export async function chooseSendTo(page: Page, value: 'now' | 'next') {
  await sendTo(page).press('Enter');
  await page
    .getByRole('option', {
      name:
        value === 'now'
          ? /^(Add to this work|지금 작업에 추가)/
          : /^(As the next request|다음 요청으로)/,
    })
    .click();
  await expect(page.locator('[data-slot="composer-host"] textarea')).toBeFocused();
}

/** The conversation's title in the top bar, which opens its menu. */
export const titleMenu = (page: Page) => page.locator('[data-title-menu]');

/** Shows or hides the session details from the title menu. */
export async function toggleSessionDetails(page: Page) {
  await titleMenu(page).press('Enter');
  await page.getByRole('menuitem', { name: /^(Session details|세션 상세)$/ }).click();
}

/** Opens the model comparison from the composer's "+" menu. */
export async function openCompareModels(page: Page) {
  await page.getByRole('button', { name: 'Add to request', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Compare models', exact: true }).click();
}

// The same Stop control stays at the right edge of the composer, whether or not the request box has a draft.
export const sendPlaceStop = (page: Page) => page.getByTestId('composer-stop');

/** Stop asks first for concurrent work; when it asks, confirm it. */
export async function stopRun(page: Page) {
  await sendPlaceStop(page).click();
  const asked = await stopConfirmation(page)
    .waitFor({ state: 'visible', timeout: 2_000 })
    .then(() => true)
    .catch(() => false);
  if (asked) await confirmStop(page);
}

/**
 * The whole-run stop's confirmation: the composer's dialog, or a run tab head's popover, both
 * named Stop the run. Its own answer carries the stop's name too, so it is found inside it.
 */
export const stopConfirmation = (page: Page) =>
  page.getByRole('dialog', { name: 'Stop this run?', exact: true });

/** Confirms the whole-run stop the screen is asking about. */
export async function confirmStop(page: Page) {
  await stopConfirmation(page).getByRole('button', { name: 'Stop the run', exact: true }).click();
}

/**
 * Records `count` refused requests in the session, long enough to wrap, so the conversation
 * scrolls and a card in it can leave the screen.
 */
export async function earlierRequests(page: Page, sessionId: string, count: number) {
  await page.evaluate(
    async ({ id, count }) => {
      const { csrfToken } = await (await fetch('/api/v1/session')).json();
      for (let index = 0; index < count; index += 1) {
        await fetch(`/api/v1/sessions/${id}/entries`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
          body: JSON.stringify({
            intent: 'next',
            text: `Earlier request ${index + 1}. ${'Long enough to wrap over lines. '.repeat(3)}`,
            state: 'refused',
          }),
        });
      }
    },
    { id: sessionId, count },
  );
}

/** A visible composer after the latest request succeeds, including when no summary is needed. */
export function lastRunSucceeded(page: Page) {
  return page.getByTestId('chat-composer').filter({
    has: page.locator('[data-testid="activity-bar"][data-run="succeeded"]:not([data-live])'),
  });
}

// Playwright's own dispatchEvent crashes Firefox on Studio's text fields; the same event built in the page does not.
export const dispatchInPage = (
  target: Locator,
  type: 'keydown' | 'compositionstart' | 'compositionupdate' | 'compositionend',
  init: { key?: string; code?: string; keyCode?: number; isComposing?: boolean; data?: string },
) =>
  target.evaluate(
    (element, [eventType, eventInit]) => {
      const options = { bubbles: true, cancelable: true, composed: true, ...eventInit };
      element.dispatchEvent(
        eventType === 'keydown'
          ? new KeyboardEvent(eventType, options)
          : new CompositionEvent(eventType, options),
      );
    },
    [type, init] as const,
  );

export async function askBeforeTools(page: Page) {
  const chip = page.getByRole('combobox', {
    name: 'Permissions in this conversation',
    exact: true,
  });
  await chip.click();
  await page
    .getByRole('option')
    .filter({ has: page.getByText('Ask', { exact: true }) })
    .click();
  await expect(chip).toContainText('Ask');
}

export async function chooseInRecordMenu(page: Page, name: string | RegExp) {
  await page
    .getByTestId('run-monitor')
    .getByRole('button', { name: /^(More|더 보기)$/ })
    .click();
  await page.getByRole('menuitem', { name }).click();
}
