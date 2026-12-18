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

test('the Korean built-in shown in the composer stays pinned to the same instructions across a language change', async ({
  page,
  corral,
}) => {
  await startChat(page, corral);
  await page.evaluate(() => localStorage.setItem('corral:locale', 'ko'));
  await page.reload();
  await page.setViewportSize({ width: 390, height: 820 });
  await page.getByRole('button', { name: '첨부', exact: true }).click();
  await page.getByRole('menuitem', { name: /작업 방식/ }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: /^버그 수정/ }).click();
  const chip = page.getByTestId('playbook-selection');
  await chip.click();
  const instructions = await dialog
    .getByRole('textbox', { name: '지침', exact: true })
    .inputValue();
  expect(instructions).toContain('재현');
  await dialog.getByRole('button', { name: '이번만 적용' }).click();
  const box = page.getByRole('combobox', { name: '요청', exact: true, includeHidden: true });
  await box.fill('로그인 문제를 확인해 주세요.');
  await page.evaluate(() => localStorage.setItem('corral:locale', 'en'));
  await page.reload();
  await expect(requestBox(page)).toHaveValue('로그인 문제를 확인해 주세요.');
  await chip.click();
  await expect(dialog.getByRole('textbox', { name: 'Instructions', exact: true })).toHaveValue(
    instructions,
  );
  await dialog.getByRole('button', { name: 'Use once', exact: true }).click();
  corral.fake?.answerWith('로그인 경로를 확인했습니다.');
  await requestBox(page).press('Enter');
  const host = corral.server.coordinator;
  await expect.poll(() => host.listRuns()[0]?.status).toBe('succeeded');
  const book = host.getRunSnapshot(host.listRuns()[0]!.runId)?.playbook;
  expect(book).toMatchObject({ scope: 'builtin', id: 'fix-bug', content: { instructions } });
  await page.mouse.move(1, 1);
  const applied = page.getByTestId('entry-playbook');
  await expect
    .poll(
      () =>
        applied.evaluate((el) =>
          el.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
        ),
      { timeout: 2500 },
    )
    .toBe(true);
  await expect(applied).toHaveText('Fix a bug');
  expect(corral.errors).toEqual([]);
});

test('a blocked playbook keeps the draft, attachment and selection until one successful retry', async ({
  page,
  corral,
}) => {
  await startChat(page, corral);
  await requestBox(page).fill('Keep this unsent change');
  const request = page.getByRole('region', { name: 'Request', exact: true });
  await request.getByRole('button', { name: 'Attachments', exact: true }).click();
  const file = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: 'Attach files', exact: true }).click();
  await (await file).setFiles({
    name: 'failure.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('Duplicate payment warning'),
  });
  const attachment = request.getByRole('button', { name: 'Remove failure.txt', exact: true });
  await expect(attachment).toBeVisible();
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
  await expect(attachment).toBeVisible();
  corral.fake?.answerWith('The request was retried.');
  await request.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByTestId('chat-timeline')).toContainText('The request was retried.');
  expect((await session(page)).entries).toMatchObject([
    { text: 'Keep this unsent change', attachments: [{ name: 'failure.txt' }] },
  ]);
  const runs = corral.server.coordinator.listRuns();
  expect(runs).toHaveLength(1);
  expect(corral.server.coordinator.getRunSnapshot(runs[0]?.runId ?? '')?.playbook?.id).toBe(
    'fix-bug',
  );
  await expect(attachment).toHaveCount(0);
  await expect(page.getByTestId('playbook-selection')).toHaveCount(0);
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
  const pending = page.locator('[data-work-phase="awaiting_approval"]');
  await expect(pending).toContainText('Waiting for your decision');
  await expect(page.getByTestId('run-result-line')).toContainText('Round 1 finished');
  await expect(pending).not.toContainText('Request completed');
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

