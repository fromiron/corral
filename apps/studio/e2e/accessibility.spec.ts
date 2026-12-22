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

async function elementId(element: Locator) {
  const id = await element.getAttribute('id');
  if (!id) throw new Error(`Missing ID on ${element}`);
  return id;
}

test('the keyboard runs the example and opens the command list without sending a second request', async ({
  page,
}) => {
  await page.goto('/demo?delay=80');
  await activate(page, page.getByRole('button', { name: 'Run example' }));
  await expect(lastRunSucceeded(page)).toBeVisible({ timeout: 20000 });
  await tabTo(page, requestBox(page));
  const box = requestBox(page);
  await box.press('/');
  const commands = page.getByRole('listbox', { name: 'Commands' });
  await expect(commands).toBeVisible();
  await expect(box).toHaveRole('textbox');
  await expect(box).toHaveAttribute('aria-controls', await elementId(commands));
  const selected = commands.getByRole('option', { selected: true });
  const first = await elementId(selected);
  await box.press('ArrowDown');
  await expect(selected).not.toHaveAttribute('id', first);
  await expect(box).toHaveAttribute('aria-activedescendant', await elementId(selected));
  await expect(box).toBeFocused();
  await box.press('Escape');
  await expect(commands).toHaveCount(0);
  await expect(box).not.toHaveAttribute('aria-controls');
  await expect(box).not.toHaveAttribute('aria-activedescendant');
  await expect(box).toBeFocused();
  await expect(page.getByTestId('chat-timeline').locator('[data-testid^=run-card-]')).toHaveCount(
    2,
  );
});

for (const instruction of ['일차 자료만 사용하고 확인하지 못한 내용은 구분해 주세요.']) {
  test(`IME composition Enter does not submit ${instruction.slice(0, 4)}`, async ({ page }) => {
    await page.goto('/demo?delay=80');
    await page.getByRole('button', { name: 'Run example' }).click();
    await expect(lastRunSucceeded(page)).toBeVisible({ timeout: 20000 });
    const input = requestBox(page);
    await expect(page.locator('[data-work-phase=completed]')).toBeVisible({ timeout: 20_000 });
    await expect(input).toHaveAccessibleDescription(
      'Send to: new run in this conversation · new request',
    );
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
    await expect(page.getByTestId('chat-timeline')).not.toContainText(instruction);
    await dispatchInPage(input, 'compositionend', { data: instruction });
    await input.press('Enter');
    await expect(lastRunSucceeded(page)).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('chat-timeline')).toContainText(instruction);
  });
}
