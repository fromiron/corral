import { fauxAssistantMessage } from '@corral/server/testing';
import type { Page } from '@playwright/test';
import { newConversation, openAllProjects, requestBox } from '../workbench.ts';
import { expect, type Harness, test } from './harness.ts';

async function write(page: Page, path: string, method: string, body?: unknown) {
  return page.evaluate(
    async ({ path, method, body }) => {
      const { csrfToken } = await fetch('/api/v1/session').then((r) => r.json());
      const response = await fetch(`/api/v1${path}`, {
        method,
        headers: {
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          'x-corral-csrf': csrfToken,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      if (!response.ok) throw new Error(`${method} ${path}: ${response.status}`);
      return response.status === 204 ? null : response.json();
    },
    { path, method, body },
  );
}

async function openSession(page: Page, corral: Harness) {
  await corral.open('/');
  await newConversation(page);
  await expect(page).toHaveURL(/\/sessions\/session_/);
  await expect(page.getByRole('button', { name: /^Model(: .+)?$/ })).toBeVisible();
  return new URL(page.url()).pathname.split('/').at(-1) ?? '';
}

test.use({ live: true, codexLogin: true, reasoningApi: true });

test('Start now shows a disconnected model on the queued request and keeps the current draft', async ({
  page,
  corral,
}) => {
  const sessionId = await openSession(page, corral);
  const { revision } = await write(page, `/sessions/${sessionId}`, 'GET');
  await write(page, `/sessions/${sessionId}`, 'PATCH', {
    expectedRevision: revision,
    autoStart: false,
  });
  const text = 'Check the saved request';
  await write(page, `/sessions/${sessionId}/entries`, 'POST', {
    intent: 'queue',
    text,
    state: 'queued',
    start: { mode: 'live', choice: { modelProfile: 'model-gone' } },
  });
  await page.reload();
  const draft = 'A different request';
  await requestBox(page).fill(draft);
  await page.getByRole('button', { name: 'Start now', exact: true }).click();
  const refused = page
    .locator('[data-chat-item]')
    .filter({ hasText: text })
    .getByTestId('entry-status');
  const connect = refused.getByRole('link', { name: 'Connect a model', exact: true });
  await expect(connect).toBeVisible();
  await page.reload();
  await expect(connect).toBeVisible();
  await expect(requestBox(page)).toHaveValue(draft);
  expect(corral.server.coordinator.listRuns()).toHaveLength(0);
  expect(corral.fake?.seen.tokens).toHaveLength(0);
  expect(corral.errors).toEqual([]);
});

for (const stop of ['cancel', 'navigate'] as const) {
  test(`${stop} after commit reconciles and cancels the run even when its response is delayed`, async ({
    page,
    corral,
  }) => {
    const sessionId = await openSession(page, corral);
    let releaseResponse!: () => void, committed!: () => void, releaseWorker!: () => void;
    const heldResponse = new Promise<void>((resolve) => {
      releaseResponse = resolve;
    });
    const started = new Promise<void>((resolve) => {
      committed = resolve;
    });
    const heldWorker = new Promise<void>((resolve) => {
      releaseWorker = resolve;
    });
    corral.fake?.setResponses([
      async () => {
        await heldWorker;
        return fauxAssistantMessage('Stopped');
      },
    ]);
    await page.route('**/api/v1/runs', async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      await page.unroute('**/api/v1/runs');
      const response = await route.fetch();
      committed();
      await heldResponse;
      await route.fulfill({ response }).catch(() => undefined);
    });
    const text = 'Keep this draft until cancellation is reconciled';
    await requestBox(page).fill(text);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await started;
    const runId = corral.server.coordinator.listRuns()[0]?.runId;
    expect(runId).toBeTruthy();
    try {
      if (stop === 'cancel')
        await page.getByRole('button', { name: 'Cancel request', exact: true }).click();
      else await openAllProjects(page);
      await expect
        .poll(() =>
          ['cancelling', 'cancelled'].includes(
            corral.server.coordinator.listRuns()[0]?.status ?? '',
          ),
        )
        .toBe(true);
      releaseWorker();
      await expect.poll(() => corral.server.coordinator.listRuns()[0]?.status).toBe('cancelled');
    } finally {
      releaseWorker();
      releaseResponse();
    }
    await expect
      .poll(async () =>
        page.evaluate(async (sessionId) => {
          const session = await fetch(`/api/v1/sessions/${sessionId}`).then((r) => r.json());
          return session.entries[0]?.runId;
        }, sessionId),
      )
      .toBe(runId);
    if (stop === 'navigate') await page.goto(`${corral.server.url}/sessions/${sessionId}`);
    await expect(requestBox(page)).toHaveValue(text);
    await expect(page.getByTestId('chat-timeline')).toContainText('Cancelled');
    expect(corral.server.coordinator.listRuns()).toHaveLength(1);
  });
}

function watchStarts(page: Page) {
  const starts: string[] = [];
  const checked: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() === 'POST' && path === '/api/v1/runs')
      starts.push(request.postDataJSON().commandId);
    const prefix = '/api/v1/start-commands/';
    if (request.method() === 'GET' && path.startsWith(prefix))
      checked.push(decodeURIComponent(path.slice(prefix.length)));
  });
  return { starts, checked };
}

