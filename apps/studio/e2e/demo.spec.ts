import { linearCorral } from '@corral/testkit';
import { expect, type Page, test } from '@playwright/test';
import { editorSettings, openFlowGraph, startTestRun, teamNode } from './workbench.ts';

test('the worker preserves receipts, replay ordering and cancellation boundaries', async ({
  page,
}) => {
  await page.goto('/demo?template=starter&delay=150');
  // A cold dev server can take a while to serve the first page.
  await expect(page.getByRole('button', { name: 'No problems', exact: true })).toBeVisible({
    timeout: 20_000,
  });
  const result = await page.evaluate(
    async (definition) => {
      const { createDemoTransport } = await import('../src/runtime.ts');
      const transport = createDemoTransport();
      const started = await transport.startRun({
        schemaVersion: '0.1',
        commandId: 'cmd_worker_start',
        definition,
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
      const savedDefinition = await transport.getRunDefinition(runId);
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
        definitionId: savedDefinition?.id,
        missingArtifact,
        replay,
        seen,
        countAtUnsubscribe,
        seq: snapshot.seq,
        status: snapshot.projection.status,
        executionId,
        artifacts: Object.keys(snapshot.projection.artifacts),
      };
    },
    linearCorral(['writer']),
  );
  expect(result.duplicate.commandId).toBe(result.receipt.commandId);
  expect(result.persisted?.status).toBe('applied');
  expect(result.runs).toHaveLength(1);
  expect(result.definitionId).toBeTruthy();
  expect(result.missingArtifact).toBeNull();
  expect(result.status).toBe('cancelled');
  expect(result.subscriptionErrors).toBe(1);
  expect(result.missingRunRejected).toBe(true);
  expect(result.artifacts).toEqual([]);
  expect(result.replay).toEqual(Array.from({ length: result.seq }, (_, index) => index + 1));
  expect(new Set(result.seen).size).toBe(result.seen.length);
  expect(result.seen.length).toBe(result.countAtUnsubscribe);
});

const step = (page: Page, id: string) =>
  page.getByRole('region', { name: 'Demo guide' }).locator(`[data-step="${id}"]`);

/** The run's execution tree in the test-run panel, a list of cards with the cards under each. */
const executions = (page: Page) => page.getByRole('list', { name: 'Executions', exact: true });
/** Execution cards of the step `name`; a card's button names the step, its id and status. */
const cardsOf = (page: Page, name: string) =>
  executions(page)
    .locator('[data-execution-id]')
    .filter({ has: page.getByRole('button', { name: new RegExp(`^${name} · `) }) });
/** The cards of `child` that sit under a card of `parent` (in the list item that holds it). */
const under = (page: Page, parent: string, child: string) =>
  cardsOf(page, parent)
    .locator('xpath=..')
    .locator('[data-execution-id]')
    .filter({ has: page.getByRole('button', { name: new RegExp(`^${child} · `) }) });

test('the default demo team delegates, asks, revises once and finishes offline without asking for an approval', async ({
  page,
  context,
}) => {
  const runtimeRequests: string[] = [];
  page.on('request', (request) => {
    if (['fetch', 'xhr', 'eventsource'].includes(request.resourceType()))
      runtimeRequests.push(request.url());
  });
  await page.goto('/demo?delay=200');
  await expect(page.getByRole('heading', { name: 'Research team', level: 1 })).toBeVisible({
    timeout: 20_000,
  });
  // workbench.md (사이드바는 정상 모델 연결 배지를 상시 표시하지 않는다): the header's one word marks the demo.
  await expect(page.getByTestId('sidebar-connection')).toHaveText('Demo');
  await expect(page.getByRole('button', { name: 'No problems', exact: true })).toBeVisible();
  await expect(step(page, 'start')).toHaveAttribute('data-state', 'current');
  await context.setOffline(true);
  await startTestRun(page);

  // Research hands two parts to helpers, which appear under it in the call tree.
  await expect(under(page, 'Research', 'Research Helper')).toHaveCount(2);
  await expect(step(page, 'delegate')).toHaveAttribute('data-state', 'done');
  // The Writer's question gets its own responder execution under the Writer.
  await expect(under(page, 'Writer', 'Source Responder').first()).toBeVisible();
  await expect(step(page, 'ask')).toHaveAttribute('data-state', 'done', { timeout: 10_000 });
  // The first review asks for a revision, so the Writer runs a second round.
  const writers = cardsOf(page, 'Writer');
  await expect(writers.filter({ hasText: 'Round 2' })).toHaveCount(1, { timeout: 15_000 });
  await expect(step(page, 'revise')).toHaveAttribute('data-state', 'done');

  // Nothing waits for the person: the reviewed draft becomes the output by itself.
  await expect(page.getByTestId('run-status')).toContainText('Completed', { timeout: 20_000 });
  await expect(page.locator('[data-testid^="approval-"]')).toHaveCount(0);
  const output = page.getByTestId('run-output');
  await expect(output).toContainText('Simulated');
  await expect(output).not.toContainText(/^read artv_/m);
  await expect(step(page, 'finish')).toHaveAttribute('data-state', 'done');
  expect(runtimeRequests).toEqual([]);
});

// features/canvas.md (저장과 이동): the demo's header is one row at 1280px; the template chip
// shows the chosen template, and "Demo template" is its name.
test('the demo header keeps its controls on one row beside the open test run', async ({ page }) => {
  await page.goto('/demo?delay=150');
  const chip = page.getByRole('combobox', { name: 'Demo template', exact: true });
  await expect(chip).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText('Demo template', { exact: true })).toHaveCount(0);
  const middle = async (box: ReturnType<typeof chip.boundingBox>) => {
    const b = await box;
    return (b?.y ?? 0) + (b?.height ?? 0) / 2;
  };
  const tabs = page.getByRole('tablist', { name: 'Team editor views', exact: true });
  expect(
    Math.abs((await middle(tabs.boundingBox())) - (await middle(chip.boundingBox()))),
  ).toBeLessThan(8);
});

