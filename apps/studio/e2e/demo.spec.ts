import { expect, test } from '@playwright/test';

test('the worker preserves receipts, replay ordering and cancellation boundaries', async ({
  page,
}) => {
  await page.goto('/demo?delay=150');
  // A cold dev server can take a while to serve the first page.
  await expect(page.getByRole('heading', { name: 'Start with a message' })).toBeVisible({
    timeout: 20_000,
  });
  const result = await page.evaluate(async () => {
    const { createDemoTransport } = await import('../src/runtime.ts');
    const transport = createDemoTransport();
    const started = await transport.startRun({
      schemaVersion: '0.1',
      commandId: 'cmd_worker_start',
      choice: { modelProfile: 'model-a' },
      brief: 'Assess a cancellation.',
      mode: 'mock',
    });
    if (!started.runId) throw new Error('No run');
    const runId = started.runId;
    let snapshot = await transport.getSnapshot(runId);
    while (!snapshot.projection.executionOrder.length) {
      await new Promise((resolve) => setTimeout(resolve, 5));
      snapshot = await transport.getSnapshot(runId);
    }
    const executionId = snapshot.projection.executionOrder[0] ?? '';
    const command = {
      schemaVersion: '0.1',
      commandId: 'cmd_worker_cancel',
      runId,
      type: 'cancel',
      payload: { scope: { kind: 'run' }, reason: 'Worker cancellation check' },
    } as const;
    const seen: number[] = [];
    const unsubscribe = transport.subscribe(runId, snapshot.seq, {
      onEvent: (event) => seen.push(event.runSeq),
    });
    const receipt = await transport.sendCommand(command);
    const duplicate = await transport.sendCommand(command);
    do {
      await new Promise((resolve) => setTimeout(resolve, 10));
      snapshot = await transport.getSnapshot(runId);
    } while (snapshot.projection.status !== 'cancelled');
    const persisted = await transport.getReceipt(runId, command.commandId);
    const runs = await transport.listRuns();
    const savedRequest = await transport.getRunSnapshot(runId);
    const missingArtifact = await transport.getArtifactText(runId, 'version_missing');
    unsubscribe();
    const countAtUnsubscribe = seen.length;
    const replay: number[] = [];
    const stop = transport.subscribe(runId, 0, { onEvent: (event) => replay.push(event.runSeq) });
    await transport.getSnapshot(runId);
    stop();
    let subscriptionErrors = 0;
    transport.subscribe(runId, 0, {
      onEvent() {
        throw new Error('Consumer failed');
      },
      onError() {
        subscriptionErrors++;
      },
    });
    await transport.getSnapshot(runId);
    const missingRunRejected = await transport.getSnapshot('missing_run').then(
      () => false,
      () => true,
    );
    return {
      subscriptionErrors,
      missingRunRejected,
      receipt,
      duplicate,
      persisted,
      runs,
      requestId: savedRequest?.requestId,
      missingArtifact,
      replay,
      seen,
      countAtUnsubscribe,
      seq: snapshot.seq,
      status: snapshot.projection.status,
      executionId,
      artifacts: Object.keys(snapshot.projection.artifacts),
    };
  });
  expect(result.duplicate.commandId).toBe(result.receipt.commandId);
  expect(result.persisted?.status).toBe('applied');
  expect(result.runs).toHaveLength(1);
  expect(result.requestId).toBeTruthy();
  expect(result.missingArtifact).toBeNull();
  expect(result.status).toBe('cancelled');
  expect(result.subscriptionErrors).toBe(1);
  expect(result.missingRunRejected).toBe(true);
  expect(result.artifacts).toEqual([]);
  expect(result.replay).toEqual(Array.from({ length: result.seq }, (_, index) => index + 1));
  expect(new Set(result.seen).size).toBe(result.seen.length);
  expect(result.seen.length).toBe(result.countAtUnsubscribe);
});

