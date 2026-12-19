import { expect, test } from '@playwright/test';
import {
  lastRunSucceeded,
  newConversationFromSidebar,
  openProject,
  requestBox,
} from './workbench.ts';

test('the project lists requests without asking users to compare unrelated runs', async ({
  page,
}) => {
  await page.goto('/projects/default?delay=50');
  await newConversationFromSidebar(page);
  for (const [index, brief] of ['Compare two pens.', 'Compare three pens.'].entries()) {
    await requestBox(page).fill(brief);
    await requestBox(page).press('Enter');
    await expect(page.locator('article[data-testid^="entry-"]')).toHaveCount(index + 1);
    await expect(lastRunSucceeded(page)).toBeVisible({ timeout: 20_000 });
  }
  await openProject(page);
  await page.getByRole('tab', { name: /^Runs/ }).click();
  const runs = page.getByRole('region', { name: 'Runs' });
  await expect(runs.getByRole('link', { name: /Compare two pens\.$/ })).toBeVisible();
  await expect(runs.getByRole('link', { name: /Compare three pens\.$/ })).toBeVisible();
  await expect(runs.getByRole('checkbox')).toHaveCount(0);
  await expect(runs.getByRole('button', { name: /Compare/ })).toHaveCount(0);
});
