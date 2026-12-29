import type { Page } from '@playwright/test';
import {
  newConversation,
  openProject,
  openSettings,
  openSidebarSearch,
  requestBox,
} from '../workbench.ts';
import { expect, type Harness, test, watchErrors } from './harness.ts';

test('settles a conversation with an attached paste and opens an editable investigation draft', async ({
  page,
  corral,
}) => {
  await corral.open('/');
  await newConversation(page);
  const request = requestBox(page);
  await request.fill('Keep this draft.');
  await request.evaluate((input) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', 'x'.repeat(21_000));
    input.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }),
    );
  });
  await expect(request).toHaveValue('Keep this draft.');
  await expect(page.getByText('pasted-text.txt', { exact: true })).toBeVisible();
  const sessionUrl = page.url();
  await page
    .getByRole('banner')
    .getByRole('button', { name: /Actions for/ })
    .click();
  await page.getByRole('menuitem', { name: 'Settle', exact: true }).click();
  await expect(page.getByText('Settled · your choice', { exact: true })).toBeVisible();
  const sessionId = new URL(sessionUrl).pathname.split('/').at(-1);
  const saved = await (
    await page.request.get(`${corral.server.url}/api/v1/sessions/${sessionId}`)
  ).json();
  expect(saved).toMatchObject({ archivedAt: null, triage: { settled: true, reason: 'manual' } });
  const diagnostics = await openSettings(page, 'About');
  await diagnostics.getByRole('button', { name: 'Start investigation draft' }).click();
  await expect(requestBox(page)).toHaveValue(/^Corral diagnostics\n/);
  expect(page.url()).not.toBe(sessionUrl);
  await requestBox(page).fill('Editable diagnosis.');
  expect(corral.server.coordinator.listRuns()).toHaveLength(0);
  await page.goto(`${corral.server.url}/projects/${saved.projectId}`);
  await expect(page.getByText('Settled', { exact: true })).toBeVisible();
  await page.evaluate(async (id) => {
    const { csrfToken } = await (await fetch('/api/v1/session')).json();
    const response = await fetch(`/api/v1/sessions/${id}/entries`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
      body: JSON.stringify({ intent: 'next', text: 'Newly recorded request', state: 'refused' }),
    });
    if (!response.ok) throw new Error(`Fixture entry failed: ${response.status}`);
  }, sessionId);
  await expect(
    page.getByText('Active again · new failure', {
      exact: true,
    }),
  ).toBeVisible({ timeout: 12_000 });
});

async function settlePinned(page: Page, corral: Harness) {
  await corral.open('/');
  await newConversation(page);
  const endpoint = `${corral.server.url}/api/v1${new URL(page.url()).pathname}`;
  const session = async () => (await page.request.get(endpoint)).json();
  const action = async (name: string) => {
    await page
      .getByRole('banner')
      .getByRole('button', { name: /Actions for/ })
      .click();
    await page.getByRole('menuitem', { name, exact: true }).click();
  };
  await action('Pin');
  await expect.poll(session).toMatchObject({ pinned: true });
  await action('Settle');
  await expect(page.getByText('Settled · your choice', { exact: true })).toBeVisible();
  expect(await session()).toMatchObject({ pinned: false, triage: { settled: true } });
  return { action, session, endpoint };
}

test('unsettling from the title menu restores the previous pin', async ({ page, corral }) => {
  const { action, session } = await settlePinned(page, corral);
  await action('Unsettle');
  await expect(page.getByText('Settled · your choice', { exact: true })).toBeHidden();
  expect((await session()).pinned).toBe(true);
  expect(corral.errors).toEqual([]);
});

