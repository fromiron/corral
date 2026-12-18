import { expect, test } from '@playwright/test';

test('the worker preserves receipts, replay ordering and cancellation boundaries', async ({
  page,
}) => {
  await page.goto('/demo?delay=150');
  // A cold dev server can take a while to serve the first page.
  await expect(page.getByRole('heading', { name: 'Try a playbook' })).toBeVisible({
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

test('the isolated demo applies a chosen playbook and sends no provider request', async ({
  page,
}) => {
  const network: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/api/v1/')) network.push(request.url());
  });
  await page.goto('/demo?delay=60');
  await expect(page.getByRole('status').filter({ hasText: 'simulated model' })).toBeVisible();
  await page.getByRole('button', { name: 'Use Fix a bug in a new conversation' }).click();
  await expect(page.getByTestId('playbook-selection')).toContainText('Fix a bug');
  const field = page.getByRole('combobox', { name: 'Request', exact: true });
  await field.fill('Find a reproducible example.');
  await field.press('Enter');
  await expect(page.getByTestId('chat-timeline')).toContainText(
    'Simulated Assistant reply, request 2 of 2',
  );
  await expect(page.getByTestId('entry-playbook')).toContainText('Fix a bug');
  const outcome = page.locator('[data-work-phase="completed"]');
  await expect(
    outcome.getByRole('button', { name: /Round 1 · Demo · Sign in after logout · Failed/ }),
  ).toBeVisible();
  await expect(
    outcome.getByRole('button', { name: /Round 2 · Demo · Sign in after logout · Passed/ }),
  ).toBeVisible();
  await expect(page.getByTestId('chat-timeline')).not.toContainText('Checks not configured');
  await expect(page.getByTestId('chat-timeline')).toContainText('Cleared the previous session');
  const improve = page.getByRole('button', { name: 'Improve playbook', exact: true });
  await expect(improve).toHaveCount(1);
  await expect(improve).toHaveText('Improve playbook');
  await improve.click();
  const editor = page.getByRole('dialog');
  const instructions = editor.getByRole('textbox', { name: 'Instructions', exact: true });
  await expect(instructions).toHaveValue(/reproduce/);
  await instructions.fill('Retest sign-in after logout.');
  await editor.getByRole('button', { name: 'Use once', exact: true }).click();
  await page.getByTestId('playbook-selection').click();
  await expect(instructions).toHaveValue('Retest sign-in after logout.');
  await page.keyboard.press('Escape');
  expect(network).toEqual([]);
});
