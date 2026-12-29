import type { WorkSession } from '@corral/core';
import { defaultReply } from '@corral/testkit';
import type { Page } from '@playwright/test';
import {
  lastRunSucceeded,
  newConversation,
  newConversationFromSidebar,
  requestBox,
} from '../workbench.ts';
import { expect, type Harness, test } from './harness.ts';

let first: PromiseWithResolvers<void>;
let second: PromiseWithResolvers<void>;
let firstRun: string | undefined;

test.use({
  agentReply: {
    reply: defaultReply,
    beforeReply: (_, input) => {
      firstRun ??= input.runId;
      return (firstRun === input.runId ? first : second).promise;
    },
  },
});

test.beforeEach(() => {
  first = Promise.withResolvers();
  second = Promise.withResolvers();
  firstRun = undefined;
});

test.afterEach(() => {
  first.resolve();
  second.resolve();
});

async function open(page: Page, corral: Harness, running = true) {
  await corral.open('/');
  await newConversation(page);
  const session = new URL(page.url()).pathname;
  const input = requestBox(page);
  const stop = page.getByTestId('composer-stop');
  if (running) {
    await input.fill('First task');
    await input.press('Enter');
    await expect(input).toHaveValue('');
    await expect(input).toHaveAccessibleDescription('Message the agent working on this request');
    await expect(stop).toBeEnabled();
  }
  const entries = async () => {
    const response = await page.request.get(`${corral.server.url}/api/v1${session}`);
    expect(response.ok()).toBe(true);
    return ((await response.json()) as WorkSession).entries;
  };
  const statuses = () =>
    corral.server.coordinator
      .listRuns()
      .map((run) => run.status)
      .sort();
  return { input, stop, entries, statuses };
}

async function returnToConversation(page: Page, whileAway?: () => Promise<void>) {
  const session = new URL(page.url()).pathname;
  await newConversationFromSidebar(page);
  await expect.poll(() => new URL(page.url()).pathname).not.toBe(session);
  await expect(requestBox(page)).toHaveValue('');
  await whileAway?.();
  await page.getByTestId('app-sidebar').locator(`a[href*="${session}"]`).click();
  await expect.poll(() => new URL(page.url()).pathname).toBe(session);
}

const saves = '**/api/v1/sessions/*/entries';

test('a follow-up typed before the run list arrives stays bound when that run ends', async ({
  page,
  corral,
}) => {
  const { input, statuses, entries } = await open(page, corral, false);
  const release = Promise.withResolvers<void>();
  let held = false;
  await page.route('**/api/v1/runs', async (route) => {
    if (route.request().method() === 'GET' && statuses().length > 0) {
      held = true;
      await release.promise;
    }
    await route.continue();
  });
  try {
    await input.fill('First task');
    await input.press('Enter');
    await expect(input).toHaveValue('');
    await expect.poll(() => held).toBe(true);
    await input.fill('A follow-up for the first task');
    first.resolve();
    await expect.poll(statuses).toEqual(['succeeded']);
  } finally {
    release.resolve();
  }
  const newRequest = page.getByRole('button', { name: 'Send as new request', exact: true });
  await expect(newRequest).toBeVisible();
  await input.press('Enter');
  await expect(input).toHaveValue('A follow-up for the first task');
  expect(await entries()).toHaveLength(1);
  expect(statuses()).toEqual(['succeeded']);
  expect(corral.errors).toEqual([]);
});

test('moving a queued request preserves both drafts and queue order until all the files fit', async ({
  page,
  corral,
}) => {
  const { input, entries } = await open(page, corral);
  const attach = async (names: string[]) => {
    await page.getByRole('button', { name: 'Add to request', exact: true }).click();
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('menuitem', { name: 'Attach files', exact: true }).click();
    await (await chooser).setFiles(
      names.map((name) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(name) })),
    );
  };
  const files = page.getByRole('list', { name: 'Attachments' }).getByRole('listitem');
  const queued = ['one.txt', 'two.txt', 'three.txt'];
  const draft = ['four.txt', 'five.txt', 'six.txt'];
  await input.fill('Read these first');
  await attach(queued);
  await expect(files).toHaveText(queued);
  await input.press('Alt+Enter');
  await expect(input).toHaveValue('');
  await input.fill('Read this later');
  await input.press('Alt+Enter');
  await expect(input).toHaveValue('');
  const waiting = async () => (await entries()).filter((entry) => entry.state === 'queued');
  const before = await waiting();
  expect(before.map((entry) => entry.text)).toEqual(['Read these first', 'Read this later']);
  expect(before[0]?.attachments?.map((file) => file.name)).toEqual(queued);
  await input.fill('Keep my draft');
  await attach(draft);
  await expect(files).toHaveText(draft);
  const toggle = page.getByRole('button', { name: '2 messages queued' });
  const move = page.getByRole('button', { name: 'Move queued request to draft: Read these first' });
  await toggle.click();
  await move.click();
  await expect(
    page.getByRole('alert').filter({ hasText: 'Remove 1 from the draft' }),
  ).toBeVisible();
  await expect(move).toBeFocused();
  await expect(move).toBeEnabled();
  await page.reload();
  await expect(input).toHaveValue('Keep my draft');
  await expect(files).toHaveText(draft);
  expect(await waiting()).toEqual(before);
  await page.getByRole('button', { name: 'Remove six.txt' }).click();
  await toggle.click();
  await move.click();
  const merged = [...draft.slice(0, 2), ...queued];
  await expect(files).toHaveText(merged);
  await page.reload();
  await expect(input).toHaveValue('Keep my draft\n\nRead these first');
  await expect(files).toHaveText(merged);
  expect(await waiting()).toEqual([before[1]]);
  expect(corral.errors).toEqual([]);
});

