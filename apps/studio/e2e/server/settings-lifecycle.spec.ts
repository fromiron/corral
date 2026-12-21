import { openSettings } from '../workbench.ts';
import { expect, test } from './harness.ts';

test('settings guard preserves failed edits and saves only their selected target', async ({
  page,
  corral,
}) => {
  await corral.open('/settings/harness');
  await page.getByRole('button', { name: 'New Harness', exact: true }).click();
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
  await page.getByRole('option', { name: 'Guarded style · r1', exact: true }).click();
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

test('schedule drafts survive dismissals and a failed save in progress', async ({
  page,
  corral,
}) => {
  await corral.open('/projects/default');
  await openSettings(page, 'Schedules');
  await page.getByRole('button', { name: 'New schedule' }).click();
  const dialog = page.getByRole('dialog', { name: 'New schedule' });
  const name = dialog.getByLabel('Name', { exact: true });
  await name.fill('Daily review');
  const keep = page.getByRole('button', { name: 'Keep editing' });
  await name.press('Escape');
  await expect(keep).toBeVisible();
  await keep.click();
  await expect(name).toHaveValue('Daily review');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(keep).toBeVisible();
  await keep.click();
  await dialog.getByRole('textbox', { name: 'Request', exact: true }).fill('Check changes');
  const response = Promise.withResolvers<void>();
  await page.route('**/api/v1/schedules', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    await response.promise;
    await route.fulfill({ status: 503, json: { error: { code: 'INTERNAL', message: 'Offline' } } });
  });
  try {
    await dialog.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeVisible();
    const address = page.url();
    const general = page
      .getByTestId('settings-sidebar')
      .locator('a[href*="settings=general"]')
      .first();
    await general.evaluate((link: HTMLAnchorElement) => link.click());
    await expect(page).toHaveURL(address);
    await page.goBack();
    await expect(dialog).toBeVisible();
    await expect(page).toHaveURL(address);
    await expect(name).toHaveValue('Daily review');
  } finally {
    response.resolve();
  }
  await expect(dialog.getByRole('alert')).toBeVisible();
  await expect(name).toHaveValue('Daily review');
  await expect(dialog.getByRole('textbox', { name: 'Request', exact: true })).toHaveValue(
    'Check changes',
  );
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Discard changes' }).click();
  await expect(dialog).toBeHidden();
});

test('leaving a skill draft in the library asks before navigating away', async ({
  page,
  corral,
}) => {
  await corral.open('/projects');
  await page
    .getByRole('navigation', { name: 'Workspace navigation' })
    .getByRole('link', { name: 'Library' })
    .click();
  await page.getByRole('button', { name: 'Create skill', exact: true }).click();
  const input = page.getByLabel('Display name', { exact: true });
  await input.fill('Unfinished skill');
  const reload = page.waitForEvent('dialog').then(async (prompt) => {
    await prompt.dismiss();
    return prompt.type();
  });
  await page.evaluate(() => location.reload());
  expect(await reload).toBe('beforeunload');
  await expect(input).toHaveValue('Unfinished skill');
  await page.evaluate(() => history.back());
  const keep = page.getByRole('button', { name: 'Keep editing' });
  await expect(keep).toBeVisible();
  await keep.click();
  await expect(input).toHaveValue('Unfinished skill');
  await page.evaluate(() => history.back());
  await page.getByRole('button', { name: 'Discard changes' }).click();
  await expect(page).toHaveURL(/\/projects$/);
});
