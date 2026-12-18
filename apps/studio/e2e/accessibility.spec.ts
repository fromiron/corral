import { expect, type Locator, type Page, test } from '@playwright/test';
import { dispatchInPage, lastRunSucceeded, requestBox } from './workbench.ts';

// Focus is reached with Tab, never click/focus(), so missing keyboard paths fail the journey.
async function tabTo(page: Page, target: Locator) {
  for (let step = 0; step < 100; step++) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    const reverse = await target.evaluate((element) => {
      const active = document.activeElement;
      return (
        active !== document.body &&
        Boolean(
          active && element.compareDocumentPosition(active) & Node.DOCUMENT_POSITION_FOLLOWING,
        )
      );
    });
    await page.keyboard.press(reverse ? 'Shift+Tab' : 'Tab');
  }
  throw new Error(`Tab could not reach ${target}`);
}
async function activate(page: Page, target: Locator) {
  await tabTo(page, target);
  await page.keyboard.press('Enter');
}

test('the keyboard opens, chooses, inspects and removes a playbook without sending', async ({
  page,
}) => {
  await page.goto('/demo?delay=80');
  await activate(page, page.getByRole('button', { name: 'Use Fix a bug in a new conversation' }));
  await activate(page, page.getByTestId('playbook-selection'));
  await activate(page, page.getByRole('button', { name: 'Remove', exact: true }));
  await expect(page.getByTestId('playbook-selection')).toHaveCount(0);
  await expect(requestBox(page)).toBeFocused();
  await activate(page, page.getByRole('button', { name: 'Attachments', exact: true }));
  await page.getByRole('menuitem', { name: /Playbooks/ }).press('Enter');
  await activate(page, page.getByRole('button', { name: /^Review changes/ }));
  await expect(page.getByTestId('playbook-selection')).toContainText('Review changes');
  await expect(requestBox(page)).toBeFocused();
  await expect(page.getByTestId('entry-playbook')).toHaveCount(0);
});

for (const instruction of ['일차 자료만 사용하고 확인하지 못한 내용은 구분해 주세요.']) {
  test(`IME composition Enter does not submit ${instruction.slice(0, 4)}`, async ({ page }) => {
    await page.goto('/demo?delay=80');
    await page.getByRole('button', { name: 'Use Fix a bug in a new conversation' }).click();
    const input = requestBox(page);
    await input.fill(instruction);
    await dispatchInPage(input, 'compositionstart', { data: '' });
    await dispatchInPage(input, 'compositionupdate', { data: instruction });
    await dispatchInPage(input, 'keydown', {
      key: 'Enter',
      code: 'Enter',
      isComposing: true,
      keyCode: 229,
    });
    await expect(input).toHaveValue(instruction);
    await expect(page.getByTestId('entry-playbook')).toHaveCount(0);
    await dispatchInPage(input, 'compositionend', { data: instruction });
    await input.press('Enter');
    await expect(page.getByTestId('entry-playbook')).toHaveCount(1);
    await expect(lastRunSucceeded(page)).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('chat-timeline')).toContainText(instruction);
  });
}
