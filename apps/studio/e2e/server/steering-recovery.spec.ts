import { defaultReply } from '@corral/testkit';
import { newConversation, requestBox } from '../workbench.ts';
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
  const input = requestBox(page);
  await input.fill('Help with this task.');
  await input.press('Enter');
  await expect(input).toHaveAccessibleDescription('Message the agent working on this request');
  const runId = corral.server.coordinator.listRuns()[0]!.runId;
  await input.fill('Recover this instruction exactly once.');
  await input.press('Enter');
  const unconfirmed = /The answer was lost on the way/;
  await expect(page.getByRole('button', { name: 'Send again', exact: true })).toBeVisible();
  await expect(page.getByText(unconfirmed)).toHaveCount(1);
  await expect(page.locator('body')).not.toContainText('Failed to fetch');
  await expect(page.getByRole('button', { name: 'Check receipt and retry safely' })).toHaveCount(0);
  await expect(input).toHaveValue('Recover this instruction exactly once.');
  expect(posted).toHaveLength(1);
  const before = checked.length;
  await page.getByRole('button', { name: 'Send again', exact: true }).click();
  await expect(input).toHaveValue('');
  expect(checked.slice(before)).toContain(posted[0]);
  expect(new Set(checked)).toEqual(new Set(posted));
  await expect(page.getByText(unconfirmed)).toHaveCount(0);
  pending.resolve();
  await expect
    .poll(() => corral.server.coordinator.getSnapshot(runId).projection.status)
    .toBe('succeeded');
  await page.goto(sessionUrl);
  await expect(
    page
      .getByTestId('chat-timeline')
      .getByText('Recover this instruction exactly once.', { exact: true }),
  ).toHaveCount(1);
  await expect(page.getByTestId('chat-timeline')).toContainText(
    'Recover this instruction exactly once.',
  );
  expect(posted).toHaveLength(1);
  expect(corral.errors.filter((message) => !message.includes('net::ERR_FAILED'))).toEqual([]);
});
