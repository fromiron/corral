import { defaultReply } from '@corral/testkit';
import type { Page } from '@playwright/test';
import {
  closePanel,
  maximizePanel,
  newConversationFromShortcut,
  openLibrary,
  openPanelTab,
  openProject,
  panelContent,
  requestBox,
  restorePanel,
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
test('the first request survives a library visit and stays editable in a new conversation', async ({
  page,
  corral,
}) => {
  await corral.open('/');
  const starter = page.getByRole('textbox', { name: 'First request', exact: true });
  await starter.fill('Keep this request through a library visit');
  await openLibrary(page, 'Skills');
  await openProject(page, 'My project');
  await expect(starter).toHaveValue('Keep this request through a library visit');
  await newConversationFromShortcut(page);
  await expect(request(page)).toHaveValue('Keep this request through a library visit');
  await request(page).fill('');
  await page.reload();
  await expect(request(page)).toHaveValue('');
  expect(corral.server.coordinator.listRuns()).toHaveLength(0);
});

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
  test.afterEach(() => firstReply.open());
  test('UX-015-02 a queued instruction updates to delivered without leaving the conversation', async ({
    page,
    corral,
  }) => {
    await session(page, corral);
    await request(page).fill('Draft a release plan');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(request(page)).toHaveAccessibleDescription(
      'Message the agent working on this request',
    );
    await request(page).fill('Separate verified facts from remaining checks.');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    const runId = corral.server.coordinator.listRuns()[0]?.runId;
    expect(runId).toBeTruthy();
    const status = () =>
      Object.values(corral.server.coordinator.getSnapshot(runId as string).projection.directives)[0]
        ?.status;
    await expect.poll(status).toBe('queued');
    const line = page.getByTestId('entry-status').last();
    await expect(line).toContainText('Waiting for the next step');
    firstReply.open();
    await expect.poll(status).toBe('delivered');
    await expect(line).toContainText(/^Read/);
    expect(
      Object.values(corral.server.coordinator.getSnapshot(runId as string).projection.directives),
    ).toHaveLength(1);
  });
});

test.describe('long multi-agent output', () => {
  test.use({
    investigations: true,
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

test('the first request remains traceable after ten more messages without a duplicate result', async ({
  page,
  corral,
}) => {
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
    await expect(timeline(page).getByTestId('run-card-' + completed.runId)).toContainText(
      'Completed',
    );
    await expect(request(page)).toHaveAccessibleDescription(
      'Send to: new run in this conversation · new request',
    );
  }
  await openPanelTab(page, 'Trace');
  await page.locator('[data-trace-requests]').click();
  const history = page.getByRole('menu', { name: 'Request history' }).getByRole('menuitem');
  await expect(history).toHaveCount(11);
  await expect(history.last()).toContainText('Result 1');
  if (!firstResult) throw new Error('Expected the initial answer');
  await history.last().click();
  await expect.poll(() => new URL(page.url()).searchParams.get('run')).toBe(firstResult.runId);
  const trace = panelContent(page, 'Trace');
  await expect(trace.getByRole('button', { name: 'answer v1', exact: true })).toHaveCount(0);
  const source = timeline(page).getByTestId('run-card-' + firstResult.runId);
  await timeline(page).hover();
  await page.mouse.wheel(0, -10000);
  await expect(source.getByTestId('chat-result')).toContainText(firstResult.body);
  const firstVersion = corral.server.coordinator.getSnapshot(firstResult.runId).projection.output
    ?.artifactVersionIds[0];
  expect(firstVersion).toBe(firstResult.versionId);
  await trace
    .getByTestId('run-record')
    .getByRole('button', { name: /^Assistant/ })
    .click();
  await expect(trace.getByTestId('run-side')).toContainText(firstResult.body);
  await expect(page.getByRole('tab', { name: 'Trace', exact: true })).toHaveCount(1);
});