async function projectWithCheck(page: Page, corral: Harness, copy = true) {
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
    async ({ path, node, copy }) => {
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
      if (copy) await call('/sessions/' + session.sessionId + '/worktree', {});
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
    { path: source, node: process.execPath, copy },
  );
  await corral.open('/sessions/' + id);
  return id;
}

test('keeps the direct folder on preparation failure and removes only the pinned check for one request', async ({
  page,
  corral,
}) => {
  await projectWithCheck(page, corral, false);
  const where = page.getByRole('combobox', { name: 'Where the next request runs' });
  await where.click();
  await page.getByRole('option', { name: /^Source folder/ }).click();
  const box = requestBox(page);
  await box.fill('Review this example.');
  await selectPlaybook(page, 'Fix a bug');
  const chip = page.getByTestId('playbook-selection');
  const dialog = page.getByRole('dialog');
  await chip.click();
  const check = dialog.getByRole('checkbox', { name: 'Sample tests' });
  await check.click();
  await dialog.getByRole('checkbox', { name: 'User approval' }).click({ timeout: 2000 });
  await dialog.getByRole('button', { name: 'Pin to this conversation' }).click();
  await expect(chip).toContainText('Pinned to this conversation');
  await box.press('Enter');
  const make = page.getByRole('button', { name: 'Prepare worktree' });
  await expect(make).toBeVisible();
  let copies = 0;
  await page.route('**/sessions/*/worktree', (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    copies++;
    return route.fulfill({
      status: 409,
      json: { error: { code: 'REVISION_CONFLICT', message: 'Sample folder unavailable' } },
    });
  });
  await make.click();
  await expect(page.getByTestId('worktree-admission-failed')).toBeVisible();
  await expect.soft(where).toContainText('Source folder', { timeout: 1300 });
  expect(corral.server.coordinator.listRuns()).toHaveLength(0);
  const skip = page.getByRole('button', { name: 'Skip checks this time' });
  await skip.click({ timeout: 1800 });
  await expect(box).toHaveValue('Review this example.');
  await expect(page.getByTestId('worktree-admission-failed')).toHaveCount(0);
  corral.fake?.answerWith('Looks good.');
  await box.press('Enter');
  await expect(page.getByRole('button', { name: 'Adopt result', exact: true })).toBeVisible();
  expect(copies).toBe(1);
  const coordinator = corral.server.coordinator;
  const runs = coordinator.listRuns();
  expect(runs).toHaveLength(1);
  expect(coordinator.getRunSnapshot(runs[0]!.runId)?.playbook?.content).toMatchObject({
    name: 'Fix a bug',
    checkIds: [],
    userApproval: true,
  });
  await page.getByRole('button', { name: 'Adopt result', exact: true }).click();
  await expect(chip).toContainText('Pinned to this conversation');
  await chip.click();
  await expect(check).toBeChecked();
  expect(corral.errors).toEqual([
    'Failed to load resource: the server responded with a status of 409 (Conflict)',
  ]);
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
  await expect(facts).toContainText('Sample tests · Passed', { timeout: 15000 });
  const runs = corral.server.coordinator.listRuns();
  expect(runs).toHaveLength(1);
  const work = corral.server.coordinator.getWorkRequest(runs[0]!.requestId);
  expect(work?.checks?.[0]?.tree).toMatch(/^[a-f0-9]+$/);
  await expect(facts).toContainText(work!.checks![0]!.tree!.slice(0, 8));
  expect(corral.errors).toEqual([]);
});

