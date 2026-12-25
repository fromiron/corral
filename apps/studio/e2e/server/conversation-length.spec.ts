import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { newConversation, openTextSearch, panelTabNamed } from '../workbench.ts';
import { expect, test } from './harness.ts';

test('a long conversation restores the request anchor without mounting the whole history', async ({
  page,
  corral,
}) => {
  test.setTimeout(90_000);
  await corral.open('/');
  await newConversation(page);
  await expect(page).toHaveURL(/\/sessions\/session_/);
  const sessionId = new URL(page.url()).pathname.split('/').at(-1)!;
  const db = new DatabaseSync(join(corral.workspace, '.corral-state', 'corral.db'));
  try {
    const entries = Array.from({ length: 1000 }, (_, i) => ({
      entryId: `entry_fixture${i}`,
      intent: 'explain',
      state: 'sent',
      text: `Request ${i} 한국어 日本語\n${'Some saved conversation content. '.repeat((i % 4) + 1)}`,
      createdAt: new Date().toISOString(),
      runId: null,
      executionId: null,
      detail: null,
      commandId: null,
    }));
    db.prepare(
      'UPDATE work_sessions SET entries_json = ?, revision = revision + 1 WHERE id = ?',
    ).run(JSON.stringify(entries), sessionId);
  } finally {
    db.close();
  }
  await page.reload();
  const timeline = page.getByTestId('chat-timeline');
  await expect(timeline).toContainText('Request 999');
  await expect.poll(() => timeline.locator('[data-testid^="entry-"]').count()).toBeLessThan(40);
  // The person wheels up to the middle of the history: only their gesture leaves the end. In
  // the margin beside the column, so no capped message box keeps the wheel to itself.
  await timeline.hover({ position: { x: 16, y: 200 } });
  const middle = () => timeline.evaluate((box) => box.scrollTop <= box.scrollHeight / 2);
  for (let step = 0; step < 200 && !(await middle()); step += 1) {
    await page.mouse.wheel(0, -3000);
    await page.waitForTimeout(30);
  }
  expect(await middle()).toBe(true);
  await expect(page.getByRole('button', { name: 'Jump to latest' })).toBeVisible();
  const anchor = await timeline.evaluate((box) => {
    const top = box.getBoundingClientRect().top;
    const item = [...box.querySelectorAll<HTMLElement>('[data-chat-item]')].find(
      (row) => row.getBoundingClientRect().bottom > top,
    )!;
    return { id: item.dataset.chatItem!, offset: item.getBoundingClientRect().top - top };
  });
  // To an early message through the conversation's menu, and back to the same line.
  await page
    .getByRole('button', { name: /^Actions for / })
    .last()
    .click();
  await page.getByRole('menuitem', { name: 'Conversation outline' }).click();
  const outline = page.getByRole('dialog', { name: 'Conversation outline' });
  await expect(outline.locator('[aria-current="location"]')).toBeFocused();
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowDown');
  await expect(outline.getByRole('button', { name: /^2 ?Request 1 / })).toBeFocused();
  await expect(outline.getByRole('button', { name: /^2 ?Request 1 / })).toBeInViewport();
  await page.keyboard.press('Enter');
  await expect(timeline.locator('[data-chat-item="entry_fixture1"]')).toBeFocused();
  await page.getByRole('button', { name: 'Back to where I was' }).click();
  await expect
    .poll(() =>
      timeline.evaluate((box, { id, offset }) => {
        const row = box.querySelector(`[data-chat-item="${id}"]`);
        const top = box.getBoundingClientRect().top;
        return row ? Math.abs(row.getBoundingClientRect().top - top - offset) : Infinity;
      }, anchor),
    )
    .toBeLessThan(2);
  const conversationUrl = page.url();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(page).toHaveURL(/settings=general/);
  await page.getByRole('button', { name: 'Close settings', exact: true }).click();
  await expect(page).toHaveURL(conversationUrl);
  await expect.poll(() => timeline.locator(`[data-chat-item="${anchor.id}"]`).count()).toBe(1);
  await expect
    .poll(async () =>
      Math.abs(
        (await timeline
          .locator(`[data-chat-item="${anchor.id}"]`)
          .evaluate(
            (row) =>
              row.getBoundingClientRect().top -
              row.closest('[data-testid="chat-timeline"]')!.getBoundingClientRect().top,
          )) - anchor.offset,
      ),
    )
    .toBeLessThan(4);
  await page.getByRole('button', { name: 'Jump to latest' }).click();
  await expect(timeline).toContainText('Request 999');
  const target = timeline.locator('[data-chat-item="entry_fixture123"]');
  await expect(target).toHaveCount(0);
  // The sidebar's search field opens the palette, whose last entry searches message text.
  const search = await openTextSearch(page);
  await search.getByRole('textbox', { name: 'Search text' }).fill('Request 123 한국어');
  await expect(search).toContainText('0 matches');
  await search.getByRole('switch', { name: 'Include private messages and results' }).check();
  await expect(search.getByRole('status')).toHaveText('Private transcript · 1 match');
  await search.getByRole('link').filter({ hasText: 'request 123' }).click();
  await expect(target).toBeVisible();
  await expect(target).toBeFocused();
  expect(corral.errors).toEqual([]);
});

test('sidebar restores the Changes panel and Chats returns from Library without tabs', async ({
  page,
  corral,
}) => {
  await corral.open('/');
  await newConversation(page);
  const first = new URL(page.url()).pathname;
  const sidebar = page.getByTestId('app-sidebar');
  await page
    .getByRole('button', {
      name: 'The agent cannot read or change files. Set up a worktree.',
      exact: true,
    })
    .click();
  await expect(page).toHaveURL(/[?&]panel=changes(?:&|$)/);
  const selectedUrl = page.url();
  const other = await page.evaluate(async () => {
    const { csrfToken } = await (await fetch('/api/v1/session')).json();
    return (
      await (
        await fetch('/api/v1/sessions', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
          body: JSON.stringify({ projectId: 'default', title: 'Second conversation' }),
        })
      ).json()
    ).session.sessionId as string;
  });
  await page.goto(`${corral.server.url}/sessions/${other}`);
  await sidebar.locator(`a[href="${first}"]`).click();
  await expect(page).toHaveURL(selectedUrl);
  await expect(panelTabNamed(page, 'Changes')).toHaveAttribute('aria-selected', 'true');
  await sidebar.locator(`a[href="/sessions/${other}"]`).click();
  await expect(page).toHaveURL(`${corral.server.url}/sessions/${other}?compose=true`);
  await page
    .getByRole('navigation', { name: 'Workspace navigation' })
    .getByRole('link', { name: 'Library' })
    .click();
  await expect(page).toHaveURL(/\/library\/skills$/);
  await expect(page.getByRole('navigation', { name: 'Session tabs' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Hide the sidebar', exact: true }).click();
  await page
    .getByRole('navigation', { name: 'Workspace navigation' })
    .getByRole('link', { name: 'Chats', exact: true })
    .press('Enter');
  await expect(page).toHaveURL(`${corral.server.url}/sessions/${other}?compose=true`);
  expect(corral.errors).toEqual([]);
});
