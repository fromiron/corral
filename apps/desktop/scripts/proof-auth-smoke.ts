import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { type ElectronApplication, expect, type Page } from '@playwright/test';
import { selectPanelTab, sessionPanel } from '../../studio/e2e/workbench.ts';

export const signedInService = `require('node:http').createServer((req,res)=>{
 if(req.headers.cookie!=='demo_auth=ephemeral-test-only'||req.headers['x-corral-preview'])return res.writeHead(401).end();
 res.setHeader('content-type','text/html').end('<h1>Account</h1><script>if(localStorage.getItem("demo_key")==="ready")document.body.append(Object.assign(document.createElement("button"),{textContent:"Sign out"}));</script>');
}).listen(Number(process.env.PORT),process.env.HOST);`;

export async function signedInCapture(application: ElectronApplication, page: Page) {
  const resources = await application.evaluate(() => process.resourcesPath);
  const exe = join(resources, 'runtime', process.platform === 'win32' ? 'node.exe' : 'node');
  const command =
    process.platform === 'win32'
      ? `& '${exe.replaceAll("'", "''")}' signed-in.cjs`
      : `'${exe.replaceAll("'", "'\\''")}' signed-in.cjs`;
  const configured = await page.evaluate(async (command) => {
    const { csrfToken } = await (await fetch('/api/v1/session')).json();
    const url = '/api/v1/harness/projects/default/tools';
    const tools = await (await fetch(url)).json();
    return (
      await fetch(url, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
        body: JSON.stringify({
          expectedRevision: tools?.revision ?? 0,
          config: {
            checks: [],
            lspServers: [],
            previewServices: [{ id: 'test-app', command }],
            visualScenarios: [
              {
                scenarioId: 'account',
                name: 'Local account',
                serviceCommandId: 'test-app',
                revision: 1,
                route: '/',
                viewports: [{ width: 480, height: 240, label: 'Small' }],
                themes: ['light'],
                readiness: { kind: 'text', value: 'Account', timeoutMs: 5000 },
              },
            ],
          },
        }),
      })
    ).ok;
  }, command);
  assert(configured, 'the test-only scenario was registered');
  const server = createServer((_req, res) => {
    res.setHeader('set-cookie', 'demo_auth=ephemeral-test-only; HttpOnly; Path=/; SameSite=Strict');
    res
      .setHeader('content-type', 'text/html')
      .end(
        '<title>Fixture login</title><button>Sign out</button><script>localStorage.setItem("demo_key","ready")</script>',
      );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    assert(address && typeof address !== 'string');
    const entry = 'http://127.0.0.1:' + address.port;
    const panel = sessionPanel(page);
    await panel.getByRole('button', { name: 'Open in panel', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Browser', exact: true }).click();
    const browser = panel.locator('[data-slot="browser-tab"]:visible');
    const url = browser.getByRole('textbox', { name: 'Address', exact: true });
    await url.fill(entry);
    await url.press('Enter');
    await expect(browser.getByRole('button', { name: 'Reload', exact: true })).toBeEnabled();
    await expect
      .poll(() =>
        application
          .context()
          .pages()
          .some((item) => item.url() === entry + '/'),
      )
      .toBe(true);
    await browser.getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Save test sign-in', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Save test sign-in', exact: true });
    await dialog.getByLabel('Text visible only when signed in').fill('Sign out');
    await dialog.getByLabel('Cookie names').fill('demo_auth');
    await dialog.getByLabel('localStorage keys').fill('demo_key');
    await dialog.getByRole('button', { name: 'Save test sign-in' }).click();
    await expect(dialog.getByRole('status')).toContainText('Saved on this device', {
      timeout: 15000,
    });
    await dialog.getByRole('button', { name: 'Done' }).click();
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  await selectPanelTab(page, 'Changes');
  await page
    .getByRole('complementary', { name: 'Evidence', exact: true })
    .getByRole('button', { name: /^Visual comparison\b/, expanded: false })
    .click();
  const block = page.getByTestId('brief-visual');
  await block.getByRole('button', { name: 'Capture signed in' }).click({ timeout: 15000 });
  await expect(block.getByText(/Private · Excluded/)).toBeVisible({ timeout: 45000 });
  await expect(block.locator('img').first()).toBeVisible();
  await block.getByRole('button', { name: 'Forget sign-in' }).click();
  await expect(block.getByRole('button', { name: 'Capture signed in' })).toHaveCount(0);
  await expect(block.getByText(/Private · Excluded/)).toBeVisible();
  console.log('Private test sign-in, independent Base and Head captures and revocation passed.');
}
