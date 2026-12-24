import { newConversation, openProject, openTextSearch, requestBox } from '../workbench.ts';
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
  await newConversation(page);
  await page
    .getByRole('banner')
    .getByRole('button', { name: /Actions for/ })
    .click();
  await page.getByRole('menuitem', { name: 'Rename conversation', exact: true }).click();
  const rename = page.getByTestId('rename-session-dialog');
  await rename.getByRole('textbox', { name: 'Conversation title' }).fill('Reentry fixture');
  await rename.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(rename).toBeHidden();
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
  await expect(tabs).toHaveCount(0);
  await current.getByRole('button', { name: 'Actions for Overflow session 17' }).click();
  await page.getByRole('menuitem', { name: 'Switch conversation', exact: true }).click();
  const siblings = page.getByRole('menu', { name: 'Switch conversation', exact: true });
  await expect(siblings.getByRole('menuitemradio')).toHaveCount(18);
  await page.keyboard.press('Escape');
  await expect(siblings).toBeHidden();
  await page.keyboard.press('Escape');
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
  await expect(tabs).toHaveCount(0);
  expect(corral.errors).toEqual([]);
});

test('sidebar keeps drafts separate across projects and reloads', async ({ page, corral }) => {
  await corral.open('/projects');
  const time = '2026-12-11T08:15:00.000Z';
  seedWorkspace(corral, (db) => {
    db.prepare(
      "INSERT INTO projects (id,name,description,revision,created_at,updated_at,archived_at) VALUES('beta','Paper Street','',1,?,?,NULL)",
    ).run(time, time);
    const insert = db.prepare(
      "INSERT INTO work_sessions (id,project_id,title,objective,pinned,revision,created_at,updated_at,archived_at,entries_json) VALUES(?,?,?,'',0,1,?,?,?,'[]')",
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
  const sidebar = page.getByTestId('app-sidebar');
  const request = requestBox(page);
  await request.fill('Draft A');
  await sidebar.locator('a[href="/sessions/session_b"]').click();
  await expect(request).toHaveValue('');
  await request.fill('Draft B');
  await page.reload();
  await expect(request).toHaveValue('Draft B');
  await sidebar.locator('a[href="/sessions/session_a"]').click();
  await expect(request).toHaveValue('Draft A');
  await expect(page).toHaveURL(`${corral.server.url}/sessions/session_a?compose=true`);
  await expect(page.getByRole('navigation', { name: 'Session tabs' })).toHaveCount(0);
  expect(corral.errors).toEqual([]);
});

test('sidebar reentry restores draft selection in a pinned conversation', async ({
  page,
  corral,
}) => {
  await corral.open('/projects');
  const time = '2026-12-11T08:15:00.000Z';
  seedWorkspace(corral, (db) => {
    const insert = db.prepare(
      "INSERT INTO work_sessions (id,project_id,title,objective,pinned,revision,created_at,updated_at,archived_at,entries_json) VALUES(?,'default',?,'',?,1,?,?,NULL,?)",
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
  const notes = page.getByTestId('app-sidebar').locator('a[href="/sessions/session_notes"]');
  await expect(page.getByRole('navigation', { name: 'Session tabs' })).toHaveCount(0);
  const today = page.getByTestId('app-sidebar').locator('a[href="/sessions/session_today"]');
  await expect(page.getByTestId('chat-timeline')).toContainText('Earlier request');
  await request.fill('Keep this part');
  await request.press('Home');
  for (const _ of 'Keep') await request.press('Shift+ArrowRight');
  await today.click();
  await expect(request).toHaveValue('');
  await expect(request).not.toBeFocused();
  await notes.press('Enter');
  await expect(request).toHaveValue('Keep this part');
  await request.focus();
  await page.keyboard.type('Change');
  await expect(request).toHaveValue('Change this part');
  await today.click();
  await expect(request).toHaveValue('');
  await notes.click();
  await expect(request).toHaveValue('Change this part');
  await request.focus();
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
  const banner = page.getByRole('banner');
  await banner.getByRole('button', { name: /Actions for/ }).click();
  await page.getByRole('menuitem', { name: 'Pin', exact: true }).click();
  await expect(banner.getByRole('alert')).toBeVisible();
  await expect(banner.getByRole('heading', { level: 2 })).toHaveText('Revised elsewhere', {
    timeout: 10000,
  });
  await expect(requestBox(page)).toHaveValue('Keep this unsent');
  expect(writes).toBe(1);
  const latest = await page.request.get(corral.server.url + '/api/v1' + path);
  expect(await latest.json()).toMatchObject({ pinned: false, title: 'Revised elsewhere' });
  expect(corral.server.coordinator.listRuns()).toHaveLength(0);
});
