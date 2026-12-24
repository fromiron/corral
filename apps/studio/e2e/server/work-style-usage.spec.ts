import type { Page } from '@playwright/test';
import { expect, test } from './harness.ts';

async function call(page: Page, path: string, body?: unknown, method = 'POST') {
  return page.evaluate(
    async ({ path, body, method }) => {
      const { csrfToken } = await (await fetch('/api/v1/session')).json();
      const response = await fetch(`/api/v1${path}`, {
        method,
        headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      if (!response.ok) throw new Error(`${path}: ${response.status}`);
      return response.json();
    },
    { path, body, method },
  );
}

for (const locale of ['en', 'ko'] as const) {
  test(`a harness names the project that uses an older revision of it in ${locale}`, async ({
    page,
    corral,
  }) => {
    await page.addInitScript((value) => localStorage.setItem('corral:locale', value), locale);
    await corral.open('/');
    const project = (await call(page, '/projects', { name: 'Evidence project' })).project;
    const profile = {
      name: 'Evidence style',
      policy: 'strict',
      allowedTools: [],
      resources: [],
      startupCommands: [],
    };
    await call(page, '/harness/profiles/evidence', { expectedRevision: 0, profile }, 'PUT');
    await call(
      page,
      `/harness/defaults/project/${project.projectId}`,
      { expectedRevision: 0, binding: { profileId: 'evidence', revision: 1 } },
      'PUT',
    );
    await call(
      page,
      '/harness/profiles/evidence',
      { expectedRevision: 1, profile: { ...profile, name: 'Evidence style 2' } },
      'PUT',
    );
    await page.goto(`${corral.server.url}/library/harness?project=${project.projectId}`);
    await page.getByRole('button', { name: /^Evidence style 2/ }).click();
    const usages = page.getByRole('region', {
      name: locale === 'en' ? 'Used in' : '쓰는 곳',
      exact: true,
    });
    // The project is named, never by its raw ID, and its older revision can be moved forward.
    await expect(usages).toContainText('Evidence project');
    await expect(usages).toContainText('r1');
    await expect(usages).not.toContainText(project.projectId);
    await expect(
      usages.getByRole('button', {
        name: locale === 'en' ? 'Move Evidence project to r2' : 'Evidence project에서 r2로 바꾸기',
        exact: true,
      }),
    ).toBeVisible();
    expect(
      (await call(page, `/harness/defaults/project/${project.projectId}`, undefined, 'GET'))
        .binding,
    ).toEqual({ profileId: 'evidence', revision: 1 });
  });
}
