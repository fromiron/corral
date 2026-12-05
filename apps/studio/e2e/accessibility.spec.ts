import { expect, type Locator, type Page, test } from '@playwright/test';
import { dispatchInPage } from './workbench.ts';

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

const canvas = (page: Page) => page.locator('[data-team-canvas]');
const nodes = (page: Page) => canvas(page).locator('[data-node]');
const edges = (page: Page) => canvas(page).locator('[data-edge]');
const settings = (page: Page) => page.getByRole('complementary', { name: 'Settings' });

test('keyboard alone adds, deletes, undoes, selects, connects, wraps and steers a run', async ({
  page,
}) => {
  // Every focus move is a walk of Tab presses through the page.
  test.slow();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  // Pause must land during the first simulated reply, and the Tab walk from Mock test to Pause
  // run is 36 presses: 1.6 to 3.3 s measured. A 2.5 s reply raced it; 6 s leaves room.
  await page.goto('/demo?template=starter&delay=6000');
  await tabTo(page, page.getByRole('tab', { name: 'Team composition', exact: true }));
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Flow graph', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  // Nothing is selected, so the new agent stands on its own and its settings open.
  await activate(page, page.getByRole('button', { name: 'Add Agent', exact: true }));
  await activate(
    page,
    page.getByRole('dialog').getByRole('button', { name: 'Writing', exact: true }),
  );
  await expect(nodes(page)).toHaveCount(3);
  await activate(page, settings(page).getByRole('button', { name: 'Step actions', exact: true }));
  await page.keyboard.press('End');
  await expect(page.getByRole('menuitem', { name: 'Delete', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(nodes(page)).toHaveCount(2);
  await activate(page, page.getByRole('button', { name: 'Undo', exact: true }));
  await expect(nodes(page)).toHaveCount(3);
  await activate(page, page.getByRole('button', { name: 'Redo', exact: true }));
  await expect(nodes(page)).toHaveCount(2);

  // Arrows move the selection and the focus to the nearest step that way.
  const agent = canvas(page).locator('[data-node="agent_1"]');
  const output = canvas(page).locator('[data-node="output_1"]');
  await activate(page, agent);
  await expect(agent).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('ArrowRight');
  await expect(output).toBeFocused();
  await expect(output).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('ArrowLeft');
  await expect(agent).toBeFocused();

  await activate(
    page,
    settings(page).getByRole('button', {
      name: 'Remove the connection from Agent 1 to Final result',
    }),
  );
  await expect(edges(page)).toHaveCount(0);
  const connect = settings(page).getByRole('combobox', { name: 'Connect out to…', exact: true });
  await tabTo(page, connect);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('listbox')).toBeVisible();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await expect(edges(page)).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'No problems', exact: true })).toBeVisible();

  // The editor's commands open from inside it; one wrap is one undo.
  await tabTo(page, agent);
  await page.keyboard.press('Control+k');
  const commands = page.getByRole('dialog', { name: 'Commands' });
  await expect(commands).toBeVisible();
  await page.keyboard.insertText('Wrap in a Loop');
  await page.keyboard.press('Enter');
  await expect(canvas(page).locator('[data-box]')).toHaveCount(1);
  await activate(page, page.getByRole('button', { name: 'Undo', exact: true }));
  await expect(canvas(page).locator('[data-box]')).toHaveCount(0);
  await expect(edges(page)).toHaveCount(1);

  await activate(page, page.getByRole('button', { name: 'Mock test', exact: true }));
  await activate(page, page.getByRole('button', { name: 'Pause run', exact: true }));
  await expect(page.getByTestId('run-status')).toContainText('Paused', { timeout: 10_000 });
  await tabTo(page, page.getByLabel('Instruction', { exact: true }));
  await page.keyboard.insertText('Keyboard instructions reach the next request.');
  await page.keyboard.press('Enter');
  await activate(page, page.getByRole('button', { name: 'Resume run', exact: true }));
  await expect(page.getByTestId('run-output')).toContainText(
    'Keyboard instructions reach the next request.',
    // Two simulated replies of 6 s each, after the pause.
    { timeout: 30_000 },
  );
});

for (const instruction of ['일차 자료만 사용하고 확인하지 못한 내용은 구분해 주세요.']) {
  test(`IME composition Enter does not submit ${instruction.slice(0, 4)}`, async ({ page }) => {
    await page.goto('/demo?template=starter&delay=3000');
    await page.getByRole('button', { name: 'Mock test', exact: true }).click();
    await page.getByRole('button', { name: 'Pause run', exact: true }).click();
    await expect(page.getByTestId('run-status')).toContainText('Paused', { timeout: 10_000 });
    const input = page.getByLabel('Instruction', { exact: true });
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
    await expect(page.getByRole('listitem').filter({ hasText: instruction })).toHaveCount(0);
    await dispatchInPage(input, 'compositionend', { data: instruction });
    await input.press('Enter');
    await expect(page.getByRole('listitem').filter({ hasText: instruction })).toHaveCount(1);
    await page.getByRole('button', { name: 'Resume run', exact: true }).click();
    await expect(page.getByTestId('run-output')).toContainText(instruction, { timeout: 20_000 });
  });
}
