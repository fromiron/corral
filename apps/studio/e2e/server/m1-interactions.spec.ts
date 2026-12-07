import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fauxAssistantMessage, fauxToolCall } from '@corral/server/testing';
import { collaborationCorral } from '@corral/testkit';
import type { Page } from '@playwright/test';
import {
  activityBar,
  newConversation,
  openActivity,
  openTextSearch,
  requestBox,
} from '../workbench.ts';
import { expect, test } from './harness.ts';

test.use({ live: true, codexLogin: true, reasoningApi: true, imageInput: true });

async function api<T>(page: Page, path: string, method = 'GET', body?: unknown): Promise<T> {
  return page.evaluate(
    async ({ path, method, body }) => {
      const { csrfToken } = await (await fetch('/api/v1/session')).json();
      const response = await fetch(`/api/v1${path}`, {
        method,
        headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      if (!response.ok)
        throw new Error(`Fixture request failed: ${method} ${path} ${response.status}`);
      return response.json();
    },
    { path, method, body },
  );
}

test('linked delegation restores the parent and points to the one answer card with private files', async ({
  page,
  corral,
}) => {
  await corral.open('/');
  const source = join(corral.workspace, 'source');
  execFileSync('git', ['init', '-q', source]);
  writeFileSync(join(source, 'note.txt'), 'starting files');
  execFileSync('git', ['-C', source, 'add', 'note.txt']);
  execFileSync('git', [
    '-C',
    source,
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@e',
    'commit',
    '-qm',
    'source',
  ]);
  await api(page, '/projects/default/workspace', 'PUT', { path: source });
  await api(page, '/projects/default/workspace', 'PATCH', { trusted: true });
  const {
    session: { sessionId },
  } = await api<{ session: { sessionId: string } }>(page, '/sessions', 'POST', {
    projectId: 'default',
    title: 'Parent work',
  });
  await api(page, `/sessions/${sessionId}/worktree`, 'POST', {});
  let messageId: string | undefined;
  let searchedMessageId: string | undefined;
  for (let index = 0; index < 10; index++) {
    const result = await api<{ session: { entries: { entryId: string }[] } }>(
      page,
      `/sessions/${sessionId}/entries`,
      'POST',
      {
        intent: 'next',
        text: `Earlier request ${index}`,
        state: 'refused',
      },
    );
    if (index === 2) messageId = result.session.entries.at(-1)?.entryId;
    if (index === 7) searchedMessageId = result.session.entries.at(-1)?.entryId;
  }
  if (!messageId || !searchedMessageId) throw new Error('fixture messages were not recorded');
  const { runId } = corral.server.coordinator.startRun({
    schemaVersion: '0.1',
    commandId: 'delegation_round_trip',
    sessionId,
    mode: 'mock',
    definition: collaborationCorral(),
  });
  if (!runId) throw new Error('fixture run did not start');
  await api(page, `/sessions/${sessionId}/entries`, 'POST', {
    intent: 'next',
    text: 'Record the delegated work.',
    state: 'started',
    runId,
  });
  await expect
    .poll(() => corral.server.coordinator.getSnapshot(runId).projection.status)
    .toBe('succeeded');
  const parentAddress = `/sessions/${sessionId}?message=${messageId}`;
  await corral.open(parentAddress);
  await expect(page.locator(`[data-chat-item="${messageId}"]`)).toBeFocused();
  await requestBox(page).fill('Parent still has a draft');
  const row = page.locator('[data-chat-part^="delegation:"]').first();
  const rowOffset = () =>
    row.evaluate(
      (element) =>
        element.getBoundingClientRect().top -
        (element.closest('[data-testid="chat-timeline"]')?.getBoundingClientRect().top ?? 0),
    );
  const create = row.getByRole('button', {
    name: 'Open a separate sub-session for this delegation',
  });
  await create.scrollIntoViewIfNeeded();
  await create.focus();
  await expect(create).toBeFocused();
  const before = await rowOffset();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/sessions\/session_sub_/);
  const back = page.getByRole('link', { name: 'Back to parent delegation' });
  await expect(back).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL((url) => url.searchParams.get('message') === messageId);
  await expect(requestBox(page)).toHaveValue('Parent still has a draft');
  await expect(row.locator('[data-delegation-focus]')).toBeFocused();
  expect(Math.abs((await rowOffset()) - before)).toBeLessThanOrEqual(2);
  const linked = row.getByRole('link', { name: /^Open separate sub-session/ });
  await linked.scrollIntoViewIfNeeded();
  await linked.focus();
  const beforeLink = await rowOffset();
  await page.keyboard.press('Enter');
  await back.click();
  await expect(requestBox(page)).toHaveValue('Parent still has a draft');
  await expect(row.locator('[data-delegation-focus]')).toBeFocused();
  expect(Math.abs((await rowOffset()) - beforeLink)).toBeLessThanOrEqual(2);

  await linked.click();
  await expect(back).toBeVisible();
  const search = await openTextSearch(page);
  await search.getByRole('textbox').fill('Earlier request 7');
  await search.getByRole('switch', { name: 'Include private messages and results' }).click();
  await search.getByRole('link', { name: /Earlier request 7/ }).click();
  await expect(page).toHaveURL((url) => url.searchParams.get('message') === searchedMessageId);
  await expect(page.locator(`[data-chat-item="${searchedMessageId}"]`)).toBeFocused();
  await expect(requestBox(page)).toHaveValue('Parent still has a draft');

  const privateText = 'Private contents from /tmp/notes.txt';
  let delivered = false;
  corral.fake?.setResponses([
    fauxAssistantMessage(
      [
        fauxToolCall('ask_user', {
          key: 'details',
          questions: [{ id: 'details', kind: 'text', prompt: 'Can you attach the evidence?' }],
        }),
      ],
      { stopReason: 'toolUse' },
    ),
    (context) => {
      delivered = context.messages.some(
        (message) =>
          message.role === 'toolResult' &&
          message.content.some((part) => part.type === 'image' && part.mimeType === 'image/png') &&
          message.content.some((part) => part.type === 'text' && part.text.includes(privateText)),
      );
      return fauxAssistantMessage('I received the evidence.');
    },
  ]);
  await row.getByRole('link', { name: /^Open separate sub-session/ }).click();
  await requestBox(page).fill('Ask me for the evidence.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const question = page.locator('[data-pending-tray] [data-question]');
  await expect(question).toHaveCount(1);
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    question.getByRole('button', { name: 'Attach files', exact: true }).click(),
  ]);
  await chooser.setFiles([
    { name: 'evidence.txt', mimeType: 'text/plain', buffer: Buffer.from(privateText) },
    {
      name: 'screenshot.png',
      mimeType: 'image/png',
      buffer: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4AWP4z8DwHwAFAAH/e+m+7wAAAABJRU5ErkJggg==',
        'base64',
      ),
    },
  ]);
  await expect(question.getByRole('button', { name: 'Remove screenshot.png' })).toBeVisible();
  const childRun = corral.server.coordinator.listRuns().find((run) => run.runId !== runId);
  if (!childRun) throw new Error('fixture child run was not started');
  const setPaused = (type: 'pause' | 'resume') =>
    api(page, `/runs/${childRun.runId}/commands`, 'POST', {
      schemaVersion: '0.1',
      runId: childRun.runId,
      commandId: `child_${type}`,
      type,
      payload: { scope: 'run' },
    });
  await setPaused('pause');
  await expect
    .poll(() => corral.server.coordinator.getSnapshot(childRun.runId).projection.status)
    .toBe('paused');
  expect(await api(page, '/runs')).toContainEqual(
    expect.objectContaining({
      runId: childRun.runId,
      status: 'paused',
      hasPendingInteractions: true,
    }),
  );
  await expect(question.getByRole('button', { name: 'Send answer' })).toBeEnabled();
  await page.goBack();
  await expect(requestBox(page)).toHaveValue('Parent still has a draft');
  await expect(row.locator('[data-delegation-focus]')).toBeFocused();
  await expect(question).toHaveCount(0);
  await row.getByRole('link', { name: /^Needs response in sub-session/ }).click();
  await expect(question).toHaveCount(1);
  await expect(question.getByRole('button', { name: 'Remove evidence.txt' })).toBeVisible();
  await expect(question.getByRole('button', { name: 'Remove screenshot.png' })).toBeVisible();
  await expect(page.locator(`[data-run-response="${childRun.runId}"]`)).toBeFocused();
  await question.getByRole('button', { name: 'Send answer' }).click();
  await expect(question).toHaveCount(0);
  await setPaused('resume');
  await expect(page.getByTestId('chat-result')).toContainText('I received the evidence.');
  expect(delivered).toBe(true);
  const archive = JSON.stringify(await api(page, `/runs/${childRun.runId}/export`));
  expect(archive).not.toContain('evidence.txt');
  expect(archive).not.toContain(privateText);
  expect(archive).not.toContain('iVBORw0');
});

