import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { WorkSession } from '@corral/core';
import { fauxAssistantMessage, fauxToolCall } from '@corral/server/testing';
import { Gate } from '@corral/testkit';
import type { Page } from '@playwright/test';
import {
  activityBar,
  newConversation,
  openPanelTab,
  requestBox,
  selectPlaybook,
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
  test(`the visible playbook is admitted once with ${key}, even while preparation is delayed`, async ({
    page,
    corral,
  }) => {
    test.setTimeout(60_000);
    const path = await startChat(page, corral);
    const text = requestBox(page);
    const chip = page.getByTestId('playbook-selection');
    const coordinator = corral.server.coordinator;
    const expected = ['fix-bug', 'fix-bug', 'investigate', undefined];
    for (const [index, id] of expected.entries()) {
      const prompt = `Request ${index + 1}`;
      const answer = `Result ${index + 1}.`;
      corral.fake?.answerWith(answer);
      await text.fill(prompt);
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
        await selectPlaybook(page, 'Fix a bug');
        if (id === 'investigate') await selectPlaybook(page, 'Investigate a cause');
        if (!id) {
          await chip.click();
          await page
            .getByRole('dialog')
            .getByRole('button', { name: 'Remove', exact: true })
            .click();
        }
        if (key === 'Enter') await text.press('Enter');
        else await page.getByRole('button', { name: 'Send', exact: true }).click();
        await expect.poll(() => response.waiting).toBe(1);
        expect(coordinator.listRuns()).toHaveLength(index);
      } finally {
        response.open();
      }
      await expect(page.getByTestId('chat-timeline')).toContainText(answer);
      await expect(chip).toHaveCount(0);
      const entries = (await session(page)).entries;
      expect(entries).toHaveLength(index + 1);
      const runId = entries.at(-1)?.runId;
      if (!runId) throw new Error('Missing admitted run');
      const run = coordinator.getRunSnapshot(runId);
      expect(run?.playbook?.id).toBe(id);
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
    await expect(page.getByTestId('entry-playbook')).toHaveCount(3);
    const saved = (await session(page)).entries.map((e) =>
      e.runId ? corral.server.coordinator.getRunSnapshot(e.runId)?.playbook : undefined,
    );
    expect(saved.map((book) => book?.id)).toEqual(expected);
    expect(saved[0]).toMatchObject({ scope: 'builtin', hash: saved[1]?.hash });
    expect(corral.errors).toEqual([]);
  });
}

test('a blocked playbook keeps the draft and selection without starting work', async ({
  page,
  corral,
}) => {
  await startChat(page, corral);
  await requestBox(page).fill('Keep this unsent change');
  await selectPlaybook(page, 'Fix a bug');
  const message = 'Choose the latest playbook version.';
  await page.route(
    '**/api/v1/runs/prepare',
    (route) =>
      route.fulfill({
        json: {
          ready: false,
          problems: [{ field: 'playbook', code: 'REVISION_CONFLICT', message }],
        },
      }),
    { times: 1 },
  );
  await requestBox(page).press('Enter');
  await expect(page.getByRole('alert').filter({ hasText: message })).toBeVisible();
  await expect(requestBox(page)).toHaveValue('Keep this unsent change');
  await expect(page.getByTestId('playbook-selection')).toContainText('Fix a bug');
  expect(corral.server.coordinator.listRuns()).toHaveLength(0);
  expect((await session(page)).entries).toHaveLength(0);
  expect(corral.fake?.seen.tokens).toHaveLength(0);
  expect(corral.errors).toEqual([]);
});

