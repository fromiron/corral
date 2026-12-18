import { requestBox, selectPlaybook } from '../workbench.ts';
import { expect, test } from './harness.ts';

test.describe('conversation smoke', () => {
  test.use({ live: true, codexLogin: true });

  test('a request receives an answer and survives reload', async ({ page, corral }) => {
    await corral.open('/');
    await page.getByRole('button', { name: 'New conversation', exact: true }).click();
    corral.fake?.answerWith('Smoke answer.');
    await requestBox(page).fill('Answer the smoke request.');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.getByTestId('chat-timeline')).toContainText('Smoke answer.');
    await page.reload();
    await expect(page.getByTestId('chat-timeline')).toContainText('Smoke answer.');
    expect(corral.errors).toEqual([]);
  });

  test('a playbook applies to one request and stays on its record', async ({ page, corral }) => {
    await corral.open('/');
    await page.getByRole('button', { name: 'New conversation', exact: true }).click();
    await selectPlaybook(page, 'Fix a bug');
    await expect(page.getByTestId('playbook-selection')).toContainText('This request');
    corral.fake?.answerWith('Fixed the issue.');
    await requestBox(page).fill('Fix the smoke issue.');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    const entries = page.getByTestId('chat-timeline');
    await expect(entries).toContainText('Fixed the issue.');
    await expect(entries.getByTestId('entry-playbook')).toContainText('Fix a bug');
    await expect(page.getByTestId('playbook-selection')).toHaveCount(0);
    corral.fake?.answerWith('Here is the summary.');
    await requestBox(page).fill('Summarize the result.');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(entries).toContainText('Here is the summary.');
    await page.reload();
    await expect(entries).toContainText('Here is the summary.');
    await expect(entries.getByTestId('entry-playbook')).toHaveCount(1);
    await expect(entries.getByTestId('entry-playbook')).toContainText('Fix a bug');
    expect(corral.errors).toEqual([]);
  });
});
