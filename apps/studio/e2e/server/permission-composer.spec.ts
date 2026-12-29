import type { WorkSession } from '@corral/core';
import type { Page } from '@playwright/test';
import { disableQueueAutoStart, newConversation, requestBox, slash } from '../workbench.ts';
import { expect, test } from './harness.ts';

const picker = (page: Page) =>
  page.getByRole('combobox', { name: 'Permissions in this conversation', exact: true });

async function choose(page: Page, name: string, field = picker(page)) {
  await field.click();
  await page
    .getByRole('option')
    .filter({ has: page.getByText(name, { exact: true }) })
    .click();
}

async function readSession(page: Page): Promise<WorkSession> {
  const sessionId = new URL(page.url()).pathname.split('/').at(-1);
  const response = await page.request.get(
    new URL(`/api/v1/sessions/${sessionId}`, page.url()).href,
  );
  expect(response.ok()).toBeTruthy();
  return response.json();
}

test('the conversation keeps the permission chosen in the composer, starts with it, and goes back to the default', async ({
  page,
  corral,
}) => {
  await corral.open('/');
  await newConversation(page);
  await expect(picker(page)).toContainText('Auto');
  await picker(page).click();
  const checks = page
    .getByRole('option')
    .filter({ has: page.getByText('Accept edits & checks', { exact: true }) });
  await expect(checks).toContainText('No check or preview is registered');
  await checks.click();
  await requestBox(page).fill('Summarize the permission choice.');
  await page.reload();
  await expect(picker(page)).toContainText('Accept edits & checks');
  await expect(requestBox(page)).toHaveValue('Summarize the permission choice.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(() => corral.server.coordinator.listRuns().length).toBe(1);
  const runId = corral.server.coordinator.listRuns()[0]?.runId;
  if (!runId) throw new Error('Auto request did not start');
  expect(corral.server.coordinator.getRunSnapshot(runId)).toMatchObject({
    permissionMode: 'accept_checks',
    permissionModeSource: 'conversation',
  });
  await expect.poll(() => corral.server.coordinator.listRuns()[0]?.status).toBe('succeeded');
  await expect(picker(page)).toContainText('Accept edits & checks');
  await choose(page, 'Follow defaults');
  await expect(picker(page)).toContainText('Auto');
  await page.reload();
  await expect(picker(page)).toContainText('Auto');
});

test('Send waits for the selected permission to reach the server and starts only once', async ({
  page,
  corral,
}) => {
  await corral.open('/');
  await newConversation(page);
  await expect(picker(page)).toContainText('Auto');
  const saving = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route('**/api/v1/sessions/*/permission-mode*', async (route) => {
    if (route.request().method() === 'POST') {
      saving.resolve();
      await release.promise;
    }
    await route.continue();
  });
  try {
    await requestBox(page).fill('Wait for the permission change.');
    await choose(page, 'Ask');
    await expect(page.getByText('Applying permissions…')).toBeVisible();
    await saving.promise;
    await requestBox(page).press('Enter');
    await expect(page.getByText('Waiting for permissions before sending…')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
    await requestBox(page).press('Enter');
    expect(corral.server.coordinator.listRuns()).toHaveLength(0);
  } finally {
    release.resolve();
  }
  await expect(requestBox(page)).toHaveValue('');
  await expect(
    page.getByTestId(/^entry-/).filter({ hasText: 'Wait for the permission change.' }),
  ).toHaveCount(1);
  const runs = corral.server.coordinator.listRuns();
  expect(runs).toHaveLength(1);
  expect(corral.server.coordinator.getRunSnapshot(runs[0]!.runId)).toMatchObject({
    permissionMode: 'ask',
    permissionModeSource: 'conversation',
  });
});

test.describe('queued permission ownership', () => {
  let gate: ReturnType<typeof Promise.withResolvers<void>>;
  test.beforeEach(() => {
    gate = Promise.withResolvers<void>();
  });
  test.afterEach(() => gate.resolve());
  test.use({
    agentReply: { reply: () => 'Finished checking permissions', beforeReply: () => gate.promise },
  });
  test('a queued request consumes the saved queue policy instead of the current picker', async ({
    page,
    corral,
  }) => {
    await corral.open('/');
    await newConversation(page);
    await choose(page, 'Accept edits');
    await requestBox(page).fill('First request');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => corral.server.coordinator.listRuns().length).toBe(1);
    const firstRunId = corral.server.coordinator.listRuns()[0]?.runId;
    if (!firstRunId) throw new Error('Request did not start');
    expect(corral.server.coordinator.getRunSnapshot(firstRunId)?.permissionMode).toBe(
      'accept_edits',
    );
    // While the run works Send joins it; `/next` picks a next request, which has its own
    // permission policy and waits behind the run.
    await expect(page.getByTestId('composer-destination')).toHaveText(
      'Message the agent working on this request',
    );
    await slash(page, 'next');
    await choose(page, 'Ask');
    await requestBox(page).fill('/next Queued request');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect
      .poll(async () => (await readSession(page)).entries.at(-1)?.permissionMode)
      .toBe('ask');
    const queue = page.getByRole('region', { name: 'Queued requests' });
    await expect(queue).toContainText('Queued request');
    // Left on, the server would start it when the run ends; here the person starts it.
    await disableQueueAutoStart(page);
    expect((await readSession(page)).autoStart).toBe(false);
    gate.resolve();
    await expect(queue.getByRole('button', { name: 'Start now' })).toBeEnabled({
      timeout: 20_000,
    });
    await choose(page, 'Auto');
    await queue.getByRole('button', { name: 'Start now' }).click();
    await expect.poll(() => corral.server.coordinator.listRuns().length).toBe(2);
    const nextRun = corral.server.coordinator.listRuns().find((run) => run.runId !== firstRunId);
    if (!nextRun) throw new Error('Queued request did not start');
    expect(corral.server.coordinator.getRunSnapshot(nextRun.runId)?.permissionMode).toBe('ask');
    await page.reload();
    const persisted = await readSession(page);
    expect(persisted.entries.at(-1)).toMatchObject({
      permissionMode: 'ask',
      state: 'started',
      runId: nextRun.runId,
    });
  });
});
