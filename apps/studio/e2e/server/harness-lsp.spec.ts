import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fauxAssistantMessage, fauxToolCall } from '@corral/server/testing';
import { lastRunSucceeded } from '../workbench.ts';
import { expect, loadTools, test } from './harness.ts';

test.use({ live: true, codexLogin: true });
test('registers and selects a language server and runs an SDK query under the content review', async ({
  page,
  corral,
}) => {
  const source = mkdtempSync(join(tmpdir(), 'corral-check-ui-'));
  try {
    const git = (...args: string[]) =>
      execFileSync(
        'git',
        ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args],
        { cwd: source },
      );
    git('init', '-q');
    const protocol = createRequire(
      new URL('../../../server/package.json', import.meta.url),
    ).resolve('vscode-languageserver-protocol/node');
    writeFileSync(
      join(source, 'lsp.mjs'),
      readFileSync(
        new URL('../../../server/test/fixtures/lsp-server.mjs', import.meta.url),
        'utf8',
      ).replace(
        "'vscode-languageserver-protocol/node'",
        JSON.stringify(pathToFileURL(protocol).href),
      ),
    );
    writeFileSync(join(source, 'main.ts'), 'const n = 1;\n');
    git('add', '.');
    git('commit', '-qm', 'fixture');
    await corral.open('/settings/harness?projectId=default');
    await page.evaluate(async (source) => {
      const { csrfToken } = await (await fetch('/api/v1/session')).json();
      const call = async (path: string, body: unknown, method: string) => {
        const r = await fetch(`/api/v1${path}`, {
          method,
          headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
          body: JSON.stringify(body),
        });
        if (!r.ok) throw new Error(`setup ${path}: ${r.status}`);
        return r.json();
      };
      await call('/projects/default/workspace', { path: source }, 'PUT');
    }, source);
    await page.goto(`${corral.server.url}/settings?section=workspace&projectId=default`);
    await page.getByRole('button', { name: 'Add language server', exact: true }).click();
    await page.getByLabel('Language server ID', { exact: true }).fill('typescript');
    await page.getByLabel('Language server name', { exact: true }).fill('Fixture server');
    const command = page.getByLabel('Language server command and arguments', { exact: true });
    await expect(command).toHaveAccessibleDescription(
      /installed language server executable.*one argument each/,
    );
    await command.fill('node\nlsp.mjs');
    await page.getByLabel('Language IDs', { exact: true }).fill('typescript');
    await page.getByLabel('File extensions', { exact: true }).fill('.ts');
    await page.getByRole('button', { name: 'Save language server', exact: true }).click();
    await expect(page.getByText('Saved project tools revision 1', { exact: true })).toBeVisible();
    // The language server runs a repository file: its content is reviewed once (repo-config.md).
    await page.evaluate(async () => {
      const { csrfToken } = await (await fetch('/api/v1/session')).json();
      const review = await (await fetch('/api/v1/projects/default/shared-config')).json();
      const r = await fetch('/api/v1/projects/default/shared-config/trust', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
        body: JSON.stringify({ expectedHash: review.diskHash }),
      });
      if (!r.ok) throw new Error(`setup trust: ${r.status}`);
    });
    await page.goto(`${corral.server.url}/settings/harness?projectId=default`);
    await page.getByRole('button', { name: 'New Harness', exact: true }).click();
    await page.getByLabel('Harness name', { exact: true }).fill('LSP writer');
    await page
      .getByRole('combobox', { name: 'Select language servers for this Harness', exact: true })
      .click();
    await page.getByRole('option', { name: 'Choose below', exact: true }).click();
    await page.getByLabel('Use language server Fixture server', { exact: true }).check();
    await page.getByRole('button', { name: 'Save Harness', exact: true }).click();
    await expect(page.getByTestId('harness-status')).toContainText('Saved revision 1');
    await page.getByRole('button', { name: 'Preview effective settings', exact: true }).click();
    await expect(page.getByTestId('harness-preview')).toContainText('typescript');
    corral.fake!.setResponses([
      loadTools('lsp_query'),
      fauxAssistantMessage(
        [
          fauxToolCall('lsp_query', {
            serverId: 'typescript',
            operation: 'definition',
            path: 'main.ts',
            position: { line: 0, character: 6 },
          }),
        ],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage('Definition found.'),
    ]);
    const ids = await page.evaluate(async () => {
      const { csrfToken } = await (await fetch('/api/v1/session')).json();
      const call = async (path: string, body: unknown) => {
        const r = await fetch(`/api/v1${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
          body: JSON.stringify(body),
        });
        if (!r.ok) throw new Error(`setup ${path}: ${r.status}`);
        return r.json();
      };
      const profiles = await (await fetch('/api/v1/harness/profiles')).json();
      const profile = profiles.find((p: { name: string }) => p.name === 'LSP writer');
      const session = await call('/sessions', { projectId: 'default', title: 'Checked work' });
      const sessionId = session.session.sessionId;
      await call(`/sessions/${sessionId}/worktree`, {});
      const started = await call('/runs', {
        schemaVersion: '0.1',
        commandId: 'start-checked-writer',
        choice: { modelProfile: 'model-b' },
        brief: 'Find the definition of n.',
        harness: { profileId: profile.profileId, revision: profile.revision },
        sessionId,
        mode: 'live',
      });
      return { sessionId, runId: started.runId };
    });
    await page.goto(`${corral.server.url}/runs/${ids.runId}?view=run`);
    // The content review covers the language server's registered launch, so the query asks nothing.
    // Beside the conversation the record does not say the run's state; the conversation does.
    await expect(lastRunSucceeded(page)).toBeVisible();
    await page.goto(`${corral.server.url}/settings?section=workspace&projectId=default`);
    await page.getByRole('button', { name: 'Fixture server typescript', exact: true }).click();
    await expect(page.getByText(/^SHA-256 [0-9a-f]{64}$/)).toBeVisible({ timeout: 10_000 });
    expect(corral.errors).toEqual([]);
  } finally {
    rmSync(source, { recursive: true, force: true });
  }
});
