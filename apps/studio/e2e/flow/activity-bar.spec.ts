import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fauxAssistantMessage, fauxToolCall } from '@corral/server/testing';
import type { Page } from '@playwright/test';
import en from '../../../../packages/react/src/messages/en.json' with { type: 'json' };
import ko from '../../../../packages/react/src/messages/ko.json' with { type: 'json' };
import { templateForWorkspace } from '../../src/demo/templates.ts';
import { expect, type Harness, loadTools, test } from '../server/harness.ts';
import {
  activityBar,
  activityLine,
  askBeforeTools,
  closePanel,
  closeSettings,
  earlierRequests,
  newConversation,
  openActivity,
  openFolderSettings,
  openPanelTab,
  requestBox,
  runGoing,
} from '../workbench.ts';
import {
  countVisibleLabels,
  createProbe,
  duplicateLabels,
  measureChrome,
  type ShiftResult,
  waitForStill,
} from './probe.ts';

// The composer's activity bar (docs/specs/features/composer-flow.md "활동 바"), in the scenes of
// docs/guides/testing.md "흐름 장면": (①) one height with and without a run, in both themes, the
// fixed areas within their bound and nothing on screen moving as a run starts and ends; (②) a
// team's roles, none named on the bar while its row is on screen, and the join target chosen
// from the bar; (④) one keyboard-safe approval in the dock while reading above; (⑤) a send
// never stops the run; (⑥) a whole command with one decision area, with the following command
// still pending after a second press at the previous location. Responses are scripted.

const OUT = join(import.meta.dirname, '..', '..', 'test-results', 'flow');
const RESULTS = join(OUT, 'activity-bar.json');
const results: Record<string, unknown> = {};
const record = (name: string, value: unknown) => {
  results[name] = value;
  mkdirSync(OUT, { recursive: true });
  writeFileSync(RESULTS, `${JSON.stringify(results, null, 2)}\n`);
};

const probeOptions = {
  itemSelector: '[data-chat-item]',
  containerSelector: '[data-testid="chat-timeline"], [data-slot="scroll-area-viewport"]',
};

function hold() {
  let open!: () => void;
  let reach!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  const reached = new Promise<void>((resolve) => {
    reach = resolve;
  });
  return { open, opened, reach, reached };
}

async function barHeights(page: Page) {
  const heights: Record<string, number> = {};
  for (const scheme of ['light', 'dark'] as const) {
    // The app follows the system theme (its default) with the dark class on the root.
    await page.emulateMedia({ colorScheme: scheme });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.classList.contains('dark')))
      .toBe(scheme === 'dark');
    await waitForStill(page, { stillMs: 600 });
    heights[scheme] = (await activityLine(page).boundingBox())?.height ?? 0;
  }
  await page.emulateMedia({ colorScheme: 'light' });
  return heights;
}

async function noDuplicates(page: Page, where: string) {
  expect.soft(await duplicateLabels(page), `${where}: a state name on screen twice`).toEqual({});
}

/** How many times the activity bar writes a word whole: drawn, in view, not for AT alone. */
function writtenInBar(page: Page, word: string) {
  return page.evaluate((word) => {
    let count = 0;
    const bar = document.querySelector('[data-testid="activity-bar"]') ?? document.body;
    const walker = document.createTreeWalker(bar, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (node.textContent?.trim() !== word || !parent) continue;
      if (parent.closest('.sr-only, [inert], [aria-hidden="true"]')) continue;
      if (!parent.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      const box = parent.getBoundingClientRect();
      if (box.width && box.height && box.bottom > 0 && box.top < innerHeight) count += 1;
    }
    return count;
  }, word);
}

/** How many times visible text on screen holds `words`, in any text node. */
function saidOnScreen(page: Page, words: string) {
  return page.evaluate((words) => {
    let count = 0;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      const text = node.textContent ?? '';
      if (!parent || !text.includes(words)) continue;
      if (parent.closest('.sr-only, [inert], [aria-hidden="true"]')) continue;
      if (!parent.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      const box = parent.getBoundingClientRect();
      if (box.width && box.height && box.bottom > 0 && box.top < innerHeight)
        count += text.split(words).length - 1;
    }
    return count;
  }, words);
}

/** The largest shift of the conversation items alone. */
function itemShift(result: ShiftResult) {
  const values = result.items
    .filter((item) => item.kind === 'item')
    .flatMap((item) => [item.maxContainerShiftYPx, item.maxContainerShiftXPx]);
  return values.length ? Math.max(...values) : null;
}

async function steady(page: Page, name: string, happen: () => Promise<void>) {
  const probe = createProbe(page, probeOptions);
  await probe.start(name);
  await happen();
  await waitForStill(page);
  const result = await probe.stop();
  const shift = itemShift(result);
  record(name, { shift, input: result.maxInputBottomChangePx, tail: result.maxTailGapChangePx });
  expect(result.samples.tracked.item, `${name}: conversation items`).toBeGreaterThan(0);
  expect.soft(shift, `${name}: existing items move`).toBeLessThanOrEqual(1);
  expect.soft(result.maxInputBottomChangePx, `${name}: input bottom`).toBe(0);
}

test.use({ live: true, codexLogin: true });

test('① the bar keeps one height with and without a run, in both themes, and moves nothing', async ({
  page,
  corral,
}) => {
  test.setTimeout(150_000);
  const reply = hold();
  corral.fake?.setResponses([
    fauxAssistantMessage('A first short answer.'),
    async () => {
      reply.reach();
      await reply.opened;
      return fauxAssistantMessage('Second answer.');
    },
  ]);
  await corral.open('/projects/default');
  await newConversation(page);
  await expect(activityBar(page)).toHaveAttribute('data-line', 'none');
  const empty = await barHeights(page);

  await requestBox(page).fill('First request');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByTestId('chat-result')).toBeVisible({ timeout: 30_000 });
  await expect(runGoing(page)).toHaveCount(0);
  await waitForStill(page);
  const idle = await barHeights(page);
  await noDuplicates(page, 'idle');
  // The fixed areas: the idle composer, and the top bar with it.
  const chrome = await measureChrome(page);
  record('chrome', chrome);
  expect.soft(chrome.composerHeightPx ?? 999, 'idle composer').toBeLessThanOrEqual(148);
  expect
    .soft((chrome.composerHeightPx ?? 999) + (chrome.topBarHeightPx ?? 999), 'fixed areas')
    .toBeLessThanOrEqual(200);

  await requestBox(page).fill('Second request');
  await waitForStill(page);
  await steady(page, 'send-to-start', async () => {
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await reply.reached;
    await expect(runGoing(page)).toBeVisible();
  });
  // Stop stays in the header. It cannot take the place of the disabled empty Send button.
  const stop = activityLine(page).getByRole('button', { name: 'Stop', exact: true });
  const send = page.getByRole('button', { name: 'Send', exact: true });
  await expect(stop).toBeVisible();
  await expect(send).toBeVisible();
  await expect(send).toBeDisabled();
  const glyph = await stop.evaluate((button) => {
    const mark = button.querySelector('svg');
    const box = mark?.getBoundingClientRect();
    return {
      width: box?.width ?? 0,
      height: box?.height ?? 0,
      mark: mark ? getComputedStyle(mark).fill : '',
      button: getComputedStyle(button).backgroundColor,
    };
  });
  expect(glyph.width).toBeGreaterThanOrEqual(10);
  expect(glyph.height).toBeGreaterThanOrEqual(10);
  expect(glyph.mark).not.toBe(glyph.button);
  const running = await barHeights(page);
  await noDuplicates(page, 'running');
  // The top bar says nothing of the run.
  await expect(page.getByRole('banner')).not.toContainText(/Working|Running/);

  await steady(page, 'run-end', async () => {
    reply.open();
    await expect(runGoing(page)).toHaveCount(0, { timeout: 30_000 });
  });
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeVisible();
  const ended = await barHeights(page);
  await noDuplicates(page, 'ended');
  record('heights', { empty, idle, running, ended });
  // Once the conversation has started the bar holds one height; before that it takes no line
  // while it says nothing (composer-flow.md "화면 틀").
  for (const [name, heights] of Object.entries({ running, ended }))
    expect.soft(heights, `${name}: bar height`).toEqual(idle);
  expect(idle.light).toBeGreaterThan(0);
  for (const scheme of ['light', 'dark'] as const)
    expect.soft(empty[scheme], `empty: no line (${scheme})`).toBeLessThan(idle[scheme] ?? 0);
  expect(corral.errors).toEqual([]);
});

