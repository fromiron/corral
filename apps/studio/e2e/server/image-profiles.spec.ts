import { modelSettingsGroup, newConversation, requestBox } from '../workbench.ts';
import { expect, test } from './harness.ts';

test.use({ live: true, reasoningApi: true });

test('saves an image profile, selects it for one request and removes it after a restart', async ({
  page,
  corral,
}) => {
  await corral.open('/settings/models');
  await page.evaluate(async () => {
    const { csrfToken } = await (await fetch('/api/v1/session')).json();
    const response = await fetch('/api/v1/model-auth/openai/api-key', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
      body: JSON.stringify({ key: 'test-only-fake' }),
    });
    if (!response.ok) throw new Error('Could not set fake connection');
  });
  await page.reload();
  // Image profiles are the Images tab of the models settings; a reload opens on Sign-in.
  await modelSettingsGroup(page, 'Image generation');
  const section = page.getByRole('region', { name: 'Image generation', exact: true });
  const expectSaved = async () => {
    const status = section.getByRole('status');
    await expect(status.filter({ hasText: /^Image profile saved\.$/ })).toBeVisible();
    await expect(status.filter({ hasText: 'Saving…' })).toHaveCount(0);
  };
  await section.getByRole('button', { name: 'Add image profile' }).click();
  await section.getByRole('combobox', { name: 'Provider model profile', exact: true }).click();
  const options = page.getByRole('option');
  await expect(options).not.toHaveCount(0);
  const profile = (await options.first().textContent())?.trim();
  if (!profile) throw new Error('No provider profile available');
  await options.first().click();
  await section.getByLabel('Image model ID').fill('image-test');
  const id = section.getByRole('definition');
  await expect(id).toHaveText(`${profile}:image-test`);
  const profileId = `${profile}:image-test`;
  await section.getByRole('button', { name: 'Save image profile' }).click();
  await expectSaved();
  await section.getByRole('button', { name: 'Edit', exact: true }).click();
  await section.getByLabel('Timeout (seconds)').fill('90');
  await section.getByRole('button', { name: 'Save image profile' }).click();
  await expectSaved();
  await page.reload();
  await modelSettingsGroup(page, 'Image generation');
  await expect(section.getByText(profileId, { exact: true })).toBeVisible();
  await section.screenshot({ path: test.info().outputPath('image-profiles.png') });
  const stored = await page.evaluate(async () => (await fetch('/api/v1/image-profiles')).json());
  expect(stored.profiles).toContainEqual(
    expect.objectContaining({
      profileId,
      modelId: 'image-test',
      timeoutMs: 90000,
    }),
  );
  expect(JSON.stringify(stored)).not.toMatch(/apiKey|accessToken|refreshToken/);

  await page.getByRole('button', { name: 'Close settings', exact: true }).click();
  await page.goto(corral.server.url + '/projects/default');
  await newConversation(page);
  await page.getByRole('button', { name: 'Add to request', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Request tools' }).click();
  const dialog = page.getByRole('dialog', { name: 'Request tools' });
  await dialog.getByRole('combobox', { name: 'Image profile' }).click();
  await page.getByRole('option').filter({ hasText: profileId }).click();
  await dialog.getByRole('button', { name: 'Apply once' }).click();
  await expect(page.getByTestId('request-tools')).toContainText(profileId);
  await requestBox(page).fill('Use the selected image model if necessary.');
  await page.reload();
  await expect(page.getByTestId('request-tools')).toContainText(profileId);
  corral.fake?.answerWith('No image needed.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByTestId('chat-timeline')).toContainText('No image needed.');
  await expect(page.getByTestId('request-tools')).toHaveCount(0);
  const idOfRun = corral.server.coordinator.listRuns()[0]?.runId;
  if (!idOfRun) throw new Error('No run started');
  const saved = corral.server.coordinator.getRunSnapshot(idOfRun);
  expect(saved?.main.imageProfile).toBe(profileId);
  expect(saved?.main.allowedWorkTools).toContain('generate_image');
  expect(saved?.main.allowedWorkTools).not.toContain('run_command');
  // Reopen after a closed-app restart; leave no old page polling the stopped server.
  await page.goto('about:blank');
  await corral.restart();
  await corral.open('/settings/models');
  await modelSettingsGroup(page, 'Image generation');
  await expect(section.getByText(profileId, { exact: true })).toBeVisible();
  await section.getByRole('button', { name: 'Delete', exact: true }).click();
  await section.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(section.getByText(profileId, { exact: true })).toBeVisible();
  await section.getByRole('button', { name: 'Delete', exact: true }).click();
  await section.getByRole('button', { name: 'Confirm delete', exact: true }).click();
  await expect(section.getByText('No image profiles configured.')).toBeVisible();
  await page.reload();
  await modelSettingsGroup(page, 'Image generation');
  await expect(section.getByText('No image profiles configured.')).toBeVisible();
  expect(corral.errors).toEqual([]);
});
