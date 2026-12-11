import { expect, type Page, test } from '@playwright/test';
import {
  closePanel,
  lastRunSucceeded,
  openPanelTab,
  panelContent,
  panelTabNamed,
  requestBox,
  startSession,
  teamFromTemplate,
} from './workbench.ts';

async function completedConversation(page: Page) {
  await page.goto('/?delay=50');
  await teamFromTemplate(page);
  await startSession(page, 'Chat surface regression');
  const input = requestBox(page);
  await input.fill(
    Array.from(
      { length: 70 },
      (_, index) =>
        `Requirement ${index + 1}: preserve the selected conversation and its controls.`,
    ).join('\n'),
  );
  await input.press('Control+Enter');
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
  await openPanelTab(page, 'Runs');
  await expect(panelTabNamed(page, 'Run #1')).toHaveAttribute('aria-selected', 'true');
  await expect(panelContent(page, 'Run #1').getByTestId('run-monitor')).toBeVisible();
  await closePanel(page);
  await expect(requestBox(page)).toBeVisible();
});

test('RESULT-03 the run snapshot opens its final result beside the conversation', async ({
  page,
}) => {
  await completedConversation(page);
  await openPanelTab(page, 'Runs');
  const monitor = panelContent(page, 'Run #1').getByTestId('run-monitor');
  const snapshot = monitor.getByTestId('run-summary');
  await expect(snapshot).toBeVisible();
  await snapshot
    .getByRole('table', { name: 'Results', exact: true })
    .getByRole('rowgroup', { name: 'Final results', exact: true })
    .getByRole('button', { name: 'draft v1', exact: true })
    .click();

  const reader = monitor.getByTestId('run-document').getByTestId('run-results');
  const current = reader.getByRole('navigation', { name: 'Results', exact: true });
  await expect(current.getByRole('button', { name: /^draft v1\b/ })).toHaveAttribute(
    'aria-current',
    'true',
  );
  const body = reader.getByTestId('result-body');
  await expect(body).toBeVisible();
  await expect(body).toContainText(
    'Simulated Assistant reply, request 2 of 2. No model was called.',
  );
  await expect(body).toContainText(
    'Requirement 70: preserve the selected conversation and its controls.',
  );
  await expect(requestBox(page)).toBeVisible();
});
