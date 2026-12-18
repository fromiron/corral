import { defaultReply } from '@corral/testkit';
import type { Page } from '@playwright/test';
import { prepareInvestigation } from '../playbook.ts';
import {
  closePanel,
  maximizePanel,
  newConversationFromShortcut,
  openActivity,
  openConversationDetails,
  openLibrary,
  openPanelTab,
  openProject,
  panelContent,
  requestBox,
  restorePanel,
  runControls,
  selectPanelTab,
  showResults,
} from '../workbench.ts';
import { expect, type Harness, test } from './harness.ts';

const request = requestBox;
const timeline = (page: Page) => page.getByTestId('chat-timeline');

async function openResultsList(page: Page) {
  await openPanelTab(page, 'Results');
  return panelContent(page, 'Results');
}

async function session(page: Page, corral: Harness) {
  await corral.open('/');
  await newConversationFromShortcut(page);
}
test('UX-015-01 new-session drafts survive a library visit and become an editable first request', async ({
  page,
  corral,
}) => {
  await corral.open('/');
  const project = page.url();
  const details = await openConversationDetails(page);
  await details
    .getByRole('textbox', { name: 'Purpose', exact: true })
    .fill('Keep this purpose through a library visit');
  await page.keyboard.press('Escape');
  await expect(details).toBeHidden();
  await openLibrary(page, 'Playbooks');
  await openProject(page, 'My project');
  await expect(page).toHaveURL(project);
  await openConversationDetails(page);
  await expect(details.getByRole('textbox', { name: 'Purpose', exact: true })).toHaveValue(
    'Keep this purpose through a library visit',
  );
  await page.keyboard.press('Escape');
  let release!: () => void,
    entered!: () => void,
    creates = 0;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const committed = new Promise<void>((resolve) => {
    entered = resolve;
  });
  await page.route('**/api/v1/sessions', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    creates++;
    const response = await route.fetch();
    entered();
    await held;
    await route.fulfill({ response });
  });
  const finished = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/v1/sessions') && response.request().method() === 'POST',
  );
  // With saved details the sidebar's New conversation shows them before starting.
  await page
    .getByTestId('app-sidebar')
    .getByRole('link', { name: 'New conversation', exact: true })
    .click();
  await expect(details.getByRole('textbox', { name: 'Purpose', exact: true })).toHaveValue(
    'Keep this purpose through a library visit',
  );
  await details.getByRole('button', { name: 'Start chat', exact: true }).click();
  await committed;
  await expect(details.getByRole('textbox', { name: 'Purpose', exact: true })).toBeDisabled();
  await expect(details.getByRole('button', { name: 'Start chat', exact: true })).toBeDisabled();
  // The details dialog is modal, so settings opens from its shortcut while the start is pending.
  await page.keyboard.press('Control+,');
  await page
    .getByRole('dialog', { name: 'Settings', exact: true })
    .getByRole('link', { name: 'Shortcuts', exact: true })
    .click();
  release();
  await finished;
  await page.getByRole('button', { name: 'Close settings', exact: true }).click();
  await expect(page).toHaveURL(/\/projects\/default$/);
  expect(creates).toBe(1);
  await expect(
    page
      .getByTestId('app-sidebar')
      .getByRole('link', { name: /^Keep this purpose through a library visit/ }),
  ).toHaveCount(1);
  await page
    .getByTestId('app-sidebar')
    .getByRole('link', { name: /^Keep this purpose through a library visit/ })
    .click();
  await expect(request(page)).toHaveValue('Keep this purpose through a library visit');
  expect(corral.server.coordinator.listRuns()).toHaveLength(0);
  await expect(page.locator('[data-slot="composer-send-menu"]')).toHaveCount(0);
  await request(page).fill('');
  await page.reload();
  await expect(request(page)).toHaveValue('');
  expect(corral.server.coordinator.listRuns()).toHaveLength(0);
});

// The first reply waits until Pause is pressed, so the run pauses at the boundary after
// it with its next request still to come, however long the steps to Pause take.
const firstReply = { open: () => {}, opened: Promise.resolve(), used: false };

