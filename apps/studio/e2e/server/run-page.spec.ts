import { linearCorral } from '@corral/testkit';
import definition from '../../../../examples/research-brief.corral.json' with { type: 'json' };
import approvalDefinition from '../../../../examples/research-team.corral.json' with {
  type: 'json',
};
import {
  activityBar,
  activityLine,
  closePanel,
  confirmStop,
  lastRunSucceeded,
  maximizePanel,
  newConversationFromShortcut,
  openLibraryTeams,
  openPanelTab,
  openResult,
  panelContent,
  panelTabNamed,
  panelToggle,
  requestBox,
  restorePanel,
  runGoing,
  selectSessionTeam,
  sendPlaceStop,
  sessionPanel,
  slash,
  stopConfirmation,
} from '../workbench.ts';
import { expect, test } from './harness.ts';

async function startRun(
  page: import('@playwright/test').Page,
  corral: { open(path?: string): Promise<void> },
  fixture: { definition: unknown; earlier?: number; projectName?: string } = { definition },
) {
  await corral.open('/');
  return page.evaluate(async ({ definition, earlier = 0, projectName }) => {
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
    const projectId: string = projectName
      ? (await call('/projects', { name: projectName })).project.projectId
      : 'default';
    const saved = await call('/corrals', { definition, projectId });
    const session = (
      await call('/sessions', {
        projectId,
        title: 'Run page fixture',
        corralId: saved.record.corralId,
      })
    ).session;
    // Refused requests before the run, long enough to wrap, so the conversation scrolls.
    for (let index = 0; index < earlier; index += 1)
      await call(`/sessions/${session.sessionId}/entries`, {
        intent: 'next',
        text: `Earlier request ${index + 1}. ${'Long enough to wrap over lines. '.repeat(3)}`,
        state: 'refused',
      });
    const started = await call('/runs', {
      schemaVersion: '0.1',
      commandId: 'run-page-fixture',
      sessionId: session.sessionId,
      corralId: saved.record.corralId,
      definitionRevision: saved.record.definitionRevision,
      mode: 'mock',
    });
    return {
      projectId,
      runId: started.runId as string,
      sessionId: session.sessionId as string,
      corralId: saved.record.corralId as string,
      definitionRevision: saved.record.definitionRevision as number,
    };
  }, fixture);
}

/** Starts one more simulated run in the session of a run `startRun` started. */
async function startAnotherRun(
  page: import('@playwright/test').Page,
  started: { sessionId: string; corralId: string; definitionRevision: number },
  commandId: string,
) {
  return page.evaluate(
    async ({ sessionId, corralId, definitionRevision, commandId }) => {
      const { csrfToken } = await (await fetch('/api/v1/session')).json();
      const response = await fetch('/api/v1/runs', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
        body: JSON.stringify({
          schemaVersion: '0.1',
          commandId,
          sessionId,
          corralId,
          definitionRevision,
          mode: 'mock',
        }),
      });
      if (!response.ok) throw new Error(`run setup: ${response.status}`);
      return (await response.json()).runId as string;
    },
    { ...started, commandId },
  );
}

async function finishedRun(
  page: import('@playwright/test').Page,
  corral: { open(path?: string): Promise<void> },
) {
  const { runId, sessionId } = await startRun(page, corral);
  await corral.open(`/runs/${runId}`);
  // A session's run opens in that session's run history.
  await expect(page).toHaveURL(new RegExp(`/sessions/${sessionId}\\?.*run=${runId}`));
  await expect(lastRunSucceeded(page)).toBeVisible();
  await expect(
    page.getByRole('banner').getByRole('button', { name: 'Trace', exact: true }),
  ).toBeVisible();
  await expect(page.getByTestId('run-side')).toBeHidden();
  return `/runs/${runId}`;
}

async function chooseStructure(page: import('@playwright/test').Page, name: 'Graph' | 'Workflow') {
  await page
    .getByRole('tablist', { name: 'Run views', exact: true })
    .getByRole('tab', { name: 'Workflow & graph', exact: true })
    .click();
  await page
    .getByRole('tablist', { name: 'Workflow & graph', exact: true })
    .getByRole('tab', { name, exact: true })
    .click();
}

async function showGraph(page: import('@playwright/test').Page) {
  await chooseStructure(page, 'Graph');
  await expect(page.getByRole('group', { name: 'Run graph', exact: true })).toBeVisible();
}

test('Workflow and Graph are discoverable on first entry and survive a return to Trace', async ({
  page,
  corral,
}, testInfo) => {
  const started = await startRun(page, corral);
  await expect
    .poll(() => corral.server.coordinator.getSnapshot(started.runId).projection.status)
    .toBe('succeeded');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem('corral:locale', 'ko'));
  await corral.open(`/sessions/${started.sessionId}?panel=run&run=${started.runId}&trace=true`);
  const monitor = page.getByTestId('run-monitor');
  const primary = monitor.getByRole('tablist', { name: '실행 보기', exact: true });
  const workflowGroup = primary.getByRole('tab', { name: '워크플로우', exact: true });
  const traceGroup = primary.getByRole('tab', { name: '개요', exact: true });
  const children = monitor.getByRole('tablist', { name: '워크플로우', exact: true });
  await expect(workflowGroup).toBeInViewport({ ratio: 1 });
  await expect(traceGroup).toHaveAttribute('aria-selected', 'true');
  await monitor.screenshot({ path: testInfo.outputPath('trace-mobile-overview.png') });
  await workflowGroup.focus();
  await page.keyboard.press('Enter');
  await expect(monitor.getByTestId('run-work-flow')).toBeVisible();
  await expect(children.getByRole('tab', { name: '작업 흐름', exact: true })).toBeVisible();
  const graph = children.getByRole('tab', { name: '그래프', exact: true });
  await graph.click();
  await expect(monitor.locator('[data-run-workspace-view="graph"]')).toBeVisible();
  await monitor.screenshot({ path: testInfo.outputPath('trace-mobile-graph.png') });
  await traceGroup.click();
  await workflowGroup.click();
  await expect(graph).toHaveAttribute('aria-selected', 'true');
  await expect(monitor.locator('[data-run-workspace-view="graph"]')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  await page.setViewportSize({ width: 1440, height: 900 });
  await monitor.getByRole('button', { name: '관계도', exact: true }).click();
  await expect(
    monitor.locator('[data-graph-stage] [data-agent-id]').first().getByRole('button'),
  ).toBeVisible();
  await monitor.screenshot({ path: testInfo.outputPath('trace-desktop-map.png') });
  expect(corral.errors).toEqual([]);
});

