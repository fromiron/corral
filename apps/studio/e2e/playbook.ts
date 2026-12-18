import { BUILTIN_PLAYBOOKS, type PlaybookSelection } from '@corral/contracts';
import { expect, type Page } from '@playwright/test';
import { lastRunSucceeded, newConversation, requestBox, runGoing } from './workbench.ts';

const base = BUILTIN_PLAYBOOKS.find((book) => book.id === 'investigate');
if (!base) throw new Error('No investigation playbook.');
export const investigation = {
  kind: 'draft',
  content: { ...base, parallelInvestigation: true },
} satisfies PlaybookSelection;

export async function prepareInvestigation(page: Page) {
  const id = new URL(page.url()).pathname.split('/').at(-1);
  await page.evaluate(
    ({ id, playbook }) =>
      localStorage.setItem(
        'corral:session-draft:' + id,
        JSON.stringify({
          v: 2,
          text: '',
          intent: null,
          target: null,
          targetLabel: null,
          references: [],
          playbook,
        }),
      ),
    { id, playbook: investigation },
  );
  await page.reload();
  await expect(page.getByTestId('playbook-selection')).toContainText('Investigate a cause');
}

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
