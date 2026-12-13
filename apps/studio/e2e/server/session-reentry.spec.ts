import {
  newConversation,
  openConversationDetails,
  openProject,
  openTextSearch,
  requestBox,
} from '../workbench.ts';
import { expect, test } from './harness.ts';
import { seedWorkspace } from './seed-workspace.ts';

test('sidebar reentry opens the conversation and search highlights its exact message over a remembered panel', async ({
  page,
  corral,
}) => {
  await corral.open('/');
  const changesRequests: string[] = [];
  page.on('request', (request) => {
    const pathname = new URL(request.url()).pathname;
    if (/^\/api\/v1\/sessions\/[^/]+\/changes$/.test(pathname)) changesRequests.push(pathname);
  });
  const details = await openConversationDetails(page);
  await details.getByRole('textbox', { name: 'Name', exact: true }).fill('Reentry fixture');
  await details.getByRole('button', { name: 'Start chat', exact: true }).click();
  await expect(requestBox(page)).toBeVisible();
  await expect(page).toHaveTitle('Reentry fixture · Corral Studio');
  const sessionId = new URL(page.url()).pathname.split('/').at(-1) as string;
  const entryId = await page.evaluate(async (id) => {
    const { csrfToken } = await (await fetch('/api/v1/session')).json();
    const response = await fetch(`/api/v1/sessions/${id}/entries`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
      body: JSON.stringify({
        intent: 'next',
        text: 'Find the MoonStone request',
        state: 'refused',
      }),
    });
    if (!response.ok) throw new Error(`Fixture entry failed: ${response.status}`);
    const saved = await (await fetch(`/api/v1/sessions/${id}`)).json();
    return saved.entries[0].entryId as string;
  }, sessionId);
  await page.reload();
  await page
    .getByRole('button', {
      name: 'The agent cannot read or change files. Set up a worktree.',
      exact: true,
    })
    .click();
  await expect(page).toHaveURL(/panel=changes/);
  const setup = page.getByText(
    'Link a project source folder to give this conversation a worktree.',
  );
  await expect(setup).toBeVisible();
  await openProject(page);
  await page
    .getByTestId('app-sidebar')
    .getByRole('link', { name: /Reentry fixture/ })
    .click();
  await expect(requestBox(page)).toBeVisible();
  // The sidebar's link carries neither panel nor compose: the conversation comes back as it was
  // left, its Changes tab open beside it (features/session-panel.md 주소와 기억).
  await expect(page).toHaveURL(/[?&]panel=changes(?:&|$)/);
  await expect(setup).toBeVisible();
  await page
    .getByRole('button', {
      name: 'The agent cannot read or change files. Set up a worktree.',
      exact: true,
    })
    .click();
  const dialog = await openTextSearch(page);
  await dialog.getByRole('textbox').fill('moonstone');
  await dialog.getByRole('switch', { name: 'Include private messages and results' }).click();
  await expect(dialog.locator('mark')).toHaveText('MoonStone');
  await dialog.getByRole('link').click();
  await expect(dialog).toBeHidden();
  await expect(requestBox(page)).toBeVisible();
  const selected = page.locator(`[data-chat-item="${entryId}"]`);
  await expect(selected).toHaveAttribute('aria-current', 'location');
  await expect(selected).toBeInViewport();
  expect(corral.server.coordinator.listRuns()).toEqual([]);
  expect(changesRequests).toEqual([]);
  expect(corral.errors).toEqual([]);
});

