import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fauxAssistantMessage, fauxToolCall } from '@corral/server/testing';
import type { Page } from '@playwright/test';
import { expect, type Harness, loadTools, test } from '../server/harness.ts';
import {
  activityBar,
  activityLine,
  askBeforeTools,
  closePanel,
  closeSettings,
  earlierRequests,
  newConversation,
  openFolderSettings,
  openPanelTab,
  requestBox,
} from '../workbench.ts';
import { waitForStill } from './probe.ts';
import {
  checkChrome,
  checkLabels,
  hold,
  measure,
  msg,
  note,
  nothingWaiting,
  shot,
} from './scene.ts';

// Scene ④ waiting on the person (docs/guides/testing.md "흐름 장면"; features/composer-flow.md "지금
// 필요한 것", "활동 바"), in the dark theme. A working run asks to run a command: the approval
// arrives above the composer. The dock stays in view while the person reads above; a keyboard
// decision there lets the run continue to its question. The answer is sent from that same place.
// A separate draft stays in the request box throughout. No item or session row already on screen moves, the input line does
// not move, and no target's state name is on screen twice.
// Held responses as in pending-tray.spec.ts; the working copy and the linked folder as there.

const SCENE = 'awaiting';
const DRAFT = 'A draft kept while the run waits';

/** A conversation in a linked Git folder with its working copy, so a command asks. */
async function commandSession(page: Page, corral: Harness) {
  const original = mkdtempSync(join(tmpdir(), 'corral-awaiting-'));
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@e', ...args], { cwd: original });
  git('init', '-q');
  writeFileSync(join(original, 'README.md'), '# Awaiting\n');
  git('add', '.');
  git('commit', '-q', '-m', 'source');
  await corral.open('/');
  const folder = await openFolderSettings(page);
  await folder.getByLabel('Path on this computer').fill(original);
  await folder.getByRole('button', { name: 'Link folder' }).click();
  await closeSettings(page);
  await newConversation(page);
  const sessionId = new URL(page.url()).pathname.split('/')[2] as string;
  await openPanelTab(page, 'Changes');
  await page
    .getByRole('region', { name: 'Worktree' })
    .getByRole('button', { name: /Make a worktree from/ })
    .click();
  await expect(page.getByRole('link', { name: 'Review changes', exact: true })).toBeVisible();
  // The conversation alone again, so the scene measures it at its own width.
  await closePanel(page);
  await askBeforeTools(page);
  // Requests that never ran, so the conversation is taller than its view.
  await earlierRequests(page, sessionId, 20);
  await page.reload();
  await expect(page.locator('[data-chat-item]').first()).toBeVisible();
  return () => rm(original, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

const tool = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
  fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: 'toolUse' });

/** Visible buttons with exactly this name: what the screen offers to press. */
const shownButtons = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true }).filter({ visible: true });

test.use({ live: true, codexLogin: true });

