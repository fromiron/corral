import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { RestCorralRepository, WorkspacesApi } from '@corral/client';
import type { Locator, Page } from '@playwright/test';
import {
  bottomDock,
  dockToggle,
  maximizePanel,
  newConversation,
  openDock,
  openPanelTab,
  openReviewFile,
  panelTabNamed,
  panelToggle,
  requestBox,
  restorePanel,
  showTree,
} from '../workbench.ts';
import { expect, type Harness, test } from './harness.ts';

async function reachable(target: Locator) {
  await target.scrollIntoViewIfNeeded();
  await expect
    .poll(() =>
      target.evaluate((node) => {
        const box = node.getBoundingClientRect();
        const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return top !== null && (top === node || node.contains(top));
      }),
    )
    .toBe(true);
}

async function fixture(page: Page, corral: Harness) {
  await corral.open('/');
  const { csrfToken } = await (
    await page.request.get(`${corral.server.url}/api/v1/session`)
  ).json();
  const cookie = (await page.context().cookies())
    .map(({ name, value }) => `${name}=${value}`)
    .join('; ');
  const call: typeof fetch = (url, init = {}) => {
    const headers = new Headers(init.headers);
    headers.set('origin', corral.server.url);
    headers.set('cookie', cookie);
    headers.set('x-corral-csrf', csrfToken);
    return fetch(url, { ...init, headers });
  };
  const options = { baseUrl: corral.server.url, fetch: call };
  const repository = new RestCorralRepository(options);
  const workspaces = new WorkspacesApi(options);
  const original = join(corral.workspace, 'fixture');
  mkdirSync(original);
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', ...args],
      { cwd: original },
    );
  git('init', '-q');
  const text = `${Array.from(
    { length: 40 },
    (_, index) => `Line ${index + 1}: layout marker ${index + 1}`,
  ).join('\n')}\n`;
  writeFileSync(join(original, 'README.md'), text);
  writeFileSync(join(original, 'other.txt'), 'before\n');
  git('add', '.');
  git('commit', '-qm', 'Fixture');
  const binding = await workspaces.bind('default', original);
  const created = await repository.createSession({ projectId: 'default', title: 'Layout fixture' });
  assert(created.ok);
  const sessionId = created.session.sessionId;
  await workspaces.createWorktree(sessionId);
  const copy = join(`${corral.workspace}-worktrees`, binding.bindingId, sessionId);
  writeFileSync(join(copy, 'README.md'), text.replace('Line 1:', 'Changed line 1:'));
  writeFileSync(join(copy, 'other.txt'), 'after\n');
  return { sessionId, original, text, copy };
}

