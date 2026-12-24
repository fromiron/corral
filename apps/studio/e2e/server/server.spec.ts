import type { Page } from '@playwright/test';
import { openExecutionTrace } from '../run-fixtures.ts';
import { lastRunSucceeded, newConversation, requestBox } from '../workbench.ts';
import { expect, test } from './harness.ts';

async function startChat(page: Page) {
  await newConversation(page);
  await requestBox(page).fill('Prepare a release plan.');
  await requestBox(page).press('Enter');
  await expect(page.locator('article[data-testid^="entry-"]')).toHaveCount(1);
}
test('a run on the local server finishes and survives a reload', async ({ page, corral }) => {
  await corral.open('/');
  await expect(page.getByTestId('sidebar-connection')).toHaveText('Simulated');
  await startChat(page);
  await expect(lastRunSucceeded(page)).toBeVisible();
  const run = corral.server.coordinator.listRuns()[0];
  if (!run) throw new Error('The request was not recorded.');
  await openExecutionTrace(page);
  await page.reload();
  const views = page.getByRole('tablist', { name: 'Run views', exact: true });
  await expect(views.getByRole('tab', { name: 'Overview', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(views.getByRole('tab', { name: 'Relationships', exact: true })).toHaveCount(0);
  await expect(views.getByRole('tab', { name: 'Results', exact: true })).toHaveCount(0);
  await page.getByRole('banner').getByRole('button', { name: 'Trace', exact: true }).click();
  await expect(page.getByTestId('chat-result')).toContainText('(main) turn 2');
  expect(corral.errors).toEqual([]);
});
test.describe('slow replies', () => {
  test.use({ replyDelayMs: 2000 });

  test('a steer sent over HTTP reaches the next request', async ({ page, corral }) => {
    await corral.open('/');
    await startChat(page);
    const box = requestBox(page);
    await expect(page.getByTestId('composer-destination')).toHaveText(
      'Message the agent working on this request',
    );
    await box.fill('Use primary sources only.');
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
    await box.press('Enter');
    const instruction = page.getByTestId('entry-status').last();
    await expect(instruction).toContainText('Waiting for the next step');
    await expect(instruction).toContainText(/^Read/, { timeout: 10000 });
    await expect(lastRunSucceeded(page)).toBeVisible();
    const run = corral.server.coordinator.listRuns()[0];
    if (!run) throw new Error('The request was not recorded.');
    const coordinator = corral.server.coordinator;
    const version = coordinator.getSnapshot(run.runId).projection.output?.artifactVersionIds[0];
    if (!version) throw new Error('The answer was not recorded.');
    expect(coordinator.getArtifactText(run.runId, version)).toContain('Use primary sources only.');
    expect(corral.errors).toEqual([]);
  });

  test('a run cut off by a server restart shows as interrupted, not re-run', async ({
    page,
    corral,
  }) => {
    await corral.open('/');
    await startChat(page);
    const runPath = '/runs/' + corral.server.coordinator.listRuns()[0]?.runId;
    await corral.restart();
    await corral.open(runPath);
    await expect(page.getByTestId('chat-timeline')).toContainText('Interrupted');
    await openExecutionTrace(page);
    await expect(page.getByTestId('run-status')).toContainText('Interrupted');
    // Nothing runs after the restart: the status stays and no output appears.
    await page.waitForTimeout(2500);
    await expect(page.getByTestId('run-status')).toContainText('Interrupted');
    await expect(page.getByTestId('run-output')).toHaveCount(0);
  });
});

async function policyViolations(page: Page): Promise<string[]> {
  const violations: string[] = [];
  await page.exposeFunction('reportViolation', (text: string) => violations.push(text));
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      (window as unknown as { reportViolation(t: string): void }).reportViolation(
        `${event.violatedDirective} ${event.blockedURI} ${event.sourceFile}:${event.lineNumber}:${event.columnNumber}`,
      );
    });
  });
  return violations;
}

test('Studio works under the strict CSP, and a tab without a session says so', async ({
  page,
  corral,
}) => {
  const violations = await policyViolations(page);
  await corral.open('/');
  await startChat(page);
  await expect(lastRunSucceeded(page)).toBeVisible();
  await expect(page.getByTestId('chat-timeline')).toContainText('(main) turn 2');
  expect(violations).toEqual([]);
  expect(page.url()).not.toContain('bootstrap');

  // A second browser profile with the plain address has no session.
  const other = await page.context().browser()?.newPage();
  if (!other) throw new Error('no browser');
  await other.goto(corral.server.url);
  await expect(other.getByRole('alert')).toContainText('Connect to the local server.');
  await other.close();
});

test('every bundled monospace face loads under the strict CSP', async ({ page, corral }) => {
  const violations = await policyViolations(page);
  await corral.open('/');
  await expect(page.getByRole('banner')).toBeVisible();
  // One character from each declared range: Latin, Latin Extended, Cyrillic, Cyrillic Extended,
  // Greek, Vietnamese, and a box-drawing character from the second family. A small subset the
  // build inlines as data would be refused by `font-src`.
  const statuses = await page.evaluate(async () => {
    const sample = 'a \u0101 \u044f \u0460 \u03b1 \u1ec7 \u2502';
    const probe = document.createElement('code');
    probe.textContent = sample;
    document.body.append(probe);
    await document.fonts.load('14px "JetBrains Mono", "Geist Mono"', sample).catch(() => undefined);
    await document.fonts.ready;
    probe.remove();
    return [...document.fonts]
      .filter((face) => /JetBrains Mono|Geist Mono/.test(face.family))
      .map((face) => `${face.family.replaceAll('"', '')} ${face.status}`);
  });
  expect(statuses).toEqual([...Array(6).fill('JetBrains Mono loaded'), 'Geist Mono loaded']);
  expect(violations).toEqual([]);
});
