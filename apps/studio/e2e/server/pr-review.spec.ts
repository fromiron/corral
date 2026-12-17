import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import researchTeam from '../../../../examples/research-team.corral.json' with { type: 'json' };
import { expect, type Harness, test } from './harness.ts';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

const pr = {
  number: 21,
  url: 'https://github.com/acme/widgets/pull/21',
  state: 'OPEN',
  isDraft: false,
  title: 'Review the files',
  headRefName: '',
  headRefOid: '',
  baseRefName: 'main',
  baseRefOid: '',
  headRepositoryOwner: { login: 'acme' },
  headRepository: { name: 'widgets' },
  updatedAt: '2026-11-25T00:00:00Z',
  statusCheckRollup: [],
  reviewDecision: '',
  mergeable: 'MERGEABLE',
  author: { login: 'dev' },
  labels: [],
  reviewRequests: [],
  latestReviews: [],
  additions: 100,
  deletions: 1,
  changedFiles: 101,
  body: 'Changed files',
};

test.use({
  providerOptions: {
    setup: () => ({
      gh: async (args) => {
        if (args[1] === 'user') return { code: 0, stdout: 'viewer' };
        if (args[1] === 'list' || args[1] === 'view')
          return { code: 0, stdout: JSON.stringify(args[1] === 'list' ? [pr] : pr) };
        return { code: 1, stdout: '' };
      },
    }),
  },
});

