import { expect, test } from './harness.ts';

test('settings guard preserves failed edits and saves only their selected target', async ({
  page,
  corral,
}) => {
  await corral.open('/settings/harness');
  await page.getByRole('button', { name: 'New Harness', exact: true }).click();
  const newHarness = page.getByRole('dialog', { name: 'New Harness', exact: true });
  await newHarness.getByLabel('Harness name', { exact: true }).fill('Guarded draft');
  await newHarness.getByRole('button', { name: 'Create Harness', exact: true }).click();
  await expect(page.getByTestId('harness-status')).toContainText('Saved revision 1');
  await page.getByLabel('Harness name', { exact: true }).fill('Guarded style');
  await page.getByRole('link', { name: 'Personal default Harness', exact: true }).click();
  const guard = page.getByRole('dialog', { name: 'Unsaved settings' });
  await expect(guard).toBeVisible();
  await guard.getByRole('button', { name: 'Keep editing' }).click();
  await expect(page.getByLabel('Harness name', { exact: true })).toHaveValue('Guarded style');
  await page.getByRole('link', { name: 'Personal default Harness', exact: true }).click();
  await guard.getByRole('button', { name: 'Save and continue' }).click();
  await expect(page).toHaveURL(/settings=defaults/);
  const choose = page.getByRole('combobox', { name: 'Personal default', exact: true });
  await choose.click();
  await page.getByRole('option', { name: 'Guarded style · r2', exact: true }).click();
  await page.route('**/harness/defaults/personal/default', async (route) => {
    if (route.request().method() === 'PUT')
      await route.fulfill({
        status: 409,
        json: { error: { code: 'REVISION_CONFLICT', message: 'Revision changed' } },
      });
    else await route.fallback();
  });
  await page.getByRole('link', { name: 'General', exact: true }).click();
  await guard.getByRole('button', { name: 'Save and continue' }).click();
  await expect(guard.getByRole('alert')).toBeVisible();
  await guard.getByRole('button', { name: 'Keep editing' }).click();
  await expect(choose).toContainText('Guarded style');
  await page.getByRole('link', { name: 'General', exact: true }).click();
  await guard.getByRole('button', { name: 'Discard changes' }).click();
  await expect(
    page.locator('[data-settings-header]').getByRole('heading', { name: 'General', exact: true }),
  ).toBeVisible();
  const saved = await page.evaluate(async () =>
    (await fetch('/api/v1/harness/defaults/personal/default')).json(),
  );
  expect(saved.binding).toBeNull();
});
