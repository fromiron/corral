import type { Page } from '@playwright/test';
import en from '../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { sessionAdvisor } from '../flow/advisor-session.ts';
import { openExecutionTrace, runGraphNode } from '../run-fixtures.ts';
import {
  lastRunSucceeded,
  newConversation,
  openActivity,
  requestBox,
  runGoing,
} from '../workbench.ts';
import { expect, test } from './harness.ts';

test.use({ investigations: true, viewport: { width: 1600, height: 900 } });
test.describe('recorded investigations', () => {
  test.beforeEach(async ({ corral }) => {
    await corral.open('/');
  });

  async function finishedRun(page: Page) {
    await newConversation(page);
    await requestBox(page).fill('Investigate missing notes.');
    await requestBox(page).press('Enter');
    await expect(lastRunSucceeded(page)).toBeVisible({ timeout: 20000 });
    await openExecutionTrace(page);
    const views = page.getByRole('tablist', { name: 'Run views', exact: true });
    await expect(page.getByTestId('trace-ledger')).toBeVisible();
    await views.getByRole('tab', { name: 'Relationships', exact: true }).click();
    await expect(graph(page)).toBeVisible();
    await expect(page.getByTestId('run-side')).toBeHidden();
  }

  // Wide enough for the run column and the side panel side by side.

  const graph = (page: Page) => page.getByRole('group', { name: 'Run graph' });

  test('the graph of a completed run fits every observed agent when it is first shown', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await finishedRun(page);
    // The results are a view of their own beside the graph, not a strip under it.
    await expect(
      page
        .getByRole('tablist', { name: 'Run views' })
        .getByRole('tab', { name: 'Results', exact: true }),
    ).toBeVisible();
    const stage = graph(page).locator('[data-graph-pane]');
    await expect(stage.locator('[data-agent-id]')).toHaveCount(3);
    await expect
      .poll(() =>
        stage.evaluate((canvas) => {
          const bounds = canvas.getBoundingClientRect();
          return [...canvas.querySelectorAll<HTMLElement>('[data-agent-id] [data-run-status]')]
            .filter((node) => {
              const box = node.getBoundingClientRect();
              return (
                box.width <= 0 ||
                box.height <= 0 ||
                box.left < bounds.left - 2 ||
                box.right > bounds.right + 2 ||
                box.top < bounds.top - 2 ||
                box.bottom > bounds.bottom + 2
              );
            })
            .map((node) => node.closest<HTMLElement>('[data-agent-id]')?.dataset.agentId);
        }),
      )
      .toEqual([]);
  });

  test('the Run page shows the graph with execution counts, and a node leads to its executions', async ({
    page,
  }) => {
    await finishedRun(page);
    const nodes = graph(page).locator('[data-agent-id]');
    await expect(nodes).toHaveCount(3);
    await expect(runGraphNode(page, /^Sources for part 1 ·/)).toHaveCount(1);
    await expect(runGraphNode(page, /^Sources for part 2 ·/)).toHaveCount(1);
    const writer = runGraphNode(page, /^Assistant ·/);
    await expect(writer.locator('[data-run-status]')).toHaveAttribute('data-run-status', 'done');

    const writerButton = writer.getByRole('button');
    await writerButton.click();
    const list = page.getByRole('region', { name: 'Assistant executions' });
    await expect(list.getByRole('listitem')).toHaveCount(1);
    const attempt = list.getByRole('listitem').first();
    await expect(attempt).not.toContainText('answer v1');
    await expect(attempt).toContainText(/\d+ simulated model requests?/);
    await expect(attempt).toContainText(/\d+ tool calls?/);
    const executionId = await attempt.getAttribute('data-execution-id');
    expect(executionId).toBeTruthy();
    const attemptDetails = attempt.getByRole('button', { name: 'Details', exact: true });
    await expect(attemptDetails).toHaveAccessibleDescription(/Agent execution \d+.*Attempt 1/);
    await attemptDetails.click();
    await expect(page).toHaveURL(new RegExp(`execution=${executionId}`));
    const monitor = page.getByTestId('run-monitor');
    const side = monitor.getByTestId('run-side');
    await expect(side).toBeVisible();
    await expect(side).toBeFocused();
    await side.getByRole('button', { name: 'Close details', exact: true }).click();
    await expect(writerButton).toBeFocused();
    await writerButton.click();
    await list
      .locator(`li[data-execution-id="${executionId}"]`)
      .getByRole('button', { name: 'Details', exact: true })
      .click();
    // A finished execution takes no new instructions; what it was sent is in its conversation.
    await expect(side.getByRole('heading', { name: 'Assistant', exact: true })).toBeVisible();
    await expect(side.getByRole('button', { name: 'Give instruction', exact: true })).toHaveCount(
      0,
    );
    await monitor.getByRole('tab', { name: 'Overview', exact: true }).click();
    const activity = page.getByTestId('trace-ledger');
    await expect(
      activity.locator(`[data-step-entry="${executionId}"] .trace-ledger-main`),
    ).toHaveAttribute('aria-pressed', 'true');
    await activity
      .getByRole('button', { name: /^(?:Investigator|Sources for part 1)/ })
      .first()
      .click();
    await monitor.getByRole('tab', { name: 'Relationships', exact: true }).click();
    await expect(runGraphNode(page, /^Sources for part 1 ·/).getByRole('button')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(writer.getByRole('button')).toHaveAttribute('aria-pressed', 'false');
    await page.goBack();
    await expect(writer.getByRole('button')).toHaveAttribute('aria-pressed', 'true');
    await expect(page).toHaveURL(new RegExp(`execution=${executionId}`));
    await expect(side.getByRole('heading', { name: 'Assistant', exact: true })).toBeVisible();
    await page.goForward();
    await expect(runGraphNode(page, /^Sources for part 1 ·/).getByRole('button')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(writer.getByRole('button')).toHaveAttribute('aria-pressed', 'false');
  });

  test('quick inspection keeps the graph size and the existing execution inspector', async ({
    page,
  }, testInfo) => {
    await finishedRun(page);
    const monitor = page.getByTestId('run-monitor');
    const side = monitor.getByTestId('run-side');
    const canvas = graph(page);
    const writer = runGraphNode(page, /^Assistant ·/).getByRole('button');
    const research = runGraphNode(page, /^Sources for part 1 ·/).getByRole('button');
    const width = (await canvas.boundingBox())?.width;
    await writer.click();
    const writerList = page.getByRole('region', { name: 'Assistant executions' });
    await expect(writerList.getByRole('listitem')).toHaveCount(1);
    await expect(side).toBeHidden();
    expect((await canvas.boundingBox())?.width).toBe(width);
    await page.screenshot({ path: testInfo.outputPath('popover-desktop-multiple.png') });

    await research.click();
    const researchList = page.getByRole('region', { name: 'Sources for part 1 executions' });
    await expect(researchList.getByRole('listitem')).toHaveCount(1);
    await expect(writerList).toBeHidden();
    await expect(page.locator('[data-slot="popover-popup"]')).toHaveCount(1);
    await writer.click();
    await expect(writerList).toBeVisible();
    const selected = writerList.getByRole('listitem').first();
    const selectedId = await selected.getAttribute('data-execution-id');
    await selected.getByRole('button', { name: 'Details', exact: true }).click();
    await expect(side.getByRole('heading', { name: 'Assistant', exact: true })).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`execution=${selectedId}`));
    const inspectedWidth = (await canvas.boundingBox())?.width;
    await research.click();
    await expect(researchList.getByRole('listitem')).toHaveCount(1);
    await expect(side.getByRole('heading', { name: 'Assistant', exact: true })).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`execution=${selectedId}`));
    expect((await canvas.boundingBox())?.width).toBe(inspectedWidth);
    await page.screenshot({ path: testInfo.outputPath('popover-desktop-inspector.png') });
    await page.getByRole('button', { name: 'Close quick information', exact: true }).click();
    await expect(researchList).toBeHidden();
    await expect(side.getByRole('heading', { name: 'Assistant', exact: true })).toBeVisible();
  });

  test('keyboard, outside click and graph movement dismiss quick information', async ({ page }) => {
    await finishedRun(page);
    const canvas = graph(page);
    const writer = runGraphNode(page, /^Assistant ·/).getByRole('button');
    const list = page.getByRole('region', { name: 'Assistant executions' });
    const viewport = canvas.locator('[data-graph-stage]');
    await canvas.getByRole('button', { name: /^zoom in$/i }).click();
    const preferred = await viewport.getAttribute('style');
    await writer.focus();
    await page.keyboard.press('Enter');
    await expect(list).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(list).toBeHidden();
    await expect(writer).toBeFocused();
    await expect(viewport).toHaveAttribute('style', preferred ?? '');

    await writer.click();
    await expect(list).toBeVisible();
    await page.getByRole('tab', { name: 'Relationships', exact: true }).click();
    await expect(list).toBeHidden();
    await expect(viewport).toHaveAttribute('style', preferred ?? '');

    await writer.click();
    await expect(list).toBeVisible();
    const pane = canvas.locator('[data-graph-pane]');
    const box = await pane.boundingBox();
    if (!box) throw new Error('Graph pane is not visible');
    const scale = await viewport.evaluate(
      (element) => new DOMMatrixReadOnly(getComputedStyle(element).transform).m11,
    );
    await page.mouse.move(box.x + 20, box.y + 20);
    await page.mouse.down();
    await page.mouse.move(box.x + 70, box.y + 45, { steps: 5 });
    await page.mouse.up();
    await expect(list).toBeHidden();
    expect(
      await viewport.evaluate(
        (element) => new DOMMatrixReadOnly(getComputedStyle(element).transform).m11,
      ),
    ).toBe(scale);
    await expect(writer).toHaveAttribute('aria-pressed', 'true');
  });

  test('dismissing quick information on an outside control keeps focus on that control', async ({
    page,
  }) => {
    await finishedRun(page);
    const writer = runGraphNode(page, /^Assistant ·/).getByRole('button');
    await writer.click();
    const list = page.getByRole('region', { name: 'Assistant executions' });
    await expect(list).toBeVisible();
    const runInfo = page.getByRole('button', { name: 'Run info', exact: true });
    await runInfo.click();
    await expect(list).toBeHidden();
    await expect(page.locator('[data-slot="popover-popup"]')).toHaveCount(0);
    await expect(page.getByTestId('run-side')).toBeVisible();
    await expect(runInfo).toBeFocused();
  });

  test('Escape after opening a node quick view restores focus to its node', async ({ page }) => {
    await finishedRun(page);
    const writer = runGraphNode(page, /^Assistant ·/);
    const runInfo = page.getByRole('button', { name: 'Run info', exact: true });
    await runInfo.focus();
    await writer.getByRole('button').click();
    const list = page.getByRole('region', { name: 'Assistant executions' });
    await expect(list).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(list).toBeHidden();
    await expect(page.locator('[data-slot="popover-popup"]')).toHaveCount(0);
    await expect(writer.getByRole('button')).toBeFocused();
  });

  test('the Run graph cannot be edited: dragging and Delete change nothing', async ({ page }) => {
    await finishedRun(page);
    const writer = runGraphNode(page, /^Assistant ·/);
    // A node's place in the graph is its own transform; dragging may pan the view, not move it.
    const position = await writer.getAttribute('style');
    const box = await writer.boundingBox();
    if (!box) throw new Error('no writer node');
    await page.mouse.move(box.x + box.width / 2, box.y + 10);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 80, box.y + 120, { steps: 8 });
    await page.mouse.up();
    await expect(writer).toHaveAttribute('style', position ?? '');
    await writer.getByRole('button').click();
    await page.keyboard.press('Delete');
    await page.keyboard.press('Backspace');
    await expect(graph(page).locator('[data-agent-id]')).toHaveCount(3);
  });
});
test.describe('ongoing investigations', () => {
  test.use({ replyDelayMs: 2500 });
  test('the open activity panel keeps each role’s actions whole at 320px', async ({
    page,
    corral,
  }) => {
    await corral.open('/');
    await newConversation(page);
    await requestBox(page).fill(
      ['Find why login is slow.', ...Array.from({ length: 30 }, (_, i) => `Case ${i}`)].join('\n'),
    );
    await requestBox(page).press('Enter');
    await expect(runGoing(page)).toBeAttached({ timeout: 20_000 });
    // The bar speaks for the roles only while the conversation's own rows are off screen.
    await page.setViewportSize({ width: 320, height: 720 });
    const timeline = page.getByTestId('chat-timeline');
    await expect(timeline.locator('[data-chat-part^="delegation:"]')).toHaveCount(2, {
      timeout: 30_000,
    });
    await timeline.hover({ position: { x: 16, y: 40 } });
    await expect
      .poll(async () => {
        await page.mouse.wheel(0, -2000);
        return timeline.evaluate((node) => node.scrollTop);
      })
      .toBe(0);
    await openActivity(page);
    const rows = page.getByTestId('activity-bar').locator('[data-activity-role]');
    // Two open executions of one role are told apart by their place: the task's name, or its number.
    await expect
      .poll(
        () =>
          rows.evaluateAll(
            (items) =>
              items.filter(
                (row) => (row.querySelector('[data-activity-name]')?.children.length ?? 0) > 1,
              ).length,
          ),
        {
          timeout: 30_000,
        },
      )
      .toBeGreaterThanOrEqual(2);
    await expect(rows.first().getByTitle(en.Presence.detail.waiting_agents)).toBeAttached({
      timeout: 30_000,
    });
    await page.mouse.move(2, 2);
    /** Per row: whether anything drawn passes its right edge, its actions, and its visible name. */
    const measure = () =>
      rows.evaluateAll((items) =>
        items.map((row) => {
          const edge = row.getBoundingClientRect().right + 0.5;
          const drawn = (node: Element) => {
            const style = getComputedStyle(node);
            return style.display !== 'none' && style.opacity !== '0';
          };
          const actions = [...row.querySelectorAll<HTMLElement>('button')].map((node) => {
            const box = node.getBoundingClientRect();
            return {
              text: node.textContent?.trim(),
              left: box.left,
              right: box.right,
              inside: box.right <= edge,
              whole: node.scrollWidth <= node.clientWidth + 0.5,
            };
          });
          // The shown name; a place, when it has one, is its last part after the name's text.
          const name = row.querySelector<HTMLElement>('[data-activity-name]');
          const place =
            name && name.children.length > 1 ? (name.lastElementChild as HTMLElement) : null;
          // The clock (mono digits) and the activity (titled, in its own container).
          const clock = row.querySelector<HTMLElement>('.font-mono');
          const activity = row.querySelector<HTMLElement>('[class*="@container/doing"] [title]');
          const seen = (node: HTMLElement | null) =>
            !!node && drawn(node) && node.getBoundingClientRect().width > 0;
          return {
            overflows: [...row.querySelectorAll('*')].some(
              (node) => drawn(node) && node.getBoundingClientRect().right > edge,
            ),
            actions,
            view: actions.find((action) => action.text === 'View')?.left ?? null,
            place: place
              ? {
                  text: place.textContent,
                  whole: place.scrollWidth <= place.clientWidth + 0.5,
                  seen: place.getBoundingClientRect().width > 0,
                }
              : null,
            clockSeen: seen(clock),
            activity: activity
              ? {
                  text: activity.textContent,
                  seen: seen(activity),
                  // Still read by assistive technology: laid out, not hidden, not aria-hidden.
                  inTree:
                    getComputedStyle(activity).display !== 'none' &&
                    getComputedStyle(activity).visibility !== 'hidden' &&
                    !activity.closest('[aria-hidden="true"]'),
                }
              : null,
          };
        }),
      );
    let before = await measure();
    await expect
      .poll(async () => {
        const previous = before;
        before = await measure();
        return JSON.stringify(before) === JSON.stringify(previous);
      })
      .toBe(true);
    for (const row of before) {
      expect(row.overflows).toBe(false);
      expect(row.view).not.toBeNull();
      for (const action of row.actions)
        expect(action, action.text).toMatchObject({ inside: true, whole: true });
    }
    expect(before.every((row) => row.actions.length === 1)).toBe(true);
    // View stands at the same spot in every row.
    expect(
      new Set(before.map((row) => row.view)).size,
      JSON.stringify(before.map((row) => row.view)),
    ).toBe(1);
    // Same-role rows read differently: each place is drawn, a number whole, and no two are alike.
    const places = before.flatMap((row) => (row.place ? [row.place] : []));
    expect(places.length).toBeGreaterThanOrEqual(2);
    for (const place of places) {
      expect(place.seen, place.text ?? '').toBe(true);
      if (/^\s*· #\d+$/.test(place.text ?? '')) expect(place.whole, place.text ?? '').toBe(true);
    }
    expect(new Set(places.map((place) => place.text)).size).toBe(places.length);
    for (const row of before) expect(row.clockSeen).toBe(false);
    const lead = before[0]?.activity;
    expect(lead?.text).toBe(en.Presence.detail.waiting_agents);
    expect(lead).toMatchObject({ seen: true, inTree: true });
    // One long name: it ends in an ellipsis, with its whole as the tooltip, and nothing moves.
    // The name's text is the part of the shown name that shortens.
    const name = rows.first().locator('[data-activity-name] .truncate').first();
    await name.evaluate((node) => {
      node.textContent = 'Implementation reviewer for the release candidate branch';
    });
    expect(await name.evaluate((node) => node.scrollWidth > node.clientWidth)).toBe(true);
    const after = await measure();
    expect(after[0]?.overflows).toBe(false);
    expect(after[0]?.actions).toEqual(before[0]?.actions);
  });
});

test.describe('shared advisor', () => {
  const investigate = Promise.withResolvers<void>();
  const replies = Promise.withResolvers<void>();
  test.use({
    investigations: false,
    viewport: { width: 1440, height: 900 },
    agentReply: {
      reply: (_turn, input) =>
        input.purpose === 'advisor'
          ? `Check ${input.inputs[0]?.text}`
          : 'Checked the shipping rules.',
      script: async (input, host) => {
        if (input.purpose === 'advisor') return null;
        if (input.purpose === 'main') {
          for (const question of ['Minimum order', 'Currency', 'Refunds']) {
            const result = await host.invokeTool({ name: 'ask_advisor', args: { question } });
            if (!result.ok) throw new Error(result.error.code);
          }
          await investigate.promise;
          const spawned = await host.invokeTool({
            name: 'spawn_subagents',
            args: {
              tasks: [
                { title: 'Shipping rates', brief: 'Read the regional rates' },
                { title: 'Exemptions', brief: 'Read the exceptions' },
              ],
            },
          });
          if (!spawned.ok) throw new Error(spawned.error.code);
          await host.invokeTool({ name: 'await_tasks', args: { taskIds: spawned.result.taskIds } });
        } else if (input.purpose === 'inspect' && input.assignment.kind === 'delegated') {
          await host.invokeTool({
            name: 'ask_advisor',
            args: { question: input.assignment.brief },
          });
        }
        return null;
      },
      beforeReply: async (_turn, input) => {
        if (input.purpose === 'advisor' && input.depth > 1) await replies.promise;
      },
    },
  });
  test.afterEach(() => {
    investigate.resolve();
    replies.resolve();
  });
  test('groups three questions, fits late investigators and opens exactly the selected reply after reload', async ({
    page,
    corral,
  }) => {
    await corral.open('/');
    await newConversation(page);
    const sessionId = new URL(page.url()).pathname.split('/').at(-1);
    if (!sessionId) throw new Error('Missing conversation ID');
    await sessionAdvisor(page, sessionId, 'model-b');
    await page.reload();
    await requestBox(page).fill('Check the shipping policy.');
    await requestBox(page).press('Enter');
    await openExecutionTrace(page);
    const ledger = page.getByTestId('trace-ledger');
    await expect(ledger.locator('[data-step-entry]')).toHaveCount(1);
    await expect(ledger.getByRole('button', { name: '3 consultations' })).toBeVisible();
    const views = page.getByRole('tablist', { name: 'Run views' });
    const relations = views.getByRole('tab', { name: 'Relationships' });
    await relations.click();
    const graph = page.getByRole('group', { name: 'Run graph' });
    const nodes = graph.locator('[data-agent-id]');
    const edges = graph.locator('[data-consult-caller]');
    await expect(nodes).toHaveCount(2);
    await expect(edges).toHaveCount(1);
    const main = graph.getByRole('button', { name: /Assistant.*3 consultations/ });
    await main.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog').locator('[data-consultation]')).toHaveCount(3);
    await page.keyboard.press('Escape');
    await expect(main).toBeFocused();
    investigate.resolve();
    await expect(nodes).toHaveCount(4);
    await expect(edges).toHaveCount(3);
    await expect(graph.locator('[data-advice-question]')).toHaveCount(3);
    await expect(graph.locator('[data-advice-return]')).toHaveCount(1);
    const pane = graph.locator('[data-graph-pane]');
    await expect
      .poll(() =>
        pane.evaluate((element) => {
          const bounds = element.getBoundingClientRect();
          return [...element.querySelectorAll('[data-agent-id] [data-run-status]')].every(
            (node) => {
              const r = node.getBoundingClientRect();
              return (
                r.left >= bounds.left &&
                r.right <= bounds.right &&
                r.top >= bounds.top &&
                r.bottom <= bounds.bottom
              );
            },
          );
        }),
      )
      .toBe(true);
    replies.resolve();
    await expect(graph.locator('[data-advice-return]')).toHaveCount(3);
    await expect(graph.locator('.flow-dash')).toHaveCount(0);
    await page.reload();
    await relations.click();
    await main.click();
    const consults = page.getByRole('dialog').locator('[data-consultation]');
    await expect(consults).toHaveCount(3);
    await consults.nth(1).click();
    const selected = page.locator('[data-consultation-detail]');
    await expect(selected).toContainText('Currency');
    await expect(selected).toContainText('Check Currency');
    await expect(selected).not.toContainText('Refunds');
    const side = page.getByTestId('run-side');
    await expect(side.getByText('Consultation 2', { exact: true })).toBeVisible();
    const close = page.getByRole('button', { name: 'Close details', exact: true });
    await close.click();
    await runGraphNode(page, /^Advisor ·/)
      .getByRole('button')
      .click();
    await page.getByRole('button', { name: /All consultations/ }).click();
    const all = side.locator('[data-consultation]');
    await expect(all).toHaveCount(5);
    await expect(all.filter({ hasText: 'Exemptions' })).toContainText('Consultation 1');
    await close.click();
    const list = graph.getByRole('button', { name: 'List', exact: true });
    const map = graph.getByRole('button', { name: 'Map', exact: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(list).toHaveAttribute('aria-pressed', 'true');
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(map).toHaveAttribute('aria-pressed', 'true');
    await list.click();
    await page.setViewportSize({ width: 1280, height: 880 });
    await expect(list).toHaveAttribute('aria-pressed', 'true');
    await graph.getByRole('button', { name: /Exemptions.*1 consultation/ }).click();
    await expect(consults).toHaveCount(1);
    await consults.click();
    await expect(selected).toContainText('Check Read the exceptions');
    expect(corral.errors).toEqual([]);
  });
});
