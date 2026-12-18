import { expect, test } from '@playwright/test';
import { openBrowserRun } from './playbook.ts';

test('an unsent instruction stays bound to its original execution', async ({ page }) => {
  test.setTimeout(90000);
  await openBrowserRun(page, true, true);
  await page.getByRole('tab', { name: 'Graph', exact: true }).click();
  const graph = page.getByRole('group', { name: 'Run graph', exact: true });
  const panel = page.getByTestId('run-instructions');
  const input = panel.getByLabel('Instruction', { exact: true });
  const choose = async (part: number) => {
    await graph
      .locator('[data-agent-id]')
      .filter({ hasText: `Sources for part ${part}` })
      .getByRole('button')
      .click();
    await page
      .locator('[data-slot="popover-popup"] li[data-execution-id]')
      .getByRole('button', { name: 'Give instruction', exact: true })
      .click();
    await expect(input).toBeFocused();
  };
  const back = panel.getByRole('button', { name: 'Back to work', exact: true });
  await choose(1);
  await input.fill('Only for the first investigation.');
  await back.click();
  await choose(2);
  await expect(input).toHaveValue('');
  await input.fill('Only for the second investigation.');
  await back.click();
  await choose(1);
  await expect(input).toHaveValue('Only for the first investigation.');
  await back.click();
  await choose(2);
  await expect(input).toHaveValue('Only for the second investigation.');
});
