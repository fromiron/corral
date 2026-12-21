import { expect, type Page, test } from '@playwright/test';
import {
  closePanel,
  lastRunSucceeded,
  newConversation,
  openPanelTab,
  panelContent,
  panelTabNamed,
  requestBox,
} from './workbench.ts';

async function completedConversation(page: Page) {
  await page.goto('/?delay=50');
  await newConversation(page);
  const input = requestBox(page);
  await input.fill(
    Array.from(
      { length: 70 },
      (_, index) =>
        `Requirement ${index + 1}: preserve the selected conversation and its controls.`,
    ).join('\n'),
  );
  await input.press('Enter');
  await expect(lastRunSucceeded(page)).toBeVisible({ timeout: 20_000 });
}

test('SURFACE-02 narrow summary stays accessible and opening details selects its area', async ({
  page,
}) => {
  await completedConversation(page);
  await page.setViewportSize({ width: 760, height: 800 });
  await expect(page.getByTestId('session-summary-slot')).toBeHidden();
  const trigger = page.getByTestId('session-summary-trigger');
  await expect(trigger).toBeVisible();
  await trigger.click();
  await expect(page.getByTestId('session-summary-popup')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  // No room beside the conversation at this width: the run's tab opens in a drawer over it.
  await openPanelTab(page, 'Trace');
  await expect(panelTabNamed(page, 'Trace')).toHaveAttribute('aria-selected', 'true');
  await expect(panelContent(page, 'Trace').getByTestId('run-monitor')).toBeVisible();
  await closePanel(page);
  await expect(requestBox(page)).toBeVisible();
});

test('RESULT-03 the snapshot keeps a plain final answer in the conversation', async ({ page }) => {
  await completedConversation(page);
  await openPanelTab(page, 'Trace');
  const monitor = panelContent(page, 'Trace').getByTestId('run-monitor');
  const snapshot = monitor.getByTestId('run-summary');
  await expect(snapshot).toBeVisible();
  await expect(snapshot.getByRole('region', { name: 'Final results', exact: true })).toHaveCount(0);
  await expect(monitor.getByTestId('run-document')).toBeHidden();
  const body = page.getByTestId('chat-result').last();
  await expect(body).toBeVisible();
  await expect(body).toContainText(
    'Simulated Assistant reply, request 2 of 2. No model was called.',
  );
  await expect(body).toContainText(
    'Requirement 70: preserve the selected conversation and its controls.',
  );
  await expect(requestBox(page)).toBeVisible();
});
