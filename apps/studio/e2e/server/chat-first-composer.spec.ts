import type { WorkSession } from '@corral/core';
import { fauxAssistantMessage, fauxToolCall } from '@corral/server/testing';
import { Gate } from '@corral/testkit';
import type { Page } from '@playwright/test';
import {
  activityBar,
  activityLine,
  newConversation,
  openPanelTab,
  overviewTrigger,
  requestBox,
} from '../workbench.ts';
import { expect, type Harness, loadTools, test } from './harness.ts';

// Use the real browser entry, server, adapter and Coordinator. Only the
// provider response is deterministic; no session or run is injected.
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

for (const key of ['Enter', 'Send'] as const) {
  test(`request modes stay with one message using ${key}, including delayed preparation`, async ({
    page,
    corral,
  }) => {
    test.setTimeout(60_000);
    const path = await startChat(page, corral);
    const text = requestBox(page);
    const coordinator = corral.server.coordinator;
    const expected = ['/plan ', '/persistent ', ''];
    for (const [index, id] of expected.entries()) {
      const prompt = `${id}Request ${index + 1}`;
      const answer = `Result ${index + 1}.`;
      corral.fake?.answerWith(answer);
      if (id && key === 'Enter') {
        await text.fill(id.trimEnd());
        await expect(page.getByRole('listbox', { name: 'Commands' })).toBeVisible();
        await text.press('Enter');
        await expect(text).toHaveValue(id);
        await expect(page.getByRole('listbox', { name: 'Commands' })).toHaveCount(0);
        await text.pressSequentially(prompt.slice(id.length));
      } else await text.fill(prompt);
      const response = new Gate();
      await page.route(
        '**/api/v1/runs/prepare',
        async (route) => {
          const result = await route.fetch();
          await response.wait();
          await route.fulfill({ response: result });
        },
        { times: 1 },
      );
      try {
        if (key === 'Enter') await text.press('Enter');
        else await page.getByRole('button', { name: 'Send', exact: true }).click();
        await expect.poll(() => response.waiting).toBe(1);
        expect(coordinator.listRuns()).toHaveLength(index);
      } finally {
        response.open();
      }
      await expect(page.getByTestId('chat-timeline')).toContainText(answer);
      const entries = (await session(page)).entries;
      expect(entries).toHaveLength(index + 1);
      const runId = entries.at(-1)?.runId;
      if (!runId) throw new Error('Missing admitted run');
      const run = coordinator.getRunSnapshot(runId);
      expect(entries.at(-1)?.text).toBe(prompt);
      expect(run?.input.brief).toContain(`Request ${index + 1}`);
      const projection = coordinator.getSnapshot(runId).projection;
      expect(projection.executionOrder).toHaveLength(1);
      expect(Object.keys(projection.modelCalls)).toHaveLength(1);
    }
    expect(
      new Set(
        coordinator.listRuns().map((r) => coordinator.getRunSnapshot(r.runId)?.main.modelProfile),
      ).size,
    ).toBe(1);
    expect(corral.fake?.seen.hostRequests).toHaveLength(0);
    await page.goto('about:blank');
    await corral.restart();
    await corral.open(path);
    await expect(page.getByTestId('chat-timeline').getByText('Plan', { exact: true })).toHaveCount(
      1,
    );
    await expect(
      page.getByTestId('chat-timeline').getByText('Persistent', { exact: true }),
    ).toHaveCount(1);
    expect(corral.errors).toEqual([]);
  });
}