/** The lead of a team session hands two tasks to its team and waits; the tasks hold. */
function teamResponses(children: Promise<void>) {
  const step = async (context: { messages: unknown[] }) => {
    const all = JSON.stringify(context.messages);
    const messages = context.messages as { role: string; content?: unknown }[];
    const results = messages.filter((message) => message.role === 'toolResult');
    const lead = all.includes('You lead a team');
    // The host's own calls (the session title) are answered at once.
    if (!lead && !all.includes('Read the session store') && !all.includes('Draft the fix'))
      return fauxAssistantMessage('Fix the slow login');
    if (lead) {
      if (!results.length) return loadTools('spawn_subagents', 'await_tasks');
      if (results.length === 1)
        return fauxAssistantMessage(
          [
            fauxToolCall('spawn_subagents', {
              tasks: [
                {
                  targetNodeId: 'team_researcher',
                  title: 'Read the session store',
                  brief: 'Read the session store.',
                },
                { targetNodeId: 'team_writer', title: 'Draft the fix', brief: 'Draft the fix.' },
              ],
            }),
          ],
          { stopReason: 'toolUse' },
        );
      const content = (results.at(-1) as { content?: { type: string; text?: string }[] }).content;
      const text = content?.find((part) => part.type === 'text')?.text ?? '{}';
      let taskIds: string[] = [];
      try {
        taskIds = (JSON.parse(text) as { taskIds?: string[] }).taskIds ?? [];
      } catch {
        taskIds = [];
      }
      if (results.length === 2)
        return fauxAssistantMessage([fauxToolCall('await_tasks', { taskIds })], {
          stopReason: 'toolUse',
        });
      return fauxAssistantMessage('The team is done.');
    }
    await children;
    return fauxAssistantMessage('Child done.');
  };
  return Array.from({ length: 12 }, () => step);
}

