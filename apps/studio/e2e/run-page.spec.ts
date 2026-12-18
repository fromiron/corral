import { expect, type Page, test } from '@playwright/test';
import { openBrowserRun } from './playbook.ts';

async function finishedRun(page: Page) {
  await openBrowserRun(page, true);
  // A run opens on its work flow; these cases are about the graph, one view over.
  const views = page.getByRole('tablist', { name: 'Tasks and relationships', exact: true });
  await expect(views.getByRole('tab', { name: 'Executions', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByTestId('run-work-flow')).toBeVisible();
  await views.getByRole('tab', { name: 'Graph', exact: true }).click();
  await expect(graph(page)).toBeVisible();
  await expect(page.getByTestId('run-side')).toBeHidden();
}

// Wide enough for the run column and the side panel side by side.
test.use({ viewport: { width: 1600, height: 900 } });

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
  await expect(nodes.filter({ hasText: 'Sources for part 1' })).toHaveCount(1);
  await expect(nodes.filter({ hasText: 'Sources for part 2' })).toHaveCount(1);
  const writer = nodes.filter({ hasText: 'Assistant' });
  await expect(writer.locator('[data-run-status]')).toHaveAttribute('data-run-status', 'done');

  const writerButton = writer.getByRole('button');
  await writerButton.click();
  const list = page.getByRole('region', { name: 'Assistant executions' });
  await expect(list.getByRole('listitem')).toHaveCount(1);
  const attempt = list.getByRole('listitem').first();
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
  await expect(side.getByRole('button', { name: 'Give instruction', exact: true })).toHaveCount(0);
  await monitor.getByRole('tab', { name: 'Executions', exact: true }).click();
  // The work flow card of the chosen execution is marked as the current one.
  const activity = page.getByTestId('run-work-flow');
  await expect(
    activity
      .locator('li[aria-current="true"]')
      .locator(`[data-execution-id="${executionId}"]`)
      .first(),
  ).toBeVisible();

  // Workflow and graph are alternative views of the same explicit execution selection.
  await activity
    .getByRole('button', { name: /^(?:Investigator|Sources for part 1)/ })
    .first()
    .click();
  await monitor.getByRole('tab', { name: 'Graph', exact: true }).click();
  await expect(
    graph(page)
      .locator('[data-agent-id]')
      .filter({ hasText: 'Sources for part 1' })
      .getByRole('button'),
  ).toHaveAttribute('aria-pressed', 'true');
  await expect(writer.getByRole('button')).toHaveAttribute('aria-pressed', 'false');
  await page.goBack();
  await expect(writer.getByRole('button')).toHaveAttribute('aria-pressed', 'true');
  await expect(page).toHaveURL(new RegExp(`execution=${executionId}`));
  await expect(side.getByRole('heading', { name: 'Assistant', exact: true })).toBeVisible();
  await page.goForward();
  await expect(
    graph(page)
      .locator('[data-agent-id]')
      .filter({ hasText: 'Sources for part 1' })
      .getByRole('button'),
  ).toHaveAttribute('aria-pressed', 'true');
  await expect(writer.getByRole('button')).toHaveAttribute('aria-pressed', 'false');
});

test('quick inspection keeps the graph size and the existing execution inspector', async ({
  page,
}, testInfo) => {
  await finishedRun(page);
  const monitor = page.getByTestId('run-monitor');
  const side = monitor.getByTestId('run-side');
  const canvas = graph(page);
  const writer = canvas
    .locator('[data-agent-id]')
    .filter({ hasText: 'Assistant' })
    .getByRole('button');
  const research = canvas
    .locator('[data-agent-id]')
    .filter({ hasText: 'Sources for part 1' })
    .getByRole('button');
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
  const writer = canvas
    .locator('[data-agent-id]')
    .filter({ hasText: 'Assistant' })
    .getByRole('button');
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
  await page.getByRole('tab', { name: 'Graph', exact: true }).click();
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
  const writer = graph(page)
    .locator('[data-agent-id]')
    .filter({ hasText: 'Assistant' })
    .getByRole('button');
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
  const writer = graph(page).locator('[data-agent-id]').filter({ hasText: 'Assistant' });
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
  const writer = graph(page).locator('[data-agent-id]').filter({ hasText: 'Assistant' });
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