test('the first Trace comparison leads to its project runs until another run finishes', async ({
  page,
  corral,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const started = await startRun(page, corral, { definition, projectName: 'Docs refresh' });
  const runPath = `/runs/${started.runId}`;
  const openCompareMenu = async () => {
    await corral.open(runPath);
    await page.getByRole('banner').getByRole('button', { name: 'Trace', exact: true }).click();
    await page.getByRole('button', { name: 'Compare runs', exact: true }).click();
    return page.getByRole('menu');
  };

  await expect
    .poll(() => corral.server.coordinator.getSnapshot(started.runId).projection.status)
    .toBe('succeeded');
  const firstMenu = await openCompareMenu();
  await expect(firstMenu.getByText('No other finished runs to compare yet.')).toBeVisible();
  const projectRuns = firstMenu.getByRole('menuitem', { name: 'View project runs' });
  await expect(projectRuns).toHaveAttribute('href', `/projects/${started.projectId}#runs`);
  await projectRuns.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('tab', { name: 'Runs 1', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByRole('region', { name: 'Runs' }).getByRole('listitem')).toHaveCount(1);

  const otherId = await startAnotherRun(page, started, 'first-trace-comparison');
  await expect
    .poll(() => corral.server.coordinator.getSnapshot(otherId).projection.status)
    .toBe('succeeded');
  const readyMenu = await openCompareMenu();
  await expect(readyMenu.getByText('No other finished runs to compare yet.')).toHaveCount(0);
  await readyMenu.getByRole('menuitem', { name: /Run #2/ }).click();
  await expect(page).toHaveURL(/\/compare\?/);
  expect(new URL(page.url()).searchParams.get('runs')).toBe(`${started.runId},${otherId}`);
  expect(corral.errors).toEqual([]);
});

test('delegated work keeps its recorded title in both narrow timeline views', async ({
  page,
  corral,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { runId } = await startRun(page, corral);
  await expect
    .poll(() => corral.server.coordinator.getSnapshot(runId).projection.status)
    .toBe('succeeded');
  await corral.open(`/runs/${runId}`);
  await page
    .getByRole('group', { name: 'Workspace' })
    .getByRole('button', { name: 'Trace', exact: true })
    .click();
  const titles = ['Sources for part 1', 'Sources for part 2'] as const;
  for (const title of titles) {
    await expect(
      page
        .getByRole('tabpanel', { name: 'Overview' })
        .getByRole('button', { name: new RegExp(`^${title} Research Helper`) }),
    ).toBeVisible();
  }
  await page.getByRole('tab', { name: 'Timeline', exact: true }).click();
  for (const title of titles)
    await expect(
      page
        .getByRole('tabpanel', { name: 'Waterfall' })
        .locator('.trace-role-label')
        .filter({ hasText: title }),
    ).toBeVisible();
  await page.getByRole('tab', { name: 'By agent', exact: true }).click();
  const helper = page.getByRole('list', { name: 'Research Helper', exact: true });
  const first = helper.getByRole('button', { name: /Sources for part 1/ });
  const second = helper.getByRole('button', { name: /Sources for part 2/ });
  await expect(first).toContainText(titles[0]);
  await expect(second).toContainText(titles[1]);
  for (const [button, title] of [
    [first, titles[0]],
    [second, titles[1]],
  ] as const) {
    await expect
      .poll(() =>
        button.evaluate((control, title) => {
          const node = [...control.querySelectorAll('span')]
            .map((span) => span.firstChild)
            .find((child): child is Text => child instanceof Text && child.data.includes(title));
          if (!node) return false;
          const start = node.data.indexOf(title);
          const range = document.createRange();
          for (let i = 0; i < title.length; i++) {
            range.setStart(node, start + i);
            range.setEnd(node, start + i + 1);
            const rect = range.getBoundingClientRect();
            if (
              !rect.width ||
              !control.contains(
                document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2),
              )
            )
              return false;
          }
          return true;
        }, title),
      )
      .toBe(true);
  }
  await first.focus();
  await page.keyboard.press('Tab');
  await expect(second).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(first).toBeFocused();
  await page.getByRole('tab', { name: 'By task', exact: true }).click();
  const board = page.getByRole('list', { name: 'Time per task', exact: true });
  for (const title of titles) {
    const row = board.getByRole('listitem').filter({ hasText: title });
    await expect(row).toBeVisible();
    const button = row.getByRole('button', { name: new RegExp(title) });
    await button.focus();
    await expect(button).toBeFocused();
  }
  await page
    .getByRole('tablist', { name: 'Run views' })
    .getByRole('tab', { name: 'Workflow & graph' })
    .click();
  await expect(page.getByTestId('run-work-flow')).toBeVisible();
  await page
    .getByRole('tablist', { name: 'Run views' })
    .getByRole('tab', { name: 'Timeline' })
    .click();
  await expect(page.getByRole('tab', { name: 'By task', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(board).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  expect(corral.errors).toEqual([]);
});

test('one call owns chart, ledger and Inspector selection after inspecting another execution', async ({
  page,
  corral,
}) => {
  await page.setViewportSize({ width: 1680, height: 940 });
  const { runId } = await startRun(page, corral);
  await expect
    .poll(() => corral.server.coordinator.getSnapshot(runId).projection.status)
    .toBe('succeeded');
  await corral.open(`/runs/${runId}`);
  await page.getByRole('banner').getByRole('button', { name: 'Trace', exact: true }).click();
  const ledger = page.getByTestId('trace-ledger');
  const chart = page.locator('[data-trace-board]');
  const step = ledger.locator('[data-step-entry]').first();
  const executionId = await step.getAttribute('data-step-entry');
  await step.locator('.trace-ledger-row > button').first().click();
  await expect.poll(() => new URL(page.url()).searchParams.get('execution')).toBe(executionId);
  await page.getByRole('tab', { name: 'Timeline', exact: true }).click();
  const other = chart
    .locator(
      `[data-trace-step]:not([data-trace-step="${executionId}"]) button[data-call-kind="model"]`,
    )
    .first();
  await other.press('Enter');
  const detail = page.getByTestId('trace-call');
  await expect(detail).toBeVisible();
  await expect(step.locator('.trace-ledger-row > button').first()).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  await expect.poll(() => new URL(page.url()).searchParams.get('execution')).toBeNull();
  await expect(other).toHaveAttribute('aria-pressed', 'true');
  const id = await detail.getAttribute('data-trace-call-detail');
  if (!id) throw new Error('Expected the selected call identity');
  const owner = await other
    .locator('xpath=ancestor::li[@data-trace-step]')
    .getAttribute('data-trace-step');
  const row = ledger.locator(`[data-step-entry="${owner}"] [data-trace-call="${id}"] button`);
  await expect(row).toHaveAttribute('aria-pressed', 'true');
  await expect(detail.getByRole('button', { name: 'Give instruction', exact: true })).toHaveCount(
    0,
  );
  await page.getByRole('button', { name: 'Close details', exact: true }).click();
  await expect(other).toBeFocused();
  await page.getByRole('tab', { name: 'Overview', exact: true }).click();
  await row.press('Enter');
  await expect(detail).toHaveAttribute('data-trace-call-detail', id);
  await page.getByRole('button', { name: 'Close details', exact: true }).click();
  await expect(row).toBeFocused();
  expect(corral.errors).toEqual([]);
});

test.describe('the inspected call’s live owner', () => {
  let gate = Promise.resolve();
  test.use({
    agentReply: {
      reply: () => 'A recorded reply',
      beforeReply: (turn) => (turn === 2 ? gate : Promise.resolve()),
    },
  });

  test('targets the chosen concurrent execution, never offers Run controls in replay, and returns focus after settlement', async ({
    page,
    corral,
  }) => {
    let finish = () => {};
    gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    try {
      await page.setViewportSize({ width: 1680, height: 940 });
      const { runId } = await startRun(page, corral);
      const projection = () => corral.server.coordinator.getSnapshot(runId).projection;
      const firstReplies = () => {
        const p = projection();
        return Object.values(p.modelCalls).filter(
          (c) => c.responseRef && p.executions[c.executionId]?.nodeId === 'helper',
        );
      };
      await expect.poll(() => firstReplies().length).toBe(2);
      const [first, second] = firstReplies();
      if (!first || !second || first.executionId === second.executionId)
        throw new Error('Expected completed calls from two concurrently working helpers');
      await corral.open(`/runs/${runId}`);
      await page.getByRole('banner').getByRole('button', { name: 'Trace', exact: true }).click();
      const detail = page.getByTestId('trace-call');
      const steer = detail.getByRole('button', { name: 'Give instruction', exact: true });
      const reins = page.getByTestId('run-instructions');
      const instruction = reins.getByRole('textbox', { name: 'Instruction', exact: true });
      const back = reins.getByRole('button', { name: 'Back to work', exact: true });
      for (const selected of [first, second]) {
        const step = page
          .getByTestId('trace-ledger')
          .locator(`[data-step-entry="${selected.executionId}"]`);
        const expand = step.locator('button[aria-expanded]');
        await expect(expand).toBeVisible();
        if ((await expand.getAttribute('aria-expanded')) === 'false') await expand.click();
        await step.locator(`[data-trace-call="${selected.modelCallId}"] button`).press('Enter');
        await expect(detail).toHaveAttribute('data-trace-call-detail', selected.modelCallId);
        await steer.press('Enter');
        await expect(instruction).toBeFocused();
        const number = projection().executionOrder.indexOf(selected.executionId) + 1;
        await expect(reins.getByText(`Agent execution ${number}`, { exact: true })).toBeVisible();
        await expect(instruction).toHaveValue('');
        if (selected === first) await instruction.fill('Draft only for the first helper.');
        await back.click();
        await expect(steer).toBeFocused();
      }

      await page.getByRole('button', { name: 'Replay run', exact: true }).click();
      const playback = page.getByTestId('run-time-point');
      await expect(page.getByTestId('run-time-point-at')).toContainText('Event 0 of');
      await expect(detail).toHaveCount(0);
      await playback.getByRole('button', { name: 'Play replay' }).click();
      // Replay starts with the inspector closed. Read that same call from the recorded steps.
      await expect(page.getByTestId('run-time-point-at')).toContainText(
        /Event ([1-9]\d*) of \1\b/,
        {
          timeout: 20_000,
        },
      );
      const replayStep = page
        .getByTestId('trace-ledger')
        .locator(`[data-step-entry="${second.executionId}"]`);
      const toggle = replayStep.locator('button[aria-expanded]');
      if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
      await replayStep.locator(`[data-trace-call="${second.modelCallId}"] button`).press('Enter');
      await expect(detail).toHaveAttribute('data-trace-call-detail', second.modelCallId);
      await expect(steer).toHaveCount(0);
      await playback.getByRole('button', { name: 'Back to live', exact: true }).click();
      await expect(steer).toBeVisible();
      await steer.press('Enter');
      finish();
      await expect.poll(() => projection().status, { timeout: 20_000 }).toBe('succeeded');
      await back.click();
      await expect(steer).toHaveCount(0);
      await expect(detail).toHaveAttribute('data-trace-call-detail', second.modelCallId);
      await expect(page.getByTestId('run-side')).toBeFocused();
      expect(corral.errors).toEqual([]);
    } finally {
      finish();
    }
  });
});

test.describe('observed preview control', () => {
  test.use({ replyDelayMs: 10_000, reducedMotion: 'reduce' });

  test('shows human control and the handoff snapshot in a static timeline interval', async ({
    page,
    corral,
  }) => {
    const { runId } = await startRun(page, corral);
    const coordinator = corral.server.coordinator;
    const leaseId = 'preview_fixture';
    const at = new Date().toISOString();
    const takeover = new Promise<{ seq: number; at: string }>((resolve) => {
      const unsubscribe = coordinator.subscribe(
        runId,
        coordinator.getSnapshot(runId).seq,
        (event) => {
          if (event.type === 'preview.control_taken') {
            unsubscribe();
            resolve({ seq: event.runSeq, at: event.recordedAt });
          }
        },
      );
    });
    expect(
      coordinator.observePreviewControl(runId, {
        type: 'preview.control_taken',
        payload: { leaseId, epoch: 1, at },
      }),
    ).toBe(true);
    const cursor = await takeover;
    await corral.open(`/runs/${runId}`);
    await maximizePanel(page);
    await page.getByRole('tab', { name: 'Timeline', exact: true }).click();
    await page
      .getByRole('tablist', { name: 'Timeline', exact: true })
      .getByRole('tab', { name: 'By agent', exact: true })
      .click();
    const interval = page
      .getByRole('list', { name: 'Preview control', exact: true })
      .getByRole('listitem', { name: /Preview control/ });
    await expect(interval).toHaveAccessibleName(/Control active/);
    expect(
      coordinator.observePreviewControl(runId, {
        type: 'preview.control_released',
        payload: {
          leaseId,
          epoch: 2,
          at: new Date().toISOString(),
          reason: 'returned',
          snapshotRef: 'snapshot_fixture',
        },
      }),
    ).toBe(true);
    await expect(interval).toBeVisible();
    await expect(interval).toHaveAccessibleName(/Snapshot ready/);
    await expect(interval).toHaveCSS('animation-name', 'none');
    expect(await interval.evaluate((element) => element.getAnimations().length)).toBe(0);
    await page.clock.setFixedTime(new Date(Date.now() + 60 * 60 * 1000));
    await corral.open(`/runs/${runId}?atSeq=${cursor.seq}`);
    await maximizePanel(page);
    await page.getByRole('tab', { name: 'Timeline', exact: true }).click();
    await page
      .getByRole('tablist', { name: 'Timeline', exact: true })
      .getByRole('tab', { name: 'By agent', exact: true })
      .click();
    const seconds = Math.floor((Date.parse(cursor.at) - Date.parse(at)) / 1000);
    const elapsed = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
    await expect(interval).toHaveAccessibleName(`Preview control. Control active. ${elapsed}`);
    await page.getByRole('tab', { name: 'By task', exact: true }).click();
    const historicalTasks = page.getByRole('list', { name: 'Time per task', exact: true });
    const task = historicalTasks.getByRole('button').first();
    await expect(task).toBeVisible();
    const taskLabel = await task.getAttribute('aria-label');
    if (!taskLabel) throw new Error('Historical task is missing its observed elapsed label');
    await page.clock.setFixedTime(new Date(Date.now() + 2 * 60 * 60 * 1000));
    await expect(task).toHaveAccessibleName(taskLabel);

    expect(corral.errors).toEqual([]);
  });
});

test('a run completed behind conversation fits its graph when opened and then preserves the chosen zoom', async ({
  page,
  corral,
}) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  const started = await startRun(page, corral);
  await expect
    .poll(() => corral.server.coordinator.getSnapshot(started.runId).projection.status)
    .toBe('succeeded');
  // The conversation opens with its panel closed.
  await corral.open(`/sessions/${started.sessionId}`);
  await expect(panelToggle(page)).toHaveAttribute('aria-pressed', 'false');
  await openPanelTab(page, 'Runs');
  await page.getByRole('banner').getByRole('button', { name: 'Trace', exact: true }).click();
  await showGraph(page);
  const graph = page.getByRole('group', { name: 'Run graph', exact: true });
  await closePanel(page);
  const nextRunId = await startAnotherRun(page, started, 'run-page-hidden-graph-fit');
  await expect
    .poll(() => corral.server.coordinator.getSnapshot(nextRunId).projection.status)
    .toBe('succeeded');
  // The status panel follows the new run while the prior graph remains hidden.
  const link = activityLine(page).locator('[data-panel-link]');
  await expect(link).toHaveAttribute('data-panel-link', nextRunId);
  await expect(link).toHaveText('Run #2');
  await expect(page.getByTestId('turn-run').last()).toHaveText('Run #2');
  await expect(graph).toBeHidden();
  // The newest run's tab, chosen in the "+" list's run history, opens beside Run #1's.
  await openPanelTab(page, 'Runs', { run: 2 });
  await expect(panelTabNamed(page, 'Run #1')).toHaveAttribute('aria-selected', 'false');
  await page.getByRole('banner').getByRole('button', { name: 'Trace', exact: true }).click();
  await showGraph(page);
  await expect
    .poll(() =>
      graph.evaluate((canvas) => {
        const bounds = canvas.getBoundingClientRect();
        const viewport = canvas.querySelector('[data-graph-stage]');
        const nodes = [...canvas.querySelectorAll('[data-agent-id] [data-run-status]')].map(
          (node) => node.getBoundingClientRect(),
        );
        if (!viewport || !nodes.length) return false;
        const zoom = new DOMMatrixReadOnly(getComputedStyle(viewport).transform).m11;
        // A hidden, zero-size first fit leaves the graph at its minimum scale. Small graphs
        // may legitimately fit at maxZoom=1 without occupying half of a large canvas.
        return (
          zoom > 0.25 &&
          nodes.every(
            (node) =>
              node.width > 40 &&
              node.height > 20 &&
              node.left >= bounds.left - 2 &&
              node.right <= bounds.right + 2 &&
              node.top >= bounds.top - 2 &&
              node.bottom <= bounds.bottom + 2,
          )
        );
      }),
    )
    .toBe(true);
  const viewport = graph.locator('[data-graph-stage]');
  const initial = await viewport.getAttribute('style');
  await graph.getByRole('button', { name: /^zoom in$/i }).click();
  await expect(viewport).not.toHaveAttribute('style', initial ?? '');
  const preferred = await viewport.getAttribute('style');
  await closePanel(page);
  await expect(graph).toBeHidden();
  await openPanelTab(page, 'Runs', { run: 2 });
  await page.getByRole('banner').getByRole('button', { name: 'Trace', exact: true }).click();
  await expect(graph).toBeVisible();
  await expect(viewport).toHaveAttribute('style', preferred ?? '');
  expect(corral.errors).toEqual([]);
});

// features/session-panel.md "+" 목록: with more than one run, Runs lists every run, newest first,
// each with its state; the run chosen opens its tab at the strip's right end, and choosing in "+"
// rewrites the address without a history entry.
test('a run chosen from the "+" run history opens its tab without a history entry', async ({
  page,
  corral,
}) => {
  const started = await startRun(page, corral);
  const status = (runId: string) => corral.server.coordinator.getSnapshot(runId).projection.status;
  await expect.poll(() => status(started.runId)).toBe('succeeded');
  const nextRunId = await startAnotherRun(page, started, 'run-page-run-history');
  await expect.poll(() => status(nextRunId)).toBe('succeeded');
  await corral.open(`/sessions/${started.sessionId}?panel=run&run=${started.runId}`);
  await expect(panelTabNamed(page, 'Run #1')).toHaveAttribute('aria-selected', 'true');
  await sessionPanel(page).getByRole('button', { name: 'Open in panel', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Runs', exact: true }).click();
  const runs = page.getByRole('menu', { name: 'Runs', exact: true }).getByRole('menuitem');
  await expect(runs).toHaveCount(2);
  await expect(runs.nth(0)).toHaveAccessibleName(/^(?:#2 · .+|Run #2), Completed$/);
  await expect(runs.nth(1)).toHaveAccessibleName(/^(?:#1 · .+|Run #1), Completed$/);
  const entries = await page.evaluate(() => window.history.length);
  await runs.nth(0).click();
  await expect(panelTabNamed(page, 'Run #2')).toHaveAttribute('aria-selected', 'true');
  const tabs = sessionPanel(page)
    .getByRole('tablist', { name: 'Panel tabs', exact: true })
    .getByRole('tab');
  await expect(tabs).toHaveCount(2);
  await expect(tabs.last()).toHaveAccessibleName('Run #2');
  await expect.poll(() => new URL(page.url()).searchParams.get('run')).toBe(nextRunId);
  expect(await page.evaluate(() => window.history.length)).toBe(entries);
  expect(corral.errors).toEqual([]);
});

test('opens trace from the run snapshot and returns to chat after reloading trace', async ({
  page,
  corral,
}) => {
  await finishedRun(page, corral);
  const record = panelContent(page, 'Run #1');
  const views = record.locator('[data-run-view-row]');
  const snapshotOpen = page.getByRole('banner').getByRole('button', { name: 'Trace', exact: true });
  await expect(record.getByRole('button', { name: 'Open trace', exact: true })).toHaveCount(0);
  await expect(record.getByRole('button', { name: 'Replay run', exact: true })).toHaveCount(0);
  await expect(
    record.locator('[data-run-snapshot-row]').getByRole('img', { name: 'Completed', exact: true }),
  ).toBeVisible();
  await expect(record.locator('[data-run-snapshot] table')).toHaveCount(0);
  const draft = record.getByRole('button', { name: 'draft v1', exact: true });
  await expect(draft).toBeVisible();
  await record.screenshot({ path: test.info().outputPath('run-snapshot.png') });
  await draft.press('Enter');
  const reader = record.getByTestId('run-document');
  await expect(reader).toBeVisible();
  await reader.getByRole('button', { name: 'Back to work', exact: true }).click();
  await expect(draft).toBeFocused();
  await expect(views.getByRole('tablist', { name: 'Run views', exact: true })).toBeHidden();
  await expect(record.getByRole('button', { name: 'Run info', exact: true })).toBeVisible();
  await expect(record.getByTestId('run-header')).toHaveCount(0);
  await expect(record.getByRole('heading', { name: definition.name, exact: true })).toHaveCount(0);
  await snapshotOpen.click();
  const head = record.getByTestId('run-header');
  await expect(head.getByRole('heading', { name: definition.name, exact: true })).toBeVisible();
  await expect(head.getByTestId('run-status')).toContainText('Completed');
  await expect(views.getByRole('tab', { name: 'Overview', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(views.getByRole('button', { name: 'Run info', exact: true })).toBeVisible();
  await expect(page).toHaveURL(/[?&]trace=true/);
  await page.reload();
  await expect(record.getByTestId('run-summary')).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('trace-summary.png') });
  await page
    .getByRole('group', { name: 'Workspace', exact: true })
    .getByRole('button', {
      name: 'Chat',
      exact: true,
    })
    .click();
  await expect(page).not.toHaveURL(/[?&]trace=/);
  const snapshot = record.locator('[data-run-snapshot]');
  await expect(snapshot).toBeVisible();
  await expect(record.getByTestId('run-header')).toHaveCount(0);
  const helper = snapshot.getByRole('button', { name: /Research Helper Sources for part 2/ });
  await helper.press('Enter');
  await expect(page).toHaveURL(/execution=exec_/);
  const picked = new URL(page.url()).searchParams.get('execution');
  await snapshotOpen.click();
  await expect(
    record
      .getByTestId('trace-ledger')
      .locator(`[data-step-entry="${picked}"] button[aria-pressed="true"]`),
  ).toBeVisible();
  await page.getByRole('banner').getByRole('button', { name: 'Chat', exact: true }).click();
  await record.getByRole('button', { name: 'Close details', exact: true }).click();
  await expect(helper).toBeFocused();
  expect(corral.errors).toEqual([]);
});

test('live event counts keep event filters, selection and scroll in the primary workspace', async ({
  page,
  corral,
}) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  const { runId } = await startRun(page, corral, { definition: approvalDefinition });
  await corral.open(`/runs/${runId}`);
  // Maximized, the run's record has the room for its response area: the run waits, and the record
  // reads the request and sends the person to the conversation's tray to answer it.
  await maximizePanel(page);
  await expect(page.getByTestId('run-side').getByTestId('respond-in-conversation')).toBeVisible({
    timeout: 30_000,
  });
  // The decision comes from elsewhere (another client), so events arrive while this view stays.
  const approve = () =>
    page.evaluate(
      async ({ runId, approval }) => {
        const { csrfToken } = await (await fetch('/api/v1/session')).json();
        const response = await fetch(`/api/v1/runs/${runId}/commands`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
          body: JSON.stringify({
            schemaVersion: '0.1',
            commandId: 'live-events-approval',
            runId,
            type: 'resolve_approval',
            expectedControlRevision: approval.controlRevision,
            payload: {
              approvalId: approval.approvalId,
              decision: 'approve',
              subjectVersionId: approval.subjectVersionId,
            },
          }),
        });
        if (!response.ok) throw new Error(`approve: ${response.status}`);
      },
      (() => {
        const { projection } = corral.server.coordinator.getSnapshot(runId);
        const waiting = Object.values(projection.approvals).find(
          (item) => item.status === 'pending',
        );
        if (!waiting) throw new Error('no waiting approval');
        return {
          runId,
          approval: {
            approvalId: waiting.approvalId,
            subjectVersionId: waiting.subjectVersionIds[0] ?? '',
            controlRevision: projection.controlRevision,
          },
        };
      })(),
    );
  const monitor = page.getByTestId('run-monitor');
  const tab = monitor.getByRole('tab', { name: /^Events \d+$/ });
  await tab.click();
  const events = monitor.locator('[data-run-workspace-view="events"]');
  const kind = events.getByRole('combobox', { name: 'Kind', exact: true });
  await kind.click();
  await page.getByRole('option', { name: 'tool', exact: true }).click();
  const scroll = events.getByTestId('timeline-scroll');
  await scroll.getByRole('button').first().click();
  const selected = events.getByTestId('timeline-selected');
  const selectedText = await selected.textContent();
  await scroll.hover();
  await page.mouse.wheel(0, 180);
  await expect.poll(() => scroll.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  const top = await scroll.evaluate((element) => element.scrollTop);
  const count = await tab.textContent();
  await approve();
  await expect(tab).not.toHaveText(count ?? '');
  await expect(kind).toContainText('tool');
  await expect(selected).toHaveText(selectedText ?? '');
  await expect.poll(() => scroll.evaluate((element) => element.scrollTop)).toBe(top);
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  await page.screenshot({ path: test.info().outputPath('run-workspace-live-events.png') });
  expect(corral.errors).toEqual([]);
});

test('switching workspace views and reading a result preserves selection, scroll and graph state', async ({
  page,
  corral,
}) => {
  await page.setViewportSize({ width: 1600, height: 500 });
  await finishedRun(page, corral);
  // Maximized, the record has the room to keep its side beside the view it switches.
  await maximizePanel(page);
  const monitor = page.getByTestId('run-monitor');
  const views = monitor.getByRole('tablist', { name: 'Run views', exact: true });
  await chooseStructure(page, 'Workflow');
  const flow = monitor.locator('[data-run-workspace-view="flow"]');
  await expect(flow.getByRole('list', { name: 'Executions', exact: true })).toBeVisible();
  const side = page.getByTestId('run-side');
  await flow
    .getByRole('button', { name: / · exec_/ })
    .first()
    .click();
  await expect(page).toHaveURL(/execution=exec_/);
  const selectedExecution = new URL(page.url()).searchParams.get('execution');
  await monitor.getByRole('button', { name: 'Run info', exact: true }).click();
  await side.getByRole('tab', { name: 'Usage', exact: true }).click();
  await expect
    .poll(() => side.evaluate((element) => element.scrollHeight > element.clientHeight))
    .toBe(true);
  const sideBounds = await side.boundingBox();
  if (!sideBounds) throw new Error('The selected execution side panel must be visible');
  // Scroll the panel's padding, not a nested table or log inside it.
  await page.mouse.move(sideBounds.x + sideBounds.width - 4, sideBounds.y + sideBounds.height / 2);
  await page.mouse.wheel(0, 180);
  await expect.poll(() => side.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  const sideTop = await side.evaluate((element) => element.scrollTop);
  await flow.hover();
  await page.mouse.wheel(0, 150);
  await expect.poll(() => flow.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  const flowTop = await flow.evaluate((element) => element.scrollTop);
  await views.getByRole('tab', { name: /^Events \d+$/ }).click();
  const events = monitor.locator('[data-run-workspace-view="events"]');
  const eventList = events.getByTestId('timeline-scroll');
  await eventList.getByRole('button').first().click();
  const selectedText = await events.getByTestId('timeline-selected').textContent();
  await eventList.hover();
  await page.mouse.wheel(0, 180);
  await expect.poll(() => eventList.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  const eventTop = await eventList.evaluate((element) => element.scrollTop);

  await chooseStructure(page, 'Graph');
  const graph = monitor.getByRole('group', { name: 'Run graph', exact: true });
  await graph.getByRole('button', { name: /^zoom in$/i }).click();
  const viewport = graph.locator('[data-graph-stage]');
  const transform = await viewport.getAttribute('style');
  await openResult(page);
  const document = monitor.getByTestId('run-document');
  await expect(document.getByTestId('result-body')).toBeVisible();
  await expect(graph).toBeHidden();
  // The view row stays above the reading, Results shown as chosen; the reader has no way back
  // of its own.
  const resultsTab = views.getByRole('tab', { name: 'Results', exact: true });
  await expect(resultsTab).toHaveAttribute('aria-selected', 'true');
  await expect(document.getByRole('button', { name: 'Back to work', exact: true })).toHaveCount(0);
  await resultsTab.click();
  // Results, chosen again, returns to the list the result was opened from; the graph kept its
  // state.
  await expect(document).toBeHidden();
  expect(new URL(page.url()).searchParams.get('result')).toBeNull();
  await expect(monitor.locator('[data-run-workspace-view="results"]')).toBeVisible();
  await chooseStructure(page, 'Graph');
  await expect(graph).toBeVisible();
  await expect(viewport).toHaveAttribute('style', transform ?? '');
  await expect.poll(() => side.evaluate((element) => element.scrollTop)).toBe(sideTop);
  await expect(side.getByRole('tab', { name: 'Usage', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await chooseStructure(page, 'Workflow');
  await expect.poll(() => flow.evaluate((element) => element.scrollTop)).toBe(flowTop);
  await expect(
    flow
      .locator('li[aria-current="true"]')
      .locator(`[data-execution-id="${selectedExecution}"]`)
      .first(),
  ).toBeVisible();
  await views.getByRole('tab', { name: /^Events \d+$/ }).click();
  await expect.poll(() => eventList.evaluate((element) => element.scrollTop)).toBe(eventTop);
  await expect(events.getByTestId('timeline-selected')).toHaveText(selectedText ?? '');
  await views.getByRole('tab', { name: /^Events \d+$/ }).click();
  await expect(events).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('run-workspace-scroll-preserved.png') });
  expect(corral.errors).toEqual([]);
});

test('a graph preview opens its exact readable result directly and returns to the node', async ({
  page,
  corral,
}) => {
  const runPath = await finishedRun(page, corral);
  const runId = runPath.split('/').at(-1);
  if (!runId) throw new Error('Run ID missing');
  const { projection } = corral.server.coordinator.getSnapshot(runId);
  const artifactId = projection.output?.artifactVersionIds[0];
  const artifact = artifactId ? projection.artifacts[artifactId] : undefined;
  const execution = artifact ? projection.executions[artifact.authorExecutionId] : undefined;
  if (!artifact || !execution) throw new Error('Output artifact and its author are required');
  // Maximized, the record has the room to keep Run info beside the graph.
  await maximizePanel(page);
  await showGraph(page);
  const monitor = page.getByTestId('run-monitor');
  const side = monitor.getByTestId('run-side');
  await monitor.getByRole('button', { name: 'Run info', exact: true }).click();
  await expect(side.getByRole('heading', { name: 'Run info', exact: true })).toBeVisible();
  const node = monitor
    .getByRole('group', { name: 'Run graph', exact: true })
    .locator(`[data-agent-id="${execution.nodeId}"]`)
    .getByRole('button');
  await node.click();
  await expect(side.getByRole('heading', { name: 'Run info', exact: true })).toBeVisible();
  const row = page.locator(
    `[data-slot="popover-popup"] li[data-execution-id="${execution.executionId}"]`,
  );
  const result = row.getByRole('button', {
    name: `${artifact.name} v${artifact.version}`,
    exact: true,
  });
  await expect(result).toHaveAccessibleDescription(
    new RegExp(
      `Agent execution ${projection.executionOrder.indexOf(execution.executionId) + 1}.*Attempt ${execution.attemptNo}`,
    ),
  );
  await result.click();
  const document = monitor.getByTestId('run-document');
  await expect(document.getByTestId('artifact-viewer')).toBeVisible();
  await expect(document).toBeFocused();
  await expect(side).toBeHidden();
  expect(new URL(page.url()).searchParams.get('artifact')).toBe(artifactId);
  expect(new URL(page.url()).searchParams.get('execution')).toBeNull();
  // The reader's own close returns to the graph it was opened from and to the node.
  await document
    .getByTestId('artifact-viewer')
    .getByRole('button', { name: 'Close', exact: true })
    .click();
  await expect(node).toBeFocused();
  await expect(side.getByRole('heading', { name: 'Run info', exact: true })).toBeVisible();
  expect(corral.errors).toEqual([]);
});

test.describe('active graph preview', () => {
  let reply = Promise.resolve();
  let releaseReply = () => {};
  test.use({ agentReply: { reply: () => 'Deterministic response', beforeReply: () => reply } });

  test('opens Run controls for the chosen execution and keeps its draft when returning to the graph', async ({
    page,
    corral,
  }) => {
    reply = new Promise<void>((resolve) => {
      releaseReply = resolve;
    });
    try {
      const { runId } = await startRun(page, corral);
      await expect
        .poll(() => corral.server.coordinator.getSnapshot(runId).projection.executionOrder.length)
        .toBeGreaterThan(0);
      const { projection } = corral.server.coordinator.getSnapshot(runId);
      const executionId = projection.executionOrder[0];
      const execution = executionId ? projection.executions[executionId] : undefined;
      if (!executionId || !execution) throw new Error('Active execution missing');
      await corral.open(`/runs/${runId}`);
      await page.getByRole('banner').getByRole('button', { name: 'Trace', exact: true }).click();
      await showGraph(page);
      const monitor = page.getByTestId('run-monitor');
      const node = monitor
        .getByRole('group', { name: 'Run graph', exact: true })
        .locator(`[data-agent-id="${execution.nodeId}"]`)
        .getByRole('button');
      await node.click();
      const row = page.locator(
        `[data-slot="popover-popup"] li[data-execution-id="${executionId}"]`,
      );
      const steer = row.getByRole('button', { name: 'Give instruction', exact: true });
      await expect(steer).toHaveAccessibleDescription('Agent execution 1 · Attempt 1');
      await steer.click();
      const reins = monitor.getByTestId('run-instructions');
      await expect(reins).toBeVisible();
      // A running execution takes instructions, so focus lands in the instruction box.
      await expect(reins.getByLabel('Instruction', { exact: true })).toBeFocused();
      await expect(reins).toContainText('Agent execution 1');
      await expect(monitor.getByTestId('run-side')).toBeHidden();
      expect(new URL(page.url()).searchParams.get('execution')).toBeNull();
      await reins.getByLabel('Instruction', { exact: true }).fill('Keep this draft');
      await reins.getByRole('button', { name: 'Back to work', exact: true }).click();
      await expect(node).toBeFocused();
      await node.click();
      await row.getByRole('button', { name: 'Give instruction', exact: true }).click();
      await expect(reins.getByLabel('Instruction', { exact: true })).toHaveValue('Keep this draft');
      await expect(reins).toContainText('Agent execution 1');
      expect(corral.errors).toEqual([]);
    } finally {
      releaseReply();
    }
  });
});

test('a reload keeps the chosen execution and its selected agent', async ({ page, corral }) => {
  await finishedRun(page, corral);
  // Maximized, the record has the room to keep the chosen execution beside the graph.
  await maximizePanel(page);
  await expect(page.getByText('Layout from the saved Crew')).toHaveCount(0);
  await chooseStructure(page, 'Workflow');
  await page
    .getByTestId('run-work-flow')
    .getByRole('button', { name: /^Research Helper · exec_/ })
    .first()
    .click();
  await expect(page).toHaveURL(/execution=exec_/);
  const executionId = new URL(page.url()).searchParams.get('execution');
  await page.reload();
  await expect(page).toHaveURL(new RegExp(`execution=${executionId}`));
  // A reload brings the panel back beside the conversation: maximizing is not remembered.
  await maximizePanel(page);
  await showGraph(page);
  await expect(
    page
      .getByRole('group', { name: 'Run graph', exact: true })
      .locator('[data-agent-id="helper"]')
      .getByRole('button'),
  ).toHaveAttribute('aria-pressed', 'true');
  // The side shows the chosen execution again. It has finished, so it offers no instruction:
  // what was sent to it is read in its call conversation (execution-monitor.md: "지시하기는 끝나지
  // 않은 실행에만 제공하며, 끝난 실행에 보냈던 지시와 전달 여부는 그 실행의 호출 대화에서 본다").
  const side = page.getByTestId('run-side');
  await expect(side).toContainText('Research Helper');
  await expect(side.getByRole('button', { name: 'Give instruction', exact: true })).toHaveCount(0);
  await expect(page.getByLabel('Instruction', { exact: true })).toHaveCount(0);
  await chooseStructure(page, 'Workflow');
  await expect(
    page
      .getByTestId('run-work-flow')
      .locator('li[aria-current="true"]')
      .locator(`[data-execution-id="${executionId}"]`)
      .first(),
  ).toBeVisible();
  expect(corral.errors).toEqual([]);
});

test('a long multiline request keeps graph, events and run information reachable in the viewport', async ({
  page,
  corral,
}) => {
  const started = await startRun(page, corral);
  const request = Array.from({ length: 10 }, (_, index) =>
    `${index + 1}. Review the current layout and explain the findings with concrete examples. `.repeat(
      3,
    ),
  ).join('\n');
  await page.evaluate(
    async ({ runId, sessionId, request }) => {
      const { csrfToken } = await (await fetch('/api/v1/session')).json();
      const response = await fetch(`/api/v1/sessions/${sessionId}/entries`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
        body: JSON.stringify({ intent: 'next', text: request, state: 'started', runId }),
      });
      if (!response.ok) throw new Error(`entry setup: ${response.status}`);
    },
    { ...started, request },
  );
  await corral.open(`/sessions/${started.sessionId}?panel=run&run=${started.runId}`);
  await expect(lastRunSucceeded(page)).toBeVisible();
  await page.getByRole('banner').getByRole('button', { name: 'Trace', exact: true }).click();
  const monitor = page.getByTestId('run-monitor');
  const views = monitor.getByRole('tablist', { name: 'Run views', exact: true });
  const structureTab = views.getByRole('tab', { name: 'Workflow & graph', exact: true });
  const eventsTab = views.getByRole('tab', { name: /^Events \d+$/ });
  const resultsTab = views.getByRole('tab', { name: 'Results', exact: true });
  const info = monitor.getByRole('button', { name: 'Run info', exact: true });
  for (const viewport of [
    { width: 1280, height: 560 },
    { width: 390, height: 664 },
  ]) {
    await page.setViewportSize(viewport);
    await expect(structureTab).toBeInViewport({ ratio: 1 });
    await expect(eventsTab).toBeInViewport({ ratio: 1 });
    await expect(info).toBeInViewport({ ratio: 1 });
    // Where the strip is narrow its last view may be cut, but enough shows to read its name;
    // pressed, it comes clear of the cut.
    await expect(resultsTab).toBeInViewport({ ratio: 0.4 });
    await chooseStructure(page, 'Graph');
    const graph = monitor.getByRole('group', { name: 'Run graph', exact: true });
    const display = graph.getByRole('group', { name: 'Graph display', exact: true });
    const asList = display.getByRole('button', { name: 'List', exact: true });
    const asMap = display.getByRole('button', { name: 'Map', exact: true });
    // Too narrow for the map's names to read, the graph view starts as its list.
    if (viewport.width < 640) {
      await expect(asList).toHaveAttribute('aria-pressed', 'true');
      await expect(graph.getByRole('table', { name: 'Agents', exact: true })).toBeInViewport();
      // The pair stays in its corner through both displays, and focus on the pressed one.
      for (const [pressed, other] of [
        [asMap, asList],
        [asList, asMap],
      ] as const) {
        await pressed.click();
        await expect(pressed).toHaveAttribute('aria-pressed', 'true');
        await expect(pressed).toBeFocused();
        await expect(other).toBeInViewport({ ratio: 1 });
      }
    } else {
      await expect(graph.getByRole('button', { name: /^zoom in$/i })).toBeInViewport();
      await expect(asMap).toHaveAttribute('aria-pressed', 'true');
      await expect(asList).toBeInViewport({ ratio: 1 });
    }
    await resultsTab.click();
    await expect(resultsTab).toBeInViewport({ ratio: 1 });
    await eventsTab.click();
    await expect(monitor.locator('[data-run-workspace-view="events"]')).toBeVisible();
    await chooseStructure(page, 'Graph');
    await expect(graph).toBeVisible();
    await info.click();
    const details = page.getByTestId('run-side');
    await expect(details).toBeVisible();
    const close = details.getByRole('button', { name: 'Close details', exact: true });
    await expect(close).toBeInViewport({ ratio: 1 });
    await close.click();
    await expect(graph).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
  }
  expect(corral.errors).toEqual([]);
});

test('Trace replay keeps the keyboard on playback and returns it to its launcher', async ({
  page,
  corral,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await finishedRun(page, corral);
  await page.getByRole('banner').getByRole('button', { name: 'Trace', exact: true }).click();
  const monitor = page.getByTestId('run-monitor');
  const replay = monitor.getByRole('button', { name: 'Replay run', exact: true });
  const controls = monitor.getByTestId('run-time-point');
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    await replay.focus();
    await page.keyboard.press('Enter');
    await expect(monitor.getByTestId('run-time-point-at')).toContainText('Event 0 of');
    await expect(controls.getByRole('button', { name: 'Play replay' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(controls.getByRole('button', { name: 'Next step' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(controls.getByRole('button', { name: 'Back to live' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(controls).toHaveCount(0);
    await expect(replay).toBeFocused();
  }
  expect(corral.errors).toEqual([]);
});

test('a view-point link opens the run as it stood then, selects no missing execution, and goes back to live', async ({
  page,
  corral,
}) => {
  const runPath = await finishedRun(page, corral);
  await corral.open(`${runPath}?execution=exec_9999&atSeq=1`);
  const timePoint = page.getByTestId('run-time-point');
  await expect(timePoint).toBeVisible();
  await expect(page.getByTestId('run-time-point-at')).toContainText('Event 1 of');
  await expect(timePoint.getByRole('button', { name: 'Play replay' })).not.toBeFocused();
  await expect(page).toHaveURL(/[?&]atSeq=1/);
  await expect(page).toHaveURL(/execution=exec_9999/);
  // Over the conversation the record says its state: the current one, not the view point's.
  await maximizePanel(page);
  await expect(page.getByTestId('run-status')).toContainText('Completed');
  await restorePanel(page);
  await expect(page.getByTestId('run-monitor').getByRole('alert')).toContainText(
    'exec_9999 is not part of this run',
  );
  const side = page.getByTestId('run-side');
  await expect(side.getByRole('button', { name: 'Run controls', exact: true })).toHaveCount(0);
  await expect(side.getByRole('button', { name: 'Give instruction', exact: true })).toHaveCount(0);
  await expect(page.getByLabel('Instruction', { exact: true })).toHaveCount(0);
  await timePoint.getByRole('button', { name: 'Back to live', exact: true }).click();
  await expect(page).not.toHaveURL(/[?&]atSeq=/);
  await expect(timePoint).toHaveCount(0);
});

test('scrolling a narrow conversation keeps the approval in one dock and leaves the decision to its card', async ({
  page,
  corral,
}) => {
  await page.setViewportSize({ width: 390, height: 600 });
  const started = await startRun(page, corral, { definition: approvalDefinition, earlier: 12 });
  await corral.open(`/sessions/${started.sessionId}`);
  const tray = page.locator('[data-pending-tray]');
  const card = tray.locator('[data-testid^="approval-"]');
  await expect(card.getByRole('button', { name: 'Continue with this version' })).toBeVisible({
    timeout: 30_000,
  });
  // The card on screen answers it: the bar does not repeat it.
  const bar = activityBar(page);
  await expect(bar).toHaveAttribute('data-run', 'awaiting_user');
  await expect(bar).not.toHaveAttribute('data-line', 'waiting');
  const toggle = bar.locator('[data-activity-toggle]');
  const timeline = page.getByTestId('chat-timeline');
  const approve = card.getByRole('button', { name: 'Continue with this version' });
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(bar).toHaveAttribute('data-panel-run', started.runId);
  await expect(page.getByRole('button', { name: /^Continue with this version/ })).toHaveCount(1);
  const before = await timeline.evaluate((node) => node.scrollTop);
  // The dock covers the bottom of the timeline. Scroll on the visible transcript,
  // not a fixed Y coordinate that can fall on the disclosure at 390×600.
  const shown = await timeline.evaluate((node) => {
    const surface = document.querySelector('[data-testid="chat-composer"]');
    if (!surface) throw new Error('Missing composer');
    return surface.getBoundingClientRect().top - node.getBoundingClientRect().top;
  });
  expect(shown).toBeGreaterThan(0);
  await timeline.hover({ position: { x: 16, y: Math.floor(shown / 2) } });
  for (let step = 0; step < 8; step += 1) await page.mouse.wheel(0, -500);
  await expect.poll(() => timeline.evaluate((node) => node.scrollTop)).toBeLessThan(before);
  await expect(tray).toBeInViewport();
  await expect(card).toContainText('Your decision');
  await expect(
    activityLine(page).getByRole('button', { name: /^Continue with this version/ }),
  ).toHaveCount(0);
  await expect(activityLine(page).getByRole('button', { name: /^Reject and stop/ })).toHaveCount(0);
  // Folding and reopening this panel, including Escape, decides nothing.
  await toggle.press('Enter');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(approve).toBeHidden();
  await toggle.press('Enter');
  await expect(approve).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  const [decided] = Object.values(
    corral.server.coordinator.getSnapshot(started.runId).projection.approvals,
  );
  if (!decided) throw new Error('The approval is missing');
  expect(decided.status).toBe('pending');
  await toggle.press('Enter');
  await expect(tray.getByTestId(`approval-${decided.approvalId}`)).toBeVisible();
  await expect(approve).toBeInViewport();
  await approve.click();
  await expect
    .poll(
      () =>
        corral.server.coordinator.getSnapshot(started.runId).projection.approvals[
          decided.approvalId
        ]?.status,
    )
    .not.toBe('pending');
  // Its card leaves the tray; the run may ask for its next decision there.
  await expect(tray.getByTestId(`approval-${decided.approvalId}`)).toHaveCount(0);
  expect(corral.errors).toEqual([]);
});

/**
 * The session screen's main area as a person reads it: the top bar and the work area under it
 * (the conversation and the panel), without the sidebar and without screen-reader-only text.
 */
function mainText(page: import('@playwright/test').Page) {
  return page.evaluate(() => {
    const hidden = [...document.querySelectorAll<HTMLElement>('.sr-only')];
    for (const node of hidden) node.style.setProperty('display', 'none', 'important');
    // The top bar and the work area share the column beside the sidebar.
    const text =
      document.querySelector<HTMLElement>('[role="banner"], header')?.parentElement?.innerText ??
      '';
    for (const node of hidden) node.style.removeProperty('display');
    return text;
  });
}

test('a waiting approval shows its state once (the run row) and its decision once (the card)', async ({
  page,
  corral,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const started = await startRun(page, corral, { definition: approvalDefinition });
  await corral.open(`/sessions/${started.sessionId}`);
  const card = page.locator('[data-testid^="approval-"]');
  await expect(card.getByRole('button', { name: 'Continue with this version' })).toBeVisible({
    timeout: 30_000,
  });
  // The top bar has no run state; the run row's head says the wait in words, once, and the
  // activity bar, with the row and the card on screen, repeats neither.
  await expect(page.getByRole('banner')).not.toContainText('Waiting for you');
  await expect(activityBar(page)).toHaveAttribute('data-run', 'awaiting_user');
  await expect(activityBar(page)).not.toHaveAttribute('data-line', 'waiting');
  const shown = await mainText(page);
  // "Waiting for you", not the start of "Waiting for your decision".
  expect(shown.match(/Waiting for you(?!r)/g)).toHaveLength(1);
  expect(shown.match(/Your decision/g)).toHaveLength(1);
  expect(shown.match(/Continue with this version/g)).toHaveLength(1);
  expect(shown).not.toContain('Reason:');
  expect(shown).not.toContain('Approval needed');
  expect(corral.errors).toEqual([]);
});

test('a decision sent from the conversation’s card hands focus on instead of dropping it', async ({
  page,
  corral,
}) => {
  const started = await startRun(page, corral, { definition: approvalDefinition });
  await corral.open(`/sessions/${started.sessionId}`);
  const decide = page
    .locator('[data-testid^="approval-"]')
    .getByRole('button', { name: 'Continue with this version' });
  await expect(decide).toBeVisible({ timeout: 30_000 });
  await decide.focus();
  await page.keyboard.press('Enter');
  await expect(decide).toHaveCount(0);
  // The card left: focus goes to the next waiting card's main action if the final output
  // already waits, else to the request box; never to the page.
  await expect
    .poll(() =>
      page.evaluate(() => {
        const active = document.activeElement;
        if (!active || active === document.body) return 'page';
        if (active.matches('[data-testid="chat-composer"] textarea')) return 'request';
        if (active.textContent === 'Confirm as final result') return 'final';
        return active.outerHTML.slice(0, 120);
      }),
    )
    .toMatch(/^(request|final)$/);
  expect(corral.errors).toEqual([]);
});

test('ACTION-01 opens one scoped response host and keeps later typing focus', async ({
  page,
  corral,
}) => {
  const started = await startRun(page, corral, { definition: approvalDefinition });
  await corral.open(`/sessions/${started.sessionId}`);
  // The conversation's needed-now tray holds the response; nothing else offers it.
  await expect(activityBar(page)).toHaveAttribute('data-run', 'awaiting_user', {
    timeout: 30_000,
  });
  const tray = page.locator('[data-pending-tray]');
  await expect(tray).toBeInViewport();
  const response = tray.locator('[data-run-response]');
  await expect(page.getByRole('button', { name: 'Continue with this version' })).toHaveCount(1);
  // A subject opens beside the conversation, and the tray keeps the decision.
  await response.getByRole('button', { name: 'draft v2', exact: true }).click();
  await expect(
    page.getByTestId('run-monitor').getByRole('region', { name: 'draft · Version 2', exact: true }),
  ).toBeVisible();
  // The run record reads what waits and does not answer it.
  await page
    .getByTestId('run-document')
    .getByTestId('artifact-viewer')
    .getByRole('button', { name: 'Close', exact: true })
    .click();
  await expect(
    page.getByTestId('run-monitor').getByRole('button', { name: 'Continue with this version' }),
  ).toHaveCount(0);
  await closePanel(page);
  await expect(response).toBeVisible();
  await response.getByRole('button', { name: 'review v2', exact: true }).click();
  await expect(
    page
      .getByTestId('run-monitor')
      .getByRole('region', { name: 'review · Version 2', exact: true }),
  ).toBeVisible();
  await page
    .getByTestId('run-document')
    .getByTestId('artifact-viewer')
    .getByRole('button', { name: 'Close', exact: true })
    .click();
  await closePanel(page);
  const input = requestBox(page);

  let releaseApproval!: () => void;
  const approvalReady = new Promise<void>((resolve) => {
    releaseApproval = resolve;
  });
  await page.route('**/api/v1/runs/*/commands', async (route) => {
    if (route.request().postDataJSON()?.type === 'resolve_approval') await approvalReady;
    await route.continue();
  });
  try {
    const posted = page.waitForRequest(
      (request) =>
        request.url().endsWith('/commands') && request.postDataJSON()?.type === 'resolve_approval',
    );
    await response.getByRole('button', { name: 'Continue with this version' }).click();
    await posted;
    // While the decision waits for its receipt, the person goes on typing.
    await input.fill('Keep typing while the run continues');
    await expect(input).toBeFocused();
    releaseApproval();
    await expect(
      response.getByRole('button', { name: 'Confirm as final result', includeHidden: true }),
    ).toHaveCount(1);
    await expect(activityBar(page)).toHaveAttribute('data-run', 'awaiting_user');
    await expect(input).toHaveValue('Keep typing while the run continues');
    await expect(input).toBeFocused();
  } finally {
    releaseApproval();
  }
  expect(corral.errors).toEqual([]);
});

test('a view-point link in a conversation holds until its panel closes, Results Back returns to chat, and graph follows the app theme', async ({
  page,
  corral,
}, testInfo) => {
  const started = await startRun(page, corral);
  await expect
    .poll(() => corral.server.coordinator.getSnapshot(started.runId).projection.status)
    .toBe('succeeded');
  await corral.open(`/sessions/${started.sessionId}?panel=run&run=${started.runId}&atSeq=1`);
  await expect(page.getByTestId('run-time-point')).toBeVisible();
  // Over the conversation the record says its state: the current one, not the view point's.
  await maximizePanel(page);
  await expect(page.getByTestId('run-status')).toContainText('Completed');
  await restorePanel(page);
  await expect(page).toHaveURL(/[?&]atSeq=1/);
  await expect(page.getByTestId('run-work-flow')).toBeVisible();
  await closePanel(page);
  await expect(page).not.toHaveURL(/atSeq=/);
  await page.getByRole('link', { name: 'Open in Results', exact: true }).first().click();
  await expect(page.getByTestId('result-body')).toBeVisible();
  // Back returns to the conversation as it was before the link: the panel closed.
  await page.goBack();
  await expect(panelToggle(page)).toHaveAttribute('aria-pressed', 'false');
  await expect(sessionPanel(page)).toBeHidden();
  await expect(requestBox(page)).toBeVisible();
  await page.evaluate(() =>
    localStorage.setItem('corral:workbench:v1', JSON.stringify({ version: 1, theme: 'dark' })),
  );
  await page.emulateMedia({ colorScheme: 'light' });
  await page.reload();
  await openPanelTab(page, 'Runs');
  await page.getByRole('banner').getByRole('button', { name: 'Trace', exact: true }).click();
  await showGraph(page);
  const flow = page.getByRole('group', { name: 'Run graph', exact: true });
  await expect(flow).toHaveCSS('color-scheme', 'dark');
  const node = flow.locator('[data-agent-id="research"]');
  const mark = node.locator('button > div').first();
  await expect(mark).toBeVisible();
  const darkSurface = await mark.evaluate((element) => getComputedStyle(element).backgroundColor);
  const labels = await flow
    .locator('li[data-source][data-target]')
    .evaluateAll((edges) => edges.map((edge) => edge.textContent));
  expect(labels.some((label) => /delegat/i.test(label ?? ''))).toBe(true);
  const selectNode = node.getByRole('button');
  await selectNode.focus();
  await page.keyboard.press('Enter');
  await expect(selectNode).toHaveAttribute('aria-pressed', 'true');
  await expect(
    page
      .locator('[data-slot="popover-popup"]')
      .getByRole('region', { name: 'Research executions' }),
  ).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('dark-history.png') });
  await page.evaluate(() =>
    localStorage.setItem('corral:workbench:v1', JSON.stringify({ version: 1, theme: 'light' })),
  );
  await page.reload();
  await showGraph(page);
  await expect(flow).toHaveCSS('color-scheme', 'light');
  const lightSurface = await mark.evaluate((element) => getComputedStyle(element).backgroundColor);
  expect(lightSurface).not.toBe(darkSurface);
  expect(corral.errors).toEqual([]);
});

let holdLifecycleReplies = false;
const lifecycleReplies: (() => void)[] = [];
test.describe('cancel recovery', () => {
  test.use({
    agentReply: {
      reply: () => 'Retry response',
      beforeReply: () =>
        holdLifecycleReplies
          ? new Promise<void>((resolve) => lifecycleReplies.push(resolve))
          : Promise.resolve(),
    },
  });
  test('cancelling a run explains its waiting tool as cancelled, including after reload', async ({
    page,
    corral,
  }) => {
    holdLifecycleReplies = true;
    try {
      const target = await startRun(page, corral);
      await page.evaluate(async ({ runId, sessionId }) => {
        const { csrfToken } = await (await fetch('/api/v1/session')).json();
        const response = await fetch(`/api/v1/sessions/${sessionId}/entries`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
          body: JSON.stringify({
            intent: 'next',
            text: 'Cancel the waiting team',
            state: 'started',
            runId,
          }),
        });
        if (!response.ok) throw new Error(`entry setup: ${response.status}`);
      }, target);
      await expect
        .poll(() =>
          Object.values(
            corral.server.coordinator.getSnapshot(target.runId).projection.toolCalls,
          ).some((tool) => tool.name === 'await_tasks'),
        )
        .toBe(true);
      await corral.open(`/sessions/${target.sessionId}`);
      // A Crew flow, so Stop asks first. Nothing is written, so Stop is Send's place.
      await sendPlaceStop(page).click();
      await expect(stopConfirmation(page)).toHaveCount(1);
      await expect(page.getByRole('dialog')).toHaveCount(1);
      await confirmStop(page);
      holdLifecycleReplies = false;
      for (const release of lifecycleReplies.splice(0)) release();
      await expect
        .poll(() => corral.server.coordinator.getSnapshot(target.runId).projection.status)
        .toBe('cancelled');
      for (const reload of [false, true]) {
        if (reload) await page.reload();
        // The steps that went wrong are in the work log the run row's head opens.
        const head = page
          .getByTestId('chat-timeline')
          .locator('[data-chat-part="head"] button[aria-expanded]')
          .last();
        await expect(head).toHaveAttribute('aria-expanded', 'false');
        await head.click();
        const tool = page
          .getByTestId('chat-timeline')
          .locator('li > code')
          .filter({ hasText: /^await_tasks$/ })
          .locator('..');
        await expect(tool.getByText('This step was cancelled.', { exact: true })).toBeVisible();
        await expect(tool).not.toContainText('This step failed.');
        await expect(tool.locator('details')).not.toHaveAttribute('open');
        await tool.getByText('Diagnostics', { exact: true }).click();
        await expect(tool.locator('details code')).toHaveText('TARGET_TERMINAL: tool_cancelled');
      }
      const waiting = Object.values(
        corral.server.coordinator.getSnapshot(target.runId).projection.toolCalls,
      ).find((tool) => tool.name === 'await_tasks');
      if (!waiting) throw new Error('The waiting tool is missing');
      await page.goto(
        `${corral.server.url}/sessions/${target.sessionId}?panel=run&run=${target.runId}&view=run&execution=${waiting.executionId}`,
      );
      await expect(page.getByTestId('run-monitor')).toBeVisible();
      await expect(page.getByTestId(`failed-step-${waiting.toolCallId}`)).toHaveCount(0);
      expect(corral.errors).toEqual([]);
    } finally {
      holdLifecycleReplies = false;
      for (const release of lifecycleReplies.splice(0)) release();
    }
  });
  test('reload retains unconfirmed cancellation and Retry preserves the new draft', async ({
    page,
    corral,
  }) => {
    const crew = linearCorral(['writer', 'reviewer']);
    await corral.open('/');
    await openLibraryTeams(page);
    await page.locator('input[type=file]').setInputFiles({
      name: 'cancel-recovery.corral.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(crew)),
    });
    await expect(page).toHaveURL(/\/edit$/);
    await newConversationFromShortcut(page);
    await selectSessionTeam(page, crew.name);
    // The Crew runs as its own flow of two steps, so `/stop` asks first.
    const use = page
      .getByRole('region', { name: 'Request', exact: true })
      .getByRole('combobox', { name: 'How the Crew works', exact: true });
    await use.click();
    await page.getByRole('option', { name: /^Flow/ }).click();
    await expect(use).toContainText('Flow');
    holdLifecycleReplies = true;
    await requestBox(page).fill('Retry this cancelled request');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => lifecycleReplies.length).toBeGreaterThan(0);
    await expect(runGoing(page)).toBeVisible();
    await slash(page, 'stop');
    const confirmation = stopConfirmation(page);
    await expect(page.getByRole('dialog')).toHaveCount(1);
    await expect(confirmation).toContainText('The stop has not been sent.');
    await page.reload();
    await expect(page.getByRole('dialog')).toHaveCount(1);
    await expect(confirmation).toContainText('The stop has not been sent.');
    await confirmStop(page);
    holdLifecycleReplies = false;
    for (const release of lifecycleReplies.splice(0)) release();
    const retry = page.getByRole('button', { name: 'Run original request again', exact: true });
    await expect(retry).toBeEnabled();
    await requestBox(page).fill('Keep my next draft');
    await retry.click();
    await expect(
      page.getByTestId('chat-timeline').getByText('Retry this cancelled request', { exact: true }),
    ).toHaveCount(2);
    await expect(requestBox(page)).toHaveValue('Keep my next draft');
    expect(corral.errors).toEqual([]);
  });
});

for (const locale of ['en', 'ko'] as const) {
  test(`completed record offers one keyboard Replay from each entry, including standalone (${locale})`, async ({
    page,
    corral,
  }, testInfo) => {
    test.setTimeout(100_000);
    const started = await startRun(page, corral);
    const base = corral.server.url;
    const status = (id: string) => corral.server.coordinator.getSnapshot(id).projection.status;
    await expect.poll(() => status(started.runId)).toBe('succeeded');
    const { csrfToken } = await (await page.request.get(`${base}/api/v1/session`)).json();
    const loose = await page.request.post(`${base}/api/v1/runs`, {
      headers: { origin: base, 'x-corral-csrf': csrfToken },
      data: {
        schemaVersion: '0.1',
        commandId: 'standalone-playback',
        corralId: started.corralId,
        definitionRevision: started.definitionRevision,
        mode: 'mock',
      },
    });
    expect(loose.ok()).toBe(true);
    const standalone = (await loose.json()).runId as string;
    await expect.poll(() => status(standalone)).toBe('succeeded');
    await page.addInitScript((value) => localStorage.setItem('corral:locale', value), locale);
    const l =
      locale === 'ko'
        ? {
            replay: '실행 재생',
            play: '재생 시작',
            next: '다음 단계',
            live: '지금으로',
            read: '읽기 전용',
            trace: '트레이스',
            workflow: '워크플로우',
            graph: '그래프',
          }
        : {
            replay: 'Replay run',
            play: 'Play replay',
            next: 'Next step',
            live: 'Back to live',
            read: 'Read-only',
            trace: 'Trace',
            workflow: 'Workflow & graph',
            graph: 'Graph',
          };
    const session = `${base}/sessions/${started.sessionId}`;
    const monitor = page.getByTestId('run-monitor').filter({ visible: true });
    for (const [entry, width, height] of [
      ['child', 390, 844],
      ['graph', 390, 844],
      ['trace', 1440, 900],
      ['standalone', 1080, 800],
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.goto(
        entry === 'standalone'
          ? `${base}/runs/${standalone}`
          : entry === 'graph'
            ? `${session}?panel=run&run=${started.runId}&trace=true`
            : `${session}?compose=true`,
      );
      if (entry === 'child') {
        const child = page.getByRole('link', { name: /Sources for part 1/ }).first();
        await expect(child).toBeVisible();
        await child.press('Enter');
        await expect(page).toHaveURL(/execution=exec_/);
      }
      if (entry === 'standalone') await expect(page).toHaveURL(`${base}/runs/${standalone}`);
      if (entry === 'trace')
        await page.getByRole('banner').getByRole('button', { name: l.trace, exact: true }).click();
      if (entry === 'graph') {
        await monitor.getByRole('tab', { name: l.workflow, exact: true }).click();
        await monitor.getByRole('tab', { name: l.graph, exact: true }).click();
        await expect(monitor.locator('[data-run-workspace-view="graph"]')).toBeVisible();
      }
      const original = new URL(page.url()).searchParams;
      const launcher = monitor.getByRole('button', { name: l.replay, exact: true });
      await expect(launcher).toHaveCount(1);
      await expect(launcher).toBeInViewport();
      if (entry === 'child')
        await page.screenshot({
          path: testInfo.outputPath(`child-replay-after-${locale}-390.png`),
        });
      await launcher.focus();
      await page.keyboard.press('Enter');
      const controls = monitor.getByTestId('run-time-point');
      await expect(controls).toContainText(l.read);
      await expect(controls.getByRole('button', { name: l.play, exact: true })).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(controls.getByRole('button', { name: l.next, exact: true })).toBeFocused();
      await page.keyboard.press('Enter');
      await expect
        .poll(() => Number(new URL(page.url()).searchParams.get('atSeq')))
        .toBeGreaterThan(0);
      if (
        (width === 390 && entry === 'graph') ||
        (width === 1440 && entry === 'trace') ||
        (width === 1080 && entry === 'standalone')
      ) {
        await page.screenshot({
          path: testInfo.outputPath(`replay-${entry}-${locale}-${width}.png`),
        });
      }
      await page.keyboard.press('Tab');
      await expect(controls.getByRole('button', { name: l.live, exact: true })).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(controls).toHaveCount(0);
      await expect(launcher).toBeFocused();
      const returned = new URL(page.url()).searchParams;
      expect(returned.get('execution')).toBe(original.get('execution'));
      if (entry === 'graph')
        await expect(monitor.locator('[data-run-workspace-view="graph"]')).toBeVisible();
    }
    expect(corral.errors).toEqual([]);
  });
}

test.describe('current and explicitly selected runs', () => {
  let pending: ReturnType<typeof Promise.withResolvers<void>> | null = null;
  test.use({
    agentReply: {
      reply: () => 'Scripted reply',
      beforeReply: () => pending?.promise ?? Promise.resolve(),
    },
  });
  test.afterEach(() => {
    pending?.resolve();
    pending = null;
  });
  test('Back to live restores automatic following, but not a pinned run', async ({
    page,
    corral,
  }) => {
    const first = await startRun(page, corral, { definition: linearCorral(['writer']) });
    const status = (id: string) => corral.server.coordinator.getSnapshot(id).projection.status;
    await expect.poll(() => status(first.runId)).toBe('succeeded');
    const session = `${corral.server.url}/sessions/${first.sessionId}`;
    await page.goto(session);
    await page.getByRole('banner').getByRole('button', { name: 'Trace', exact: true }).click();
    const query = () => new URL(page.url()).searchParams;
    const replay = page
      .getByTestId('run-monitor')
      .filter({ visible: true })
      .getByRole('button', { name: 'Replay run', exact: true });
    const back = page
      .getByTestId('run-time-point')
      .getByRole('button', { name: 'Back to live', exact: true });
    await expect.poll(() => query().get('followRun')).toBe('true');
    await replay.press('Enter');
    await expect(back).toBeVisible();
    expect(query().has('followRun')).toBe(false);
    await back.press('Enter');
    await expect(replay).toBeFocused();
    await expect.poll(() => query().get('followRun')).toBe('true');
    const second = await startAnotherRun(page, first, 'next-after-replay');
    await expect.poll(() => query().get('run')).toBe(second);
    await expect.poll(() => status(second)).toBe('succeeded');
    await replay.press('Enter');
    await expect(back).toBeVisible();
    pending = Promise.withResolvers<void>();
    const third = await startAnotherRun(page, first, 'next-during-replay');
    await expect.poll(() => status(third)).toBe('running');
    await expect(page.getByTestId('run-active-elsewhere')).toBeVisible();
    expect(query().get('run')).toBe(second);
    await back.press('Enter');
    await expect.poll(() => query().get('run')).toBe(third);
    expect(query().get('followRun')).toBe('true');
    expect(query().has('atSeq')).toBe(false);
    await expect(panelTabNamed(page, 'Run #3')).toBeFocused();
    await page.goto(`${session}?panel=run&trace=true&run=${first.runId}`);
    await replay.press('Enter');
    await back.press('Enter');
    await expect(replay).toBeFocused();
    expect(query().get('run')).toBe(first.runId);
    expect(query().has('followRun')).toBe(false);
    pending.resolve();
    pending = null;
    await expect.poll(() => status(third)).toBe('succeeded');
    await expect(page.getByTestId('run-active-elsewhere')).toBeHidden();
    expect(query().get('run')).toBe(first.runId);
    expect(corral.errors).toEqual([]);
  });

  test('automatic Trace follows new runs; choosing history pins it across later runs and reload', async ({
    page,
    corral,
  }, testInfo) => {
    const first = await startRun(page, corral, { definition: linearCorral(['writer']) });
    const status = (id: string) => corral.server.coordinator.getSnapshot(id).projection.status;
    await expect.poll(() => status(first.runId)).toBe('succeeded');
    await page.goto(`${corral.server.url}/sessions/${first.sessionId}`);
    await page.getByRole('banner').getByRole('button', { name: 'Trace', exact: true }).click();
    const which = () => new URL(page.url()).searchParams.get('run');
    await expect.poll(which).toBe(first.runId);
    const second = await startAnotherRun(page, first, 'auto-follow-second');
    await expect.poll(which, { timeout: 15_000 }).toBe(second);
    await expect.poll(() => status(second)).toBe('succeeded');
    await openPanelTab(page, 'Runs', { run: 1 });
    await expect.poll(which).toBe(first.runId);
    pending = Promise.withResolvers<void>();
    const third = await startAnotherRun(page, first, 'explicit-pin-third');
    await expect.poll(() => status(third)).toBe('running');
    await page.reload();
    await expect(panelTabNamed(page, 'Run #1')).toHaveAttribute('aria-selected', 'true');
    expect(which()).toBe(first.runId);
    const pin = page.getByTestId('run-active-elsewhere');
    await expect(
      pin.getByRole('button', { name: 'View current run #3', exact: true }),
    ).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('history-pin-and-follow.png') });
    await pin.getByRole('button').press('Enter');
    await expect.poll(which).toBe(third);
    pending?.resolve();
    pending = null;
    await expect.poll(() => status(third)).toBe('succeeded');
    const fourth = await startAnotherRun(page, first, 'follow-again');
    await expect.poll(which, { timeout: 15_000 }).toBe(fourth);
    expect(corral.errors).toEqual([]);
  });
});

for (const locale of ['en', 'ko'] as const) {
  test(`empty run address and palette explain the same next step (${locale})`, async ({
    page,
    corral,
  }) => {
    await page.addInitScript((value) => localStorage.setItem('corral:locale', value), locale);
    await corral.open('/run');
    const empty = page.getByTestId('no-runs');
    const next = empty.getByRole('link', {
      name: locale === 'ko' ? '새 대화' : 'New conversation',
      exact: true,
    });
    await expect(next).toBeVisible();
    const home = `${corral.server.url}/projects/default`;
    await page.goto(home);
    await page.getByRole('banner').waitFor();
    await page.keyboard.press('Control+k');
    const box = page.getByRole('dialog').getByRole('combobox');
    await box.fill(locale === 'ko' ? '실행 열기' : 'Open Run');
    const item = page
      .getByRole('option', { name: locale === 'ko' ? /실행 열기/ : /Open Run/i })
      .first();
    await expect(item).toBeVisible();
    await item.click();
    await expect(page).toHaveURL(/\/run$/);
    await expect(next).toBeVisible();
    await next.press('Enter');
    await expect(page).toHaveURL(/\/sessions\/session_/);
    expect(corral.errors).toEqual([]);
  });
}
