import type { Locator, Page } from '@playwright/test';
import {
  closePanel,
  disableQueueAutoStart,
  globalSearchButton,
  openActivity,
  openPanelTab,
  panelContent,
  panelToggle,
  requestBox,
  runGoing,
  sendPlaceStop,
  stopConfirmation,
} from '../workbench.ts';
import { expect, type Harness, test } from './harness.ts';

// A held run keeps its controls in the composer's activity bar, never in the top bar, and its
// saved requests in the queue; all stay reachable on a phone-width screen and from the keyboard.

/** On top at its centre, and drawn: no ancestor fades it out. */
async function shown(target: Locator) {
  return target.evaluate((node) => {
    const box = node.getBoundingClientRect();
    if (!box.width || !box.height) return false;
    for (let el: Element | null = node; el; el = el.parentElement)
      if (Number(getComputedStyle(el).opacity) < 0.99) return false;
    const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return top !== null && (top === node || node.contains(top));
  });
}

/** Starts a run that holds; its request names the conversation. */
async function holdRun(page: Page, corral: Harness, request = 'Read the notes and wait') {
  await corral.open('/');
  await page
    .getByRole('main')
    .getByRole('button', { name: 'New conversation', exact: true })
    .click();
  await requestBox(page).fill(request);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(() => corral.server.coordinator.listRuns()[0]?.status).toBe('running');
}