test.describe('visual review guide', () => {
  test.use({ live: true, codexLogin: true });

  test('generates from the Brief and fits the Korean read-only reader at 390px', async ({
    page,
    corral,
  }, testInfo) => {
    const { sessionId, copy, text } = await fixture(page, corral);
    const compared = text.replace('Line 1:', 'Changed line 1:');
    const readme = join(copy, 'README.md');
    const longPath = `review-${'very-long-file-name-'.repeat(6)}notes.txt`;
    writeFileSync(join(copy, longPath), 'Uncovered in the guide\n');
    corral.fake?.replyText(
      JSON.stringify({
        stops: [
          {
            title: 'Read the layout marker',
            rationale: 'Read the marker beside the changed line.',
            filePath: 'README.md',
            startLine: 35,
            endLine: 36,
          },
        ],
        diagram: {
          kind: 'diagram_diff',
          title: 'Layout changes',
          nodes: [{ nodeId: 'readme', label: 'Layout "A" < B', change: 'changed' }],
          edges: [],
          fileBindings: [{ nodeId: 'readme', path: 'README.md', line: 1 }],
        },
      }),
    );
    await page.goto(`${corral.server.url}/sessions/${sessionId}?panel=changes`);
    const guideRow = page.locator('[data-evidence="guide"] button[aria-expanded]').first();
    await expect(guideRow).toContainText('Not generated');
    await guideRow.press('Enter');
    const generate = page.getByRole('button', { name: 'Generate review guide', exact: true });
    await expect(generate).toBeVisible();
    expect(corral.fake?.seen.hostRequests).toHaveLength(0);
    await generate.press('Enter');
    const guide = page.getByTestId('brief-review-guide');
    await expect(guide.getByText('1 of 3 changed files covered', { exact: true })).toBeVisible();
    await expect(
      guide.getByRole('heading', { name: 'AI review guide', exact: true }),
    ).toBeFocused();
    const preview = guide.getByRole('img', { name: /Layout changes/ });
    await expect(preview).toBeVisible();
    await expect(preview.locator('text')).toContainText(/"A"\s*<\s*B/);
    const previewWidth = await preview.evaluate((img) => img.getBoundingClientRect().width);
    const enlarge = guide.getByRole('button', { name: 'Enlarge diagram' });
    await enlarge.press('Enter');
    const expanded = page.getByRole('dialog', { name: 'Change diagram', exact: true });
    const large = expanded.getByRole('img', { name: /Layout changes/ });
    await expect(large).toBeVisible();
    await expect
      .poll(() => large.evaluate((img) => img.getBoundingClientRect().width))
      .toBeGreaterThan(previewWidth);
    const diagramFile = expanded.getByRole('button', { name: 'README.md:1', exact: true });
    await diagramFile.press('Enter');
    const file = page.getByRole('dialog', { name: 'README.md:1', exact: true });
    await expect(
      file.getByText('Changed line 1: layout marker 1', { exact: true }),
    ).toBeInViewport();
    await page.keyboard.press('Escape');
    await expect(file).toBeHidden();
    await expect(diagramFile).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(expanded).toBeHidden();
    await expect(enlarge).toBeFocused();
    const nav = page.getByTestId('review-guide-nav');
    const toggle = nav.getByRole('button', { name: /^Review guide/ });
    if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
    const stop = nav.getByRole('button', { name: /Read the layout marker.*README.md:35–36/ });
    await stop.click();
    await expect(stop).toHaveAttribute('aria-current', 'step');
    await expect(nav.getByText('Read the marker beside the changed line.')).toBeVisible();
    const readerUrl = `${corral.server.url}/review/${sessionId}`;
    await page.goto(readerUrl);
    await expect(guide.getByRole('button', { name: 'README.md:35–36', exact: true })).toBeVisible();
    writeFileSync(readme, `Worktree-only line\n${compared}`);
    await guide.getByRole('button', { name: 'README.md:35–36', exact: true }).click();
    const excerpt = page.getByRole('dialog', { name: 'README.md:35–36', exact: true });
    await expect(excerpt.getByText('Line 35: layout marker 35', { exact: true })).toBeInViewport();
    await expect(excerpt.getByText('Worktree-only line', { exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(excerpt).toBeHidden();
    await expect(guide.getByRole('button', { name: 'README.md:35–36', exact: true })).toBeFocused();
    writeFileSync(readme, compared);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => localStorage.setItem('corral:locale', 'ko'));
    await page.goto(readerUrl);
    await expect(guide.getByText('변경 파일 3개 중 1개 다룸', { exact: true })).toBeVisible();
    await expect(guide.getByRole('img', { name: /Layout changes/ })).toBeVisible();
    await expect(guide.locator('[data-provenance="agent_summary"]:visible')).toHaveCount(1);
    await expect(
      guide.getByRole('button', {
        name: /AI로 가이드 만들기|한국어로 만들기|다시 만들기|지금까지 모두 읽음/,
      }),
    ).toHaveCount(0);
    writeFileSync(readme, `Reader worktree-only line\n${compared}`);
    await guide.getByRole('button', { name: 'README.md:1', exact: true }).click();
    const pinned = page.getByRole('dialog', { name: 'README.md:1', exact: true });
    await expect(
      pinned.getByText('Changed line 1: layout marker 1', { exact: true }),
    ).toBeInViewport();
    await expect(pinned.getByText('Reader worktree-only line', { exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(pinned).toBeHidden();
    await guide.getByText('미포함 파일', { exact: true }).press('Enter');
    const uncovered = guide.getByRole('link', { name: longPath, exact: true });
    await expect(uncovered).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    expect(await uncovered.evaluate((link) => link.scrollWidth)).toBeLessThanOrEqual(390);
    await guide.screenshot({ path: testInfo.outputPath('review-guide-390.png') });
    await uncovered.press('Enter');
    await expect(page).toHaveURL(new RegExp(`[?&]file=${longPath}`));
    await expect(page.getByTestId('file-diff')).toContainText('Uncovered in the guide');
    expect(corral.fake?.seen.hostRequests).toHaveLength(1);
    expect(corral.errors).toEqual([]);
  });

  test('marks the visible brief read and follows just the new changes in Korean', async ({
    page,
    corral,
  }, testInfo) => {
    const { sessionId, copy } = await fixture(page, corral);
    await page.evaluate(() => localStorage.setItem('corral:locale', 'ko'));
    await page.setViewportSize({ width: 390, height: 844 });
    const url = `${corral.server.url}/sessions/${sessionId}?panel=changes`;
    await page.goto(url);
    const panel = page
      .getByRole('banner')
      .getByRole('button', { name: '패널 여닫기', exact: true });
    await panel.click();
    const guide = page.getByRole('region', { name: 'AI 리뷰 가이드' });
    const guideRow = page.locator('[data-evidence="guide"] button[aria-expanded]').first();
    await guideRow.click();
    const mark = guide.getByRole('button', { name: '지금까지 모두 읽음' });
    await expect(mark).toBeEnabled();
    await mark.press('Enter');
    await expect(guide.getByRole('status')).toContainText('이 버전까지 모두 읽음');
    await expect(guide.getByRole('heading', { name: 'AI 리뷰 가이드', exact: true })).toBeFocused();
    writeFileSync(join(copy, 'other.txt'), 'follow-up\n');
    await page.reload();
    await panel.click();
    await guideRow.click();
    const recent = guide.getByRole('button', { name: '읽음 기록 이후 (1)' });
    await expect(recent).toBeVisible();
    await recent.press('Enter');
    await expect(recent).toHaveAttribute('aria-pressed', 'true');
    expect(corral.fake?.seen.hostRequests).toHaveLength(0);
    corral.fake?.replyText(
      JSON.stringify({
        summary: '후속 변경에서 안내 문구를 수정했습니다.',
        highlights: ['안내 파일의 첫 줄을 수정했습니다.'],
        reviewPoints: ['바뀐 문구가 용도에 맞는지 확인하세요.'],
        stops: [
          {
            title: '안내 문구 확인',
            rationale: '수정한 첫 줄을 읽습니다.',
            filePath: 'other.txt',
            startLine: 1,
            endLine: 1,
          },
        ],
      }),
    );
    await guide.getByRole('button', { name: 'AI로 가이드 만들기' }).press('Enter');
    await expect(guide.getByText('후속 변경에서 안내 문구를 수정했습니다.')).toBeVisible();
    await expect(guide.getByText('변경 파일 1개 중 1개 다룸')).toBeVisible();
    await expect(guide.getByRole('button', { name: '전체 변경 (2)' })).toBeVisible();
    await expect(guide.getByRole('button', { name: 'other.txt:1', exact: true })).toBeVisible();
    await expect(guide.getByRole('button', { name: '지금까지 모두 읽음' })).toBeEnabled();
    await expect(guide).toBeInViewport();
    await page.screenshot({ path: testInfo.outputPath('guide-summary-ko.png') });
    await reachable(mark);
    await page.screenshot({ path: testInfo.outputPath('guide-delta-ko.png') });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await page.reload();
    await panel.click();
    await guideRow.click();
    await expect(recent).toHaveAttribute('aria-pressed', 'false');
    await recent.press('Enter');
    await expect(guide.getByText('후속 변경에서 안내 문구를 수정했습니다.')).toBeVisible();
    expect(corral.fake?.seen.hostRequests).toHaveLength(1);
    expect(corral.errors).toEqual([]);
  });
});

for (const width of [390, 636, 967])
  test(`navigation drawer at ${width}px stays in the viewport and closes from its shortcut`, async ({
    page,
    corral,
  }, testInfo) => {
    await corral.open('/');
    await newConversation(page);
    await expect(page).toHaveURL(/\/sessions\/session_/);
    const sessionUrl = page.url();
    await page.setViewportSize({ width, height: 757 });
    for (const url of [`${corral.server.url}/projects/default`, sessionUrl]) {
      await page.goto(url);
      const trigger = page
        .getByRole('banner')
        .getByRole('button', { name: 'Show the sidebar', exact: true });
      await trigger.click();
      const drawer = page.getByRole('dialog', { name: 'Navigation', exact: true });
      await expect(drawer).toBeVisible();
      await expect
        .poll(async () => {
          const box = await drawer.boundingBox();
          return (
            box &&
            box.x >= 0 &&
            box.y >= 0 &&
            box.x + box.width <= width &&
            box.y + box.height <= 758
          );
        })
        .toBe(true);
      await reachable(drawer.getByRole('button', { name: 'Settings', exact: true }));
      await page.keyboard.press('Escape');
      await expect(drawer).toBeHidden();
      await expect(trigger).toBeFocused();
      await page.keyboard.press('Control+b');
      await expect(drawer).toBeVisible();
      await page.keyboard.press('Control+b');
      await expect(drawer).toBeHidden();
      await page.reload();
      await trigger.click();
      await reachable(drawer.getByRole('button', { name: 'Settings', exact: true }));
      await page.screenshot({
        path: testInfo.outputPath(
          `drawer-${width}-${url === sessionUrl ? 'session' : 'project'}.png`,
        ),
      });
      await page.keyboard.press('Escape');
    }
  });

test('review file choices and expanded original preview remain reachable at narrow widths', async ({
  page,
  corral,
}, testInfo) => {
  const { sessionId, original, text } = await fixture(page, corral);
  await page.setViewportSize({ width: 636, height: 757 });
  await page.goto(`${corral.server.url}/sessions/${sessionId}/review`);
  // Following a direct Review link opens its drawer, even without room beside chat.
  await expect(panelToggle(page)).toHaveAttribute('aria-pressed', 'true');
  const readme = await openReviewFile(page, /^README\.md$/);
  await expect(readme.getByTestId('file-diff')).toBeVisible();
  const other = await openReviewFile(page, /^other\.txt$/);
  await expect(other.getByTestId('file-diff')).toBeVisible();
  // Both stay open under their own rows; the one chosen last is the one a part is applied from.
  await expect(readme.getByTestId('file-diff')).toBeVisible();
  await readme.locator('[data-review-file]').click();
  await readme.locator('[data-review-file]').click();
  await page.getByRole('button', { name: 'More ways to apply', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Apply or revert a part', exact: true }).click();
  const parts = page.getByRole('region', { name: 'Apply or revert a part', exact: true });
  await parts
    .getByRole('checkbox', { name: /^Lines? \d/ })
    .first()
    .check();
  await parts.getByRole('button', { name: 'Preview applying to the folder', exact: true }).click();
  const apply = parts.getByRole('button', { name: 'Approve and apply to the folder', exact: true });
  for (const width of [967, 1179, 636, 1600]) {
    await page.setViewportSize({ width, height: 757 });
    // The panel stands beside the conversation from 967 up. At 636 it has no room and withdraws;
    // its toggle shows it again as a drawer, which is beside again at 1600.
    if (width === 636) {
      await expect(panelToggle(page)).toHaveAttribute('aria-pressed', 'false');
      await panelToggle(page).click();
    }
    await expect(panelToggle(page)).toHaveAttribute('aria-pressed', 'true');
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await reachable(apply);
      await reachable(readme.locator('[data-review-file]'));
      await page.screenshot({ path: testInfo.outputPath(`review-${width}-${colorScheme}.png`) });
    }
  }
  expect(readFileSync(join(original, 'README.md'), 'utf8')).toBe(text);
});

async function openContents(page: Page) {
  await page.getByRole('combobox', { name: 'Search mode', exact: true }).click();
  await page.getByRole('option', { name: 'Contents', exact: true }).click();
  return page.getByRole('combobox', { name: 'Find text in files', exact: true });
}

const batchFiles = { 'batch-other.md': 80, 'batch.md': 80 };

async function searchFiles(page: Page, corral: Harness, files: Record<string, number | string>) {
  const { sessionId, copy } = await fixture(page, corral);
  for (const [file, content] of Object.entries(files)) {
    const path = join(copy, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, typeof content === 'number' ? 'batch marker\n'.repeat(content) : content);
  }
  await page.goto(`${corral.server.url}/sessions/${sessionId}`);
  await openPanelTab(page, 'Files');
  const query = await openContents(page);
  await query.fill('batch marker');
  const list = page.getByRole('listbox', { name: 'Contents' });
  const active = list.getByRole('option', { selected: true });
  await expect(active).toBeVisible();
  return { query, list, active };
}

async function tabToMatch(page: Page, match: Locator) {
  // From the search field, past Match case and Replace all.
  for (let i = 0; i < 3; i++) await page.keyboard.press('Tab');
  await expect(match).toBeFocused();
}

test('keyboard content matches stay above the open bottom dock', async ({
  page,
  corral,
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const { query, list, active } = await searchFiles(page, corral, {
    'alpha.txt': 5,
    'beta.txt': 20,
  });
  await openDock(page);
  await query.focus();
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowDown');
  await expect(active).toHaveAccessibleName('Open beta.txt:1:1');
  await page.screenshot({ path: testInfo.outputPath('search-above-dock.png') });
  const dock = await bottomDock(page).boundingBox();
  assert(dock);
  for (const element of [active, list]) {
    await expect(element).toBeInViewport({ ratio: 0.99 });
    expect(
      await element.evaluate((node) => node.getBoundingClientRect().bottom),
    ).toBeLessThanOrEqual(dock.y);
  }
  await page.keyboard.press('Enter');
  await expect(panelTabNamed(page, 'beta.txt')).toHaveAttribute('aria-selected', 'true');
  expect(corral.errors).toEqual([]);
});

test('expanding Replace all with many matches keeps controls visible above the bottom dock', async ({
  page,
  corral,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await searchFiles(page, corral, batchFiles);
  await openDock(page);
  const summary = page.getByText('Replace all', { exact: true });
  await summary.click();
  const details = summary.locator('..');
  const replacement = details.getByRole('textbox', { name: 'Replace with' });
  const review = details.getByRole('button', { name: 'Review replacement' });
  await expect(replacement).toBeVisible();
  await expect(review).toBeVisible();
  const dock = await bottomDock(page).boundingBox();
  const detailsBox = await details.boundingBox();
  const inputBox = await replacement.boundingBox();
  const buttonBox = await review.boundingBox();
  assert(dock && detailsBox && inputBox && buttonBox);
  expect(detailsBox.height).toBeGreaterThanOrEqual(150);
  expect(inputBox.height).toBeGreaterThanOrEqual(24);
  expect(buttonBox.height).toBeGreaterThanOrEqual(24);
  expect(buttonBox.y + buttonBox.height).toBeLessThanOrEqual(dock.y);
  await expect(replacement).toBeInViewport({ ratio: 0.99 });
  await expect(review).toBeInViewport({ ratio: 0.99 });
  expect(corral.errors).toEqual([]);
});

test('collapsing Replace all and closing the dock keep the selected last match', async ({
  page,
  corral,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const { active, query } = await searchFiles(page, corral, {
    'a.txt': 24,
    'b.txt': 1,
  });
  await openDock(page);
  const summary = page.getByText('Replace all', { exact: true });
  await summary.click();
  await query.focus();
  await page.keyboard.press('ArrowUp');
  await expect(active).toHaveAccessibleName('Open b.txt:1:1');
  await summary.click();
  await expect(active).toHaveAccessibleName('Open b.txt:1:1');
  await page.getByRole('button', { name: 'Bottom dock', exact: true }).click();
  await expect(bottomDock(page)).toBeHidden();
  await expect(active).toHaveAccessibleName('Open b.txt:1:1');
  await query.focus();
  await page.keyboard.press('Enter');
  await expect(panelTabNamed(page, 'b.txt')).toHaveAttribute('aria-selected', 'true');
  expect(corral.errors).toEqual([]);
});

test('Replace all above the dock keeps wrapped and partially scrolled matches visible', async ({
  page,
  corral,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const { active, list, query } = await searchFiles(page, corral, {
    'a.txt': 1,
    'b.txt': 24,
  });
  await openDock(page);
  const summary = page.getByText('Replace all', { exact: true });
  await summary.click();
  await query.focus();
  await page.keyboard.press('ArrowUp');
  await expect(active).toHaveAccessibleName('Open b.txt:24:1');
  const dock = await bottomDock(page).boundingBox();
  assert(dock);
  await expect(active).toBeInViewport({ ratio: 0.99 });
  expect(await active.evaluate((node) => node.getBoundingClientRect().bottom)).toBeLessThanOrEqual(
    dock.y,
  );
  await page.setViewportSize({ width: 1280, height: 800 });
  await list.evaluate((node) => {
    node.scrollTop = 0;
  });
  await expect(active).toHaveAccessibleName('Open a.txt:1:1');
  await list.hover();
  await page.mouse.wheel(0, 15);
  await page.mouse.wheel(0, 15);
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  await query.focus();
  await page.keyboard.press('Enter');
  await expect(panelTabNamed(page, 'b.txt')).toHaveAttribute('aria-selected', 'true');
  expect(corral.errors).toEqual([]);
});

test('PageDown and End after visible arrow movement keep selection and focus on visible results', async ({
  page,
  corral,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const { active, list, query } = await searchFiles(page, corral, {
    'a.txt': 1,
    'b.txt': 159,
  });
  await openDock(page);
  await query.focus();
  await tabToMatch(page, list.getByRole('option', { name: 'Open a.txt:1:1' }));
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowUp');
  await expect(active).toHaveAccessibleName('Open a.txt:1:1');
  await page.keyboard.press('PageDown');
  await expect(active).toContainText('b.txt:');
  await expect(active).toBeInViewport({ ratio: 0.99 });
  await expect(active).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(panelTabNamed(page, 'b.txt')).toHaveAttribute('aria-selected', 'true');
  await showTree(page);
  await query.focus();
  await tabToMatch(page, active);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('End');
  await expect(active).toBeInViewport({ ratio: 0.99 });
  await expect(active).toBeFocused();
  expect(corral.errors).toEqual([]);
});

test('scrolling the outer search panel updates selection to visible results', async ({
  page,
  corral,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const { active, query } = await searchFiles(page, corral, {
    'a.txt': 24,
    'b.txt': 1,
  });
  await openDock(page);
  await query.focus();
  await page.keyboard.press('ArrowUp');
  await expect(active).toHaveAccessibleName('Open b.txt:1:1');
  const summary = page.getByText('Replace all', { exact: true });
  await summary.click();
  const replacement = page.getByRole('textbox', { name: 'Replace with' });
  await expect(replacement).toBeVisible();
  await query.focus();
  await replacement.hover();
  await page.mouse.wheel(0, 120);
  await expect(active).toContainText('a.txt:');
  await expect(active).toBeInViewport({ ratio: 0.8 });
  await page.keyboard.press('Enter');
  await expect(panelTabNamed(page, 'a.txt')).toHaveAttribute('aria-selected', 'true');
  expect(corral.errors).toEqual([]);
});

test('a focused content match follows the selection after a short scroll', async ({
  page,
  corral,
}) => {
  await page.setViewportSize({ width: 670, height: 860 });
  const { query, list, active } = await searchFiles(page, corral, {
    'alpha.txt': 1,
    'beta.txt': 20,
  });
  const first = list.getByRole('option', { name: 'Open alpha.txt:1:1' });
  await tabToMatch(page, first);
  await list.hover();
  await page.mouse.wheel(0, 157);
  await expect(active).toHaveAccessibleName('Open beta.txt:4:1');
  await expect(active).toBeInViewport({ ratio: 0.99 });
  const id = await active.getAttribute('id');
  assert(id);
  await expect(query).toHaveAttribute('aria-activedescendant', id);
  await expect(active).toBeFocused();
  await expect(list.locator('[role="option"][tabindex="0"]')).toHaveCount(1);
  await page.keyboard.press('Enter');
  await expect(panelTabNamed(page, 'beta.txt')).toHaveAttribute('aria-selected', 'true');
  expect(corral.errors).toEqual([]);
});

test('Space opens the selected match after arrow navigation moves focus past mounted rows', async ({
  page,
  corral,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' });
  await page.setViewportSize({ width: 670, height: 860 });
  const { active } = await searchFiles(page, corral, batchFiles);
  await tabToMatch(page, active);
  await page.keyboard.press('ArrowUp');
  await expect(active).toHaveAccessibleName('Open batch.md:80:1');
  await expect(active).toBeFocused();
  await page.keyboard.press('Space');
  await expect(panelTabNamed(page, 'batch.md')).toHaveAttribute('aria-selected', 'true');
  expect(corral.errors).toEqual([]);
});

for (const from of ['input', 'option']) {
  test(`Enter immediately after wrapping from the ${from} opens the last content match`, async ({
    page,
    corral,
  }) => {
    await page.setViewportSize({ width: 670, height: 860 });
    const { active, query } = await searchFiles(page, corral, batchFiles);
    await expect(active).toHaveAccessibleName('Open batch-other.md:1:1');
    if (from === 'option') await tabToMatch(page, active);
    else await expect(query).toBeFocused();
    await Promise.all([page.keyboard.press('ArrowUp'), page.keyboard.press('Enter')]);
    await expect(panelTabNamed(page, 'batch.md')).toHaveAttribute('aria-selected', 'true');
    await expect(panelTabNamed(page, 'batch-other.md')).toHaveCount(0);
    expect(corral.errors).toEqual([]);
  });
}

test('a delayed content match cannot replace the file opened after it', async ({
  page,
  corral,
}) => {
  const { list } = await searchFiles(page, corral, { 'alpha.txt': 1, 'beta.txt': 1 });
  const delay = Promise.withResolvers<void>();
  const held = Promise.withResolvers<void>();
  const url = '**/worktree/document?path=alpha.txt';
  await page.route(
    url,
    async (route) => {
      const response = await route.fetch();
      held.resolve();
      await delay.promise;
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  const first = page.waitForResponse(url);
  const second = panelTabNamed(page, 'beta.txt');
  try {
    await list.getByRole('option', { name: 'Open alpha.txt:1:1' }).click();
    await held.promise;
    await list.getByRole('option', { name: 'Open beta.txt:1:1' }).click();
    await expect(second).toHaveAttribute('aria-selected', 'true');
  } finally {
    delay.resolve();
  }
  await (await first).finished();
  await expect(page.getByTestId('dock-document-panel').locator('.monaco-editor')).toBeVisible();
  await expect(second).toHaveAttribute('aria-selected', 'true');
  await expect(panelTabNamed(page, 'alpha.txt')).toHaveCount(0);
  expect(corral.errors).toEqual([]);
});

test('content matches preserve filenames after a long shared directory', async ({
  page,
  corral,
}) => {
  await page.setViewportSize({ width: 670, height: 860 });
  await page.emulateMedia({ forcedColors: 'active' });
  const directory = 'shared-'.repeat(18);
  const names = ['alpha.txt', 'beta.txt', '한글.txt', 'ملف.txt'];
  const files = Object.fromEntries(names.map((name) => [`${directory}/${name}`, 1]));
  const { list } = await searchFiles(page, corral, files);
  for (const name of names) {
    const location = `${directory}/${name}:1:1`;
    const result = list.getByRole('option', { name: `Open ${location}`, exact: true });
    await expect(result).toHaveAttribute('title', location);
    const filename = result.getByText(name, { exact: true });
    await expect(filename).toBeInViewport({ ratio: 0.99 });
    expect(await filename.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  }
  expect(corral.errors).toEqual([]);
});

test('scrolling content matches across files keeps Enter on the visible selection', async ({
  page,
  corral,
}) => {
  await page.setViewportSize({ width: 670, height: 860 });
  const { list, query, active } = await searchFiles(page, corral, {
    ...batchFiles,
    'sample.txt': 'same column test same\n',
  });
  await expect(active).toHaveAccessibleName(/^Open batch-other\.md:1\b/);
  await list.hover();
  await page.mouse.wheel(0, 5900);
  await expect(list.getByRole('option', { name: /batch-other/ })).toHaveCount(0);
  await expect(active).toBeInViewport({ ratio: 0.99 });
  await expect(active).toContainText('batch.md:');
  const id = await active.getAttribute('id');
  assert(id);
  await expect(query).toHaveAttribute('aria-activedescendant', id);
  await expect(query).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(panelTabNamed(page, 'batch.md')).toHaveAttribute('aria-selected', 'true');
  await showTree(page);
  await query.fill('same');
  for (const column of [1, 18])
    await expect(
      list.getByRole('option', { name: `Open sample.txt:1:${column}`, exact: true }),
    ).toBeInViewport();
  expect(corral.errors).toEqual([]);
});

test('the scrolled file tree has a visible Tab stop for arrow keys and Enter', async ({
  page,
  corral,
}) => {
  const { sessionId, original } = await fixture(page, corral);
  for (let i = 1; i <= 150; i++) writeFileSync(join(original, `item-${i}.txt`), 'item\n');
  await page.setViewportSize({ width: 670, height: 860 });
  await page.goto(`${corral.server.url}/sessions/${sessionId}`);
  await openPanelTab(page, 'Files');
  await page.getByRole('combobox', { name: 'File source' }).click();
  await page.getByRole('option', { name: 'Project source folder' }).click();
  const filter = page.getByRole('textbox', { name: 'Filter files' });
  const tree = page.getByRole('tree', { name: 'Folder tree' });
  const stop = tree.locator('[role="treeitem"][tabindex="0"]');
  await filter.fill('item-');
  await expect(stop).toHaveAccessibleName('item-1.txt');
  await filter.press('Tab');
  await expect(stop).toBeFocused();
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowUp');
  await expect(stop).toBeFocused();
  await tree.hover();
  await page.mouse.wheel(0, 125);
  await expect(stop).toHaveAccessibleName('item-5.txt');
  await expect(stop).toBeInViewport({ ratio: 0.99 });
  await expect(stop).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(filter).toBeFocused();
  await page.mouse.wheel(0, 125);
  await expect(filter).toBeFocused();
  await filter.press('Tab');
  await expect(stop).toBeFocused();
  const scrolled = await stop.innerText();
  expect(scrolled).not.toBe('item-1.txt');
  expect(scrolled).not.toBe('item-5.txt');
  await page.keyboard.press('Enter');
  await expect(panelTabNamed(page, `${scrolled}, project source folder`)).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await showTree(page);
  await filter.press('Tab');
  await expect(stop).toBeFocused();
  for (const distance of [2650, 5000]) {
    const previous = await stop.innerText();
    await tree.hover();
    await page.mouse.wheel(0, distance);
    await expect(tree.getByRole('treeitem', { name: previous, exact: true })).toHaveCount(0);
    await expect(stop).toBeInViewport({ ratio: 0.99 });
    await expect(stop).toBeFocused();
    await filter.press('Tab');
    await expect(stop).toBeFocused();
    const position = Number(await stop.getAttribute('aria-posinset'));
    await page.keyboard.press('ArrowDown');
    await expect(stop).toHaveAccessibleName(`item-${position + 1}.txt`);
    await expect(stop).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(filter).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(stop).toBeFocused();
  }
  const file = await stop.innerText();
  await page.keyboard.press('Enter');
  await expect(panelTabNamed(page, `${file}, project source folder`)).toHaveAttribute(
    'aria-selected',
    'true',
  );
  expect(corral.errors).toEqual([]);
});

test('inline content results allow region navigation and search consumes only the first Escape', async ({
  page,
  corral,
}) => {
  const { sessionId } = await fixture(page, corral);
  await page.goto(`${corral.server.url}/sessions/${sessionId}?panel=files`);
  const query = await openContents(page);
  for (const text of ['no such marker', 'layout marker']) {
    await query.fill(text);
    if (text === 'no such marker') {
      await expect(page.getByText('No matches.', { exact: true })).toBeVisible();
      await expect(query).toHaveAttribute('aria-expanded', 'false');
      await expect(page.getByRole('listbox', { name: 'Contents' })).toHaveCount(0);
    } else await expect(page.getByRole('option', { selected: true })).toBeVisible();
    await requestBox(page).press('F6');
    await expect(panelTabNamed(page, 'Files')).toBeFocused();
    await page.keyboard.press('Shift+F6');
    await expect(requestBox(page)).toBeFocused();
  }
  await page.getByRole('combobox', { name: 'Search mode' }).click();
  const popup = page.getByRole('option', { name: 'Name', exact: true });
  await expect(popup).toBeVisible();
  await page.keyboard.press('F6');
  await expect(popup).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(popup).toBeHidden();
  await page.setViewportSize({ width: 670, height: 860 });
  await expect(panelToggle(page)).toHaveAttribute('aria-pressed', 'false');
  await panelToggle(page).click();
  await query.fill('layout marker');
  await query.press('Escape');
  await expect(query).toBeFocused();
  await expect(query).toHaveValue('');
  await expect(panelToggle(page)).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await expect(panelToggle(page)).toHaveAttribute('aria-pressed', 'false');
  expect(corral.errors).toEqual([]);
});

test('same-path document close buttons identify the worktree and project source folder', async ({
  page,
  corral,
}) => {
  const { sessionId } = await fixture(page, corral);
  await page.goto(`${corral.server.url}/sessions/${sessionId}?panel=files`);
  const readme = page.getByRole('treeitem', { name: 'README.md', exact: true });
  await readme.click();
  await expect(panelTabNamed(page, 'README.md')).toHaveAttribute('aria-selected', 'true');
  await showTree(page);
  await page.getByRole('combobox', { name: 'File source' }).click();
  await page.getByRole('option', { name: 'Project source folder' }).click();
  await readme.click();
  const source = panelTabNamed(page, 'README.md, project source folder');
  await expect(source).toHaveAttribute('aria-selected', 'true');
  await expect(
    page.getByRole('button', { name: 'Close README.md, worktree', exact: true }),
  ).toHaveCount(1);
  await page
    .getByRole('button', { name: 'Close README.md, project source folder', exact: true })
    .click();
  await expect(source).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Close README.md', exact: true })).toHaveCount(1);
  expect(corral.errors).toEqual([]);
});

test('same-named source tabs identify the parent path before selecting or closing', async ({
  page,
  corral,
}) => {
  const { sessionId, original } = await fixture(page, corral);
  const folders = ['client/prod', 'client/staging', 'server/prod', 'server/staging'];
  for (const folder of folders) {
    mkdirSync(join(original, folder), { recursive: true });
    writeFileSync(join(original, folder, 'index.ts'), `// ${folder}\n`);
  }
  await page.setViewportSize({ width: 1400, height: 800 });
  await page.goto(`${corral.server.url}/sessions/${sessionId}?panel=files`);
  await maximizePanel(page);
  await page.getByRole('combobox', { name: 'File source' }).click();
  await page.getByRole('option', { name: 'Project source folder' }).click();
  await page.getByRole('textbox', { name: 'Filter files' }).fill('index.ts');
  for (const folder of folders) {
    const path = `${folder}/index.ts`;
    await page
      .getByRole('treeitem')
      .and(page.getByTitle(path, { exact: true }))
      .click();
    await expect(page).toHaveURL((url) => url.searchParams.get('file') === path);
  }
  for (const folder of folders) {
    const label = `index.ts — ${folder}`;
    const tab = panelTabNamed(page, `${label}, project source folder`);
    await expect(tab.locator('[data-slot="tabs-closable-label"]')).toHaveText(label);
    await expect(page.getByRole('button', { name: `Close ${label}`, exact: true })).toHaveCount(1);
  }
  await restorePanel(page);
  await panelTabNamed(page, 'index.ts — client/prod, project source folder').hover();
  await expect(page.getByRole('tooltip')).toHaveText('index.ts — client/prod');
  expect(corral.errors).toEqual([]);
});

test('line navigation reveals the selection above the bottom dock', async ({
  page,
  corral,
}, testInfo) => {
  const { sessionId } = await fixture(page, corral);
  await page.setViewportSize({ width: 1179, height: 757 });
  await page.goto(`${corral.server.url}/sessions/${sessionId}?panel=files`);
  // The editor and the bottom dock under it need room: with the sidebar hidden the panel has room
  // beside the conversation, and maximized it takes the work area, wide enough for the tree
  // column beside the document.
  await page.getByRole('button', { name: 'Hide the sidebar', exact: true }).click();
  await maximizePanel(page);
  await page.getByRole('treeitem', { name: 'README.md', exact: true }).click();
  const editorPanel = page.getByTestId('dock-document-panel');
  await expect(editorPanel.locator('.monaco-editor')).toBeVisible();
  // The bottom dock under the conversation and the panel: the editor's lines must clear it.
  await openDock(page);
  const expectLine = async (line: number) => {
    const selected = editorPanel.locator('.view-line').filter({ hasText: `Line ${line}:` });
    await expect
      .poll(() =>
        selected.evaluate((node) => {
          const box = node.getBoundingClientRect();
          const top = document.elementFromPoint(box.left + 40, box.top + box.height / 2);
          return Boolean(top && (top === node || node.contains(top)));
        }),
      )
      .toBe(true);
  };
  await showTree(page);
  const query = await openContents(page);
  for (const line of [7, 9]) {
    await showTree(page);
    await query.fill(`layout marker ${line}`);
    await query.press('Enter');
    await page.getByRole('option', { name: `Open README.md:${line}:9`, exact: true }).click();
    await expectLine(line);
  }
  // Go to lines lives in the document's more menu and opens a small range popover.
  const goTo = page.getByRole('dialog', { name: 'Go to lines', exact: true });
  const openGoTo = async () => {
    await editorPanel
      .getByRole('button', { name: 'More actions for README.md', exact: true })
      .click();
    await page.getByRole('menuitem', { name: 'Go to lines…', exact: true }).click();
    await expect(goTo).toBeVisible();
  };
  const goToLine = async (line: number) => {
    await openGoTo();
    await goTo.getByRole('spinbutton', { name: 'From line', exact: true }).fill(String(line));
    await goTo.getByRole('spinbutton', { name: 'To line', exact: true }).fill(String(line));
    await goTo.getByRole('button', { name: 'Go to lines', exact: true }).click();
    await expect(goTo).toBeHidden();
  };
  for (const line of [7, 9, 35, 2]) {
    await goToLine(line);
    await expectLine(line);
    await openGoTo();
    await expect(goTo.getByRole('spinbutton', { name: 'From line', exact: true })).toHaveValue(
      String(line),
    );
    await page.keyboard.press('Escape');
    await expect(goTo).toBeHidden();
  }
  await page.screenshot({ path: testInfo.outputPath('editor-with-bottom-dock.png') });
  await dockToggle(page).click();
  await expect(dockToggle(page)).toHaveAttribute('aria-pressed', 'false');
  await goToLine(9);
  await expectLine(9);
});

test('filename search keeps the entered filename readable at 636px', async ({
  page,
  corral,
}, testInfo) => {
  const { sessionId } = await fixture(page, corral);
  await page.setViewportSize({ width: 636, height: 757 });
  await page.goto(`${corral.server.url}/sessions/${sessionId}?panel=files`);
  await panelToggle(page).click();
  const field = page.getByRole('textbox', { name: 'Filter files', exact: true });
  await field.fill('README.md');
  await expect(page.getByRole('treeitem', { name: 'README.md', exact: true })).toBeVisible();
  await expect(page.getByRole('treeitem', { name: 'other.txt', exact: true })).toHaveCount(0);
  await expect.poll(() => field.evaluate((input) => input.scrollLeft)).toBe(0);
  await testInfo.attach('filename-field-size', {
    body: JSON.stringify(await field.boundingBox()),
    contentType: 'application/json',
  });
  await page.screenshot({ path: testInfo.outputPath('filename-search-636.png') });
});
