import { newConversation, openQueue, requestBox } from '../workbench.ts';
import { expect, test } from './harness.ts';

test.use({ live: true, codexLogin: true });

test('lists local text and attachment drafts without revealing contents and follows edits in another tab', async ({
  page,
  context,
  corral,
}) => {
  await corral.open('/projects/default');
  await newConversation(page);
  const url = page.url();
  const first = new URL(url).pathname.split('/').at(-1)!;
  const privateText = 'Private unfinished draft';
  const exposed: string[] = [];
  context.on('request', (request) => {
    const value = request.postData() ?? '';
    if (value.includes(privateText) || value.includes('private-notes.txt'))
      exposed.push(request.method());
  });
  await requestBox(page).fill(privateText);
  const sidebar = page.getByTestId('app-sidebar');
  await expect(sidebar.locator(`[data-session-row="${first}"]`)).toContainText('Draft');
  const project = corral.server.url + '/projects/default';
  await page.goto(project);
  await newConversation(page);
  const second = new URL(page.url()).pathname.split('/').at(-1)!;
  expect(second).not.toBe(first);
  await page
    .locator('input[type=file][accept*=".txt"]')
    .first()
    .setInputFiles({
      name: 'private-notes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Notes'),
    });
  await expect(page.getByRole('button', { name: 'Remove private-notes.txt' })).toBeVisible();
  await page.goto(project);
  const list = page.locator('[aria-labelledby="sessions-heading"]');
  const row = (id: string) => list.locator(`[data-session-row="${id}"]`);
  const peer = await context.newPage();
  try {
    for (const id of [first, second]) {
      await expect(row(id)).toBeVisible();
      await expect(row(id)).toContainText('Draft');
      await expect(sidebar.locator(`[data-session-row="${id}"]`)).toContainText('Draft');
    }
    for (const scope of [list, sidebar])
      await expect(scope).not.toContainText(/Private unfinished|private-notes/);
    await expect(list.getByText('No run yet', { exact: true })).toBeVisible();
    await peer.goto(corral.server.url + '/sessions/' + second);
    await peer.getByRole('button', { name: 'Remove private-notes.txt' }).click();
    await expect(row(second)).toBeHidden();
    await expect(sidebar.locator(`[data-session-row="${second}"]`)).not.toContainText('Draft');
    await expect(list.getByText('Empty conversation', { exact: true })).toBeVisible();
    await peer.goto(url);
    await expect(requestBox(peer)).toHaveValue(privateText);
    await requestBox(peer).fill('');
    await expect(row(first)).toBeHidden();
    await requestBox(peer).fill('Now ready to send');
    await expect(row(first)).toBeVisible();
    await expect(row(first)).toContainText('Draft');
    expect(exposed).toEqual([]);
    corral.fake?.answerWith('Delivered');
    await requestBox(peer).press('Enter');
    await expect(peer.getByTestId('chat-timeline')).toContainText('Delivered');
    await expect(sidebar.locator(`[data-session-row="${first}"]`)).not.toContainText('Draft');
    await expect(row(first)).not.toContainText('Draft');
    expect(corral.errors).toEqual([]);
  } finally {
    await peer.close();
  }
});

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
    await page.getByRole('button', { name: 'Hide the sidebar', exact: true }).click();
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

      await requestBox(page).fill('Run this queued item once');
      await expect(page.getByRole('button', { name: 'Send as the next request' })).toBeVisible();
      await requestBox(page).press('Alt+Enter');
      await second.goto(page.url());
      for (const tab of [page, second]) {
        await expect(tab.getByRole('region', { name: 'Queued requests' })).toContainText(
          'Run this queued item once',
        );
        await expect(tab.getByRole('button', { name: 'Start now', exact: true })).toHaveCount(0);
        await openQueue(tab);
        const auto = tab.getByRole('switch', {
          name: 'Start the next queued request when the run ends',
          exact: true,
        });
        await expect(auto).toHaveAttribute('aria-checked', 'true');
        await tab.route('**/api/v1/runs', async (route) => {
          if (route.request().method() === 'POST')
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