test('a delayed edit receipt restores one queued message to its own conversation after a round trip', async ({
  page,
  corral,
}) => {
  const { input, entries, statuses } = await open(page, corral);
  await input.fill('Queued for editing');
  await input.press('Alt+Enter');
  await expect(input).toHaveValue('');
  const edit = page.getByRole('button', {
    name: 'Move queued request to draft: Queued for editing',
  });
  await expect(edit).toBeEnabled();
  const writing = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let changes = 0;
  await page.route(`${saves}/*`, async (route) => {
    if (route.request().method() !== 'PATCH') return route.continue();
    changes++;
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    writing.resolve();
    await release.promise;
    await route.abort('failed');
  });
  try {
    await input.fill('My draft');
    await edit.click();
    await writing.promise;
    await expect(input).toHaveValue('My draft');
    await returnToConversation(page);
    await expect(input).toHaveValue('My draft');
    await input.fill('My updated draft');
    await input.press('Enter');
    await expect(input).toHaveValue('My updated draft');
  } finally {
    release.resolve();
  }
  await expect(input).toHaveValue('My updated draft\n\nQueued for editing');
  await expect(edit).toHaveCount(0);
  await expect(input).toHaveAccessibleDescription(/next request/i);
  expect(changes).toBe(1);
  expect(statuses()).toEqual(['running']);
  expect((await entries()).at(-1)?.dismissal).toMatchObject({ by: 'person', reason: 'edited' });
  expect(corral.errors).toEqual(['Failed to load resource: net::ERR_FAILED']);
});

test('a delayed queue move preserves the draft edited in another tab and restores once', async ({
  page,
  corral,
}) => {
  const { input, entries } = await open(page, corral);
  await input.fill('Queued for review');
  await input.press('Alt+Enter');
  await expect(input).toHaveValue('');
  await input.fill('Original draft');
  const other = await page.context().newPage();
  const dismissed = Promise.withResolvers<void>();
  const reply = Promise.withResolvers<void>();
  await page.route(`${saves}/*`, async (route) => {
    if (route.request().method() !== 'PATCH') return route.continue();
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    dismissed.resolve();
    await reply.promise;
    await route.fulfill({ response });
  });
  try {
    await other.goto(page.url());
    const otherInput = requestBox(other);
    await expect(otherInput).toHaveValue('Original draft');
    await page
      .getByRole('button', { name: 'Move queued request to draft: Queued for review' })
      .click();
    await dismissed.promise;
    await otherInput.fill('Newer draft');
    await expect(otherInput).toHaveValue('Newer draft');
    reply.resolve();
    const restore = page.getByRole('button', { name: 'Add to draft', exact: true });
    await expect(restore).toBeVisible();
    const notice = page.getByRole('alert').filter({ has: restore });
    await expect(notice).toContainText('The draft changed in another window');
    await expect(input).toHaveValue('Original draft');
    await restore.click();
    await expect(notice).toContainText(
      'Both drafts and the request held in this tab are unchanged',
    );
    await expect(restore).toBeFocused();
    await expect(input).toHaveValue('Original draft');
    await expect(otherInput).toHaveValue('Newer draft');
    await page.reload();
    await expect(input).toHaveValue('Newer draft\n\nQueued for review');
    await expect(restore).toHaveCount(0);
    await page.reload();
    await expect(input).toHaveValue('Newer draft\n\nQueued for review');
    expect((await entries()).at(-1)?.dismissal).toMatchObject({ by: 'person', reason: 'edited' });
    expect(corral.errors).toEqual([]);
  } finally {
    reply.resolve();
    await other.close();
  }
});

