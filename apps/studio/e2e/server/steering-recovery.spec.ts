import { defaultReply } from '@corral/testkit';
import { newConversation, requestBox } from '../workbench.ts';
import { expect, test } from './harness.ts';

let pending: PromiseWithResolvers<void>;
test.beforeEach(() => {
  pending = Promise.withResolvers<void>();
});
test.use({ agentReply: { reply: defaultReply, beforeReply: () => pending.promise } });
test.afterEach(() => pending.resolve());

test('rewriting a missing instruction records the command the run actually received', async ({
  page,
  corral,
}) => {
  await corral.open('/');
  await newConversation(page);
  const input = requestBox(page);
  await input.fill('Check the release');
  await input.press('Enter');
  await expect(input).toHaveAccessibleDescription('Message the agent working on this request');
  const sent: string[] = [];
  const recorded: string[] = [];
  await page.route('**/api/v1/runs/*/commands', async (route) => {
    const request = route.request();
    if (request.method() === 'POST' && request.postDataJSON().type === 'steer') {
      sent.push(request.postDataJSON().commandId);
      if (sent.length === 1) return route.abort('failed');
    }
    await route.continue();
  });
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/entries'))
      recorded.push(request.postDataJSON().commandId);
  });
  const text = 'Include the release date';
  await input.fill(text);
  await input.press('Enter');
  const check = page.getByRole('button', { name: 'Check request', exact: true });
  await expect(check).toBeEnabled();
  await input.fill('Different follow-up');
  const lookup = page.waitForResponse(`**/commands/${sent[0]}`);
  await check.click();
  expect((await lookup).status()).toBe(404);
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
  await expect(input).toHaveValue('Different follow-up');
  expect(sent).toHaveLength(1);
  expect(recorded).toEqual([]);
  await input.fill(text);
  await input.press('Enter');
  await expect.poll(() => recorded.length).toBe(1);
  expect(sent).toHaveLength(2);
  expect(recorded).toEqual([sent[1]]);
  await expect(input).toHaveValue('');
  const response = await page.request.get(
    `${corral.server.url}/api/v1${new URL(page.url()).pathname}`,
  );
  expect(response.ok()).toBe(true);
  const session = await response.json();
  expect(session.entries).toMatchObject([
    { intent: 'next' },
    { intent: 'steer', commandId: sent[1], text, state: 'sent' },
  ]);
});

for (const reload of [false, true]) {
  test(`a lost command response recovers without duplicate directives ${reload ? 'after reload' : 'on the same page'}`, async ({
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
    const [run] = corral.server.coordinator.listRuns();
    if (!run) throw new Error('The first request did not start a run.');
    const { runId } = run;
    await input.fill('Recover this instruction exactly once.');
    await input.press('Enter');
    const unconfirmed = /We couldn’t confirm receipt/;
    await expect(page.getByRole('button', { name: 'Check request', exact: true })).toBeVisible();
    await expect(page.getByText(unconfirmed)).toHaveCount(1);
    await expect(page.locator('body')).not.toContainText('Failed to fetch');
    await expect(page.getByRole('button', { name: 'Check receipt and retry safely' })).toHaveCount(
      0,
    );
    await expect(input).toHaveValue('Recover this instruction exactly once.');
    expect(posted).toHaveLength(1);
    if (reload) await page.reload();
    await expect(input).toHaveValue('Recover this instruction exactly once.');
    await expect(page.getByText(unconfirmed)).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toHaveCount(0);
    const before = checked.length;
    await page.getByRole('button', { name: 'Check request', exact: true }).click();
    await expect(input).toHaveValue('');
    expect(checked.slice(before)).toContain(posted[0]);
    expect(new Set(checked)).toEqual(new Set(posted));
    await expect(page.getByText(unconfirmed)).toHaveCount(0);
    expect(posted).toHaveLength(1);
    if (!reload) {
      await input.fill('Recover this instruction exactly once.');
      await input.press('Enter');
      await expect(input).toHaveValue('');
      expect(new Set(posted).size).toBe(2);
    }
    pending.resolve();
    await expect
      .poll(() => corral.server.coordinator.getSnapshot(runId).projection.status)
      .toBe('succeeded');
    await page.goto(sessionUrl);
    await expect(
      page
        .getByTestId('chat-timeline')
        .getByText('Recover this instruction exactly once.', { exact: true }),
    ).toHaveCount(reload ? 1 : 2);
    await expect(page.getByTestId('chat-timeline')).toContainText(
      'Recover this instruction exactly once.',
    );
    expect(posted).toHaveLength(reload ? 1 : 2);
    expect(corral.errors.filter((message) => !message.includes('net::ERR_FAILED'))).toEqual([]);
  });
}
