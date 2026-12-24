import { expect, type Locator, type Page, test } from '@playwright/test';
import en from '../../../packages/react/src/messages/en.json' with { type: 'json' };
import { newConversationFromShortcut, projectTab } from './workbench.ts';

// Coined terms explain themselves where they stand as names (docs/specs/features/term-hints.md).
// Only what needs a real browser: a touch press on the icon and the line it stands on, the real
// keyboard around an open explanation, and the icons a whole screen draws.

const about = (term: keyof typeof en.Terms & string) =>
  en.Terms.about.replace('{term}', (en.Terms[term] as { name: string }).name);
const popup = (page: Page) => page.locator('[data-term-popup]');

// No step may leave an error on the page (a focus guard caught in a loop throws one each time).
let pageErrors: string[] = [];
test.beforeEach(({ page }) => {
  pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
});
test.afterEach(() => {
  expect(pageErrors).toEqual([]);
});

/** What has the focus: its tag and its name. */
const focused = (page: Page) =>
  page.evaluate(() => {
    const active = document.activeElement as HTMLElement | null;
    return `${active?.tagName ?? ''}|${active?.getAttribute('aria-label') ?? active?.textContent ?? ''}`;
  });

/**
 * Opened by focus, one Tab and one Shift+Tab each go straight on to the next control,
 * never through the page itself, and the explanation closes. A pointer that passed over the icon
 * and away meanwhile leaves it open and changes nothing about where the keys go.
 */
async function keyboardAround(page: Page, icon: Locator) {
  const name = await icon.getAttribute('aria-label');
  const stops: Record<string, string> = {};
  for (const pointerPassed of [false, true]) {
    for (const key of ['Tab', 'Shift+Tab']) {
      const step = `${key}${pointerPassed ? ' after a pointer passed' : ''}`;
      await icon.focus();
      await expect(popup(page)).toBeVisible();
      if (pointerPassed) {
        await icon.hover();
        await page.waitForTimeout(400);
        await page.mouse.move(2, 2);
        await page.waitForTimeout(400);
        // The focus stayed, so the explanation did too.
        await expect(popup(page), step).toBeVisible();
      }
      await page.keyboard.press(key);
      const now = await focused(page);
      expect(now.startsWith('BODY'), `${step} from the open explanation`).toBe(false);
      expect(now, step).not.toBe(`BUTTON|${name}`);
      if (pointerPassed) expect(now, step).toBe(stops[key]);
      else stops[key] = now;
      await expect(popup(page), step).toHaveCount(0);
    }
  }
  return stops;
}

/**
 * With the pointer resting on the icon, a Tab from an explanation opened by focus, or by a press,
 * still goes where it goes with the keyboard alone, stays there, and closes the explanation.
 */
async function tabWithPointerOnIcon(page: Page, icon: Locator, stops: Record<string, string>) {
  for (const how of ['focus', 'press'] as const) {
    if (how === 'focus') {
      await icon.focus();
      await expect(popup(page)).toBeVisible();
      await icon.hover();
    } else {
      await icon.click();
      await expect(popup(page)).toBeVisible();
    }
    await page.waitForTimeout(400);
    await page.keyboard.press('Tab');
    await expect(popup(page), `${how}: Tab with the pointer on the icon`).toHaveCount(0);
    expect(await focused(page), how).toBe(stops.Tab);
    await page.waitForTimeout(300);
    expect(await focused(page), `${how}, a moment later`).toBe(stops.Tab);
    await page.mouse.move(2, 2);
  }
}

/**
 * Opened by a press, it stays while the focus does, though the pointer leaves; the focus leaving
 * closes it, on to the same control as ever.
 */
async function pressOutlastsPointer(page: Page, icon: Locator, stops: Record<string, string>) {
  await icon.click();
  await expect(popup(page)).toBeVisible();
  await page.mouse.move(2, 2);
  await page.waitForTimeout(600);
  await expect(popup(page), 'pressed open, the pointer gone').toBeVisible();
  await page.keyboard.press('Tab');
  await expect(popup(page), 'pressed open, the focus gone').toHaveCount(0);
  expect(await focused(page)).toBe(stops.Tab);
}

/** A line's box and where the content after it starts, with the icon and with it taken out. */
async function lineWithAndWithout(icon: Locator, line: Locator, after: Locator) {
  const measure = async () => ({
    line: (await line.boundingBox())?.height,
    after: (await after.boundingBox())?.y,
  });
  const withIcon = await measure();
  await icon.evaluate((node) => {
    (node as HTMLElement).style.display = 'none';
  });
  const without = await measure();
  await icon.evaluate((node) => {
    (node as HTMLElement).style.display = '';
  });
  return { withIcon, without };
}

/** The term of each info icon on the screen, counted. */
async function icons(page: Page) {
  const terms = await page
    .locator('[data-term-hint]')
    .evaluateAll((all) => all.map((icon) => (icon as HTMLElement).dataset.termHint ?? ''));
  const counts: Record<string, number> = {};
  for (const term of terms) counts[term] = (counts[term] ?? 0) + 1;
  return counts;
}

/** The project's Environment tab: its worktree list's label carries the one icon of the screen. */
async function environment(page: Page) {
  await page.goto('/projects/default');
  await projectTab(page, 'Environment');
  const panel = page.getByRole('tabpanel');
  const title = panel.getByRole('heading', {
    level: 2,
    name: new RegExp(`^${en.Workspace.environment.copies}`),
  });
  await expect(title).toBeVisible();
  return { panel, title, icon: panel.locator('[data-term-hint="paddock"]') };
}

test.describe('on a touch screen', () => {
  test.use({ hasTouch: true, viewport: { width: 1024, height: 768 } });

  test('a press opens a term’s explanation and a press outside closes it', async ({ page }) => {
    const { panel, title } = await environment(page);
    const icon = panel.getByRole('button', { name: about('paddock'), exact: true });
    await icon.tap();
    await expect(popup(page)).toBeVisible();
    await expect(popup(page).locator('[data-term-meaning]')).toHaveText(en.Terms.paddock.meaning);
    await title.tap();
    await expect(popup(page)).toHaveCount(0);
    // It stays closed: nothing hands the focus back to the icon to open it again.
    await expect(popup(page)).toHaveCount(0, { timeout: 1000 });
    await expect(icon).toBeVisible();
  });

  test('the icon leaves its line as tall as the name alone', async ({ page }) => {
    const { title, icon } = await environment(page);
    const line = title.locator('xpath=..');
    const measured = await lineWithAndWithout(
      icon,
      line,
      line.locator('xpath=following-sibling::*[1]'),
    );
    expect(measured.withIcon).toEqual(measured.without);
  });
});

test('around an explanation opened by focus, the keyboard goes straight on', async ({ page }) => {
  const { icon } = await environment(page);
  const stops = await keyboardAround(page, icon);
  await tabWithPointerOnIcon(page, icon, stops);
  await pressOutlastsPointer(page, icon, stops);
});

test('no screen explains one term in two places, and a view tab explains its own name', async ({
  page,
}) => {
  await page.goto('/library/skills');
  const harnesses = page.getByRole('tab', { name: 'Harnesses', exact: true });
  await expect(harnesses).toHaveAccessibleDescription(en.Terms.harness.meaning);
  await harnesses.hover();
  await expect(page.locator('[data-term-meaning]')).toHaveText(en.Terms.harness.meaning);
  expect(await icons(page)).toEqual({});

  await newConversationFromShortcut(page);
  expect(await icons(page)).toEqual({});

  await environment(page);
  expect(await icons(page)).toEqual({ paddock: 1 });
});
