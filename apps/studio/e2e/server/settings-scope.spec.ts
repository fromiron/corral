import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './harness.ts';

/** One harness of the person's own, and a second project, made through the API. */
async function twoProjects(page: Page) {
  const second = await page.evaluate(async () => {
    const { csrfToken } = await (await fetch('/api/v1/session')).json();
    const headers = { 'content-type': 'application/json', 'x-corral-csrf': csrfToken };
    const profile = await fetch('/api/v1/harness/profiles/settings-test', {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        expectedRevision: 0,
        profile: {
          name: 'Settings test',
          policy: 'strict',
          resources: [],
          allowedTools: ['read_file'],
          startupCommands: [],
        },
      }),
    });
    if (!profile.ok) throw new Error('Profile fixture failed');
    const project = await fetch('/api/v1/projects', {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'Second project' }),
    });
    return (await project.json()).project.projectId as string;
  });
  await page.reload();
  return second;
}

const bindings = (page: Page, second: string) =>
  page.evaluate(
    async (scopes) =>
      Promise.all(
        scopes.map(
          async (scope) =>
            (await (await fetch(`/api/v1/harness/defaults/${scope}`)).json()).binding,
        ),
      ),
    ['project/default', `project/${second}`, 'personal/default'],
  );

test.describe('narrow settings search', () => {
  test.use({
    hasTouch: true,
    locale: 'ko-KR',
    viewport: { width: 390, height: 844 },
    reducedMotion: 'reduce',
  });

  test('tapping a project permission result above the personal cards saves no permission', async ({
    page,
    corral,
  }) => {
    await corral.open('/projects/default');
    const api = `${corral.server.url}/api/v1`;
    const { csrfToken } = await (await page.request.get(`${api}/session`)).json();
    const headers = { origin: corral.server.url, 'x-corral-csrf': csrfToken };
    const created = await page.request.post(`${api}/projects`, {
      headers,
      data: { name: 'Second project' },
    });
    await expect(created).toBeOK();
    const second = (await created.json()).project.projectId as string;
    const linked = await page.request.put(`${api}/projects/${second}/workspace`, {
      headers,
      data: { path: mkdtempSync(join(corral.workspace, 'second-')) },
    });
    await expect(linked).toBeOK();
    await page.goto(`${corral.server.url}/projects/${second}?settings=general`);
    const personal = page.getByRole('radiogroup', { name: '새 대화의 권한' });
    const saved = page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().endsWith('/settings/permission-mode'),
    );
    await personal.getByRole('radio', { name: '매번 확인' }).tap();
    expect((await saved).ok()).toBe(true);
    let writes = 0;
    page.on('request', (request) => {
      if (request.method() === 'POST' && request.url().endsWith('/permission-mode')) writes++;
    });
    await personal
      .getByRole('radio', { name: '자동', exact: true })
      .evaluate((card) => card.scrollIntoView({ block: 'start' }));
    const search = page.getByRole('searchbox', { name: '설정에서 찾기' });
    await search.fill('권한');
    const result = page.getByRole('button', { name: /이 프로젝트의 새 대화 권한/ });
    await expect(result).toBeVisible();
    const box = await result.boundingBox();
    if (!box) throw new Error('Missing project permission result');
    await page.touchscreen.tap(box.x + box.width * 0.8, box.y + box.height / 2);
    await expect(page).toHaveURL(new RegExp(`settings=project&settingsProject=${second}`));
    await expect(page.getByRole('textbox', { name: '검사', exact: true })).toBeVisible();
    await expect(page.locator('[data-settings-match="project-permissions"]')).toBeFocused();
    await expect(
      page.getByRole('heading', { name: '이 프로젝트의 새 대화 권한' }),
    ).toBeInViewport();
    await expect(search).toHaveValue('');
    expect(writes).toBe(0);
    await page.reload();
    await expect(page.getByRole('radio', { name: '매번 확인 · 내 설정' })).toBeChecked();
    expect(corral.errors).toEqual([]);
  });
});

test('each project has one settings page of its own, opened from the list by its name', async ({
  page,
  corral,
}) => {
  await corral.open('/projects');
  const second = await twoProjects(page);
  await page.goto(`${corral.server.url}/settings`);
  const screen = page.locator('[data-settings-screen]');
  const list = page.getByTestId('settings-sidebar');
  for (const [name, projectId] of [
    ['My project', 'default'],
    ['Second project', second],
  ] as const) {
    await list.getByRole('link', { name, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`settings=project&settingsProject=${projectId}`));
    await expect(screen.getByRole('heading', { level: 1, name, exact: true })).toBeVisible();
    await expect(list.locator('[aria-current="page"]')).toHaveAccessibleName(name);
  }
  // The list is the one project choice: no page of settings asks for the project again.
  await expect(screen.getByRole('combobox', { name: 'Project', exact: true })).toHaveCount(0);
  expect(corral.errors).toEqual([]);
});

test('a harness chosen for a project saves at once, and only for that project', async ({
  page,
  corral,
}) => {
  await corral.open('/projects/default');
  const second = await twoProjects(page);
  await page.goto(`${corral.server.url}/projects/default?settings=project&settingsProject=default`);
  const screen = page.locator('[data-settings-screen]');
  const choose = screen.getByRole('combobox', { name: 'Harness for new conversations' });
  await expect(choose).toContainText('Personal default');
  await choose.click();
  await page.getByRole('option', { name: 'Settings test', exact: true }).click();
  const binding = { profileId: 'settings-test', revision: 1 };
  await expect.poll(() => bindings(page, second)).toEqual([binding, null, null]);
  await expect(choose).toContainText('Settings test');
  await expect(page.getByRole('option')).toHaveCount(0);

  // A refused change is said on its row, which goes back to what is saved.
  await page.route('**/harness/defaults/project/default', async (route) => {
    if (route.request().method() !== 'PUT') return route.fallback();
    await route.fulfill({
      status: 409,
      json: { error: { code: 'SCHEMA_INVALID', message: 'default revision changed' } },
    });
  });
  await choose.click();
  await page.getByRole('option', { name: 'Personal default', exact: true }).click();
  await expect(screen.getByRole('alert')).toBeVisible();
  await expect(choose).toContainText('Settings test');
  expect(await bindings(page, second)).toEqual([binding, null, null]);
  await expect(page.getByRole('option')).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 844 });
  await choose.press('Enter');
  await expect(page.getByRole('option', { name: 'Settings test', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(choose).toBeFocused();
  await expect(screen).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.setViewportSize({ width: 1280, height: 800 });

  // The library shows where that harness is used, and sets the personal default there.
  await screen.getByRole('link', { name: 'Open in the library', exact: true }).click();
  await expect(page).toHaveURL(/\/library\/harness/);
  await expect(page.getByLabel('Harness name', { exact: true })).toHaveValue('Settings test');
  const used = page.getByRole('region', { name: 'Used in', exact: true });
  await expect(used.getByRole('switch', { name: 'Use in My project', exact: true })).toBeChecked();
  await expect(
    used.getByRole('switch', { name: 'Use in Second project', exact: true }),
  ).not.toBeChecked();
  await used.getByRole('switch', { name: 'Use in Personal default', exact: true }).click();
  await expect.poll(() => bindings(page, second)).toEqual([binding, null, binding]);
  expect(corral.errors).toHaveLength(1);
  expect(corral.errors[0]).toContain('409');
});