test('renaming the active session updates the document title and the path keeps its name in view', async ({
  page,
  corral,
}) => {
  await corral.open('/');
  const activeId = await page.evaluate(async () => {
    const { csrfToken } = await (await fetch('/api/v1/session')).json();
    let last = '';
    for (let index = 0; index < 18; index++) {
      const response = await fetch('/api/v1/sessions', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
        body: JSON.stringify({ projectId: 'default', title: `Overflow session ${index}` }),
      });
      if (!response.ok) throw new Error(`Fixture session failed: ${response.status}`);
      last = (await response.json()).session.sessionId;
    }
    return last;
  });
  await corral.open(`/sessions/${activeId}`);
  // The top bar's path names the open session; its name stays until the last (workbench.md
  // 전역 셸과 화면 틀: "경로의 현재 세션(또는 화면) 이름과 검색은 마지막까지 남는다").
  const current = page
    .getByRole('navigation', { name: 'Current location', exact: true })
    .getByRole('heading', { level: 2 });
  await expect(current).toHaveText('Overflow session 17');
  const tabs = page.getByRole('navigation', { name: 'Session tabs' });
  const active = tabs.getByRole('link', { name: 'Overflow session 17, My project' });
  await expect(active).toHaveAttribute('aria-current', 'page');
  await expect(
    page.getByRole('banner').getByText('Overflow session 17', { exact: true }),
  ).toHaveCount(1);
  await expect(current.getByRole('link')).toHaveAttribute('href', `/sessions/${activeId}`);
  await tabs.getByRole('button', { name: 'Switch conversation', exact: true }).click();
  const siblings = page.getByRole('menu', { name: 'Switch conversation' });
  await expect(siblings.getByRole('menuitemradio')).toHaveCount(18);
  await page.keyboard.press('Escape');
  await expect(siblings).toBeHidden();
  await page
    .getByRole('banner')
    .getByRole('button', { name: /Actions for/ })
    .click();
  await page.getByRole('menuitem', { name: 'Rename conversation', exact: true }).click();
  const rename = page.getByTestId('rename-session-dialog');
  await rename.getByRole('textbox', { name: 'Conversation title' }).fill('Renamed active session');
  await rename.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(rename).toBeHidden();
  await expect(page).toHaveTitle('Renamed active session · Corral Studio');
  await expect(current).toHaveText('Renamed active session');
  await expect(current).toBeInViewport();
  await page.setViewportSize({ width: 780, height: 800 });
  await expect(current).toBeInViewport();
  expect(corral.errors).toEqual([]);
});