test.describe('instruction delivery', () => {
  test.use({
    agentReply: {
      reply: defaultReply,
      beforeReply: async () => {
        if (firstReply.used) return;
        firstReply.used = true;
        await firstReply.opened;
      },
    },
  });
  test.beforeEach(() => {
    firstReply.used = false;
    firstReply.opened = new Promise<void>((resolve) => {
      firstReply.open = resolve;
    });
  });
  test('UX-015-02 a queued instruction updates to delivered without leaving the conversation', async ({
    page,
    corral,
  }) => {
    await session(page, corral);
    await request(page).fill('Draft a release plan');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    // The run's controls are in the activity bar's panel.
    await openActivity(page);
    await runControls(page).getByRole('button', { name: 'Pause', exact: true }).click();
    firstReply.open();
    await expect(
      runControls(page).getByRole('button', { name: 'Resume', exact: true }),
    ).toBeVisible();
    await expect(timeline(page).getByText('Working…', { exact: true })).toHaveCount(0);
    // The sidebar row names its latest run's state through its mark.
    await expect(
      page.getByTestId('app-sidebar').getByRole('link', { name: /^Draft a release plan Paused/ }),
    ).toBeVisible();
    // While a run is active Send joins it: the instruction is read at its next model request
    // (composer-flow.md "전송").
    await request(page).fill('Separate verified facts from remaining checks.');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    const runId = corral.server.coordinator.listRuns()[0]?.runId;
    expect(runId).toBeTruthy();
    const status = () =>
      Object.values(corral.server.coordinator.getSnapshot(runId as string).projection.directives)[0]
        ?.status;
    await expect.poll(status).toBe('queued');
    // The message's meta line says it waits before the run resumes (the reproduced stale-state
    // bug), then follows the run's record to read. Resume is in the activity bar's panel.
    const line = page.getByTestId('entry-status').last();
    await expect(line).toContainText('Waiting to join');
    await openActivity(page);
    await runControls(page).getByRole('button', { name: 'Resume', exact: true }).click();
    await expect.poll(status).toBe('delivered');
    await expect(line).toContainText(/^Read/);
    expect(
      Object.values(corral.server.coordinator.getSnapshot(runId as string).projection.directives),
    ).toHaveLength(1);
  });
});

test.describe('long multi-agent output', () => {
  test.use({
    agentReply: {
      reply: () =>
        `# Release plan\n\n${'long-reference-'.repeat(250)}\n\n${'A recorded result.\n\n'.repeat(80)}`,
      beforeReply: async (turn, input) => {
        if (input.purpose === 'main' && turn === 2)
          throw new Error('The synthesis failed after reading the investigation results.');
      },
    },
  });
  test('UX-015-03/04/05 failed work exposes its reason and every investigation result', async ({
    page,
    corral,
  }) => {
    // Every version of the run is checked in its Results view, which takes longer.
    test.setTimeout(60_000);
    await session(page, corral);
    await prepareInvestigation(page);
    await request(page).fill('Investigate the release plan.');
    await request(page).press('Enter');
    await expect.poll(() => corral.server.coordinator.listRuns()[0]?.status).toBe('failed');
    const runId = corral.server.coordinator.listRuns()[0]?.runId;
    if (!runId) throw new Error('Expected a failed request.');
    // The run row's head says the run failed; the end of its body says why.
    await expect(
      timeline(page).locator(`[data-chat-part="head"] [data-presence-label="run:${runId}"]`),
    ).toHaveText('Failed', { timeout: 20000 });
    const projection = corral.server.coordinator.getSnapshot(runId).projection;
    expect(
      Object.values(projection.executions).filter(
        (e) => e.purpose === 'inspect' && e.status === 'succeeded',
      ),
    ).toHaveLength(2);
    await expect(timeline(page).getByTestId('turn-end')).toContainText('failed');
    const bounds = await timeline(page).evaluate((e) => ({
      width: e.clientWidth,
      content: e.scrollWidth,
    }));
    expect(bounds.content).toBeLessThanOrEqual(bounds.width);
    const panel = await openResultsList(page);
    await expect(panel).toContainText('Partial results');
    await expect(panel.getByText('No results yet.')).toHaveCount(0);
    const partial = panel.getByRole('button', { name: /^Partial results / });
    const artifacts = Object.values(projection.artifacts);
    // Each partial result the session lists is named `{name} vN · Run #1 · {step} · execution N`.
    const listed = (
      await partial.evaluateAll((buttons) =>
        buttons.map((button) => button.getAttribute('aria-label') ?? ''),
      )
    ).map((label) => {
      const artifact = artifacts.find(
        (item) =>
          label.startsWith(`Partial results ${item.name} v${item.version} · `) &&
          label.endsWith(
            ` · execution ${projection.executionOrder.indexOf(item.authorExecutionId) + 1}`,
          ),
      );
      if (!artifact) throw new Error(`The listed partial result ${label} is not in the run`);
      return artifact;
    });
    expect(listed.length).toBeGreaterThan(0);
    await partial.first().click();
    const monitor = page.getByTestId('run-monitor');
    const partialReader = monitor.getByTestId('run-document');
    await expect
      .poll(() => new URL(page.url()).searchParams.get('result'))
      .toBe(listed[0]?.artifactVersionId);
    await expect(partialReader.getByTestId('result-body')).toBeVisible();
    await partialReader.getByRole('button', { name: 'Back to work', exact: true }).click();
    await expect(partialReader).toBeHidden();
    await maximizePanel(page);
    const versions = (await showResults(page)).getByRole('table', { name: 'Results', exact: true });
    await expect(versions).toBeVisible();
    for (const artifact of artifacts) {
      const execution = projection.executions[artifact.authorExecutionId];
      const row = versions.locator(`[data-result-version="${artifact.artifactVersionId}"]`);
      await expect(row).toContainText(artifact.name);
      await expect(row).toContainText(`v${artifact.version}`);
      await expect(row).toContainText(execution?.name ?? '');
      await expect(row).toContainText(`Attempt ${execution?.attemptNo}`);
    }
    await restorePanel(page);
    const partials = monitor
      .getByTestId('run-summary')
      .getByRole('region', { name: 'Partial results', exact: true });
    // Every partial result the session listed also opens beside the conversation.
    for (const artifact of listed) {
      const version = `${artifact.name} v${artifact.version}`;
      const duplicate = artifacts.some(
        (other) =>
          other !== artifact && other.name === artifact.name && other.version === artifact.version,
      );
      const author = projection.executionOrder.indexOf(artifact.authorExecutionId) + 1;
      const open = partials
        .getByRole('button', {
          name: duplicate ? `${version} · execution ${author}` : version,
          exact: true,
        })
        .and(partials.locator(`[data-result-version="${artifact.artifactVersionId}"]`));
      await expect(open).toHaveCount(1);
      await open.click();
      await expect
        .poll(() => new URL(page.url()).searchParams.get('artifact'))
        .toBe(artifact.artifactVersionId);
      await expect(
        monitor.getByRole('region', {
          name: `${artifact.name} · Version ${artifact.version}`,
          exact: true,
        }),
      ).toBeVisible();
      await monitor
        .getByTestId('artifact-viewer')
        .getByRole('button', { name: 'Close', exact: true })
        .click();
      await expect(partials).toBeVisible();
    }

    // A failed reload must not claim that completed work has no artifacts.
    await closePanel(page);
    await page.route('**/api/v1/runs/*/snapshot', (route) => route.abort());
    await openResultsList(page);
    await page.reload();
    await expect(panel.getByRole('alert')).toBeVisible();
    await expect(panel.getByText('No results yet.')).toHaveCount(0);
    await page.unroute('**/api/v1/runs/*/snapshot');
    await panel.getByRole('button', { name: 'Try again' }).click();
    await expect(panel).toContainText('Partial results');
  });
});

