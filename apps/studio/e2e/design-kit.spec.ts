import { expect, type Locator, test } from '@playwright/test';
import {
  newConversation,
  newConversationFromShortcut,
  openSettings,
  requestBox,
} from './workbench.ts';

function edges(control: Locator) {
  return control.evaluate((element) => {
    const style = getComputedStyle(element);
    return ['border-block-end', 'border-inline-start', 'outline'].flatMap((edge) => {
      const line = style.getPropertyValue(`${edge}-style`);
      const width = Number.parseFloat(style.getPropertyValue(`${edge}-width`));
      return line !== 'none' && width > 0 ? [[line, width]] : [];
    });
  });
}

test('forced colors distinguish selection, the request surface and keyboard focus', async ({
  page,
}) => {
  await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
  await page.goto('/projects/default');
  const first = page.getByTestId('project-request').getByRole('textbox');
  const card = page.locator('[data-slot="composer-card"]');
  const attach = page.getByRole('button', { name: 'Add to request', exact: true });
  const selected = page.getByRole('tab', { selected: true });
  await expect(first).toBeVisible({ timeout: 20_000 });
  expect(await edges(selected)).not.toEqual(
    await edges(page.getByRole('tab', { selected: false }).first()),
  );
  const checkFocus = async (box: Locator) => {
    await box.click();
    const focused = await edges(card);
    await page.keyboard.press('Tab');
    await expect(attach).toBeFocused();
    const idle = await edges(card);
    expect(idle).not.toHaveLength(0);
    expect(focused).not.toEqual(idle);
    expect(await edges(attach)).not.toHaveLength(0);
    const tip = page.getByRole('tooltip', { name: 'Add to request' });
    await expect(tip).toBeVisible();
    expect(await edges(tip)).not.toHaveLength(0);
    const input = await box.boundingBox();
    const hint = await tip.boundingBox();
    if (!input || !hint) throw new Error('The request and its attachment hint must be visible.');
    expect(
      hint.y >= input.y + input.height ||
        hint.y + hint.height <= input.y ||
        hint.x >= input.x + input.width ||
        hint.x + hint.width <= input.x,
      'Attachment help must leave the request text visible',
    ).toBe(true);
    await page.keyboard.press('Escape');
    await expect(tip).toBeHidden();
  };
  await checkFocus(first);
  await newConversation(page);
  await checkFocus(requestBox(page));
  expect(await edges(page.locator('[data-slot="model-picker-trigger"]'))).not.toHaveLength(0);
  expect(await edges(page.getByRole('button', { name: 'Send', exact: true }))).not.toHaveLength(0);
  expect(await edges(page.locator('[data-session-row] [aria-current="page"]'))).not.toHaveLength(0);
});

test('a switch follows reduced motion without reopening settings', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/projects/default');
  const dialog = await openSettings(page);
  const toggle = dialog.getByRole('switch', { name: 'In-app notifications', exact: true });
  await toggle.focus();
  const previous = await toggle.getAttribute('aria-checked');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const probe = await toggle.evaluateHandle((track) => {
    const thumb = track.firstElementChild;
    if (!(track instanceof HTMLElement) || !thumb) throw new Error('Missing switch thumb.');
    const offset = () =>
      Math.round(thumb.getBoundingClientRect().left - track.getBoundingClientRect().left);
    const seen = new Set([offset()]);
    let frame = 0;
    const sample = () => {
      seen.add(offset());
      frame = requestAnimationFrame(sample);
    };
    sample();
    return {
      finish: () => {
        cancelAnimationFrame(frame);
        return [...seen];
      },
    };
  });
  await page.keyboard.press('Space');
  await expect(toggle).toHaveAttribute('aria-checked', previous === 'true' ? 'false' : 'true');
  await expect(toggle).toBeFocused();
  const positions = await probe.evaluate(async ({ finish }) => {
    for (let frame = 0; frame < 12; frame++) await new Promise(requestAnimationFrame);
    return finish();
  });
  await probe.dispose();
  expect(positions).toHaveLength(2);
});

