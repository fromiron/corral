import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import definition from '../../../../examples/research-brief.corral.json' with { type: 'json' };
import { expect, test } from './harness.ts';

// docs/specs/features/fork-and-breakpoints.md, "그때 파일로 포크": a wrong handoff is read in a
// step's execution, the step runs again from the files it started with in a branch conversation,
// and the two runs are compared with the original left as it was.
test('a step and a request run again with the files from then in branch conversations, and are compared with the original', async ({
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
      async ({ definition, source }) => {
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
        const saved = await call('POST', '/corrals', { definition });
        const { session } = await call('POST', '/sessions', {
          projectId: 'default',
          title: 'Notes summary',
          corralId: saved.record.corralId,
        });
        await call('POST', `/sessions/${session.sessionId}/worktree`);
        const run = await call('POST', '/runs', {
          schemaVersion: '0.1',
          commandId: 'fork-from-then-origin',
          sessionId: session.sessionId,
          corralId: saved.record.corralId,
          definitionRevision: saved.record.definitionRevision,
          mode: 'mock',
        });
        return { runId: run.runId as string, sessionId: session.sessionId as string };
      },
      { definition, source },
    );
    const status = (runId: string) =>
      corral.server.coordinator.getSnapshot(runId).projection.status;
    await expect.poll(() => status(started.runId)).toBe('succeeded');
    const copies = `${corral.workspace}-worktrees`;
    const copyOf = (sessionId: string) => join(copies, readdirSync(copies)[0] ?? '', sessionId);
    // The person kept working after the run: the files now are not the files from then.
    appendFileSync(join(copyOf(started.sessionId), 'notes.md'), 'edited after the run\n');

    await corral.open(`/runs/${started.runId}`);
    await page.getByRole('banner').getByRole('button', { name: 'Trace', exact: true }).click();
    await page.getByRole('tab', { name: 'Workflow & graph', exact: true }).click();
    await page.getByRole('tab', { name: 'Workflow', exact: true }).click();
    await expect(page.getByTestId('run-work-flow')).toBeVisible();
    await page
      .getByTestId('run-monitor')
      .getByRole('button', { name: /^Writer · / })
      .click();
    const side = page.getByTestId('run-side');
    await side.getByRole('button', { name: 'Run again from here', exact: true }).click();
    await page.getByRole('menuitem', { name: /^With the files from then/ }).click();

    await expect(page).toHaveURL(/\/sessions\/session_sub_[^?]+\?.*run=run_/);
    const url = new URL(page.url());
    const branch = url.pathname.split('/')[2] as string;
    const forked = url.searchParams.get('run') as string;
    const origin = page.getByTestId('run-fork-origin');
    await expect(origin).toContainText('Forked at Writer, with the files from then');
    await expect.poll(() => status(forked)).toBe('succeeded');
    const projection = corral.server.coordinator.getSnapshot(forked).projection;
    expect(Object.values(projection.executions).map((execution) => execution.nodeId)).toEqual([
      'write',
      'respond',
    ]);
    expect(readFileSync(join(copyOf(branch), 'notes.md'), 'utf8')).toBe('first draft\n');
    expect(readFileSync(join(copyOf(started.sessionId), 'notes.md'), 'utf8')).toBe(
      'first draft\nedited after the run\n',
    );

    await origin.getByRole('link', { name: 'Compare with the original', exact: true }).click();
    await expect(page).toHaveURL(
      (url) =>
        url.pathname === '/compare' &&
        url.searchParams.get('runs') === `${started.runId},${forked}`,
    );
    await expect(page.getByRole('heading', { name: 'Compare runs', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'View changes', exact: true })).toHaveCount(2);

    // "요청 다시 실행": the same request runs again from the conversation, with the files its
    // run began with, in another branch conversation.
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
    expect(rerunBranch).not.toBe(branch);
    await expect(page.getByTestId('run-fork-origin')).toContainText(
      'The same request, run again with the files from then',
    );
    await expect.poll(() => status(rerunUrl.searchParams.get('run') as string)).toBe('succeeded');
    expect(readFileSync(join(copyOf(rerunBranch), 'notes.md'), 'utf8')).toBe('first draft\n');
    expect(readFileSync(join(copyOf(started.sessionId), 'notes.md'), 'utf8')).toBe(
      'first draft\nedited after the run\n',
    );
    await expect(page.getByTestId('chat-timeline')).toContainText('Summarize the notes.');
    expect(corral.errors).toEqual([]);
  } finally {
    await rm(source, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
