import type { Locator } from '@playwright/test';
import { openLibrary, openProject, openSessionSearch } from '../workbench.ts';
import { expect, test } from './harness.ts';

// Measure rendered affordances, including alpha-composited borders and kit focus rings.
async function boundaryContrast(field: Locator) {
  return field.evaluate((input) => {
    const control =
      input.closest('[data-slot="input-control"], [data-slot="textarea-control"]') ??
      input.parentElement;
    if (!control) throw new Error('A field control is required');
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('A color sampler is required');
    ctx.fillStyle = 'Canvas';
    ctx.fillRect(0, 0, 1, 1);
    const ancestors: Element[] = [];
    for (let node = control.parentElement; node; node = node.parentElement) ancestors.unshift(node);
    for (const node of ancestors) {
      ctx.fillStyle = getComputedStyle(node).backgroundColor;
      ctx.fillRect(0, 0, 1, 1);
    }
    const adjacent = [...ctx.getImageData(0, 0, 1, 1).data];
    const luminance = (channels: number[]) =>
      channels.slice(0, 3).reduce((sum, channel, index) => {
        const value = channel / 255;
        return (
          sum +
          (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4) *
            ([0.2126, 0.7152, 0.0722][index] ?? 0)
        );
      }, 0);
    const backdrop = luminance(adjacent);
    const cues = [getComputedStyle(control).backgroundColor];
    for (const node of [control, input]) {
      const style = getComputedStyle(node);
      if (Number.parseFloat(style.borderTopWidth) > 0 && style.borderTopStyle !== 'none')
        cues.push(style.borderTopColor);
      if (Number.parseFloat(style.outlineWidth) > 0 && style.outlineStyle !== 'none')
        cues.push(style.outlineColor);
      for (const shadow of style.boxShadow.split(/,(?![^()]*\))/)) {
        const color = shadow.match(/(?:rgba?|color|oklch|oklab|lab|lch)\([^)]*\)/)?.[0];
        const geometry = color ? shadow.replace(color, '') : '';
        if (
          color &&
          (geometry.match(/-?[\d.]+px/g) ?? []).some((length) => Number.parseFloat(length) !== 0)
        )
          cues.push(color);
      }
    }
    return Math.max(
      ...cues.map((color) => {
        ctx.fillStyle = `rgb(${adjacent.slice(0, 3).join(' ')})`;
        ctx.fillRect(0, 0, 1, 1);
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 1, 1);
        const value = luminance([...ctx.getImageData(0, 0, 1, 1).data]);
        return (Math.max(value, backdrop) + 0.05) / (Math.min(value, backdrop) + 0.05);
      }),
    );
  });
}

for (const colorScheme of ['light', 'dark'] as const) {
  test(`labeled inputs retain quiet boundaries and clear focus in ${colorScheme}`, async ({
    page,
    corral,
  }) => {
    await page.emulateMedia({ colorScheme });
    await corral.open('/projects');
    await page.getByRole('button', { name: 'New project', exact: true }).click();
    const name = page.getByRole('textbox', { name: 'Name', exact: true });
    for (const field of [name]) {
      await expect(field).toBeVisible();
      await expect.poll(() => boundaryContrast(field)).toBeGreaterThan(1);
      await field.focus();
      // Resting bounds may be quiet; keyboard focus must remain a strong visible cue.
      await expect.poll(() => boundaryContrast(field)).toBeGreaterThanOrEqual(3);
    }
    await name.focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    await expect(name).toBeFocused();
    expect(await name.evaluate((input) => input.matches(':focus-visible'))).toBe(true);
    await expect.poll(() => boundaryContrast(name)).toBeGreaterThanOrEqual(3);
    expect(corral.errors).toEqual([]);
  });
}