test('doubling the root text size scales request text and leading without clipping Send', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto('/projects/default');
  const first = page.getByTestId('project-request').getByRole('textbox');
  await expect(first).toBeVisible({ timeout: 20_000 });
  const type = (target: Locator) =>
    target.evaluate((element) => {
      const { fontSize, lineHeight } = getComputedStyle(element);
      return [fontSize, lineHeight].map(Number.parseFloat);
    });
  const body = page.locator('body');
  const bodySize = await type(body);
  const requestSize = await type(first);
  const draft = 'Check\n한글\nLine 3\nLine 4';
  await first.fill(draft);
  const remaining = (box: Locator) => box.evaluate((el) => el.scrollHeight - el.clientHeight);
  await expect.poll(() => remaining(first)).toBeLessThanOrEqual(1);
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  await expect.poll(() => type(body)).toEqual(bodySize.map((size) => size * 2));
  await expect.poll(() => remaining(first)).toBeLessThanOrEqual(1);
  await expect(first).toHaveValue(draft);
  const checkRequest = async (box: Locator) => {
    expect(await type(box)).toEqual(requestSize.map((size) => size * 2));
    for (const width of [320, 640]) {
      await page.setViewportSize({ width, height: 844 });
      await box.fill('Check 한글');
      const send = page.getByRole('button', { name: 'Send', exact: true });
      await send.scrollIntoViewIfNeeded();
      await expect(send).toBeInViewport({ ratio: 1 });
      await expect(box).toBeInViewport({ ratio: 1 });
      if (box === first) {
        const card = page.getByTestId('project-request');
        const offset = await card.evaluate((node) => {
          const rect = node.getBoundingClientRect();
          return Math.abs(rect.left - (innerWidth - rect.right));
        });
        expect(offset).toBeLessThanOrEqual(1);
      }
      expect(await remaining(box)).toBeLessThanOrEqual(1);
      await send.click({ trial: true });
      await expect(box).toHaveValue('Check 한글');
    }
  };
  await checkRequest(first);
  await newConversation(page);
  await checkRequest(requestBox(page));
});

test('sidebar links keep their own space as the root text size changes', async ({ page }) => {
  await page.goto('/projects/default');
  await newConversation(page);
  await requestBox(page).fill('A draft in the first conversation');
  await newConversationFromShortcut(page);
  const links = page.locator('[data-session-row] a[href^="/sessions/"]');
  await expect(links).toHaveCount(2);
  const normal = await links.first().evaluate((link) => link.getBoundingClientRect().height);
  for (const scale of [2, 1]) {
    await page.evaluate((factor) => {
      document.documentElement.style.fontSize = `${factor * 100}%`;
    }, scale);
    await expect
      .poll(() =>
        links.evaluateAll(([first, second], height) => {
          if (!first || !second) return false;
          const row = first.getBoundingClientRect();
          const next = second.getBoundingClientRect();
          return Math.abs(row.height - height) < 1 && Math.abs(next.top - row.bottom) < 1;
        }, normal * scale),
      )
      .toBe(true);
  }
});