test.describe('a held run', () => {
  let reply = Promise.resolve();
  let release = () => {};
  test.use({ agentReply: { reply: () => 'Done', beforeReply: () => reply } });
  test.beforeEach(() => {
    reply = new Promise<void>((resolve) => {
      release = resolve;
    });
  });
  test.afterEach(() => release());

  test('keeps the top bar inside a 390px screen with one reachable Stop', async ({
    page,
    corral,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await holdRun(page, corral);
    await expect(runGoing(page)).toBeVisible();
    // The top bar has no run state or run control.
    const top = page.getByRole('banner');
    await expect(top.getByRole('button', { name: /Pause|Stop/ })).toHaveCount(0);
    await openActivity(page);
    // A single Stop in the composer remains available even with activity details open.
    const stop = sendPlaceStop(page);
    await expect(stop).toHaveCount(1);
    if (process.env.CORRAL_SCREENSHOT_DIR)
      await page.screenshot({ path: `${process.env.CORRAL_SCREENSHOT_DIR}/topbar-390.png` });
    await expect.poll(() => shown(stop)).toBe(true);
    const overflow = await page.evaluate(() => {
      const bar = document.querySelector<HTMLElement>('.app-topbar');
      const parts = [...(bar?.querySelectorAll<HTMLElement>('button, a, [role="status"]') ?? [])]
        .filter((node) => node.getClientRects().length)
        .map((node) => node.getBoundingClientRect())
        .filter((box) => box.left < -1 || box.right > window.innerWidth + 1);
      return {
        page: document.documentElement.scrollWidth - window.innerWidth,
        bar: bar ? bar.scrollWidth - bar.clientWidth : 0,
        outside: parts.length,
      };
    });
    expect(overflow).toEqual({ page: 0, bar: 0, outside: 0 });
    await stop.click();
    await expect(stopConfirmation(page)).toHaveCount(0);
    await expect
      .poll(() => corral.server.coordinator.listRuns()[0]?.status)
      .toMatch(/^(cancelling|cancelled)$/);
    expect(corral.errors).toEqual([]);
  });

  test('gives way in order as the bar narrows and keeps the session name and Search', async ({
    page,
    corral,
  }) => {
    const tiers = ['full', 'short-path', 'project-icon', 'two-rows'];
    await page.setViewportSize({ width: 1600, height: 800 });
    // The bar holds the path, the session's tools and Search: a name long enough to shorten is
    // what makes it give way before the narrowest widths.
    await holdRun(
      page,
      corral,
      'Read the release notes of every package in this project, then wait for my answer',
    );
    const bar = page.getByRole('banner');
    const name = bar.getByRole('heading', { level: 2 });
    const search = globalSearchButton(page);
    // The panel's toggle never folds into the bar's menu (features/session-panel.md 화면 틀).
    const toggle = panelToggle(page);
    const tier = async () => tiers.indexOf((await bar.getAttribute('data-topbar-tier')) ?? '');
    await expect(bar).toHaveAttribute('data-topbar-tier', 'full');
    await openActivity(page);
    const title = (await name.innerText()).trim();
    // The bar is fitted to its own width: beside the sidebar from 1024, full width below.
    const seen: { bar: number; tier: number }[] = [];
    for (const width of [1440, 1280, 1100, 1024, 900, 700, 520, 390]) {
      await page.setViewportSize({ width, height: 800 });
      // The bar settles on a tier that fits: nothing leaves it or the page.
      await expect
        .poll(() =>
          page.evaluate(() => {
            const node = document.querySelector<HTMLElement>('.app-topbar');
            return node
              ? Math.max(
                  node.scrollWidth - node.clientWidth,
                  document.documentElement.scrollWidth - window.innerWidth,
                )
              : -1;
          }),
        )
        .toBe(0);
      seen.push({ bar: (await bar.boundingBox())?.width ?? 0, tier: await tier() });
      await expect(name, `${width}px`).toBeVisible();
      await expect(name, `${width}px`).toContainText(title.slice(0, 8));
      expect((await name.boundingBox())?.width ?? 0, `${width}px`).toBeGreaterThan(80);
      await expect.poll(() => shown(search), { message: `${width}px` }).toBe(true);
      await expect.poll(() => shown(toggle), { message: `${width}px` }).toBe(true);
      await expect.poll(() => shown(sendPlaceStop(page)), { message: `${width}px` }).toBe(true);
      await expect(bar.getByRole('button', { name: /Pause|Stop/ })).toHaveCount(0);
    }
    // A narrower bar never brings back what a wider one had already given up.
    const byWidth = [...seen].sort((a, b) => b.bar - a.bar).map((entry) => entry.tier);
    expect(byWidth).toEqual([...byWidth].sort((a, b) => a - b));
    expect(new Set(byWidth).size).toBeGreaterThanOrEqual(3);
    // With no room beside the conversation, the toggle still opens the panel: the run's tab
    // comes as a drawer, and closing it gives the conversation back.
    await page.setViewportSize({ width: 520, height: 800 });
    await openPanelTab(page, 'Trace');
    await expect(panelContent(page, 'Trace')).toBeVisible();
    await closePanel(page);
    await expect(requestBox(page)).toBeVisible();
    // Room given back returns what was folded.
    await page.setViewportSize({ width: 1600, height: 800 });
    await expect(bar).toHaveAttribute('data-topbar-tier', 'full');
    await expect(toggle).toBeVisible();
    // The toggle's name shows in its tooltip on hover and on keyboard focus (workbench.md: "주요
    // 아이콘의 이름은 호버와 키보드 포커스 모두에서 툴팁으로 확인할 수 있다").
    const named = page.getByRole('tooltip', { name: 'Show or hide the panel' });
    await toggle.hover();
    await expect(named).toBeVisible();
    await page.mouse.move(700, 700);
    await page.keyboard.press('Tab');
    await toggle.focus();
    await expect(named).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-describedby', /.+/);
    await page.keyboard.press('Escape');
    await expect(named).toBeHidden();
    expect(corral.errors).toEqual([]);
  });

  test('a collapsed attachment exposes its name and still opens the queue', async ({
    page,
    corral,
  }) => {
    await holdRun(page, corral);
    const box = requestBox(page);
    await expect(box).toHaveValue('');
    await box.fill('Check the notes');
    await page.getByRole('button', { name: 'Attachments', exact: true }).click();
    const file = page.waitForEvent('filechooser');
    await page.getByRole('menuitem', { name: 'Attach files', exact: true }).click();
    await (await file).setFiles({
      name: 'note.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('notes'),
    });
    await expect(page.getByRole('button', { name: 'Remove note.txt', exact: true })).toBeVisible();
    await box.press('Alt+Enter');
    const queue = page.getByRole('region', { name: 'Queued requests' });
    const tile = queue.getByRole('img', { name: 'note.txt', exact: true });
    await tile.hover({ timeout: 5000 });
    await expect(page.getByRole('tooltip')).toHaveText('note.txt');
    await tile.click();
    await expect(queue.getByRole('button', { name: /1 message queued/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(corral.errors).toEqual([]);
  });

  test('expands the queue from the keyboard and keeps every saved action reachable', async ({
    page,
    corral,
  }) => {
    await holdRun(page, corral);
    const box = requestBox(page);
    const texts = ['First saved', 'Second saved', 'Third saved', 'Fourth saved'] as const;

    const queue = page.getByRole('region', { name: 'Queued requests' });
    for (const [index, text] of texts.entries()) {
      await box.fill(text);
      await expect(page.getByRole('button', { name: 'Send as the next request' })).toBeVisible();
      await box.press('Alt+Enter');
      await expect(queue).toContainText(`${index + 1} message${index ? 's' : ''} queued`);
      await expect(queue).toContainText(texts[0]);
    }
    const summary = queue.getByRole('button', { name: /4 messages queued/ });
    await expect(summary).toHaveAttribute('aria-expanded', 'false');
    await expect(queue.getByText('Fourth saved')).toHaveCount(0);
    await summary.press('Enter');
    await expect(summary).toHaveAttribute('aria-expanded', 'true');
    const overview = page.getByRole('button', { name: 'Overview', exact: true });
    await overview.click();
    const popup = page.getByTestId('session-summary-popup');
    await expect(popup).toBeVisible();
    await expect(summary).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Escape');
    await expect(popup).toBeHidden();
    await expect(overview).toBeFocused();
    await expect(summary).toHaveAttribute('aria-expanded', 'true');
    // Left on, the server would start the first one when the run ends.
    await disableQueueAutoStart(page);
    const card = (text: string) => queue.getByText(text, { exact: true }).locator('..');
    // Once the run ends, Start now is offered on every card and joins the tab order.
    release();
    await expect.poll(() => corral.server.coordinator.listRuns()[0]?.status).toBe('succeeded');
    await expect(queue.getByRole('button', { name: 'Start now', exact: true })).toHaveCount(4);
    for (const start of await queue.getByRole('button', { name: 'Start now', exact: true }).all())
      await expect(start).toBeEnabled();
    await page.mouse.move(0, 0);
    await queue
      .getByRole('switch', { name: 'Start the next queued request when the run ends', exact: true })
      .focus();
    const seen = new Set<string>();
    let starts = 0;
    for (let step = 0; step < 16; step += 1) {
      await page.keyboard.press('Tab');
      const focused = page.locator(':focus');
      if (!(await queue.locator(':focus').count())) break;
      for (const text of texts) await expect.poll(() => shown(card(text))).toBe(true);
      await expect.poll(() => shown(focused)).toBe(true);
      const name = (await focused.getAttribute('aria-label')) ?? (await focused.innerText());
      if (name === 'Start now') starts += 1;
      seen.add(name);
    }
    for (const text of texts) {
      expect(seen).toContain(`Move queued request to draft: ${text}`);
      expect(seen).toContain(`Remove queued request: ${text}`);
    }
    expect([...seen].filter((name) => name === 'Start now')).toHaveLength(1);
    expect(starts).toBe(4);
    // Leaving the queue folds it again.
    await box.focus();
    await expect(summary).toHaveAttribute('aria-expanded', 'false');
    await expect(queue.getByText('Fourth saved')).toHaveCount(0);
    await summary.press('Space');
    await expect(queue.getByText('Fourth saved')).toBeVisible();
    await queue
      .getByRole('button', { name: 'Move queued request to draft: Fourth saved' })
      .press('Escape');
    await expect(summary).toBeFocused();
    await expect(summary).toHaveAttribute('aria-expanded', 'false');
    expect(corral.errors).toEqual([]);
  });
});