for (const { scenario, committed, startupModesFailure } of [
  { scenario: 'after the answer reaches the host', committed: true, startupModesFailure: false },
  { scenario: 'after the answer misses the host', committed: false, startupModesFailure: false },
  {
    scenario: 'after the startup run-modes read fails',
    committed: false,
    startupModesFailure: true,
  },
]) {
  test(`Studio recovers the original attachment answer on reload ${scenario}`, async ({
    page,
    corral,
  }) => {
    corral.fake?.setResponses([
      fauxAssistantMessage(
        [
          fauxToolCall('ask_user', {
            key: 'receipt',
            questions: [{ id: 'source', kind: 'text', prompt: 'Can you attach the source?' }],
          }),
        ],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage('I received the source.'),
    ]);
    let modeReads = 0;
    if (startupModesFailure)
      await page.route('**/api/v1/run-modes', async (route) => {
        if (route.request().method() === 'GET' && ++modeReads === 1)
          return route.fulfill({ status: 503, json: { error: { code: 'INTERNAL' } } });
        return route.continue();
      });
    await corral.open('/');
    if (startupModesFailure) expect(modeReads).toBe(1);
    await newConversation(page);
    await requestBox(page).fill('Ask me for the source.');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    const question = page.locator('[data-pending-tray] [data-question]');
    await expect(question).toHaveCount(1);
    const runId = corral.server.coordinator.listRuns()[0]?.runId;
    if (!runId) throw new Error('fixture Run was not started');
    const { workspaceId } = await api<{ workspaceId: string }>(page, '/run-modes');
    const journalKey = `corral:run-recovery:v1:${encodeURIComponent(workspaceId)}:${runId}:commands`;
    const text = 'Private text in the question attachment.';
    const png =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4AWP4z8DwHwAFAAH/e+m+7wAAAABJRU5ErkJggg==';
    const attach = async () => {
      const [chooser] = await Promise.all([
        page.waitForEvent('filechooser'),
        question.getByRole('button', { name: 'Attach files', exact: true }).click(),
      ]);
      await chooser.setFiles([
        { name: 'source.txt', mimeType: 'text/plain', buffer: Buffer.from(text) },
        { name: 'source.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') },
      ]);
      await expect(question.getByRole('button', { name: 'Remove source.png' })).toBeVisible();
    };
    const commandsUrl = `/api/v1/runs/${runId}/commands`;
    const posted: string[] = [];
    await page.route(`**${commandsUrl}`, async (route) => {
      const request = route.request().postDataJSON();
      if (request?.type !== 'answer_user') return route.continue();
      posted.push(request.commandId);
      if (posted.length > 1) return route.continue();
      if (committed) {
        const response = await route.fetch();
        expect((await response.json()).status).toBe('applied');
      }
      await route.abort();
    });
    await attach();
    const lost = page.waitForEvent('requestfailed', {
      predicate: (request) => request.method() === 'POST' && request.url().endsWith(commandsUrl),
    });
    await question.getByRole('button', { name: 'Send answer' }).click();
    await lost;
    expect(posted).toHaveLength(1);
    const commandId = posted[0];
    const stored = await page.evaluate(() => ({ ...localStorage, ...sessionStorage }));
    expect(JSON.parse(stored[journalKey] ?? '[]')).toEqual([
      { runId, commandId, digest: expect.stringMatching(/^[a-f0-9]{64}$/) },
    ]);
    expect(JSON.stringify(stored)).not.toContain(text);
    expect(JSON.stringify(stored)).not.toContain('iVBORw0');
    if (committed)
      await expect
        .poll(() => corral.server.coordinator.getSnapshot(runId).projection.status)
        .toBe('succeeded');
    const lookup = page.waitForResponse(
      (response) =>
        response.request().method() === 'GET' &&
        response.url().endsWith(`${commandsUrl}/${commandId}`),
    );
    const modesReload = startupModesFailure
      ? page.waitForResponse(
          (response) =>
            response.request().method() === 'GET' && response.url().endsWith('/api/v1/run-modes'),
        )
      : undefined;
    await page.reload();
    if (modesReload) expect((await modesReload).ok()).toBe(true);
    expect((await lookup).status()).toBe(committed ? 200 : 404);
    if (!committed) {
      await attach();
      await question.getByRole('button', { name: 'Send answer' }).click();
    }
    await expect(page.getByTestId('chat-result')).toContainText('I received the source.');
    expect(posted).toEqual(committed ? [commandId] : [commandId, commandId]);
    await expect
      .poll(() => page.evaluate((key) => sessionStorage.getItem(key) ?? '[]', journalKey))
      .toBe('[]');
  });
}

