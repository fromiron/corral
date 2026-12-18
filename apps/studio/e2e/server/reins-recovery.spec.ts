import { defaultReply } from '@corral/testkit';
import { newConversation } from '../workbench.ts';
import { expect, test } from './harness.ts';

const pending = Promise.withResolvers<void>();
test.use({ agentReply: { reply: defaultReply, beforeReply: () => pending.promise } });
test.afterEach(() => pending.resolve());

test('a lost command response recovers its receipt without submitting another directive', async ({
  page,
  corral,
}) => {
  await corral.open('/');
  await newConversation(page);
  const posted: string[] = [];
  // Every receipt the page reads, by its command ID.
  const checked: string[] = [];
  page.on('request', (request) => {
    const read = new URL(request.url()).pathname.match(
      /\/api\/v1\/runs\/[^/]+\/commands\/([^/]+)$/,
    );
    if (request.method() === 'GET' && read?.[1]) checked.push(decodeURIComponent(read[1]));
  });
  await page.route('**/api/v1/runs/*/commands', async (route) => {
    const command = route.request().postDataJSON();
    if (command?.type === 'steer') {
      posted.push(command.commandId);
      if (posted.length === 1) {
        await route.fetch();
        await route.abort('failed');
        return;
      }
    }
    await route.continue();
  });
  const sessionUrl = page.url();
  const runId = await page.evaluate(async () => {
    const { csrfToken } = await (await fetch('/api/v1/session')).json();
    const sessionId = location.pathname.split('/').at(-1);
    const response = await fetch('/api/v1/runs', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
      body: JSON.stringify({
        schemaVersion: '0.1',
        sessionId,
        commandId: 'start_reins',
        mode: 'mock',
        brief: 'Help with this task.',
        choice: { modelProfile: 'model-a' },
      }),
    });
    if (!response.ok) throw new Error('Could not start the request');
    const { runId } = await response.json();
    const saved = await fetch(`/api/v1/sessions/${sessionId}/entries`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
      body: JSON.stringify({
        intent: 'next',
        state: 'started',
        text: 'Help with this task.',
        commandId: 'start_reins',
        runId,
      }),
    });
    if (!saved.ok) throw new Error('Could not save the request.');
    return runId as string;
  });
  await page.goto(corral.server.url + '/runs/' + runId);
  await page.getByRole('button', { name: 'Give instruction', exact: true }).click();
  const input = page.getByLabel('Instruction', { exact: true });
  await input.fill('Recover this instruction exactly once.');
  await input.press('Enter');
  // The lost answer is said once, in the execution's Run controls and in the product's words; the run's
  // head has no row for an instruction to one execution, and the draft stays for the next try.
  const reins = page.getByRole('region', { name: /^Run controls · / });
  const unconfirmed = 'Receipt not confirmed. Check the run before retrying.';
  await expect(reins.getByRole('alert')).toHaveText(unconfirmed);
  await expect(page.getByText(unconfirmed)).toHaveCount(1);
  await expect(page.locator('body')).not.toContainText('Failed to fetch');
  await expect(page.getByRole('button', { name: 'Check receipt and retry safely' })).toHaveCount(0);
  await expect(input).toHaveValue('Recover this instruction exactly once.');
  expect(posted).toHaveLength(1);
  // Sent again from the Run controls, it goes under the same command ID: its receipt is read first, and
  // the host already holding it, nothing is posted again.
  const before = checked.length;
  await input.press('Enter');
  await expect(input).toHaveValue('');
  expect(checked.slice(before)).toContain(posted[0]);
  expect(new Set(checked)).toEqual(new Set(posted));
  await reins.getByText('Instructions for this execution', { exact: true }).click();
  await expect(reins.getByRole('listitem')).toHaveCount(1);
  await expect(page.getByText(unconfirmed)).toHaveCount(0);
  pending.resolve();
  await expect
    .poll(() => corral.server.coordinator.getSnapshot(runId).projection.status)
    .toBe('succeeded');
  await page.goto(sessionUrl);
  await expect(page.getByTestId('chat-timeline')).toContainText(
    'Recover this instruction exactly once.',
  );
  expect(posted).toHaveLength(1);
  expect(corral.errors.filter((message) => !message.includes('net::ERR_FAILED'))).toEqual([]);
});
