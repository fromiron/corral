import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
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

async function linkedReview(page: Page, corral: Harness) {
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
  const { session } = await send('/sessions', 'POST', {
    projectId: 'default',
    title: 'File review',
  });
  const path = '/sessions/' + session.sessionId;
  await send(path + '/worktree', 'POST');
  const copy = git(repo, 'worktree', 'list', '--porcelain')
    .split('\n')
    .filter((l) => l.startsWith('worktree '))[1]!
    .slice(9);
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
  return url + path;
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