async function teamSession(page: Page, corral: Harness) {
  const definition = structuredClone(templateForWorkspace('research-team', 'activity').definition);
  await corral.open('/');
  const sessionId = await page.evaluate(
    async ({ definition }) => {
      const { csrfToken } = await (await fetch('/api/v1/session')).json();
      const call = async (path: string, body: unknown) => {
        const response = await fetch(`/api/v1${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
          body: JSON.stringify(body),
        });
        if (!response.ok) throw new Error(`Fixture ${path}: ${response.status}`);
        return response.json();
      };
      const { record } = await call('/corrals', { definition });
      const { session } = await call('/sessions', {
        projectId: 'default',
        title: 'Fix the slow login',
        corralId: record.corralId,
      });
      return session.sessionId as string;
    },
    { definition },
  );
  await corral.open(`/sessions/${sessionId}`);
  return sessionId;
}

for (const [locale, labels] of [
  ['en', en.Composer],
  ['ko', ko.Composer],
] as const) {
  test(`names each send destination in the visible order in ${locale}`, async ({
    page,
    corral,
  }) => {
    const children = hold();
    corral.fake?.setResponses(teamResponses(children.opened) as never);
    try {
      await page.addInitScript((lang) => localStorage.setItem('corral:locale', lang), locale);
      await teamSession(page, corral);
      const input = page.locator('[data-composer-input]:visible');
      const send = page.getByRole('button', { name: labels.sendAs.new, exact: true });
      const target = page.locator('button[data-slot="composer-target"]');
      const change = page.locator('[data-slot="composer-send-menu"]');
      await input.fill('Find why login is slow and fix it.');
      await expect(send).toBeEnabled();
      await expect(change).toHaveCount(0);
      await send.click();
      await expect(target).toBeVisible({ timeout: 30000 });
      await target.click();
      await page.getByRole('menuitemradio', { checked: false }).first().click();
      await input.fill('Keep this draft');
      await expect(change).toHaveAccessibleDescription(
        new RegExp('Alt\\+Shift\\+↵ ' + labels.keyHint.join),
      );
      for (const kind of ['join', 'interrupt', 'queue'] as const) {
        await change.click();
        await page.getByRole('menuitemradio', { name: new RegExp(labels.sendAs[kind]) }).click();
        await expect(send).toHaveAccessibleName(labels.sendAs.new);
        if (kind === 'queue') {
          await expect(target).toHaveCount(0);
          await expect(page.locator('[data-slot="composer-route"]')).toContainText(
            labels.queueDestination,
          );
          await expect(send).toHaveAttribute('aria-description', labels.sendAs.queue);
        } else {
          await expect(target).toContainText(labels.sendAs[kind] + ' · ');
          const visible = (await target.innerText()).trim();
          await expect(target).toHaveAccessibleName(visible);
          await expect(send).toHaveAttribute('aria-description', visible);
        }
      }
      await expect(input).toHaveValue('Keep this draft');
      expect(corral.errors).toEqual([]);
    } finally {
      children.open();
    }
  });
}

test('② a team: the bar names no role whose row is on screen, and joins from its panel', async ({
  page,
  corral,
}) => {
  test.setTimeout(150_000);
  const children = hold();
  corral.fake?.setResponses(teamResponses(children.opened) as never);
  try {
    const sessionId = await teamSession(page, corral);
    // Earlier requests above, so the run's rows can leave the screen.
    await earlierRequests(page, sessionId, 20);
    await page.reload();
    await requestBox(page).fill('Find why login is slow and fix it.');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(runGoing(page)).toBeVisible({ timeout: 30_000 });
    const run = () => corral.server.coordinator.listRuns()[0];
    await expect
      .poll(
        () => {
          const current = run();
          return current
            ? Object.keys(
                corral.server.coordinator.getSnapshot(current.runId).projection.executions,
              ).length
            : 0;
        },
        { timeout: 30_000 },
      )
      .toBeGreaterThanOrEqual(3);
    await waitForStill(page);
    await noDuplicates(page, 'team');
    const snapshot = page.locator('[data-run-snapshot-row]');
    const workingMark = snapshot.getByRole('img', { name: 'Working', exact: true });
    await expect(workingMark).toBeVisible();
    await expect(snapshot).not.toContainText('Working');
    // The work log open, its role rows say what each role waits for beside its state; the
    // line does not say it again (presence.md "한 화면에 한 번").
    const head = page.locator('[data-chat-part="head"] button[aria-expanded]').last();
    await head.click();
    await expect(head).toHaveAttribute('aria-expanded', 'true');
    await waitForStill(page);
    const details: Record<string, number> = {};
    for (const words of Object.values(en.Presence.detail))
      details[words] = await saidOnScreen(page, words);
    record('team-details', { details, closed: (await activityLine(page).innerText()).trim() });
    for (const [words, count] of Object.entries(details))
      expect.soft(count, `"${words}" said on screen`).toBeLessThanOrEqual(1);
    await head.click();
    await expect(head).toHaveAttribute('aria-expanded', 'false');
    await waitForStill(page);
    const visible = Object.keys((await countVisibleLabels(page)).labels);
    const closed = (await activityLine(page).innerText()).trim();

    // The panel lists every role, by name.
    await openActivity(page);
    const rows = activityBar(page).locator('[data-activity-role]');
    await expect(rows).toHaveCount(3);
    const roles: { id: string; name: string }[] = [];
    for (const row of await rows.all())
      roles.push({
        id: (await row.getAttribute('data-activity-role')) ?? '',
        // textContent: the name is whole; innerText breaks it at the name's floor.
        name: ((await row.locator('[data-activity-name]').textContent()) ?? '').trim(),
      });
    const lead = run()
      ? corral.server.coordinator.getSnapshot(run()?.runId ?? '').projection.executionOrder[0]
      : undefined;
    record('team', { closed, visible, roles, lead });
    // A role whose state is on screen (its own row, or the run row for the lead) is not named.
    for (const role of roles) {
      const seen =
        visible.includes(`execution:${role.id}`) ||
        (role.id === lead && visible.includes(`run:${run()?.runId}`));
      if (seen) expect.soft(closed, `${role.name} is on screen`).not.toContain(`${role.name}:`);
    }
    await noDuplicates(page, 'team panel');

    // Join another role from its row: the tool line's target follows.
    const other = roles.find((role) => role.id !== lead);
    if (!other) throw new Error('A second role is missing');
    await activityBar(page)
      .getByRole('button', { name: `Join ${other.name}`, exact: true })
      .click();
    await expect(page.locator('[data-slot="composer-target"]').first()).toContainText(other.name);
    await expect(activityBar(page).locator(`[data-activity-role="${other.id}"]`)).toContainText(
      'Join target',
    );
    await expect(requestBox(page)).toBeFocused();

    // The rows scrolled far away, the panel open: what its rows say, the line does not say again.
    const timeline = page.getByTestId('chat-timeline');
    await timeline.hover({ position: { x: 16, y: 120 } });
    for (let step = 0; step < 8; step += 1) await page.mouse.wheel(0, -500);
    await waitForStill(page);
    await expect(
      page
        .getByTestId('chat-timeline')
        .locator(`[data-presence-label="run:${run()?.runId}"]`)
        .first(),
    ).not.toBeInViewport();
    await openActivity(page);
    await waitForStill(page);
    const open = (await countVisibleLabels(page)).labels;
    record('panel-open-away', open);
    for (const [label, { count }] of Object.entries(open))
      expect.soft(count, `${label} on screen ${count} times`).toBe(1);
    await noDuplicates(page, 'panel open, rows away');
    await expect(workingMark).toBeVisible();
    // A working role's spinner says it works: the bar writes the word once, not once a row.
    // (The run's work flow beside the conversation has a card for each role, with its own state.)
    const working = await writtenInBar(page, 'Working');
    record('panel-open-working', { working });
    expect.soft(working, '"Working" written in the bar').toBe(1);

    // View brings the role's row back from outside the conversation's window, with the focus,
    // and changes nothing of the panel beside it.
    const panelBefore = new URL(page.url()).search;
    await activityBar(page)
      .getByRole('button', { name: `View ${other.name}`, exact: true })
      .click();
    await expect
      .poll(() =>
        page.evaluate(() => {
          const active = document.activeElement;
          const row = active?.closest('[data-chat-part^="role:"], [data-chat-item]');
          if (!row?.closest('[data-testid="chat-timeline"]')) return active?.tagName ?? null;
          const box = row.getBoundingClientRect();
          return box.bottom > 0 && box.top < innerHeight ? 'row' : 'row off screen';
        }),
      )
      .toBe('row');
    expect(new URL(page.url()).search).toBe(panelBefore);
    record('view-from-away', {
      focus: await page.evaluate(
        () =>
          document.activeElement?.closest('[data-chat-part]')?.getAttribute('data-chat-part') ??
          null,
      ),
    });
    expect(corral.errors).toEqual([]);
  } finally {
    children.open();
  }
});

test('④ a docked approval stays unique while scrolling and a held Enter settles it once', async ({
  page,
  corral,
}) => {
  test.setTimeout(150_000);
  corral.fake?.setResponses([
    fauxAssistantMessage([fauxToolCall('run_command', { command: 'echo tray-ok' })], {
      stopReason: 'toolUse',
    }),
    // The session's title and the run's last words, in whichever order they are asked for.
    fauxAssistantMessage('Done.'),
    fauxAssistantMessage('Done.'),
  ]);
  const session = await commandSession(page, corral);
  try {
    await requestBox(page).fill('Check the folder.');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    const tray = page.locator('[data-pending-tray]');
    const card = tray.locator('[data-testid^="approval-"]');
    await expect(card).toHaveCount(1, { timeout: 30_000 });
    await waitForStill(page);
    const bar = activityBar(page);
    // In view, the card alone says it.
    await expect(bar).not.toHaveAttribute('data-line', 'waiting');
    await expect(activityLine(page).getByRole('button', { name: /^Allow once/ })).toHaveCount(0);
    const approve = card.getByRole('button', { name: 'Allow once', exact: true });
    await expect(approve).toBeEnabled();
    await noDuplicates(page, 'card in view');
    const timeline = page.getByTestId('chat-timeline');
    const end = await timeline.evaluate((node) => node.scrollTop);
    await timeline.hover({ position: { x: 16, y: 200 } });
    for (let step = 0; step < 6; step += 1) await page.mouse.wheel(0, -500);
    await waitForStill(page);
    expect(await timeline.evaluate((node) => node.scrollTop)).toBeLessThan(end);
    await expect(tray).toBeInViewport();
    await expect(page.getByRole('button', { name: 'Allow once', exact: true })).toHaveCount(1);
    await expect(approve).toBeInViewport();
    await expect(card.getByRole('button', { name: 'Deny', exact: true })).toBeInViewport();
    await noDuplicates(page, 'reading above');
    const pending = () => {
      const run = corral.server.coordinator.listRuns()[0];
      return run
        ? Object.values(
            corral.server.coordinator.getSnapshot(run.runId).projection.approvals,
          ).filter((approval) => approval.status === 'pending').length
        : -1;
    };
    // Enter and Escape toggle the panel without deciding, even when the card auto-opened.
    const toggle = bar.locator('[data-activity-toggle]');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await toggle.press('Enter');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(approve).toBeHidden();
    await toggle.press('Enter');
    await expect(approve).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(toggle).toBeFocused();
    expect(pending()).toBe(1);
    await toggle.press('Enter');
    // Enter held down on Allow once: one decision, and its repeats press nothing after it, not
    // the toggle the focus goes back to.
    await expect(approve).toBeEnabled();
    await approve.focus();
    await expect(approve).toBeFocused();
    const held: (string | null)[] = [];
    for (let repeat = 0; repeat < 12; repeat += 1) {
      await page.keyboard.down('Enter');
      await page.waitForTimeout(40);
      held.push(
        await toggle.evaluateAll(([button]) => button?.getAttribute('aria-expanded') ?? null),
      );
    }
    await page.keyboard.up('Enter');
    record('enter-held', held);
    // Once the decision leaves, repeated keydown must never reopen the details.
    const closed = held.findIndex((state) => state !== 'true');
    expect(closed).toBeGreaterThanOrEqual(0);
    expect(held.slice(closed)).not.toContain('true');
    await expect.poll(pending).toBe(0);
    // The run goes on to its end; read from above, the bar says so.
    await expect(bar).toHaveAttribute('data-run', 'succeeded', { timeout: 30_000 });
    await expect(bar).not.toHaveAttribute('data-line', 'waiting');
    await noDuplicates(page, 'after the decision');
    expect(corral.errors).toEqual([]);
  } finally {
    await session.cleanup();
  }
});

/** The scripted conversation of ⑤: one finished run, then a second one held. */
async function heldRun(page: Page, corral: Harness) {
  const reply = hold();
  corral.fake?.setResponses([
    fauxAssistantMessage('A first short answer.'),
    async () => {
      reply.reach();
      await reply.opened;
      return fauxAssistantMessage('Second answer.');
    },
    fauxAssistantMessage('Third answer.'),
    fauxAssistantMessage('Fourth answer.'),
  ]);
  await corral.open('/projects/default');
  await newConversation(page);
  await requestBox(page).fill('First request');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByTestId('chat-result')).toBeVisible({ timeout: 30_000 });
  await expect(runGoing(page)).toHaveCount(0);
  await requestBox(page).fill('Second request');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await reply.reached;
  await expect(runGoing(page)).toBeVisible();
  await waitForStill(page);
  return reply;
}

test('⑤ the press that sent, and the next on the same place, do not stop the run', async ({
  page,
  corral,
}) => {
  test.setTimeout(150_000);
  const reply = await heldRun(page, corral);
  const statuses = () => corral.server.coordinator.listRuns().map((run) => run.status);
  try {
    const stop = page.getByTestId('composer-stop');
    await expect(stop).toBeVisible();
    // A join sent with a double click: the second click lands where Stop now is.
    await requestBox(page).fill('Keep it short.');
    const send = page.getByRole('button', { name: 'Send', exact: true });
    const box = await send.boundingBox();
    if (!box) throw new Error('Send is missing');
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.dblclick(x, y);
    await expect(stop).toBeVisible();
    // And once more, a moment later, on the same place.
    await page.waitForTimeout(250);
    await page.mouse.click(x, y);
    const held = { disabled: await stop.isDisabled(), statuses: statuses() };
    await page.waitForTimeout(300);
    record('send-then-stop', { held, after: statuses() });
    expect(held.disabled).toBe(true);
    expect(statuses().filter((status) => /cancel/.test(status))).toEqual([]);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    // Then it is Stop again, pressable.
    await expect(stop).toBeEnabled({ timeout: 2_000 });
    expect(corral.errors).toEqual([]);
  } finally {
    reply.open();
  }
});

/** A conversation whose agent may run commands in a working copy, with history to scroll. */
async function commandSession(page: Page, corral: Harness) {
  const original = mkdtempSync(join(tmpdir(), 'corral-activity-'));
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@e', ...args], { cwd: original });
  git('init', '-q');
  writeFileSync(join(original, 'README.md'), '# Activity\n');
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
  await earlierRequests(page, sessionId, 20);
  await page.reload();
  return {
    sessionId,
    cleanup: () => rm(original, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
  };
}

/** A command is readable and actionable in the card, never as a second set of line actions. */
async function commandCard(page: Page, command: string) {
  const card = page.locator('[data-pending-tray] [data-approval]:visible');
  await expect(card).toHaveCount(1);
  const text = card.getByText(command, { exact: true });
  await expect(text).toBeVisible();
  await expect(activityLine(page).locator('[data-approval-action]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Allow once', exact: true })).toHaveCount(1);
  const allow = card.getByRole('button', { name: 'Allow once', exact: true });
  await expect(allow).toBeEnabled();
  await expect(allow).toBeInViewport();
  await expect(card.getByRole('button', { name: 'Deny', exact: true })).toBeInViewport();
  return { card, allow, text };
}

test('⑥ every width shows the full call in one card; the next call in its place waits', async ({
  page,
  corral,
}) => {
  test.setTimeout(240_000);
  const asked = { second: false, third: false };
  corral.fake?.setResponses([
    fauxAssistantMessage([fauxToolCall('run_command', { command: 'echo tray-ok' })], {
      stopReason: 'toolUse',
    }),
    // The session's title, and the run after each command, in whichever order they are asked.
    ...Array.from({ length: 8 }, () => (context: { messages: { role: string }[] }) => {
      const results = context.messages.filter((message) => message.role === 'toolResult').length;
      if (results === 1 && !asked.second) {
        asked.second = true;
        return fauxAssistantMessage([fauxToolCall('run_command', { command: 'echo second' })], {
          stopReason: 'toolUse',
        });
      }
      if (results === 2 && !asked.third) {
        asked.third = true;
        return fauxAssistantMessage(
          [fauxToolCall('run_command', { command: 'echo one\necho two' })],
          { stopReason: 'toolUse' },
        );
      }
      return fauxAssistantMessage('Done.');
    }),
  ] as never);
  const session = await commandSession(page, corral);
  try {
    await requestBox(page).fill('Check the folder.');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    const tray = page.locator('[data-pending-tray]');
    await expect(tray.locator('[data-testid^="approval-"]')).toHaveCount(1, { timeout: 30_000 });
    await waitForStill(page);
    const bar = activityBar(page);
    const timeline = page.getByTestId('chat-timeline');
    const scrollUp = async () => {
      await timeline.hover({ position: { x: 16, y: 120 } });
      for (let step = 0; step < 8; step += 1) await page.mouse.wheel(0, -500);
      await waitForStill(page);
    };
    await scrollUp();
    const widths: Record<number, unknown> = {};
    for (const width of [1280, 600, 390, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      await waitForStill(page);
      const { card, text } = await commandCard(page, 'echo tray-ok');
      const fits = await text.evaluate((node) => node.scrollWidth <= node.clientWidth + 1);
      const inside = await card.evaluate((node) => {
        const bounds = node.getBoundingClientRect();
        return [...node.querySelectorAll('[data-approval-action]')].every((button) => {
          const { left, right } = button.getBoundingClientRect();
          return left >= bounds.left - 1 && right <= bounds.right + 1;
        });
      });
      widths[width] = { fits, inside };
      expect.soft(fits, `${width}: command clipped`).toBe(true);
      expect.soft(inside, `${width}: action outside the card`).toBe(true);
    }
    record('fit', widths);
    const { allow: approve } = await commandCard(page, 'echo tray-ok');
    const pending = () => {
      const run = corral.server.coordinator.listRuns()[0];
      return run
        ? Object.values(corral.server.coordinator.getSnapshot(run.runId).projection.approvals)
            .filter((approval) => approval.status === 'pending')
            .map((approval) => approval.approvalId)
        : [];
    };
    const first = pending();
    expect(first).toHaveLength(1);
    const firstCard = tray.locator('[data-approval]:visible');
    const points = await firstCard.evaluate((card) =>
      ['primary', 'decline'].map((action) => {
        const box = card
          .querySelector(`[data-approval-action="${action}"]`)
          ?.getBoundingClientRect();
        if (!box) throw new Error('Missing decision button');
        return { x: box.x + box.width / 2, y: box.y + box.height / 2, action };
      }),
    );
    const [accept, decline] = points;
    if (!accept || !decline) throw new Error('Missing approval targets');
    await expect(approve).toBeEnabled();
    // Start observing before the first click. A disabled button waiting for its plan is
    // NOT evidence of an input guard: require the actual next command and new identity.
    const watch = await page.evaluateHandle(
      ({ first, points }) => {
        let readyAt = 0;
        const presses: { after: number; trusted: boolean }[] = [];
        const note = (event: PointerEvent) => {
          if (readyAt)
            presses.push({ after: performance.now() - readyAt, trusted: event.isTrusted });
        };
        document.addEventListener('pointerdown', note, true);
        const ready = new Promise<{ id: string; states: { name: string; disabled: boolean }[] }>(
          (resolve, reject) => {
            const started = performance.now();
            const tick = () => {
              if (performance.now() - started > 10_000) {
                reject(new Error('Missing the next command at the original decision targets'));
                return;
              }
              const card = document.querySelector<HTMLElement>(
                '[data-pending-tray] [data-approval]:not([hidden])',
              );
              const id = card?.dataset.approval;
              const text = card?.querySelector('[data-testid="command-approval-summary"] pre');
              if (
                !card ||
                !id ||
                first.includes(id) ||
                text?.textContent !== 'echo second' ||
                !text.getClientRects().length
              ) {
                requestAnimationFrame(tick);
                return;
              }
              const states = points.flatMap(({ x, y, action }) => {
                const button = card.querySelector<HTMLButtonElement>(
                  `[data-approval-action="${action}"]`,
                );
                const box = button?.getBoundingClientRect();
                if (
                  !button ||
                  !box ||
                  x < box.left ||
                  x >= box.right ||
                  y < box.top ||
                  y >= box.bottom
                )
                  return [];
                return [{ name: action, disabled: button.disabled }];
              });
              if (states.length !== points.length) {
                requestAnimationFrame(tick);
                return;
              }
              readyAt = performance.now();
              resolve({ id, states });
            };
            requestAnimationFrame(tick);
          },
        );
        return {
          ready,
          finish() {
            document.removeEventListener('pointerdown', note, true);
            return presses;
          },
        };
      },
      { first, points },
    );
    await page.mouse.click(accept.x, accept.y);
    const { id, states } = await watch.evaluate((monitor) => monitor.ready);
    // Mouse events, not locator.click (which would wait until enabled) or a scripted DOM click.
    await page.mouse.click(accept.x, accept.y);
    await page.mouse.click(decline.x, decline.y);
    const presses = await watch.evaluate((monitor) => monitor.finish());
    await watch.dispose();
    await page.waitForTimeout(200);
    const waiting = pending();
    record('next-in-place', { first, id, points, states, presses, waiting });
    expect(presses).toHaveLength(2);
    for (const press of presses) {
      expect(press.trusted).toBe(true);
      expect(press.after).toBeLessThanOrEqual(250);
    }
    expect(waiting).toEqual([id]);
    expect(states).toEqual([
      { name: 'primary', disabled: true },
      { name: 'decline', disabled: true },
    ]);
    const second = tray.locator('[data-approval]:visible');
    await expect(second).toHaveAttribute('data-approval', id);
    await expect(second).toContainText('echo second');
    const next = second.getByRole('button', { name: 'Allow once', exact: true });
    await expect(next).toBeEnabled({ timeout: 2_000 });
    // An intentional Enter now decides the second request. Repeats of the same key
    // must not leak through a focus handoff to the third.
    await next.focus();
    await page.keyboard.down('Enter');
    const multi = tray.locator('[data-approval]:visible');
    try {
      await expect(multi).toContainText('echo two', { timeout: 30_000 });
      const third = await multi.getAttribute('data-approval');
      expect(third).toBeTruthy();
      expect(third).not.toBe(id);
      await page.keyboard.down('Enter');
      const last = multi.getByRole('button', { name: 'Allow once', exact: true });
      await expect(last).toBeEnabled();
      await page.keyboard.down('Enter');
      await page.waitForTimeout(200);
      expect(pending()).toEqual([third]);
    } finally {
      await page.keyboard.up('Enter');
    }
    // A multiline request must keep both lines visible before the card can decide.
    const { allow, text } = await commandCard(page, 'echo one\necho two');
    expect(await text.textContent()).toContain('echo one\necho two');
    await allow.click();
    await expect.poll(pending, { timeout: 30_000 }).toEqual([]);
    await expect(bar).toHaveAttribute('data-run', 'succeeded', { timeout: 30_000 });
    expect(corral.errors).toEqual([]);
  } finally {
    await session.cleanup();
  }
});

/** A long enough command to exercise wrapping around a narrow action group. */
const BUILD = 'npm run build -w apps/studio';

for (const reduced of [false, true])
  test(`⑦ scrolling past the run and back keeps one decision target in the dock${reduced ? ', reduced motion' : ''}`, async ({
    page,
    corral,
  }) => {
    test.setTimeout(240_000);
    if (reduced) await page.emulateMedia({ reducedMotion: 'reduce' });
    corral.fake?.setResponses([
      fauxAssistantMessage([fauxToolCall('run_command', { command: BUILD })], {
        stopReason: 'toolUse',
      }),
      fauxAssistantMessage('Done.'),
      fauxAssistantMessage('Done.'),
      fauxAssistantMessage('Done.'),
    ]);
    const session = await commandSession(page, corral);
    try {
      await page.setViewportSize({ width: 1280, height: 800 });
      await requestBox(page).fill('Check the folder.');
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      const tray = page.locator('[data-pending-tray]');
      await expect(tray.locator('[data-testid^="approval-"]')).toHaveCount(1, { timeout: 30_000 });
      // The conversation's end, a card waiting in it, comes to rest.
      await waitForStill(page);
      const bar = activityBar(page);
      const timeline = page.getByTestId('chat-timeline');
      await timeline.hover({ position: { x: 16, y: 120 } });
      const pending = () => {
        const run = corral.server.coordinator.listRuns()[0];
        return run
          ? Object.values(corral.server.coordinator.getSnapshot(run.runId).projection.approvals)
              .filter((approval) => approval.status === 'pending')
              .map((approval) => approval.approvalId)
          : [];
      };
      const { card, allow } = await commandCard(page, BUILD);
      const original = pending();
      expect(original).toHaveLength(1);
      const [approvalId] = original;
      if (!approvalId) throw new Error('Missing pending approval ID');
      await expect(card).toHaveAttribute('data-approval', approvalId);
      const spot = await allow.boundingBox();
      if (!spot) throw new Error('Missing approval');
      const turn = page.getByTestId('turn-run').last();
      await expect(turn).toBeInViewport();
      const traverse = async (dy: number, returning: boolean) => {
        await timeline.hover({ position: { x: 16, y: 120 } });
        const offsets: number[] = [];
        for (let step = 0; step < 60; step += 1) {
          await page.mouse.wheel(0, dy);
          await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
          const shown = await turn.evaluateAll(([node]) => {
            if (!node) return false;
            const box = node.getBoundingClientRect();
            const area = node.closest('[data-testid="chat-timeline"]')?.getBoundingClientRect();
            return !!area && box.bottom > area.top && box.top < area.bottom;
          });
          offsets.push(await timeline.evaluate((node) => node.scrollTop));
          await expect(card).toHaveAttribute('data-approval', approvalId);
          await expect(allow).toBeInViewport();
          expect(await allow.boundingBox()).toEqual(spot);
          if (shown === returning) {
            record(`scroll-${returning}-${reduced}`, offsets);
            return;
          }
        }
        throw new Error('The run row never crossed the viewport edge');
      };
      await traverse(-100, false);
      const toggle = bar.locator('[data-activity-toggle]');
      await toggle.press('Enter');
      await expect(allow).toBeHidden();
      // A press at the old position after folding must not decide a hidden command.
      await page.mouse.click(spot.x + spot.width / 2, spot.y + spot.height / 2);
      expect(pending()).toEqual(original);
      await toggle.press('Enter');
      await expect(allow).toBeVisible();
      await waitForStill(page);
      await traverse(20, true);
      await commandCard(page, BUILD);
      expect(pending()).toEqual(original);
      await allow.click();
      await expect.poll(pending, { timeout: 30_000 }).toEqual([]);
      expect(corral.errors).toEqual([]);
    } finally {
      await session.cleanup();
    }
  });

test('⑧ at the edge of fitting, a twentieth of a pixel at a time, the buttons settle and stay', async ({
  page,
  corral,
}) => {
  test.setTimeout(240_000);
  corral.fake?.setResponses([
    fauxAssistantMessage([fauxToolCall('run_command', { command: BUILD })], {
      stopReason: 'toolUse',
    }),
    fauxAssistantMessage('Done.'),
    fauxAssistantMessage('Done.'),
    fauxAssistantMessage('Done.'),
  ]);
  const session = await commandSession(page, corral);
  try {
    await page.setViewportSize({ width: 1280, height: 800 });
    // Letters a fiftieth of a pixel wider: the words and the buttons measure in fractions, as on
    // a scaled display.
    await page.evaluate(() => {
      document.documentElement.style.letterSpacing = '0.02px';
    });
    await requestBox(page).fill('Check the folder.');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    const tray = page.locator('[data-pending-tray]');
    await expect(tray.locator('[data-testid^="approval-"]')).toHaveCount(1, { timeout: 30_000 });
    await waitForStill(page);
    const bar = activityBar(page);
    const timeline = page.getByTestId('chat-timeline');
    await timeline.hover({ position: { x: 16, y: 120 } });
    // The card now owns all the decisions. Their wrap boundary, not a second set of
    // actions in the header, is where fractional widths must settle.
    const { allow } = await commandCard(page, BUILD);
    const { edge, scan } = await allow.evaluate(async (button) => {
      const group = button.parentElement;
      if (!group) throw new Error('Missing decision group');
      const actions = () => [...group.querySelectorAll('[data-approval-action]')];
      const widths = actions().map((node) => node.getBoundingClientRect().width);
      const gap = Number.parseFloat(getComputedStyle(group).columnGap);
      const edge = widths.reduce((sum, width) => sum + width, 0) + gap * (widths.length - 1);
      const scan = [];
      const frame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));
      const snapshot = () => {
        const boxes = actions().map((node) => node.getBoundingClientRect());
        const bounds = group.getBoundingClientRect();
        return {
          wrapped: new Set(boxes.map((box) => Math.round(box.top))).size > 1,
          fits:
            boxes.length === widths.length &&
            boxes.every(
              (box) =>
                box.width > 0 && box.left >= bounds.left - 1 && box.right <= bounds.right + 1,
            ),
        };
      };
      try {
        for (const direction of [1, -1]) {
          for (let index = -15; index <= 15; index += 1) {
            const px = edge + direction * index * 0.05;
            group.style.width = `${px}px`;
            await frame();
            await frame();
            const start = performance.now();
            const initial = snapshot();
            let flips = 0;
            do {
              await frame();
              const current = snapshot();
              if (current.wrapped !== initial.wrapped || !current.fits) flips++;
            } while (performance.now() - start < 50);
            scan.push({ px, ...initial, flips });
          }
        }
      } finally {
        group.style.removeProperty('width');
      }
      return { edge, scan };
    });
    record('edge', { edge, scan });
    expect(new Set(scan.map((step) => step.wrapped))).toEqual(new Set([false, true]));
    expect(scan.filter((step) => step.flips || !step.fits)).toEqual([]);
    await waitForStill(page);
    await commandCard(page, BUILD);
    await allow.click();
    await expect(bar).toHaveAttribute('data-run', 'succeeded', { timeout: 30_000 });
    expect(corral.errors).toEqual([]);
  } finally {
    await session.cleanup();
  }
});

test('⑨ on a slow machine with reduced motion, opening the panel cannot hand its press to a decision', async ({
  page,
  corral,
}) => {
  test.setTimeout(240_000);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  corral.fake?.setResponses([
    fauxAssistantMessage([fauxToolCall('run_command', { command: 'echo tray-ok' })], {
      stopReason: 'toolUse',
    }),
    fauxAssistantMessage('Done.'),
    fauxAssistantMessage('Done.'),
    fauxAssistantMessage('Done.'),
  ]);
  const session = await commandSession(page, corral);
  const cdp = await page.context().newCDPSession(page);
  try {
    await page.setViewportSize({ width: 1280, height: 800 });
    await requestBox(page).fill('Check the folder.');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    const tray = page.locator('[data-pending-tray]');
    const card = tray.locator('[data-testid^="approval-"]');
    await expect(card).toHaveCount(1, { timeout: 30_000 });
    await waitForStill(page);
    const bar = activityBar(page);
    const pending = () => {
      const run = corral.server.coordinator.listRuns()[0];
      return run
        ? Object.values(corral.server.coordinator.getSnapshot(run.runId).projection.approvals)
            .filter((approval) => approval.status === 'pending')
            .map((approval) => approval.approvalId)
        : [];
    };
    const before = pending();
    expect(before).toHaveLength(1);
    // The only disclosure is the panel toggle. After reopening, its old position must
    // not become a live decision target, even for one frame on a slow machine.
    const timeline = page.getByTestId('chat-timeline');
    await timeline.hover({ position: { x: 16, y: 120 } });
    await page.mouse.wheel(0, -500);
    const toggle = bar.locator('[data-activity-toggle]');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(card).toBeHidden();
    await waitForStill(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });
    const target = await toggle.boundingBox();
    if (!target) throw new Error('Missing disclosure');
    const x = target.x + target.width / 2;
    const y = target.y + target.height / 2;
    // Check the original hit point throughout the 600ms handoff, including the first
    // painted frame. Press it again using a real pointer if it becomes an active decision.
    const monitor = await page.evaluateHandle(
      ({ x, y }) => {
        let frames = 0;
        const check = new Promise<{ frames: number; action: string | null; after: number }>(
          (resolve) => {
            const start = () => {
              const opened = performance.now();
              const tick = () => {
                frames++;
                const under = document
                  .elementFromPoint(x, y)
                  ?.closest<HTMLButtonElement>('[data-approval-action]');
                const after = performance.now() - opened;
                if ((under && !under.disabled) || after >= 600) {
                  resolve({
                    frames,
                    action:
                      after < 600 ? (under?.getAttribute('data-approval-action') ?? null) : null,
                    after,
                  });
                } else requestAnimationFrame(tick);
              };
              requestAnimationFrame(tick);
            };
            document.addEventListener('click', start, { capture: true, once: true });
          },
        );
        return { check };
      },
      { x, y },
    );
    await page.mouse.click(x, y);
    const seen = await monitor.evaluate((probe) => probe.check);
    await monitor.dispose();
    if (seen.action) await page.mouse.click(x, y);
    await page.waitForTimeout(200);
    const after = pending();
    record('slow-reduced', { seen, before, after });
    expect(after).toEqual(before);
    expect(seen.frames).toBeGreaterThan(1);
    expect(seen.action).toBeNull();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await commandCard(page, 'echo tray-ok');
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    // The call is decided on its card and the run ends.
    await card.scrollIntoViewIfNeeded();
    await card.getByRole('button', { name: 'Allow once', exact: true }).click();
    await expect.poll(pending, { timeout: 30_000 }).toEqual([]);
    await expect(bar).toHaveAttribute('data-run', 'succeeded', { timeout: 30_000 });
    expect(corral.errors).toEqual([]);
  } finally {
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 }).catch(() => undefined);
    await session.cleanup();
  }
});

test('⑩ open, the work plan keeps its height as its steps go from waiting to working to done', async ({
  page,
  corral,
}) => {
  test.setTimeout(240_000);
  const gates = [hold(), hold(), hold(), hold()];
  const projection = () => {
    const run = corral.server.coordinator.listRuns()[0];
    return run ? corral.server.coordinator.getSnapshot(run.runId).projection : null;
  };
  type Step = 'pending' | 'in_progress' | 'completed';
  const plan = (revision: number, look: Step, fix: Step) =>
    fauxToolCall('update_plan', {
      scope: 'execution',
      expectedRevision: revision,
      criteriaVersionId: projection()?.currentCriteriaVersionId ?? null,
      items: [
        { id: 'look', title: 'Look at the login path', status: look },
        { id: 'fix', title: 'Fix the slow call', status: fix },
      ],
    });
  const states: [Step, Step][] = [
    ['pending', 'pending'],
    ['in_progress', 'pending'],
    ['completed', 'in_progress'],
    ['completed', 'completed'],
  ];
  // Each request writes the plan's next state, then the next request is held until it is let go.
  corral.fake?.setResponses([
    loadTools('update_plan'),
    ...states.map(([look, fix], index) => async () => {
      if (index > 0) {
        gates[index - 1]?.reach();
        await gates[index - 1]?.opened;
      }
      return fauxAssistantMessage([plan(index, look, fix)], { stopReason: 'toolUse' });
    }),
    async () => {
      gates[3]?.reach();
      await gates[3]?.opened;
      return fauxAssistantMessage('Done.');
    },
    fauxAssistantMessage('Done.'),
  ] as never);
  await page.setViewportSize({ width: 1280, height: 800 });
  await corral.open('/projects/default');
  await newConversation(page);
  await requestBox(page).fill('Find why login is slow');
  await requestBox(page).press('Enter');
  await gates[0]?.reached;
  await openActivity(page);
  const section = activityBar(page).getByTestId('composer-work-plan');
  const items = section.locator('[data-plan-item]');
  await expect(items).toHaveCount(2, { timeout: 30_000 });
  await waitForStill(page);
  // Every frame from here: the plan's height, and the whole bar's.
  await page.evaluate(() => {
    const w = window as unknown as { planFrames: { plan: number; bar: number; text: string }[] };
    w.planFrames = [];
    const tick = () => {
      const bar = document.querySelector('[data-testid="activity-bar"]');
      const plan = bar?.querySelector('[data-testid="composer-work-plan"]');
      w.planFrames.push({
        plan: plan?.getBoundingClientRect().height ?? -1,
        bar: bar?.getBoundingClientRect().height ?? -1,
        text: (plan?.textContent ?? '').slice(0, 120),
      });
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const statuses = () => items.evaluateAll((nodes) => nodes.map((node) => node.dataset.status));
  for (const [index, want] of [
    ['active', 'pending'],
    ['done', 'active'],
    ['done', 'done'],
  ].entries()) {
    gates[index]?.open();
    await expect.poll(statuses, { timeout: 30_000 }).toEqual(want);
    await gates[index + 1]?.reached;
    await waitForStill(page);
  }
  const frames = await page.evaluate(
    () =>
      (window as unknown as { planFrames: { plan: number; bar: number; text: string }[] })
        .planFrames,
  );
  const heights = [...new Set(frames.map((frame) => frame.plan))];
  const bars = [...new Set(frames.map((frame) => frame.bar))];
  const odd = frames.filter((frame) => frame.plan !== frames[0]?.plan).slice(0, 5);
  record('plan-height', { heights, bars, frames: frames.length, odd });
  expect(frames.length).toBeGreaterThan(30);
  expect(heights, 'the plan section kept one height').toHaveLength(1);
  expect(bars, 'the bar kept one height').toHaveLength(1);
  gates[3]?.open();
  await expect(activityBar(page)).toHaveAttribute('data-run', 'succeeded', { timeout: 30_000 });
  expect(corral.errors).toEqual([]);
});

type LineFrame = {
  at: number;
  line: string | null;
  label: string | null;
  text: string;
  /** Where the newest run row's label stands in the conversation's view, and how far the view is from its end. */
  row?: string;
  gap?: number;
};

/** Every frame from now on: the closed line's kind, the state it writes for an unseen row, and its words. */
function watchClosedLine(page: Page) {
  return page.evaluate(() => {
    const w = window as unknown as { lineFrames: LineFrame[]; lineStart: number };
    w.lineFrames = [];
    w.lineStart = performance.now();
    const tick = () => {
      const bar = document.querySelector('[data-testid="activity-bar"]');
      const row = bar?.querySelector('[data-activity-bar] > div');
      const frame = {
        at: Math.round(performance.now() - w.lineStart),
        line: bar?.getAttribute('data-line') ?? null,
        label:
          row?.querySelector('[data-presence-label]')?.getAttribute('data-presence-label') ?? null,
        text: ((row as HTMLElement | null)?.innerText ?? '').replace(/\n/g, ' | ').slice(0, 120),
        ...(() => {
          const timeline = document.querySelector<HTMLElement>('[data-testid="chat-timeline"]');
          const label = [...(timeline?.querySelectorAll('[data-presence-label^="run:"]') ?? [])].at(
            -1,
          );
          const view = timeline?.getBoundingClientRect();
          const box = label?.getBoundingClientRect();
          const place =
            !label || !view || !box
              ? 'none'
              : box.top >= view.bottom
                ? 'below'
                : box.bottom <= view.top
                  ? 'above'
                  : 'in';
          const gap = timeline
            ? Math.round(timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight)
            : -1;
          return { row: place, gap };
        })(),
      };
      const last = w.lineFrames.at(-1);
      if (
        !last ||
        last.line !== frame.line ||
        last.label !== frame.label ||
        last.text !== frame.text ||
        last.row !== frame.row
      )
        w.lineFrames.push(frame);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}
const closedLineFrames = (page: Page) =>
  page.evaluate(() => (window as unknown as { lineFrames: LineFrame[] }).lineFrames.slice());

// The run list answering late (as under load) leaves the request's entry ahead of its run in the
// conversation: the run row's place comes with the entry, and the line does not say its state.
for (const [cpu, listLag] of [
  [1, 0],
  [4, 0],
  [1, 2_500],
] as const)
  test(`⑪ following the end, the line never points at a row or card that came in view${cpu > 1 ? `, ${cpu}× slower` : ''}${listLag ? ', its run listed late' : ''}`, async ({
    page,
    corral,
  }) => {
    test.setTimeout(240_000);
    const working = hold();
    corral.fake?.setResponses([
      async () => {
        working.reach();
        await working.opened;
        return fauxAssistantMessage([fauxToolCall('run_command', { command: 'echo tray-ok' })], {
          stopReason: 'toolUse',
        });
      },
      fauxAssistantMessage('Done.'),
      fauxAssistantMessage('Done.'),
      fauxAssistantMessage('Done.'),
    ] as never);
    const session = await commandSession(page, corral);
    const cdp = await page.context().newCDPSession(page);
    try {
      await page.setViewportSize({ width: 1280, height: 800 });
      await waitForStill(page);
      const pending = () => {
        const run = corral.server.coordinator.listRuns()[0];
        return run
          ? Object.values(corral.server.coordinator.getSnapshot(run.runId).projection.approvals)
              .filter((approval) => approval.status === 'pending')
              .map((approval) => approval.approvalId)
          : [];
      };
      if (cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpu });
      if (listLag)
        await page.route(/\/runs$/, async (route) => {
          if (route.request().method() !== 'GET') return route.continue();
          const response = await route.fetch();
          await new Promise((done) => setTimeout(done, listLag));
          await route.fulfill({ response });
        });
      // (a) A request sent at the followed end: its run row and its working role come in view.
      await watchClosedLine(page);
      await requestBox(page).fill('Check the folder.');
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      await working.reached;
      await expect(
        page.locator('[data-chat-item] [data-presence-label^="run:"]').last(),
      ).toBeInViewport({
        timeout: 30_000,
      });
      await page.waitForTimeout(1_500);
      const arriving = await closedLineFrames(page);
      // (b) The role's call waits on an approval: its card comes at the followed end, in view.
      await watchClosedLine(page);
      working.open();
      const card = page.locator('[data-pending-tray] [data-testid^="approval-"]');
      await expect(card).toBeInViewport({ timeout: 30_000 });
      await page.waitForTimeout(1_500);
      const carded = await closedLineFrames(page);
      const variant = `${cpu > 1 ? `-cpu${cpu}` : ''}${listLag ? '-listed-late' : ''}`;
      record(`arrival${variant}`, { arriving, carded });
      // Its own file too: the scenes of other workers write the shared record.
      writeFileSync(
        join(OUT, `activity-bar-arrival${variant}-${test.info().repeatEachIndex}.json`),
        `${JSON.stringify({ arriving, carded }, null, 2)}\n`,
      );
      // Whatever came was in view: never a role named as off screen, never a run or role state
      // written for a row the person sees, never the waiting line for a card in view.
      const pointing = (frames: LineFrame[]) =>
        frames.filter((frame) => frame.line === 'role' || frame.line === 'waiting' || frame.label);
      expect(pointing(arriving), 'a row in view pointed at').toEqual([]);
      expect(pointing(carded), 'a card in view pointed at').toEqual([]);
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
      await card.getByRole('button', { name: 'Allow once', exact: true }).click();
      await expect.poll(pending, { timeout: 30_000 }).toEqual([]);
      await expect(activityBar(page)).toHaveAttribute('data-run', 'succeeded', { timeout: 30_000 });
      expect(corral.errors).toEqual([]);
    } finally {
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 }).catch(() => undefined);
      await session.cleanup();
    }
  });
