import { openProjectSettings } from '../workbench.ts';
import { expect, test } from './harness.ts';

test('leaving a harness draft asks first, and keeps the draft when its save is refused', async ({
  page,
  corral,
}) => {
  await corral.open('/library/harness');
  const views = page.getByRole('tablist', { name: 'Library views', exact: true });
  const name = page.getByLabel('Harness name', { exact: true });
  const guard = page.getByRole('dialog', { name: 'Unsaved settings' });
  await page.getByRole('button', { name: 'New Harness', exact: true }).click();
  await name.fill('Guarded style');
  await views.getByRole('tab', { name: 'Skills', exact: true }).click();
  await expect(guard).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ forcedColors: 'active' });
  await expect(guard).toHaveCSS('outline-style', 'solid');
  await page.emulateMedia({ forcedColors: 'none' });
  await page.setViewportSize({ width: 1280, height: 800 });
  await guard.getByRole('button', { name: 'Keep editing' }).click();
  await expect(name).toHaveValue('Guarded style');
  await views.getByRole('tab', { name: 'Skills', exact: true }).click();
  await guard.getByRole('button', { name: 'Save and continue' }).click();
  await expect(page).toHaveURL(/\/library\/skills/);

  await views.getByRole('tab', { name: 'Harnesses', exact: true }).click();
  await page.getByRole('button', { name: /^Guarded style/ }).click();
  await name.fill('Refused name');
  await page.route('**/harness/publish', (route) =>
    route.fulfill({
      status: 409,
      json: { error: { code: 'REVISION_CONFLICT', message: 'Revision changed' } },
    }),
  );
  await views.getByRole('tab', { name: 'Bots', exact: true }).click();
  await guard.getByRole('button', { name: 'Save and continue' }).click();
  await expect(guard.getByRole('alert')).toBeVisible();
  await guard.getByRole('button', { name: 'Keep editing' }).click();
  await expect(name).toHaveValue('Refused name');
  await views.getByRole('tab', { name: 'Bots', exact: true }).click();
  await guard.getByRole('button', { name: 'Discard changes' }).click();
  await expect(page).toHaveURL(/\/library\/bots/);
  const saved = await page.evaluate(async () =>
    (await (await fetch('/api/v1/harness/profiles')).json()).map(
      (profile: { name: string; revision: number }) => [profile.name, profile.revision],
    ),
  );
  expect(saved).toContainEqual(['Guarded style', 1]);
});

test('schedule drafts survive dismissals and a failed save in progress', async ({
  page,
  corral,
}) => {
  await corral.open('/projects/default');
  await openProjectSettings(page);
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

for (const { width, height } of [
  { width: 375, height: 440 },
  { width: 375, height: 667 },
  { width: 1280, height: 800 },
])
  test(`tabbing to a skill's instructions shows the whole field above the actions at ${width}x${height}`, async ({
    page,
    corral,
  }) => {
    await page.setViewportSize({ width, height });
    await corral.open('/library/skills');
    await page.getByRole('button', { name: 'Create skill', exact: true }).click();
    const form = page.locator('form').filter({ has: page.getByLabel('Display name') });
    const instructions = form.getByRole('textbox', { name: /^Instructions/ });
    const save = form.getByRole('button', { name: 'Save', exact: true });
    for (const lines of [0, 40]) {
      await instructions.fill('Inspect the diff.\n'.repeat(lines));
      await form.getByLabel('Display name', { exact: true }).focus();
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      await expect(instructions).toBeFocused();
      await expect(instructions.locator('..')).toBeInViewport({ ratio: 1 });
      await expect(save).toBeInViewport({ ratio: 1 });
    }
    expect(corral.errors).toEqual([]);
  });
