import { linearCorral } from '@corral/testkit';
import { expect, test } from '@playwright/test';
import { approvalResearchTeam } from '../src/demo/testing/approval-team.ts';
import {
  editorSettings,
  importTeam,
  openFlowGraph,
  startTestRun,
  teamCanvas,
  teamNode,
} from './workbench.ts';

test('a narrow editor opens on the whole team, and a rename in its settings saves', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 768, height: 900 });
  await page.goto('/demo?delay=150');
  // The demo opens its guided test run; the editor alone is the narrow layout under test.
  await page.getByRole('button', { name: 'Close test panel', exact: true }).click();
  await openFlowGraph(page);
  const canvas = page.locator('[data-team-canvas]');
  await expect(canvas.locator('[data-node]')).toHaveCount(8, { timeout: 20_000 });
  await expect
    .poll(async () => {
      const bounds = await canvas.boundingBox();
      const nodes = await canvas.locator('[data-node]').all();
      if (!bounds) return false;
      for (const node of nodes) {
        const box = await node.boundingBox();
        if (
          !box ||
          box.x < bounds.x ||
          box.y < bounds.y ||
          box.x + box.width > bounds.x + bounds.width + 1 ||
          box.y + box.height > bounds.y + bounds.height + 1
        )
          return false;
      }
      return true;
    })
    .toBe(true);
  const save = page.getByRole('button', { name: 'Save', exact: true });
  await expect(save).toBeDisabled();
  await page.getByRole('button', { name: 'Team settings', exact: true }).click();
  const settings = page.getByRole('complementary', { name: 'Settings' });
  await settings.getByRole('textbox', { name: 'Name', exact: true }).fill('Narrow team');
  await expect(save).toBeEnabled();
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(settings).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Narrow team', level: 1 })).toBeVisible();
  await save.click();
  await expect(save).toBeDisabled();
  await page.screenshot({ path: testInfo.outputPath('editor-768.png') });
});

test('test-run approvals stay inside the run panel at 768px', async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 900 });
  // The research team with its approvals put back, so the run asks for both.
  await importTeam(page, approvalResearchTeam().definition, 150);
  const panel = await startTestRun(page);
  const approval = page.locator('[data-testid^="approval-"]').filter({ hasText: 'Your decision' });
  await expect(approval).toBeVisible({ timeout: 20_000 });
  await expect
    .poll(async () => panel.evaluate((aside) => aside.scrollWidth <= aside.clientWidth + 1))
    .toBe(true);
  const continueButton = approval.getByRole('button', { name: 'Continue with this version' });
  await continueButton.scrollIntoViewIfNeeded();
  await expect(continueButton).toBeInViewport();
  await continueButton.click();
  const final = page.locator('[data-testid^="approval-"]').filter({ hasText: 'Final output' });
  await expect(final).toBeVisible();
  await final.getByRole('button', { name: 'Confirm as final result' }).click();
  await expect(page.getByTestId('run-status')).toContainText('Completed');
});

test("at 768px the test run takes the editor's place and gives it back as it was", async ({
  page,
}) => {
  await page.setViewportSize({ width: 768, height: 900 });
  await page.goto('/demo?delay=150');
  const panel = page.getByRole('complementary', { name: 'Test run' });
  const canvas = teamCanvas(page);
  const palette = page.getByRole('toolbar', { name: 'Steps' });
  const settings = editorSettings(page);
  const name = settings.getByRole('textbox', { name: 'Name', exact: true }).first();
  // The demo opens its guided test run, which has the editor's whole width here.
  await expect(panel).toBeVisible({ timeout: 20_000 });
  await expect(canvas).toBeHidden();
  await expect(palette).toBeHidden();
  expect((await panel.boundingBox())?.width).toBeGreaterThan(700);
  // After laying out beside a wide canvas, the open panel must also shrink again.
  await page.setViewportSize({ width: 1280, height: 800 });
  await openFlowGraph(page);
  await expect(canvas).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(canvas).toBeHidden();
  await expect(panel.getByRole('button', { name: 'Close test panel' })).toBeInViewport();
  await expect(page.getByRole('button', { name: 'Mock test', exact: true })).toBeInViewport();
  await page.getByRole('button', { name: 'Close test panel', exact: true }).click();
  await teamNode(page, 'write').click();
  await expect(name).toHaveValue('Writer');
  await page.getByRole('button', { name: 'Mock test', exact: true }).click();
  await expect(panel).toBeVisible();
  await expect(canvas).toBeHidden();
  await expect(palette).toBeHidden();
  await expect(settings).toBeHidden();
  await page.getByRole('button', { name: 'Close test panel', exact: true }).click();
  await expect(panel).toBeHidden();
  await expect(name).toHaveValue('Writer');
  await expect(teamNode(page, 'write')).toBeInViewport();
});

test('a wide editor keeps the test run beside the canvas', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/demo?delay=150');
  const panel = page.getByRole('complementary', { name: 'Test run' });
  const canvas = teamCanvas(page);
  await expect(panel).toBeVisible({ timeout: 20_000 });
  await openFlowGraph(page);
  await expect(canvas).toBeVisible();
  const [left, right] = [await canvas.boundingBox(), await panel.boundingBox()];
  expect(left && right && left.x + left.width <= right.x + 1).toBe(true);
  expect(left?.width).toBeGreaterThanOrEqual(640 - 272);
});

test('call links are dashed and named in both themes', async ({ page }, testInfo) => {
  await page.goto('/demo?delay=150');
  await openFlowGraph(page);
  const canvas = page.locator('[data-team-canvas]');
  const delegates = canvas.locator('[data-edge]').filter({ hasText: /^delegates$/ });
  // A cold dev server under parallel workers can take a while to serve the first page.
  await expect(delegates).toHaveCount(2, { timeout: 20_000 });
  await expect(canvas.locator('[data-edge]').filter({ hasText: /^asks$/ })).toHaveCount(1);
  const link = delegates.first();
  await expect(link.locator('path[stroke-dasharray]')).toHaveCount(1);
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    // The name is drawn in a visible colour that differs from the canvas behind it.
    await expect
      .poll(() =>
        link.evaluate((group) => {
          const label = group.querySelector('text');
          const pane = group.closest('[data-team-canvas]');
          if (!label || !pane) return false;
          const fill = getComputedStyle(label).fill;
          let surface: Element | null = pane;
          let background = 'rgba(0, 0, 0, 0)';
          while (surface && background === 'rgba(0, 0, 0, 0)') {
            background = getComputedStyle(surface).backgroundColor;
            surface = surface.parentElement;
          }
          return fill !== 'none' && fill !== background;
        }),
      )
      .toBe(true);
    await canvas.screenshot({ path: testInfo.outputPath(`call-links-${colorScheme}.png`) });
  }
});

test('a draft test in the browser runs a pinned saved team', async ({ page }) => {
  await importTeam(page, linearCorral(['helper'], 'inner'), 0);
  const corralId = new URL(page.url()).pathname.split('/')[2] as string;
  const outer = linearCorral(['writer'], 'outer');
  outer.nodes.push({
    id: 'ref',
    type: 'team',
    label: 'Helper team',
    source: { kind: 'reference', corralId, definitionRevision: 1 },
  });
  outer.controlEdges = [
    { id: 'enter', source: 'writer', sourcePort: 'out', target: 'ref', targetPort: 'enter' },
    { id: 'leave', source: 'ref', sourcePort: 'next', target: 'output', targetPort: 'in' },
  ];
  await importTeam(page, outer, 0);
  await startTestRun(page);
  await expect(page.getByTestId('run-status')).toContainText('Completed');
});
