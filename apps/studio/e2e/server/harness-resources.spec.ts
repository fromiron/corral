import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fauxAssistantMessage, fauxToolCall } from '@corral/server/testing';
import { linearCorral } from '@corral/testkit';
import { lastRunSucceeded, maximizePanel, panelTabNamed, restorePanel } from '../workbench.ts';
import { expect, test } from './harness.ts';

test.describe('extension input during an SDK run', () => {
  test.use({ live: true, codexLogin: true });
  test('answers a startup prompt through the Run view and finishes the request', async ({
    page,
    corral,
  }) => {
    const source = mkdtempSync(join(tmpdir(), 'corral-extension-ui-'));
    try {
      writeFileSync(
        join(source, 'package.json'),
        JSON.stringify({
          name: 'ui-fixture',
          version: '1.0.0',
          pi: { extensions: ['./extension.ts'] },
        }),
      );
      writeFileSync(
        join(source, 'extension.ts'),
        `export default pi=>pi.on('session_start',async(_e,ctx)=>{ const ok=await ctx.ui.confirm('Continue the test run?','Only the local fake model is used.'); if(!ok) throw new Error('declined'); ctx.ui.notify('Input received.'); });`,
      );
      await corral.open('/settings/harness');
      const definition = linearCorral(['writer']);
      definition.roles[0]!.modelProfile = 'model-b';
      definition.roles[0]!.harness = { profileId: 'ui-test', revision: 1 };
      const started = await page.evaluate(
        async ({ source, definition }) => {
          const { csrfToken } = await (await fetch('/api/v1/session')).json();
          const call = async (path: string, body: unknown, method = 'POST') => {
            const response = await fetch(`/api/v1${path}`, {
              method,
              headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
              body: JSON.stringify(body),
            });
            if (!response.ok) throw new Error(`setup failed: ${path} ${response.status}`);
            return response.json();
          };
          const review = await call('/harness/reviews', { source, kind: 'local' });
          const resource = await call('/harness/resources', { reviewId: review.reviewId });
          await call(`/harness/resources/${resource.hash}/trust`, { trusted: true }, 'PUT');
          await call(
            '/harness/profiles/ui-test',
            {
              expectedRevision: 0,
              profile: {
                name: 'UI test',
                policy: 'trusted-native',
                resources: [
                  {
                    resourceHash: resource.hash,
                    entry: 'extension.ts',
                    kind: 'extension',
                    required: true,
                  },
                ],
                allowedTools: ['write_artifact', 'submit_result'],
                startupCommands: [],
              },
            },
            'PUT',
          );
          const saved = await call('/corrals', {
            definition,
          });
          const workSession = await call('/sessions', {
            projectId: 'default',
            title: 'SDK context',
            corralId: saved.record.corralId,
          });
          const result = await call('/runs', {
            schemaVersion: '0.1',
            commandId: 'start-ui-test',
            sessionId: workSession.session.sessionId,
            corralId: saved.record.corralId,
            definitionRevision: saved.record.definitionRevision,
            mode: 'live',
          });
          return {
            runId: result.runId as string,
            sessionId: workSession.session.sessionId as string,
          };
        },
        { source, definition },
      );
      // The model's reply waits until the notice has been seen: a notice the extension leaves
      // after its answer stays while the run is live (execution-monitor.md: "확장이 물은 것에 답한
      // 뒤 확장이 남긴 알림은 실행이 살아 있거나 그 글이 보관된 동안 응답 영역에 남는다").
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      corral.fake?.setResponses([
        async () => {
          await held;
          return fauxAssistantMessage(
            [fauxToolCall('write_artifact', { text: 'The confirmed result.' })],
            { stopReason: 'toolUse' },
          );
        },
        (context) => {
          const written = context.messages.findLast(
            (message) => message.role === 'toolResult' && message.toolName === 'write_artifact',
          );
          const content =
            written?.role === 'toolResult'
              ? written.content.find((part) => part.type === 'text')
              : undefined;
          const { artifactVersionId } = JSON.parse(content?.text ?? '{}') as {
            artifactVersionId?: string;
          };
          if (!artifactVersionId) throw new Error('write_artifact did not answer with a version');
          return fauxAssistantMessage(
            [fauxToolCall('submit_result', { artifactVersionIds: [artifactVersionId] })],
            { stopReason: 'toolUse' },
          );
        },
        fauxAssistantMessage('Done.'),
      ]);
      try {
        await page.goto(
          `${corral.server.url}/sessions/${started.sessionId}?panel=run&run=${started.runId}&view=run`,
        );
        // Maximized, the record has the room to read the request; its Respond restores the panel
        // and the conversation's needed-now tray answers it.
        await maximizePanel(page);
        const detail = page.getByTestId('run-monitor');
        await expect(detail.getByText('Continue the test run?', { exact: true })).toBeVisible();
        await detail.getByTestId('respond-in-conversation').click();
        const needsYou = page.locator('[data-pending-tray]');
        await expect(needsYou).toBeFocused();
        await expect(needsYou.getByText('Continue the test run?', { exact: true })).toBeVisible();
        await needsYou.getByRole('button', { name: 'Confirm', exact: true }).click();
        // The extension's notice stands in the conversation, where the person answered; the run's
        // record beside it does not say it again.
        await expect(panelTabNamed(page, 'Run #1')).toHaveAttribute('aria-selected', 'true');
        await expect(needsYou.getByText('Input received.', { exact: false })).toBeVisible();
        await expect(
          detail.getByText('Input received.', { exact: false }).filter({ visible: true }),
        ).toHaveCount(0);
        await expect(panelTabNamed(page, 'Run #1')).toHaveAttribute('aria-description', 'Working');
        // Maximized over the conversation, the record's response area opens once with it.
        await maximizePanel(page);
        await expect(detail.getByText('Input received.', { exact: false })).toBeVisible();
        await restorePanel(page);
        release();
        await expect(lastRunSucceeded(page)).toBeVisible();
        await expect(
          page.getByText('Input received.', { exact: false }).filter({ visible: true }),
        ).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'Confirm', exact: true })).toHaveCount(0);
      } finally {
        release();
      }
      expect(corral.errors).toEqual([]);
    } finally {
      rmSync(source, { recursive: true, force: true });
    }
  });
});

