import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { closeSettings, modelSettingsGroup, openProjectSettings } from '../workbench.ts';
import { expect, test } from './harness.ts';

// Settings layout regressions from the workbench audit (#75 onwards) that need the server.

test.describe('model connections', () => {
  test.use({ live: true, codexLogin: true });
  test('#75 shows the model name, star and switch at rest without a profile action', async ({
    page,
    corral,
  }) => {
    await corral.open('/settings/models');
    const connections = await modelSettingsGroup(page, 'Connections');
    const openai = connections.getByRole('article', { name: 'OpenAI', exact: true });
    await openai.getByRole('button', { expanded: false }).press('Enter');
    const models = openai.getByRole('list', { name: 'Models of OpenAI' });
    const first = models.getByRole('listitem').filter({ hasText: 'Test A' });
    await expect(first.getByText('Test A', { exact: true })).toBeVisible();
    const star = first.getByRole('button', { name: 'Add Test A to favorites' });
    await expect(star).toBeVisible();
    await expect(star).toBeInViewport();
    await expect(star).toHaveCSS('opacity', '1');
    const toggle = first.getByRole('switch', { name: 'Use Test A' });
    await expect(toggle).toBeInViewport();
    await expect(toggle).toBeChecked();
    await expect(
      models.getByRole('button', { name: /^(Make a profile|Open profile)/, includeHidden: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole('region', { name: 'Profiles', exact: true, includeHidden: true }),
    ).toHaveCount(0);
    expect(corral.errors).toEqual([]);
  });
});

test('#75 the archived resources filter is named by its visible text', async ({ page, corral }) => {
  // The filter appears once there is something archived to show.
  const source = mkdtempSync(join(tmpdir(), 'corral-archived-filter-'));
  try {
    mkdirSync(join(source, 'skills', 'writing'), { recursive: true });
    writeFileSync(
      join(source, 'package.json'),
      JSON.stringify({
        name: 'writing-pack',
        version: '1.0.0',
        license: 'MIT',
        pi: { skills: ['./skills'] },
      }),
    );
    writeFileSync(
      join(source, 'skills', 'writing', 'SKILL.md'),
      '---\nname: writing\ndescription: Write with sources.\n---\nAlways cite the source.',
    );
    await corral.open('/library/skills');
    await page.getByRole('button', { name: 'Import', exact: true }).click();
    await page.getByRole('combobox', { name: 'Add method', exact: true }).click();
    await page.getByRole('option', { name: 'Import folder', exact: true }).click();
    await page.getByLabel('Resource folder', { exact: true }).fill(source);
    await page.getByRole('button', { name: 'Review source', exact: true }).click();
    await page.getByRole('button', { name: 'Save to library', exact: true }).click();
    const filter = page.getByRole('switch', { name: 'Show archived items', exact: true });
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    await expect(filter).toHaveCount(0);
    await page.getByRole('button', { name: 'More actions', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Archive', exact: true }).click();
    await page
      .getByRole('dialog', { name: 'Confirm change', exact: true })
      .getByRole('button', { name: 'Confirm', exact: true })
      .click();
    await expect(filter).toBeVisible();
    await page.getByText('Show archived items', { exact: true }).click();
    await expect(filter).toBeChecked();
    expect(corral.errors).toEqual([]);
  } finally {
    rmSync(source, { recursive: true, force: true });
  }
});

test('#79 without a default, adoption points to the chosen scope defaults screen', async ({
  page,
  corral,
}) => {
  await corral.open('/library/skills');
  await page.evaluate(async () => {
    const { csrfToken } = await (await fetch('/api/v1/session')).json();
    const call = async (path: string, body: unknown, method = 'POST') => {
      const response = await fetch(`/api/v1/harness${path}`, {
        method,
        headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error(`setup failed: ${path} ${response.status}`);
      return response.json();
    };
    const review = await call('/documents/review', {
      kind: 'skill',
      name: 'Writing',
      content: '---\nname: writing\ndescription: Layout fixture writer\n---\nAnswer briefly.',
    });
    const saved = await call('/resources', { reviewId: review.reviewId });
    await call(`/resources/${saved.hash}/trust`, { trusted: true }, 'PUT');
  });
  await page.reload();
  await page.getByRole('button', { name: /^Writing Layout fixture writer/i }).click();
  // No harness uses this version, and the policy list says so without a link of its own.
  const policies = page.getByRole('region', { name: 'Used by Harnesses', exact: true });
  await expect(policies).toContainText('No Harness references this item.');
  await expect(policies.getByRole('link')).toHaveCount(0);
  const panel = page.getByTestId('skill-quality');
  await panel.getByText('Evaluate, adopt and roll back', { exact: true }).click();
  const defaults = panel.getByRole('link', { name: /default Harness/ });
  await expect(defaults).toHaveAttribute('href', /settings=project&settingsProject=default/);
  await panel.getByRole('combobox', { name: 'Apply to', exact: true }).click();
  await page.getByRole('option', { name: 'Personal default', exact: true }).click();
  await expect(defaults).toHaveAttribute('href', /\/library\/harness/);
  expect(corral.errors).toEqual([]);
});

test('#80 a harness part says how it is chosen: from the parent, none, or some of them', async ({
  page,
  corral,
}) => {
  await corral.open('/library/harness');
  await page.getByRole('button', { name: 'New Harness', exact: true }).click();
  const part = page.getByRole('button', { name: /^Registered checks/ });
  await expect(part).toContainText('Follow the parent setting');
  await part.click();
  const checks = page.getByRole('combobox', {
    name: 'Select registered checks for this Harness',
    exact: true,
  });
  await expect(checks).toHaveText(/Follow the parent setting/);
  await checks.click();
  await page.getByRole('option', { name: 'Use none', exact: true }).click();
  await expect(checks).toHaveText(/Use none/);
  await expect(part).toContainText('Use none');
  expect(corral.errors).toEqual([]);
});

async function openSkillEvaluation(page: Page) {
  await page.evaluate(async () => {
    const { csrfToken } = await (await fetch('/api/v1/session')).json();
    const call = async (path: string, body: unknown, method = 'POST') => {
      const response = await fetch(`/api/v1/harness${path}`, {
        method,
        headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error(`setup failed: ${path} ${response.status}`);
      return response.json();
    };
    for (const [name, description] of [
      ['first', 'First draft writer'],
      ['second', 'Second draft writer'],
    ]) {
      const review = await call('/documents/review', {
        kind: 'skill',
        name,
        content: `---\nname: ${name}\ndescription: ${description}\n---\nAnswer briefly.`,
      });
      const saved = await call('/resources', { reviewId: review.reviewId });
      await call(`/resources/${saved.hash}/trust`, { trusted: true }, 'PUT');
    }
  });
  await page.reload();
  const first = page.getByRole('button', { name: /^first First draft writer/ });
  const second = page.getByRole('button', { name: /^second Second draft writer/ });
  await first.click();
  const panel = page.getByTestId('skill-quality');
  await panel.getByText('Evaluate, adopt and roll back', { exact: true }).click();
  const request = panel.getByRole('textbox', { name: 'Test request', exact: true }).first();
  return { first, second, panel, request };
}

test('leaving settings over a library draft keeps the unsaved skill', async ({ page, corral }) => {
  await corral.open('/library/skills');
  const { request: input } = await openSkillEvaluation(page);
  await input.fill('Still editing the skill');
  const settings = await openProjectSettings(page);
  await settings.getByRole('button', { name: 'New schedule', exact: true }).click();
  const schedule = page.getByRole('dialog', { name: 'New schedule' });
  await schedule.getByLabel('Name', { exact: true }).fill('Overlay only');
  await schedule.getByRole('button', { name: 'Cancel', exact: true }).click();
  // Only what settings hold is asked about; the skill behind them is not left.
  await page.getByRole('button', { name: 'Discard changes', exact: true }).click();
  await closeSettings(page);
  await expect(input).toHaveValue('Still editing the skill');
  const reload = page.waitForEvent('dialog').then(async (prompt) => {
    await prompt.dismiss();
    return prompt.type();
  });
  await page.evaluate(() => location.reload());
  expect(await reload).toBe('beforeunload');
  expect(corral.errors).toEqual([]);
});

test('#81 typed evaluation requests survive switching Skills and leaving asks first', async ({
  page,
  corral,
}) => {
  await corral.open('/library/skills');
  const { first, second, panel, request } = await openSkillEvaluation(page);
  await request.fill('Keep this unsent request');
  await second.click();
  await first.click();
  await panel.getByText('Evaluate, adopt and roll back', { exact: true }).click();
  await expect(request).toHaveValue('Keep this unsent request');
  await expect(panel.getByText('Your unsent test requests were kept from before.')).toBeVisible();
  await page.getByRole('tab', { name: 'Harnesses', exact: true }).click();
  const guard = page.getByRole('dialog', { name: 'Unsaved settings', exact: true });
  await expect(guard).toBeVisible();
  await guard.getByRole('button', { name: 'Keep editing', exact: true }).click();
  await expect(page).toHaveURL(/\/library\/skills/);
  await expect(request).toHaveValue('Keep this unsent request');
  expect(corral.errors).toEqual([]);
});

test.describe('long settings pages', () => {
  test.use({ live: true });
  test('#82 Models and Hooks name each group they manage once', async ({ page, corral }) => {
    await corral.open('/settings/models');
    const groups = page.locator('.settings-content').getByRole('heading', { level: 2 });
    await expect(groups).toHaveText([
      'Where each model is used',
      'Meeting judge',
      /^Connections/,
      'Image generation',
      'Local AI',
    ]);
    // With no hooks, Packages sits right under the empty library, named by its own heading.
    await page.goto(`${corral.server.url}/library/hooks`);
    await expect(page.getByText('No hooks yet', { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: /^Packages\b/ })).toHaveCount(1);
    await page.evaluate(async () => {
      const { csrfToken } = await (await fetch('/api/v1/session')).json();
      const call = async (path: string, body: unknown, method = 'POST') => {
        const response = await fetch(`/api/v1/harness${path}`, {
          method,
          headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
          body: JSON.stringify(body),
        });
        if (!response.ok) throw new Error(`setup failed: ${path} ${response.status}`);
        return response.json();
      };
      const review = await call('/documents/review', {
        kind: 'extension',
        name: 'format-on-save',
        content: 'export default () => {};',
      });
      await call('/resources', { reviewId: review.reviewId });
    });
    await page.reload();
    await expect(page.getByRole('button', { name: /format-on-save/ })).toBeVisible();
    await expect(page.getByRole('heading', { name: /^Packages\b/ })).toHaveCount(1);
    expect(corral.errors).toEqual([]);
  });
});

test('#88 a settings address opens the settings screen over work, and closing it leaves no settings address', async ({
  page,
  corral,
}) => {
  await corral.open('/settings/shortcuts');
  await expect(page).toHaveURL(/\/projects\?(?:.*&)?settings=shortcuts/);
  const screen = page.locator('[data-settings-screen]');
  await expect(
    screen.getByRole('heading', { level: 1, name: 'Shortcuts', exact: true }),
  ).toBeVisible();
  await closeSettings(page);
  await expect(page).not.toHaveURL(/settings/);
  // A project's page keeps its project.
  await page.goto(`${corral.server.url}/settings/project?projectId=default`);
  await expect(page).toHaveURL(/\/projects\?(?:.*&)?settings=project/);
  await expect(page).toHaveURL(/settingsProject=default/);
  await expect(
    screen.getByRole('heading', { level: 1, name: 'My project', exact: true }),
  ).toBeVisible();
  expect(corral.errors).toEqual([]);
});
