import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { modelSettingsTab, openSettings, requestBox } from '../workbench.ts';
import { expect, test } from './harness.ts';
import { seedWorkspace } from './seed-workspace.ts';

const observedAt = '2026-12-07T00:01:02.000Z';
test.use({
  live: true,
  codexLogin: true,
  providerOptions: {
    setup(workspace) {
      const folder = join(workspace, 'project');
      const transcripts = join(workspace, 'transcripts');
      mkdirSync(folder);
      mkdirSync(transcripts);
      const lines = [
        { type: 'user', content: 'Earlier CLI request' },
        { type: 'assistant', content: 'Earlier CLI reply' },
      ].map(({ type, content }) =>
        JSON.stringify({
          type,
          sessionId: 'cli-fixture',
          timestamp: observedAt,
          cwd: folder,
          message: { role: type, content },
        }),
      );
      writeFileSync(join(transcripts, 'fixture.jsonl'), lines.join('\n'));
      return {
        cliSessionImport: { roots: { claude_code: [transcripts], codex: [] } },
        providerQuotaReader: {
          openai: async () => [
            { label: 'Requests', unit: 'requests', remaining: 7, limit: null, resetAt: null },
            { label: 'Tokens', unit: 'tokens', remaining: 25, limit: 100, resetAt: null },
          ],
        },
      };
    },
  },
});