test.describe('model identification', () => {
  test.use({ live: true, codexLogin: true, reasoningApi: true });
  for (const locale of ['en', 'ko']) {
    test(`model and effort stay readable at 320/390px in ${locale}`, async ({ page, corral }) => {
      await page.addInitScript((value) => localStorage.setItem('corral:locale', value), locale);
      const longName =
        locale === 'ko'
          ? '긴 모델 이름 검증 · reasoning-model-with-a-long-name-2026-10'
          : 'Long model name verification · reasoning-model-with-a-long-name-2026-10';
      await page.route('**/api/v1/model-profiles', async (route) => {
        const response = await route.fetch();
        const profiles = await response.json();
        await route.fulfill({
          response,
          json: profiles.map((profile: { modelName: string }) => ({
            ...profile,
            modelName: longName,
          })),
        });
      });
      await corral.open('/projects/default');
      await page
        .getByRole('button', {
          name: locale === 'en' ? 'New conversation' : '새 대화',
          exact: true,
        })
        .click();
      await expect(page).toHaveURL(/\/sessions\/session_/);
      // Ultra and the request options are gone; the model chip carries the choice.
      const box = page.getByRole('textbox', {
        name: locale === 'en' ? 'Request' : '요청',
        exact: true,
      });
      await box.fill('Keep this unsent draft.');
      const model = page.getByRole('button', {
        name: locale === 'en' ? /^Model(: .+)?$/ : /^모델(: .+)?$/,
      });
      // The chip names the chosen model by its name; the provider is the list's group.
      await expect(model).toContainText(longName);
      const settings = page.getByRole('dialog', {
        name: locale === 'en' ? 'Model settings' : '모델 설정',
        exact: true,
      });
      for (const width of [320, 390]) {
        await page.setViewportSize({ width, height: 844 });
        await expect(model).toBeInViewport();
        const clipped = await model.evaluate((button) => {
          const bounds = button.getBoundingClientRect();
          return [...button.querySelectorAll('span')]
            .filter((span) => {
              if (span.children.length) return false;
              const range = document.createRange();
              range.selectNodeContents(span);
              return [...range.getClientRects()].some(
                (rect) =>
                  rect.left < bounds.left - 1 ||
                  rect.right > bounds.right + 1 ||
                  rect.top < bounds.top - 1 ||
                  rect.bottom > bounds.bottom + 1,
              );
            })
            .map((span) => span.textContent);
        });
        // The chip wraps a long name rather than cutting it off, as workbench.md asks on narrow
        // screens. Soft, so the popup checks below still run.
        expect.soft(clipped).toEqual([]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
          width,
        );
        await model.click();
        // The chip opens the model settings popup, whose models are a listbox.
        await expect(settings.getByRole('option').first()).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
          width,
        );
        await page.keyboard.press('Escape');
        await expect(model).toBeFocused();
        await expect(box).toHaveValue('Keep this unsent draft.');
      }
      await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
      await model.click();
      await expect(settings).toHaveCSS('outline-style', 'solid');
      expect(
        await settings.evaluate((el) => Number.parseFloat(getComputedStyle(el).outlineWidth)),
      ).toBeGreaterThan(0);
      await page.keyboard.press('Escape');
      await expect(model).toBeFocused();
      expect(corral.server.coordinator.listRuns()).toHaveLength(0);
      expect(corral.errors).toEqual([]);
    });
  }
});

