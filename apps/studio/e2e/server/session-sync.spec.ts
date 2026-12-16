import { newConversation, requestBox } from '../workbench.ts';
import { expect, test } from './harness.ts';

test.use({ live: true, codexLogin: true });

test('sending the older draft keeps the second tab’s saved edit across reload', async ({
  page,
  context,
  corral,
}) => {
  await corral.open('/');
  await newConversation(page);
  await requestBox(page).fill('Send this request.');
  const second = await context.newPage();
  try {
    await second.goto(page.url());
    await expect(requestBox(second)).toHaveValue('Send this request.');
    await requestBox(second).fill('Keep this later edit.');
    await second.reload();
    await expect(requestBox(second)).toHaveValue('Keep this later edit.');
    corral.fake?.answerWith('Sent from the older tab.');
    await requestBox(page).press('Enter');
    await expect(requestBox(page)).toHaveValue('');
    await expect(page.getByTestId('chat-timeline')).toContainText('Sent from the older tab.');
    await second.reload();
    await expect(requestBox(second)).toHaveValue('Keep this later edit.');
    expect(corral.server.coordinator.listRuns()).toHaveLength(1);
  } finally {
    await second.close();
  }
});

test('an idle second tab discovers a remote request and answer without replacing its draft', async ({
  page,
  context,
  corral,
}) => {
  await corral.open('/');
  await newConversation(page);
  await expect(page).toHaveURL(/\/sessions\/session_/);
  const originalPath = new URL(page.url()).pathname;
  const second = await context.newPage();
  try {
    await second.goto(page.url());
    await requestBox(second).fill('Keep this unsent draft');
    corral.fake?.answerWith('The remote request finished.');
    await requestBox(page).fill('Send from the first tab.');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(second.getByTestId('chat-timeline')).toContainText('Send from the first tab.');
    await expect(second.getByTestId('chat-timeline')).toContainText('The remote request finished.');
    await expect(requestBox(second)).toHaveValue('Keep this unsent draft');
    await page.goto(`${corral.server.url}/`);
    await newConversation(page);
    await expect(page).toHaveURL(/\/sessions\/session_/);
    const otherPath = new URL(page.url()).pathname;
    expect(otherPath).not.toBe(originalPath);
    const firstSidebarSession = page
      .getByTestId('app-sidebar')
      .locator('[data-session-row] a[href^="/sessions/"]')
      .first();
    await expect(firstSidebarSession).toHaveAttribute('href', otherPath);
    corral.fake?.answerWith('The background request finished.');
    await second.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(second.getByTestId('chat-timeline')).toContainText(
      'The background request finished.',
    );
    await expect(firstSidebarSession).toHaveAttribute('href', originalPath);
    await expect(page.getByRole('navigation', { name: 'Session tabs' })).toHaveCount(0);
    await expect(
      page
        .getByRole('navigation', { name: 'Workspace navigation' })
        .getByRole('link', { name: 'Chats', exact: true }),
    ).toHaveAttribute('href', otherPath);
    await expect(page).toHaveURL(new RegExp(otherPath));
    expect(corral.errors).toEqual([]);
  } finally {
    await second.close();
  }
});

test.describe('shared automatic queue', () => {
  let release = () => {};
  let reply = Promise.resolve();
  test.use({
    live: false,
    codexLogin: false,
    agentReply: { reply: () => 'Queued response', beforeReply: () => reply },
  });
  // composer-flow.md "대기 요청과 넘겨받기": the server starts a queued request when the run ends;
  // no open tab does, so two tabs never start it twice, and both keep their drafts.
  test('two tabs leave the saved item to the server, which starts it once, and keep both drafts', async ({
    page,
    context,
    corral,
  }) => {
    reply = new Promise<void>((resolve) => {
      release = resolve;
    });
    const starts: string[] = [];
    const second = await context.newPage();
    try {
      await corral.open('/');
      await newConversation(page);
      await requestBox(page).fill('Initial request');
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      await expect.poll(() => corral.server.coordinator.listRuns()[0]?.status).toBe('running');
      // Alt+Enter sends a next request, which waits behind the run.
      await expect(page.locator('[data-slot="composer-keys"]')).toContainText('Next');
      await requestBox(page).fill('Run this queued item once');
      await requestBox(page).press('Alt+Enter');
      await second.goto(page.url());
      for (const tab of [page, second]) {
        await expect(tab.getByRole('region', { name: 'Queued requests' })).toContainText(
          'Run this queued item once',
        );
        await expect(tab.getByRole('button', { name: 'Start now', exact: true })).toHaveCount(0);
        const auto = tab.getByRole('switch', {
          name: 'Start the next queued request when the run ends',
          exact: true,
        });
        await expect(auto).toHaveAttribute('aria-checked', 'true');
        await tab.route('**/api/v1/runs/auto', async (route) => {
          starts.push(route.request().postDataJSON().brief);
          await route.continue();
        });
      }
      await requestBox(page).fill('Keep the first draft');
      await requestBox(second).fill('Keep the second draft');
      release();
      await expect.poll(() => corral.server.coordinator.listRuns().length).toBe(2);
      for (const tab of [page, second]) {
        await expect(tab.getByRole('button', { name: 'Start now', exact: true })).toHaveCount(0);
        await expect(tab.getByTestId('chat-timeline')).toContainText('Run this queued item once');
      }
      await expect(requestBox(page)).toHaveValue('Keep the first draft');
      await expect(requestBox(second)).toHaveValue('Keep the second draft');
      expect(corral.server.coordinator.listRuns()).toHaveLength(2);
      expect(starts).toEqual([]);
      expect(corral.errors).toEqual([]);
    } finally {
      release();
      await second.close();
    }
  });
});