for (const outcome of ['failed', 'succeeded'] as const) {
  test(`an unknown cancellation keeps the command after a ${outcome} run and session remount`, async ({
    page,
    corral,
  }) => {
    const sessionId = await openSession(page, corral);
    const { starts, checked } = watchStarts(page);
    let releaseResponse!: () => void, committed!: () => void, releaseWorker!: () => void;
    const heldResponse = new Promise<void>((resolve) => {
      releaseResponse = resolve;
    });
    const started = new Promise<void>((resolve) => {
      committed = resolve;
    });
    const heldWorker = new Promise<void>((resolve) => {
      releaseWorker = resolve;
    });
    corral.fake?.setResponses([
      async () => {
        await heldWorker;
        // the lead's reply is its answer; an empty reply publishes nothing and fails.
        return fauxAssistantMessage(outcome === 'failed' ? '' : 'Completed result.');
      },
    ]);
    await page.route('**/api/v1/runs', async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      await page.unroute('**/api/v1/runs');
      const response = await route.fetch();
      committed();
      await heldResponse;
      await route.fulfill({ response }).catch(() => undefined);
    });
    await page.route('**/api/v1/runs/*/cancel', (route) => route.abort('failed'), {
      times: 1,
    });
    const text = 'Retry this exact request only after reconciling its first command';
    await requestBox(page).fill(text);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await started;
    const runId = corral.server.coordinator.listRuns()[0]?.runId;
    try {
      await page.getByRole('button', { name: 'Cancel request', exact: true }).click();
      await expect(page.getByTestId('refusal')).toHaveAttribute('data-kind', 'network');
      await expect(page.getByTestId('refusal')).toContainText('We couldn’t confirm receipt');
      const detail = page.getByTestId('refusal').locator('details');
      await expect(detail).toContainText('Corral could not connect to this server.');
      await expect(detail.locator('p')).toBeHidden();
    } finally {
      releaseWorker();
      releaseResponse();
    }
    await expect.poll(() => corral.server.coordinator.listRuns()[0]?.status).toBe(outcome);
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('button', { name: 'Close settings', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/sessions/${sessionId}`));
    await expect(requestBox(page)).toHaveValue(text);
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Check request', exact: true }).click();
    expect(starts).toHaveLength(1);
    await expect.poll(() => checked).toEqual([starts[0]]);
    await expect
      .poll(async () =>
        page.evaluate(async (sessionId) => {
          const session = await fetch(`/api/v1/sessions/${sessionId}`).then((r) => r.json());
          return session.entries[0]?.runId;
        }, sessionId),
      )
      .toBe(runId);
    expect(starts).toHaveLength(1);
    // Session chat sends no auto choice request.
    expect(corral.fake?.seen.hostRequests).toHaveLength(0);
    expect(corral.server.coordinator.listRuns()).toHaveLength(1);
  });

  test(`an unknown queued cancellation keeps its command after a ${outcome} run and session remount`, async ({
    page,
    corral,
  }) => {
    const sessionId = await openSession(page, corral);
    const { starts, checked } = watchStarts(page);
    const text = 'Retry this queued request only after reconciling its first command';
    await write(page, `/sessions/${sessionId}/entries`, 'POST', {
      intent: 'queue',
      text,
      state: 'queued',
    });
    await page.reload();
    let releaseResponse!: () => void, committed!: () => void, releaseWorker!: () => void;
    const heldResponse = new Promise<void>((resolve) => {
      releaseResponse = resolve;
    });
    const started = new Promise<void>((resolve) => {
      committed = resolve;
    });
    const heldWorker = new Promise<void>((resolve) => {
      releaseWorker = resolve;
    });
    corral.fake?.setResponses([
      async () => {
        await heldWorker;
        // the lead's reply is its answer; an empty reply publishes nothing and fails.
        return fauxAssistantMessage(outcome === 'failed' ? '' : 'Completed result.');
      },
    ]);
    await page.route('**/api/v1/runs', async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      await page.unroute('**/api/v1/runs');
      const response = await route.fetch();
      committed();
      await heldResponse;
      await route.fulfill({ response }).catch(() => undefined);
    });
    await page.route('**/api/v1/runs/*/cancel', (route) => route.abort('failed'), {
      times: 1,
    });
    await page.getByRole('button', { name: 'Start now', exact: true }).click();
    await started;
    const runId = corral.server.coordinator.listRuns()[0]?.runId;
    try {
      await page.getByRole('button', { name: 'Cancel request', exact: true }).click();
      await expect(
        page.getByRole('alert').filter({ hasText: 'Corral could not connect to this server.' }),
      ).toBeVisible();
    } finally {
      releaseWorker();
      releaseResponse();
    }
    await expect.poll(() => corral.server.coordinator.listRuns()[0]?.status).toBe(outcome);
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('button', { name: 'Close settings', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/sessions/${sessionId}`));
    await page.getByRole('button', { name: 'Start now', exact: true }).click();
    expect(starts).toHaveLength(1);
    await expect.poll(() => checked).toEqual([starts[0]]);
    await expect
      .poll(async () =>
        page.evaluate(async (sessionId) => {
          const session = await fetch(`/api/v1/sessions/${sessionId}`).then((r) => r.json());
          return session.entries[0]?.runId;
        }, sessionId),
      )
      .toBe(runId);
    expect(starts).toHaveLength(1);
    // Session chat sends no auto choice request.
    expect(corral.fake?.seen.hostRequests).toHaveLength(0);
    expect(corral.server.coordinator.listRuns()).toHaveLength(1);
  });
}