async function sourceSession(page: Page, corral: Harness, withReview = false) {
  const repo = join(corral.workspace, 'repo');
  git(corral.workspace, 'init', '-q', '-b', 'main', repo);
  git(repo, 'config', 'user.name', 'Tester');
  git(repo, 'config', 'user.email', 'tester@example.test');
  git(repo, 'config', 'commit.gpgsign', 'false');
  writeFileSync(join(repo, 'README.md'), 'Before revision\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'base');
  git(repo, 'remote', 'add', 'origin', 'https://github.com/acme/widgets.git');
  git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  git(repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  pr.baseRefOid = git(repo, 'rev-parse', 'HEAD');
  await corral.open();
  const url = corral.server.url;
  const { csrfToken } = await (await page.request.get(url + '/api/v1/session')).json();
  const send = async (path: string, method: string, data?: unknown) => {
    const response = await page.request.fetch(url + '/api/v1' + path, {
      method,
      headers: { origin: url, 'x-corral-csrf': csrfToken },
      data,
    });
    expect(response.ok(), path).toBeTruthy();
    return response.json();
  };
  await send('/projects/default/workspace', 'PUT', { path: repo });
  const team = withReview
    ? (await send('/corrals', 'POST', { definition: researchTeam })).record
    : null;
  const { session } = await send('/sessions', 'POST', {
    projectId: 'default',
    title: 'File review',
    corralId: team?.corralId,
  });
  const path = '/sessions/' + session.sessionId;
  const makeCopy = async () => {
    await send(path + '/worktree', 'POST');
    return git(repo, 'worktree', 'list', '--porcelain')
      .split('\n')
      .filter((l) => l.startsWith('worktree '))[1]!
      .slice(9);
  };
  return { url: url + path, path, makeCopy, send, team, sessionId: session.sessionId };
}

async function linkedReview(page: Page, corral: Harness) {
  const { url, path, makeCopy, send } = await sourceSession(page, corral);
  const copy = await makeCopy();
  writeFileSync(join(copy, 'README.md'), 'After revision\n');
  writeFileSync(join(copy, 'logo.png'), Buffer.from([137, 80, 78, 71, 0, 1]));
  for (let i = 2; i <= 100; i++)
    writeFileSync(
      join(copy, 'sample-' + String(i).padStart(3, '0') + '.md'),
      'Example ' + i + '\n',
    );
  git(copy, 'add', '.');
  git(copy, 'commit', '-qm', 'change');
  pr.headRefOid = git(copy, 'rev-parse', 'HEAD');
  pr.headRefName = git(copy, 'symbolic-ref', '--short', 'HEAD');
  expect(await send(path + '/pull-request?remote=1', 'GET')).toMatchObject({ kind: 'open' });
  return url;
}

test('reviews complete text in a mixed PR and restores a saved second-page file', async ({
  page,
  corral,
}) => {
  const session = await linkedReview(page, corral);
  const code = session + '?panel=pr&repository=acme%2Fwidgets&pr=21&prView=code';
  await page.goto(code + '&prFile=README.md');
  const comment = page.getByRole('button', { name: 'Add comment', exact: true });
  await expect(comment.first()).toBeVisible();
  const diff = page.getByTestId('file-diff');
  await expect(diff.getByText('Before revision', { exact: true }).first()).toBeVisible();
  await expect(diff.getByText('After revision', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('Truncated · more_files')).toBeVisible();
  await page.getByRole('button', { name: 'logo.png', exact: true }).click();
  await expect(page.getByText(/^Truncated · binary\s*Binary file$/)).toBeVisible();
  await expect(comment).toHaveCount(0);
  await page.getByRole('button', { name: 'Load more', exact: true }).click();
  const last = page.getByRole('button', { name: 'sample-100.md', exact: true });
  await last.click();
  await expect(page).toHaveURL(/prFile=sample-100.md/);
  await expect(comment.first()).toBeVisible();
  await page.reload();
  await expect(last).toHaveAttribute('aria-pressed', 'true');
  await expect(last).toBeInViewport();
  await expect(diff.getByText('Example 100', { exact: true }).first()).toBeVisible();
  await expect(comment.first()).toBeVisible();
  await page.goto(code + '&prFile=removed.md');
  await expect(page.getByText('This path is not in the changed files.')).toBeVisible();
  await page.getByRole('button', { name: 'Back to changed files' }).click();
  await expect(page).not.toHaveURL(/prFile=/);
  await expect(last).toHaveAttribute('aria-pressed', 'false');
  expect(corral.errors).toEqual([]);
});

async function openDetails(page: Page) {
  const trigger = page.locator('[data-session-details-trigger]');
  await expect(trigger).toBeVisible();
  if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.press('Enter');
  const card = page.locator('[data-session-details]');
  await expect(card).toBeVisible();
  return card;
}

for (const width of [1440, 390]) {
  for (const reducedMotion of ['no-preference', 'reduce'] as const) {
    test(`keeps keyboard focus on the opened PR (${width}, ${reducedMotion})`, async ({
      page,
      corral,
    }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.emulateMedia({ reducedMotion });
      await page.goto(await linkedReview(page, corral));
      const card = await openDetails(page);
      const prButton = card.getByRole('button', { name: /#21/ });
      await expect(prButton).toBeVisible();
      await card.locator('[data-details-brief]').focus();
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      await expect(prButton).toBeFocused();
      await page.keyboard.press('Enter');
      const tab = page.getByRole('tab', { name: 'PR #21' });
      await expect(tab).toHaveAttribute('aria-selected', 'true');
      await expect(card).toBeHidden();
      await expect(tab).toBeFocused({ timeout: 2000 });
      await page.keyboard.press('Tab');
      await expect(page.locator('[data-slot="side-panel-side"] :focus')).toBeVisible();
      expect(corral.errors).toEqual([]);
    });
  }
}

test('waits for the linked PR before opening its brief', async ({ page, corral }) => {
  const session = await linkedReview(page, corral);
  const gate = Promise.withResolvers<void>();
  await page.route('**/pull-request?passive=1', async (route) => {
    await gate.promise;
    await route.continue();
  });
  await page.goto(session);
  const card = await openDetails(page);
  try {
    await card.locator('[data-details-brief]').click();
    await expect(card.getByText('Checking for a linked PR…')).toBeVisible({ timeout: 2000 });
    await expect(page).not.toHaveURL(/panel=/);
  } finally {
    gate.resolve();
  }
  await expect(page).toHaveURL(/panel=pr/);
  await expect(page).toHaveURL(/prView=brief/);
  await expect(page.getByRole('tab', { name: 'PR #21' })).toBeFocused();
  expect(corral.errors).toEqual([]);
});

test.describe('current workspace and next request', () => {
  test.use({ live: true, codexLogin: true });
  for (const locale of ['ko', 'en'] as const) {
    test(`distinguishes a linked folder from the worktree created on send (${locale})`, async ({
      page,
      corral,
    }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      const { url } = await sourceSession(page, corral);
      await page.evaluate((l) => localStorage.setItem('corral:locale', l), locale);
      await page.goto(url);
      const ko = locale === 'ko';
      const source = ko ? '원본 폴더 연결됨 · 워크트리 없음' : 'Source folder linked · No worktree';
      const worktree = ko ? '워크트리 있음' : 'Worktree created';
      const card = await openDetails(page);
      await expect(card).toContainText(source);
      await expect(card).not.toContainText(worktree);
      expect(await card.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBeTruthy();
      await page.keyboard.press('Escape');
      const choice = page.getByRole('combobox', {
        name: ko ? '다음 요청의 실행 위치' : 'Where the next request runs',
      });
      await expect(choice).toContainText(ko ? '워크트리' : 'Worktree');
      await choice.click();
      await page.getByRole('option', { name: ko ? /^원본 폴더/ : /^Source folder/ }).click();
      await expect(choice).toHaveAttribute('aria-expanded', 'false');
      await expect(choice).toContainText(ko ? '원본 폴더' : 'Source folder');
      await expect(await openDetails(page)).toContainText(source);
      await page.keyboard.press('Escape');
      await expect(page.locator('[data-session-details-trigger]')).toBeFocused();
      await choice.click();
      await page
        .getByRole('option', { name: ko ? /^워크트리/ : /^Worktree/ })
        .click({ timeout: 4000 });
      await expect(choice).toHaveAttribute('aria-expanded', 'false');
      corral.fake?.answerWith('Ready in worktree');
      const box = page.getByTestId('chat-composer').locator('textarea');
      await box.fill('Check the working copy.');
      await box.press('Enter');
      await expect(page.getByText('Ready in worktree', { exact: true }).first()).toBeVisible({
        timeout: 15000,
      });
      await expect(await openDetails(page)).toContainText(worktree);
      await expect(card).not.toContainText(source);
      expect(await card.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBeTruthy();
      expect(corral.errors).toEqual([]);
    });
  }
});

for (const locale of ['ko', 'en'] as const) {
  test(`keeps the agent verdict distinct from waiting, changes, approval and an older decision (${locale})`, async ({
    page,
    corral,
  }) => {
    const ko = locale === 'ko';
    const { url, path, sessionId, team, send, makeCopy } = await sourceSession(page, corral, true);
    const copy = await makeCopy();
    writeFileSync(join(copy, 'README.md'), 'Version under review\n');
    const { runId } = await send('/runs', 'POST', {
      schemaVersion: '0.1',
      commandId: 'start-review',
      corralId: team.corralId,
      definitionRevision: team.definitionRevision,
      sessionId,
      mode: 'mock',
    });
    const status = () =>
      corral.server.coordinator.listRuns().find((r) => r.runId === runId)?.status;
    await expect.poll(status, { timeout: 15000 }).toBe('awaiting_user');
    expect(await send(path + '/proof-brief', 'GET')).toMatchObject({ latestVerdict: 'pass' });
    await page.evaluate((l) => localStorage.setItem('corral:locale', l), locale);
    await page.goto(url);
    const card = await openDetails(page);
    const passed = ko ? '에이전트 검토: 통과' : 'Agent review: Passed';
    const approved = ko ? '사용자 결정: 승인됨' : 'Your decision: Approved';
    const wait = ko ? '사용자 응답 대기 중' : 'Waiting for your response';
    await expect(card).toContainText(passed);
    await expect(card).toContainText(wait);
    await expect(card).not.toContainText(ko ? '승인됨' : 'Approved');
    await page.keyboard.press('Escape');
    await page
      .getByRole('button', { name: ko ? '반려하고 멈춤' : 'Reject and stop', exact: true })
      .click({ timeout: 5000 });
    await expect.poll(status).toBe('cancelled');
    await page.goto(url + '?panel=changes&brief=true');
    const bar = page.getByTestId('review-decision').filter({ visible: true });
    await bar
      .getByRole('button', { name: ko ? '수정 필요로 표시' : 'Mark as needing changes' })
      .click({ timeout: 8000 });
    await expect(bar.getByTestId('decision')).toHaveText(ko ? '수정 요청' : 'Changes requested');
    await expect(await openDetails(page)).toContainText(
      ko ? '사용자 결정: 수정 요청' : 'Your decision: Changes requested',
    );
    await expect(card).toContainText(passed);
    await expect(card).not.toContainText(approved);
    await expect(card).not.toContainText(wait);
    await page.keyboard.press('Escape');
    await bar.getByRole('button', { name: ko ? '이 변경 승인' : 'Approve these changes' }).click();
    await expect(bar.getByTestId('decision')).toHaveText(ko ? '승인' : 'Approved');
    await expect(await openDetails(page)).toContainText(approved);
    await expect(card).toContainText(passed);
    await page.keyboard.press('Escape');
    writeFileSync(join(copy, 'README.md'), 'Newer version\n');
    await page.reload();
    await expect(bar.getByTestId('decision')).toContainText(
      ko ? '이전 버전 기준' : 'for an earlier version',
    );
    await expect(await openDetails(page)).toContainText(
      ko
        ? '다른 버전에 대한 사용자 결정이 있습니다'
        : 'Your decision applies to a different version',
    );
    await expect(card).not.toContainText(approved);
    await expect(card).toContainText(passed);
    expect(corral.errors).toEqual([]);
  });
}
