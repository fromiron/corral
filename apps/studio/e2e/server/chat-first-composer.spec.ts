import type { CorralSummary, WorkSession } from '@corral/core';
import { fauxAssistantMessage, fauxToolCall } from '@corral/server/testing';
import type { Page } from '@playwright/test';
import {
  activityBar,
  newConversation,
  openPanelTab,
  openProject,
  requestBox,
  saveTemplateCopy,
} from '../workbench.ts';
import { expect, type Harness, test } from './harness.ts';

// Use the real browser entry, server, adapter and Coordinator. Only the
// provider response is deterministic; no session, Corral or run is injected.
test.use({ live: true, codexLogin: true, reasoningApi: true });

async function startChat(page: Page, corral: Harness) {
  await corral.open('/');
  await newConversation(page);
  await expect(page).toHaveURL(/\/sessions\/session_/);
  return new URL(page.url()).pathname;
}

async function session(page: Page): Promise<WorkSession> {
  const id = new URL(page.url()).pathname.split('/').at(-1);
  const response = await page.request.get(new URL(`/api/v1/sessions/${id}`, page.url()).href);
  expect(response.ok()).toBeTruthy();
  return response.json();
}

async function savedCorrals(page: Page): Promise<CorralSummary[]> {
  const response = await page.request.get(new URL('/api/v1/corrals', page.url()).href);
  expect(response.ok()).toBeTruthy();
  return response.json();
}

// the team for the next turn is a chip in the composer; there are no request options.
const teamChip = (page: Page) =>
  page
    .getByRole('region', { name: 'Request', exact: true })
    .getByRole('combobox', { name: 'Crew', exact: true });

async function chooseTeam(page: Page, name: string) {
  await teamChip(page).click();
  await page.getByRole('option', { name: new RegExp(`^${name}`) }).click();
  await expect(teamChip(page)).toContainText(name);
}