test('the composer starts the same draft on two models and opens the existing comparison', async ({
  page,
  corral,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  corral.fake?.setResponses([
    fauxAssistantMessage('First comparison result.'),
    fauxAssistantMessage('Second comparison result.'),
  ]);
  await corral.open('/');
  await newConversation(page);
  const prompt = 'Compare the same concise draft.';
  await requestBox(page).fill(prompt);
  await page.getByRole('button', { name: 'Compare two models' }).click();
  const dialog = page.getByRole('dialog', { name: 'Compare two models' });
  await dialog.getByRole('button', { name: 'Start both runs' }).click();
  await dialog.getByRole('link', { name: 'Open comparison' }).click();
  await expect(page).toHaveURL(/\/compare\?a=run_[^&]+&b=run_/);
  await expect(page.getByRole('heading', { name: 'Compare runs', exact: true })).toBeVisible();
  await expect(page.getByRole('main').getByText(prompt, { exact: true })).toHaveCount(1);
  const ids = new URL(page.url()).searchParams;
  const models = ['a', 'b'].map(
    (key) =>
      corral.server.coordinator.getRunSnapshot(ids.get(key) ?? '')?.definition.roles[0]
        ?.modelProfile,
  );
  expect(new Set(models)).toEqual(new Set(['model-a', 'model-b']));
});

test('reloading after a lost compare response recovers both original starts', async ({
  page,
  corral,
}) => {
  corral.fake?.setResponses(Array.from({ length: 4 }, () => fauxAssistantMessage('Compared.')));
  await corral.open('/');
  await newConversation(page);
  const prompt = 'Keep the comparison originally started for this draft.';
  await requestBox(page).fill(prompt);
  const requests: string[] = [];
  await page.route('**/compare-launch', async (route) => {
    requests.push(route.request().postDataJSON().commandId);
    if (requests.length === 1) {
      const started = await route.fetch();
      expect(started.status()).toBe(201);
      await route.abort();
    } else {
      await route.continue();
    }
  });
  const launch = async () => {
    await page.getByRole('button', { name: 'Compare two models' }).click();
    const dialog = page.getByRole('dialog', { name: 'Compare two models' });
    await dialog.getByRole('button', { name: 'Start both runs' }).click();
    return dialog;
  };
  const first = await launch();
  await expect(first.getByRole('alert')).toContainText('Corral could not connect');
  const original = corral.server.coordinator
    .listRuns()
    .map((run) => run.runId)
    .sort();
  expect(original).toHaveLength(2);
  await page.reload();
  await expect(requestBox(page)).toHaveValue(prompt);
  const recovered = await launch();
  await recovered.getByRole('link', { name: 'Open comparison' }).click();
  expect(requests).toEqual([requests[0], requests[0]]);
  expect(
    corral.server.coordinator
      .listRuns()
      .map((run) => run.runId)
      .sort(),
  ).toEqual(original);
  const params = new URL(page.url()).searchParams;
  expect([params.get('a'), params.get('b')].sort()).toEqual(original);
});

test('attachments survive settings; the owned plan and question lead to one completed request', async ({
  page,
  corral,
}) => {
  const source = 'Private text attachment 한국어';
  const current = () => {
    const run = corral.server.coordinator.listRuns()[0];
    if (!run) throw new Error('missing fixture run');
    return { runId: run.runId, ...corral.server.coordinator.getSnapshot(run.runId) };
  };
  // the session's conversation lead plans, asks, then replies; no auto choice is sent.
  corral.fake?.setResponses([
    (context) => {
      expect(JSON.stringify(context.messages)).toContain(source);
      expect(
        context.messages.some(
          (message) =>
            Array.isArray(message.content) &&
            message.content.some((part) => part.type === 'image' && part.mimeType === 'image/png'),
        ),
      ).toBe(true);
      return fauxAssistantMessage(
        [
          fauxToolCall('update_plan', {
            scope: 'execution',
            expectedRevision: 0,
            criteriaVersionId: current().projection.currentCriteriaVersionId,
            items: [{ id: 'answer', title: 'Read attachment and answer', status: 'in_progress' }],
          }),
        ],
        { stopReason: 'toolUse' },
      );
    },
    fauxAssistantMessage(
      [
        fauxToolCall('ask_user', {
          key: 'format',
          questions: [{ id: 'format', kind: 'text', prompt: 'Which format should I use?' }],
        }),
      ],
      { stopReason: 'toolUse' },
    ),
    (context) => {
      expect(JSON.stringify(context.messages)).toContain('A table');
      return fauxAssistantMessage(
        [
          fauxToolCall('update_plan', {
            scope: 'execution',
            expectedRevision: 1,
            criteriaVersionId: current().projection.currentCriteriaVersionId,
            items: [{ id: 'answer', title: 'Read attachment and answer', status: 'completed' }],
          }),
        ],
        { stopReason: 'toolUse' },
      );
    },
    fauxAssistantMessage('Attachment verified. The answer is a table.'),
  ]);
  await corral.open('/');
  await newConversation(page);
  await expect(page).toHaveURL(/\/sessions\/session_/);
  const model = page.getByRole('button', { name: /^Model(: .+)?$/ });
  await model.click();
  const settings = page.getByRole('dialog', { name: 'Model settings', exact: true });
  const policy = settings.getByRole('combobox', { name: 'Reasoning effort', exact: true });
  await policy.click();
  await page.getByRole('option', { name: 'Low', exact: true }).click();
  await expect(policy).toHaveAttribute('aria-expanded', 'false');
  await expect(settings.getByRole('tab', { name: 'Low', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(model).toHaveAttribute('aria-description', /Low/);
  await page.keyboard.press('Escape');
  await expect(model).toBeFocused();
  await requestBox(page).fill('Read the attachment and use my chosen format');
  await page
    .getByLabel('Attach files', { exact: true })
    .setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from(source) });
  await expect(page.getByRole('button', { name: 'Remove notes.txt' })).toBeVisible();
  await page.getByLabel('Attach images', { exact: true }).setInputFiles({
    name: 'pixel.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4AWP4z8DwHwAFAAH/e+m+7wAAAABJRU5ErkJggg==',
      'base64',
    ),
  });
  await expect(page.getByRole('button', { name: 'Remove image pixel.png' })).toBeVisible();
  const url = page.url();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(page).toHaveURL(/settings=general/);
  await page.getByRole('button', { name: 'Close settings', exact: true }).click();
  await expect(page).toHaveURL(url);
  await expect(requestBox(page)).toHaveValue('Read the attachment and use my chosen format');
  await expect(page.getByRole('button', { name: 'Remove notes.txt' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Remove image pixel.png' })).toBeVisible();
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  // The question comes to the conversation's needed-now tray, in view: the bar does not repeat it.
  const question = page.locator('[data-pending-tray]').getByRole('form', {
    name: 'Waiting for you',
  });
  await expect(question).toBeVisible();
  await expect(activityBar(page)).not.toHaveAttribute('data-line', 'waiting');
  // The plan is one part of the activity bar's line; the person opens the bar to read its steps.
  await expect(activityBar(page).getByTestId('activity-step')).toContainText(
    'Read attachment and answer',
  );
  await openActivity(page);
  const planItem = page.getByTestId('composer-work-plan').locator('[data-plan-item="answer"]');
  await expect(planItem).toBeVisible();
  await expect(planItem).toContainText('Read attachment and answer');
  // Product gap: the composer's Todo rows are not AgentSteering plan rows (chat-widgets-contract
  // §4.1), so the step in progress has no aria-current. Soft, so the journey below still runs.
  await expect.soft(planItem).toHaveAttribute('aria-current', 'step');
  await expect(page.getByRole('form', { name: 'Waiting for you' })).toHaveCount(1);
  const answer = question.getByRole('textbox', { name: 'Your answer' });
  await answer.fill('A table');
  expect(
    await answer.evaluate(
      (element) =>
        !element.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Enter',
            isComposing: true,
            bubbles: true,
            cancelable: true,
          }),
        ),
    ),
  ).toBe(true);
  await expect(question).toBeVisible();
  await question.getByRole('button', { name: 'Send answer' }).click();
  await expect(page.getByTestId('chat-result')).toContainText('Attachment verified');
  await expect.poll(() => current().projection.status).toBe('succeeded');
  expect(corral.server.coordinator.listRuns()).toHaveLength(1);
  const calls = Object.keys(current().projection.modelCalls).length;
  await page.reload();
  await expect(page.getByTestId('chat-result')).toContainText('Attachment verified');
  await page.getByRole('list', { name: 'Attached text files' }).locator('summary').click();
  await expect(page.getByRole('list', { name: 'Attached text files' })).toContainText(source);
  await page.getByRole('list', { name: 'Attached images' }).locator('summary').click();
  await expect(page.getByRole('img', { name: 'pixel.png' })).toBeVisible();
  expect(
    await page
      .getByRole('img', { name: 'pixel.png' })
      .evaluate((element: HTMLImageElement) => element.naturalWidth),
  ).toBe(1);
  expect(Object.keys(current().projection.modelCalls)).toHaveLength(calls);
  await page.getByRole('button', { name: 'Run #1', exact: true }).click();
  // The run's status parts are rows of Run info's overview.
  await page
    .getByTestId('run-monitor')
    .getByRole('button', { name: 'Run info', exact: true })
    .click();
  for (const card of ['environment', 'context', 'connections', 'changes'])
    await expect(page.getByTestId(`status-${card}`)).toBeVisible();
  await page
    .getByTestId('status-context')
    .getByRole('button', { name: /^Context and cost/ })
    .click();
  await expect(page.getByTestId('status-context')).toContainText(/About [0-9,]+ message tokens/);
  await expect(page.getByTestId('status-context')).toContainText('Model context limit:');
  expect(corral.errors).toEqual([]);
});