for (const failure of ['network error', 'revision conflict']) {
  test(`title undo retries with the correct pin state after a ${failure}`, async ({
    page,
    corral,
  }) => {
    const { action, session, endpoint } = await settlePinned(page, corral);
    const undo = `${endpoint}/triage/undo`;
    const writes: string[] = [];
    page.on('request', (request) => {
      if (request.url().startsWith(`${endpoint}/triage`)) writes.push(request.method());
    });
    const offline = failure === 'network error';
    await page.route(
      undo,
      (route) =>
        offline
          ? route.abort('failed')
          : route.continue({ postData: JSON.stringify({ expectedRevision: 1 }) }),
      { times: 1 },
    );
    await action('Unsettle');
    await expect(
      page.getByText('Could not update the conversation’s settled state.'),
    ).toBeVisible();
    expect(await session()).toMatchObject({ pinned: false, triage: { settled: true } });
    await action('Unsettle');
    await expect(page.getByText('Settled · your choice', { exact: true })).toBeHidden();
    expect((await session()).pinned).toBe(offline);
    expect(writes).toEqual(['POST', offline ? 'POST' : 'PATCH']);
    expect(corral.errors).toEqual([
      offline
        ? 'Failed to load resource: net::ERR_FAILED'
        : 'Failed to load resource: the server responded with a status of 409 (Conflict)',
    ]);
  });
}

test('deletion requires confirmation again for an attachment added in another tab', async ({
  page,
  context,
  corral,
}) => {
  await corral.open('/');
  await newConversation(page);
  const target = page.url();
  const endpoint = `${corral.server.url}/api/v1${new URL(target).pathname}`;
  const { sessionId, projectId } = await (await page.request.get(endpoint)).json();
  await page.goto(`${corral.server.url}/projects/${projectId}`);
  const row = page.getByTestId('app-sidebar').locator(`[data-session-row="${sessionId}"]`);
  await row.hover();
  await row.getByRole('button', { name: /Actions for/ }).click();
  await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const confirm = dialog.getByRole('button', { name: 'Delete conversation' });
  await expect(confirm).toBeEnabled();
  await expect(dialog).not.toContainText('Unsent input in this browser');
  const deletes: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'DELETE') deletes.push(request.url());
  });
  const peer = await context.newPage();
  const errors = watchErrors(peer);
  try {
    await peer.goto(target);
    await expect(requestBox(peer)).toBeVisible();
    await peer
      .locator('input[type=file][accept*=".txt"]')
      .first()
      .setInputFiles({
        name: 'note.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('Private notes'),
      });
    const attachment = peer.getByRole('button', { name: 'Remove note.txt' });
    await expect(attachment).toBeVisible();
    await expect(requestBox(peer)).toHaveValue('');
    await expect(row).toContainText('Draft');
    await confirm.focus();
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await expect(dialog.getByRole('alert')).toContainText('another tab');
    await expect(dialog).toContainText('Unsent input in this browser');
    await expect(dialog).toContainText('1 attachment');
    await expect(dialog).not.toContainText('Private notes');
    expect(deletes).toEqual([]);
    expect((await page.request.get(endpoint)).status()).toBe(200);
    await peer.reload();
    await expect(attachment).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await peer.close();
  }
  const removed = page.waitForResponse(
    (response) => response.url() === endpoint && response.request().method() === 'DELETE',
  );
  await confirm.click();
  expect((await removed).status()).toBe(204);
  await expect(dialog).toBeHidden();
  await expect(row).toHaveCount(0);
  expect(deletes).toEqual([endpoint]);
  expect((await page.request.get(endpoint)).status()).toBe(404);
  expect(corral.errors).toEqual([]);
});

test('a second conversation never takes over an attachment-only draft, even after reload', async ({
  page,
  corral,
}) => {
  await corral.open('/');
  await newConversation(page);
  const first = page.url();
  const box = requestBox(page);
  await box.evaluate((input) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', 'Draft evidence. '.repeat(1600));
    input.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }),
    );
  });
  const attachment = page.getByText('pasted-text.txt', { exact: true });
  await expect(attachment).toBeVisible();
  await expect(box).toHaveValue('');
  await page.reload();
  await expect(attachment).toBeVisible();
  await page
    .getByTestId('app-sidebar')
    .getByRole('link', { name: 'New conversation', exact: true })
    .click();
  await expect(page).not.toHaveURL(first);
  await expect(box).toHaveValue('');
  await expect(attachment).toHaveCount(0);
  const target = await (
    await page.request.get(`${corral.server.url}/api/v1${new URL(first).pathname}`)
  ).json();
  const row = page.getByTestId('app-sidebar').locator(`[data-session-row="${target.sessionId}"]`);
  await row.hover();
  await row.getByRole('button', { name: /Actions for/ }).click();
  await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText(target.title);
  await expect(dialog).toContainText('My project');
  await expect(dialog).toContainText('Unsent input in this browser');
  await expect(dialog).toContainText('1 attachment');
  await dialog.getByRole('button', { name: 'Keep conversation' }).click();
  await expect(dialog).toBeHidden();
  await expect(page).not.toHaveURL(first);
  await page.goto(first);
  await expect(attachment).toBeVisible();
  await expect(box).toHaveValue('');
  expect(corral.server.coordinator.listRuns()).toHaveLength(0);
  expect(corral.errors).toEqual([]);
});

