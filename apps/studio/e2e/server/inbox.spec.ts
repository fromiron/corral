import type { Locator, Page } from '@playwright/test';
import { expect, type Harness, test } from './harness.ts';

// docs/specs/features/inbox.md: answering in Needs you uses the run's own receipt, then real
// keyboard focus moves to the next item rather than to a composer.

test.use({
  agentReply: {
    reply: () => 'Confirmed.',
    script: async (_input, host) => {
      const response = await host.invokeTool({
        name: 'ask_user',
        args: {
          key: 'details',
          timeoutMs: 60000,
          questions: [{ id: 'details', kind: 'text', prompt: 'What should we do next?' }],
        },
      });
      if (!response.ok) throw new Error(response.error.message);
      return null;
    },
  },
});

async function answer(item: Locator) {
  const question = item.locator('[data-question]');
  await question.getByRole('textbox', { name: 'Your answer' }).fill('Proceed.');
  await question.locator('button[data-answer-submit]').click();
}

async function twoDecisions(page: Page, corral: Harness) {
  await corral.open('/');
  const runs = await page.evaluate(async () => {
    const { csrfToken } = await (await fetch('/api/v1/session')).json();
    const call = async (path: string, body: unknown) => {
      const response = await fetch(`/api/v1${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error(`setup ${path}: ${response.status}`);
      return response.json();
    };
    const started: string[] = [];
    for (const title of ['First decision', 'Second decision']) {
      const session = await call('/sessions', {
        projectId: 'default',
        title,
      });
      const run = await call('/runs', {
        schemaVersion: '0.1',
        commandId: `start-${started.length}`,
        brief: title,
        choice: { modelProfile: 'model-a' },
        sessionId: session.session.sessionId,
        mode: 'mock',
      });
      started.push(run.runId);
    }
    return started;
  });
  const status = () =>
    runs.map(
      (runId) => corral.server.coordinator.listRuns().find((run) => run.runId === runId)?.status,
    );
  await expect.poll(status, { timeout: 30_000 }).toEqual(['awaiting_user', 'awaiting_user']);

  await page.goto(`${corral.server.url}/inbox`);
  const response = page.getByRole('list', { name: 'Waiting for you', exact: true });
  await expect(response.getByRole('listitem')).toHaveCount(2);
  // The rows' order is the server's; answer whichever comes first, then the one after it.
  const titles = (
    await response
      .getByRole('button')
      .evaluateAll((buttons) => buttons.map((button) => button.getAttribute('aria-label') ?? ''))
  ).map((label) => label.split(' · ')[0] ?? '');
  expect([...titles].sort()).toEqual(['First decision', 'Second decision']);
  const [title = '', nextTitle = ''] = titles;
  // A decision's row names what it waits for, its run and since when. Every item is in one
  // project, so no row names it.
  const row = (name: string) =>
    page.getByRole('button', { name: new RegExp(`^${name} · Question · Run #1 · [^·]+$`) });
  const detail = (name: string) => page.getByRole('region', { name, exact: true });
  return { status, response, title, nextTitle, row, detail };
}

test('answers a waiting run in Needs you and moves focus to the next item after the receipt', async ({
  page,
  corral,
}) => {
  const { status, title, nextTitle, row, detail } = await twoDecisions(page, corral);
  // Until an item is chosen its place stands empty.
  await expect(page.getByTestId('inbox-detail')).toHaveCount(0);

  await row(title).focus();
  await page.keyboard.press('Enter');
  await expect(detail(title)).toBeFocused();
  // The heading names the session and links to the run; the row beside it keeps that line.
  await expect(detail(title).getByText('Question · Run #1', { exact: true })).toBeHidden();
  await expect(detail(title).getByRole('link', { name: 'Open run', exact: true })).toHaveAttribute(
    'href',
    /^\/sessions\/[^/?]+\?panel=run&view=run&run=/,
  );
  await expect(row(nextTitle)).toBeVisible();
  // Escape closes the detail and is not an answer.
  await page.keyboard.press('Escape');
  await expect(detail(title)).toHaveCount(0);
  await expect(row(title)).toBeFocused();
  expect(status()).toEqual(['awaiting_user', 'awaiting_user']);

  await page.keyboard.press('Enter');
  await answer(detail(title));
  await expect(row(title)).toHaveCount(0);
  await expect(row(nextTitle)).toBeFocused();
  await expect(detail(title)).toContainText('This item was handled.');
  const answered = title === 'First decision' ? 0 : 1;
  await expect
    .poll(status, { timeout: 30_000 })
    .toEqual(answered === 0 ? ['succeeded', 'awaiting_user'] : ['awaiting_user', 'succeeded']);

  // The last answer leaves nothing after it: focus goes to the list's heading.
  await page.keyboard.press('Enter');
  await answer(detail(nextTitle));
  await expect(row(nextTitle)).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1, name: 'Needs you' })).toBeFocused();
  await expect(page.getByText('All quiet in the Corral', { exact: true })).toBeVisible();
  expect(corral.errors).toEqual([]);
});

test('a narrow window shows the chosen item in the list’s place and leads back to it', async ({
  page,
  corral,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { status, response, title, nextTitle, row, detail } = await twoDecisions(page, corral);
  const sideways = () =>
    page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
  await expect(page.getByTestId('inbox-detail')).toHaveCount(0);
  expect(await sideways()).toBe(0);

  await row(title).click();
  await expect(detail(title)).toBeFocused();
  // In the list's place, the item carries its row's line.
  await expect(detail(title).getByText('Question · Run #1', { exact: true })).toBeVisible();
  await expect(response).toBeHidden();
  await expect(detail(title).getByRole('button', { name: 'Close', exact: true })).toBeHidden();
  expect(await sideways()).toBe(0);
  // The way back is not an answer.
  await detail(title).getByRole('button', { name: 'Back to list', exact: true }).click();
  await expect(detail(title)).toHaveCount(0);
  await expect(row(title)).toBeFocused();
  expect(status()).toEqual(['awaiting_user', 'awaiting_user']);

  // After the receipt the list is back, with the notice above it and focus on the next item.
  await row(title).click();
  await answer(detail(title));
  await expect(detail(title)).toContainText('This item was handled.');
  await expect(row(title)).toHaveCount(0);
  await expect(row(nextTitle)).toBeFocused();
  await detail(title).getByRole('button', { name: 'Close', exact: true }).click();
  await expect(detail(title)).toHaveCount(0);
  expect(corral.errors).toEqual([]);
});