test('the active session tab stays in view when the tab strip overflows', async ({
  page,
  corral,
}) => {
  await corral.open('/');
  const activeId = await page.evaluate(async () => {
    const { csrfToken } = await (await fetch('/api/v1/session')).json();
    const tabs: { sessionId: string; href: string }[] = [];
    for (let index = 0; index < 18; index++) {
      const response = await fetch('/api/v1/sessions', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
        body: JSON.stringify({ projectId: 'default', title: `Overflow session ${index}` }),
      });
      if (!response.ok) throw new Error(`Fixture session failed: ${response.status}`);
      const { session } = await response.json();
      tabs.push({ sessionId: session.sessionId, href: `/sessions/${session.sessionId}` });
    }
    localStorage.setItem('corral:session-tabs:v1', JSON.stringify(tabs));
    return tabs.at(-1)?.sessionId;
  });
  seedWorkspace(corral, (db) => {
    db.prepare("UPDATE work_sessions SET pinned=1 WHERE title LIKE 'Overflow session %'").run();
  });
  await corral.open(`/sessions/${activeId}`);
  const tabs = page.getByRole('navigation', { name: 'Session tabs', exact: true });
  const activeTab = tabs.locator('a[aria-current="page"]');
  await expect(tabs.getByRole('link')).toHaveCount(18);
  await expect(activeTab).toBeInViewport({ ratio: 0.98 });
  await tabs.evaluate((element) => {
    element.scrollLeft = 0;
  });
  await page
    .getByRole('banner')
    .getByRole('button', { name: /Actions for/ })
    .click();
  await page.getByRole('menuitem', { name: 'Rename conversation', exact: true }).click();
  const rename = page.getByTestId('rename-session-dialog');
  await rename.getByRole('textbox', { name: 'Conversation title' }).fill('Renamed active session');
  await rename.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(activeTab).toHaveText('Renamed active session');
  await expect(activeTab).toBeInViewport();
  await page.setViewportSize({ width: 780, height: 800 });
  await expect(activeTab).toBeInViewport({ ratio: 0.98 });
  await page.setViewportSize({ width: 360, height: 760 });
  await expect(activeTab).toBeInViewport({ ratio: 0.98 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('button', { name: 'Open conversations', exact: true }).click();
  const menu = page.getByRole('menu', { name: 'Open conversations' });
  await expect(menu.getByRole('menuitemradio')).toHaveCount(18);
  await menu
    .getByRole('menuitemradio', { name: 'Overflow session 0, My project', exact: true })
    .click();
  await expect(activeTab).toHaveText('Overflow session 0');
  await expect(activeTab).toBeInViewport({ ratio: 0.98 });
  await activeTab.press('End');
  await expect(
    tabs.getByRole('link', { name: 'Renamed active session, My project' }),
  ).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(activeTab).toHaveText('Renamed active session');
  await expect(activeTab).toBeInViewport({ ratio: 0.98 });
  await activeTab.press('Home');
  const firstTab = tabs.getByRole('link', { name: 'Overflow session 0, My project' });
  await expect(firstTab).toBeFocused();
  await page.setViewportSize({ width: 390, height: 760 });
  await expect(firstTab).toBeInViewport({ ratio: 0.98 });
  await expect(firstTab).toBeFocused();
  await expect(activeTab).toHaveText('Renamed active session');
  expect(corral.errors).toEqual([]);
});

test('recent tabs keep separate drafts and keyboard focus across projects, reloads and closing', async ({
  page,
  corral,
}) => {
  await corral.open('/projects');
  const time = '2026-12-11T08:15:00.000Z';
  seedWorkspace(corral, (db) => {
    db.prepare(
      "INSERT INTO projects (id,name,description,revision,created_at,updated_at,archived_at) VALUES('beta','Paper Street','',1,?,?,NULL)",
    ).run(time, time);
    const insert = db.prepare(
      "INSERT INTO work_sessions (id,project_id,corral_id,title,objective,pinned,revision,created_at,updated_at,archived_at,entries_json) VALUES(?,?,NULL,?,'',0,1,?,?,?,'[]')",
    );
    insert.run('session_a', 'default', 'Notes', time, time, null);
    insert.run('session_b', 'beta', 'Notes', time, time, null);
    insert.run('session_c', 'beta', 'Layout', time, time, null);
    insert.run('session_d', 'beta', 'Archived', time, time, time);
  });
  await page.evaluate(() => {
    localStorage.setItem(
      'corral:session-tabs:v1',
      JSON.stringify([
        null,
        { sessionId: 'session_a', href: '/sessions/session_b?settings=models' },
        { sessionId: 'session_d', href: '/sessions/session_d' },
        { sessionId: 'session_lost', href: 'https://example.org/' },
      ]),
    );
  });
  await corral.open('/sessions/session_a');
  const tabs = page.getByRole('navigation', { name: 'Session tabs', exact: true });
  const current = tabs.locator('a[aria-current="page"]');
  const side = page.getByTestId('app-sidebar');
  const request = requestBox(page);
  await expect(tabs.getByRole('link')).toHaveCount(1);
  await request.fill('Only in My project');
  await tabs.getByRole('button', { name: 'Pin Notes, My project', exact: true }).click();
  await expect(tabs.getByRole('button', { name: 'Unpin Notes, My project' })).toBeVisible();
  await side.locator('[data-session-row] a[href^="/sessions/session_b"]').click();
  await expect(request).toHaveValue('');
  await request.fill('Only in Paper Street');
  await side
    .locator('[data-session-row="session_b"]')
    .getByRole('button', { name: 'Actions for Notes' })
    .click();
  await page.getByRole('menuitem', { name: 'Pin', exact: true }).click();
  await expect(tabs.getByRole('button', { name: 'Unpin Notes, Paper Street' })).toBeVisible();
  await side.getByText('Layout', { exact: true }).click();
  await expect(current).toContainText('Layout');
  await page.reload();
  await expect(tabs.getByRole('link')).toHaveCount(3);
  const all = tabs.getByRole('button', { name: 'Open conversations', exact: true });
  await expect(all).toHaveCount(0);
  const first = tabs.getByRole('link', { name: 'Notes, My project', exact: true });
  const second = tabs.getByRole('link', { name: 'Notes, Paper Street', exact: true });
  await expect(first).toHaveAttribute('href', '/sessions/session_a');
  await second.press('Home');
  await expect(current).toBeFocused();
  await current.press('ArrowRight');
  await expect(first).toBeFocused();
  await first.press('ArrowRight');
  await expect(second).toBeFocused();
  await expect(current).toContainText('Layout');
  await second.press('Enter');
  await expect(request).toHaveValue('Only in Paper Street');
  await request.press('Home');
  for (const _ of 'Only') await request.press('Shift+ArrowRight');
  await first.click();
  await expect(request).toHaveValue('Only in My project');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(tabs.getByRole('link')).toHaveCount(2);
  await expect(first).toHaveAttribute('aria-current', 'page');
  await first.press('Delete');
  await expect(first).toHaveAttribute('aria-current', 'page');
  await expect(tabs.getByRole('button', { name: /^Close / })).toHaveCount(0);
  await second.press('Enter');
  await expect(request).toHaveValue('Only in Paper Street');
  await expect
    .poll(() =>
      request.evaluate((node: HTMLTextAreaElement) => [node.selectionStart, node.selectionEnd]),
    )
    .toEqual([0, 4]);
  await expect(request).toBeFocused();
  await page.keyboard.type('Just');
  await expect(request).toHaveValue('Just in Paper Street');
  await tabs.getByRole('button', { name: 'Unpin Notes, My project' }).click();
  await expect(first).toHaveCount(0);
  await expect(all).toHaveCount(0);
  await expect(current).toHaveAttribute('href', '/sessions/session_b');
  await tabs.getByRole('button', { name: 'Unpin Notes, Paper Street' }).click();
  await expect(tabs.getByRole('button', { name: 'Close Notes, Paper Street' })).toBeVisible();
  await current.press('Delete');
  await expect(page).toHaveURL(/\/projects\/beta$/);
  await expect(tabs).toHaveCount(0);
  await side.locator('[data-session-row] a[href^="/sessions/session_a"]').click();
  await expect(request).toHaveValue('Only in My project');
  await request.press('Home');
  for (const _ of 'Only') await request.press('Shift+ArrowRight');
  await side.getByText('Layout', { exact: true }).click();
  await expect(current).toContainText('Layout');
  await expect(tabs.getByRole('link')).toHaveCount(1);
  await page.evaluate(() => {
    const key = 'corral:session-draft:session_a';
    const saved = JSON.parse(localStorage.getItem(key) ?? '{}');
    localStorage.setItem(key, JSON.stringify({ ...saved, text: 'Also in My project' }));
  });
  await side.locator('[data-session-row] a[href="/sessions/session_a"]').click();
  await expect(request).toHaveValue('Also in My project');
  await expect(request).toBeFocused();
  expect(
    await request.evaluate((box: HTMLTextAreaElement) => box.selectionStart === box.selectionEnd),
  ).toBe(true);
  await side.getByText('Layout', { exact: true }).click();
  await expect(current).toContainText('Layout');
  const nav = page.getByRole('navigation', { name: 'Workspace navigation' });
  for (const screen of ['Issues', 'Pull requests', 'Library', 'Needs you']) {
    await nav.getByRole('link', { name: screen, exact: true }).click();
    await expect(tabs.getByRole('link')).toHaveCount(1);
    await expect(current).toHaveCount(0);
    await expect(tabs.getByRole('link', { name: 'Layout, Paper Street' })).toBeVisible();
  }
  await page.reload();
  await expect(tabs.getByRole('link')).toHaveCount(1);
  await tabs.getByRole('button', { name: 'Close Layout, Paper Street' }).click();
  await expect(tabs).toHaveCount(0);
  await expect(page).toHaveURL(/\/inbox$/);
  expect(corral.server.coordinator.listRuns()).toEqual([]);
  expect(corral.errors).toEqual([]);
});

test('pinned projects fold into accessible popovers only while the strip is short of space', async ({
  page,
  corral,
}) => {
  await corral.open('/projects');
  seedWorkspace(corral, (db) => {
    const time = '2026-12-11T08:15:00.000Z';
    db.prepare(
      "INSERT INTO projects (id,name,description,revision,created_at,updated_at,archived_at) VALUES('beta','Paper Street','',1,?,?,NULL)",
    ).run(time, time);
    const insert = db.prepare(
      "INSERT INTO work_sessions (id,project_id,corral_id,title,objective,pinned,revision,created_at,updated_at,archived_at,entries_json) VALUES(?,?,NULL,?,'',1,1,?,?,NULL,'[]')",
    );
    insert.run('notes', 'default', 'Notes', time, time);
    insert.run('layout', 'default', 'Layout', time, time);
    insert.run('release', 'beta', 'Release', time, time);
    insert.run('checklist', 'beta', 'Release readiness checklist', time, time);
  });
  await page.setViewportSize({ width: 1600, height: 800 });
  await corral.open('/sessions/notes');
  const tabs = page.getByRole('navigation', { name: 'Session tabs', exact: true });
  const banner = page.getByRole('banner');
  const otherGroup = tabs.getByRole('button', { name: 'Expand Paper Street (2)' });
  const all = tabs.getByRole('button', { name: 'Open conversations', exact: true });
  await expect(tabs.getByRole('link')).toHaveCount(4);
  await expect(otherGroup).toHaveCount(0);
  await expect(all).toHaveCount(0);
  await expect(banner.getByRole('button', { name: /^Switch project:/ })).toHaveCount(0);
  await page.setViewportSize({ width: 1024, height: 800 });
  await expect(otherGroup).toHaveAttribute('aria-expanded', 'false');
  await otherGroup.hover();
  const popup = page.getByRole('dialog', { name: 'Paper Street' });
  await expect(popup.getByRole('link', { name: 'Release, Paper Street' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(popup).toBeHidden();
  await otherGroup.press('Enter');
  await expect(popup.getByRole('link')).toHaveCount(2);
  await expect(popup.getByRole('link').first()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(otherGroup).toBeFocused();
  await tabs.getByRole('link', { name: 'Layout, My project' }).click();
  await expect(tabs.getByRole('heading', { level: 2 })).toHaveText('Layout');
  await expect(tabs.locator('a[aria-current="page"]')).toHaveText('Layout');
  await expect(tabs.getByRole('button', { name: 'Expand Paper Street (2)' })).toBeVisible();
  await expect(tabs.getByRole('link', { name: 'Release, Paper Street' })).toHaveCount(0);
  await banner.getByRole('button', { name: 'Open conversations', exact: true }).click();
  await expect(
    page.getByRole('menu', { name: 'Open conversations' }).getByRole('menuitemradio'),
  ).toHaveCount(4);
  await page.getByRole('menuitemradio', { name: 'Release, Paper Street' }).click();
  await expect(tabs.getByRole('heading', { level: 2 })).toHaveText('Release');
  await expect(tabs.locator('a[aria-current="page"]')).toHaveText('Release');
  await expect(banner.getByRole('button', { name: /^Switch project:/ })).toHaveCount(0);
  await expect(tabs.getByRole('button', { name: 'Expand My project (2)' })).toBeVisible();
  await expect(banner.getByRole('button', { name: 'Open conversations' })).toBeVisible();
  await page.setViewportSize({ width: 1600, height: 800 });
  await expect(tabs.getByRole('link')).toHaveCount(4);
  await expect(all).toHaveCount(0);
  await openProject(page, 'Paper Street');
  const path = banner.getByRole('navigation', { name: 'Current location' });
  await expect(path.getByText('Paper Street', { exact: true })).toHaveCount(1);
  await expect(path.getByRole('button', { name: /^Switch project:/ })).toHaveCount(0);
  await expect(tabs.locator('a[aria-current="page"]')).toHaveCount(0);
  await expect(tabs.getByRole('button', { name: 'Collapse Paper Street (2)' })).toHaveCount(0);
  await tabs.getByRole('button', { name: 'Switch conversation', exact: true }).click();
  const siblings = page.getByRole('menu', { name: 'Switch conversation' });
  await expect(siblings.getByRole('menuitemradio')).toHaveCount(2);
  await expect(siblings.getByRole('menuitemradio', { checked: true })).toHaveCount(0);
  await siblings.getByRole('menuitemradio', { name: 'Release', exact: true }).click();
  await expect(tabs.locator('a[aria-current="page"]')).toHaveText('Release');
  await page.setViewportSize({ width: 1024, height: 800 });
  const notesGroup = tabs.getByRole('button', { name: 'Expand My project (2)' });
  await notesGroup.click();
  const notesPopup = page.getByRole('dialog', { name: 'My project' });
  await notesPopup.getByRole('button', { name: 'Unpin Notes, My project' }).click();
  await expect(notesPopup.getByRole('link')).toHaveCount(1);
  await expect(notesPopup.getByRole('link', { name: 'Layout, My project' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(notesPopup).toBeHidden();
  await page.setViewportSize({ width: 1600, height: 800 });
  await expect(tabs.getByRole('link')).toHaveCount(3);
  await expect(all).toHaveCount(0);
  expect(corral.errors).toEqual([]);
});

test('a pinned tab resumes a draft in an existing conversation without another click', async ({
  page,
  corral,
}) => {
  await corral.open('/projects');
  const time = '2026-12-11T08:15:00.000Z';
  seedWorkspace(corral, (db) => {
    const insert = db.prepare(
      "INSERT INTO work_sessions (id,project_id,corral_id,title,objective,pinned,revision,created_at,updated_at,archived_at,entries_json) VALUES(?,'default',NULL,?,'',?,1,?,?,NULL,?)",
    );
    for (const [id, title, pinned] of [
      ['session_notes', 'Notes', 1],
      ['session_today', 'Today', 0],
    ] as const) {
      const entries = [
        {
          entryId: `${id}_entry`,
          text: 'Earlier request',
          intent: 'next',
          state: 'refused',
          runId: null,
          executionId: null,
          detail: null,
          createdAt: time,
        },
      ];
      insert.run(id, title, pinned, time, time, JSON.stringify(entries));
    }
  });
  await corral.open('/sessions/session_notes');
  const request = requestBox(page);
  const tabs = page.getByRole('navigation', { name: 'Session tabs', exact: true });
  const notes = tabs.getByRole('link', { name: 'Notes, My project', exact: true });
  const today = page.getByTestId('app-sidebar').locator('a[href="/sessions/session_today"]');
  await expect(page.getByTestId('chat-timeline')).toContainText('Earlier request');
  await request.fill('Keep this part');
  await request.press('Home');
  for (const _ of 'Keep') await request.press('Shift+ArrowRight');
  await today.click();
  await expect(request).toHaveValue('');
  await expect(request).not.toBeFocused();
  await notes.press('Enter');
  await expect(tabs.getByRole('link')).toHaveCount(1);
  await expect(request).toHaveValue('Keep this part');
  await expect(request).toBeFocused();
  await page.keyboard.type('Change');
  await expect(request).toHaveValue('Change this part');
  await today.click();
  await expect(request).toHaveValue('');
  await tabs.getByRole('button', { name: 'Pin Today, My project' }).click();
  await expect(tabs.getByRole('button', { name: 'Unpin Today, My project' })).toBeVisible();
  await notes.click();
  await expect(request).toHaveValue('Change this part');
  await expect(request).toBeFocused();
  await page.keyboard.type(' only');
  await expect(request).toHaveValue('Change only this part');
  await today.click();
  await expect(request).toHaveValue('');
  await page.goBack();
  await expect(request).toHaveValue('Change only this part');
  await expect(request).not.toBeFocused();
  expect(corral.server.coordinator.listRuns()).toEqual([]);
  expect(corral.errors).toEqual([]);
});

test('a rejected pin keeps the new server title, draft and actual pin state', async ({
  page,
  corral,
}) => {
  await corral.open('/projects/default');
  await newConversation(page);
  const path = new URL(page.url()).pathname;
  const tabs = page.getByRole('navigation', { name: 'Session tabs' });
  const pin = tabs.getByRole('button', { name: /^Pin / });
  await expect(pin).toBeVisible();
  await requestBox(page).fill('Keep this unsent');
  let writes = 0;
  await page.route('**/api/v1' + path, async (route) => {
    if (route.request().method() === 'PATCH') {
      writes++;
      if (writes === 1) {
        const updated = await route.fetch({
          postData: {
            expectedRevision: route.request().postDataJSON().expectedRevision,
            title: 'Revised elsewhere',
          },
        });
        expect(updated.ok()).toBe(true);
      }
    }
    await route.continue();
  });
  await pin.click();
  await expect(
    page.getByRole('alert').filter({ hasText: 'Could not change the pin' }),
  ).toBeVisible();
  await expect(
    tabs.getByRole('button', { name: 'Pin Revised elsewhere, My project' }),
  ).toBeVisible();
  await expect(requestBox(page)).toHaveValue('Keep this unsent');
  expect(writes).toBe(1);
  const latest = await page.request.get(corral.server.url + '/api/v1' + path);
  expect(await latest.json()).toMatchObject({ pinned: false, title: 'Revised elsewhere' });
  expect(corral.server.coordinator.listRuns()).toHaveLength(0);
});
