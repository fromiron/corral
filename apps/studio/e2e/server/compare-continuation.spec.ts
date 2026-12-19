import { copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { CompareLaunchResult } from '@corral/contracts';
import { Gate } from '@corral/testkit';
import { expect, test } from './harness.ts';

let sourceId: string | null = null;
let hold: Gate | null = null;
let ready: Gate | null = null;
test.use({
  agentReply: {
    reply: () => 'Synthetic comparison result',
    script: async (input, host) => {
      if (!hold || !ready || input.modelProfile !== 'model-b') return null;
      sourceId = input.runId;
      const permit = await host.prepareModelRequest();
      await host.modelRequestDispatched!(permit.modelCallId);
      ready.open();
      await hold.wait();
      return { outcome: 'cancelled' };
    },
  },
});
test('the same comparison survives a server restart without replacing its source evidence', async ({
  corral,
  page,
}, info) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await corral.open('/projects');
  hold = new Gate();
  ready = new Gate();
  const phase = hold;
  try {
    const { parent, receipt } = await page.evaluate(async () => {
      const { csrfToken } = await (await fetch('/api/v1/session')).json();
      const post = async (path: string, body: unknown) => {
        const response = await fetch('/api/v1' + path, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
          body: JSON.stringify(body),
        });
        if (!response.ok) throw new Error(path + ': ' + response.status);
        return response.json();
      };
      const { session } = await post('/sessions', {
        projectId: 'default',
        title: 'Compare a resumed run',
      });
      const parent: string = session.sessionId;
      const receipt: CompareLaunchResult = await post('/sessions/' + parent + '/compare-launch', {
        commandId: 'restart_comparison',
        prompt: 'Compare these independent results.',
        mode: 'mock',
        choices: [{ modelProfile: 'model-a' }, { modelProfile: 'model-b' }],
      });
      return { parent, receipt };
    });
    await expect.poll(() => sourceId, { timeout: 15_000 }).not.toBeNull();
    await ready.wait();
    const [a, b] = receipt.sides;
    expect(b?.runId).toBe(sourceId);
    if (!a?.runId || !b?.runId) throw new Error('Missing paired comparison');
    const baseline = a.runId;
    await expect
      .poll(() => corral.server.coordinator.getSnapshot(baseline).projection.status)
      .toBe('succeeded');
    const dbPath = join(corral.workspace, '.corral-state', 'corral.db');
    const cut = join(corral.workspace, 'synthetic-restart.sqlite');
    const database = new DatabaseSync(dbPath);
    try {
      database.prepare('VACUUM INTO ?').run(cut);
    } finally {
      database.close();
    }
    hold = null;
    ready = null;
    phase.open();
    await corral.restart(() => copyFileSync(cut, dbPath));
    const original = b.runId;
    await expect
      .poll(() => corral.server.coordinator.getSnapshot(original).projection.recovery?.status)
      .toBe('continued');
    const recovery = corral.server.coordinator.getSnapshot(original).projection.recovery;
    if (recovery?.status !== 'continued') throw new Error('Missing continuation');
    const next = recovery.successorRunId;
    await expect
      .poll(() => corral.server.coordinator.getSnapshot(next).projection.status)
      .toBe('succeeded');
    for (const [width, locale, source] of [
      [1440, 'en', 'group'],
      [1080, 'ko', 'group'],
      [390, 'ko', 'manual'],
    ] as const) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate((l) => localStorage.setItem('corral:locale', l), locale);
      const search =
        source === 'group'
          ? new URLSearchParams({ session: parent, group: receipt.groupId })
          : new URLSearchParams({ runs: [a.runId, original].join(',') });
      await corral.open('/compare?' + search);
      const row = page.locator('[data-attempt="' + original + '"]');
      await expect(row).toContainText(locale === 'en' ? 'Interrupted' : '중단');
      if (locale === 'en')
        await page
          .getByRole('main')
          .screenshot({ path: info.outputPath('interrupted-comparison.png') });
      const link = row.getByRole('link', {
        name: locale === 'en' ? 'Continued run: Completed' : '이어간 실행: 완료',
      });
      await expect(link).toBeVisible();
      await expect(link).toHaveAttribute('href', new RegExp(next));
      await expect(page.locator('[data-attempt="' + next + '"]')).toHaveCount(0);
      await expect(page.locator('[data-evidence-run="' + original + '"]')).toBeVisible();
      const path = info.outputPath('continuation-' + width + '-' + locale + '.png');
      await page.getByRole('main').screenshot({ path });
      await info.attach('continuation-' + width + '-' + locale, { path, contentType: 'image/png' });
      await link.focus();
      await link.press('Enter');
      await expect(page).toHaveURL((u) => u.searchParams.get('run') === next);
      await page.goBack();
      await expect(row.getByRole('link')).toBeVisible();
    }
  } finally {
    phase.open();
    hold = null;
    ready = null;
    sourceId = null;
  }
});
