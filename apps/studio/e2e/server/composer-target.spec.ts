import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  activityBar,
  closePanel,
  closeSettings,
  maximizePanel,
  newConversation,
  openFolderSettings,
  openPanelTab,
  openSettings,
  panelContent,
  panelTabNamed,
  panelToggle,
  requestBox,
  restorePanel,
  runGoing,
  slash,
  stopConfirmation,
  stopRun,
} from '../workbench.ts';
import { expect, test } from './harness.ts';

test('file and line references remain independent and Escape clears only an empty command trigger', async ({
  page,
  corral,
}, testInfo) => {
  const original = mkdtempSync(join(tmpdir(), 'corral-e2e-reference-'));
  try {
    execFileSync('git', ['init', '-q', original]);
    writeFileSync(join(original, 'README.md'), 'first\nsecond\nthird\n');
    writeFileSync(join(original, 'my  notes.md'), 'Keep the two spaces in this filename.\n');
    execFileSync('git', ['add', '.'], { cwd: original });
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.test',
        'commit',
        '-qm',
        'Fixture',
      ],
      { cwd: original },
    );
    await corral.open('/');
    await page.setViewportSize({ width: 1262, height: 833 });
    const folder = await openFolderSettings(page);
    await folder.getByLabel('Path on this computer').fill(original);
    await folder.getByRole('button', { name: 'Link folder', exact: true }).click();
    await expect(folder).toContainText('no uncommitted changes');
    await closeSettings(page);
    await page.getByRole('button', { name: 'New conversation', exact: true }).click();
    const box = requestBox(page);
    await box.fill('@README');
    await page
      .getByRole('listbox', { name: 'References' })
      .getByRole('option')
      .filter({ hasText: 'README.md' })
      .click();
    // The file viewer is the panel's Files tab now.
    await openPanelTab(page, 'Files');
    await page.getByRole('treeitem', { name: 'README.md', exact: true }).click();
    const more = page.getByRole('button', { name: 'More actions for README.md', exact: true });
    const pick = page.getByRole('menuitem', { name: 'Reference lines…', exact: true });
    const reference = page.getByRole('dialog', { name: 'Reference lines', exact: true });
    await more.click();
    await pick.click();
    await expect(reference.getByLabel('From line', { exact: true })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(more).toBeFocused();
    await more.press('Enter');
    await pick.click();
    await reference.getByLabel('To line', { exact: true }).fill('3');
    await reference.getByRole('button', { name: 'Reference lines', exact: true }).click();
    await expect(reference).toHaveCount(0);
    await expect(box).toBeFocused();
    await page.keyboard.press('x');
    await expect(box).toHaveValue('@README.md @README.md:L1-L3 x');
    await page.keyboard.press('Backspace');
    await closePanel(page);
    await box.press('End');
    await box.press('Space');
    await box.press('@');
    await page
      .getByRole('listbox', { name: 'References' })
      .getByRole('option')
      .filter({ hasText: 'my  notes.md' })
      .click();
    const prefix = 'a  b\n```ts\n    indented();\n```\nRead ';
    await box.fill(`${prefix}@README.md @README.md:L1-L3 @"my  notes.md"`);
    const full = page.getByRole('button', { name: 'Remove reference README.md', exact: true });
    const range = page.getByRole('button', {
      name: 'Remove reference README.md:L1-L3',
      exact: true,
    });
    await expect(full).toBeVisible();
    await expect(range).toBeVisible();
    await full.click();
    await expect(page.getByRole('listbox', { name: 'References' })).toHaveCount(0);
    await expect(box).toHaveValue(`${prefix}@README.md:L1-L3 @"my  notes.md"`);
    await expect(range).toBeVisible();
    await expect(box).toHaveValue(/@README\.md:L1-L3/);
    await page.evaluate(() => localStorage.setItem('corral:locale', 'ko'));
    await page.reload();
    const koreanBox = page.getByRole('combobox', { name: '요청', exact: true });
    const koreanRange = page.getByRole('button', {
      name: 'README.md:L1-L3 참조 빼기',
      exact: true,
    });
    await expect(koreanRange).toBeVisible();
    await koreanRange.click();
    await expect(koreanBox).toHaveValue(`${prefix}@"my  notes.md"`);
    await expect(page.getByRole('listbox', { name: '참조', exact: true })).toHaveCount(0);
    await page.evaluate(() => localStorage.setItem('corral:locale', 'en'));
    await page.reload();
    await expect(
      page.getByRole('button', { name: 'Remove reference "my  notes.md"', exact: true }),
    ).toBeVisible();
    await expect(box).not.toHaveValue(/:L1-L3/);
    await box.fill('/');
    await expect(page.getByRole('listbox', { name: 'Commands' })).toBeVisible();
    await box.press('Escape');
    await expect(box).toHaveValue('');
    await expect(box).toBeFocused();
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
    await box.fill('/typed-command');
    await box.press('Escape');
    await expect(box).toHaveValue('/typed-command');
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(box).toBeInViewport();
    await expect(box).toHaveAccessibleDescription(
      'Send to: new run in this conversation · new request',
    );
    await expect(page.getByTestId('composer-destination')).toHaveText(
      'Send to: new run in this conversation · new request',
    );
    await page.screenshot({ path: testInfo.outputPath('composer-destination-narrow.png') });
    expect(corral.server.coordinator.listRuns()).toHaveLength(0);
    expect(corral.errors).toEqual([]);
  } finally {
    rmSync(original, { recursive: true, force: true });
  }
});

