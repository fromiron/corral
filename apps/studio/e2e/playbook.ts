import { BUILTIN_PLAYBOOKS, type PlaybookSelection } from '@corral/contracts';
import { expect, type Page } from '@playwright/test';
import {
  lastRunSucceeded,
  newConversation,
  requestBox,
  runGoing,
  selectPlaybook,
} from './workbench.ts';

const base = BUILTIN_PLAYBOOKS.find((book) => book.id === 'investigate');
if (!base) throw new Error('No investigation playbook.');
export const investigation = {
  kind: 'draft',
  content: { ...base, parallelInvestigation: true },
} satisfies PlaybookSelection;

export async function prepareInvestigation(page: Page) {
  await selectPlaybook(page, 'Investigate a cause');
  await page.getByTestId('playbook-selection').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('checkbox', { name: 'Allow parallel investigation' }).check();
  await dialog.getByRole('button', { name: 'Use once', exact: true }).click();
  await expect(dialog).toBeHidden();
}

export const runGraphNode = (page: Page, name: RegExp) =>
  page
    .getByRole('group', { name: 'Run graph', exact: true })
    .locator('[data-agent-id]')
    .filter({ has: page.getByRole('button', { name }) });

export async function openBrowserRun(page: Page, parallel = false, active = false) {
  const size = page.viewportSize();
  if (size && size.width < 1050) await page.setViewportSize({ width: 1350, height: 880 });
  await page.goto(active ? '/?delay=12000' : '/?delay=70');
  await newConversation(page);
  if (parallel) await prepareInvestigation(page);
  const brief = 'Investigate missing notes.';
  await requestBox(page).fill(brief);
  await requestBox(page).press('Enter');
  await expect(active ? runGoing(page) : lastRunSucceeded(page)).toBeVisible({ timeout: 20000 });
  if (size && size.width < 1050) await page.setViewportSize(size);
  await openExecutionTrace(page);
}
export async function openExecutionTrace(page: Page) {
  await page.getByRole('banner').getByRole('button', { name: 'Trace', exact: true }).click();
  await page
    .getByRole('tablist', { name: 'Run views', exact: true })
    .getByRole('tab', { name: 'Tasks and relationships', exact: true })
    .click();
  await page
    .getByRole('tablist', { name: 'Tasks and relationships', exact: true })
    .getByRole('tab', { name: 'Executions', exact: true })
    .click();
  await expect(page.getByTestId('run-work-flow')).toBeVisible();
}
