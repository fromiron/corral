import { newConversation, requestBox } from '../workbench.ts';
import { expect, test } from './harness.ts';

test.describe('conversation smoke', () => {
  test.use({ live: true, codexLogin: true });

  test('a request receives an answer and survives reload', async ({ page, corral }) => {
    await corral.open('/');
    await newConversation(page);
    corral.fake?.answerWith('Smoke answer.');
    await requestBox(page).fill('Answer the smoke request.');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.getByTestId('chat-timeline')).toContainText('Smoke answer.');
    await page.reload();
    await expect(page.getByTestId('chat-timeline')).toContainText('Smoke answer.');
    expect(corral.errors).toEqual([]);
  });

  test('a plan belongs to just one message and remains visible after reload', async ({
    page,
    corral,
  }) => {
    await corral.open('/');
    await newConversation(page);
    corral.fake?.answerWith('First, reproduce the issue.');
    await requestBox(page).fill('/plan Fix the smoke issue.');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    const entries = page.getByTestId('chat-timeline');
    await expect(entries).toContainText('First, reproduce the issue.');
    await expect(entries.getByText('Plan', { exact: true })).toBeVisible();
    await expect(entries).not.toContainText('/plan Fix');
    await expect(entries).toContainText('Fix the smoke issue.');
    corral.fake?.answerWith('Here is the summary.');
    await requestBox(page).fill('Summarize the result.');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(entries).toContainText('Here is the summary.');
    await page.reload();
    await expect(entries).toContainText('Here is the summary.');
    await expect(entries.getByText('Plan', { exact: true })).toHaveCount(1);
    await expect(entries.getByText('Plan', { exact: true })).toBeVisible();
    expect(corral.errors).toEqual([]);
  });
});
