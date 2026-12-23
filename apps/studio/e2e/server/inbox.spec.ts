import type { Locator, Page } from '@playwright/test';
import { expect, type Harness, test } from './harness.ts';

// docs/specs/features/inbox.md: answering in Needs you uses the run's own receipt, then the
// item folds and real keyboard focus moves to the next one rather than to a composer.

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
  await question.locator('button[data-answer-submit]').press('Enter');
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
  const column = page.getByRole('list', { name: 'Needs you', exact: true });
  await expect(column.getByRole('listitem')).toHaveCount(2);
  // The longest waiting comes first; which run asked first is not this test's to decide.
  const headings = await column.getByRole('heading').allTextContents();
  const [title = '', nextTitle = ''] = headings.map((heading) => heading.split(' / ')[1]);
  expect([title, nextTitle].sort()).toEqual(['First decision', 'Second decision']);
  const item = (name: string) =>
    page.getByRole('region', { name: `My project / ${name}`, exact: true });
  const done = (name: string) => page.getByRole('link', { name: `${name} Answered` });
  return { status, title, nextTitle, item, done };
}

test('answers waiting runs where they stand and moves focus on after each receipt', async ({
  page,
  corral,
}) => {
  const { status, title, nextTitle, item, done } = await twoDecisions(page, corral);
  // Both questions are there to answer without opening anything.
  await expect(page.getByRole('textbox', { name: 'Your answer' })).toHaveCount(2);

  // Leaving for the conversation and coming Back is not an answer, and finds the same item.
  await item(nextTitle).getByRole('link', { name: nextTitle }).click();
  await expect(page).toHaveURL(/\/sessions\/[^/?]+\?panel=run/);
  await page.goBack();
  await expect(item(nextTitle)).toBeFocused();
  expect(status()).toEqual(['awaiting_user', 'awaiting_user']);

  await answer(item(title));
  await expect(done(title)).toBeVisible();
  await expect(item(title)).toHaveCount(0);
  await expect(item(nextTitle)).toBeFocused();
  const answered = title === 'First decision' ? 0 : 1;
  await expect
    .poll(status, { timeout: 30_000 })
    .toEqual(answered === 0 ? ['succeeded', 'awaiting_user'] : ['awaiting_user', 'succeeded']);

  // The last answer leaves nothing to go to: focus goes to the page's heading.
  await answer(item(nextTitle));
  await expect(done(nextTitle)).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Needs you' })).toBeFocused();
  await expect(page.getByText('All quiet in the Corral', { exact: true })).toBeVisible();
  expect(corral.errors).toEqual([]);
});

test('a narrow window holds the same column without scrolling sideways', async ({
  page,
  corral,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { title, nextTitle, item, done } = await twoDecisions(page, corral);
  await expect(page.getByRole('textbox', { name: 'Your answer' })).toHaveCount(2);
  for (const name of [title, nextTitle]) {
    const box = await item(name).boundingBox();
    expect((box?.x ?? -1) >= 0 && (box?.x ?? 0) + (box?.width ?? 999) <= 390).toBe(true);
    const wider = await item(name).evaluate((section) => section.scrollWidth - section.clientWidth);
    expect(wider).toBeLessThanOrEqual(0);
  }
  await answer(item(title));
  await expect(done(title)).toBeVisible();
  await expect(item(nextTitle)).toBeFocused();
  expect(corral.errors).toEqual([]);
});