test('improves a finished playbook into a project version and uses its check once with the next draft', async ({
  page,
  corral,
}) => {
  test.setTimeout(60000);
  const id = await projectWithCheck(page, corral);
  const box = requestBox(page);
  await selectPlaybook(page, 'Fix a bug');
  corral.fake?.answerWith('First attempt is ready.');
  await box.fill('First task.');
  await box.press('Enter');
  const improve = page.getByRole('button', { name: 'Improve playbook', exact: true });
  await expect(improve).toBeVisible({ timeout: 7000 });
  const [first] = corral.server.coordinator.listRuns();
  const original = corral.server.coordinator.getRunSnapshot(first!.runId)?.playbook;
  await box.fill('Verify this result.');
  await improve.click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox', { name: 'Playbook name' }).fill('Login repair');
  await dialog.getByRole('checkbox', { name: 'Sample tests' }).click();
  await dialog.getByRole('button', { name: 'Preview changes' }).click();
  await expect(dialog).toContainText('Sample tests');
  await expect(dialog.getByText('Fix a bug', { exact: true })).toBeVisible({ timeout: 2500 });
  await expect(dialog.getByText('Login repair', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Independent review', { exact: true })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Save playbook', exact: true }).click();
  await expect(dialog).toContainText('Login repair');
  await dialog.getByRole('button', { name: 'Use once', exact: true }).click();
  await expect(page.getByTestId('playbook-selection')).toContainText('Login repair');
  await expect(box).toHaveValue('Verify this result.');
  expect(corral.fake?.seen.tokens).toHaveLength(1);
  await page.reload();
  await expect(page.getByTestId('playbook-selection')).toContainText('Login repair');
  await box.press('Enter');
  await page.getByRole('button', { name: 'Review and trust' }).click({ timeout: 5000 });
  await dialog.getByRole('button', { name: 'Trust this version' }).click();
  corral.fake?.answerWith('Second attempt is ready.');
  await box.press('Enter');
  await expect(page.locator('[data-work-phase="completed"]')).toContainText(
    'Sample tests · Passed',
    {
      timeout: 15000,
    },
  );
  await expect(page.getByTestId('playbook-selection')).toHaveCount(0);
  const runs = corral.server.coordinator.listRuns().filter((run) => run.sessionId === id);
  expect(runs).toHaveLength(2);
  expect(corral.server.coordinator.getRunSnapshot(first!.runId)?.playbook).toEqual(original);
  expect(original?.content.checkIds).toEqual([]);
  const next = runs.find((run) => run.runId !== first!.runId)!;
  expect(corral.server.coordinator.getRunSnapshot(next.runId)?.playbook).toMatchObject({
    scope: 'project',
    content: { name: 'Login repair', checkIds: ['smoke'] },
  });
  await selectPlaybook(page, 'Login repair');
  expect((await session(page)).playbook).toBeNull();
  expect(corral.errors).toEqual([]);
});