test('the isolated demo starts from one message and sends no provider request', async ({
  page,
}) => {
  const network: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/api/v1/')) network.push(request.url());
  });
  await page.goto('/demo?delay=60');
  await expect(page.getByText(/This demo uses a simulated model/)).toBeVisible();
  await page.getByRole('button', { name: 'Run example' }).click();
  await expect(page.getByTestId('chat-timeline')).toContainText(
    'Fix sign-in after logout and verify it with the login check.',
  );
  // The first try fails its check and says so on its own line; the second finishes the request.
  const timeline = page.getByTestId('chat-timeline');
  await expect(
    timeline.getByRole('button', { name: /^Round 1 finished .*1 check failed$/ }),
  ).toBeVisible();
  await expect(
    timeline.getByRole('button', {
      name: /^Request completed Sign in after logout passed · 1 worktree file changed/,
    }),
  ).toBeVisible();
  await expect(page.getByTestId('chat-timeline')).not.toContainText('Checks not configured');
  await expect(page.getByTestId('chat-timeline')).toContainText('Cleared the previous session');
  expect(network).toEqual([]);
});

test('the finished example keeps the old check visible until a simulated recheck', async ({
  page,
}) => {
  const requests: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith('/api/') || request.method() !== 'GET') requests.push(url.pathname);
  });
  await page.goto('/demo');
  const open = page.getByRole('button', { name: 'View a finished example' });
  await expect(open).toBeVisible({ timeout: 20_000 });
  await open.press('Enter');
  const brief = page.getByRole('dialog', { name: 'Brief Simulated' });
  const result = brief.getByRole('status');
  const edit = brief.getByRole('button', { name: 'Change the example file' });
  await expect(edit).toBeFocused();
  await expect(brief.getByRole('heading', { name: 'Brief Simulated' })).toBeInViewport();
  await expect(brief.getByRole('button')).toHaveCount(2);
  await expect(brief.getByRole('link')).toHaveCount(0);
  await page.keyboard.press('Tab');
  await expect(brief.getByRole('button', { name: 'Close' })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(edit).toBeFocused();
  await expect(brief.getByText('Before · Failed')).toBeVisible();
  await expect(brief.getByText('After · Passed')).toBeVisible();
  await expect(brief.getByRole('region', { name: 'Check log' })).toContainText('Simulated');
  await expect(result).toContainText('Checks passed');
  await expect(result).toContainText('v1');
  await page.keyboard.press('Space');
  const recheck = brief.getByRole('button', { name: 'Check again' });
  await expect(recheck).toBeFocused();
  await expect(result).toContainText('Checked an earlier version');
  await expect(brief.getByText('After · Passed')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(recheck).toHaveAttribute('aria-busy', 'true');
  await expect(recheck).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(brief.getByRole('button', { name: 'Start over' })).toBeFocused();
  await expect(result).toContainText('Checks passed');
  await expect(result).toContainText('v2');
  await page.keyboard.press('Enter');
  await expect(edit).toBeFocused();
  await expect(result).toContainText('v1');
  await page.keyboard.press('Escape');
  await expect(open).toBeFocused();
  await expect(page.getByRole('button', { name: 'Run example' })).toBeEnabled();
  expect(requests).toEqual([]);
});

test('the finished example keeps its simulation label on a narrow Korean screen', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 460 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => localStorage.setItem('corral:locale', 'ko'));
  await page.goto('/demo');
  const open = page.getByRole('button', { name: '완성된 예제 보기' });
  await open.click();
  const brief = page.getByRole('dialog', { name: '브리프 시뮬레이션' });
  const heading = brief.getByRole('heading', { name: '브리프 시뮬레이션' });
  const edit = brief.getByRole('button', { name: '예제 파일 바꾸기' });
  await expect(brief.getByText('변경 전 · 실패')).toBeVisible();
  await expect(brief.getByText('변경 후 · 통과')).toBeVisible();
  await brief.getByRole('region', { name: '검사 로그' }).scrollIntoViewIfNeeded();
  await expect(heading).toBeInViewport({ ratio: 1 });
  await expect(edit).toBeInViewport({ ratio: 1 });
  await edit.click();
  await expect(brief.getByRole('status')).toContainText('이전 버전만 검사함');
  await expect(brief.getByRole('status')).toBeInViewport({ ratio: 1 });
  await expect(brief.getByRole('button', { name: '다시 검사' })).toBeInViewport({ ratio: 1 });
  await expect(heading).toBeInViewport({ ratio: 1 });
  expect(await brief.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await brief.getByRole('button', { name: '다시 검사' }).click();
  await expect(brief.getByRole('status')).toContainText('검사 중');
  await page.keyboard.press('Escape');
  await expect(open).toBeFocused();
  await open.click();
  await expect(edit).toBeVisible();
  await expect(brief.getByRole('status')).toContainText('검사 통과');
  await expect(brief.getByRole('status')).toContainText('v1');
});
