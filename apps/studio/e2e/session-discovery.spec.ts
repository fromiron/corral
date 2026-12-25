import { expect, test } from '@playwright/test';
import { newConversation, newConversationFromShortcut, requestBox } from './workbench.ts';

test('the new conversation shortcut opens one request box without a setup dialog', async ({
  page,
}) => {
  await page.goto('/projects/default');
  await newConversationFromShortcut(page);
  await expect(requestBox(page)).toBeFocused();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'More ways to start a conversation' })).toHaveCount(
    0,
  );
});

test('a draft belongs to its conversation when starting the next one', async ({ page }) => {
  await page.goto('/');
  await newConversation(page);
  const request = requestBox(page);
  const first = page.url();
  await request.fill('Unsent instructions for this request');
  await page.reload();
  await expect(request).toHaveValue('Unsent instructions for this request');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await request.press('Enter');
  await expect(page.getByTestId('chat-result')).toBeVisible({ timeout: 20000 });
  await newConversationFromShortcut(page);
  await expect(page).not.toHaveURL(first);
  await expect(request).toHaveValue('');
  await expect(page.getByTestId('chat-timeline')).not.toContainText(
    'Unsent instructions for this request',
  );
});

test('archiving keeps the draft and explains that explicit sending keeps the archive', async ({
  page,
}) => {
  await page.goto('/');
  await newConversation(page);
  await requestBox(page).fill('Unsent draft');
  await page
    .getByRole('banner')
    .getByRole('button', { name: /Actions for/ })
    .click();
  await page.getByRole('menuitem', { name: 'Archive', exact: true }).click();
  await expect(page.getByText('Sending a message keeps this conversation archived.')).toBeVisible();
  await expect(requestBox(page)).toHaveValue('Unsent draft');
  await page.getByRole('button', { name: 'Restore conversation', exact: true }).click();
  await expect(page.getByText('Sending a message keeps this conversation archived.')).toBeHidden();
  await expect(requestBox(page)).toHaveValue('Unsent draft');
});

test('project session list distinguishes and archives empty sessions', async ({ page }) => {
  // The project's New conversation starts an empty session at once.
  await page.goto('/projects/default');
  await newConversation(page);
  await expect(page).toHaveURL(/\/sessions\//);
  await page.goto('/projects/default');
  // Empty conversations have their own group, collapsed until opened.
  const empty = page.getByRole('list', { name: 'Empty conversation', exact: true });
  await expect(empty).toBeHidden();
  await page.locator('summary', { hasText: 'Empty conversation' }).click();
  await empty.getByRole('button', { name: /Archive empty conversation/ }).click();
  await expect(page.getByRole('button', { name: /Archive empty conversation/ })).toHaveCount(0);
  await page.getByRole('button', { name: /Show archived/ }).click();
  // The archived row is the one that can be restored; it repeats no state word.
  await expect(empty.getByRole('button', { name: /^Restore conversation: / })).toBeVisible();
});

test('an unnamed browser conversation follows the selected language after reload', async ({
  page,
}) => {
  await page.goto('/');
  await newConversation(page);
  const link = page
    .getByTestId('app-sidebar')
    .locator(`[data-session-row] a[href="${new URL(page.url()).pathname}"]`);
  await expect(link).toContainText('New conversation');
  await page.evaluate(() => localStorage.setItem('corral:locale', 'ko'));
  await page.reload();
  await expect(link).toContainText('새 대화');
});

test('sidebar session links remain keyboard reachable and row menu returns focus', async ({
  page,
}) => {
  await page.goto('/');
  await newConversation(page);
  await expect(page).toHaveURL((url) => url.searchParams.get('compose') === 'true');
  const firstUrl = page.url();
  const newFromSidebar = page
    .getByTestId('app-sidebar')
    .getByRole('link', { name: 'New conversation', exact: true });
  // An empty conversation is opened again instead of a second one (workbench.md 기본 입구).
  await newFromSidebar.click();
  await expect(page).toHaveURL(firstUrl);
  await page
    .getByRole('banner')
    .getByRole('button', { name: /Actions for/ })
    .click();
  await page.getByRole('menuitem', { name: 'Rename conversation', exact: true }).click();
  const rename = page.getByTestId('rename-session-dialog');
  await rename.getByRole('textbox', { name: 'Conversation title' }).fill('Named first');
  await rename.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(rename).toBeHidden();
  await newFromSidebar.click();
  await expect(page).not.toHaveURL(firstUrl);
  await expect(page).toHaveURL(
    (url) =>
      url.pathname !== new URL(firstUrl).pathname && url.searchParams.get('compose') === 'true',
  );
  await expect(requestBox(page)).toBeVisible();
  await page.goto('/');
  const sidebar = page.getByTestId('app-sidebar');
  const sessionLink = sidebar.locator('[data-session-row] a[href^="/sessions/"]').first();
  await expect(sessionLink).toHaveAttribute('tabindex', '0');
  await expect(sidebar.getByText('Use ↑ and ↓ to move between conversations.')).toBeVisible();
  const menu = sidebar.getByRole('button', { name: /Actions for/ }).first();
  await menu.click();
  await expect(page.getByRole('menuitem', { name: 'Settle', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(menu).toBeFocused();
  await menu.press('Enter');
  await expect(page.getByRole('menuitem', { name: 'Settle', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeFocused();
  // The row already says what it does, so its tooltip holds only its shortcut (workbench.md:
  // "한 화면에서 같은 이름·상태·개수는 사이드바 탐색 밖에서 한 번만 보인다").
  await sidebar.getByRole('link', { name: 'New conversation', exact: true }).hover();
  await expect(page.getByRole('tooltip', { name: /^Ctrl\+Alt\+N$/ })).toBeVisible();
  await page.mouse.move(700, 700);
  await sessionLink.focus();
  await sessionLink.press('ArrowDown');
  const nextSession = sidebar.locator('[data-session-row] a[href^="/sessions/"]').nth(1);
  await expect(nextSession).toBeFocused();
  await nextSession.press('Enter');
  await expect(requestBox(page)).toBeVisible();
  // The title in the top bar is its own menu, reached and opened by the keyboard.
  const actions = page.getByRole('banner').getByRole('button', { name: /Actions for/ });
  await actions.press('Enter');
  await expect(
    page.getByRole('menuitem', { name: 'Rename conversation', exact: true }),
  ).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(actions).toBeFocused();
});
