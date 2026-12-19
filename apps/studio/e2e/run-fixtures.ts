import { expect, type Page } from '@playwright/test';
import { lastRunSucceeded, newConversation, requestBox } from './workbench.ts';
export const runGraphNode = (page: Page, name: RegExp) =>
  page
    .getByRole('group', { name: 'Run graph', exact: true })
    .locator('[data-agent-id]')
    .filter({ has: page.getByRole('button', { name }) });

export async function openBrowserRun(page: Page) {
  const size = page.viewportSize();
  if (size && size.width < 1050) await page.setViewportSize({ width: 1350, height: 880 });
  await page.goto('/?delay=70');
  await newConversation(page);
  const brief = 'Investigate missing notes.';
  await requestBox(page).fill(brief);
  await requestBox(page).press('Enter');
  await expect(lastRunSucceeded(page)).toBeVisible({ timeout: 20000 });
  if (size && size.width < 1050) await page.setViewportSize(size);
  await openExecutionTrace(page);
}
export async function openExecutionTrace(page: Page) {
  await page.getByRole('banner').getByRole('button', { name: 'Trace', exact: true }).click();
  await page
    .getByRole('tablist', { name: 'Run views', exact: true })
    .getByRole('tab', { name: 'Tasks and relationships', exact: true })
    .click();
  await page
    .getByRole('tablist', { name: 'Tasks and relationships', exact: true })
    .getByRole('tab', { name: 'Executions', exact: true })
    .click();
  await expect(page.getByTestId('run-work-flow')).toBeVisible();
}