test('a failed preparation keeps the draft and attachment until one successful retry', async ({
  page,
  corral,
}) => {
  await startChat(page, corral);
  await requestBox(page).fill('Keep this unsent change');
  const request = page.getByRole('region', { name: 'Request', exact: true });
  await request.getByRole('button', { name: 'Add to request', exact: true }).click();
  const file = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: 'Attach files', exact: true }).click();
  await (await file).setFiles({
    name: 'failure.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('Duplicate payment warning'),
  });
  const attachment = request.getByRole('button', { name: 'Remove failure.txt', exact: true });
  await expect(attachment).toBeVisible();
  const message = 'Choose an available model.';
  await page.route(
    '**/api/v1/runs/prepare',
    (route) =>
      route.fulfill({
        json: {
          ready: false,
          problems: [{ field: 'model', code: 'CAPABILITY_DENIED', message }],
        },
      }),
    { times: 1 },
  );
  await requestBox(page).press('Enter');
  await expect(page.getByRole('alert').filter({ hasText: message })).toBeVisible();
  await expect(requestBox(page)).toHaveValue('Keep this unsent change');
  expect(corral.server.coordinator.listRuns()).toHaveLength(0);
  expect((await session(page)).entries).toHaveLength(0);
  expect(corral.fake?.seen.tokens).toHaveLength(0);
  await expect(attachment).toBeVisible();
  corral.fake?.answerWith('The request was retried.');
  await request.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByTestId('chat-timeline')).toContainText('The request was retried.');
  expect((await session(page)).entries).toMatchObject([
    { text: 'Keep this unsent change', attachments: [{ name: 'failure.txt' }] },
  ]);
  const runs = corral.server.coordinator.listRuns();
  expect(runs).toHaveLength(1);
  await expect(attachment).toHaveCount(0);
  expect(corral.errors).toEqual([]);
});

