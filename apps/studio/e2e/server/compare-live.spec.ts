import type { CorralServer } from '@corral/server';
import { Gate, linearCorral } from '@corral/testkit';
import { expect, test } from './harness.ts';

let answer = 'Original answer';
let hold: Gate | null = null;
test.use({
  agentReply: { reply: () => answer, beforeReply: () => hold?.wait() ?? Promise.resolve() },
});

function start(coordinator: CorralServer['coordinator'], id: string) {
  const definition = linearCorral(['writer']);
  definition.name = id;
  definition.input.brief = id;
  const { runId } = coordinator.startRun({
    schemaVersion: '0.1',
    commandId: id.replaceAll(' ', '_'),
    definition,
    mode: 'mock',
  });
  if (!runId) throw new Error('Fixture run did not start');
  return runId;
}

test('an open comparison follows a live run to its final answer and diff', async ({
  page,
  corral,
}, info) => {
  const coordinator = corral.server.coordinator;
  answer = 'Original answer';
  const first = start(coordinator, 'Original');
  await expect.poll(() => coordinator.getSnapshot(first).projection.status).toBe('succeeded');
  hold = new Gate();
  answer = 'Revised answer';
  try {
    const second = start(coordinator, 'Revision');
    await corral.open(`/compare?runs=${first},${second}`);
    const attempts = page.getByRole('table', { name: '2 attempts' });
    const row = attempts.locator(`[data-attempt="${second}"]`);
    await expect(row).toContainText('Running');
    const outputs = page.getByRole('region', { name: 'Outputs' });
    await expect(outputs).toContainText('Available when the run finishes');
    await info.attach('compare-live', {
      body: await page.getByRole('main').screenshot(),
      contentType: 'image/png',
    });
    hold.open();
    // No reload, navigation, focus event or manual retry.
    await expect(row).toContainText('Completed');
    await expect(outputs).toContainText('Revised answer');
    await outputs.getByRole('button', { name: 'Show differences' }).click();
    await expect(outputs.locator('[data-diff="added"]')).toContainText('Revised answer');
    await info.attach('compare-after', {
      body: await page.getByRole('main').screenshot(),
      contentType: 'image/png',
    });
    expect(corral.errors).toEqual([]);
  } finally {
    hold.open();
    hold = null;
  }
});

test('a lost live subscription and failed snapshot retry keep the open comparison intact', async ({
  page,
  corral,
}, info) => {
  test.setTimeout(60_000);
  page.setDefaultTimeout(8_000);
  await page.setViewportSize({ width: 1440, height: 1120 });
  const coordinator = corral.server.coordinator;
  const finished = async (name: string, reply: string) => {
    answer = reply;
    const id = start(coordinator, name);
    await expect.poll(() => coordinator.getSnapshot(id).projection.status).toBe('succeeded');
    return id;
  };
  const a = await finished('Version one', 'Original implementation');
  const b = await finished('Version two', 'Revised implementation');
  hold = new Gate();
  answer = 'Third implementation';
  const drop = new Gate();
  const recover = new Gate();
  let snapshotReads = 0;
  try {
    const c = start(coordinator, 'Version three');
    let cut = true;
    await page.route(`**/runs/${c}/events?*`, async (route) => {
      if (!cut) return route.fallback();
      cut = false;
      await drop.wait();
      await route.fulfill({ status: 503, body: 'Connection interrupted' });
    });
    await page.route(`**/runs/${c}/snapshot`, async (route) => {
      snapshotReads++;
      if (snapshotReads === 2)
        return route.fulfill({ status: 503, body: 'Temporarily unavailable' });
      if (snapshotReads > 2) await recover.wait();
      return route.fallback();
    });
    await corral.open(`/compare?runs=${a},${b},${c}`);
    const filter = page.getByRole('searchbox', { name: 'Find an attempt' });
    await filter.fill('Version');
    await page.getByRole('button', { name: 'model-a 3 repeats' }).click();
    const row = (id: string) => page.locator(`[data-attempt="${id}"]`);
    const box = (id: string) => row(id).getByRole('checkbox');
    await box(a).click();
    await box(b).click();
    await page.getByRole('button', { name: 'Show differences' }).click();
    await filter.focus();
    drop.open();
    const notice = page
      .getByRole('status')
      .filter({ hasText: 'Updates delayed for Version three' });
    await expect(notice).toBeVisible();
    await expect.poll(() => snapshotReads, { timeout: 8_000 }).toBeGreaterThanOrEqual(2);
    const samePair = async () => {
      await expect(filter).toBeFocused();
      await expect(filter).toHaveValue('Version');
      await expect(box(a)).toBeChecked();
      await expect(box(b)).toBeChecked();
      await expect(page.locator('[data-diff="added"]')).toContainText('Revised implementation');
      await expect(page.getByRole('alert')).toHaveCount(0);
    };
    await samePair();
    await expect(row(c)).toContainText('Running');
    const during = info.outputPath('compare-reading-during-disconnection.png');
    await page.screenshot({ path: during });
    await info.attach('compare-reading-during-disconnection', {
      path: during,
      contentType: 'image/png',
    });
    const diff = page.getByRole('region', { name: 'Outputs' });
    const excerpt = info.outputPath('compare-selected-diff-during-disconnection.png');
    await diff.screenshot({ path: excerpt });
    await info.attach('compare-selected-diff-during-disconnection', {
      path: excerpt,
      contentType: 'image/png',
    });
    await filter.scrollIntoViewIfNeeded();
    recover.open();
    hold.open();
    await expect(row(c)).toContainText('Completed', { timeout: 12_000 });
    await expect(notice).toHaveCount(0);
    await samePair();
    const after = info.outputPath('compare-reading-after-recovery.png');
    await page.screenshot({ path: after });
    await info.attach('compare-reading-after-recovery', { path: after, contentType: 'image/png' });
  } finally {
    recover.open();
    drop.open();
    hold.open();
    hold = null;
  }
});
