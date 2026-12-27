import { expect, type Page, test } from '@playwright/test';
import en from '../../../packages/react/src/messages/en.json' with { type: 'json' };
import {
  expectWorktreeHint,
  newConversation,
  openPane,
  openProject,
  openProjectSettings,
  projectTab,
} from './workbench.ts';

async function openConversation(page: Page) {
  await page.goto('/?delay=50');
  await newConversation(page);
}

test('the Changes pane explains the empty worktree and creates an example copy', async ({
  page,
}) => {
  await openConversation(page);
  // Without a folder or a run the panel has no toggle; the palette opens the Changes tab.
  await openPane(page, 'Changes');
  const empty = page.getByText(en.Files.noCopyTitle, { exact: true });
  await expect(empty).toBeVisible();
  await expectWorktreeHint(page, empty);

  // A linked example folder, then a worktree made from the pane.
  const dialog = await openProjectSettings(page);
  await dialog.getByRole('button', { name: en.Files.linkExample, exact: true }).click();
  await dialog.getByRole('button', { name: 'Close settings', exact: true }).click();
  await page.getByRole('button', { name: /^Make a worktree from / }).click();
  await expect(page.getByTestId('pre-run')).toContainText('can change the worktree');
  await expect(page.getByRole('tabpanel', { name: 'Changes' })).toContainText('No files changed');
});

// The Changes page's address opens the conversation on its Changes pane (router.tsx), so the
// page's own empty title never stands beside the pane's: the screen explains the term once.
test('the Changes page explains the worktree once, after its empty title', async ({ page }) => {
  await openConversation(page);
  const sessionId = /\/sessions\/(session_[^/?#]+)/.exec(page.url())?.[1];
  await page.goto(`/sessions/${sessionId}/review`);
  await expect(page).toHaveURL(/panel=changes/);
  const empty = page.getByText(en.Files.noCopyTitle, { exact: true });
  await expect(empty).toHaveCount(1);
  await expect(empty).toBeVisible();
  await expectWorktreeHint(page, empty);
});

test('the Environment tab explains the worktree after its list label', async ({ page }) => {
  await openConversation(page);
  await openProject(page);
  await projectTab(page, 'Environment');
  const label = page
    .getByRole('tabpanel')
    .getByRole('heading', { level: 2, name: new RegExp(`^${en.Workspace.environment.copies}`) });
  await expect(label).toBeVisible();
  await expectWorktreeHint(page, label);
});