test('install, save and preview a mandatory skill through Settings, with no approval step', async ({
  page,
  corral,
}) => {
  const source = mkdtempSync(join(tmpdir(), 'corral-skill-ui-'));
  try {
    mkdirSync(join(source, 'skills', 'writing'), { recursive: true });
    writeFileSync(
      join(source, 'package.json'),
      JSON.stringify({
        name: 'writing-pack',
        version: '1.0.0',
        license: 'MIT',
        pi: { skills: ['./skills'] },
      }),
    );
    writeFileSync(
      join(source, 'skills', 'writing', 'SKILL.md'),
      '---\nname: writing\ndescription: Write with sources.\n---\nAlways cite the source.',
    );
    const dialogs: string[] = [];
    page.on('dialog', (dialog) => {
      dialogs.push(dialog.message());
      void dialog.accept();
    });
    await corral.open('/settings/skills');
    await expect(
      page.getByRole('combobox', { name: 'Configure usage for', exact: true }),
    ).toHaveCount(0);
    await page.getByRole('button', { name: 'Import', exact: true }).click();
    await page.getByRole('combobox', { name: 'Add method', exact: true }).click();
    await page.getByRole('option', { name: 'Import folder', exact: true }).click();
    await page.getByLabel('Resource folder', { exact: true }).fill(source);
    await page.getByRole('button', { name: 'Review source', exact: true }).click();
    await expect(page.getByText('Review copy ready', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Save to library', exact: true }).click();
    // The settings dialog itself stays open (#88); the add dialog closes.
    await expect(page.locator('[role="dialog"]:not([data-settings-dialog])')).toHaveCount(0);
    // Saving to the library trusts the skill: nothing waits for approval.
    await expect(page.getByRole('button', { name: 'Trust for use', exact: true })).toHaveCount(0);
    const projectId = await page.evaluate(async () => {
      const { csrfToken } = await (await fetch('/api/v1/session')).json();
      const response = await fetch('/api/v1/projects', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
        body: JSON.stringify({ name: 'Other project' }),
      });
      if (!response.ok) throw new Error('Project setup failed');
      return (await response.json()).project.projectId as string;
    });
    await page.goto(`${corral.server.url}/settings/harness?projectId=default`);
    await page.getByRole('button', { name: 'New Harness', exact: true }).click();
    const newHarness = page.getByRole('dialog', { name: 'New Harness', exact: true });
    await newHarness.getByLabel('Harness name', { exact: true }).fill('Evidence writer');
    await newHarness.getByRole('button', { name: 'Create Harness', exact: true }).click();
    await expect(page.getByTestId('harness-status')).toContainText('Saved revision 1');
    await page.getByRole('checkbox', { name: 'writing', exact: true }).check();
    await page.getByRole('combobox', { name: 'Skill mode writing', exact: true }).click();
    await page.getByRole('option', { name: 'Mandatory · every turn', exact: true }).click();
    await page.getByRole('combobox', { name: 'Settings for', exact: true }).click();
    await page.getByRole('option', { name: 'Other project', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`settings=harness&settingsProject=${projectId}`));
    await expect(page.getByLabel('Harness name', { exact: true })).toHaveValue('Evidence writer');
    await expect(page.getByRole('checkbox', { name: 'writing', exact: true })).toBeChecked();
    expect(dialogs).toEqual([]);
    let failListOnce = true;
    await page.route('**/api/v1/harness/profile-management', async (route) => {
      if (failListOnce && route.request().method() === 'GET') {
        failListOnce = false;
        await route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({
            error: { code: 'SCHEMA_INVALID', message: 'Injected list read failure' },
          }),
        });
      } else await route.fallback();
    });
    await page.getByRole('button', { name: 'Save Harness', exact: true }).click();
    await expect(page.getByTestId('harness-status')).toContainText('Saved revision 2');
    await expect(page.getByRole('button', { name: 'Save Harness', exact: true })).toBeDisabled();
    await page.getByRole('button', { name: 'Load saved list again', exact: true }).click();
    expect(
      await page.evaluate(
        async () => (await (await fetch('/api/v1/harness/profiles')).json()).length,
      ),
    ).toBe(1);
    await page.getByRole('button', { name: 'Preview effective settings', exact: true }).click();
    await expect(page.getByTestId('harness-preview')).toContainText('Always cite the source.');
    await page.getByRole('link', { name: 'Project default Harness', exact: true }).click();
    await page.getByRole('combobox', { name: 'Project default', exact: true }).click();
    await page.getByRole('option', { name: 'Evidence writer · r2', exact: true }).click();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('Default saved');
    const defaults = await page.evaluate(
      async (projectId) =>
        Promise.all(
          ['default', projectId].map(async (id) =>
            (await fetch(`/api/v1/harness/defaults/project/${id}`)).json(),
          ),
        ),
      projectId,
    );
    expect(defaults[0].binding).toBeNull();
    expect(defaults[1].scopeId).toBe(projectId);
    expect(defaults[1].binding?.revision).toBe(2);
    await page.goto(`${corral.server.url}/settings/harness?projectId=${projectId}`);
    await page.getByRole('button', { name: 'Evidence writer · r2', exact: true }).click();
    await page.getByLabel('Harness name', { exact: true }).fill('Unsaved change');
    await expect(
      page.getByRole('button', { name: 'Preview effective settings', exact: true }),
    ).toBeDisabled();
    await page.reload();
    await page.getByRole('button', { name: 'Evidence writer · r2', exact: true }).click();
    await expect(page.getByRole('checkbox', { name: 'writing', exact: true })).toBeChecked();
    await page.goto(`${corral.server.url}/settings/skills`);
    await page.getByRole('button', { name: /^writing/ }).click();
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await page
      .getByRole('textbox', { name: 'Source', exact: true })
      .fill(
        '---\nname: writing\ndescription: Write with sources.\n---\nAlways cite the revised source.',
      );
    await page.getByRole('button', { name: 'Review source', exact: true }).click();
    await page.getByRole('button', { name: 'Save to library', exact: true }).click();
    // The settings dialog itself stays open (#88); the add dialog closes.
    await expect(page.locator('[role="dialog"]:not([data-settings-dialog])')).toHaveCount(0);
    // The edited copy is trusted as it is saved, and not yet used. Its predecessor links directly
    // to the policy to update.
    await expect(page.getByRole('button', { name: 'Trust for use', exact: true })).toHaveCount(0);
    const policies = page.getByRole('region', { name: 'Execution policies', exact: true });
    await expect(policies).toContainText('No execution policies use this version.');
    await page.getByRole('button', { name: 'Previous version', exact: true }).click();
    await policies.getByRole('link', { name: 'Evidence writer · r2', exact: true }).click();
    await expect(page).toHaveURL(/settings=harness/);
    await expect(
      page.getByRole('button', { name: 'Evidence writer · r2', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true');
    const replacement = page.getByRole('checkbox', {
      name: 'writing',
      exact: true,
      checked: false,
    });
    await replacement.click();
    const confirm = page.getByRole('dialog', { name: 'Confirm change', exact: true });
    await expect(confirm).toContainText('Replace 1 previous');
    await confirm.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(replacement).not.toBeChecked();
    await expect(replacement).toBeFocused();
    await replacement.click();
    await confirm.getByRole('button', { name: 'Confirm', exact: true }).click();
    expect(
      await page.evaluate(
        async () => (await (await fetch('/api/v1/harness/profiles')).json())[0].revision,
      ),
    ).toBe(2);
    await expect(
      page.getByRole('combobox', { name: 'Skill mode writing', exact: true }),
    ).toContainText('Mandatory · every turn');
    await page.getByRole('button', { name: 'Save Harness', exact: true }).click();
    await expect(page.getByTestId('harness-status')).toContainText('Saved revision 3');
    const effective = await page.evaluate(async () => {
      const profile = (await (await fetch('/api/v1/harness/profiles')).json()).find(
        (p: { name: string }) => p.name === 'Evidence writer',
      );
      const { csrfToken } = await (await fetch('/api/v1/session')).json();
      return (
        await fetch('/api/v1/harness/preview', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
          body: JSON.stringify({
            binding: { profileId: profile.profileId, revision: profile.revision },
            projectId: 'default',
          }),
        })
      ).json();
    });
    expect(effective.sections[0]?.text).toContain('Always cite the revised source.');

    await page.goto(`${corral.server.url}/settings/skills`);
    const currentWriting = page
      .getByRole('row')
      .filter({ has: page.getByRole('button', { name: /^writing/ }) })
      .filter({ hasNotText: 'New version available' });
    await currentWriting.getByRole('button').click();
    await expect(page.getByRole('link', { name: 'Evidence writer · r3' })).toBeVisible();
    await page.getByRole('button', { name: 'Archive', exact: true }).click();
    await confirm.getByRole('button', { name: 'Confirm', exact: true }).click();
    await page.getByRole('switch', { name: 'Show archived items' }).click();
    await page
      .getByRole('row')
      .filter({ hasText: 'Archived' })
      .getByRole('button', { name: /^writing/ })
      .click();
    await expect(page.getByRole('button', { name: 'Restore', exact: true })).toBeVisible();
    await expect(
      page.getByRole('combobox', { name: 'Configure usage for', exact: true }),
    ).toHaveCount(0);
    await page.getByRole('button', { name: 'Restore', exact: true }).click();
    await page.reload();
    await currentWriting.getByRole('button').click();
    await expect(page.getByRole('link', { name: 'Evidence writer · r3' })).toBeVisible();
    await expect(page.getByText('Always cite the revised source.', { exact: false })).toBeVisible();

    expect(corral.errors).toHaveLength(1);
    expect(corral.errors[0]).toContain('500');
  } finally {
    rmSync(source, { recursive: true, force: true });
  }
});