test.describe('command selection', () => {
  test.use({ hasTouch: true });
  test('preserves the draft on cancelled pointer gestures and applies click, tap and Enter once', async ({
    page,
    corral,
  }) => {
    await corral.open('/');
    await page.getByRole('button', { name: 'New conversation', exact: true }).click();
    const box = requestBox(page);
    const changes: boolean[] = [];
    page.on('request', (request) => {
      if (
        request.method() === 'PATCH' &&
        new URL(request.url()).pathname.endsWith(new URL(page.url()).pathname)
      ) {
        const value = request.postDataJSON().pinned;
        if (typeof value === 'boolean') changes.push(value);
      }
    });
    await box.fill('/pin');
    // With a primary selection, Linux can paste into the focused box on middle release.
    await box.press('ControlOrMeta+a');
    await box.press('End');
    const row = page.getByRole('option').filter({ hasText: '/pin' }).first();
    for (const button of ['right', 'middle', 'left'] as const) {
      await row.hover();
      await page.mouse.down({ button });
      await expect(box).toHaveValue('/pin');
      if (button === 'left') await page.mouse.move(1, 1);
      await page.mouse.up({ button });
      await expect(box).toHaveValue('/pin');
      await expect(box).toBeFocused();
      expect(changes).toEqual([]);
    }
    await row.click();
    await expect.poll(() => changes).toEqual([true]);
    await box.fill('/unpin');
    await page.getByRole('option').filter({ hasText: '/unpin' }).first().tap();
    await expect.poll(() => changes).toEqual([true, false]);
    await box.fill('/pin');
    await expect(row).toBeVisible();
    await box.press('Enter');
    await expect.poll(() => changes).toEqual([true, false, true]);
    await expect(box).toHaveValue('');
    expect(corral.errors).toEqual([]);
  });
  test('shows the reason for unavailable exact commands in English and Korean', async ({
    page,
    corral,
  }) => {
    await corral.open('/');
    await newConversation(page);
    const box = page.locator('[data-composer-input]:visible');
    for (const [locale, command, reason] of [
      ['en', '/pause', 'Only a running request can be paused.'],
      ['ko', '/stop', '중지할 요청이 없습니다.'],
    ] as const) {
      await page.evaluate((value) => localStorage.setItem('corral:locale', value), locale);
      await page.reload();
      await box.fill(command);
      const url = page.url();
      const disabled = page.getByRole('option', { disabled: true }).filter({ hasText: command });
      await expect(disabled).toContainText(reason);
      for (const key of ['Enter', 'Tab']) {
        await box.press(key);
        await expect(box).toHaveValue(command);
        await expect(box).toBeFocused();
        await expect(page).toHaveURL(url);
        await expect(disabled).toBeVisible();
      }
      await box.press('Home');
      await box.press('ArrowRight');
      await expect(disabled).toContainText(reason);
      await box.press('Tab');
      await expect(box).toHaveValue(command);
      await box.press('ControlOrMeta+a');
      await expect(disabled).toContainText(reason);
      await box.press('Enter');
      await expect(box).toHaveValue(command);
      await expect(box).toBeFocused();
      await expect(page).toHaveURL(url);
    }
    expect(corral.server.coordinator.listRuns()).toHaveLength(0);
    expect(corral.errors).toEqual([]);
  });
});