test('④ one dock keeps the approval and question in reach while the person reads above', async ({
  page,
  corral,
}) => {
  test.setTimeout(240_000);
  const asked = hold();
  const questioned = hold();
  let afterCommand = '';
  let afterAnswer = '';
  corral.fake?.setResponses([
    loadTools('ask_user'),
    async () => {
      asked.reach();
      await asked.opened;
      return tool('run_command', { command: 'echo tray-ok' });
    },
    async (context) => {
      afterCommand = JSON.stringify(context.messages);
      questioned.reach();
      await questioned.opened;
      return tool('ask_user', {
        key: 'format',
        questions: [{ id: 'format', kind: 'text', prompt: 'Which format should I use?' }],
      });
    },
    (context) => {
      afterAnswer = JSON.stringify(context.messages);
      return fauxAssistantMessage('Done, as a table.');
    },
    fauxAssistantMessage('Done.'),
  ]);
  const runs = () => [...corral.server.coordinator.listRuns()];
  const pending = () => {
    const run = runs()[0];
    return run
      ? Object.values(corral.server.coordinator.getSnapshot(run.runId).projection.approvals).filter(
          (approval) => approval.status === 'pending',
        ).length
      : -1;
  };

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.emulateMedia({ colorScheme: 'dark' });
  const cleanup = await commandSession(page, corral);
  try {
    await expect
      .poll(() => page.evaluate(() => document.documentElement.classList.contains('dark')))
      .toBe(true);
    const box = requestBox(page);
    const tray = page.locator('[data-pending-tray]');
    const card = tray.locator('[data-testid^="approval-"]');
    const bar = activityBar(page);
    const allow = msg('Approvals.approveTool');

    // Working: the run's first response is held. A draft waits in the request box.
    await box.fill('Check the folder, then ask me how to report it.');
    await box.press('Enter');
    await asked.reached;
    await expect(box).toHaveValue('');
    await box.pressSequentially(DRAFT);
    await waitForStill(page);
    await checkLabels(page, SCENE, 'working');

    // The approval arrives at the end, and is on screen once.
    await measure(page, SCENE, 'approval-arrives', async () => {
      asked.open();
      await expect(card).toBeVisible({ timeout: 30_000 });
    });
    await expect(tray).toHaveCount(1);
    await expect(shownButtons(page, allow)).toHaveCount(1);
    await expect(bar).not.toHaveAttribute('data-line', 'waiting');
    note(SCENE, 'approval on screen', { allowButtons: await shownButtons(page, allow).count() });

    // Enter decides nothing: on the tray, or on the bar's toggle (which opens and closes).
    await tray.focus();
    await page.keyboard.press('Enter');
    const toggle = bar.locator('[data-activity-toggle]');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await toggle.press('Enter');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(card).toBeHidden();
    await toggle.press('Enter');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Escape');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.press('Enter');
    expect(pending()).toBe(1);
    await expect(card).toBeVisible();
    await expect(box).toHaveValue(DRAFT);

    // Read from above: the same card remains the only place that can decide it.
    const timeline = page.getByTestId('chat-timeline');
    await timeline.hover({ position: { x: 16, y: 200 } });
    for (let step = 0; step < 6; step += 1) await page.mouse.wheel(0, -500);
    await waitForStill(page);
    const readingAt = await timeline.evaluate((node) => node.scrollTop);
    await expect(tray).toBeInViewport();
    const approve = card.getByRole('button', { name: allow, exact: true });
    await expect(approve).toBeInViewport();
    await expect(shownButtons(page, allow)).toHaveCount(1);
    await expect(activityLine(page).getByRole('button', { name: allow })).toHaveCount(0);
    await checkLabels(page, SCENE, 'reading above');
    await shot(page, SCENE, 'reading-above');

    // Approved from the bar by the keyboard: the reader's rows stay, the run works on.
    await expect(approve).toBeEnabled();
    await approve.focus();
    await expect(approve).toBeFocused();
    await measure(
      page,
      SCENE,
      'approved-from-bar',
      async () => {
        await page.keyboard.press('Enter');
        await questioned.reached;
        await expect.poll(pending).toBe(0);
        await expect(card).toHaveCount(0);
      },
      { at: 'above' },
    );
    expect(afterCommand).toContain('tray-ok');
    await expect(box).toHaveValue(DRAFT);

    // The question arrives while the person still reads above; the reader's rows stay.
    const form = tray.getByRole('form', { name: msg('Harness.userQuestions') });
    await measure(
      page,
      SCENE,
      'question-arrives',
      async () => {
        questioned.open();
        await expect(form).toHaveCount(1, { timeout: 30_000 });
        await expect(form).toBeVisible();
      },
      { at: 'above' },
    );
    await expect(form).toContainText('Which format should I use?');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await toggle.press('Enter');
    await expect(form).toBeHidden();
    await toggle.press('Enter');
    await expect(form).toBeVisible();
    await expect
      .poll(async () => Math.abs((await timeline.evaluate((node) => node.scrollTop)) - readingAt))
      .toBeLessThanOrEqual(1);
    await expect(tray).toBeInViewport();
    await expect(page.getByRole('form', { name: msg('Harness.userQuestions') })).toHaveCount(1);
    await waitForStill(page);
    await checkLabels(page, SCENE, 'question in view');
    await form.getByRole('textbox', { name: msg('Harness.yourAnswer') }).fill('A table');
    await waitForStill(page);
    await measure(
      page,
      SCENE,
      'question-answered',
      async () => {
        await form.getByRole('textbox', { name: msg('Harness.yourAnswer') }).focus();
        await page.keyboard.press('Tab');
        await expect(form.getByRole('button', { name: 'Attach files', exact: true })).toBeFocused();
        await page.keyboard.press('Tab');
        await expect(
          form.getByRole('button', { name: msg('Harness.sendAnswer'), exact: true }),
        ).toBeFocused();
        await page.keyboard.press('Enter');
        await expect.poll(() => runs()[0]?.status, { timeout: 30_000 }).toBe('succeeded');
        await expect(tray).toHaveCount(0);
      },
      { at: 'above' },
    );
    expect(afterAnswer).toContain('A table');
    await page.getByRole('button', { name: 'Jump to latest', exact: true }).click();
    await expect(page.getByTestId('chat-result')).toContainText('Done, as a table.', {
      timeout: 30_000,
    });

    // A draft for the ended run needs confirmation. The composer is idle once it is cleared.
    await expect(box).toHaveValue(DRAFT);
    const newRequest = shownButtons(page, msg('Composer.sendJoinAsNew'));
    await expect(newRequest).toBeVisible();
    await box.press('Enter');
    await expect(box).toHaveValue(DRAFT);
    expect(runs()).toHaveLength(1);
    await checkLabels(page, SCENE, 'end');
    await shot(page, SCENE, 'end');
    await box.fill('');
    await expect(newRequest).toBeHidden();
    await checkChrome(page, SCENE, 'idle');
    nothingWaiting(corral.server.coordinator, SCENE);
    expect(corral.errors).toEqual([]);
  } finally {
    await cleanup();
  }
});