test('UX-015-04 older results remain reachable after ten runs', async ({ page, corral }) => {
  test.setTimeout(60000);
  await session(page, corral);
  let firstResult: { runId: string; versionId: string; body: string } | undefined;
  for (let index = 0; index < 11; index++) {
    const previous = new Set(corral.server.coordinator.listRuns().map((run) => run.runId));
    await request(page).fill(`Result ${index + 1}`);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect
      .poll(
        () =>
          corral.server.coordinator.listRuns().filter((run) => run.status === 'succeeded').length,
      )
      .toBe(index + 1);
    const completed = corral.server.coordinator.listRuns().find((run) => !previous.has(run.runId));
    if (!completed) throw new Error('Expected the newly completed run');
    if (index === 0) {
      const { projection } = corral.server.coordinator.getSnapshot(completed.runId);
      const versionId = projection.output?.artifactVersionIds[0];
      if (!versionId) throw new Error('Expected the first run to have a final result');
      const body = corral.server.coordinator.getArtifactText(completed.runId, versionId);
      if (!body) throw new Error('Expected the first run to have a final result body');
      firstResult = { runId: completed.runId, versionId, body };
    }
    // Wait for this run in the UI before composing again; a backend completion alone can
    // still leave the composer observing the previous active run and queue the request.
    // Run cards are named by their number in the session; a new run is said only in the
    // request box's description.
    await expect(
      timeline(page).getByRole('region', { name: `Run #${index + 1}`, exact: true }),
    ).toContainText('Completed');
    await expect(request(page)).toHaveAccessibleDescription(
      'Send to: new run in this conversation · new request',
    );
  }
  const panel = await openResultsList(page);
  const first = panel.getByRole('region', { name: 'Run #1', exact: true });
  await expect(first).toHaveCount(0);
  await panel.getByRole('button', { name: 'Show 1 earlier runs' }).click();
  if (!firstResult) throw new Error('Expected the first run result to be recorded');
  await first.getByRole('button', { name: 'Run #1', exact: true }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get('run')).toBe(firstResult.runId);

  await selectPanelTab(page, 'Results');
  await first
    .getByRole('button', {
      name: 'Final results answer v1 · Run #1 · Assistant · execution 1',
      exact: true,
    })
    .click();
  await expect
    .poll(() => {
      const { searchParams } = new URL(page.url());
      return { run: searchParams.get('run'), result: searchParams.get('result') };
    })
    .toEqual({ run: firstResult.runId, result: firstResult.versionId });
  const reader = panelContent(page, 'Run #1').getByTestId('run-document');
  await reader.getByRole('tab', { name: 'Source', exact: true }).click();
  await expect
    .poll(() => reader.getByTestId('result-body').locator('pre').textContent())
    .toBe(firstResult.body);
});
