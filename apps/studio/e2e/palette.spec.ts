import { expect, test } from '@playwright/test';
import { dispatchInPage, openFlowGraph } from './workbench.ts';

// Command palette, shortcut help and the workspace template gallery (roadmap UX-A5).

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
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await expect(palette).toBeVisible();
  const input = palette.getByRole('combobox', { name: 'Search commands' });
  await expect(input).toBeFocused();
  await input.fill('research team');
  await expect(palette.getByRole('option').first()).toHaveText(/Research team/);
  await input.press('Enter');
  await expect(page).toHaveURL(
    (url) =>
      url.pathname === '/corrals/new/edit' &&
      url.searchParams.get('project') === 'default' &&
      url.searchParams.get('template') === 'research-team',
  );
  await expect(page.getByRole('tab', { name: 'Team composition' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByRole('heading', { name: 'Research team', level: 1 })).toBeVisible();
  await openFlowGraph(page);
  await expect(page.locator('[data-team-canvas] [data-node]')).toHaveCount(8);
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
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  const input = palette.getByRole('combobox', { name: 'Search commands' });
  await input.fill('research team');
  await expect(palette.getByRole('option').first()).toHaveText(/Research team/);
  await dispatchInPage(input, 'keydown', { key: 'Enter', isComposing: true, keyCode: 229 });
  await expect(page).toHaveURL(before);
  await expect(palette).toBeVisible();
  await input.press('Escape');
  await expect(palette).toBeHidden();
  await expect(opener).toBeFocused();
});