test.describe('viewed and active execution', () => {
  let reply = Promise.resolve();
  let releaseReply = () => {};
  const holdReply = () => {
    reply = new Promise<void>((resolve) => {
      releaseReply = resolve;
    });
  };
  test.use({ agentReply: { reply: () => 'Deterministic reply', beforeReply: () => reply } });
  test('runs an available pause command once from the keyboard', async ({ page, corral }) => {
    holdReply();
    try {
      await corral.open('/');
      await page.getByRole('button', { name: 'New conversation', exact: true }).click();
      const box = requestBox(page);
      await box.fill('Keep this request active.');
      await box.press('Enter');
      await expect(runGoing(page)).toBeVisible();
      let pauses = 0;
      page.on('request', (r) => {
        if (
          r.method() === 'POST' &&
          r.url().endsWith('/commands') &&
          r.postDataJSON()?.type === 'pause'
        )
          pauses++;
      });
      await box.fill('/pause');
      await expect(page.getByRole('option').filter({ hasText: '/pause' }).first()).toBeEnabled();
      await box.press('Enter');
      await expect.poll(() => corral.server.coordinator.listRuns()[0]?.status).toBe('pausing');
      releaseReply();
      await expect.poll(() => corral.server.coordinator.listRuns()[0]?.status).toBe('paused');
      expect(pauses).toBe(1);
      await expect(box).toHaveValue('');
      await box.fill('/resume');
      await expect(page.getByRole('option').filter({ hasText: '/resume' }).first()).toBeEnabled();
      await box.press('Enter');
      await expect.poll(() => corral.server.coordinator.listRuns()[0]?.status).toBe('succeeded');
    } finally {
      releaseReply();
    }
  });
  // workbench.md: a next request is decided when it is sent, so while Run #2 works it waits behind
  // it; choosing an instruction and then the next request again keeps the draft, and visiting the
  // run record changes neither the draft nor where it goes. The conversation speaks of the active
  // run although the address still selects Run #1 (chat-widgets-contract.md 3.1).
  test('speaks of the active run whatever the address selects and keeps a next request waiting behind it', async ({
    page,
    corral,
  }, testInfo) => {
    holdReply();
    try {
      await corral.open('/');
      await page.getByRole('button', { name: 'New conversation', exact: true }).click();
      const box = requestBox(page);
      await box.fill('First request');
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      await expect.poll(() => corral.server.coordinator.listRuns()[0]?.status).toBe('running');
      const first = corral.server.coordinator.listRuns()[0];
      if (!first) throw new Error('First run missing');
      await stopRun(page);
      releaseReply();
      await expect.poll(() => corral.server.coordinator.listRuns()[0]?.status).toBe('cancelled');
      // The address selects Run #1: its tab opens beside the conversation.
      const sessionUrl = new URL(page.url());
      sessionUrl.search = new URLSearchParams({ panel: 'run', run: first.runId }).toString();
      await page.goto(sessionUrl.href);
      holdReply();
      await box.fill('Second request');
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      // The address still selects Run #1; the activity bar follows Run #2 and nothing in the
      // composer tells of Run #1.
      await expect(runGoing(page)).toBeVisible();
      expect(new URL(page.url()).searchParams.get('run')).toBe(first.runId);
      await expect(page.getByTestId('viewed-run-warning')).toHaveCount(0);
      await expect(activityBar(page)).not.toContainText('Selected run');
      await expect(
        page.getByTestId('chat-composer').getByRole('button', { name: 'View active run' }),
      ).toHaveCount(0);
      // While Run #2 goes the send key joins it.
      await expect(page.getByTestId('composer-destination')).toHaveText(
        'Message the agent working on this request',
      );
      // `/next` picks a next request once; it waits behind the active run.
      await slash(page, 'next');
      await expect(box).toHaveValue('/next ');
      await box.pressSequentially('Keep this next request');
      await expect(page.getByTestId('composer-destination')).toHaveText(
        'Send to: after the current run in this conversation · next request',
      );
      await page.screenshot({ path: testInfo.outputPath('composer-active-run.png') });
      // The active run's record, then back to the conversation alone.
      await openPanelTab(page, 'Trace', { run: 2 });
      await closePanel(page);
      await expect(runGoing(page)).toBeVisible();
      await expect(box).toHaveValue('/next Keep this next request');
      await expect(page.getByTestId('composer-destination')).toHaveText(
        'Send to: after the current run in this conversation · next request',
      );
      expect(corral.errors).toEqual([]);
    } finally {
      releaseReply();
    }
  });

  test('the stop shortcut stops the active run while viewing an older execution record', async ({
    page,
    corral,
  }) => {
    holdReply();
    try {
      await corral.open('/');
      await page.getByRole('button', { name: 'New conversation', exact: true }).click();
      const box = requestBox(page);
      await box.fill('First request');
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      await expect.poll(() => corral.server.coordinator.listRuns()[0]?.status).toBe('running');
      const first = corral.server.coordinator.listRuns()[0];
      if (!first) throw new Error('First run missing');
      await stopRun(page);
      releaseReply();
      await expect.poll(() => corral.server.coordinator.listRuns()[0]?.status).toBe('cancelled');

      // Run #1's record beside the conversation.
      const sessionUrl = new URL(page.url());
      sessionUrl.search = new URLSearchParams({ panel: 'run', run: first.runId }).toString();
      await page.goto(sessionUrl.href);
      holdReply();
      await box.fill('Second request');
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      await expect(runGoing(page)).toBeVisible();
      const second = corral.server.coordinator.listRuns()[0];
      if (!second || second.runId === first.runId) throw new Error('Active run missing');
      await expect(panelTabNamed(page, 'Trace')).toHaveAttribute('aria-selected', 'true');
      await expect.poll(() => new URL(page.url()).searchParams.get('run')).toBe(first.runId);

      const cancellations: { runId: string; type: string }[] = [];
      page.on('request', (request) => {
        if (request.method() !== 'POST' || !request.url().endsWith('/commands')) return;
        const command = request.postDataJSON() as { runId: string; type: string };
        if (command.type === 'cancel') cancellations.push(command);
      });
      // A conversation turn: the shortcut stops it without asking.
      await page.keyboard.press('ControlOrMeta+.');
      await expect(stopConfirmation(page)).toHaveCount(0);
      await expect
        .poll(() => cancellations.map((command) => command.runId))
        .toEqual([second.runId]);
      releaseReply();
      await expect
        .poll(() => corral.server.coordinator.getSnapshot(second.runId).projection.status)
        .toBe('cancelled');
      expect(corral.errors).toEqual([]);
    } finally {
      releaseReply();
    }
  });

  // features/execution-monitor.md: while the run record shows a past run and another run of the
  // session goes, one line above the header names that run and leads to it, over the
  // conversation (maximized or a drawer) and only while that run has no tab; beside the
  // conversation, which says the active run, the record does not.
  test('the run record of a past request returns to current work in the same tab', async ({
    page,
    corral,
  }, testInfo) => {
    holdReply();
    try {
      await corral.open('/');
      await page.getByRole('button', { name: 'New conversation', exact: true }).click();
      const box = requestBox(page);
      await box.fill('First request');
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      await expect.poll(() => corral.server.coordinator.listRuns()[0]?.status).toBe('running');
      const first = corral.server.coordinator.listRuns()[0];
      if (!first) throw new Error('First run missing');
      await stopRun(page);
      releaseReply();
      await expect.poll(() => corral.server.coordinator.listRuns()[0]?.status).toBe('cancelled');
      holdReply();
      await box.fill('Second request');
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      await expect(runGoing(page)).toBeVisible();
      const second = corral.server.coordinator.listRuns()[0];
      if (!second || second.runId === first.runId) throw new Error('Active run missing');

      await openPanelTab(page, 'Trace', { run: 1 });
      const record = panelContent(page, 'Trace');
      const line = record.getByTestId('run-active-elsewhere');
      await expect(record.getByTestId('run-monitor')).toBeVisible();
      // The top bar's path ends at the conversation: no run there.
      await expect(page.getByRole('banner').getByRole('button', { name: /Run #\d/ })).toHaveCount(
        0,
      );
      await expect(line).toHaveAccessibleName('Back to current work');
      await maximizePanel(page);
      await expect(line).toBeVisible();
      await expect(record.locator('[data-trace-requests]')).toHaveCSS(
        'height',
        await line.evaluate((button) => getComputedStyle(button).height),
      );
      // On a narrow header the line keeps its control on screen. Without room beside the
      // conversation the panel withdraws, and its toggle brings it back as a drawer.
      await restorePanel(page);
      await page.setViewportSize({ width: 390, height: 844 });
      await panelToggle(page).click();
      await expect(line).toBeInViewport();
      await page.screenshot({ path: testInfo.outputPath('run-active-elsewhere-narrow.png') });
      await line.click();
      await expect.poll(() => new URL(page.url()).searchParams.get('run')).toBe(second.runId);
      await expect(panelTabNamed(page, 'Trace')).toBeFocused();
      await expect(panelTabNamed(page, 'Trace')).toHaveAttribute('aria-selected', 'true');
      // The active run's own record has no such line.
      await expect(panelContent(page, 'Trace').getByTestId('run-monitor')).toBeVisible();
      await expect(panelContent(page, 'Trace').getByTestId('run-active-elsewhere')).toHaveCount(0);
      await record.locator('[data-trace-requests]').click();
      await page.locator('[data-run-history-row]').last().click();
      await expect(record.getByTestId('run-monitor')).toBeVisible();
      await expect(line).toHaveAccessibleName('Back to current work');
      await page.setViewportSize({ width: 1280, height: 800 });
      // Choosing it changed neither the draft nor where the composer sends.
      await closePanel(page);
      await expect(page.getByTestId('composer-destination')).toHaveText(
        'Message the agent working on this request',
      );
      expect(corral.errors).toEqual([]);
    } finally {
      releaseReply();
    }
  });
  test('the replacement request action respects interface density', async ({
    page,
    corral,
  }, testInfo) => {
    holdReply();
    try {
      await corral.open('/');
      await page.getByRole('button', { name: 'New conversation', exact: true }).click();
      const box = requestBox(page);
      await box.fill('Initial local request');
      await box.press('Enter');
      await expect(page.getByTestId('composer-destination')).toHaveText(
        'Message the agent working on this request',
      );
      await box.fill('Only for the first run');
      const send = page.getByRole('button', { name: 'Send', exact: true });
      await expect(page.getByRole('button', { name: 'Send as the next request' })).toHaveCSS(
        'height',
        await send.evaluate((button) => getComputedStyle(button).height),
      );
      releaseReply();
      const action = page.getByRole('button', { name: 'Send as new request', exact: true });
      await expect(action).toBeVisible();
      const snapshot = async (density: string) => {
        const measured = await action.evaluate((button) => ({
          size: button.dataset.size,
          height: button.getBoundingClientRect().height,
        }));
        await page.getByTestId('chat-composer').screenshot({
          path: testInfo.outputPath(`join-action-${density}.png`),
          animations: 'disabled',
        });
        return measured;
      };
      const ordinary = await snapshot('default');
      const dialog = await openSettings(page, 'General');
      await dialog.getByRole('combobox', { name: 'Interface density', exact: true }).click();
      await page.getByRole('option', { name: 'Compact', exact: true }).click();
      await closeSettings(page);
      const compact = await snapshot('compact');
      expect(ordinary).toEqual({ size: 'default', height: 36 });
      expect(compact).toEqual({ size: 'compact', height: 28 });
      await expect(box).toHaveValue('Only for the first run');
      expect(corral.errors).toEqual([]);
    } finally {
      releaseReply();
    }
  });
  test('A steering message remains a draft if the request ends while typing or a replacement starts before reload', async ({
    page,
    corral,
  }, testInfo) => {
    holdReply();
    try {
      await corral.open('/');
      await page.getByRole('button', { name: 'New conversation', exact: true }).click();
      const box = requestBox(page);
      await box.fill('Initial local request');
      await box.press('Enter');
      await expect(page.getByTestId('composer-destination')).toHaveText(
        'Message the agent working on this request',
      );
      await box.fill('Only for the first run');
      await expect(box).toHaveValue('Only for the first run');
      const original = corral.server.coordinator.listRuns()[0];
      if (!original) throw new Error('Initial run missing');
      releaseReply();
      const status = (id: string) => corral.server.coordinator.getSnapshot(id).projection.status;
      await expect.poll(() => status(original.runId)).toBe('succeeded');
      const confirm = page.getByRole('button', { name: 'Send as new request', exact: true });
      await expect(confirm).toBeVisible();
      await box.press('Enter');
      await expect(box).toHaveValue('Only for the first run');
      expect(corral.server.coordinator.listRuns()).toHaveLength(1);
      const sessionPath = new URL(page.url()).pathname;
      await page.reload();
      await expect(confirm).toBeVisible();
      await openPanelTab(page, 'Trace', { run: 1 });
      await expect(panelTabNamed(page, 'Trace')).toHaveAttribute('aria-selected', 'true');
      const base = corral.server.url;
      const { csrfToken } = await (await page.request.get(`${base}/api/v1/session`)).json();
      const session = await (await page.request.get(`${base}/api/v1${sessionPath}`)).json();
      holdReply();
      const response = await page.request.post(`${base}/api/v1/runs`, {
        headers: { origin: base, 'x-corral-csrf': csrfToken },
        data: {
          schemaVersion: '0.1',
          commandId: 'replacement-run',
          sessionId: session.sessionId,
          choice: { modelProfile: 'model-a' },
          brief: 'Replacement request.',
          mode: 'mock',
        },
      });
      expect(response.ok(), await response.text()).toBe(true);
      const replacement = (await response.json()).runId;
      await expect.poll(() => status(replacement)).toBe('running');
      await page.reload();
      await expect(confirm).toBeVisible();
      await expect(page.locator('[data-trace-requests]')).toBeVisible();
      await expect(page.getByTestId('run-active-elsewhere')).toHaveCount(0);
      await openPanelTab(page, 'Trace', { run: 1 });
      await expect(page.getByTestId('run-active-elsewhere')).toHaveAccessibleName(
        'Back to current work',
      );
      const toolLine = page.getByTestId('chat-composer');
      await expect(toolLine.locator('[data-slot="composer-target-pending"]')).toHaveCount(0);
      await expect(toolLine.locator('[data-slot="composer-target"]')).toHaveCount(0);
      await expect(toolLine.locator('[data-slot="composer-keys"]')).toHaveCount(0);
      await expect(toolLine.locator('[data-slot="composer-send-menu"]')).toHaveCount(0);
      await expect(box).toHaveAccessibleDescription('The work you were responding to has ended.');
      const mutations: string[] = [];
      page.on('request', (req) => {
        if (req.method() === 'POST') mutations.push(new URL(req.url()).pathname);
      });
      await box.press('Enter');
      await expect(box).toHaveValue('Only for the first run');
      await expect(confirm).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath('join-draft-replacement.png') });
      expect(mutations.filter((path) => /commands|entries|\/runs$/.test(path))).toEqual([]);
      expect(corral.server.coordinator.listRuns()).toHaveLength(2);
      await confirm.press('Enter');
      await expect(box).toHaveValue('');
      const entries = await (await page.request.get(`${base}/api/v1${sessionPath}`)).json();
      expect(
        entries.entries.filter((e: { text: string }) => e.text === 'Only for the first run'),
      ).toMatchObject([{ intent: 'queue' }]);
      expect(corral.errors).toEqual([]);
    } finally {
      releaseReply();
    }
  });
});