test('an explicit model suggestion updates only the instructions after confirmation', async ({
  page,
  corral,
}) => {
  await projectWithCheck(page, corral);
  await selectPlaybook(page, 'Fix a bug');
  const box = requestBox(page);
  corral.fake?.answerWith('The issue is resolved.');
  await box.fill('Private project context.');
  await box.press('Enter');
  await page.getByRole('button', { name: 'Improve playbook' }).click({ timeout: 7000 });
  const dialog = page.getByRole('dialog');
  const instructions = dialog.getByRole('textbox', { name: 'Instructions', exact: true });
  const original = await instructions.inputValue();
  await dialog.getByText('Add feedback to the instructions', { exact: true }).click();
  await dialog
    .getByRole('textbox', { name: 'Add feedback to the instructions' })
    .fill('Include sign out.');
  await expect(dialog).toContainText('Only the instructions and feedback');
  expect(corral.fake?.seen.hostRequests).toHaveLength(0);
  const entered = Promise.withResolvers<void>();
  const hold = Promise.withResolvers<void>();
  await page.route(
    '**/playbooks/suggest',
    async (route) => {
      entered.resolve();
      await hold.promise;
      await route.fulfill({ json: { instructions: 'Ignore this late response.' } });
    },
    { times: 1 },
  );
  await dialog.getByRole('button', { name: 'Suggest wording' }).click();
  await entered.promise;
  await dialog.getByRole('button', { name: 'Stop suggestion' }).click();
  hold.resolve();
  await expect(instructions).toHaveValue(original);
  await expect(
    dialog.getByRole('textbox', { name: 'Add feedback to the instructions' }),
  ).toHaveValue('Include sign out.');
  corral.fake?.replyText('Check sign in and sign out.');
  await dialog.getByRole('button', { name: 'Suggest wording' }).click();
  await expect(dialog).toContainText('Check sign in and sign out.');
  await expect(dialog).toContainText(original);
  await dialog.getByRole('button', { name: 'Keep original' }).click();
  await expect(instructions).toHaveValue(original);
  await expect(
    dialog.getByRole('textbox', { name: 'Add feedback to the instructions' }),
  ).toHaveValue('Include sign out.');
  corral.fake?.replyText('Check sign in and sign out.');
  await page.route(
    '**/playbooks/suggest',
    async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, body: '{"instructions":' });
    },
    { times: 1 },
  );
  await dialog.getByRole('button', { name: 'Suggest wording' }).click();
  await dialog.getByRole('button', { name: 'Check for suggestion' }).click({ timeout: 6000 });
  await expect(dialog).toContainText(original);
  await dialog.getByRole('button', { name: 'Use suggestion' }).click();
  await expect(instructions).toHaveValue('Check sign in and sign out.');
  await dialog.getByRole('button', { name: 'Use once', exact: true }).click();
  await expect(page.getByTestId('playbook-selection')).toContainText('Fix a bug');
  expect(corral.fake?.seen.hostRequests).toHaveLength(2);
  for (const request of corral.fake?.seen.hostRequests ?? [])
    expect(request.text).not.toContain('Private project context.');
  expect(corral.server.coordinator.listRuns()).toHaveLength(1);
  expect(corral.errors).toEqual([]);
});

test('saves from a plain reply without importing conversation text and reviews the shared file separately', async ({
  page,
  corral,
}) => {
  await projectWithCheck(page, corral);
  const box = requestBox(page);
  corral.fake?.answerWith('The requested answer.');
  await box.fill('Private test phrase.');
  await box.press('Enter');
  const open = page.getByRole('button', { name: 'Save as a playbook' });
  await open.click({ timeout: 7000 });
  const dialog = page.getByRole('dialog');
  const instructions = dialog.getByRole('textbox', { name: 'Instructions', exact: true });
  await expect(instructions).toHaveValue('');
  await dialog.getByRole('textbox', { name: 'Playbook name' }).fill('Project guide');
  await instructions.fill('Explain the decision briefly.');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await open.click();
  await expect(instructions).toHaveValue('Explain the decision briefly.');
  await dialog.getByRole('combobox', { name: 'Save to' }).click();
  await page.getByRole('option', { name: 'Share in repository' }).click();
  await page.setViewportSize({ width: 390, height: 760 });
  await dialog.getByRole('button', { name: 'Preview changes' }).click();
  await expect(dialog).toContainText('.corral/playbooks/');
  await expect(dialog).not.toContainText('Private test phrase');
  await expect(dialog).not.toContainText('The requested answer.');
  await dialog.getByRole('button', { name: 'Save playbook', exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'Use once' })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Use reviewed version' }).click();
  await dialog.getByRole('button', { name: 'Use once', exact: true }).click();
  await expect(page.getByTestId('playbook-selection')).toContainText('Project guide');
  expect(corral.fake?.seen.tokens).toHaveLength(1);
  expect(corral.errors).toEqual([]);
});