test('the kit themes preserve project creation and explicit theme choice', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.addInitScript(() => {
    if (!localStorage.getItem('corral:workbench:v1'))
      localStorage.setItem('corral:workbench:v1', JSON.stringify({ version: 1, theme: 'light' }));
  });
  await page.goto('/projects');
  await page.getByRole('button', { name: 'New project', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toBeVisible();
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(250, 250, 250)');
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Design kit');
  await page.getByRole('button', { name: 'Create project', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Design kit', exact: true })).toBeVisible();
  await page.evaluate(() => {
    localStorage.setItem('corral:workbench:v1', JSON.stringify({ version: 1, theme: 'dark' }));
  });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.reload();
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(23, 23, 23)');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(page.locator('[data-slot="dialog-backdrop"]').first()).toHaveCSS(
    'background-color',
    /^(rgba\(0, 0, 0, 0\.8\)|oklab\(0 0 0 \/ 0\.8\))$/,
  );
});

test('the bundled Inter variable font renders the kit weights from the studio origin', async ({
  page,
}) => {
  const fontRequests: string[] = [];
  page.on('request', (request) => {
    if (request.resourceType() === 'font') fontRequests.push(request.url());
  });
  await page.goto('/projects');
  await page.getByRole('button', { name: 'New project', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toBeVisible();
  const faces = await page.evaluate(async () => {
    const loaded = await document.fonts.load('550 14px Inter');
    return loaded.map((face) => ({ family: face.family, status: face.status }));
  });
  expect(faces.length).toBeGreaterThan(0);
  expect(faces.every((face) => face.family.replaceAll('"', '') === 'Inter')).toBe(true);
  expect(faces.every((face) => face.status === 'loaded')).toBe(true);
  expect(await page.evaluate(() => document.fonts.check('550 14px Inter'))).toBe(true);
  const origin = new URL(page.url()).origin;
  expect(fontRequests.length).toBeGreaterThan(0);
  expect(fontRequests.every((url) => new URL(url).origin === origin)).toBe(true);
});

test('Hangul takes the kit weights from a bundled variable face after Inter', async ({ page }) => {
  const fontRequests: string[] = [];
  page.on('request', (request) => {
    if (request.resourceType() === 'font') fontRequests.push(request.url());
  });
  await page.goto('/projects');
  await expect(page.getByRole('button', { name: 'New project', exact: true })).toBeVisible();
  const stack = await page.evaluate(() =>
    getComputedStyle(document.body)
      .fontFamily.split(',')
      .map((family) => family.trim().replaceAll('"', '')),
  );
  expect(stack.slice(0, 2)).toEqual(['Inter', 'Pretendard Variable']);
  const faces = await page.evaluate(() =>
    [...document.fonts]
      .filter((face) => face.family.replaceAll('"', '') === 'Pretendard Variable')
      .map((face) => ({ weight: face.weight, unicodeRange: face.unicodeRange })),
  );
  expect(faces).toHaveLength(1);
  const [face] = faces as [(typeof faces)[number]];
  const [lightest = Number.NaN, heaviest = lightest] = face.weight.split(' ').map(Number);
  expect(lightest).toBeLessThanOrEqual(400);
  expect(heaviest).toBeGreaterThanOrEqual(700);
  const ranges = face.unicodeRange.split(',').map((range) => {
    const [from = '', to = from] = range.trim().replace(/^U\+/i, '').split('-');
    return [Number.parseInt(from, 16), Number.parseInt(to, 16)] as const;
  });
  const covers = (from: number, to: number) =>
    ranges.some(([start, end]) => start <= from && to <= end);
  // Hangul syllables, Jamo and compatibility Jamo; Latin, digits and punctuation stay with Inter.
  expect(covers(0xac00, 0xd7a3)).toBe(true);
  expect(covers(0x1100, 0x11ff)).toBe(true);
  expect(covers(0x3131, 0x318e)).toBe(true);
  for (const character of 'Aa0,.·…') {
    const code = character.codePointAt(0) as number;
    expect(covers(code, code), character).toBe(false);
  }
  const hangul = await page.evaluate(async () => {
    const loaded = await document.fonts.load('550 14px "Pretendard Variable"', '판정');
    return loaded.map((loadedFace) => loadedFace.status);
  });
  expect(hangul).toEqual(['loaded']);
  const origin = new URL(page.url()).origin;
  expect(fontRequests.some((url) => /pretendard/i.test(url))).toBe(true);
  expect(fontRequests.every((url) => new URL(url).origin === origin)).toBe(true);
});

test('a row of box-drawing characters is as wide and as tall as a row of letters in the monospace family', async ({
  page,
}) => {
  await page.goto('/projects');
  await expect(page.getByRole('button', { name: 'New project', exact: true })).toBeVisible();
  const rows = await page.evaluate(async () => {
    const bundled = [...document.fonts].filter((face) =>
      /JetBrains Mono|Geist Mono/.test(face.family),
    );
    await Promise.all(bundled.map((face) => face.load()));
    const measure = (text: string) => {
      const row = document.createElement('div');
      row.className = 'font-mono';
      row.style.cssText = 'position:absolute;white-space:pre;line-height:normal';
      row.textContent = text;
      document.body.append(row);
      const { width, height } = row.getBoundingClientRect();
      row.remove();
      return { width, height };
    };
    return {
      letters: measure('abcdefgh'),
      box: measure('\u2502\u2500\u253c\u2588\u251c\u2514\u2500\u2502'),
      mixed: measure('\u2502 ab \u2502 c'),
    };
  });
  expect(rows.letters.width).toBeGreaterThan(0);
  expect(rows.box).toEqual(rows.letters);
  expect(rows.mixed).toEqual(rows.letters);
});

test('code and paths take the bundled monospace face from the studio origin, with its ligatures off', async ({
  page,
}) => {
  const fontRequests: string[] = [];
  page.on('request', (request) => {
    if (request.resourceType() === 'font') fontRequests.push(request.url());
  });
  await page.goto('/projects');
  await expect(page.getByRole('button', { name: 'New project', exact: true })).toBeVisible();
  const mono = await page.evaluate(async () => {
    const code = document.createElement('code');
    const classed = document.createElement('span');
    classed.className = 'font-mono';
    const typeset = document.createElement('div');
    typeset.className = 'typeset';
    const typesetCode = document.createElement('code');
    typeset.append(typesetCode);
    code.textContent = classed.textContent = typesetCode.textContent = 'a != b -> c';
    document.body.append(code, classed, typeset);
    const loaded = await document.fonts.load('14px "JetBrains Mono"', 'a != b -> c');
    const drawn = (element: Element) => {
      const style = getComputedStyle(element);
      return {
        family: style.fontFamily.split(',')[0]?.trim().replaceAll('"', ''),
        features: style.fontFeatureSettings,
      };
    };
    const result = {
      faces: loaded.map((face) => ({ family: face.family, status: face.status })),
      drawn: [drawn(code), drawn(classed), drawn(typesetCode)],
      token: getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim(),
    };
    code.remove();
    classed.remove();
    typeset.remove();
    return result;
  });
  expect(mono.faces.length).toBeGreaterThan(0);
  expect(mono.faces.every((face) => face.family.replaceAll('"', '') === 'JetBrains Mono')).toBe(
    true,
  );
  expect(mono.faces.every((face) => face.status === 'loaded')).toBe(true);
  for (const { family, features } of mono.drawn) {
    expect(family).toBe('JetBrains Mono');
    expect(features).toContain('"liga" 0');
    expect(features).toContain('"calt" 0');
  }
  expect(mono.token.startsWith('"JetBrains Mono"')).toBe(true);
  const origin = new URL(page.url()).origin;
  expect(fontRequests.some((url) => /jetbrains-mono/i.test(url))).toBe(true);
  expect(fontRequests.every((url) => new URL(url).origin === origin)).toBe(true);
});

test('narrow forms retain names, keyboard focus and reduced motion', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });
  await page.goto('/projects');
  await page.getByRole('button', { name: 'New project', exact: true }).click();
  const name = page.getByRole('textbox', { name: 'Name', exact: true });
  await expect(name).toBeVisible();
  await name.focus();
  await page.keyboard.type('Keyboard project');
  const create = page.getByRole('button', { name: 'Create project', exact: true });
  for (let step = 0; step < 8; step++) {
    await page.keyboard.press('Tab');
    if (await create.evaluate((element) => element === document.activeElement)) break;
  }
  await expect(create).toBeFocused();
  const focus = await create.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      visible: style.outlineStyle !== 'none' || style.boxShadow !== 'none',
      duration: Math.max(...style.transitionDuration.split(',').map(Number.parseFloat)),
    };
  });
  expect(focus.visible).toBe(true);
  expect(focus.duration).toBeLessThanOrEqual(0.00001);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Keyboard project', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
});