test('a default chat starts without a playbook, one conversation turn and keeps its answer after reload', async ({
  page,
  corral,
}) => {
  const path = await startChat(page, corral);
  expect((await session(page)).playbook ?? null).toBeNull();
  expect((await session(page)).autoTitle).toBe(true);

  await expect(page.getByRole('button', { name: 'Request options', exact: true })).toHaveCount(0);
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
  expect(persisted.playbook ?? null).toBeNull();
  expect(persisted.entries[0]).toMatchObject({ text: prompt, state: 'started', intent: 'next' });
  const run = corral.server.coordinator.listRuns()[0];
  expect(persisted.entries[0]?.runId).toBe(run?.runId);
  // One lead answers directly: no auto choice, no write/submit round trip.
  const snapshot = run ? corral.server.coordinator.getRunSnapshot(run.runId) : null;
  expect(snapshot?.playbook ?? null).toBeNull();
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
  // composer-flow.md "전송": while the run waits on the person, Send joins (read after the
  // decision) and Alt+Enter sends a next request, which waits behind the run.
  const draft = 'Keep this queued request while I decide the next step.';
  await requestBox(page).fill(draft);
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toHaveAttribute(
    'aria-description',
    'Join · Assistant',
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
  await expect(tray).toBeInViewport();
  await expect(bar).toHaveAttribute('data-panel-request', 'question');
  await expect(timeline.locator('[data-question]')).toHaveCount(0);
  const toggle = bar.locator('[data-activity-toggle]');
  await toggle.click();
  await expect(tray).toBeHidden();
  await expect.poll(() => timeline.evaluate((box) => box.scrollTop)).toBe(0);
  await toggle.click();
  await expect(tray).toBeInViewport();
  await expect.poll(() => timeline.evaluate((box) => box.scrollTop)).toBe(0);
  await page.getByRole('button', { name: 'Jump to latest' }).click();
  await expect(tray).toBeInViewport();
  await expect(bar).not.toHaveAttribute('data-line', 'waiting');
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

test('holds a queued follow-up through paused adoption and sends it once on resume after reload', async ({
  page,
  corral,
}) => {
  await startChat(page, corral);
  corral.fake?.answerWith('First version.');
  const text = requestBox(page);
  await text.fill('Write the first answer');
  await selectPlaybook(page, 'Fix a bug');
  await page.getByTestId('playbook-selection').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('checkbox', { name: 'User approval' }).click();
  await dialog.getByRole('button', { name: 'Use once', exact: true }).click();
  await text.press('Enter');
  await page.getByRole('button', { name: 'Pause request', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Resume request', exact: true })).toBeVisible();
  corral.fake?.answerWith('Second version.');
  await text.fill('Then the second answer.');
  await text.press('Enter');
  await expect.poll(async () => (await session(page)).entries.at(-1)?.state).toBe('queued');
  await page.getByRole('button', { name: 'Adopt result', exact: true }).click();
  await expect(page.getByText('Adoption recorded. Resume to finish.')).toBeVisible();
  await page.reload();
  await expect(page.getByText('Adoption recorded. Resume to finish.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Adopt result' })).toHaveCount(0);
  expect(corral.server.coordinator.listRuns()).toHaveLength(1);
  await page.getByRole('button', { name: 'Resume request', exact: true }).click();
  await expect(page.getByTestId('chat-timeline')).toContainText('Second version.');
  const runs = corral.server.coordinator.listRuns();
  expect(runs).toHaveLength(2);
  expect(runs[1]?.work?.phase).toBe('completed');
  expect(runs[0]?.playbook).toBeUndefined();
  expect(corral.errors).toEqual([]);
});

async function projectWithCheck(page: Page, corral: Harness) {
  const source = join(corral.workspace, 'sample');
  mkdirSync(source);
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args],
      { cwd: source },
    );
  git('init', '-q', '-b', 'main');
  writeFileSync(join(source, 'test.cjs'), "console.log('Checked sample')");
  git('add', '.');
  git('commit', '-qm', 'fixture');
  await corral.open('/');
  const id = await page.evaluate(
    async ({ path, node }) => {
      const { csrfToken } = await (await fetch('/api/v1/session')).json();
      const call = async (path: string, body: unknown, method = 'POST') => {
        const response = await fetch('/api/v1' + path, {
          method,
          headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
          body: JSON.stringify(body),
        });
        if (!response.ok) throw Error(path + ' ' + response.status);
        return response.json();
      };
      await call('/projects/default/workspace', { path }, 'PUT');
      const { session } = await call('/sessions', {
        projectId: 'default',
        title: 'Check this example',
      });
      await call('/sessions/' + session.sessionId + '/worktree', {});
      await call(
        '/harness/projects/default/tools',
        {
          expectedRevision: 0,
          config: {
            checks: [
              { id: 'smoke', name: 'Sample tests', argv: [node, 'test.cjs'], timeoutMs: 5000 },
            ],
            lspServers: [],
            previewServices: [],
            visualScenarios: [],
          },
        },
        'PUT',
      );
      return session.sessionId as string;
    },
    { path: source, node: process.execPath },
  );
  await corral.open('/sessions/' + id);
  return id;
}

test('reviews required check inputs from the draft, preserves the unsent request and shows the verified tree', async ({
  page,
  corral,
}) => {
  await projectWithCheck(page, corral);
  const box = requestBox(page);
  await box.fill('Verify this result.');
  await selectPlaybook(page, 'Fix a bug');
  await page.getByTestId('playbook-selection').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('checkbox', { name: 'Sample tests' }).click();
  await dialog.getByRole('button', { name: 'Use once', exact: true }).click();
  await box.press('Enter');
  await expect(page.getByRole('alert').filter({ hasText: /check/i })).toBeVisible();
  expect(corral.server.coordinator.listRuns()).toHaveLength(0);
  expect(corral.fake?.seen.tokens).toHaveLength(0);
  await page.getByRole('button', { name: 'Review and trust' }).click({ timeout: 5000 });
  await expect(dialog).toContainText('test.cjs');
  await dialog.getByRole('button', { name: 'Trust this version' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(box).toHaveValue('Verify this result.');
  expect(corral.server.coordinator.listRuns()).toHaveLength(0);
  corral.fake?.answerWith('The agent has written the response.');
  await box.press('Enter');
  const facts = page.locator('[data-work-phase="completed"]');
  await expect(facts).toContainText('smoke · Passed', { timeout: 15000 });
  const runs = corral.server.coordinator.listRuns();
  expect(runs).toHaveLength(1);
  const work = corral.server.coordinator.getWorkRequest(runs[0]!.requestId);
  expect(work?.checks?.[0]?.tree).toMatch(/^[a-f0-9]+$/);
  await expect(facts).toContainText(work!.checks![0]!.tree!.slice(0, 8));
  expect(corral.errors).toEqual([]);
});