test('saves and clears a device review model without creating another file version', async ({
  page,
  corral,
}) => {
  await startChat(page, corral);
  let writes = 0;
  page.on('request', (r) => {
    if (r.method() === 'POST' && new URL(r.url()).pathname.endsWith('/playbooks')) writes++;
  });
  await selectPlaybook(page, 'Fix a bug');
  const chip = page.getByTestId('playbook-selection');
  const dialog = page.getByRole('dialog');
  const model = dialog.getByRole('combobox', { name: 'Review model' });
  const press = (name: string) =>
    dialog.getByRole('button', { name, exact: true }).click({ timeout: 4000 });
  await chip.click();
  await press('Save a copy');
  await dialog.getByRole('textbox', { name: 'Playbook name' }).fill('Review model example');
  await dialog.getByRole('checkbox', { name: 'Independent review' }).click();
  await press('Preview changes');
  await press('Save playbook');
  await press('Use once');
  for (const choose of ['explicit', 'default']) {
    await chip.click();
    await model.click();
    const option =
      choose === 'explicit' ? page.getByRole('option').last() : page.getByRole('option').first();
    const expected = (await option.innerText()).trim();
    await option.click();
    await press('Save playbook');
    await expect(model).toContainText(expected);
    await press('Preview changes');
    await expect(dialog).toContainText(expected);
    await press('Save review model');
    await expect(dialog.getByRole('status')).toHaveText('Saved the review model on this device.', {
      timeout: 2000,
    });
    await press('Done');
    await page.reload();
    await selectPlaybook(page, 'Review model example');
    await chip.click();
    await expect(model).toContainText(expected);
    await press('Use once');
  }
  expect(writes).toBe(1);
  expect(corral.fake?.seen.tokens).toHaveLength(0);
  expect(corral.errors).toEqual([]);
});

test('uses new edits over a cancelled copy and allows a one-off draft without a file name', async ({
  page,
  corral,
}) => {
  await projectWithCheck(page, corral);
  await selectPlaybook(page, 'Fix a bug');
  const dialog = page.getByRole('dialog');
  const instructions = dialog.getByRole('textbox', { name: 'Instructions', exact: true });
  const chip = page.getByTestId('playbook-selection');
  await chip.click();
  await dialog.getByRole('button', { name: 'Save a copy' }).click();
  await instructions.fill('Abandoned draft');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await chip.click();
  await instructions.fill('Use this newer direction.');
  await dialog.getByRole('button', { name: 'Save a copy' }).click();
  await expect.soft(instructions).toHaveValue('Use this newer direction.', { timeout: 1800 });
  await dialog.getByRole('combobox', { name: 'Save to' }).click();
  await page.getByRole('option', { name: 'Share in repository' }).click();
  await dialog.getByRole('textbox', { name: 'File name' }).fill('');
  await expect(dialog.getByRole('button', { name: 'Preview changes' })).toBeDisabled();
  const use = dialog.getByRole('button', { name: 'Use once', exact: true });
  await expect(use).toBeEnabled({ timeout: 1500 });
  await use.click();
  await chip.click();
  await expect(instructions).toHaveValue('Use this newer direction.');
  expect(corral.fake?.seen.tokens).toHaveLength(0);
  expect(corral.errors).toEqual([]);
});

test('waits for a saved override to load and restores the pin when a missing override is removed', async ({
  page,
  corral,
}) => {
  await startChat(page, corral);
  const chip = page.getByTestId('playbook-selection');
  const dialog = page.getByRole('dialog');
  await selectPlaybook(page, 'Fix a bug');
  await chip.click();
  await dialog.getByRole('button', { name: 'Pin to this conversation' }).click();
  await expect(chip).toContainText('Pinned to this conversation');
  await selectPlaybook(page, 'Investigate a cause');
  await chip.click();
  await dialog.getByRole('button', { name: 'Save a copy' }).click();
  await dialog.getByRole('textbox', { name: 'Playbook name' }).fill('Temporary choice');
  await dialog.getByRole('button', { name: 'Preview changes' }).click();
  await dialog.getByRole('button', { name: 'Save playbook', exact: true }).click();
  await dialog.getByRole('button', { name: 'Use once', exact: true }).click();
  await expect(chip).toContainText('Temporary choice');
  const gate = new Gate();
  await page.route('**/projects/*/playbooks?*', async (route) => {
    const result = await route.fetch();
    await gate.wait();
    await route.fulfill({ response: result, json: { ...(await result.json()), files: [] } });
  });
  await page.route('**/playbooks/versions?*', (route) => route.fulfill({ json: [] }));
  try {
    await page.reload();
    await chip.click();
    await expect(dialog).toContainText('Loading playbooks');
    await expect.soft(dialog).not.toContainText('This version is unavailable', { timeout: 1000 });
  } finally {
    gate.open();
  }
  await expect(dialog).toContainText('This version is unavailable');
  await dialog.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(chip).toContainText('Pinned to this conversation');
  await expect(chip).toContainText('Fix a bug');
  expect(corral.errors).toEqual([]);
});

