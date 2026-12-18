import { BUILTIN_PLAYBOOKS } from '@corral/contracts';
import { Gate } from '@corral/testkit';
import type { Page } from '@playwright/test';
import { expect, type Harness, test } from './harness.ts';

let lateTitle = '';
let hold: Gate | null = null;
let mobile: Gate | null = null;
test.use({
  agentReply: {
    beforeReply: () => hold?.wait() ?? Promise.resolve(),
    script: async (input, host) => {
      if (!mobile) return null;
      const request = async (gate: Gate | null) => {
        const { modelCallId } = await host.prepareModelRequest();
        await host.modelRequestDispatched?.(modelCallId);
        await gate?.wait();
        await host.observe({
          kind: 'model_completed',
          modelCallId,
          text: 'Checked the recorded changes.',
          usage: { inputTokens: 20, outputTokens: 10 },
        });
        return modelCallId;
      };
      if (input.purpose === 'inspect')
        return { outcome: 'succeeded', finalTextModelCallId: await request(mobile) };
      await request(hold);
      const spawn = await host.invokeTool({
        name: 'spawn_subagents',
        args: { tasks: [{ title: lateTitle, brief: 'Check the requested viewport.' }] },
      });
      if (!spawn.ok) throw new Error(spawn.error.message);
      const completed = await host.invokeTool({
        name: 'await_tasks',
        args: { taskIds: spawn.result.taskIds },
      });
      if (!completed.ok) throw new Error(completed.error.message);
      return { outcome: 'succeeded', finalTextModelCallId: await request(null) };
    },
    reply: () => 'Checked the recorded changes.',
  },
});

async function startTrace(page: Page, corral: Harness, parallel = false) {
  await corral.open('/');
  const content = BUILTIN_PLAYBOOKS.find((book) => book.id === 'investigate');
  if (!content) throw new Error('Missing investigation playbook');
  return page.evaluate(
    async (playbook) => {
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
      const { session } = await create('/sessions', {
        projectId: 'default',
        title: 'Review the release',
      });
      const { runId } = await create('/runs', {
        schemaVersion: '0.1',
        commandId: 'start-trace-gate',
        sessionId: session.sessionId,
        brief: 'Verify the release.',
        choice: { modelProfile: 'model-a' },
        ...(playbook ? { playbook } : {}),
        mode: 'mock',
      });
      return { runId: runId as string, sessionId: session.sessionId as string };
    },
    parallel ? { kind: 'draft', content: { ...content, parallelInvestigation: true } } : null,
  );
}

test('a dispatched call is selectable before completion and its Replay position never reads the next event', async ({
  page,
  corral,
}, info) => {
  hold = new Gate();
  const coordinator = corral.server.coordinator;
  try {
    const { runId, sessionId } = await startTrace(page, corral);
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

for (const locale of ['en', 'ko'] as const) {
  test(`keeps the first event and late investigation readable at both edges (${locale})`, async ({
    page,
    corral,
  }) => {
    const ko = locale === 'ko';
    hold = new Gate();
    mobile = new Gate();
    try {
      const name = ko
        ? '모바일 화면 성능 검증 담당자 (최종 확인)'
        : 'Performance verification (mobile)';
      lateTitle = name;
      const { runId } = await startTrace(page, corral, true);
      await page.evaluate((l) => localStorage.setItem('corral:locale', l), locale);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.setViewportSize({ width: 390, height: 844 });
      await corral.open('/runs/' + runId);
      await page
        .getByRole('banner')
        .getByRole('button', { name: ko ? '트레이스' : 'Trace', exact: true })
        .click();
      await page.getByRole('tab', { name: ko ? '시간축' : 'Timeline', exact: true }).click();
      const chart = page.getByTestId('trace-steps');
      const board = chart.locator('[data-trace-board]');
      const marker = chart.locator('.trace-now-label');
      await expect(marker).toBeVisible();
      const inside = () =>
        chart.evaluate((node) => {
          const plot = node.querySelector('[data-trace-board]')!.getBoundingClientRect();
          const labels = [
            ...node.querySelectorAll('.trace-time-tick,.trace-now-label,.trace-role-label'),
          ];
          const clipped = labels.filter((label) => {
            const rect = label.getBoundingClientRect();
            const range = document.createRange();
            range.selectNodeContents(label.querySelector('.trace-role-sign + span') ?? label);
            const text = range.getBoundingClientRect();
            return (
              Math.min(rect.left, text.left) < plot.left - 1 ||
              Math.max(rect.right, text.right) > plot.right + 1 ||
              text.bottom > rect.bottom + 1
            );
          });
          const times = labels
            .filter((n) => !n.matches('.trace-role-label'))
            .map((n) => n.getBoundingClientRect());
          const overlaps = times.some((a, i) =>
            times
              .slice(i + 1)
              .some(
                (b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom,
              ),
          );
          return { clipped: clipped.map((l) => l.textContent), overlaps };
        });
      await expect.poll(inside, { timeout: 2000 }).toEqual({ clipped: [], overlaps: false });
      await page.setViewportSize({ width: 320, height: 844 });
      await expect.poll(inside, { timeout: 2000 }).toEqual({ clipped: [], overlaps: false });
      await page.setViewportSize({ width: 1440, height: 900 });
      await expect(chart).toHaveAttribute('data-trace-camera', 'follow');
      if (!ko) await page.emulateMedia({ reducedMotion: 'no-preference' });
      hold.open();
      const role = board.locator('.trace-role-label').filter({ hasText: name });
      await expect(role).toBeVisible();
      const late = board
        .locator('[data-trace-step]')
        .last()
        .locator('[data-call-kind="model"]')
        .first();
      await expect(late).toBeVisible();
      await expect.poll(inside, { timeout: 2000 }).toEqual({ clipped: [], overlaps: false });
      if (!ko) {
        const first = board.locator('[data-trace-step]').first();
        const label = first.locator('.trace-role-label');
        const call = first.locator('[data-call-kind="model"]').first();
        await first.locator('[data-trace-span]').first().focus();
        await page.keyboard.press('Tab');
        await expect(call).toBeFocused();
        await page.clock.setFixedTime(new Date(Date.now() + 21000));
        await expect(call).toHaveCount(0);
        await expect(label).toBeFocused({ timeout: 2000 });
        await page.keyboard.press('Tab');
        await expect(role).toBeFocused();
        await page.getByRole('button', { name: 'Show full timeline' }).click();
        await expect(call).toBeVisible();
        const follow = page.getByRole('button', { name: 'Follow live' });
        await follow.press('Enter');
        await expect(call).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'Show full timeline' })).toBeFocused();
      }
      await role.focus();
      mobile.open();
      await expect
        .poll(() => corral.server.coordinator.getSnapshot(runId).projection.status)
        .toBe('succeeded');
      await expect(chart).toHaveAttribute('data-trace-camera', 'overview');
      await expect(role).toBeFocused();
      await expect(role).toHaveAccessibleName(new RegExp(ko ? '최종 확인' : 'mobile'));
      for (const width of [1440, 390, 320]) {
        await page.setViewportSize({ width, height: 900 });
        for (const zoom of [1, 1.5]) {
          await page.evaluate((zoom) => {
            document.body.style.zoom = String(zoom);
          }, zoom);
          await expect.poll(inside, { timeout: 2000 }).toEqual({ clipped: [], overlaps: false });
        }
      }
      expect(corral.errors).toEqual([]);
    } finally {
      hold.open();
      mobile.open();
      hold = mobile = null;
    }
  });
}
