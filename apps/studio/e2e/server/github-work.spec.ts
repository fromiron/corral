import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './harness.ts';

test.use({
  providerOptions: {
    setup: () => ({
      gh: async (args) => {
        if (args[1] === 'user') return { code: 0, stdout: 'node-viewer' };
        if (args[1] !== 'graphql') return { code: 1, stdout: '' };
        const query = args.find((v) => v.startsWith('query=')) ?? '';
        const project = args.find((v) => v.startsWith('name='))?.slice(5);
        const item = {
          number: 17,
          title: project === 'web' ? 'Fix checkout' : 'Check delivery',
          author: { login: 'sam' },
          state: 'OPEN',
          updatedAt: '2026-12-11T11:00:00Z',
          assignees: { nodes: [{ login: 'sam' }] },
          labels: {
            totalCount: 3,
            nodes: [
              { name: 'bug' },
              { name: project === 'web' ? 'area:editor' : 'area:api' },
              { name: project === 'web' ? 'Good first issue' : 'good' },
            ],
          },
          comments: { totalCount: 0, nodes: [] },
        };
        const detail = {
          ...item,
          __typename: 'Issue',
          body: 'Keep the receipt visible.',
          closedByPullRequestsReferences: {
            totalCount: 2,
            nodes: [
              {
                number: 28,
                title: 'Update invoice',
                repository: { nameWithOwner: 'team/' + project },
                state: 'OPEN',
              },
              {
                number: 28,
                title: 'Vendor change',
                repository: { nameWithOwner: 'other/api' },
                state: 'OPEN',
              },
            ],
          },
        };
        const pr = {
          ...item,
          title: 'Review ' + project,
          headRepository: { nameWithOwner: 'team/' + project },
          headRefOid: '1'.repeat(40),
          headRefName: 'topic',
          baseRefName: 'main',
          additions: 91,
          deletions: 8,
          isDraft: false,
          reviewDecision: 'REVIEW_REQUIRED',
          reviewRequests: { nodes: [{ requestedReviewer: { login: 'me' } }] },
          commits: {
            nodes: [{ commit: { oid: '1'.repeat(40), statusCheckRollup: { state: 'FAILURE' } } }],
          },
        };
        const repository = query.includes('ContextPin')
          ? {
              nameWithOwner: 'team/' + project,
              issueOrPullRequest: args.includes('number=28')
                ? {
                    ...pr,
                    number: 28,
                    title: 'Update invoice',
                    __typename: 'PullRequest',
                    body: 'Leave totals alone.',
                    prState: 'OPEN',
                    files: { totalCount: 0, nodes: [] },
                  }
                : detail,
            }
          : {
              nameWithOwner: 'team/' + project,
              items: {
                nodes: [query.includes('pullRequests') ? pr : item],
                pageInfo: { hasNextPage: false, endCursor: null },
              },
            };
        return {
          code: 0,
          stdout: JSON.stringify({
            data: { viewer: { login: 'me', id: 'node-viewer' }, repository },
          }),
        };
      },
    }),
  },
});
test('searches across repos, returns to a saved issue view and starts with a pinned draft only', async ({
  page,
  corral,
}) => {
  await corral.open('/');
  const url = corral.server.url;
  const { csrfToken } = await (await page.request.get(url + '/api/v1/session')).json();
  const request = async (path: string, data: unknown, method = 'POST') => {
    const response = await page.request.fetch(url + '/api/v1' + path, {
      method,
      headers: { origin: url, 'x-corral-csrf': csrfToken },
      data,
    });
    expect(response.ok()).toBeTruthy();
    return response.json();
  };
  for (const repo of ['web', 'api']) {
    const { project } = await request('/projects', { name: repo });
    const dir = join(corral.workspace, repo);
    mkdirSync(dir);
    execFileSync('git', ['init', '-q', dir]);
    execFileSync('git', [
      '-C',
      dir,
      'remote',
      'add',
      'origin',
      'https://github.com/team/' + repo + '.git',
    ]);
    await request('/projects/' + project.projectId + '/workspace', { path: dir }, 'PUT');
  }
  const nav = page.getByRole('navigation', { name: 'Workspace navigation' });
  await nav.getByRole('link', { name: 'Issues', exact: true }).click();
  const hit = page.getByRole('main').getByRole('button', { name: /Fix checkout/ });
  await expect(hit).toBeVisible();
  await expect(page.getByText('Check delivery', { exact: true })).toBeVisible();
  const search = page.getByRole('searchbox', { name: 'Search issues' });
  await search.fill('label:area:api');
  await expect(hit).toHaveCount(0);
  await expect(page.getByText('Check delivery', { exact: true })).toBeVisible();
  await search.fill('label:bug repo:team/web');
  await expect(hit).toBeVisible();
  await expect(page.getByText('Check delivery', { exact: true })).toHaveCount(0);
  const checkout = 'label:area:editor label:"good first issue" repo:team/web';
  await search.fill(checkout);
  await expect(hit).toBeVisible();
  await page.getByRole('button', { name: 'Views', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Save current view' }).click();
  await page.getByRole('textbox', { name: 'View name' }).fill('Checkout');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await search.clear();
  await nav.getByRole('link', { name: 'Pull requests' }).click();
  await expect(page.getByRole('heading', { name: /Review requested/ })).toBeVisible();
  await expect(page.getByText('Checks failed', { exact: true })).toHaveCount(2);
  await page
    .getByRole('searchbox', { name: 'Search pull requests' })
    .fill('label:"good first issue"');
  await expect(page.getByText('Review api', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Review web', { exact: true })).toBeVisible();
  await nav.getByRole('link', { name: 'Issues', exact: true }).click();
  await page.getByRole('button', { name: 'Views', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Checkout', exact: true }).click();
  await expect(search).toHaveValue(checkout);
  await expect(page.getByText('Check delivery', { exact: true })).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await hit.press('Enter');
  const detail = page.getByRole('dialog');
  await expect(detail).toContainText('Keep the receipt visible.');
  await page.keyboard.press('Escape');
  await expect(hit).toBeFocused();
  await hit.click();
  await detail.getByRole('button', { name: 'Start conversation' }).click();
  await expect(page).toHaveURL(/\/sessions\/session_/);
  await expect(page.getByText(/Issue-17 Fix checkout/).first()).toBeVisible();
  const urlOfDraft = page.url();
  await page.setViewportSize({ width: 1280, height: 800 });
  await nav.getByRole('link', { name: 'Issues', exact: true }).click();
  await expect(search).toHaveValue(checkout);
  await hit.click();
  await expect(detail.getByRole('link', { name: /Vendor change/ })).toHaveAttribute(
    'href',
    'https://github.com/other/api/pull/28',
  );
  await detail.getByRole('button', { name: /Update invoice/ }).click();
  await expect(detail).toContainText('Leave totals alone.');
  await expect(detail).toContainText('1111111');
  await expect(detail).toContainText('Checks failed');
  await detail.getByRole('button', { name: /Back to #17/ }).click();
  await expect(detail).toContainText('Keep the receipt visible.');
  await detail.getByRole('link', { name: /Unsent draft.*Fix checkout/ }).click();
  await expect(page).toHaveURL(urlOfDraft);
  await expect(page.getByText(/Issue-17 Fix checkout/).first()).toBeVisible();
  await nav.getByRole('link', { name: 'Issues', exact: true }).click();
  await search.clear();
  await page.getByRole('button', { name: /Check delivery/ }).click();
  await expect(detail).toContainText('Keep the receipt visible.');
  await expect(detail.getByRole('link', { name: /Unsent draft/ })).toHaveCount(0);
  expect(corral.server.coordinator.listRuns()).toHaveLength(0);
  expect(corral.errors).toEqual([]);
});

test('the next GitHub page joins the same filters and never leaks results from a changed account', async ({
  page,
  corral,
}) => {
  let user = 'A';
  await page.route('**/api/v1/github/work?**', async (route) => {
    const after = new URL(route.request().url()).searchParams.get('after');
    const item = {
      number: after ? 18 : 17,
      title: after ? 'Improve contrast' : 'New project',
      author: 'sam',
      state: 'open',
      updatedAt: '2026-12-12T10:00:00Z',
      mine: false,
      assigned: false,
      labels: [after ? 'contrast' : 'feature'],
      assignees: [],
      comments: 1,
      pull: null,
    };
    await route.fulfill({
      json: {
        viewer: user,
        kind: 'issues',
        state: 'open',
        observedAt: item.updatedAt,
        repositories: [
          {
            repository: 'example/web',
            projects: [{ projectId: 'default', name: 'Web' }],
            failure: null,
            next: after ? null : 'more',
            items: [item],
          },
        ],
      },
    });
  });
  await corral.open('/issues');
  const more = page.getByRole('button', { name: 'Load more from example/web' });
  await expect(more).toBeVisible();
  user = 'B';
  await more.click();
  await expect(page.getByRole('alert').filter({ hasText: 'account' })).toBeVisible();
  await expect(page.getByText('Improve contrast')).toHaveCount(0);
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await more.click();
  await expect(page.getByText('Improve contrast')).toBeVisible();
  await page.getByRole('button', { name: 'Filters', exact: true }).click();
  await page.getByRole('combobox', { name: 'Label', exact: true }).click();
  await page.getByRole('option', { name: 'contrast', exact: true }).click();
  await expect(page.getByRole('button', { name: /New project.*example/ })).toHaveCount(0);
  await expect(page.getByText('Improve contrast')).toBeVisible();
  expect(corral.errors).toEqual([]);
});