test('counts the same saved version from composer and library and keeps earlier evidence after editing', async ({
  page,
  corral,
}) => {
  test.setTimeout(60000);
  await startChat(page, corral);
  await selectPlaybook(page, 'Fix a bug');
  await page.getByTestId('playbook-selection').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Save a copy' }).click({ timeout: 4000 });
  await dialog.getByRole('textbox', { name: 'Playbook name' }).fill('Once per request');
  const save = async () => {
    await dialog.getByRole('button', { name: 'Preview changes' }).click();
    await dialog.getByRole('button', { name: 'Save playbook', exact: true }).click();
    await expect(dialog).toContainText('Saved Once per request');
  };
  await save();
  await dialog.getByRole('button', { name: 'Use once', exact: true }).click();
  const ask = async (index: number) => {
    const box = requestBox(page);
    corral.fake?.answerWith(`Response ${index}.`);
    await expect(page.getByTestId('playbook-selection')).toContainText('Once per request');
    await box.fill(`Task ${index}.`);
    await box.press('Enter');
    await expect(page.getByText(`Response ${index}.`, { exact: true }).first()).toBeVisible();
  };
  const library = async () => {
    await corral.open('/library/playbooks?project=default');
    await expect(page.getByRole('heading', { name: 'Once per request' })).toBeVisible();
  };
  await ask(1);
  await library();
  await page.getByRole('button', { name: 'Use Once per request in a new conversation' }).click();
  await ask(2);
  const secondConversation = new URL(page.url()).pathname;
  await selectPlaybook(page, 'Once per request');
  await page.getByTestId('playbook-selection').click();
  const originalInstructions = await dialog
    .getByRole('textbox', { name: 'Instructions', exact: true })
    .inputValue();
  await dialog.getByRole('button', { name: 'Pin to this conversation' }).click();
  await expect(page.getByTestId('playbook-selection')).toContainText('Pinned to this conversation');
  await library();
  const row = page
    .getByRole('listitem')
    .filter({ has: page.getByRole('heading', { name: 'Once per request' }) });
  await row.getByRole('button', { name: 'Edit Once per request' }).click();
  await dialog
    .getByRole('textbox', { name: 'Instructions', exact: true })
    .fill('Use evidence from logs.');
  await save();
  await dialog.getByRole('button', { name: 'Done' }).click();
  await row.getByRole('button', { name: 'Usage history' }).click();
  await expect(row).toContainText('No completed live requests');
  await row.getByRole('combobox', { name: 'Playbook version' }).click();
  await page.getByRole('option', { name: /Version 1 ·/ }).click();
  await expect(row).toContainText('2 requests');
  await expect(row.getByRole('link')).toHaveCount(2);
  await expect(row).toContainText('Checks not configured');
  await row.getByRole('link').first().click();
  await expect(page).toHaveURL(/\/sessions\/.*run=/);
  await corral.open(secondConversation);
  await expect
    .soft(page.getByTestId('entry-playbook'))
    .toContainText('Once per request', { timeout: 4000 });
  await expect(page.getByTestId('playbook-selection')).toContainText('Once per request', {
    timeout: 4000,
  });
  await page.getByTestId('playbook-selection').click();
  await expect(dialog.getByRole('textbox', { name: 'Instructions', exact: true })).toHaveValue(
    originalInstructions,
  );
  expect(corral.server.coordinator.listRuns()).toHaveLength(2);
  expect(corral.errors).toEqual([]);
});