test('a queue change refused while away stays with its conversation', async ({ page, corral }) => {
  const { input } = await open(page, corral);
  await input.fill('Review later');
  await input.press('Alt+Enter');
  await expect(input).toHaveValue('');
  const writing = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route(`${saves}/*`, async (route) => {
    if (route.request().method() !== 'PATCH') return route.continue();
    writing.resolve();
    await release.promise;
    await route.fulfill({
      status: 409,
      json: { error: { code: 'REVISION_CONFLICT', message: 'Changed' } },
    });
  });
  try {
    await page.getByRole('button', { name: 'Remove queued request: Review later' }).click();
    await writing.promise;
    await returnToConversation(page, async () => {
      const response = page.waitForResponse(
        (res) => res.request().method() === 'PATCH' && res.status() === 409,
      );
      release.resolve();
      await response;
      await expect(page.getByText(/The queued request changed/)).toBeHidden();
    });
    await expect(page.getByText(/The queued request changed/)).toBeVisible();
  } finally {
    release.resolve();
  }
  expect(corral.errors).toEqual([
    'Failed to load resource: the server responded with a status of 409 (Conflict)',
  ]);
});

for (const stage of ['queued', 'running', 'finished'] as const) {
  for (const queued of [true, false]) {
    if (!queued && stage === 'queued') continue;
    test(`Check request recovers a ${queued ? 'queued' : 'direct'} submission while ${stage}`, async ({
      page,
      corral,
    }) => {
      const { input, stop, entries, statuses } = await open(page, corral, queued);
      const posted: string[] = [];
      await page.route(queued ? saves : '**/api/v1/runs', async (route) => {
        const request = route.request();
        if (request.method() !== 'POST') return route.continue();
        const body = request.postDataJSON();
        if (queued && body.state !== 'queued') return route.continue();
        posted.push(body.commandId);
        if (posted.length > 1) return route.continue();
        const response = await route.fetch();
        expect(response.status()).toBe(201);
        await route.abort('failed');
      });
      await input.fill('Recover this request');
      await input.press(queued ? 'Alt+Enter' : 'Enter');
      const retry = page
        .getByTestId('refusal')
        .getByRole('button', { name: 'Check request', exact: true });
      await expect(retry).toBeVisible();
      await expect(input).toHaveValue('Recover this request');
      expect(posted).toHaveLength(1);
      if (queued && stage !== 'queued') first.resolve();
      if (stage === 'finished') {
        first.resolve();
        second.resolve();
      }
      const done = queued ? ['succeeded', 'succeeded'] : ['succeeded'];
      if (stage === 'queued') {
        expect((await entries()).at(-1)).toMatchObject({ commandId: posted[0], state: 'queued' });
      } else if (stage === 'running') {
        await expect.poll(statuses).toEqual(queued ? ['running', 'succeeded'] : ['running']);
        await expect(stop).toBeEnabled();
      } else {
        await expect.poll(statuses).toEqual(done);
        await expect(stop).toHaveCount(0);
      }
      await retry.click();
      await expect(input).toHaveValue('');
      await expect(retry).toHaveCount(0);
      first.resolve();
      second.resolve();
      await expect.poll(statuses).toEqual(done);
      const saved = await entries();
      expect(saved).toHaveLength(done.length);
      expect(saved.at(-1)).toMatchObject({
        intent: queued ? 'queue' : 'next',
        commandId: posted[0],
        state: 'started',
      });
      expect(posted).toHaveLength(1);
      for (const run of corral.server.coordinator.listRuns()) {
        expect(corral.server.coordinator.getSnapshot(run.runId).projection.directives).toEqual({});
      }
      expect(corral.errors.filter((message) => !message.includes('net::ERR_FAILED'))).toEqual([]);
    });
  }
}

async function checkEnlargedRecovery(page: Page, diagnostics: boolean) {
  await page.setViewportSize({ width: 320, height: 844 });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  const alert = page.getByTestId('refusal');
  if (diagnostics) {
    await alert.locator('summary').press('Enter');
    await expect(alert.locator('details p')).toBeVisible();
  }
  const check = alert.getByRole('button', { name: 'Check request', exact: true });
  await check.scrollIntoViewIfNeeded();
  await expect(check).toBeInViewport({ ratio: 1 });
  await expect
    .poll(() =>
      alert.evaluate((el) =>
        [el, ...el.querySelectorAll('p, summary, button')].every(
          (item) => item.scrollWidth <= item.clientWidth + 1,
        ),
      ),
    )
    .toBe(true);
}

