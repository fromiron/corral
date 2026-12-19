import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mock } from 'node:test';
import { fileURLToPath } from 'node:url';
import type {
  CompareLaunchRequest,
  CompareLaunchResult,
  RunEvidence,
  RunResultBundle,
} from '@corral/contracts';
import { ToolRefusal, type WorkSession } from '@corral/core';
import { fauxAssistantMessage, fauxToolCall } from '@corral/server/testing';
import type { Page } from '@playwright/test';
import {
  activityBar,
  newConversation,
  openPanelTab,
  openTextSearch,
  requestBox,
} from '../workbench.ts';
import { expect, type Harness, loadTools, test } from './harness.ts';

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

const delegated = test.extend({ investigations: true });

delegated('linked delegation restores focus and private files', async ({ page, corral }) => {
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
  const { runId } = await api<{ runId: string }>(page, '/runs', 'POST', {
    schemaVersion: '0.1',
    commandId: 'delegation_round_trip',
    sessionId,
    mode: 'mock',
    choice: { modelProfile: 'model-a' },
    brief: 'Record the delegated work.',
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
    loadTools('ask_user'),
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
  await expect(
    page
      .locator(`[data-run-response="${childRun.runId}"] [data-question]`)
      .getByRole('textbox', { name: 'Your answer', exact: true }),
  ).toBeFocused();
  await question.getByRole('button', { name: 'Send answer' }).click();
  await expect(question).toHaveCount(0);
  await setPaused('resume');
  await expect(page.getByTestId('chat-result')).toContainText('I received the evidence.');
  expect(delivered).toBe(true);
  const archive = JSON.stringify(await api(page, `/runs/${childRun.runId}/export`, 'POST', {}));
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
      loadTools('ask_user'),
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

async function startModelComparison(page: Page) {
  await page.getByRole('button', { name: 'Compare models', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Compare models', exact: true });
  await dialog.getByRole('button', { name: 'Start 2 runs', exact: true }).click();
  return dialog;
}

function comparisonRunIds(result: CompareLaunchResult, count = 2) {
  const ids = result.sides.flatMap((side) => (side.runId ? [side.runId] : []));
  expect(ids).toHaveLength(count);
  expect(new Set(ids).size).toBe(count);
  return ids;
}

const comparisonAddress = (groupId: string) => (url: URL) =>
  url.pathname === '/compare' &&
  url.searchParams.get('group') === groupId &&
  !url.searchParams.has('runs');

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
  const response = page.waitForResponse(
    (item) => item.request().method() === 'POST' && item.url().endsWith('/compare-launch'),
  );
  const dialog = await startModelComparison(page);
  const started = await response;
  expect(started.status()).toBe(201);
  const receipt: CompareLaunchResult = await started.json();
  const runIds = comparisonRunIds(receipt);
  await dialog.getByRole('link', { name: 'Open comparison', exact: true }).click();
  await expect(page).toHaveURL(comparisonAddress(receipt.groupId));
  await expect(page.getByRole('heading', { name: 'Compare runs', exact: true })).toBeVisible();
  await expect(page.getByRole('main').getByText(prompt, { exact: true })).toHaveCount(1);
  const models = runIds.map(
    (id) => corral.server.coordinator.getRunSnapshot(id)?.main.modelProfile,
  );
  expect(new Set(models)).toEqual(new Set(['model-a', 'model-b']));
  const attempts = page.getByRole('table', { name: '2 attempts' });
  await expect(attempts.getByRole('rowheader')).toHaveCount(2);
  await expect(attempts.getByRole('columnheader', { name: 'Tokens' })).toBeVisible();
  const table = page.getByRole('table', { name: 'Run figures' });
  await expect(table.getByRole('row', { name: /Model calls/ })).toBeVisible();
  const outputs = page.getByRole('region', { name: 'Outputs' });
  await expect(outputs).toContainText('First comparison result.');
  await expect(outputs).toContainText('Second comparison result.');
  await outputs.getByRole('button', { name: 'Show differences' }).click();
  await expect(outputs.locator('[data-diff="added"]').first()).toBeVisible();

  const cards = await attempts.boundingBox();
  if (!cards) throw new Error('Attempts are not visible');
  expect(cards.x + cards.width).toBeLessThanOrEqual(390);
  await expect(attempts.getByRole('rowheader')).toHaveCount(2);
  const bounds = await table.boundingBox();
  if (!bounds) throw new Error('Comparison table is not visible');
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
  const calls = table.getByRole('row', { name: /Model calls/ });
  await expect(calls.getByRole('cell').first()).toHaveCSS('text-align', 'right');
  await expect(calls.getByRole('cell').first()).toHaveCSS('font-variant-numeric', 'tabular-nums');
  await expect(page.getByRole('heading', { name: 'Compare runs', exact: true })).toHaveCount(1);

  const fullRunId = runIds[0];
  if (!fullRunId) throw new Error('Comparison run is missing');
  const identity = table
    .getByRole('columnheader')
    .filter({ has: page.getByRole('button') })
    .first();
  const disclosure = identity.getByRole('button');
  await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
  await disclosure.focus();
  await page.keyboard.press('Enter');
  await expect(disclosure).toHaveAttribute('aria-expanded', 'true');
  await expect(identity.locator('code')).toHaveText(fullRunId);
  await expect(identity.locator('code')).toBeVisible();
  const expandedBounds = await table.boundingBox();
  if (!expandedBounds) throw new Error('Expanded comparison table is not visible');
  expect(expandedBounds.x + expandedBounds.width).toBeLessThanOrEqual(390);
});

test('compares two Pi choices and a local ACP agent from the same starting tree', async ({
  page,
  corral,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  corral.fake?.setResponses([
    fauxAssistantMessage('Pi answer A.'),
    fauxAssistantMessage('Pi answer B.'),
  ]);
  const source = join(corral.workspace, 'mixed-comparison-source');
  execFileSync('git', ['init', '-q', '-b', 'main', source]);
  writeFileSync(join(source, 'note.txt'), 'The same starting file.\n');
  execFileSync('git', ['-C', source, 'add', 'note.txt']);
  execFileSync('git', [
    '-C',
    source,
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.test',
    'commit',
    '-qm',
    'Starting files',
  ]);
  const tree = execFileSync('git', ['-C', source, 'rev-parse', 'HEAD^{tree}'], {
    encoding: 'utf8',
  }).trim();
  await corral.open('/');
  await api(page, '/projects/default/workspace', 'PUT', { path: source });
  const agentName = 'Local ACP fixture';
  const { agentId } = await api<{ agentId: string }>(page, '/external-agents', 'POST', {
    preset: 'custom',
    name: agentName,
    command: [
      process.execPath,
      fileURLToPath(
        new URL('../../../../packages/adapter-acp/test/acp-fixture.mjs', import.meta.url),
      ),
    ],
  });
  await newConversation(page);
  const prompt = 'Compare these execution choices.\n@say ACP comparison answer.';
  await requestBox(page).fill(prompt);
  await page.getByRole('button', { name: 'Compare models', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Compare models', exact: true });
  await dialog.getByRole('button', { name: 'Add a model', exact: true }).click();
  await dialog.getByRole('button', { name: /^Model 3:/ }).click();
  await page.getByRole('option', { name: new RegExp(agentName) }).click();
  const response = page.waitForResponse(
    (item) => item.request().method() === 'POST' && item.url().endsWith('/compare-launch'),
  );
  await dialog.getByRole('button', { name: 'Start 3 runs', exact: true }).click();
  const started = await response;
  expect(started.status()).toBe(201);
  const result: CompareLaunchResult = await started.json();
  const ids = comparisonRunIds(result, 3);
  expect(result.sides.at(-1)?.externalAgent).toMatchObject({ agentId, name: agentName });
  await expect
    .poll(() => ids.map((runId) => corral.server.coordinator.getSnapshot(runId).projection.status))
    .toEqual(['succeeded', 'succeeded', 'succeeded']);
  const bundles = await Promise.all(
    result.sides.map(({ sessionId, runId }) =>
      api<RunResultBundle>(page, `/sessions/${sessionId}/runs/${runId}/result-bundle`),
    ),
  );
  for (const bundle of bundles)
    expect(bundle.changes).toMatchObject({ kind: 'snapshot', from: tree });
  const external = await api<RunEvidence>(page, `/runs/${ids.at(-1)}/evidence`);
  expect(external.levels.modelRequests.level).toBe('unobserved');
  await expect(dialog.getByRole('link', { name: 'Open comparison', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  const group = page.getByTestId('attempt-group');
  await expect(group.getByText('Model requests not observed', { exact: true })).toBeVisible();
  await group.getByRole('link', { name: 'Open comparison', exact: true }).click();
  await expect(page).toHaveURL(
    (url) =>
      url.pathname === '/compare' &&
      url.searchParams.has('group') &&
      url.searchParams.has('session'),
  );
  await expect(page.getByRole('heading', { name: 'Compare runs', exact: true })).toBeVisible();
  await expect(
    page.getByText(`Permissions · Auto · Start files ${tree.slice(0, 7)} · Inputs`, {
      exact: true,
    }),
  ).toBeVisible();
  const attempts = page.getByRole('table', { name: '3 attempts' });
  const externalRow = attempts.getByRole('row', { name: new RegExp(agentName) });
  await expect(externalRow.getByText('Model requests not observed', { exact: true })).toBeVisible();
  await attempts
    .getByRole('row', { name: /Test A/ })
    .getByRole('checkbox')
    .check();
  await externalRow.getByRole('checkbox').check();
  const figures = page.getByRole('table', { name: 'Run figures' });
  await expect(
    figures.getByRole('row', { name: /Model calls/ }).getByText('Model requests not observed', {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page
      .getByRole('region', { name: 'Outputs' })
      .getByText('ACP comparison answer.', { exact: true }),
  ).toBeVisible();
});

test('the launch dialog and original conversation open the same three attempts after a partial start', async ({
  page,
  corral,
}, info) => {
  await page.setViewportSize({ width: 1080, height: 880 });
  corral.fake!.setResponses([
    fauxAssistantMessage('Completed synthetic review.'),
    fauxAssistantMessage('Completed synthetic check.'),
  ]);
  await corral.open('/');
  await newConversation(page);
  await requestBox(page).fill('Review these three alternatives.');
  await page.getByRole('button', { name: 'Compare models', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Add a model' }).click();
  const refuse = mock.method(
    corral.server.coordinator,
    'startRun',
    () => {
      throw new ToolRefusal('CAPABILITY_DENIED', 'Workspace setup was refused.');
    },
    { times: 1 },
  );
  let receipt: CompareLaunchResult;
  try {
    const sent = page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().endsWith('/compare-launch'),
    );
    await dialog.getByRole('button', { name: 'Start 3 runs' }).click();
    receipt = await (await sent).json();
  } finally {
    refuse.mock.restore();
  }
  comparisonRunIds(receipt!, 2);
  await expect(dialog.getByText(/Workspace setup was refused/)).toBeVisible();
  const capture = info.outputPath('partial-start-dialog.png');
  await dialog.screenshot({ path: capture });
  await info.attach('partial-start-dialog', {
    path: capture,
    contentType: 'image/png',
  });
  const open = dialog.getByRole('link', { name: 'Open comparison', exact: true });
  await expect(open).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Retry 1 unstarted run' })).toBeVisible();
  await open.focus();
  await open.press('Enter');
  await expect(page).toHaveURL(comparisonAddress(receipt!.groupId));
  const path = new URL(page.url());
  const table = page.getByRole('table', { name: '3 attempts' });
  await expect(table.getByText('Workspace setup was refused.')).toBeVisible();
  const groupCapture = info.outputPath('partial-start-group.png');
  await table.screenshot({ path: groupCapture });
  await info.attach('partial-start-group', {
    path: groupCapture,
    contentType: 'image/png',
  });
  await page.getByRole('link', { name: 'Back to the starting conversation' }).click();
  const transcript = page.getByTestId('attempt-group');
  await expect(transcript).toHaveCount(1);
  await expect(transcript.getByText('Workspace setup was refused.')).toBeVisible();
  await transcript.getByRole('link', { name: 'Open comparison' }).click();
  await expect(page).toHaveURL(
    (u) =>
      u.pathname === path.pathname &&
      u.searchParams.get('group') === path.searchParams.get('group') &&
      u.searchParams.get('session') === path.searchParams.get('session'),
  );
  await page.reload();
  await expect(table.getByText('Workspace setup was refused.')).toBeVisible();
  expect(corral.server.coordinator.listRuns()).toHaveLength(2);
});

test('a saved comparison keeps the refused attempt and routes project actions by its runs', async ({
  page,
  corral,
}, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await corral.open('/projects');
  const createProject = async (name: string) =>
    (await api<{ project: { projectId: string } }>(page, '/projects', 'POST', { name })).project
      .projectId;
  const createSession = async (projectId: string, title: string) =>
    (await api<{ session: { sessionId: string } }>(page, '/sessions', 'POST', { projectId, title }))
      .session.sessionId;
  const a = await createProject('Inventory review');
  const b = await createProject('Release planning');
  const parent = await createSession(a, 'Review the inventory changes');
  const reason = 'Workspace setup was refused.';
  const refusal = mock.method(
    corral.server.coordinator,
    'startRun',
    () => {
      throw new ToolRefusal('CAPABILITY_DENIED', reason);
    },
    { times: 1 },
  );
  const launch = await api<CompareLaunchResult>(
    page,
    `/sessions/${parent}/compare-launch`,
    'POST',
    {
      commandId: 'inventory_comparison',
      prompt: 'Review the inventory changes.',
      choices: ['model-a', 'model-a', 'model-b'].map((modelProfile) => ({ modelProfile })),
      mode: 'mock',
    },
  );
  refusal.mock.restore();
  const ids = comparisonRunIds(launch);
  expect(launch.sides.filter((side) => !side.runId).map((side) => side.error?.message)).toEqual([
    reason,
  ]);
  for (const id of ids)
    await expect
      .poll(() => corral.server.coordinator.getSnapshot(id).projection.status)
      .toBe('succeeded');

  await corral.open(`/sessions/${parent}`);
  const group = page.getByTestId('attempt-group');
  await expect(group.getByText(reason)).toBeVisible();
  await group.getByRole('link', { name: 'Open comparison' }).click();
  const pageMain = page.getByRole('main');
  const table = pageMain.getByRole('table', { name: /attempts/ }).first();
  await expect(table.getByRole('rowheader').first()).toBeVisible();
  await info.attach('attempt table', { body: await table.screenshot(), contentType: 'image/png' });
  await expect(table.getByRole('rowheader')).toHaveCount(3);
  const denied = table.getByRole('row').filter({ hasText: reason });
  await expect(denied).toContainText('No file diff');
  await expect(denied).toContainText('No checks ran');
  await expect(denied.getByRole('link')).toHaveCount(0);
  const saved = page.url();
  await corral.open(`/projects/${b}`);
  await page.goto(saved);
  await expect(denied).toBeVisible();
  await pageMain.getByRole('link', { name: 'Back to project home' }).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${a}$`));
  await corral.open(`/projects/${b}`);
  await corral.open(`/compare?runs=${ids.join(',')}`);
  await expect(table.getByRole('rowheader')).toHaveCount(2);
  const showSidebar = page.getByRole('button', { name: 'Show the sidebar', exact: true });
  await expect(showSidebar).toBeHidden();
  await page.setViewportSize({ width: 960, height: 900 });
  await showSidebar.click();
  const sidebar = page.getByRole('dialog', { name: 'Navigation', exact: true });
  await sidebar.getByRole('link', { name: 'New conversation', exact: true }).click();
  await expect(page).toHaveURL(/\/sessions\/session_/);
  const session = await api<{ projectId: string }>(page, new URL(page.url()).pathname);
  expect(session.projectId).toBe(a);

  const otherSession = await createSession(b, 'A different review');
  const other = await api<{ runId: string }>(page, '/runs', 'POST', {
    schemaVersion: '0.1',
    commandId: 'other_project',
    sessionId: otherSession,
    mode: 'mock',
    choice: { modelProfile: 'model-a' },
    brief: 'Record the delegated work.',
  });
  if (!other.runId) throw new Error('The other project run did not start');
  await corral.open(`/compare?runs=${ids[0]},${other.runId}`);
  await expect(
    pageMain.getByRole('link', { name: 'Choose a project', exact: true }),
  ).toHaveAttribute('href', '/projects');
  await showSidebar.click();
  await sidebar
    .getByRole('link', { name: 'Choose a project for a new conversation', exact: true })
    .click();
  await expect(page).toHaveURL(/\/projects$/);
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
  const requests: CompareLaunchRequest[] = [];
  let initialResponse: CompareLaunchResult | undefined;
  await page.route('**/compare-launch', async (route) => {
    requests.push(route.request().postDataJSON());
    if (requests.length === 1) {
      const started = await route.fetch();
      expect(started.status()).toBe(201);
      initialResponse = await started.json();
      await route.abort();
    } else {
      await route.continue();
    }
  });
  const first = await startModelComparison(page);
  await expect(first.getByRole('alert')).toContainText('Corral could not connect');
  if (!initialResponse) throw new Error('The group start did not return a receipt');
  const original = comparisonRunIds(initialResponse);
  const listed = () =>
    corral.server.coordinator
      .listRuns()
      .map((run) => run.runId)
      .sort();
  expect(listed()).toEqual(original.toSorted());
  expect(requests).toHaveLength(1);
  const originalRequest = requests[0];
  if (!originalRequest) throw new Error('The comparison request was missing.');
  expect(originalRequest.prompt).toBe(prompt);
  expect(new Set(originalRequest.choices.map((c) => c.modelProfile))).toEqual(
    new Set(['model-a', 'model-b']),
  );

  await page.reload();
  await expect(requestBox(page)).toHaveValue(prompt);
  const recovered = await startModelComparison(page);
  await recovered.getByRole('link', { name: 'Open comparison', exact: true }).click();
  await expect(page).toHaveURL(comparisonAddress(initialResponse!.groupId));
  expect(requests).toEqual([originalRequest, originalRequest]);
  expect(listed()).toEqual(original.toSorted());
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
  // The session plans, asks, then replies.
  corral.fake?.setResponses([
    loadTools('ask_user'),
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
            items: [{ title: 'Read attachment and answer', status: 'in_progress' }],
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
            items: [{ title: 'Read attachment and answer', status: 'completed' }],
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
  // The question takes priority. Its own activity control opens the plan for this run.
  const details = activityBar(page).getByRole('button', { name: 'Activity details', exact: true });
  await expect(details).toHaveAttribute('aria-pressed', 'false');
  await details.press('Enter');
  await expect(details).toHaveAttribute('aria-pressed', 'true');
  await expect(question).toBeHidden();
  const planItem = page
    .getByTestId('composer-work-plan')
    .locator('[data-plan-item]')
    .filter({ hasText: 'Read attachment and answer' });
  await expect(planItem).toBeVisible();
  await expect(planItem).toContainText('Read attachment and answer');
  await expect(planItem).toHaveAttribute('aria-current', 'step');
  await details.press('Enter');
  await expect(planItem).toBeHidden();
  await expect(question).toBeVisible();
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
  await openPanelTab(page, 'Trace');
  await expect.poll(() => new URL(page.url()).searchParams.get('run')).toBe(current().runId);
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

function reviseFirstResult(corral: Harness, suggest = false) {
  let reviews = 0;
  corral.fake?.setResponses(
    Array.from({ length: 6 }, () => async (context) => {
      if (
        !context.messages.some(
          (m) => m.role === 'system' && m.toolsAdded?.some((tool) => tool.name === 'submit_review'),
        )
      )
        return fauxAssistantMessage('Comparison output.');
      const content = context.messages.find((m) => m.role === 'user')?.content;
      const text =
        typeof content === 'string' ? content : content?.find((c) => c.type === 'text')?.text;
      const { evidence } = JSON.parse(text!);
      const refs = evidence.map((ref: { id: string }) => ref.id);
      const revise = ++reviews === 1;
      return fauxAssistantMessage(
        [
          fauxToolCall('submit_review', {
            verdict: revise ? 'revise' : 'pass',
            summary: revise ? 'Include the example.' : 'Matches.',
            ...(suggest && revise ? { suggestedAnswer: 'For example, a red apple.' } : {}),
            evidenceRefs: refs,
            findings: revise
              ? [{ criterion: 1, issue: 'Missing example.', evidenceRefs: refs }]
              : [],
          }),
        ],
        { stopReason: 'toolUse' },
      );
    }),
  );
  return () => reviews;
}

test('asks for a one-time review only after showing the scope, then reopens the recorded feedback', async ({
  page,
  corral,
}) => {
  const reviews = reviseFirstResult(corral, true);
  await corral.open('/');
  await newConversation(page);
  const box = requestBox(page);
  await box.fill('Give an example.');
  await box.press('Enter');
  const action = page.getByRole('button', { name: 'Review once', exact: true });
  await action.click({ timeout: 7000 });
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('original request and criteria');
  await dialog.getByRole('combobox', { name: 'Review model' }).click();
  await page.getByRole('option').last().click();
  const host = corral.server.coordinator;
  const original = host.getWorkRequest(host.listRuns()[0]!.requestId);
  expect(reviews()).toBe(0);
  const first = page.getByText('Comparison output.', { exact: true });
  await expect(first).toBeVisible();
  let resume!: () => void;
  const paused = new Promise<void>((resolve) => {
    resume = resolve;
  });
  await page.route('**/work-requests/*/reviews', async (route) => {
    if (route.request().method() === 'POST') await paused;
    await route.continue();
  });
  const block = page.getByRole('region', { name: 'Advisor review', exact: true });
  try {
    await dialog.getByRole('button', { name: 'Start review' }).click();
    await expect(dialog).toBeHidden({ timeout: 2000 });
    await expect(block.getByRole('button', { name: 'Stop review' })).toBeVisible();
    await expect(first).toBeVisible();
  } finally {
    resume();
  }
  await expect(block).toContainText('Missing example.');
  await expect(block).toHaveCSS('border-top-style', 'dashed');
  expect((await first.boundingBox())!.y).toBeLessThan((await block.boundingBox())!.y);
  expect(reviews()).toBe(1);
  expect(host.getWorkRequest(host.listRuns()[0]!.requestId)).toEqual(original);
  await expect(block.getByRole('button')).toHaveText(
    ['Use this answer', 'Apply advice in a new request', 'Review again'],
    { timeout: 2000 },
  );
  await block.getByRole('button', { name: 'Use this answer' }).click();
  await expect(first).toBeHidden();
  await expect(page.getByText('For example, a red apple.', { exact: true })).toHaveCount(1);
  await page.reload();
  await expect(block).toContainText('Missing example.');
  await expect(first).toBeHidden();
  await block.getByRole('button', { name: 'Show original' }).click();
  await expect(first).toBeVisible();
  await box.fill('Unsaved draft.');
  const revise = block.getByRole('button', { name: 'Apply advice in a new request' });
  await revise.click();
  await expect(block).toContainText('Send or clear this draft before addressing findings.', {
    timeout: 2000,
  });
  await expect(box).toHaveValue('Unsaved draft.');
  await box.fill('');
  await revise.click();
  await expect(box).toHaveValue(/Missing example\./);
  await expect(box).toBeFocused();
  expect(host.getWorkRequest(host.listRuns()[0]!.requestId)).toEqual(original);
  expect(host.listRuns()).toHaveLength(1);
  expect(reviews()).toBe(1);
  expect(corral.errors).toEqual([]);
});

async function reviewedRequest(page: Page, maxContinuations: number) {
  let started = false;
  await page.route(
    /\/api\/v1\/(?:runs(?:\/prepare)?|sessions\/[^/]+\/compare-launch)$/,
    async (route) => {
      const request = route.request();
      if (started || request.method() !== 'POST') return route.continue();
      if (!request.url().endsWith('/prepare')) started = true;
      return route.continue({
        postData: {
          ...request.postDataJSON(),
          reviewer: { modelProfile: 'model-b' },
          maxContinuations,
        },
      });
    },
  );
}
test('prepares an editable linked revision and leaves the previous result and existing draft intact', async ({
  page,
  corral,
}) => {
  const reviews = reviseFirstResult(corral);
  await corral.open('/');
  await newConversation(page);
  await reviewedRequest(page, 0);
  const box = requestBox(page);
  await box.fill('Give an example.');
  await box.press('Enter');
  await expect(page.locator('[data-work-phase="needs_revision"]')).toContainText(
    'Missing example.',
  );
  const host = corral.server.coordinator;
  const first = host.listRuns()[0]!;
  const original = host.getWorkRequest(first.requestId)!;
  const revise = page.getByRole('button', { name: 'Address findings' });
  await box.fill('Another draft.');
  await revise.click({ timeout: 4000 });
  await expect(box).toHaveValue('Another draft.');
  await expect(
    page.getByText('Send or clear this draft before addressing findings.'),
  ).toBeVisible();
  await box.fill('');
  await revise.click();
  await expect(box).toHaveValue(/Missing example\./);
  await expect(box).toBeFocused();
  expect(host.listRuns()).toHaveLength(1);
  const text = (await box.inputValue()) + ' Use a short one.';
  await box.fill(text);
  await box.press('Enter');
  await expect.poll(() => host.listRuns()).toHaveLength(2);
  const next = host.listRuns().find((row) => row.runId !== first.runId)!;
  expect(next.requestId).not.toBe(first.requestId);
  await expect.poll(() => host.getWorkRequest(next.requestId)?.phase).toBe('completed');
  const result = host.getWorkRequest(next.requestId)!;
  expect(reviews()).toBe(1);
  expect(original.options.reviewer).toEqual({ modelProfile: 'model-b' });
  expect(result.options.reviewer).toBeUndefined();
  expect(host.getWorkRequest(first.requestId)).toEqual(original);
  const session = await api<WorkSession>(page, '/sessions/' + original.sessionId);
  const entry = session.entries.find((row) => row.runId === next.runId);
  expect(entry).toMatchObject({ text, references: [{ kind: 'run', runId: first.runId }] });
  expect(corral.errors).toEqual([]);
});

async function revisedExample(page: Page, corral: Harness) {
  const reviews = reviseFirstResult(corral);
  await corral.open('/');
  await newConversation(page);
  await reviewedRequest(page, 1);
  await requestBox(page).fill('Give an example.');
  return reviews;
}

test('keeps both rounds next to the original message before the next request on reload', async ({
  page,
  corral,
}) => {
  const reviews = await revisedExample(page, corral);
  const box = requestBox(page);
  await box.press('Enter');
  await expect.poll(reviews).toBe(2);
  await expect(page.locator('[data-work-phase="completed"]')).toContainText('Matches.');
  await box.fill('Now show another example.');
  await box.press('Enter');
  const host = corral.server.coordinator;
  await expect.poll(() => host.listRuns().filter((r) => r.status === 'succeeded')).toHaveLength(3);
  const runs = host.listRuns();
  const second = runs.find((r) => r.round === 2)!;
  const first = runs.find((r) => r.requestId === second.requestId && r.round === 1)!;
  const next = runs.find((r) => r.requestId !== second.requestId)!;
  const order = async () => {
    const timeline = page.getByTestId('chat-timeline');
    const cards = timeline.locator('[data-testid^="run-card-"]');
    await expect(cards).toHaveCount(3);
    await expect(timeline.getByText('Give an example.', { exact: true })).toHaveCount(1);
    await expect(cards.nth(0).getByTestId('run-result-line')).toContainText('Round 1 finished');
    await expect(cards.nth(1).getByTestId('run-result-line')).toContainText('Round 2 finished');
    await expect(cards.nth(2).getByTestId('run-result-line')).toHaveCount(0);
    expect(
      await cards.evaluateAll((items) => items.map((item) => item.getAttribute('data-testid'))),
    ).toEqual([first, second, next].map((r) => 'run-card-' + r.runId));
  };
  await order();
  await page.reload();
  await order();
  expect(corral.errors).toEqual([]);
});

test('compares two candidates with the selected reviewer and opens the rounds of the revised result', async ({
  page,
  corral,
}) => {
  test.setTimeout(60_000);
  const reviews = await revisedExample(page, corral);
  const response = page.waitForResponse(
    (r) => r.request().method() === 'POST' && r.url().endsWith('/compare-launch'),
  );
  await page.getByRole('button', { name: 'Compare models', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Compare models', exact: true });
  await expect(dialog).toContainText('Additional charges may apply', { timeout: 2000 });
  await dialog.getByRole('button', { name: 'Start 2 runs', exact: true }).click();
  const started = await response;
  expect(started.status()).toBe(201);
  const receipt: CompareLaunchResult = await started.json();
  const ids = comparisonRunIds(receipt);
  await dialog.getByRole('link', { name: 'Open comparison', exact: true }).click();
  await expect.poll(reviews).toBe(3);
  const host = corral.server.coordinator;
  const works = ids.map((id) => host.getWorkRequest(host.getRunSnapshot(id)!.requestId)!);
  expect(works.map((w) => w.options.reviewer)).toEqual([
    { modelProfile: 'model-b' },
    { modelProfile: 'model-b' },
  ]);
  const revised = works.find((w) => w.round === 2)!;
  const trail = page.getByTestId('run-chain').first();
  await expect(trail).toBeVisible();
  await expect(trail.locator('a[href*="trace"]')).toHaveCount(2);
  await trail.locator('a[href*="trace"]').first().click();
  await expect(page).toHaveURL((url) => url.searchParams.get('run') === revised.runIds[0]);
  expect(host.listRuns()).toHaveLength(3);
  expect(corral.errors).toEqual([]);
});