test('archived sessions run only after explicit sending and stay archived', async ({
  page,
  corral,
}) => {
  await corral.open('/');
  await newConversation(page);
  await expect(requestBox(page)).toBeVisible();
  const sessionId = new URL(page.url()).pathname.split('/').at(-1) as string;
  const sidebarSession = page
    .getByTestId('app-sidebar')
    .locator(`[data-session-row] a[href="/sessions/${sessionId}"]`);
  await expect(sidebarSession).toBeVisible();
  await page
    .getByRole('banner')
    .getByRole('button', { name: /Actions for/ })
    .click();
  await page.getByRole('menuitem', { name: 'Archive', exact: true }).click();
  await expect(page.getByText('Sending a message keeps this conversation archived.')).toBeVisible();
  expect(corral.server.coordinator.listRuns()).toHaveLength(0);
  await requestBox(page).fill('A new request in this archived session');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(() => corral.server.coordinator.listRuns().length).toBe(1);
  const response = await page.request.get(`${corral.server.url}/api/v1/sessions/${sessionId}`);
  expect((await response.json()).archivedAt).toBeTruthy();
  await expect(sidebarSession).toHaveCount(0);
  await expect(page.getByText('Sending a message keeps this conversation archived.')).toBeVisible();
});

test.describe('sidebar triage outside a project', () => {
  let first: ReturnType<typeof Promise.withResolvers<void>>;
  let second: ReturnType<typeof Promise.withResolvers<void>>;
  let reached: ReturnType<typeof Promise.withResolvers<void>>;
  let reachedSecond: ReturnType<typeof Promise.withResolvers<void>>;
  test.use({
    agentReply: {
      reply: () => 'Scripted reply',
      beforeReply: (turn) => {
        if (turn === 1) {
          reached.resolve();
          return first.promise;
        }
        reachedSecond.resolve();
        return second.promise;
      },
    },
  });
  test.beforeEach(() => {
    first = Promise.withResolvers<void>();
    second = Promise.withResolvers<void>();
    reached = Promise.withResolvers<void>();
    reachedSecond = Promise.withResolvers<void>();
  });

  test('rejects Sidebar archive during a Run without stopping it, then allows archive', async ({
    page,
    corral,
  }, testInfo) => {
    try {
      await corral.open('/');
      await newConversation(page);
      const sessionPath = new URL(page.url()).pathname;
      const endpoint = `${corral.server.url}/api/v1${sessionPath}`;
      const sidebar = page.getByTestId('app-sidebar');
      const row = sidebar.locator('[data-session-row]').filter({
        has: page.locator(`a[href="${sessionPath}"]`),
      });
      const archive = async () => {
        await row.locator('[data-session-menu]').click();
        const mutation = page.waitForResponse(
          (response) => response.url() === endpoint && response.request().method() === 'PATCH',
        );
        await page.getByRole('menuitem', { name: 'Archive', exact: true }).click();
        return mutation;
      };
      const readSession = async () => (await (await page.request.get(endpoint)).json()).archivedAt;
      await requestBox(page).fill('Keep this Run active');
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      await reached.promise;
      const reply = await archive();
      expect(reply.status()).toBe(409);
      expect(await reply.json()).toMatchObject({ error: { code: 'RUN_ALREADY_ACTIVE' } });
      expect(await readSession()).toBeNull();
      const denial = sidebar.getByRole('alert').filter({
        hasText: 'This conversation still has active work. Wait for it to finish before archiving.',
      });
      await expect(denial).toBeVisible();
      expect(corral.server.coordinator.listRuns()[0]?.status).toBe('running');
      await sidebar.screenshot({ path: testInfo.outputPath('active-archive-denied.png') });
      first.resolve();
      await reachedSecond.promise;
      second.resolve();
      await expect.poll(() => corral.server.coordinator.listRuns()[0]?.status).toBe('succeeded');
      await expect(denial).toHaveCount(0);
      await sidebar.screenshot({ path: testInfo.outputPath('completed-archive-ready.png') });
      const branch = page.getByRole('button', { name: 'Edit in a branch', exact: true });
      await expect(branch).toHaveCount(1);
      expect((await archive()).ok()).toBe(true);
      await expect.poll(readSession).toBeTruthy();
      await expect(denial).toHaveCount(0);
      await expect(row).toHaveCount(0);
      const restore = page.getByRole('button', { name: 'Restore conversation', exact: true });
      await expect(restore).toBeVisible();
      await expect(branch).toHaveCount(0);
      await restore.press('Enter');
      await expect.poll(readSession).toBeNull();
      await expect(branch).toHaveCount(1);
      // Chromium also reports the deliberate HTTP refusal as a resource error.
      expect(corral.errors).toEqual([
        'Failed to load resource: the server responded with a status of 409 (Conflict)',
      ]);
    } finally {
      first.resolve();
      second.resolve();
    }
  });

  test('stays settled while its running Run goes on, and comes back when that Run fails', async ({
    page,
    corral,
  }) => {
    try {
      await corral.open('/');
      await newConversation(page);
      const sessionPath = new URL(page.url()).pathname;
      const sidebar = page.getByTestId('app-sidebar');
      const row = sidebar.locator(`[data-session-row] a[href="${sessionPath}"]`);
      await requestBox(page).fill('Keep this Run active');
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      await reached.promise;
      const [run] = corral.server.coordinator.listRuns();
      expect(run?.status).toBe('running');
      await page
        .getByRole('banner')
        .getByRole('button', { name: /Actions for/ })
        .click();
      await page.getByRole('menuitem', { name: 'Settle', exact: true }).click();
      await expect(page.getByText('Settled · your choice', { exact: true })).toBeVisible();
      await sidebar.locator('a[href="/inbox"]').click();
      await expect(page).toHaveURL(/\/inbox$/);
      await page.getByRole('button', { name: 'Hide the sidebar', exact: true }).click();
      const chats = sidebar.getByRole('link', { name: 'Chats', exact: true });
      await expect(chats).toHaveAttribute('aria-description', 'Conversations running');
      await expect(chats.locator('[data-activity="live"]')).toBeVisible();
      await expect(chats.locator('[data-count]')).toHaveCount(0);
      await chats.hover();
      await expect(
        page.getByRole('tooltip', { name: 'Chats · Conversations running', exact: true }),
      ).toBeVisible();
      await page.getByRole('button', { name: 'Show the sidebar', exact: true }).click();
      await openProject(page, 'My project');
      await expect(sidebar.getByRole('link', { name: 'My project', exact: true })).toBeVisible();
      await expect(row).toHaveCount(0);

      first.resolve();
      await reachedSecond.promise;
      expect(corral.server.coordinator.listRuns().map(({ status }) => status)).toEqual(['running']);
      // A running Run's progress is not stopped work (inbox.md): the conversation stays settled.
      const triage = async () =>
        (await (await page.request.get(`${corral.server.url}/api/v1${sessionPath}`)).json()).triage;
      expect(await triage()).toMatchObject({ settled: true });
      await expect(row).toHaveCount(0);

      // The Run failing is: the conversation comes back to the sidebar with that reason.
      second.reject(new Error('Provider failed'));
      await expect.poll(() => corral.server.coordinator.listRuns()[0]?.status).toBe('failed');
      await expect(row).toBeVisible({ timeout: 10_000 });
      expect(await triage()).toMatchObject({ settled: false, resurfaced: { reason: 'failure' } });
    } finally {
      first.resolve();
      second.resolve();
    }
  });
});

