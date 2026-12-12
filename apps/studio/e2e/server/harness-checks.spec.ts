import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fauxAssistantMessage, fauxToolCall } from '@corral/server/testing';
import { linearCorral } from '@corral/testkit';
import { lastRunSucceeded } from '../workbench.ts';
import { expect, test } from './harness.ts';

test.use({ live: true, codexLogin: true });
test('selects a registered check, runs its SDK call under the content review and reads the owned verification report', async ({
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
    writeFileSync(join(source, 'check.mjs'), "console.log('Types passed');");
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
      await call(
        '/harness/projects/default/tools',
        {
          expectedRevision: 0,
          config: {
            checks: [{ id: 'types', name: 'Types', argv: ['node', 'check.mjs'], timeoutMs: 10000 }],
            lspServers: [],
          },
        },
        'PUT',
      );
      // The check runs a repository file: its content is reviewed once (repo-config.md).
      const review = await (await fetch('/api/v1/projects/default/shared-config')).json();
      await call(
        '/projects/default/shared-config/trust',
        { expectedHash: review.diskHash },
        'POST',
      );
    }, source);
    await page.reload();
    await page.getByRole('button', { name: 'New Harness', exact: true }).click();
    await page.getByLabel('Harness name', { exact: true }).fill('Checked writer');
    await page
      .getByRole('combobox', { name: 'Select registered checks for this Harness', exact: true })
      .click();
    await page.getByRole('option', { name: 'Choose below', exact: true }).click();
    await page.getByLabel('Use check Types', { exact: true }).check();
    await page.getByRole('button', { name: 'Save Harness', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('Saved revision 1');
    await page.getByRole('button', { name: 'Preview effective settings', exact: true }).click();
    await expect(page.getByTestId('harness-preview')).toContainText('types');
    corral.fake?.answerWith('All checks passed.', { checkId: 'types' });
    const definition = linearCorral(['writer']);
    definition.roles[0]!.modelProfile = 'model-b';
    const ids = await page.evaluate(async (definition) => {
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
      const profile = profiles.find((p: { name: string }) => p.name === 'Checked writer');
      definition.roles[0]!.harness = { profileId: profile.profileId, revision: profile.revision };
      const session = await call('/sessions', { projectId: 'default', title: 'Checked work' });
      const sessionId = session.session.sessionId;
      const { worktree } = await call(`/sessions/${sessionId}/worktree`, {});
      const saved = await call('/corrals', {
        definition,
      });
      const started = await call('/runs', {
        schemaVersion: '0.1',
        commandId: 'start-checked-writer',
        corralId: saved.record.corralId,
        definitionRevision: 1,
        sessionId,
        mode: 'live',
      });
      return {
        sessionId,
        runId: started.runId,
        corralId: saved.record.corralId,
        bindingId: worktree.bindingId,
      };
    }, definition);
    await page.goto(`${corral.server.url}/runs/${ids.runId}?view=run`);
    // The content review covers the check's registered launch, so the agent's call asks nothing.
    // Beside the conversation the record does not say the run's state; the conversation does.
    await expect(lastRunSucceeded(page)).toBeVisible();
    const reports = await page.evaluate(
      async (sessionId) => (await fetch(`/api/v1/sessions/${sessionId}/verifications`)).json(),
      ids.sessionId,
    );
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({
      stale: false,
      report: {
        state: 'completed',
        verdict: 'pass',
        targetUnchanged: true,
        cleanupConfirmed: true,
        owner: { kind: 'execution', runId: ids.runId },
      },
    });
    await page.goto(`${corral.server.url}/settings?section=workspace&projectId=default`);
    // Opening the check's row reads its command and launch fingerprint.
    await page.getByRole('button', { name: 'Types types', exact: true }).click();
    await expect(page.getByText(/^SHA-256 [0-9a-f]{64}$/)).toBeVisible({ timeout: 10_000 });
    await test.step('inspect the next run after the check changes without a late diff moving the pressed row', async () => {
      const copy = join(corral.workspace + '-worktrees', ids.bindingId, ids.sessionId);
      const tool = (name: string, args: Record<string, string>) =>
        fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: 'toolUse' });
      corral.fake!.setResponses([
        tool('run_check', { commandId: 'types' }),
        () => {
          writeFileSync(join(copy, 'check.mjs'), "console.log('New check');\n");
          writeFileSync(join(copy, 'receipt.txt'), 'Separate receipt\n');
          return tool('write_artifact', { text: 'Updated the check after it ran.' });
        },
        (context) => {
          const result = context.messages.findLast(
            (m) => m.role === 'toolResult' && m.toolName === 'write_artifact',
          );
          const text =
            result?.role === 'toolResult'
              ? result.content.find((part) => part.type === 'text')?.text
              : null;
          if (!text) throw Error('Missing artifact');
          return fauxAssistantMessage(
            [
              fauxToolCall('submit_result', {
                artifactVersionIds: [JSON.parse(text).artifactVersionId],
              }),
            ],
            { stopReason: 'toolUse' },
          );
        },
        fauxAssistantMessage('Done.'),
      ]);
      const next = await page.evaluate(async ({ sessionId, corralId }) => {
        const { csrfToken } = await (await fetch('/api/v1/session')).json();
        const result = await fetch('/api/v1/runs', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
          body: JSON.stringify({
            schemaVersion: '0.1',
            commandId: 'check-before-edit',
            corralId,
            definitionRevision: 1,
            sessionId,
            mode: 'live',
          }),
        });
        if (!result.ok) throw new Error('Second run failed');
        return (await result.json()).runId;
      }, ids);
      await expect
        .poll(() => corral.server.coordinator.getSnapshot(next).projection.status, {
          timeout: 12000,
        })
        .toBe('succeeded');
      const gate = Promise.withResolvers<void>();
      await page.route('**/checks/*/changes?path=check.mjs', async (route) => {
        const response = await route.fetch();
        await gate.promise;
        await route.fulfill({ response });
      });
      await page.goto(corral.server.url + '/sessions/' + ids.sessionId);
      const card = page.getByTestId('run-card-' + next);
      await expect(card.getByTestId('run-result-line')).toContainText(
        '1 check on earlier files only',
      );
      const trigger = card.getByRole('button', { name: 'Changes since check', exact: true });
      await trigger.click();
      const dialog = page.getByRole('dialog', { name: 'What changed after the check' });
      const target = dialog.getByRole('button', { name: /^receipt\.txt/ });
      try {
        await target.hover();
        await page.mouse.down();
      } finally {
        gate.resolve();
      }
      await expect(dialog.getByTestId('file-diff').locator('h3')).toHaveText('check.mjs');
      await expect(dialog.locator('diffs-container').first()).toBeVisible();
      await page.mouse.up();
      await expect(dialog.getByTestId('file-diff').locator('h3')).toHaveText('receipt.txt');
      await expect(target).toHaveAttribute('aria-current', 'true');
      await page.keyboard.press('Escape');
      await expect(trigger).toBeFocused();
      await expect(card.getByTestId('run-result-line')).not.toContainText('Checks passed');
    });
    expect(corral.errors).toEqual([]);
  } finally {
    rmSync(source, { recursive: true, force: true });
  }
});
