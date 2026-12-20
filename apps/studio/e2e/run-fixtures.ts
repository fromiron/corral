import { expect, type Page } from '@playwright/test';
export const runGraphNode = (page: Page, name: RegExp) =>
  page
    .getByRole('group', { name: 'Run graph', exact: true })
    .locator('[data-agent-id]')
    .filter({ has: page.getByRole('button', { name }) });

export async function openExecutionTrace(page: Page) {
  await page.getByRole('banner').getByRole('button', { name: 'Trace', exact: true }).click();
  await expect(
    page
      .getByRole('tablist', { name: 'Run views', exact: true })
      .getByRole('tab', { name: 'Overview', exact: true }),
  ).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('run-summary')).toBeVisible();
}
