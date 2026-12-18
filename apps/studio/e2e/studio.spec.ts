import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { openLibrary } from './workbench.ts';

test('the workspace, playbook library and picker have no serious automated accessibility violations', async ({
  page,
}) => {
  await page.goto('/');
  const serious = async () =>
    (await new AxeBuilder({ page }).analyze()).violations
      .filter((v) => v.impact === 'serious' || v.impact === 'critical')
      .map((v) => ({ rule: v.id, targets: v.nodes.map((node) => node.target) }));
  expect(await serious()).toEqual([]);

  await openLibrary(page, 'Playbooks');
  expect(await serious()).toEqual([]);
  await page.getByRole('button', { name: 'Use Fix a bug in a new conversation' }).click();
  await page.getByTestId('playbook-selection').click();
  await expect(page.getByRole('dialog', { name: 'Fix a bug' })).toBeVisible();
  expect(await serious()).toEqual([]);
});