for (const lost of ['start', 'entry', 'queue', 'edited'] as const) {
  test(`a reload after losing the ${lost} reply recovers only the original submission`, async ({
    page,
    corral,
  }) => {
    const queued = lost === 'queue';
    const { input, entries, statuses } = await open(page, corral, queued);
    const starts: string[] = [];
    const records: string[] = [];
    const directives: string[] = [];
    page.on('request', (req) => {
      if (req.method() !== 'POST') return;
      const path = new URL(req.url()).pathname;
      if (path === '/api/v1/runs') starts.push(req.postDataJSON().commandId);
      if (path.endsWith('/entries')) records.push(req.postDataJSON().commandId);
      if (path.endsWith('/commands') && req.postDataJSON().type === 'steer')
        directives.push(req.postDataJSON().commandId);
    });
    const atStart = lost === 'start' || lost === 'edited';
    const path = atStart ? '**/api/v1/runs' : saves;
    await page.route(path, async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      await page.unroute(path);
      const response = await route.fetch();
      expect(response.status()).toBe(201);
      await route.abort('failed');
    });
    const original = 'Review the release notes';
    await input.fill(original);
    await input.press(queued ? 'Alt+Enter' : 'Enter');
    const recovery = page.getByTestId('refusal');
    await expect(recovery).toBeVisible();
    const id = queued ? records[0] : starts[0];
    expect(id).toBeTruthy();
    if (lost === 'entry') {
      first.resolve();
      await expect.poll(statuses).toEqual(['succeeded']);
      await checkEnlargedRecovery(page, true);
    }
    const expected = lost === 'edited' ? `${original}!` : original;
    if (lost === 'edited') await input.fill(expected);
    await page.reload();
    await expect(input).toHaveValue(expected);
    await expect(recovery).toBeVisible();
    if (lost === 'entry') await checkEnlargedRecovery(page, false);
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toHaveCount(0);
    expect(starts).toEqual(queued ? [] : [id]);
    expect(records).toEqual(atStart ? [] : [id]);
    if (lost === 'entry' || queued)
      await recovery.getByRole('button', { name: 'Check request', exact: true }).click();
    else await input.press('Enter');
    await expect(recovery).toHaveCount(0);
    await expect(input).toHaveValue(lost === 'edited' ? expected : '');
    await expect
      .poll(async () => (await entries()).at(-1))
      .toMatchObject({
        commandId: id,
        text: original,
        intent: queued ? 'queue' : 'next',
        state: queued ? 'queued' : 'started',
      });
    expect(await entries()).toHaveLength(queued ? 2 : 1);
    expect(starts).toEqual(queued ? [] : [id]);
    expect(records).toEqual([id]);
    expect(directives).toEqual([]);
    expect(statuses()).toEqual([lost === 'entry' ? 'succeeded' : 'running']);
    expect(corral.errors).toEqual(['Failed to load resource: net::ERR_FAILED']);
  });
}

test('after a reload a failed receipt lookup holds the original command until a successful check', async ({
  page,
  corral,
}) => {
  const { input, entries, statuses } = await open(page, corral, false);
  const attempts: string[] = [];
  const checked: string[] = [];
  await page.route('**/api/v1/runs', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    attempts.push(route.request().postDataJSON().commandId);
    if (attempts.length === 1) return route.abort('failed');
    await route.continue();
  });
  await page.route('**/api/v1/start-commands/*', async (route) => {
    checked.push(new URL(route.request().url()).pathname.slice('/api/v1/start-commands/'.length));
    if (checked.length === 1) return route.abort('failed');
    await route.continue();
  });
  const text = 'Check the original command';
  await input.fill(text);
  await input.press('Enter');
  const retry = page.getByRole('button', { name: 'Check request', exact: true });
  await expect(retry).toBeVisible();
  await page.reload();
  await retry.click();
  await expect.poll(() => checked.length).toBe(1);
  await expect(retry).toBeEnabled();
  await expect(input).toHaveValue(text);
  expect(attempts).toHaveLength(1);
  expect(statuses()).toHaveLength(0);
  await page.reload();
  await retry.click();
  await expect(input).toHaveValue('');
  const id = attempts[0];
  expect(checked).toEqual([id, id]);
  expect(attempts).toEqual([id, id]);
  expect(statuses()).toEqual(['running']);
  expect(await entries()).toMatchObject([{ commandId: id, text, state: 'started' }]);
  await page.reload();
  await expect(input).toHaveValue('');
  await expect(retry).toHaveCount(0);
  expect(corral.errors).toEqual([
    'Failed to load resource: net::ERR_FAILED',
    'Failed to load resource: net::ERR_FAILED',
    'Failed to load resource: the server responded with a status of 404 (Not Found)',
  ]);
});

test('a newer draft in another tab prevents a missing request from being sent by the original tab', async ({
  page,
  corral,
}) => {
  const { input, statuses, entries } = await open(page, corral, false);
  const attempts: string[] = [];
  await page.route('**/api/v1/runs', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    attempts.push(route.request().postDataJSON().commandId);
    if (attempts.length === 1) return route.abort('failed');
    await route.continue();
  });
  await input.fill('First draft');
  await input.press('Enter');
  const check = page.getByRole('button', { name: 'Check request', exact: true });
  await expect(check).toBeEnabled();
  const peer = await page.context().newPage();
  try {
    await peer.goto(page.url());
    const other = requestBox(peer);
    await expect(other).toHaveValue('First draft');
    await other.fill('Replacement draft');
    await peer.reload();
    await expect(other).toHaveValue('Replacement draft');
    const lookup = page.waitForResponse(`**/api/v1/start-commands/${attempts[0]}`);
    await check.click();
    expect((await lookup).status()).toBe(404);
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
    expect(attempts).toHaveLength(1);
    expect(statuses()).toEqual([]);
    expect(await entries()).toEqual([]);
    await page.reload();
    await expect(input).toHaveValue('Replacement draft');
    await expect(check).toHaveCount(0);
    expect(corral.errors).toEqual([
      'Failed to load resource: net::ERR_FAILED',
      'Failed to load resource: the server responded with a status of 404 (Not Found)',
    ]);
  } finally {
    await peer.close();
  }
});

