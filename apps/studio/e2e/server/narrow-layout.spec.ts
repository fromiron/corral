import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RestCorralRepository, WorkspacesApi } from '@corral/client';
import type { Locator, Page } from '@playwright/test';
import {
  dockToggle,
  maximizePanel,
  newConversation,
  openDock,
  openReviewFile,
  panelToggle,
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
          fileBindings: [{ nodeId: 'readme', path: 'README.md', line: 35 }],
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
    const diagramFile = expanded.getByRole('button', { name: 'README.md:35', exact: true });
    await diagramFile.press('Enter');
    const file = page.getByRole('dialog', { name: 'README.md:35', exact: true });
    await expect(file.getByText('Line 35: layout marker 35', { exact: true })).toBeInViewport();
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
    await guide.getByRole('button', { name: 'README.md:35', exact: true }).click();
    const pinned = page.getByRole('dialog', { name: 'README.md:35', exact: true });
    await expect(pinned.getByText('Line 35: layout marker 35', { exact: true })).toBeInViewport();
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
  await page.getByRole('combobox', { name: 'Search mode', exact: true }).click();
  await page.getByRole('option', { name: 'Contents', exact: true }).click();
  for (const line of [7, 9]) {
    await showTree(page);
    const query = page.getByRole('combobox', { name: 'Find text in files', exact: true });
    await query.fill(`layout marker ${line}`);
    await query.press('Enter');
    await page.getByRole('option', { name: `Open README.md:${line}`, exact: true }).click();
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
