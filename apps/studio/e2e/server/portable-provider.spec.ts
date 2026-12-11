import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { modelSettingsTab, openSettings, requestBox } from '../workbench.ts';
import { expect, test } from './harness.ts';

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
  await expect(page.getByRole('region', { name: 'Provider Handoff' })).toContainText(
    '2 messages included',
  );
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
