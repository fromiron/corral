import { expect, test } from '@playwright/test';
import { commandPalette, dispatchInPage } from './workbench.ts';

// Command palette, shortcut help and the library.

test('Ctrl+K opens the command palette; typing filters and Enter runs the command', async ({
  page,
}) => {
  await page.goto('/');
  // A cold dev server under parallel workers can take a while to serve the first page.
  await expect(page.getByRole('tab', { name: /^Conversations/ })).toHaveAttribute(
    'aria-selected',
    'true',
    { timeout: 20_000 },
  );
  await page.keyboard.press('Control+k');
  const { palette, input } = commandPalette(page);
  await expect(palette).toBeVisible();
  await expect(input).toBeFocused();
  await input.fill('library');
  await expect(palette.getByRole('option').first()).toHaveText(/Library/);
  await input.press('Enter');
  await expect(page).toHaveURL(/\/library\/playbooks/);
  await expect(page.getByRole('tab', { name: 'Playbooks' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(
    page.getByRole('button', { name: 'Use Fix a bug in a new conversation' }),
  ).toBeVisible();
});

test('the palette closes with Escape, and an IME composition Enter does not run a command', async ({
  page,
}) => {
  await page.goto('/');
  const opener = page.getByRole('button', { name: 'New conversation', exact: true });
  await opener.focus();
  // `/` opens the current project; the page must stay exactly where it is.
  const before = page.url();
  await page.keyboard.press('Control+k');
  const { palette, input } = commandPalette(page);
  await input.fill('library');
  await expect(palette.getByRole('option').first()).toHaveText(/Library/);
  await dispatchInPage(input, 'keydown', { key: 'Enter', isComposing: true, keyCode: 229 });
  await expect(page).toHaveURL(before);
  await expect(palette).toBeVisible();
  await input.press('Escape');
  await expect(palette).toBeHidden();
  await expect(opener).toBeFocused();
});