test('a default chat starts with no team, one conversation turn and keeps its answer after reload', async ({
  page,
  corral,
}) => {
  const path = await startChat(page, corral);
  expect(await savedCorrals(page)).toEqual([]);
  expect((await session(page)).corralId).toBeNull();
  expect((await session(page)).autoTitle).toBe(true);

  await expect(page.getByRole('button', { name: 'Request options', exact: true })).toHaveCount(0);
  await expect(teamChip(page)).toContainText('No Crew');
  await expect(page.getByRole('button', { name: 'Attachments', exact: true })).toBeVisible();
  const model = page.getByRole('button', { name: /^Model(: .+)?$/ });
  await model.click();
  await page.getByRole('combobox', { name: 'Reasoning effort' }).click();
  await expect(page.getByRole('option', { name: 'Provider default', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByRole('option', { name: 'Not specified', exact: true })).toHaveCount(0);
  await expect(page.getByRole('option', { name: 'Chosen per request', exact: true })).toHaveCount(
    0,
  );
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(model).not.toContainText('Not specified');
  await expect(
    page.getByRole('combobox', { name: 'Permissions in this conversation', exact: true }),
  ).toContainText('Default policy');
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeVisible();
  for (const label of ['Check scope']) {
    await expect(page.getByRole('combobox', { name: label, exact: true })).toBeHidden();
  }
  await expect(
    page.getByRole('switch', { name: 'Review only · no file changes', exact: true }),
  ).toBeHidden();
  await expect(page.getByRole('button', { name: 'Templates', exact: true })).toBeHidden();
  await expect(
    page.getByRole('combobox', {
      name: 'Attach project instructions or memory to this request',
      exact: true,
    }),
  ).toBeHidden();

  await expect(requestBox(page)).toBeInViewport();

  corral.fake?.answerWith('Start by writing what you want to accomplish.');
  const prompt = 'How do I start a normal conversation?';
  await requestBox(page).fill(prompt);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(() => corral.server.coordinator.listRuns()[0]?.status).toBe('succeeded');
  await expect(page.getByTestId('chat-result')).toContainText(
    'Start by writing what you want to accomplish.',
  );
  await expect.poll(async () => (await session(page)).entries[0]?.state).toBe('started');
  const persisted = await session(page);
  expect(persisted).toMatchObject({ title: prompt, autoTitle: false });
  await expect(
    page.getByRole('navigation', { name: 'Projects and conversations', exact: true }),
  ).toContainText(prompt);
  // The session tab strip is gone (18bc4e25); the top bar's path names the open session.
  await expect(
    page.getByRole('navigation', { name: 'Current location', exact: true }),
  ).toContainText(prompt);
  expect(persisted.corralId).toBeNull();
  expect(persisted.entries[0]).toMatchObject({ text: prompt, state: 'started', intent: 'next' });
  const run = corral.server.coordinator.listRuns()[0];
  expect(persisted.entries[0]?.runId).toBe(run?.runId);
  // One lead answers directly: no auto choice, no write/submit round trip.
  const snapshot = run ? corral.server.coordinator.getRunSnapshot(run.runId) : null;
  expect(snapshot?.autoRoute ?? null).toBeNull();
  expect(snapshot?.definition.roles.map((role) => role.name)).toEqual(['Assistant', 'Helper']);
  const calls = run
    ? Object.values(corral.server.coordinator.getSnapshot(run.runId).projection.modelCalls)
    : [];
  expect(calls).toHaveLength(1);
  expect(calls[0]?.reasoning).toMatchObject({ source: 'provider-default', resolved: null });
  expect(await savedCorrals(page)).toEqual([]);

  // Reload keeps both the session identity and explicit conversation intent (compose=true).
  const beforeReload = new URL(page.url());
  expect(beforeReload.pathname).toBe(path);
  await page.reload();
  await expect(page).toHaveURL(beforeReload.href);
  await expect(page.getByTestId('chat-timeline')).toContainText(prompt);
  expect((await session(page)).title).toBe(prompt);
  await expect(page.getByTestId('chat-result')).toContainText(
    'Start by writing what you want to accomplish.',
  );
  await expect(requestBox(page)).toBeInViewport();
  expect(corral.errors).toEqual([]);
});

test('the auto team survives reload and gives the lead its roster for the next turn', async ({
  page,
  corral,
}) => {
  await startChat(page, corral);
  await requestBox(page).fill('Plan and review the launch checklist.');
  await chooseTeam(page, 'Auto');
  await page.reload();
  await expect(requestBox(page)).toHaveValue('Plan and review the launch checklist.');
  await expect(teamChip(page)).toContainText('Auto');
  await page.setViewportSize({ width: 390, height: 844 });
  await teamChip(page).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('option', { name: /^No Crew/ })).toBeInViewport();
  await page.keyboard.press('Escape');
  await expect(teamChip(page)).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  corral.fake?.answerWith('The checklist is planned and reviewed.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(() => corral.server.coordinator.listRuns()[0]?.status).toBe('succeeded');
  const run = corral.server.coordinator.listRuns()[0];
  if (!run) throw new Error('The request must reach the Coordinator');
  const definition = corral.server.coordinator.getRunSnapshot(run.runId)?.definition;
  expect(definition?.roles.map((role) => role.name)).toEqual([
    'Assistant',
    'Planner',
    'Researcher',
    'Writer',
    'Reviewer',
  ]);
  await expect(page.getByTestId('chat-result')).toContainText(
    'The checklist is planned and reviewed.',
  );
  expect(await savedCorrals(page)).toEqual([]);
  expect(corral.errors).toEqual([]);
});

test('a saved Crew is an optional choice that can be cleared back to a normal chat', async ({
  page,
  corral,
}) => {
  await corral.open('/');
  await saveTemplateCopy(page);
  const saved = await savedCorrals(page);
  expect(saved).toHaveLength(1);
  const custom = saved[0];
  if (!custom) throw new Error('Creating a Crew from the template must persist it');
  await openProject(page);
  await newConversation(page);
  await expect(page).toHaveURL(/\/sessions\/session_/);
  expect((await session(page)).corralId).toBeNull();

  await chooseTeam(page, custom.name);
  await expect.poll(async () => (await session(page)).corralId).toBe(custom.corralId);
  await page.reload();
  await expect(teamChip(page)).toContainText(custom.name);
  expect((await session(page)).corralId).toBe(custom.corralId);
  await chooseTeam(page, 'No Crew');
  await expect.poll(async () => (await session(page)).corralId).toBeNull();
  await expect(page.getByRole('button', { name: /^Model(: .+)?$/ })).toBeVisible();

  corral.fake?.answerWith('You can continue without selecting a Corral.');
  await requestBox(page).fill('Continue as a normal chat.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(() => corral.server.coordinator.listRuns()[0]?.status).toBe('succeeded');
  const run = corral.server.coordinator.listRuns()[0];
  if (!run) throw new Error('The default chat must create a run');
  expect(corral.server.coordinator.getRunSnapshot(run.runId)?.definition.roles[0]?.name).toBe(
    'Assistant',
  );
  expect(await savedCorrals(page)).toEqual(saved);
  await expect(page.getByTestId('chat-result')).toContainText(
    'You can continue without selecting a Corral.',
  );
  expect(corral.errors).toEqual([]);
});

test('a request typed while the lead waits is queued, not started', async ({ page, corral }) => {
  await startChat(page, corral);
  corral.fake?.setResponses([
    fauxAssistantMessage(
      [
        fauxToolCall('ask_user', {
          key: 'continue',
          questions: [{ id: 'continue', kind: 'text', prompt: 'What should I review next?' }],
        }),
      ],
      { stopReason: 'toolUse' },
    ),
  ]);
  await requestBox(page).fill('Ask me before continuing with this review.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(() => corral.server.coordinator.listRuns()[0]?.status).toBe('awaiting_user');
  // The question stands in the conversation's needed-now tray, in view: the activity bar does
  // not repeat it.
  await expect(
    page.locator('[data-pending-tray]').getByText('What should I review next?', { exact: true }),
  ).toBeVisible();
  await expect(activityBar(page)).not.toHaveAttribute('data-line', 'waiting');
  // composer-flow.md "전송": while the run waits on the person, Send joins (read after the
  // decision) and Alt+Enter sends a next request, which waits behind the run.
  const draft = 'Keep this queued request while I decide the next step.';
  await requestBox(page).fill(draft);
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toHaveAttribute(
    'aria-description',
    'Join',
  );
  await requestBox(page).press('Alt+Enter');
  await expect
    .poll(async () => (await session(page)).entries.at(-1))
    .toMatchObject({ text: draft, state: 'queued', intent: 'queue' });
  expect(corral.server.coordinator.listRuns()).toHaveLength(1);
  expect(corral.errors).toEqual([]);
});

test('the activity bar tells of a waiting question only while its tray is out of view', async ({
  page,
  corral,
}) => {
  await startChat(page, corral);
  const earlier = Array.from(
    { length: 40 },
    (_, i) => `Finding ${i + 1}: the review read this part and left it as it was.`,
  ).join('\n\n');
  corral.fake?.answerWith(earlier);
  await requestBox(page).fill('Summarise what the review read.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(() => corral.server.coordinator.listRuns()[0]?.status).toBe('succeeded');
  corral.fake?.setResponses([
    fauxAssistantMessage(
      [
        fauxToolCall('ask_user', {
          key: 'continue',
          questions: [{ id: 'continue', kind: 'text', prompt: 'What should I review next?' }],
        }),
      ],
      { stopReason: 'toolUse' },
    ),
  ]);
  await requestBox(page).fill('Ask me before continuing with this review.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect
    .poll(() => corral.server.coordinator.listRuns().find((r) => r.status === 'awaiting_user'))
    .toBeTruthy();
  const tray = page.locator('[data-pending-tray]');
  await expect(tray.getByText('What should I review next?', { exact: true })).toBeVisible();
  const bar = activityBar(page);
  await expect(bar).not.toHaveAttribute('data-line', 'waiting');
  // The person wheels up to the earlier answer, in the margin beside the column: the tray leaves
  // the view, and only now does the activity bar tell of it.
  const timeline = page.getByTestId('chat-timeline');
  await timeline.hover({ position: { x: 16, y: 120 } });
  for (let step = 0; step < 40; step += 1) {
    if (await timeline.evaluate((box) => box.scrollTop === 0)) break;
    await page.mouse.wheel(0, -3000);
    await page.waitForTimeout(30);
  }
  await expect(tray).not.toBeInViewport();
  await expect(bar).toHaveAttribute('data-line', 'waiting');
  await expect(bar).toContainText('What should I review next?');
  // Its View brings the tray into view and gives it focus; the bar lets the question go.
  await bar.getByRole('button', { name: 'View', exact: true }).click();
  await expect(tray).toBeInViewport();
  await expect(tray).toBeFocused();
  await expect(bar).not.toHaveAttribute('data-line', 'waiting');
  // Away again, and back by Jump to latest.
  await timeline.hover({ position: { x: 16, y: 120 } });
  for (let step = 0; step < 40; step += 1) {
    if (await timeline.evaluate((box) => box.scrollTop === 0)) break;
    await page.mouse.wheel(0, -3000);
    await page.waitForTimeout(30);
  }
  await expect(bar).toHaveAttribute('data-line', 'waiting');
  await page.getByRole('button', { name: 'Jump to latest' }).click();
  await expect(tray).toBeInViewport();
  await expect(bar).not.toHaveAttribute('data-line', 'waiting');
  expect(corral.errors).toEqual([]);
});

// features/composer-flow.md "화면 틀": beside an open panel the conversation is 560px, and there
// what was not chosen gives its name up for a mark so the model's name shows whole.
test('on a narrow composer the default policy leaves its mark, and a chosen policy keeps its name while “No Crew” leaves its mark', async ({
  page,
  corral,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await startChat(page, corral);
  const policy = page.getByRole('combobox', {
    name: 'Permissions in this conversation',
    exact: true,
  });
  const model = page.getByRole('button', { name: /^Model(: .+)?$/ });
  const nameWhole = () =>
    model.evaluate((chip) => {
      const name = chip.querySelector('[data-slot="model-picker-name"]');
      return name ? name.scrollWidth <= name.clientWidth + 1 : false;
    });
  await expect(policy.getByText('Default policy', { exact: true })).toBeVisible();
  await expect(policy.locator('[data-policy-mark]')).toBeHidden();

  corral.fake?.answerWith('Hello.');
  await requestBox(page).fill('Say hello');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(() => corral.server.coordinator.listRuns()[0]?.status).toBe('succeeded');
  await openPanelTab(page, 'Results');
  await expect(policy.getByText('Default policy', { exact: true })).toBeHidden();
  await expect(policy.locator('[data-policy-mark]')).toBeVisible();
  await expect(teamChip(page).getByText('No Crew', { exact: true })).toBeVisible();
  expect(await nameWhole()).toBe(true);

  await policy.click();
  await page.getByRole('option', { name: /^Accept edits(?! &)/ }).click();
  await expect(policy.getByText('Accept edits', { exact: true })).toBeVisible();
  await expect(policy.locator('[data-policy-mark]')).toHaveCount(0);
  await expect(teamChip(page).getByText('No Crew', { exact: true })).toBeHidden();
  await expect(teamChip(page).locator('[data-team-mark]')).toBeVisible();
  expect(await nameWhole()).toBe(true);
  expect(corral.errors).toEqual([]);
});
