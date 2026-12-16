import { Gate, linearCorral } from '@corral/testkit';
import { expect, test } from './harness.ts';

let hold: Gate | null = null;
test.use({
  agentReply: {
    beforeReply: () => hold?.wait() ?? Promise.resolve(),
    reply: () => 'Checked the recorded changes.',
  },
});

test('a dispatched call is selectable before completion and its Replay position never reads the next event', async ({
  page,
  corral,
}, info) => {
  hold = new Gate();
  const coordinator = corral.server.coordinator;
  try {
    const definition = linearCorral(['writer']);
    definition.name = 'Release verification';
    const writer = definition.roles[0];
    if (!writer) throw new Error('Fixture writer missing');
    writer.name = 'Release engineer';
    await corral.open('/');
    const { runId, sessionId } = await page.evaluate(async (definition) => {
      const { csrfToken } = await (await fetch('/api/v1/session')).json();
      const create = async (path: string, body: object) => {
        const res = await fetch(`/api/v1${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
          body: JSON.stringify(body),
        });
        if (!res.ok) throw new Error(`setup ${path}: ${res.status}`);
        return res.json();
      };
      const { record } = await create('/corrals', { definition, projectId: 'default' });
      const { session } = await create('/sessions', {
        projectId: 'default',
        corralId: record.corralId,
        title: 'Review the release',
      });
      const { runId } = await create('/runs', {
        schemaVersion: '0.1',
        commandId: 'start-trace-gate',
        sessionId: session.sessionId,
        corralId: record.corralId,
        definitionRevision: record.definitionRevision,
        mode: 'mock',
      });
      return { runId: runId as string, sessionId: session.sessionId as string };
    }, definition);
    await expect
      .poll(() =>
        Object.values(coordinator.getSnapshot(runId).projection.effects).some(
          (effect) => effect.kind === 'model_request' && effect.dispatched,
        ),
      )
      .toBe(true);
    const cursor = coordinator.getSnapshot(runId).seq;
    await corral.open(`/runs/${runId}`);
    const snapshot = page.locator('[data-run-snapshot]');
    const runningMark = snapshot.locator('[data-call-kind="model"][data-call-status="running"]');
    await expect(runningMark).toBeVisible();
    await expect(runningMark).toHaveRole('button');
    await expect(snapshot.locator('[data-snapshot-track]')).toHaveCount(0);
    await snapshot.screenshot({ path: info.outputPath('snapshot-running.png') });
    await page.getByRole('banner').getByRole('button', { name: 'Trace', exact: true }).click();
    await expect(page.getByTestId('trace-ledger')).toBeVisible();
    await expect(page.getByTestId('trace-steps')).toHaveCount(0);
    await page.getByRole('tab', { name: 'Timeline', exact: true }).click();
    const board = page.getByTestId('trace-steps');
    const live = board.locator('button[data-call-kind="model"][data-call-status="running"]');
    await expect(live).toBeVisible();
    const reachesNow = () =>
      live.evaluate((bar) => {
        const now = bar.closest('[data-trace-board]')?.querySelector('.trace-now-rule');
        return now
          ? Math.abs(bar.getBoundingClientRect().right - now.getBoundingClientRect().left)
          : Infinity;
      });
    await expect.poll(reachesNow).toBeLessThan(4);
    await page.getByRole('banner').getByRole('button', { name: 'Chat', exact: true }).click();
    await runningMark.press('Enter');
    const detail = page.getByTestId('trace-call');
    await expect(detail).toHaveAttribute('data-call-status', 'running');
    const selected = await detail.getAttribute('data-trace-call-detail');
    if (!selected) throw new Error('No selected request');
    await page.getByRole('button', { name: 'Open trace', exact: true }).click();
    await expect(live).toHaveAttribute('aria-pressed', 'true');
    await expect(detail).toHaveAttribute('data-trace-call-detail', selected);
    await page.getByRole('banner').getByRole('button', { name: 'Chat', exact: true }).click();
    await expect(detail).toHaveAttribute('data-trace-call-detail', selected);
    await page.getByRole('button', { name: 'Close details', exact: true }).click();
    await expect(runningMark).toBeFocused();
    await page.getByRole('banner').getByRole('button', { name: 'Trace', exact: true }).click();
    await live.click();
    await expect(detail).toHaveAttribute('data-call-status', 'running');
    await expect.poll(reachesNow).toBeLessThan(4);
    await info.attach('trace-dispatched', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    hold.open();
    await expect.poll(() => coordinator.getSnapshot(runId).projection.status).toBe('succeeded');
    await expect(
      board.locator('[data-call-kind="model"][data-call-status="succeeded"]').first(),
    ).toBeVisible();
    await expect(detail).toHaveAttribute('data-call-status', 'succeeded');
    // Reopen the exact historical prefix, not a simulated new run; there is no finish in it.
    await corral.open(`/sessions/${sessionId}?panel=run&run=${runId}&trace=true&atSeq=${cursor}`);
    await expect(page.getByRole('button', { name: 'Trace', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await page.getByRole('tab', { name: 'Timeline', exact: true }).click();
    await expect(live).toBeVisible();
    await live.click();
    await expect(detail).toHaveAttribute('data-call-status', 'running');
    await expect(board).toHaveAttribute('data-trace-motion', 'false');
    const before = await live.getAttribute('style');
    if (!before) throw new Error('Frozen call has no geometry');
    await page.clock.setFixedTime(new Date(Date.now() + 3_600_000));
    await expect(live).toHaveAttribute('style', before);
    await expect(board.locator('[data-call-status="succeeded"]')).toHaveCount(0);
    expect(corral.errors).toEqual([]);
  } finally {
    hold.open();
    hold = null;
  }
});
