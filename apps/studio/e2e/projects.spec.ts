import { expect, type Page, test } from '@playwright/test';
import {
  lastRunSucceeded,
  newConversation,
  openProject,
  projectTab,
  requestBox,
  selectPlaybook,
} from './workbench.ts';

const switcher = (page: Page) =>
  page.getByRole('banner').getByRole('button', { name: /^Switch project: / });

async function newProject(page: Page, name: string) {
  await page.goto('/projects');
  await page.getByRole('button', { name: 'New project', exact: true }).click();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill(name);
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page).toHaveURL(/\/projects\/project_[a-z0-9]+$/);
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
}

async function singleAgentRun(page: Page) {
  const project = page.url();
  const projectLocation = await page
    .getByRole('navigation', { name: 'Current location' })
    .innerText();
  await newConversation(page);
  await selectPlaybook(page, 'Fix a bug');
  await requestBox(page).fill('Fix the Docs project.');
  await requestBox(page).press('Enter');
  await expect(lastRunSucceeded(page)).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('navigation', { name: 'Current location' })).toContainText(
    projectLocation,
  );
  for (let step = 0; step < 5 && page.url() !== project; step++) await page.goBack();
}

test('a project keeps its runs apart, and / returns to it', async ({ page }) => {
  await page.goto('/?delay=50');
  // A cold dev server can take a while to serve the first page.
  await expect(page).toHaveURL(/\/projects\/default(\?.*)?$/, { timeout: 20_000 });
  await expect(page.getByRole('heading', { level: 1, name: 'My project' })).toBeVisible();
  // The location's project item is the menu that changes projects, even with one project.
  await expect(switcher(page)).toContainText('My project');
  await expect(page.getByRole('navigation', { name: 'Current location' })).toContainText(
    'My project',
  );

  await newProject(page, 'Docs');
  const docs = new URL(page.url()).pathname.split('/').at(-1) ?? '';
  await singleAgentRun(page);
  await expect(page).toHaveURL(new RegExp(`/projects/${docs}`));
  await projectTab(page, 'Runs');
  await expect(page.getByRole('region', { name: 'Runs' }).getByRole('listitem')).toHaveCount(1);
  await openProject(page, 'My project');
  await expect(page).toHaveURL(/\/projects\/default$/);
  await projectTab(page, 'Runs');
  await expect(page.getByText('No runs yet.')).toBeVisible();

  // `/` opens the project worked in last.
  await openProject(page, 'Docs');
  await expect(page.getByRole('navigation', { name: 'Current location' })).toContainText('Docs');
  await page.goto('/');
  await expect(page).toHaveURL(new RegExp(`/projects/${docs}$`));
});

test('two projects may share a name; an archived project is hidden', async ({ page }) => {
  await newProject(page, 'Same');
  const first = new URL(page.url()).pathname.split('/').at(-1) ?? '';
  await newProject(page, 'Same');
  const second = new URL(page.url()).pathname.split('/').at(-1) ?? '';
  expect(second).not.toBe(first);

  // Archive the second: gone from the switcher, still listed on request, and restorable.
  await page.goto(`/projects/${second}`);
  await page.getByRole('button', { name: 'Actions for Same' }).click();
  await page.getByRole('menuitem', { name: 'Archive', exact: true }).click();
  await expect(page.getByRole('note')).toContainText('archived');
  await page.goto(`/projects/${first}`);
  await page.getByRole('button', { name: 'Hide the sidebar', exact: true }).click();
  await switcher(page).click();
  await expect(page.getByRole('menuitemradio', { name: 'Same' })).toHaveCount(1);
  await page.keyboard.press('Escape');
  await page.goto('/projects');
  await page.getByRole('button', { name: 'Show archived (1)' }).click();
  await page.getByRole('button', { name: 'Restore: Same' }).click();
  // All projects names itself in the path; a project's path has the switcher.
  await expect(page.getByRole('button', { name: 'Archive: Same' })).toHaveCount(2);
  await page.goto(`/projects/${first}`);
  await switcher(page).click();
  await expect(page.getByRole('menuitemradio', { name: 'Same' })).toHaveCount(2);
});
