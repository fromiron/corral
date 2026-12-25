import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lastRunSucceeded } from '../workbench.ts';
import { expect, test } from './harness.ts';

test.use({ live: true, codexLogin: true });
test('previews an explicit harness and uses it for one request without changing the project default', async ({
  page,
  corral,
}) => {
  const source = mkdtempSync(join(tmpdir(), 'corral-harness-default-'));
  try {
    execFileSync('git', ['init', '-q', source]);
    await corral.open('/library/harness?project=default');
    const url = corral.server.url;
    const { csrfToken } = await (await page.request.get(`${url}/api/v1/session`)).json();
    const api = async (path: string, method = 'GET', data?: Record<string, unknown>) => {
      const response = await page.request.fetch(`${url}/api/v1${path}`, {
        method,
        headers: { origin: url, 'x-corral-csrf': csrfToken },
        ...(data ? { data } : {}),
      });
      await expect(response, `${method} ${path}`).toBeOK();
      return response.json();
    };
    await api('/projects/default/workspace', 'PUT', { path: source });
    for (const id of ['base', 'limited']) {
      await api(`/harness/profiles/${id}`, 'PUT', {
        expectedRevision: 0,
        profile: {
          name: id === 'base' ? 'Base style' : 'One-time style',
          policy: 'strict',
          allowedTools: id === 'base' ? ['read', 'read_artifact'] : ['read_artifact'],
          resources: [],
          startupCommands: [],
        },
      });
    }
    const project = { profileId: 'base', revision: 1 };
    const selected = { profileId: 'limited', revision: 1 };
    const defaultsPath = '/harness/defaults/project/default';
    const defaults = await api(defaultsPath, 'PUT', { expectedRevision: 0, binding: project });
    await page.reload();
    const base = page.getByRole('button', { name: /^Base style/ });
    await page.getByRole('button', { name: /^One-time style/ }).click();
    const gate = Promise.withResolvers<void>();
    await page.route(
      '**/api/v1/harness/preview',
      async (route) => {
        await gate.promise;
        await route.continue();
      },
      { times: 1 },
    );
    const requested = page.waitForRequest('**/api/v1/harness/preview');
    const answered = page.waitForResponse('**/api/v1/harness/preview');
    const show = page.getByRole('button', { name: 'Preview effective settings', exact: true });
    const preview = page.getByTestId('harness-preview');
    try {
      await show.click();
      await requested;
      await base.click();
    } finally {
      gate.resolve();
    }
    // A preview that answers late is of the harness it was asked for, not of the one now open.
    await answered;
    await expect(show).toBeEnabled();
    await expect(preview).toHaveCount(0);
    await page.getByRole('button', { name: /^One-time style/ }).click();
    await show.click();
    await expect(preview).toContainText('limited · r1');
    await expect(preview).toContainText('base · r1');
    await base.click();
    await expect(preview).toHaveCount(0);

    const { session } = await api('/sessions', 'POST', {
      projectId: 'default',
      title: 'Check one request',
    });
    const start = async (commandId: string, once: boolean) => {
      corral.fake!.answerWith('Report ready.');
      const { runId } = await api('/runs', 'POST', {
        schemaVersion: '0.1',
        commandId,
        sessionId: session.sessionId,
        choice: { modelProfile: 'model-b' },
        brief: 'Read the report.',
        mode: 'live',
        ...(once ? { harness: selected } : {}),
      });
      await page.goto(`${url}/runs/${runId}?view=run`);
      await expect(lastRunSucceeded(page)).toBeVisible();
      return (await api('/runs/' + runId)).harnesses.main;
    };
    expect(await start('once', true)).toMatchObject({
      binding: selected,
      layers: [
        { scope: 'project', binding: project },
        { scope: 'role', binding: selected },
      ],
      allowedTools: ['read_artifact'],
    });
    expect(await start('next', false)).toMatchObject({
      binding: { profileId: 'session-default', revision: 1 },
      allowedTools: ['read', 'read_artifact'],
    });
    expect(await api(defaultsPath)).toEqual(defaults);
    expect(corral.errors).toEqual([]);
  } finally {
    rmSync(source, { recursive: true, force: true });
  }
});
