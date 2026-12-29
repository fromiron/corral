import AxeBuilder from '@axe-core/playwright';
import type { Locator, Page } from '@playwright/test';
import { newConversation } from '../workbench.ts';
import { expect, test } from './harness.ts';
import { seedWorkspace } from './seed-workspace.ts';

const preferencesKey = 'corral:workbench:v1';

async function savedSidebar(page: Page) {
  return page.evaluate((key) => {
    const saved = JSON.parse(localStorage.getItem(key) ?? '{}');
    return { width: saved.sidebarWidth, open: saved.sidebarOpen };
  }, preferencesKey);
}

async function dragRail(page: Page, rail: Locator, distance: number) {
  // Hover waits for the source shell's width animation before measuring the rail.
  await rail.hover();
  const box = await rail.boundingBox();
  if (!box) throw new Error('Missing sidebar resize rail');
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + distance, y, { steps: 12 });
  await page.mouse.up();
}

test('source sidebar rail persists keyboard and pointer width changes and click collapse', async ({
  page,
  corral,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await corral.open('/projects/default');
  const rail = page.getByRole('separator', { name: 'Sidebar width', exact: true });
  await expect(rail).toHaveAttribute('aria-valuenow', '220');
  const connection = page.getByTestId('app-sidebar').getByTestId('sidebar-connection');
  await expect(connection).toHaveText('Simulated');
  await expect(connection).toBeInViewport({ ratio: 0.99 });
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(rail).toHaveAttribute('aria-valuemin', '220');
  await expect(rail).toHaveAttribute('aria-valuemax', '420');
  await expect(rail).toHaveAttribute('aria-valuenow', '256');
  await rail.focus();
  await rail.press('ArrowRight');
  await expect(rail).toHaveAttribute('aria-valuenow', '272');
  await expect.poll(() => savedSidebar(page)).toEqual({ width: 272, open: true });
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(rail).toHaveAttribute('aria-valuenow', '272');

  await dragRail(page, rail, 240);
  await expect(rail).toHaveAttribute('aria-valuenow', '420');
  await expect.poll(() => savedSidebar(page)).toEqual({ width: 420, open: true });
  await page.reload();
  await expect(rail).toHaveAttribute('aria-valuenow', '420');
  await rail.press('ArrowRight');
  await expect(rail).toHaveAttribute('aria-valuenow', '420');

  await dragRail(page, rail, -200);
  await expect(rail).toHaveAttribute('aria-valuenow', '220');
  await rail.press('ArrowLeft');
  await expect(rail).toHaveAttribute('aria-valuenow', '220');
  await expect.poll(() => savedSidebar(page)).toEqual({ width: 220, open: true });
  await page.reload();
  await expect(rail).toHaveAttribute('aria-valuenow', '220');

  await rail.click();
  await expect.poll(() => savedSidebar(page)).toEqual({ width: 220, open: false });
  await page.reload();
  const show = page.getByRole('button', { name: 'Show the sidebar', exact: true });
  await expect(show).toBeVisible();
  await show.click();
  await expect(rail).toBeVisible();
  await expect(rail).toHaveAttribute('aria-valuenow', '220');
  await expect.poll(() => savedSidebar(page)).toEqual({ width: 220, open: true });
  expect(corral.errors).toEqual([]);
});

for (const reducedMotion of ['reduce', 'no-preference'] as const)
  test(`hiding and showing the sidebar keeps the keyboard focus on its control, motion ${reducedMotion}`, async ({
    page,
    corral,
  }) => {
    await page.emulateMedia({ reducedMotion });
    await page.setViewportSize({ width: 1280, height: 800 });
    await corral.open('/projects/default');
    const hide = page.getByRole('button', { name: 'Hide the sidebar', exact: true });
    const show = page.getByRole('button', { name: 'Show the sidebar', exact: true });
    await hide.focus();
    for (let round = 0; round < 2; round++) {
      await page.keyboard.press('Enter');
      await expect(show).toBeFocused();
      // The closed pane turns hidden 300ms later; only then does showing it start from hidden.
      await expect(page.locator('[data-sidebar-hide]')).toHaveCSS('visibility', 'hidden');
      await page.keyboard.press('Enter');
      await expect(hide).toBeFocused();
      await expect(hide).toBeInViewport({ ratio: 1 });
    }
    expect(corral.errors).toEqual([]);
  });

test('the collapsed sidebar keeps every destination as an icon with its focus and tooltip', async ({
  page,
  corral,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await corral.open('/projects/default');
  const nav = page.getByRole('navigation', { name: 'Workspace navigation' });
  const issues = nav.getByRole('link', { name: 'Issues', exact: true });
  const chats = nav.getByRole('link', { name: 'Chats', exact: true });
  await expect(issues.getByText('Issues', { exact: true }).last()).toBeInViewport({ ratio: 1 });
  await expect(chats).toHaveCount(0);
  await page.getByRole('button', { name: 'Hide the sidebar', exact: true }).click();
  await expect(chats).toHaveAttribute('aria-current', 'page');
  await expect(nav.locator('[aria-current="page"]')).toHaveCount(1);
  await expect(nav).toHaveCount(1);
  expect((await nav.boundingBox())?.width).toBeLessThanOrEqual(52);
  const label = page.getByRole('tooltip', { name: 'Issues', exact: true });
  await nav.getByRole('link', { name: 'Needs you' }).focus();
  await page.keyboard.press('Tab');
  await expect(issues).toBeFocused();
  await expect(issues).toHaveCSS('outline-style', 'solid');
  await expect(label).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(label).toBeHidden();
  await chats.hover();
  await expect(page.getByRole('tooltip', { name: 'Chats', exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  await page.getByRole('button', { name: 'Show the sidebar' }).click();
  await expect(issues.getByText('Issues', { exact: true }).last()).toBeInViewport({ ratio: 1 });
  const menu = page.getByRole('button', { name: /^Corral menu · / });
  await expect(menu.locator('[data-brand="symbol"]')).toBeInViewport({ ratio: 1 });
  await expect(menu.locator('[data-brand="wordmark"]')).toBeInViewport({ ratio: 1 });
  expect(corral.errors).toEqual([]);
});

test('the largest Needs you badge fits the row and the strip, and keeps the full count on focus', async ({
  page,
  corral,
}) => {
  await page.route('**/api/v1/inbox', (route) =>
    route.fulfill({
      json: Array.from({ length: 100 }, (_, i) => ({
        kind: 'decision',
        projectId: 'default',
        sessionId: `session_${i}`,
        sessionTitle: `Decision ${i}`,
        runId: `run_${i}`,
        detail: null,
      })),
    }),
  );
  await corral.open('/projects/default');
  const nav = page.getByRole('navigation', { name: 'Workspace navigation' });
  const inbox = nav.getByRole('link', { name: 'Needs you', exact: true });
  await expect(inbox).toHaveAttribute('aria-description', '100 wait for you');
  const badge = nav.getByText('99+', { exact: true }).filter({ visible: true });
  await expect(badge).toBeInViewport({ ratio: 1 });
  await page.getByRole('button', { name: 'Hide the sidebar', exact: true }).click();
  await expect(nav.getByRole('link', { name: 'Chats', exact: true })).toBeVisible();
  await expect(nav).toHaveCount(1);
  await expect(badge).toBeInViewport({ ratio: 1 });
  expect(await nav.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  await nav.getByRole('link', { name: 'New conversation', exact: true }).press('Tab');
  await expect(inbox).toBeFocused();
  await expect(page.getByRole('tooltip', { name: /Needs you/ })).toBeVisible();
  await expect(inbox).toHaveAccessibleDescription(/100 wait for you/);
  expect(corral.errors).toEqual([]);
});

test('global destinations stay available with the list hidden and Chats restores the draft', async ({
  page,
  corral,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await corral.open('/projects/default');
  const nav = page.getByRole('navigation', { name: 'Workspace navigation' });
  await page
    .getByTestId('app-sidebar')
    .getByRole('link', { name: 'New conversation', exact: true })
    .click();
  const request = page.getByRole('textbox', { name: 'Request', exact: true });
  await request.fill('미완성 초안');
  const path = new URL(page.url()).pathname;
  await page.getByRole('button', { name: 'Hide the sidebar', exact: true }).click();
  const overview = nav.getByRole('link', { name: 'All projects', exact: true });
  const symbol = overview.locator('[data-brand="symbol"]');
  await expect(symbol).toBeInViewport({ ratio: 1 });
  expect((await symbol.boundingBox())?.height).toBeGreaterThanOrEqual(20);
  await overview.hover();
  await expect(page.getByRole('tooltip', { name: 'All projects', exact: true })).toBeVisible();
  await overview.click();
  await expect(page).toHaveURL(/\/projects$/);
  await expect(overview).toHaveAttribute('aria-current', 'page');
  await expect(nav.locator('[aria-current="page"]')).toHaveCount(1);
  await nav.getByRole('link', { name: 'Needs you' }).click();
  await expect(page).toHaveURL(/\/inbox/);
  await nav.getByRole('link', { name: 'Chats' }).press('Enter');
  await expect(request).toHaveValue('미완성 초안');
  expect(new URL(page.url()).pathname).toBe(path);
  expect(corral.server.coordinator.listRuns()).toHaveLength(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Show the sidebar' }).click();
  await expect(nav.getByRole('link', { name: 'Library' })).toBeInViewport();
  await page.keyboard.press('Escape');
  await expect(request).toHaveValue('미완성 초안');
  expect(corral.errors).toEqual([]);
});

test('navigates across projects without downloading other conversations and their entries', async ({
  page,
  corral,
}) => {
  await corral.open('/projects');
  const createdAt = '2026-11-01T00:00:00.000Z';
  seedWorkspace(corral, (db) => {
    const projects = db.prepare(
      "INSERT INTO projects (id,name,description,revision,created_at,updated_at,archived_at) VALUES(?,?,'',1,?,?,NULL)",
    );
    const sessions = db.prepare(
      "INSERT INTO work_sessions (id,project_id,title,objective,pinned,revision,created_at,updated_at,archived_at,entries_json) VALUES(?,?,?,'',0,1,?,?,NULL,'[]')",
    );
    for (let i = 1; i <= 9; i++) {
      projects.run(`project_${i}`, `Team ${i}`, createdAt, createdAt);
      sessions.run(
        `session_remote_${i}`,
        `project_${i}`,
        `Project note ${i}`,
        createdAt,
        createdAt,
      );
    }
    sessions.run('session_remote_10', 'project_2', 'Project note 10', createdAt, createdAt);
  });
  const bodyProjects: string[] = [];
  page.on('request', (r) => {
    const url = new URL(r.url());
    if (
      url.pathname === '/api/v1/sessions' &&
      r.method() === 'GET' &&
      !url.searchParams.has('view')
    )
      bodyProjects.push(url.searchParams.get('projectId') ?? '');
  });
  await page.goto(corral.server.url + '/projects/default');
  const sidebar = page.getByTestId('app-sidebar');
  await expect(sidebar.getByText('Project note 1', { exact: true })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'First request' })).toBeVisible();
  expect(bodyProjects).toEqual(['default']);
  await sidebar.getByText('Project note 1', { exact: true }).click();
  await expect(page).toHaveURL(
    (url) =>
      url.pathname === '/sessions/session_remote_1' && url.searchParams.get('compose') === 'true',
  );
  const request = page.getByRole('textbox', { name: 'Request', exact: true });
  await expect(request).toBeVisible();
  await request.fill('Draft for Team 1');
  await sidebar.getByText('Project note 10', { exact: true }).click();
  const selected = sidebar.locator('[data-session-row] a[aria-current="page"]');
  await expect(selected).toHaveCount(1);
  await expect(selected).toContainText('Project note 10');
  await expect(selected).toHaveAttribute('tabindex', '0');
  await expect(request).toHaveValue('');
  await request.fill('Draft for Team 2');
  await sidebar.getByText('Project note 1', { exact: true }).click();
  await expect(selected).toHaveCount(1);
  await expect(selected).toContainText('Project note 1');
  await expect(request).toHaveValue('Draft for Team 1');
  await sidebar.getByText('Project note 10', { exact: true }).click();
  await expect(request).toHaveValue('Draft for Team 2');
  const other = sidebar.getByText('Project note 1', { exact: true });
  await other.hover();
  await sidebar.getByRole('button', { name: 'Actions for Project note 1', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete conversation' }).click();
  await expect(other).toHaveCount(0);
  await expect(page).toHaveURL((url) => url.pathname === '/sessions/session_remote_10');
  await expect(request).toHaveValue('Draft for Team 2');
  expect(corral.server.coordinator.listRuns()).toHaveLength(0);
  expect(bodyProjects).toEqual(['default']);
  expect(corral.errors).toEqual([]);
});
test('500 conversations retain source project hierarchy and offscreen keyboard navigation', async ({
  page,
  corral,
}) => {
  await corral.open('/projects/default');
  // Like workbench-measure.spec.ts, seed only the generated test workspace in one
  // transaction. The real API's write-rate limit stays enabled for normal clients.
  const createdAt = '2026-11-01T00:00:00.000Z';
  seedWorkspace(corral, (db) => {
    const insert = db.prepare(
      `INSERT INTO work_sessions (id, project_id, title, objective, pinned, revision,
        created_at, updated_at, archived_at, entries_json)
       VALUES (?, 'default', ?, '', ?, 1, ?, ?, NULL, '[]')`,
    );
    for (let index = 0; index < 500; index++) {
      insert.run(
        `session_sidebar_${index}`,
        index === 123 ? 'Pinned conversation' : `Conversation ${index}`,
        index === 123 ? 1 : 0,
        createdAt,
        new Date(Date.parse(createdAt) - index * 1000).toISOString(),
      );
    }
  });
  await page.reload();
  const sidebar = page.getByTestId('app-sidebar');
  const conversations = sidebar.locator('[data-session-row] a[href^="/sessions/"]');
  const project = sidebar.getByRole('link', { name: 'My project', exact: true });
  await expect(project).toBeVisible();
  await expect(conversations.first()).toContainText('Pinned conversation');
  await expect.poll(() => conversations.count()).toBeGreaterThan(0);
  await expect.poll(() => conversations.count()).toBeLessThan(80);
  expect(
    await conversations.nth(1).evaluate((link) => {
      const submenu = link.closest('[data-sidebar="menu-sub"]');
      return (
        submenu?.tagName === 'UL' &&
        Boolean(
          submenu
            .closest('[data-sidebar="menu-item"]')
            ?.querySelector('a[href="/projects/default"]'),
        )
      );
    }),
  ).toBe(true);

  await page.screenshot({ path: test.info().outputPath('sidebar-kit-overview.png') });
  // A session link carries no search: the conversation opens as it remembered itself.
  const last = sidebar.locator('[data-session-row] a[href^="/sessions/session_sidebar_499"]');
  await expect(last).toHaveCount(0);
  const actions = sidebar.getByRole('button', {
    name: 'Actions for Pinned conversation',
    exact: true,
  });
  await actions.focus();
  await actions.press('End');
  await expect(actions).toBeFocused();
  await expect(last).toHaveCount(0);
  await actions.press('ArrowDown');
  await expect(
    page.getByRole('menuitem', { name: 'Rename conversation', exact: true }),
  ).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(actions).toBeFocused();
  await project.focus();
  await project.press('End');
  await expect(last).toBeFocused();
  await expect(last).toBeInViewport({ ratio: 1 });
  await expect.poll(() => conversations.count()).toBeLessThan(80);
  await last.press('Home');
  const pinned = sidebar.getByRole('link', { name: /Pinned conversation/ });
  await expect(pinned).toBeFocused();
  await expect(pinned).toBeInViewport({ ratio: 1 });
  await expect(pinned).toContainText('My project');
  await expect(pinned).toHaveCount(1);
  await pinned.press('ArrowDown');
  await expect(project).toBeFocused();
  await expect(project).toBeInViewport({ ratio: 1 });
  const toggle = sidebar.getByRole('button', { name: 'Pinned', exact: true });
  await toggle.click();
  await expect(pinned).toHaveCount(0);
  await expect(conversations.first()).toContainText('Conversation 0');
  await toggle.click();
  await expect(pinned).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('sidebar-kit-hierarchy.png') });
  await pinned.hover();
  await actions.click();
  await page.getByRole('menuitem', { name: 'Unpin', exact: true }).click();
  await expect(toggle).toHaveCount(0);
  await expect(conversations.first()).toContainText('Conversation 0');
  expect(corral.errors).toEqual([]);
});

test('every page keeps the same sidebar, its preference and its search', async ({
  page,
  corral,
}) => {
  await corral.open('/projects/default');
  const nav = page.getByRole('navigation', { name: 'Workspace navigation' });
  const sidebar = page.getByTestId('app-sidebar');
  const rail = page.getByRole('separator', { name: 'Sidebar width' });
  await rail.press('ArrowRight');
  await expect.poll(() => savedSidebar(page)).toEqual({ open: true, width: 236 });
  await newConversation(page);
  await expect(page).toHaveURL(/\/sessions\/session_/);
  const session = new URL(page.url()).pathname;
  const row = sidebar.locator(`[data-session-row] a[href="${session}"]`);
  for (const [name, url] of [
    ['Needs you', /\/inbox/],
    ['Issues', /\/issues/],
    ['Library', /\/library/],
  ] as const) {
    const place = nav.getByRole('link', { name, exact: true });
    await place.click();
    await expect(page).toHaveURL(url);
    await expect(place).toHaveAttribute('aria-current', 'page');
    await expect(row).toBeVisible();
    await expect(rail).toHaveAttribute('aria-valuenow', '236');
    await expect(sidebar.getByTestId('sidebar-connection')).toHaveText('Simulated');
    await expect(page.getByTestId('sidebar-connection')).toHaveCount(1);
  }
  const library = nav.getByRole('link', { name: 'Library', exact: true });
  await library.press('Control+k');
  await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(library).toBeFocused();
  await library.press('Control+b');
  await expect.poll(() => savedSidebar(page)).toEqual({ open: false, width: 236 });
  await expect(row).toBeHidden();
  await expect(library).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('banner').getByTestId('sidebar-connection')).toHaveText('Simulated');
  await nav.getByRole('link', { name: 'Chats', exact: true }).click();
  await expect.poll(() => new URL(page.url()).pathname).toBe(session);
  expect(corral.errors).toEqual([]);
});

for (const [locale, release] of [
  ['en-US', 'GitHub releases'],
  ['ko-KR', 'GitHub 릴리스 확인'],
] as const) {
  test.describe(`structure in ${locale}`, () => {
    test.use({ locale });
    test('pages keep their content in regions, headings in order and visible words in names', async ({
      page,
      corral,
    }) => {
      const violations = async () =>
        (
          await new AxeBuilder({ page })
            .withRules([
              'region',
              'heading-order',
              'label-content-name-mismatch',
              'landmark-unique',
              'landmark-complementary-is-top-level',
            ])
            .analyze()
        ).violations.map(({ id, nodes }) => `${id}: ${nodes.map((node) => node.target)}`);
      await corral.open('/projects/default');
      for (const path of [
        '/inbox',
        '/issues',
        '/pulls',
        '/library/skills',
        '/projects',
        '/projects/default',
      ]) {
        await page.goto(corral.server.url + path);
        await expect(page.getByTestId('app-sidebar').locator('[data-app-search]')).toBeVisible();
        await expect(page.getByRole('main')).toBeVisible();
        expect(await violations(), path).toEqual([]);
      }
      const settings = page.locator('[data-settings-screen]');
      for (const section of ['shortcuts', 'about']) {
        await page.goto(`${corral.server.url}/projects/default?settings=${section}`);
        await expect(settings.getByRole('heading', { level: 2 }).first()).toBeVisible();
        expect(await violations(), section).toEqual([]);
      }
      await expect(settings.getByRole('link', { name: release, exact: true })).toHaveText('GitHub');
      expect(corral.errors).toEqual([]);
    });
  });
}

test('drawer controls and Escape preserve both desktop preferences', async ({ page, corral }) => {
  await corral.open('/projects/default');
  const rail = page.getByRole('separator', { name: 'Sidebar width' });
  await rail.press('ArrowRight');
  await rail.click();
  const saved = { open: false, width: 236 };
  await expect.poll(() => savedSidebar(page)).toEqual(saved);
  const connection = page.getByTestId('sidebar-connection');
  await expect(page.getByRole('banner').getByTestId('sidebar-connection')).toHaveText('Simulated');
  await expect(connection).toHaveCount(1);
  await page.getByRole('link', { name: 'All projects', exact: true }).click();
  await expect(page).toHaveURL(/\/projects$/);
  await page.setViewportSize({ width: 390, height: 844 });
  const trigger = page.getByRole('button', { name: 'Show the sidebar' });
  const drawer = page.getByRole('dialog', { name: 'Navigation' });
  await trigger.click();
  await expect(drawer.getByTestId('sidebar-connection')).toHaveText('Simulated');
  await expect(connection).toHaveCount(1);
  await expect(drawer.getByRole('link', { name: 'Library', exact: true })).toBeVisible();
  expect(await savedSidebar(page)).toEqual(saved);
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await expect(connection).toHaveCount(1);
  await trigger.press('Control+b');
  await drawer.getByRole('button', { name: 'Hide the sidebar' }).click();
  await expect(trigger).toBeFocused();
  expect(await savedSidebar(page)).toEqual(saved);
  await page.setViewportSize({ width: 1024, height: 800 });
  await page.getByRole('link', { name: 'Chats', exact: true }).click();
  await expect(page).toHaveURL(/\/projects\/default$/);
  await expect(trigger).toBeVisible();
  expect(await savedSidebar(page)).toEqual(saved);
  await trigger.press('Control+b');
  const expanded = { open: true, width: 236 };
  await expect.poll(() => savedSidebar(page)).toEqual(expanded);
  await page.setViewportSize({ width: 1023, height: 800 });
  await trigger.click();
  await drawer.getByRole('button', { name: 'Hide the sidebar' }).click();
  await expect(trigger).toBeFocused();
  expect(await savedSidebar(page)).toEqual(expanded);
  await trigger.press('Control+b');
  await expect(drawer).toBeVisible();
  await page.keyboard.press('Control+b');
  await expect(trigger).toBeFocused();
  expect(await savedSidebar(page)).toEqual(expanded);
  expect(corral.errors).toEqual([]);
});