test('a rejected approval does not finish the run or the guide', async ({ page }) => {
  await page.goto('/demo?delay=150');
  // The demo team asks for no approval; a person who wants one turns it on in the editor.
  await openFlowGraph(page);
  await teamNode(page, 'output').click();
  await editorSettings(page)
    .getByRole('switch', { name: 'Ask for final approval', exact: true })
    .click();
  await startTestRun(page);
  const card = page.locator('[data-testid^="approval-"]').filter({ hasText: 'Final output' });
  await expect(card).toBeVisible({ timeout: 20_000 });
  await card.getByRole('button', { name: 'Do not confirm' }).click();
  await expect(page.getByTestId('run-status')).not.toContainText(/Working|Waiting/, {
    timeout: 10_000,
  });
  await expect(page.getByTestId('run-status')).not.toContainText('Completed');
  await expect(step(page, 'finish')).toHaveAttribute('data-state', 'missed');
  await expect(step(page, 'finish')).toContainText("Didn't happen in this run");
});

test('the guide can pause at round 2 so a visitor has time to steer at normal speed', async ({
  page,
}) => {
  // The demo worker pauses at the round 2 Writer's first request (demo/guide-pause.ts), so how
  // fast the page notices that Writer no longer decides whether the instruction lands.
  test.setTimeout(90_000);
  await page.goto('/demo?delay=1200');
  const arm = step(page, 'steer').getByLabel('Pause the run when the round 2 Writer starts');
  await arm.check();
  await startTestRun(page);
  // The guide pauses through the normal run command, and points Run controls at the round 2 Writer.
  await expect(page.getByTestId('run-status')).toContainText('Paused', { timeout: 20_000 });
  await expect(arm).toHaveCount(0);
  const reins = page.getByRole('region', { name: /^Run controls · / });
  const writers = cardsOf(page, 'Writer');
  const round2 = await writers.filter({ hasText: 'Round 2' }).getAttribute('data-execution-id');
  await expect(reins).toContainText(`execution ${round2}`);
  await page.getByLabel('Instruction', { exact: true }).fill('Lead with the cost difference.');
  await page.getByLabel('Instruction', { exact: true }).press('Enter');
  await page.getByRole('button', { name: 'Resume run', exact: true }).click();
  await expect(step(page, 'steer')).toHaveAttribute('data-state', 'done', { timeout: 15_000 });
  await expect(page.getByTestId('run-output')).toContainText('Lead with the cost difference.', {
    timeout: 20_000,
  });
});