test('a committed start survives a reload in flight and never consumes a newer identical draft from another tab', async ({
  page,
  corral,
}) => {
  const { input, statuses, entries } = await open(page, corral, false);
  const posted: string[] = [];
  const committed = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route('**/api/v1/runs', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    posted.push(route.request().postDataJSON().commandId);
    const response = await route.fetch();
    expect(response.status()).toBe(201);
    committed.resolve();
    await release.promise;
    await route.fulfill({ response }).catch(() => undefined);
  });
  const text = 'Repeat this intentionally';
  const peer = await page.context().newPage();
  try {
    await input.fill(text);
    await input.press('Enter');
    await committed.promise;
    await peer.goto(page.url());
    const other = requestBox(peer);
    await expect(other).toHaveValue(text);
    await expect(peer.getByTestId('refusal')).toHaveCount(0);
    await other.fill(`${text} revised`);
    await other.fill(text);
    await page.reload();
    await expect(input).toHaveValue(text);
    await expect(page.getByRole('button', { name: 'Check request' })).toBeEnabled();
    await input.press('Enter');
    await expect.poll(entries).toMatchObject([{ commandId: posted[0], state: 'started', text }]);
    await expect(page.getByTestId('refusal')).toHaveCount(0);
    await expect(input).toHaveValue(text);
    await peer.reload();
    await expect(other).toHaveValue(text);
    expect(posted).toHaveLength(1);
    expect(statuses()).toEqual(['running']);
    expect(corral.errors).toEqual([]);
  } finally {
    release.resolve();
    await peer.close();
  }
});

