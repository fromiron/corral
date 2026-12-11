import { Gate, linearCorral } from '@corral/testkit';
import { expect, test } from './harness.ts';

let answer = 'Original answer';
let hold: Gate | null = null;
test.use({
  agentReply: { reply: () => answer, beforeReply: () => hold?.wait() ?? Promise.resolve() },
});

test('an open comparison follows a live run to its final answer and diff', async ({
  page,
  corral,
}, info) => {
  const coordinator = corral.server.coordinator;
  const start = (id: string) => {
    const definition = linearCorral(['writer']);
    definition.name = id;
    const { runId } = coordinator.startRun({
      schemaVersion: '0.1',
      commandId: id,
      definition,
      mode: 'mock',
    });
    if (!runId) throw new Error('Fixture run did not start');
    return runId;
  };
  answer = 'Original answer';
  const first = start('Original');
  await expect.poll(() => coordinator.getSnapshot(first).projection.status).toBe('succeeded');
  hold = new Gate();
  answer = 'Revised answer';
  try {
    const second = start('Revision');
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
