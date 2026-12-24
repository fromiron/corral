import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fauxAssistantMessage, fauxToolCall } from '@corral/server/testing';
import type { Page } from '@playwright/test';
import { oauthFixture } from '../../../server/test/fixtures/mcp-oauth.ts';
import { lastRunSucceeded, maximizePanel, requestBox } from '../workbench.ts';
import { expect, type Harness, test } from './harness.ts';

function readDocs(corral: Harness, name: string) {
  corral.fake!.setResponses([
    fauxAssistantMessage([fauxToolCall('tool_search', { query: name, limit: 1 })], {
      stopReason: 'toolUse',
    }),
    fauxAssistantMessage([fauxToolCall(name, {})], { stopReason: 'toolUse' }),
    fauxAssistantMessage('Found in the project docs.'),
  ]);
}

function initializeRepository(source: string) {
  execFileSync('git', ['init', '-q', source]);
  execFileSync('git', [
    '-C',
    source,
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    'commit',
    '--allow-empty',
    '-qm',
    'fixture',
  ]);
}

test.use({ live: true, codexLogin: true });
test('adds an MCP server from one field, completes local OAuth and pins the selected tools in the request', async ({
  page,
  corral,
}) => {
  const source = mkdtempSync(join(tmpdir(), 'corral-mcp-ui-'));
  const fixture = await oauthFixture();
  try {
    initializeRepository(source);
    // A loaded document can precede completion of the asynchronous session bootstrap.
    await page.route('**/api/v1/session', async (route) => {
      if (route.request().method() === 'POST')
        await new Promise((resolve) => setTimeout(resolve, 500));
      await route.fallback();
    });
    await corral.open('/settings/mcp?projectId=missing');
    await expect(page.getByRole('button', { name: 'Add', exact: true })).toHaveCount(0);
    await page.getByRole('combobox', { name: 'Settings for', exact: true }).click();
    await page.getByRole('option', { name: 'My project', exact: true }).click();
    await expect(page).toHaveURL(/settings=mcp&settingsProject=default/);
    await page.evaluate(async (source) => {
      const { csrfToken } = await (await fetch('/api/v1/session')).json();
      for (const [method, body] of [['PUT', { path: source }]] as const) {
        const response = await fetch('/api/v1/projects/default/workspace', {
          method,
          headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
          body: JSON.stringify(body),
        });
        if (!response.ok) throw new Error(`setup ${method}: ${response.status}`);
      }
    }, source);
    await page.reload();
    // One field adds the server (plan §4, 1-7); its name and sign-in are set by editing it.
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    const adding = page.locator('[role="dialog"]:not([data-settings-dialog])');
    await adding.getByLabel('Server URL or command', { exact: true }).fill(fixture.url);
    await adding.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(adding).toHaveCount(0);
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.getByLabel('Server name', { exact: true }).fill('Local docs');
    await page.getByRole('combobox', { name: 'MCP authentication', exact: true }).click();
    await page.getByRole('option', { name: 'OAuth', exact: true }).click();
    await page.getByLabel('OAuth scopes', { exact: true }).fill('docs:read');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.locator('[role="dialog"]:not([data-settings-dialog])')).toHaveCount(0);
    // Adding the server is the consent (plan §4, 1-7): no launch review comes before sign-in.
    await expect(page.getByLabel('Enabled for this project', { exact: true })).toBeChecked();
    await page.getByRole('button', { name: 'Sign in to Local docs', exact: true }).click();
    const popup = page.waitForEvent('popup');
    await page.getByRole('link', { name: 'Continue sign-in', exact: true }).click();
    const callback = await popup;
    // The saved add's one state line says the server is ready once its credentials are saved.
    const details = page.getByRole('region', { name: 'Item details', exact: true });
    await expect(details.getByRole('status')).toHaveText('Ready for the next run');
    await expect(
      details.getByRole('button', { name: 'Sign out of Local docs', exact: true }),
    ).toBeVisible();
    await callback.close();
    await page
      .getByRole('button', { name: 'Test connection & discover tools', exact: true })
      .click();
    await expect(page.getByText(/Connection checked at/)).toBeVisible();
    expect(fixture.mcpCalls).toBe(0);
    await page.goto(`${corral.server.url}/settings/harness?projectId=default`);
    await page.getByRole('button', { name: 'New Harness', exact: true }).click();
    await page.getByLabel('Harness name', { exact: true }).fill('MCP writer');
    await page.getByRole('combobox', { name: 'Policy', exact: true }).click();
    await page.getByRole('option', { name: 'Trusted native extensions', exact: true }).click();
    await page.getByRole('button', { name: 'Save Harness', exact: true }).click();
    await expect(page.getByTestId('harness-status')).toContainText('Saved revision 1');
    // An added server carries its own receipt, so its details no longer link to the Harness
    // list; the Harness that pins it is chosen there.
    await page.getByRole('button', { name: 'MCP writer · r1', exact: true }).click();
    await page.getByRole('tab', { name: 'MCP servers', exact: true }).click();
    await page
      .getByRole('combobox', { name: 'Select MCP servers for this Harness', exact: true })
      .click();
    await page.getByRole('option', { name: 'Choose below', exact: true }).click();
    await page.getByLabel('Use MCP server Local docs', { exact: true }).check();
    await page
      .getByRole('button', { name: 'Test connection & discover tools', exact: true })
      .click();
    await page.getByLabel('echo', { exact: false }).check();
    expect(
      await page.evaluate(
        async () => (await (await fetch('/api/v1/harness/profiles')).json())[0].revision,
      ),
    ).toBe(1);
    await page.getByRole('button', { name: 'Save Harness', exact: true }).click();
    await expect(page.getByTestId('harness-status')).toContainText('Saved revision 2');
    const toolName = await page.evaluate(async () => {
      const config = await (await fetch('/api/v1/harness/projects/default/tools')).json();
      return `mcp__${config.mcpServers[0].id}__echo`;
    });
    readDocs(corral, toolName);
    const ids = await page.evaluate(async () => {
      const { csrfToken } = await (await fetch('/api/v1/session')).json();
      const call = async (path: string, body: unknown) => {
        const response = await fetch(`/api/v1${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
          body: JSON.stringify(body),
        });
        if (!response.ok) throw new Error(`setup ${path}: ${response.status}`);
        return response.json();
      };
      const profiles = await (await fetch('/api/v1/harness/profiles')).json();
      const profile = profiles.find((p: { name: string }) => p.name === 'MCP writer');
      const session = await call('/sessions', { projectId: 'default', title: 'MCP work' });
      const sessionId = session.session.sessionId;
      await call(`/sessions/${sessionId}/worktree`, {});
      const started = await call('/runs', {
        schemaVersion: '0.1',
        commandId: 'mcp-run',
        choice: { modelProfile: 'model-b' },
        brief: 'Read the project docs.',
        harness: { profileId: profile.profileId, revision: profile.revision },
        sessionId,
        mode: 'live',
      });
      return { runId: started.runId };
    });
    await page.goto(`${corral.server.url}/runs/${ids.runId}?view=run`);
    // Beside the conversation the record does not say the run's state; the conversation does.
    await expect(lastRunSucceeded(page)).toBeVisible();
    expect(fixture.mcpCalls).toBe(1);
    await page.goto(`${corral.server.url}/settings/mcp?projectId=default`);
    await page.getByRole('button', { name: /^Local docs/ }).click();
    await details.getByRole('button', { name: 'Sign out of Local docs', exact: true }).click();
    await expect(
      details.getByRole('button', { name: 'Sign out of Local docs', exact: true }),
    ).toHaveCount(0);
    // Signed out, the details say so once and offer the sign-in again.
    await expect(details.getByRole('status')).toHaveText('Sign-in required');
    await expect(
      details.getByRole('button', { name: 'Sign in to Local docs', exact: true }),
    ).toBeEnabled();
    await details.getByRole('button', { name: 'Revoke launch trust', exact: true }).click();
    await expect(
      details.getByRole('button', { name: 'Revoke launch trust', exact: true }),
    ).toHaveCount(0);
    expect(corral.errors).toEqual([]);
  } finally {
    await fixture.close();
    rmSync(source, { recursive: true, force: true });
  }
});

test('the Applied Harness shows only the MCP tool and connection the project permits', async ({
  page,
  corral,
}) => {
  const fixture = await setupTools(page, corral);
  const { api, url, projectId, servers } = fixture;
  try {
    const selected = 'mcp__docs__echo';
    await api('/harness/profiles/investigation', 'PUT', {
      expectedRevision: 0,
      profile: {
        name: 'Investigation',
        policy: 'trusted-native',
        resources: [],
        allowedTools: [selected, 'mcp__docs__edit', 'mcp__archive__echo'],
        mcpServerIds: servers.map(({ id }) => id),
        startupCommands: [],
      },
    });
    const harness = { profileId: 'investigation', revision: 1 };
    await api('/harness/profiles/project_docs', 'PUT', {
      expectedRevision: 0,
      profile: {
        name: 'Project docs only',
        policy: 'trusted-native',
        resources: [],
        allowedTools: [selected],
        mcpServerIds: ['docs'],
        startupCommands: [],
      },
    });
    await api('/harness/defaults/project/' + projectId, 'PUT', {
      expectedRevision: 0,
      binding: { profileId: 'project_docs', revision: 1 },
    });
    expect(fixture.mcpCalls).toBe(0);
    readDocs(corral, selected);
    const { session } = await api('/sessions', 'POST', { projectId, title: 'Read docs' });
    await api(`/sessions/${session.sessionId}/worktree`, 'POST', {});
    const { runId } = await api('/runs', 'POST', {
      schemaVersion: '0.1',
      commandId: 'use-project-mcp',
      sessionId: session.sessionId,
      choice: { modelProfile: 'model-b' },
      brief: 'Read the project docs.',
      harness,
      mode: 'live',
    });
    await page.goto(`${url}/runs/${runId}?view=run`);
    await expect(lastRunSucceeded(page)).toBeVisible();
    expect(fixture.mcpCalls).toBe(1);
    await maximizePanel(page);
    await page.getByRole('button', { name: 'Run info', exact: true }).click();
    const connections = page.getByTestId('status-connections');
    await connections.getByRole('button', { name: /^Connections/ }).click();
    const applied = connections.getByTestId('harness-details');
    await applied.getByText('Applied Harnesses', { exact: true }).click();
    const main = applied.locator('section').filter({
      has: page.getByRole('heading', { name: 'Assistant · investigation · r1', exact: true }),
    });
    const allowed = main.getByText(/^Allowed tool names:/);
    await expect(allowed).toBeVisible();
    expect((await allowed.innerText()).match(/mcp__\w+/g)).toEqual([selected]);
    await expect(main.getByText('MCP connections: docs', { exact: true })).toBeVisible();
    expect(corral.errors).toEqual([]);
  } finally {
    await fixture.close();
  }
});

async function setupTools(page: Page, corral: Harness) {
  const source = mkdtempSync(join(tmpdir(), 'corral-project-mcp-'));
  const fixture = await oauthFixture();
  try {
    initializeRepository(source);
    await corral.open('/');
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

    // Only this project has the connections. The request profile is deliberately broader than the project.
    const { project } = await api('/projects', 'POST', { name: 'Issue investigation' });
    const projectId = project.projectId;
    const workspace = `/projects/${projectId}/workspace`;
    await api(workspace, 'PUT', { path: source });
    const tools = `/harness/projects/${projectId}`;
    const servers = [
      { id: 'docs', name: 'Project docs' },
      { id: 'archive', name: 'Project archive' },
    ];
    await api(`${tools}/tools`, 'PUT', {
      expectedRevision: 0,
      config: {
        checks: [],
        lspServers: [],
        mcpServers: servers.map((server) => ({
          ...server,
          enabled: true,
          transport: 'http',
          url: fixture.url,
          auth: { kind: 'bearer', credentialRef: `${server.id}_login` },
          exposure: 'direct',
          timeoutMs: 5000,
        })),
      },
    });
    for (const { id } of servers) {
      const path = `${tools}/mcp-servers/${id}`;
      const { fingerprint } = await api(`${path}/launch`);
      await api(`${path}/trust`, 'PUT', { fingerprint, trusted: true });
      await api(`${path}/auth`, 'POST', {
        action: 'bearer',
        fingerprint,
        token: 'fixture-access-0',
      });
    }
    return {
      api,
      url,
      projectId,
      servers,
      get mcpCalls() {
        return fixture.mcpCalls;
      },
      close: async () => {
        await fixture.close();
        rmSync(source, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await fixture.close();
    rmSync(source, { recursive: true, force: true });
    throw error;
  }
}

test('the source folder follows the selected agent policy and disabled MCP servers can be re-enabled', async ({
  page,
  corral,
}) => {
  const fixture = await setupTools(page, corral);
  try {
    const { api, url, projectId, servers } = fixture;
    await api('/external-agents', 'POST', {
      preset: 'custom',
      name: 'External runner',
      command: ['unprobed-runner'],
    });
    const { session } = await api('/sessions', 'POST', { projectId, title: 'External tools' });
    const path = `/harness/projects/${projectId}/tools`;
    const tools = await api(path);
    await api(path, 'PUT', {
      expectedRevision: tools.revision,
      config: {
        checks: [],
        lspServers: [],
        mcpServers: servers.map(({ id }) => ({
          ...tools.mcpServers.find((server: { id: string }) => server.id === id),
          enabled: false,
        })),
      },
    });
    await page.goto(`${url}/sessions/${session.sessionId}`);
    const place = page.getByRole('combobox', { name: 'Where the next request runs' });
    await place.click();
    await expect(page.getByRole('option', { name: /^Source folder/ })).toContainText(
      'commands can change it',
    );
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: /^Model: / }).click();
    await page.getByRole('option', { name: /^External runner/ }).click();
    await page.keyboard.press('Escape');
    await place.click();
    await expect(page.getByRole('option', { name: /^Source folder/ })).toContainText(
      'external agent controls file access',
    );
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Add to request', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Request tools' }).click();
    const dialog = page.getByRole('dialog', { name: 'Request tools' });
    await expect(dialog).toContainText('Enable a connection in Settings → MCP servers.');
    await expect(dialog.getByRole('group')).toHaveCount(0);
    expect(fixture.mcpCalls).toBe(0);
  } finally {
    await fixture.close();
  }
});

test('an external agent receives only the tool explicitly selected for this request', async ({
  page,
  corral,
}) => {
  const fixture = await setupTools(page, corral);
  try {
    const { api, url, projectId } = fixture;
    await api('/external-agents', 'POST', {
      preset: 'custom',
      name: 'External runner',
      command: ['unprobed-runner'],
    });
    const { session } = await api('/sessions', 'POST', { projectId, title: 'External docs' });
    await api(`/sessions/${session.sessionId}/worktree`, 'POST', {});
    await page.goto(`${url}/sessions/${session.sessionId}`);
    await page.getByRole('button', { name: /^Model: / }).click();
    await page.getByRole('option', { name: /^External runner/ }).click();
    await requestBox(page).fill('Find the page.');
    await page.getByRole('button', { name: 'Add to request', exact: true }).click();
    const tools = page.getByRole('menuitem', { name: 'Request tools' });
    await expect(tools).toBeVisible();
    await tools.click();
    const dialog = page.getByRole('dialog', { name: 'Request tools' });
    const docs = dialog.getByRole('group', { name: 'Project docs' });
    await docs.getByRole('button', { name: 'Test connection & discover tools' }).click();
    const read = docs.getByRole('checkbox', { name: /echo/i });
    await expect(read).not.toBeChecked();
    await read.click();
    await dialog.getByRole('button', { name: 'Apply once' }).click();
    await expect(page.getByTestId('request-tools')).toContainText('MCP');
    await page.reload();
    await expect(page.getByTestId('request-tools')).toContainText('MCP');
    await page.route(
      '**/api/v1/runs/prepare',
      (route) =>
        route.fulfill({
          json: {
            ready: false,
            problems: [
              { code: 'CAPABILITY_DENIED', field: 'mcpTools', message: 'Tool unavailable.' },
            ],
          },
        }),
      { times: 1 },
    );
    const preflight = page.waitForRequest('**/api/v1/runs/prepare');
    await requestBox(page).press('Enter');
    expect((await preflight).postDataJSON()).toMatchObject({
      mcpTools: [{ serverId: 'docs', name: 'mcp__docs__echo' }],
    });
    await expect(page.getByRole('alert').filter({ hasText: 'Tool unavailable.' })).toBeVisible();
    await page.getByTestId('request-tools').click();
    await page.getByRole('button', { name: 'Reset', exact: true }).click();
    await expect(page.getByTestId('request-tools')).toHaveCount(0);
    expect(fixture.mcpCalls).toBe(0);
    expect(corral.errors).toEqual([]);
  } finally {
    await fixture.close();
  }
});