test('a conflict after a lost withdrawal ends confirmation and keeps the draft', async ({
  page,
  corral,
}) => {
  const { input, entries } = await open(page, corral);
  const saved = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route(saves, async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    const response = await route.fetch();
    expect(response.status()).toBe(201);
    saved.resolve();
    await release.promise;
    await route.fulfill({ response }).catch(() => undefined);
  });
  await page.route('**/api/v1/runs/*/cancel', (route) => route.abort('failed'), { times: 1 });
  const draft = 'Withdraw before editing elsewhere';
  try {
    await input.fill(draft);
    await input.press('Alt+Enter');
    await saved.promise;
    await page.getByRole('button', { name: 'Cancel request', exact: true }).click();
    const check = page.getByRole('button', { name: 'Check cancellation', exact: true });
    await expect(check).toBeVisible();
    const entry = (await entries()).at(-1);
    if (entry?.state !== 'queued') throw new Error('Missing saved request');
    const changed = await page.evaluate(async (entryId) => {
      const { csrfToken } = await (await fetch('/api/v1/session')).json();
      return (
        await fetch(`/api/v1${location.pathname}/entries/${entryId}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
          body: JSON.stringify({
            state: 'dismissed',
            dismissal: { by: 'person', reason: 'edited' },
          }),
        })
      ).ok;
    }, entry.entryId);
    expect(changed).toBe(true);
    await check.click();
    await expect(page.getByText(/Could not cancel this queued request/)).toBeVisible();
    await expect(check).toHaveCount(0);
    await expect(input).toHaveValue(draft);
    expect((await entries()).at(-1)?.dismissal).toEqual({ by: 'person', reason: 'edited' });
    expect(corral.errors).toEqual([
      'Failed to load resource: net::ERR_FAILED',
      'Failed to load resource: the server responded with a status of 409 (Conflict)',
    ]);
  } finally {
    release.resolve();
  }
});

for (const phase of ['preparing', 'in flight', 'saved', 'unconfirmed', 'started'] as const) {
  test(`Cancel request reconciles a queued save when ${phase}`, async ({ page, corral }) => {
    const { input, stop, entries, statuses } = await open(page, corral);
    const hold = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    const delivered = Promise.withResolvers<number>();
    const cancellations: { url: string; body: unknown }[] = [];
    const savesSent: string[] = [];
    page.on('request', (request) => {
      if (request.method() !== 'POST') return;
      if (request.url().endsWith('/entries') && request.postDataJSON().state === 'queued')
        savesSent.push(request.postDataJSON().commandId);
      if (request.url().endsWith('/cancel'))
        cancellations.push({ url: request.url(), body: request.postDataJSON() });
    });
    await page.route(phase === 'preparing' ? '**/api/v1/runs/prepare' : saves, async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      const saved = phase === 'in flight' ? null : await route.fetch();
      entered.resolve();
      await hold.promise;
      // Deliver even the cancelled POST, as a proxy can do after a client disconnects.
      const response = saved ?? (await route.fetch());
      delivered.resolve(response.status());
      await route.fulfill({ response }).catch(() => undefined);
    });
    if (phase === 'unconfirmed') {
      await page.route(
        '**/api/v1/runs/*/cancel',
        async (route) => {
          const response = await route.fetch();
          expect(response.ok()).toBe(true);
          await route.abort('failed');
        },
        { times: 1 },
      );
    }
    const withdrawal = Promise.withResolvers<void>();
    const checkWhileAway = Promise.withResolvers<void>();
    if (phase === 'started') {
      await page.route('**/api/v1/runs/*/cancel', async (route) => {
        const response = await route.fetch();
        withdrawal.resolve();
        await checkWhileAway.promise;
        await route.fulfill({ response });
      });
    }
    const cancel = page.getByRole('button', { name: 'Cancel request', exact: true });
    await input.fill('Withdraw this queued request');
    await input.press('Alt+Enter');
    try {
      await entered.promise;
      if (phase === 'started') {
        first.resolve();
        await expect.poll(statuses).toEqual(['running', 'succeeded']);
      }
      if (phase === 'saved') {
        await returnToConversation(page);
        await expect(input).toHaveValue('Withdraw this queued request');
        await expect(cancel).toBeVisible();
        await input.press('Enter');
        await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
      }
      await cancel.click();
      await expect(cancel).toHaveCount(0);
      if (phase === 'unconfirmed') {
        await expect(input).toHaveValue('Withdraw this queued request');
        await expect(page.getByText(/Cancellation hasn’t been confirmed/)).toBeVisible();
        await returnToConversation(page);
        const check = page.getByRole('button', { name: 'Check cancellation', exact: true });
        await expect(check).toBeVisible();
        await page.reload();
        await expect(input).toHaveValue('Withdraw this queued request');
        await expect(check).toBeVisible();
        await expect(page.getByRole('button', { name: 'Send', exact: true })).toHaveCount(0);
        await check.click();
      }
      if (phase === 'started') {
        await withdrawal.promise;
        await returnToConversation(page, async () => {
          const response = page.waitForResponse('**/api/v1/runs/*/cancel');
          checkWhileAway.resolve();
          await response;
          await expect(page.getByText(/This request already started/)).toBeHidden();
        });
        await expect(
          page.getByText(/This request already started.*Stop in the composer/),
        ).toBeVisible();
        const startedId = (await entries())[1]?.runId;
        expect(startedId).toBeTruthy();
        const view = page.getByRole('button', { name: 'View record', exact: true });
        await expect(view).toBeVisible();
        await view.click();
        await expect.poll(() => new URL(page.url()).searchParams.get('run')).toBe(startedId);
        await expect(input).toHaveValue('');
        await expect(stop).toBeEnabled();
      } else {
        if (phase !== 'preparing')
          await expect(page.getByText(/Queued request cancelled/)).toBeVisible();
        await expect(input).toHaveValue('Withdraw this queued request');
        expect(statuses()).toEqual(['running']);
      }
    } finally {
      checkWhileAway.resolve();
      hold.resolve();
    }
    expect(await delivered.promise).toBe(
      phase === 'preparing' ? 200 : phase === 'in flight' ? 409 : 201,
    );
    expect(savesSent).toHaveLength(phase === 'preparing' ? 0 : 1);
    expect(cancellations).toHaveLength(phase === 'preparing' ? 0 : phase === 'unconfirmed' ? 2 : 1);
    if (phase !== 'preparing') {
      expect(cancellations[0]?.url).toContain(`/runs/${savesSent[0]}/cancel`);
      expect(cancellations[0]?.body).toMatchObject({ queueRevision: expect.any(String) });
    }
    if (phase === 'unconfirmed') expect(cancellations[1]).toEqual(cancellations[0]);
    first.resolve();
    second.resolve();
    await expect
      .poll(statuses)
      .toEqual(phase === 'started' ? ['succeeded', 'succeeded'] : ['succeeded']);
    const saved = await entries();
    for (const run of corral.server.coordinator.listRuns())
      expect(corral.server.coordinator.getSnapshot(run.runId).projection.directives).toEqual({});
    if (phase === 'preparing' || phase === 'in flight') expect(saved).toHaveLength(1);
    else {
      expect(saved).toHaveLength(2);
      expect(saved[1]).toMatchObject({
        commandId: savesSent[0],
        ...(phase === 'started'
          ? { state: 'started' }
          : { state: 'dismissed', dismissal: { by: 'person', reason: 'removed' } }),
      });
    }
    expect(
      corral.errors.filter(
        (error) => phase !== 'unconfirmed' || !error.includes('net::ERR_FAILED'),
      ),
    ).toEqual([]);
  });
}

for (const reducedMotion of ['no-preference', 'reduce'] as const) {
  test(`Stop takes the first click after erasing a draft with motion ${reducedMotion}`, async ({
    page,
    corral,
  }) => {
    await page.emulateMedia({ reducedMotion });
    const { input, stop, statuses } = await open(page, corral);
    const run = corral.server.coordinator.listRuns()[0];
    if (!run) throw new Error('Active run missing');
    const cancelled: string[] = [];
    page.on('request', (request) => {
      if (request.method() !== 'POST' || !request.url().endsWith('/commands')) return;
      const command = request.postDataJSON();
      if (command.type === 'cancel') cancelled.push(command.runId);
    });
    const stopX = await stop.evaluate((el) => el.getBoundingClientRect().x);
    await input.fill('a');
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
    await expect(page.getByTestId('activity-bar').getByTestId('composer-stop')).toHaveCount(0);
    const bounds = await stop.boundingBox();
    expect(bounds?.x).toBe(stopX);
    if (!bounds) throw new Error('Stop has no hit area');
    await input.press('Backspace');
    // Locator.click would wait for an accidentally disabled button.
    await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await expect.poll(() => cancelled).toEqual([run.runId]);
    await expect.poll(statuses).toEqual(['cancelling']);
    first.resolve();
    await expect.poll(statuses).toEqual(['cancelled']);
    expect(corral.errors).toEqual([]);
  });
}

test.describe('references held for a new request', () => {
  test.use({ investigations: true });

  test('steering by Send and Enter keeps the chosen result and run across reloads', async ({
    page,
    corral,
  }) => {
    const { input, entries } = await open(page, corral, false);
    first.resolve();
    await input.fill('Collect two sources');
    await input.press('Enter');
    await expect(lastRunSucceeded(page)).toBeVisible();
    await input.fill('Check the report');
    await input.press('Enter');
    await expect(input).toHaveAccessibleDescription('Message the agent working on this request');
    const options = page.getByRole('listbox', { name: 'References' }).getByRole('option');
    const chips = page.getByRole('list', { name: 'References' }).getByRole('button');
    const readRefs = () =>
      page.evaluate(() => {
        const id = location.pathname.split('/').at(-1);
        const draft = JSON.parse(localStorage.getItem(`corral:session-draft:${id}`) ?? '{}');
        return draft.references.map((item: { reference: unknown }) => item.reference);
      });
    await input.fill('Check @findings');
    await options
      .filter({ hasText: /findings v1 · Run #1/ })
      .first()
      .click();
    await expect(chips).toHaveCount(1);
    const result = await readRefs();
    expect(result).toMatchObject([
      { kind: 'result', runId: firstRun, artifactVersionId: expect.any(String) },
    ]);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(input).toHaveValue('');
    await expect(chips).toHaveCount(1);
    await page.reload();
    await expect(chips).toHaveCount(1);
    expect(await readRefs()).toEqual(result);
    await input.fill('Compare @Run');
    await options.filter({ hasText: /^Run #1/ }).click();
    await expect(chips).toHaveCount(2);
    await input.press('Enter');
    await expect(input).toHaveValue('');
    await expect(chips).toHaveCount(2);
    await page.reload();
    await expect(chips).toHaveCount(2);
    const expected = [...result, { kind: 'run', runId: firstRun }];
    expect(await readRefs()).toEqual(expected);
    const sent = (await entries()).filter((entry) => entry.intent === 'steer');
    expect(sent).toHaveLength(2);
    for (const entry of sent) expect(entry.references).toBeUndefined();
    second.resolve();
    await expect(lastRunSucceeded(page)).toBeVisible();
    await input.fill('Use both sources');
    const start = page.waitForRequest(
      (request) => request.method() === 'POST' && request.url().endsWith('/api/v1/runs'),
    );
    await input.press('Enter');
    expect((await start).postDataJSON().references).toEqual(expected);
    await expect(input).toHaveValue('');
    await expect(chips).toHaveCount(0);
    expect((await entries()).at(-1)).toMatchObject({
      intent: 'next',
      state: 'started',
      references: expected,
    });
    expect(corral.errors).toEqual([]);
  });
});

test('a slow steering receipt keeps Stop usable and the next draft editable', async ({
  page,
  corral,
}) => {
  const { input, stop, statuses } = await open(page, corral);
  const hold = Promise.withResolvers<void>();
  const accepted = Promise.withResolvers<void>();
  const posted: string[] = [];
  await page.route('**/api/v1/runs/*/commands', async (route) => {
    const command = route.request().postDataJSON();
    if (command?.type !== 'steer') return route.continue();
    posted.push(command.commandId);
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    accepted.resolve();
    await hold.promise;
    await route.fulfill({ response });
  });
  const confirming = page.getByRole('status').filter({ hasText: 'Confirming message receipt…' });
  try {
    await input.fill('Send a message during this run');
    await input.press('Enter');
    await accepted.promise;
    await expect(confirming).toBeVisible();
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toHaveAttribute(
      'aria-busy',
      'true',
    );
    await expect(stop).toBeEnabled();
    await input.fill('Later draft');
    await input.press('Enter');
    await expect(confirming).toBeVisible();
    expect(posted).toHaveLength(1);
  } finally {
    hold.resolve();
  }
  await expect(confirming).toHaveCount(0);
  await expect(input).toHaveValue('Later draft');
  first.resolve();
  await expect.poll(statuses).toEqual(['succeeded']);
  expect(posted).toHaveLength(1);
  expect(corral.errors).toEqual([]);
});

test('only an undelivered message can start a new request and it waits for the current run', async ({
  page,
  corral,
}) => {
  const { input, stop, entries, statuses } = await open(page, corral);
  await input.fill('Recheck the entry');
  await input.press('Enter');
  await expect(input).toHaveValue('');
  await expect(page.getByTestId(/^entry-/).filter({ hasText: 'Recheck the entry' })).toHaveCount(1);
  const message = (await entries()).at(-1);
  if (message?.intent !== 'steer') throw new Error('Missing instruction');
  const line = page.getByTestId(`entry-${message.entryId}`).getByTestId('entry-status');
  const resend = line.getByRole('button', { name: 'Send again', exact: true });
  await stop.click();
  await expect.poll(statuses).toEqual(['cancelling']);
  first.resolve();
  await expect.poll(statuses).toEqual(['cancelled']);
  await expect(line).toContainText('Not delivered');
  await expect(resend).toBeEnabled();
  await input.fill('Work separately');
  await input.press('Enter');
  await expect.poll(statuses).toEqual(['cancelled', 'running']);
  await expect(resend).toBeDisabled();
  await expect(line).toContainText('Available when the current request ends');
  second.resolve();
  await expect.poll(statuses).toEqual(['cancelled', 'succeeded']);
  await expect(resend).toBeEnabled();
  await resend.click();
  await expect.poll(statuses).toEqual(['cancelled', 'succeeded', 'succeeded']);
  await expect
    .poll(async () => (await entries()).at(-1))
    .toMatchObject({ intent: 'next', text: message.text, state: 'started' });
  expect(corral.errors).toEqual([]);
});

test.describe('a model request with no handoff report', () => {
  test.use({
    agentReply: {
      reply: defaultReply,
      script: async (_input, host) => {
        const { modelCallId } = await host.prepareModelRequest();
        await host.modelRequestDispatched?.(modelCallId);
        await first.promise;
        await host.observe({
          kind: 'model_completed',
          modelCallId,
          text: 'First step.',
          usage: { inputTokens: 20, outputTokens: 10 },
        });
        await host.prepareModelRequest();
        await second.promise;
        return { outcome: 'cancelled' };
      },
    },
  });
  test('an unconfirmed message opens its original execution and offers no resend', async ({
    page,
    corral,
  }) => {
    const { input, stop, entries, statuses } = await open(page, corral);
    await input.fill('Check this message');
    await input.press('Enter');
    await expect(input).toHaveValue('');
    await expect(page.getByTestId(/^entry-/).filter({ hasText: 'Check this message' })).toHaveCount(
      1,
    );
    const message = (await entries()).at(-1);
    if (!message?.runId || !message.executionId || message.intent !== 'steer')
      throw new Error('Missing instruction');
    const runId = message.runId;
    const delivery = () =>
      Object.values(corral.server.coordinator.getSnapshot(runId).projection.directives).map(
        (d) => d.status,
      );
    first.resolve();
    await expect.poll(delivery).toEqual(['attached_to_request']);
    await stop.click();
    await expect.poll(statuses).toEqual(['cancelling']);
    second.resolve();
    await expect.poll(statuses).toEqual(['cancelled']);
    expect(delivery()).toEqual(['delivery_unknown']);
    const line = page.getByTestId(`entry-${message.entryId}`).getByTestId('entry-status');
    await expect(line.getByRole('button', { name: 'Send again', exact: true })).toHaveCount(0);
    await expect(line.getByText('Delivery not confirmed', { exact: true })).toBeVisible();
    const inspect = line.getByRole('button', { name: 'View the original run record', exact: true });
    await expect(inspect).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(inspect).toBeInViewport({ ratio: 1 });
    await expect(line.getByText('Delivery not confirmed', { exact: true })).toBeVisible();
    await inspect.click();
    await expect
      .poll(() => Object.fromEntries(new URL(page.url()).searchParams))
      .toMatchObject({ panel: 'run', run: runId, execution: message.executionId });
    expect(statuses()).toEqual(['cancelled']);
    expect(corral.errors).toEqual([]);
  });
});