test('imports a transcript and opens its handoff and source on a narrow screen', async ({
  page,
  corral,
}, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await corral.open('/projects/default');
  const linked = await page.evaluate(
    async (path) => {
      const { csrfToken } = await fetch('/api/v1/session').then((response) => response.json());
      return (
        await fetch('/api/v1/projects/default/workspace', {
          method: 'PUT',
          headers: { 'x-corral-csrf': csrfToken, 'content-type': 'application/json' },
          body: JSON.stringify({ path }),
        })
      ).status;
    },
    join(corral.workspace, 'project'),
  );
  expect(linked).toBe(201);
  await page.reload();
  const scans: string[] = [];
  let branchPointRequests = 0;
  page.on('request', (request) => {
    if (request.url().endsWith('/cli-sessions/scan')) scans.push(request.url());
    if (new URL(request.url()).pathname.includes('/branch-points/')) branchPointRequests += 1;
  });
  await page
    .getByRole('main')
    .getByRole('button', { name: /^Actions for / })
    .click();
  await page.getByRole('menuitem', { name: 'Import CLI conversations' }).click();
  const dialog = page.getByRole('dialog', { name: 'Import CLI conversations' });
  await expect(dialog).toBeVisible();
  expect(scans).toHaveLength(0);
  await dialog.getByRole('button', { name: 'Scan CLI conversations' }).click();
  await dialog.getByRole('button', { name: 'Import Earlier CLI request' }).click();
  await expect(page).toHaveURL(/\/sessions\/session_/);
  const history = page.getByRole('region', { name: 'Imported conversation' });
  await expect(history).toContainText('Not observed by Corral');
  await history.getByText('Read 2 messages').press('Enter');
  await expect(history).toContainText('Earlier CLI reply');
  await expect(history).not.toContainText(corral.workspace);

  corral.fake?.answerWith('A fresh Corral reply.');
  await requestBox(page).fill('Continue this work.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByTestId('chat-timeline')).toContainText('A fresh Corral reply.');
  await page.getByTestId('session-summary-trigger').click();
  await page.getByTestId('session-summary-popup').getByTestId('context-usage-chip').click();
  const inspector = page.getByTestId('context-inspector');
  const handoff = inspector.getByRole('region', { name: 'Provider Handoff' });
  await expect(handoff).toContainText('2 messages included');
  await handoff.getByText('Read carried text').press('Enter');
  await expect(handoff.locator('pre')).toContainText('Earlier CLI reply');
  await page.screenshot({ path: info.outputPath('handoff-narrow.png') });
  await handoff.getByRole('link', { name: 'Open imported conversation' }).click();
  await expect(page).toHaveURL(/message=imported-history/);
  await expect(inspector).toBeHidden();
  await expect(history).toBeInViewport({ ratio: 0.15 });
  await page
    .getByRole('region', { name: 'Run #1' })
    .getByRole('button', { name: 'Run #1', exact: true })
    .click();
  await page.getByRole('tab', { name: 'Overview', exact: true }).click();
  const overview = page.getByRole('tabpanel', { name: 'Overview', exact: true });
  const record = overview.getByRole('region', { name: 'Provider Handoff' });
  await expect(record).toContainText('2 messages included');
  await record.getByText('Read carried text').press('Enter');
  await expect(record.locator('pre')).toContainText('Earlier CLI reply');
  expect(branchPointRequests).toBe(0);
  expect(corral.errors).toEqual([]);
});

test('reads quota on click and shows a meter only for the window with a denominator', async ({
  page,
  corral,
}, info) => {
  await corral.open('/projects/default');
  await openSettings(page, 'Models');
  const connections = await modelSettingsTab(page, 'Connections');
  const openai = connections.getByRole('article', { name: 'OpenAI', exact: true });
  await openai.getByRole('button', { expanded: false }).click();
  await expect(openai.getByRole('progressbar')).toHaveCount(0);
  await openai.getByRole('button', { name: 'Check remaining quota' }).press('Enter');
  await expect(openai).toContainText('Observed at');
  await expect(openai).toContainText('7 remaining');
  await expect(openai.getByRole('progressbar')).toHaveCount(1);
  await expect(openai.getByRole('progressbar', { name: 'Tokens' })).toHaveAttribute(
    'aria-valuenow',
    '25',
  );
  await page.screenshot({ path: info.outputPath('quota.png') });
  expect(corral.errors).toEqual([]);
});

test('the composer opens only the selected provider limits and restores the exact draft and focus', async ({
  page,
  corral,
}) => {
  const quota: string[] = [];
  const history: string[] = [];
  page.on('request', (req) => {
    const path = new URL(req.url()).pathname;
    if (path.endsWith('/quota')) quota.push(path);
    if (path.endsWith('/usage-summary')) history.push(path);
  });
  await corral.open('/projects/default');
  const limits = page.getByRole('button', {
    name: 'Check remaining limits for OpenAI',
    exact: true,
  });
  const dialog = page.getByRole('dialog', { name: 'Usage', exact: true });
  const inspect = async () => {
    await expect(limits).toBeVisible();
    const model = page.locator('[data-slot="model-picker-trigger"]').first();
    const name = await model.getAttribute('aria-label');
    await limits.press('Enter');
    await expect(dialog.getByRole('tab', { name: 'Limits' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(dialog.getByRole('combobox', { name: 'Provider', exact: true })).toContainText(
      'OpenAI',
    );
    await expect(dialog.getByText('25% remaining', { exact: true })).toBeInViewport();
    await page.keyboard.press('Escape');
    await expect(limits).toBeFocused();
    await expect(model).toHaveAttribute('aria-label', name!);
  };
  await expect(page.locator('[data-slot="model-picker-trigger"]').first()).toBeVisible();
  expect(quota).toEqual([]);
  await inspect();
  expect(quota).toEqual(['/api/v1/models/providers/openai/quota']);
  await page
    .getByTestId('app-sidebar')
    .getByRole('link', { name: 'New conversation', exact: true })
    .click();
  await page.setViewportSize({ width: 390, height: 844 });
  await requestBox(page).fill('I am still writing this request.');
  await inspect();
  expect(quota).toHaveLength(2);
  expect(history).toEqual([]);
  await expect(requestBox(page)).toHaveValue('I am still writing this request.');
  await page.setViewportSize({ width: 1280, height: 800 });
  await page
    .getByRole('navigation', { name: 'Workspace navigation' })
    .getByRole('button', { name: 'Usage', exact: true })
    .click();
  await expect(dialog.getByRole('tab', { name: 'Cost', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect.poll(() => history.length).toBe(1);
  expect(quota).toHaveLength(2);
  expect(corral.server.coordinator.listRuns()).toHaveLength(0);
  expect(corral.errors).toEqual([]);
});
test('workspace usage aggregates past 50, keeps the project draft, and reads limits only on demand', async ({
  page,
  corral,
}) => {
  await corral.open('/projects/default');
  await page
    .getByTestId('app-sidebar')
    .getByRole('link', { name: 'New conversation', exact: true })
    .click();
  await requestBox(page).fill('Continue writing here');
  const sessionId = new URL(page.url()).pathname.split('/').at(-1);
  const startedAt = new Date().toISOString();
  seedWorkspace(corral, (db) => {
    const insert = db.prepare(
      'INSERT INTO model_attempts(attempt_id,owner_id,record_json) VALUES(?,?,?)',
    );
    for (let i = 0; i < 55; i++) {
      const id = `attempt-${i}`;
      insert.run(
        id,
        id,
        JSON.stringify({
          version: 2,
          attemptId: id,
          provider: 'openai',
          modelId: 'gpt-test-a',
          intent: {
            requestId: id,
            purpose: 'turn',
            revision: 0,
            owner: { kind: 'execution', id, sessionId },
          },
          status: 'completed',
          startedAt,
          endedAt: startedAt,
          payloadHash: null,
          payloadBytes: null,
          firstEventAt: null,
          failure: null,
          usage: {
            version: 2,
            source: 'reported',
            inputTokens: 10,
            outputTokens: 2,
            reasoningTokens: 1,
            cacheReadTokens: 5,
            cacheWriteTokens: 1,
            costStatus: 'estimated',
            costUsd: 0.02,
          },
        }),
      );
    }
  });
  let limits = 0,
    reads = 0;
  page.on('request', (req) => {
    if (req.url().endsWith('/quota')) limits++;
    if (req.url().includes('/usage-summary?')) reads++;
  });
  const trigger = page
    .getByRole('navigation', { name: 'Workspace navigation' })
    .getByRole('button', { name: 'Usage', exact: true });
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: 'Usage', exact: true });
  await expect(dialog.getByText('gpt-test-a', { exact: true }).first()).toBeVisible();
  await expect(dialog.getByTestId('usage-total')).toHaveText('$1.10');
  await dialog.getByRole('tab', { name: 'Tokens' }).click();
  await expect(dialog.getByTestId('usage-total')).toHaveText('660');
  expect(reads).toBe(1);
  await dialog.getByRole('button', { name: 'Daily', exact: true }).click();
  await expect(dialog.getByRole('row').filter({ hasText: '660' })).toHaveCount(1);
  await dialog.getByRole('button', { name: 'Conversations', exact: true }).click();
  await expect(dialog.locator(`a[href="/sessions/${sessionId}"]`)).toBeVisible();
  expect(reads).toBe(1);
  await dialog.getByRole('button', { name: '30 days', exact: true }).click();
  await expect.poll(() => reads).toBe(2);
  expect(limits).toBe(0);
  await dialog.getByRole('tab', { name: 'Limits' }).click();
  await expect(dialog.getByRole('progressbar', { name: 'Tokens', exact: true })).toHaveAttribute(
    'aria-valuenow',
    '25',
  );
  await expect(dialog.getByRole('progressbar', { name: 'Requests', exact: true })).toHaveCount(0);
  expect(limits).toBe(1);
  await dialog.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect.poll(() => limits).toBe(2);
  expect(reads).toBe(2);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(dialog.getByText('25% remaining', { exact: true })).toBeInViewport();
  await page.keyboard.press('Escape');
  await expect(requestBox(page)).toHaveValue('Continue writing here');
  await expect(page.getByRole('button', { name: 'Show the sidebar', exact: true })).toBeFocused();
  expect(corral.errors).toEqual([]);
});