test('an ordinary chat starts with one conversation turn and keeps its answer after reload', async ({
  page,
  corral,
}) => {
  const path = await startChat(page, corral);
  expect((await session(page)).autoTitle).toBe(true);

  await expect(page.getByRole('button', { name: 'Request options', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Add to request', exact: true })).toBeVisible();
  const model = page.getByRole('button', { name: /^Model(: .+)?$/ });
  await model.click();
  await expect(page.getByRole('radio', { name: 'Provider default', exact: true })).toBeChecked();
  await expect(page.getByRole('radio', { name: 'Not specified', exact: true })).toHaveCount(0);
  await expect(page.getByRole('radio', { name: 'Chosen per request', exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(model).not.toContainText('Not specified');
  await expect(
    page.getByRole('combobox', { name: 'Permissions in this conversation', exact: true }),
  ).toContainText('Auto');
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
  await expect(
    page.getByRole('navigation', { name: 'Current location', exact: true }),
  ).toContainText(prompt);
  expect(persisted.entries[0]).toMatchObject({ text: prompt, state: 'started', intent: 'next' });
  const run = corral.server.coordinator.listRuns()[0];
  expect(persisted.entries[0]?.runId).toBe(run?.runId);
  // One lead answers directly: no auto choice, no write/submit round trip.
  const snapshot = run ? corral.server.coordinator.getRunSnapshot(run.runId) : null;
  expect(snapshot?.main.name).toBe('Assistant');
  expect(
    run && corral.server.coordinator.getSnapshot(run.runId).projection.executionOrder,
  ).toHaveLength(1);
  const calls = run
    ? Object.values(corral.server.coordinator.getSnapshot(run.runId).projection.modelCalls)
    : [];
  expect(calls).toHaveLength(1);
  expect(calls[0]?.reasoning).toMatchObject({ source: 'provider-default', resolved: null });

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

test('a request typed while the lead waits is queued, not started', async ({ page, corral }) => {
  await startChat(page, corral);
  corral.fake?.setResponses([
    loadTools('ask_user'),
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
  const draft = 'Keep this queued request while I decide the next step.';
  await requestBox(page).fill(draft);
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toHaveAttribute(
    'aria-description',
    'Message the agent working on this request',
  );
  await requestBox(page).press('Alt+Enter');
  await expect
    .poll(async () => (await session(page)).entries.at(-1))
    .toMatchObject({ text: draft, state: 'queued', intent: 'queue' });
  expect(corral.server.coordinator.listRuns()).toHaveLength(1);
  expect(corral.errors).toEqual([]);
});

test('the waiting question stays beside the draft while scrolling through an earlier reply', async ({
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
  await expect(requestBox(page)).toHaveValue('');
  await expect(requestBox(page)).toHaveAccessibleDescription(
    'Send to: new run in this conversation · new request',
  );
  corral.fake?.setResponses([
    loadTools('ask_user'),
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
  const timeline = page.getByTestId('chat-timeline');
  await timeline.hover({ position: { x: 16, y: 120 } });
  for (let step = 0; step < 40; step += 1) {
    if (await timeline.evaluate((box) => box.scrollTop === 0)) break;
    await page.mouse.wheel(0, -3000);
    await page.waitForTimeout(30);
  }
  await expect(tray).not.toBeInViewport();
  await expect(bar).toHaveAttribute('data-line', 'waiting');
  await activityLine(page).getByRole('button', { name: 'View', exact: true }).click();
  await expect(tray).toBeInViewport();
  await expect(bar).not.toHaveAttribute('data-line', 'waiting');
  expect(corral.errors).toEqual([]);
});

test('the first draft grows upward, so Send stays under the pointer', async ({ page, corral }) => {
  await startChat(page, corral);
  await expect(page.locator('[data-empty-centered]')).toBeVisible();
  const send = page.getByRole('button', { name: 'Send', exact: true });
  const bottom = () => send.evaluate((button) => button.getBoundingClientRect().bottom);
  const box = requestBox(page);
  await box.fill('1');
  const [resting, line] = [await bottom(), (await box.boundingBox())?.height ?? 0];
  await box.fill('1\n2\n3\n4\n5');
  await expect.poll(async () => (await box.boundingBox())?.height).toBeGreaterThan(line * 2);
  expect(await bottom()).toBe(resting);
  await page
    .getByTestId('chat-composer')
    .locator('input[type=file]')
    .first()
    .setInputFiles({ name: 'note.txt', mimeType: 'text/plain', buffer: Buffer.from('note') });
  await expect(page.getByTestId('chat-composer').getByText('note.txt')).toBeVisible();
  expect(await bottom()).toBe(resting);
  expect(corral.errors).toEqual([]);
});

// features/composer-flow.md "화면 틀": beside an open panel the conversation is 560px, and there
// what was not chosen gives its name up for a mark so the model's name shows whole.
test('on a narrow composer the default policy leaves its mark, and a chosen policy keeps its name', async ({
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
  await expect(policy.getByText('Auto', { exact: true })).toBeVisible();
  await expect(policy.locator('[data-policy-mark]')).toBeHidden();

  corral.fake?.answerWith('Hello.');
  await requestBox(page).fill('Say hello');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(() => corral.server.coordinator.listRuns()[0]?.status).toBe('succeeded');
  await openPanelTab(page, 'Results');
  await expect(policy.getByText('Auto', { exact: true })).toBeHidden();
  await expect(policy.locator('[data-policy-mark]')).toBeVisible();
  expect(await nameWhole()).toBe(true);

  await policy.click();
  await page.getByRole('option', { name: /^Accept edits(?! &)/ }).click();
  await expect(policy.getByText('Accept edits', { exact: true })).toBeVisible();
  await expect(policy.locator('[data-policy-mark]')).toHaveCount(0);
  expect(await nameWhole()).toBe(true);
  expect(corral.errors).toEqual([]);
});

test('links model and tool preparation failures to their controls without sending the draft', async ({
  page,
  corral,
}) => {
  await startChat(page, corral);
  const box = requestBox(page);
  await box.fill('Keep this draft.');
  for (const field of ['advisor', 'mcpTools', 'harness']) {
    const message = 'Unavailable ' + field;
    await page.route(
      '**/api/v1/runs/prepare',
      (route) =>
        route.fulfill({
          json: { ready: false, problems: [{ field, code: 'CAPABILITY_DENIED', message }] },
        }),
      { times: 1 },
    );
    await box.press('Enter');
    await expect(page.getByRole('alert').filter({ hasText: message })).toBeVisible();
    if (field === 'advisor') {
      await page.getByRole('button', { name: 'Change or turn off' }).click({ timeout: 2000 });
      await expect(page.getByRole('switch', { name: 'Advisor' })).toBeVisible();
    } else {
      await page
        .getByRole('button', { name: 'Request tools', exact: true })
        .click({ timeout: 2000 });
      await expect(page.getByRole('dialog', { name: 'Request tools' })).toBeVisible();
    }
    await page.keyboard.press('Escape');
    await expect(box).toHaveValue('Keep this draft.');
  }
  expect(corral.server.coordinator.listRuns()).toHaveLength(0);
  expect(corral.fake?.seen.tokens).toHaveLength(0);
  expect(corral.errors).toEqual([]);
});

test('one trace lets people inspect an earlier step without switching their draft or next message', async ({
  page,
  corral,
}) => {
  await page.setViewportSize({ width: 1490, height: 900 });
  await startChat(page, corral);
  const input = requestBox(page);
  const timeline = page.getByTestId('chat-timeline');
  for (const [request, reply] of [
    ['How does shipping work?', 'Orders of 50,000 won or more ship free.'],
    ['What about exactly 50,000?', 'The boundary is inclusive.'],
  ] as const) {
    corral.fake?.answerWith(reply);
    await input.fill(request);
    await input.press('Enter');
    await expect(timeline).toContainText(reply);
  }
  const first = (await session(page)).entries[0]?.runId;
  const second = (await session(page)).entries[1]?.runId;
  expect(first).toBeTruthy();
  expect(second).toBeTruthy();
  const draft = 'Add a boundary test.';
  await input.fill(draft);
  await expect(timeline).not.toContainText('Checks not configured');
  await expect(page.getByTestId('composer-stats')).toHaveCount(0);
  await expect(page.getByTestId('activity-bar').locator('[data-activity-toggle]')).toBeHidden();
  await expect(overviewTrigger(page)).toBeVisible();
  await expect(timeline).not.toContainText(/Run #\d+/);
  await expect(page.locator('[data-panel-link], [data-testid=turn-run]')).toHaveCount(0);
  await expect(timeline.getByRole('button', { name: 'Open in Results' })).toHaveCount(0);
  await expect(page.getByText('Compare with another run', { exact: true })).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('conversation.png') });
  await openPanelTab(page, 'Trace');
  const requests = page.locator('[data-trace-requests]');
  await requests.click();
  const choices = page.getByRole('menu', { name: 'Request history' }).getByRole('menuitem');
  await expect(choices).toHaveCount(2);
  await expect(choices.first()).toContainText('What about exactly 50,000?');
  await expect(choices.first()).toHaveAccessibleName(/^What about exactly 50,000\? .*\d+:\d+/, {
    timeout: 2000,
  });
  await page.screenshot({ path: test.info().outputPath('requests.png') });
  await choices.last().click();
  const query = () => new URL(page.url()).searchParams;
  await expect.poll(() => query().get('run')).toBe(first);
  await expect(page.getByRole('tab', { name: 'Trace', exact: true })).toHaveCount(1);
  await expect(input).toHaveValue(draft);
  await expect(requests).toContainText('How does shipping work?');
  await page.getByRole('banner').getByRole('button', { name: 'Trace', exact: true }).click();
  const events = page.getByRole('tab', { name: /^Events \d+$/ });
  await expect(events).toBeVisible();
  await expect(page.getByTestId('run-header')).toContainText('How does shipping work?');
  await expect(requests).not.toContainText('How does shipping work?');
  await expect(requests).toContainText(/\d+:\d+/);
  await events.click();
  const step = page.getByTestId('timeline-scroll').getByRole('button').first();
  await step.click();
  await page.getByRole('button', { name: 'View the run at this step' }).click();
  await expect(page.getByTestId('run-time-point')).toBeVisible();
  expect(query().get('run')).toBe(first);
  expect(Number(query().get('atSeq'))).toBeGreaterThan(0);
  await page.screenshot({ path: test.info().outputPath('past.png') });
  await page.getByRole('button', { name: 'Back to live', exact: true }).click();
  await page.getByTestId('run-active-elsewhere').click();
  await expect.poll(() => query().get('run')).toBe(second);
  await page.getByRole('banner').getByRole('button', { name: 'Trace', exact: true }).click();
  await expect(input).toHaveValue(draft);
  corral.fake?.answerWith('Added a boundary test.');
  await input.press('Enter');
  await expect(timeline).toContainText('Added a boundary test.');
  expect((await session(page)).entries.map((e) => e.text)).toEqual([
    'How does shipping work?',
    'What about exactly 50,000?',
    draft,
  ]);
  expect(corral.errors).toEqual([]);
});