test('search scopes lead to explicit private search and group matching entries by session', async ({
  page,
  corral,
}) => {
  await corral.open('/');
  await newConversation(page);
  await expect(requestBox(page)).toBeVisible();
  const sessionId = new URL(page.url()).pathname.split('/').at(-1) as string;
  await page.evaluate(async (id) => {
    const { csrfToken } = await (await fetch('/api/v1/session')).json();
    // The first request supplies the searchable title. Only the next two contain the private term.
    for (const text of [
      'Gem catalogue',
      'Find the moonstone request',
      'A second moonstone request',
    ]) {
      const response = await fetch(`/api/v1/sessions/${id}/entries`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
        body: JSON.stringify({ intent: 'next', text, state: 'refused' }),
      });
      if (!response.ok) throw new Error(`Fixture entry failed: ${response.status}`);
    }
  }, sessionId);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Gem catalogue', exact: true })).toBeVisible();
  // The sidebar's search field opens the palette, which finds titles and purposes in the
  // scope it shows, and message and result text is a separate search at the end of its list.
  const { palette, input } = await openSidebarSearch(page);
  await input.fill('moonstone');
  const scope = palette.getByRole('group', { name: 'Find conversations in', exact: true });
  await expect(scope.getByRole('button', { name: 'My project', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await scope.getByRole('button', { name: 'All projects', exact: true }).click();
  await expect(scope.getByRole('button', { name: 'All projects', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await palette
    .getByRole('option', { name: 'Search all projects for “moonstone”', exact: true })
    .click();
  const dialog = page.getByRole('dialog', { name: 'All projects · Conversations and results' });
  await expect(dialog).toBeVisible();
  // The palette's chips showed the chosen scope; this search covers every project, and its
  // status line names what it searched (workbench.md: "고른 범위를 표시하고 … 세션·결과 검색은
  // 모든 프로젝트를 대상으로 하며 비공개 메시지·결과는 명시적으로 포함한 경우에만 찾는다").
  await expect(dialog.getByRole('status').first()).toHaveText('Metadata · 0 matches');
  await expect(
    dialog.getByRole('switch', { name: 'Include private messages and results' }),
  ).toHaveAttribute('aria-checked', 'false');
  await expect(
    dialog.getByText(
      'No title or purpose matches. Enable private messages and results to search their text.',
    ),
  ).toBeVisible();
  await dialog.getByRole('switch', { name: 'Include private messages and results' }).click();
  await expect(dialog.getByRole('status')).toHaveText('Private transcript · 2 matches');
  await expect(dialog.locator('mark')).toHaveCount(2);
  await expect(dialog.getByRole('heading', { level: 3 })).toHaveCount(1);
  await expect(dialog.getByRole('link')).toHaveCount(2);
  expect(corral.server.coordinator.listRuns()).toHaveLength(0);
  expect(corral.errors).toEqual([]);
});

test('primary icon controls expose tooltips on hover and keyboard focus', async ({
  page,
  corral,
}) => {
  await corral.open('/');
  await newConversation(page);
  await expect(requestBox(page)).toBeVisible();
  const sidebar = page.getByTestId('app-sidebar');
  const controls = [
    // The New conversation row already says what it does, so its tooltip holds only its shortcut
    // (workbench.md: "한 화면에서 같은 이름·상태·개수는 사이드바 탐색 밖에서 한 번만 보인다").
    [sidebar.getByRole('link', { name: 'New conversation', exact: true }), /^Ctrl\+Alt\+N$/],
    [sidebar.getByRole('button', { name: 'Hide the sidebar' }), /Hide the sidebar/],
    [page.getByRole('button', { name: 'Add to request', exact: true }), /Add to request/],
  ] as const;
  for (const [control, name] of controls) {
    await control.hover();
    await expect(page.getByRole('tooltip', { name })).toBeVisible();
    await page.mouse.move(700, 700);
    await page.keyboard.press('Tab');
    await control.focus();
    await expect(page.getByRole('tooltip', { name })).toBeVisible();
    await expect(control).toHaveAttribute('aria-describedby', /.+/);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('tooltip', { name })).toBeHidden();
  }
  await page.screenshot({ path: test.info().outputPath('session-controls.png') });
  expect(corral.errors).toEqual([]);
});
