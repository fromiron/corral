import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AttemptGroup } from '@corral/contracts';
import { expect, test } from './harness.ts';

test('a request runs again with the files from then in a branch conversation and is compared with the original', async ({
  page,
  corral,
}) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  const source = mkdtempSync(join(tmpdir(), 'corral-fork-'));
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@e', ...args], { cwd: source });
  git('init', '-q');
  writeFileSync(join(source, 'notes.md'), 'first draft\n');
  git('add', '.');
  git('commit', '-q', '-m', 'source');
  try {
    await corral.open('/');
    const started = await page.evaluate(
      async ({ source }) => {
        const { csrfToken } = await (await fetch('/api/v1/session')).json();
        const call = async (method: string, path: string, body: unknown = {}) => {
          const response = await fetch(`/api/v1${path}`, {
            method,
            headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
            body: JSON.stringify(body),
          });
          if (!response.ok) throw new Error(`setup ${method} ${path}: ${response.status}`);
          return response.json();
        };
        await call('PUT', '/projects/default/workspace', { path: source });
        const { session } = await call('POST', '/sessions', {
          projectId: 'default',
          title: 'Notes summary',
        });
        await call('POST', `/sessions/${session.sessionId}/worktree`);
        const run = await call('POST', '/runs', {
          schemaVersion: '0.1',
          commandId: 'fork-from-then-origin',
          sessionId: session.sessionId,
          choice: { modelProfile: 'model-a' },
          brief: 'Summarize the notes.',
          mode: 'mock',
        });
        return { runId: run.runId as string, sessionId: session.sessionId as string };
      },
      { source },
    );
    const status = (runId: string) =>
      corral.server.coordinator.getSnapshot(runId).projection.status;
    await expect.poll(() => status(started.runId)).toBe('succeeded');
    const copies = `${corral.workspace}-worktrees`;
    const copyOf = (sessionId: string) => join(copies, readdirSync(copies)[0] ?? '', sessionId);
    // The person kept working after the run: the files now are not the files from then.
    appendFileSync(join(copyOf(started.sessionId), 'notes.md'), 'edited after the run\n');

    await page.evaluate(async ({ sessionId, runId }) => {
      const { csrfToken } = await (await fetch('/api/v1/session')).json();
      const response = await fetch(`/api/v1/sessions/${sessionId}/entries`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
        body: JSON.stringify({
          intent: 'next',
          state: 'started',
          text: 'Summarize the notes.',
          runId,
          commandId: 'fork-from-then-origin',
        }),
      });
      if (!response.ok) throw new Error(`entry: ${response.status}`);
    }, started);
    await corral.open(`/sessions/${started.sessionId}`);
    const message = page
      .getByTestId('chat-timeline')
      .getByRole('article')
      .filter({ hasText: 'Summarize the notes.' })
      .first();
    const again = message.getByRole('button', { name: 'Run this request again' });
    await message.getByText('Summarize the notes.', { exact: true }).hover();
    await again.click();
    await page.getByRole('menuitem', { name: /^With the files from then/ }).click();
    await expect
      .poll(() => new URL(page.url()).pathname)
      .not.toBe(`/sessions/${started.sessionId}`);
    const rerunUrl = new URL(page.url());
    const rerunBranch = rerunUrl.pathname.split('/')[2] as string;
    expect(rerunBranch).toMatch(/^session_sub_/);

    await expect(page.getByTestId('run-fork-origin')).toContainText(
      'The same request, run again with the files from then',
    );
    await expect.poll(() => status(rerunUrl.searchParams.get('run') as string)).toBe('succeeded');
    expect(readFileSync(join(copyOf(rerunBranch), 'notes.md'), 'utf8')).toBe('first draft\n');
    expect(readFileSync(join(copyOf(started.sessionId), 'notes.md'), 'utf8')).toBe(
      'first draft\nedited after the run\n',
    );
    await expect(page.getByTestId('chat-timeline')).toContainText('Summarize the notes.');
    const origin = page.getByTestId('run-fork-origin');
    const forked = rerunUrl.searchParams.get('run');
    await expect(origin.getByRole('link', { name: /Compare/ })).toHaveCount(0);
    await origin.getByRole('link', { name: 'Original run', exact: true }).click();
    await expect(page).toHaveURL(
      (url) =>
        url.pathname === `/sessions/${started.sessionId}` &&
        url.searchParams.get('run') === started.runId,
    );
    const response = await page.request.get(
      new URL(`/api/v1/sessions/${started.sessionId}/attempt-groups`, page.url()).href,
    );
    expect(response.ok()).toBe(true);
    const groups: AttemptGroup[] = await response.json();
    const group = groups.find((attempt) => attempt.origin === 'rerun');
    if (!group) throw new Error('Missing rerun group');
    expect(group.members.map((member) => member.runId)).toEqual([started.runId, forked]);
    const search = new URLSearchParams({ session: started.sessionId, group: group.groupId });
    await corral.open(`/compare?${search}`);
    await expect(page.getByRole('heading', { name: 'Compare runs', exact: true })).toBeVisible();
    await expect(page.getByRole('table', { name: '2 attempts' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'View changes', exact: true })).toHaveCount(2);

    expect(corral.errors).toEqual([]);
  } finally {
    await rm(source, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
