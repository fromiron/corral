import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { openLibrary } from './workbench.ts';

test('the workspace, skill library and conversation have no serious automated accessibility violations', async ({
  page,
}) => {
  await page.goto('/');
  const serious = async () =>
    (await new AxeBuilder({ page }).analyze()).violations
      .filter((v) => v.impact === 'serious' || v.impact === 'critical')
      .map((v) => ({ rule: v.id, targets: v.nodes.map((node) => node.target) }));
  expect(await serious()).toEqual([]);

  await openLibrary(page, 'Skills');
  expect(await serious()).toEqual([]);
  await page.goto('/demo?delay=80');
  await page.getByRole('button', { name: 'Run example' }).click();
  await expect(page.locator('[data-work-phase=completed]')).toBeVisible({ timeout: 20000 });
  expect(await serious()).toEqual([]);
});