test('described select choices stay separated and readable without losing a draft', async ({
  page,
}, testInfo) => {
  await page.goto('/');
  await newConversation(page);
  await requestBox(page).fill('Keep this draft');
  const picker = page.getByRole('combobox', {
    name: 'Permissions in this conversation',
    exact: true,
  });
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await picker.click();
    const options = page.getByRole('option');
    await expect(options).toHaveCount(6);
    await expect(page.getByRole('option', { name: /^Accept edits & checks/ })).toBeVisible();
    await expect
      .poll(() =>
        options.evaluateAll((rows) =>
          rows.every((row, index) => {
            const box = row.getBoundingClientRect();
            const previous = rows[index - 1]?.getBoundingClientRect();
            return (
              (!previous || box.top > previous.bottom + 1) &&
              box.left >= 0 &&
              box.right <= window.innerWidth &&
              Array.from(row.querySelectorAll('span')).every((span) => {
                if (!span.textContent?.trim()) return true;
                const content = span.getBoundingClientRect();
                return content.top >= box.top - 1 && content.bottom <= box.bottom + 1;
              })
            );
          }),
        ),
      )
      .toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`described-select-${width}.png`) });
    await page.keyboard.press('Escape');
    await expect(picker).toBeFocused();
  }
  await picker.press('Enter');
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(picker).toHaveText('Ask');
  await expect(picker).toHaveAttribute('aria-expanded', 'false');
  await expect(requestBox(page)).toHaveValue('Keep this draft');
});