test('the project filter announces the switch to a wider search before Enter', async ({
  page,
  corral,
}) => {
  await corral.open('/projects/default');
  await page.evaluate(async () => {
    const { csrfToken } = await (await fetch('/api/v1/session')).json();
    const post = async (path: string, body: unknown) => {
      const response = await fetch('/api/v1/' + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw Error('Search fixture failed: ' + response.status);
      return response.json();
    };
    const { project } = await post('projects', { name: 'Orion' });
    await post('sessions', { projectId: project.projectId, title: 'Release calendar' });
  });
  await page.reload();
  const { palette, input } = await openSessionSearch(page);
  await input.fill('Release calendar');
  const scope = palette.getByRole('group', { name: 'Find conversations in' });
  await expect(scope.getByRole('button', { name: 'My project', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(palette.getByRole('option')).toHaveCount(1);
  await expect(
    palette.getByRole('option', {
      name: 'Search all projects for “Release calendar”',
      exact: true,
    }),
  ).toBeVisible();
  await input.press('Enter');
  const all = page.getByRole('dialog', {
    name: 'All projects · Conversations and results',
    exact: true,
  });
  await expect(all.getByRole('heading', { name: 'Release calendar', exact: true })).toBeVisible();
  await expect(all.getByRole('status')).toHaveText('Metadata · 1 match');
  await expect(
    all.getByRole('switch', { name: 'Include private messages and results' }),
  ).not.toBeChecked();
  expect(corral.errors).toEqual([]);
});

test('list filtering is named separately from private text search', async ({ page, corral }) => {
  await corral.open('/projects/default');
  // The sidebar's search field finds sessions by title and purpose in the palette; the search of
  // message and result text is its own entry at the end of the list.
  const { palette, input } = await openSessionSearch(page);
  await input.fill('no-match-for-this-filter');
  const textSearch = palette.getByRole('option', {
    name: 'Search all projects for “no-match-for-this-filter”',
    exact: true,
  });
  await expect(palette.getByRole('option')).toHaveCount(1);
  await expect(textSearch).toBeVisible();
  await textSearch.click();
  const dialog = page.getByRole('dialog', {
    name: 'All projects · Conversations and results',
    exact: true,
  });
  await expect(dialog.getByRole('textbox', { name: 'Search text' })).toHaveValue(
    'no-match-for-this-filter',
  );
  await expect(
    dialog.getByRole('switch', { name: 'Include private messages and results' }),
  ).not.toBeChecked();
  await expect(
    dialog.getByRole('switch', { name: 'Include archived', exact: true }),
  ).not.toBeChecked();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  // #92: one entry point. Enter in the same field opens the full search with what was typed.
  const again = await openSessionSearch(page);
  await again.input.fill('no-match-for-this-filter');
  await again.input.press('Enter');
  await expect(dialog.getByRole('textbox', { name: 'Search text' })).toHaveValue(
    'no-match-for-this-filter',
  );
  await page.keyboard.press('Escape');
});

test('keyboard users can skip to the project or conversation without changing the address', async ({
  page,
  corral,
}) => {
  await corral.open('/projects/default');
  const main = page.getByRole('main');
  const skip = page.getByRole('link', { name: 'Skip to main content' });
  await expect(main).toHaveCount(1);
  await expect(
    main.getByRole('heading', { name: 'What would you like to work on?', level: 3 }),
  ).toBeVisible();
  const goToMain = async () => {
    const address = page.url();
    await expect(skip).toHaveCount(1);
    for (let step = 0; step < 60; step++) {
      if (await skip.evaluate((link) => document.activeElement === link)) break;
      await page.keyboard.press(
        (await page.evaluate(() => document.activeElement === document.body)) ? 'Tab' : 'Shift+Tab',
      );
    }
    await expect(skip).toBeFocused();
    await expect(skip).toBeInViewport();
    await page.keyboard.press('Enter');
    await expect(main).toBeFocused();
    expect(page.url()).toBe(address);
    await page.keyboard.press('Tab');
    await expect(main.locator(':focus')).toHaveCount(1);
  };
  await goToMain();
  await page.getByRole('button', { name: 'New conversation', exact: true }).click();
  const input = main.getByRole('textbox', { name: 'Request', exact: true });
  await expect(input).toBeFocused();
  await expect(main).toHaveCount(1);
  await goToMain();
  await input.fill('Line one');
  await input.press('Shift+Enter');
  await expect(input).toHaveValue('Line one\n');
  expect(corral.server.coordinator.listRuns()).toHaveLength(0);
  expect(corral.errors).toEqual([]);
});

test('browsing skills preserves the first request draft', async ({ page, corral }) => {
  await corral.open('/projects/default');
  const field = page.getByRole('textbox', { name: 'First request', exact: true });
  await field.fill('Keep my project draft.');
  await openLibrary(page, 'Skills');
  await openProject(page, 'My project');
  await expect(field).toHaveValue('Keep my project draft.');
  expect(corral.server.coordinator.listRuns()).toHaveLength(0);
});

for (const locale of ['en', 'ko'] as const) {
  test(`connection and search stay on the first row at narrow widths in ${locale}`, async ({
    page,
    corral,
  }) => {
    await page.addInitScript((lang) => localStorage.setItem('corral:locale', lang), locale);
    await corral.open('/projects/default');
    await page
      .getByRole('button', { name: locale === 'ko' ? '새 대화' : 'New conversation', exact: true })
      .click();
    await expect(page).toHaveURL(/\/sessions\/session_/);
    const bar = page.getByRole('banner');
    const mark = bar.getByTestId('sidebar-connection');
    const search = bar.getByRole('button', {
      name: locale === 'ko' ? '명령과 전체 탐색' : 'Commands and global search',
      exact: true,
    });
    for (const [width, font] of [
      [390, 100],
      [320, 100],
      [320, 200],
      [390, 200],
    ] as const) {
      await page.setViewportSize({ width, height: 844 });
      await page.evaluate((size) => {
        document.documentElement.style.fontSize = `${size}%`;
      }, font);
      await expect(mark).toHaveText(locale === 'ko' ? '시뮬레이션' : 'Simulated');
      await expect(mark).toBeInViewport({ ratio: 1 });
      await expect(search).toBeInViewport({ ratio: 1 });
      await expect
        .poll(() =>
          bar.evaluate((header) => {
            const mark = header
              .querySelector('[data-testid="sidebar-connection"]')
              ?.getBoundingClientRect();
            const search = header.querySelector('.app-topbar-search')?.getBoundingClientRect();
            const trigger = header.querySelector('.app-sidebar-trigger')?.getBoundingClientRect();
            const current = header.querySelector('[data-crumb="current"] [data-crumb-label]');
            const path = header.querySelector('nav')?.getBoundingClientRect();
            return (
              mark &&
              search &&
              trigger &&
              current &&
              current.clientWidth >= Number.parseFloat(getComputedStyle(current).fontSize) &&
              path &&
              (path.right <= mark.left || path.top >= mark.bottom) &&
              mark.right <= search.left &&
              mark.top >= trigger.top &&
              mark.bottom <= trigger.bottom &&
              Math.abs(search.top - trigger.top) <= 1 &&
              header.scrollWidth <= header.clientWidth
            );
          }),
        )
        .toBe(true);
    }
    expect(corral.errors).toEqual([]);
  });
}