test('expanding a participant keeps the meeting form anchored and its submit action reachable', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await page.getByRole('button', { name: 'New meeting', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Create a meeting' });
  const details = dialog.getByRole('button', { name: 'Participant 1 nicknames and role' });
  const before = await details.evaluate((element) => element.getBoundingClientRect().y);
  await details.click();
  await expect(details).toHaveAttribute('aria-expanded', 'true');
  await expect(
    dialog.getByRole('textbox', { name: 'Participant 1 nicknames (optional)' }),
  ).toBeVisible();
  const after = await details.evaluate((element) => element.getBoundingClientRect().y);
  expect(Math.abs(after - before)).toBeLessThanOrEqual(1);
  await page.setViewportSize({ width: 390, height: 520 });
  const create = dialog.getByRole('button', { name: 'Create meeting', exact: true });
  await expect(create).toBeInViewport({ ratio: 1 });
  await create.click({ trial: true });
});

test('the skip link reaches both meeting views without changing the route', async ({ page }) => {
  await page.goto('/projects/default');
  await page.getByRole('button', { name: 'New meeting', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Create a meeting' });
  await dialog.getByLabel('Meeting name', { exact: true }).fill('Keyboard meeting');
  await dialog.getByRole('button', { name: 'Create meeting', exact: true }).click();
  const main = page.getByRole('main');
  const skip = page.getByRole('link', { name: 'Skip to main content' });
  for (const view of ['chat', 'board']) {
    if (view === 'board')
      await page
        .locator('[data-meeting-views]')
        .getByRole('button', { name: 'Whiteboard' })
        .click();
    await expect(page.locator(`[data-meeting-stage="${view}"]`)).toBeVisible();
    const address = page.url();
    await skip.press('Enter');
    await expect(main).toHaveCount(1);
    await expect(main).toBeFocused();
    expect(page.url()).toBe(address);
    await page.keyboard.press('Tab');
    await expect(main.locator(':focus')).toBeVisible();
  }
});
