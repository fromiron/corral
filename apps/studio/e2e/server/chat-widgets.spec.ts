import type { RunEvent } from '@corral/contracts';
import { fauxAssistantMessage, fauxToolCall } from '@corral/server/testing';
import type { Page } from '@playwright/test';
import { activityBar, activityLine, closePanel, requestBox } from '../workbench.ts';
import { expect, type Harness, loadTools, test } from './harness.ts';

// Deterministic provider responses exercise the production adapter, Coordinator,
// persisted plan bodies, subscriptions and Studio. No events or projections are injected.
test.use({ live: true, codexLogin: true, reasoningApi: true });

const titles = [
  'Read the existing conversation layout',
  'Choose a compact layout',
  'Update the chat widgets',
  'Check the composer controls',
  'Review the narrow layout',
  'Verify the result',
  'Record the outcome',
];

function gate() {
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { waiting, release };
}

function current(corral: Harness) {
  const run = corral.server.coordinator.listRuns()[0];
  if (!run) throw new Error('The UI has not started a run');
  return { runId: run.runId, ...corral.server.coordinator.getSnapshot(run.runId) };
}

function updatePlan(corral: Harness, completed: number, expectedRevision = completed) {
  return fauxAssistantMessage(
    [
      fauxToolCall('update_plan', {
        scope: 'execution',
        expectedRevision,
        criteriaVersionId: current(corral).projection.currentCriteriaVersionId,
        items: titles.map((title, index) => ({
          id: `step_${index + 1}`,
          title,
          status: index < completed ? 'completed' : index === completed ? 'in_progress' : 'pending',
        })),
      }),
    ],
    { stopReason: 'toolUse' },
  );
}

async function session(page: Page, corral: Harness) {
  await corral.open('/');
  await page.getByRole('button', { name: 'New conversation', exact: true }).click();
  await expect(page).toHaveURL(/\/sessions\/session_/);
}

async function send(page: Page, text: string) {
  await requestBox(page).fill(text);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
}

/** Overview is explicitly opened from the same trigger at every conversation width. */
async function openOverview(page: Page) {
  await expect(page.getByTestId('chat-timeline').getByTestId('session-summary-card')).toHaveCount(
    0,
  );
  const access = page.getByTestId('session-summary-trigger');
  const popup = page.getByTestId('session-summary-popup');
  await expect(access).toBeVisible();
  if (!(await popup.isVisible())) await access.click();
  const widgets = page.locator('[data-testid="session-summary-card"]:visible');
  await expect(widgets).toHaveCount(1);
  return widgets;
}

async function closeOverview(page: Page) {
  const popup = page.getByTestId('session-summary-popup');
  if (await popup.isVisible()) {
    await page.keyboard.press('Escape');
    await expect(popup).toBeHidden();
  }
}
test('plain completion is announced once and opening history is silent', async ({
  page,
  corral,
}) => {
  const finish = gate();
  corral.fake?.setResponses([
    async () => {
      await finish.waiting;
      return fauxAssistantMessage('The requested review is complete.');
    },
  ]);
  try {
    await session(page, corral);
    await send(page, 'Review the current state.');
    const dock = activityBar(page);
    // The run row says the state in words; the activity bar, with the row on screen, does not.
    await expect(dock).toHaveAttribute('data-run', 'working');
    await expect(page.getByRole('banner')).not.toContainText('Working');
    await expect(activityLine(page).getByText('Working', { exact: true })).toHaveCount(0);
    await expect(
      page.getByTestId('chat-timeline').getByText('Created', { exact: true }),
    ).toHaveCount(0);
    finish.release();
    await expect(
      dock.locator('[aria-live="polite"]').filter({ hasText: 'Run status: Completed' }),
    ).toHaveCount(1);
    // The sidebar row says the run ended through its mark's name, not in words (presence.md).
    const sessionId = new URL(page.url()).pathname.split('/')[2];
    await expect(
      page
        .getByTestId('app-sidebar')
        .locator(`[data-session-row="${sessionId}"]`)
        .getByRole('img', { name: 'Completed', exact: true }),
    ).toBeVisible();
    await page.reload();
    await expect(page.getByTestId('chat-timeline')).toContainText(
      'The requested review is complete.',
    );
    await expect(activityBar(page).locator('[aria-live="polite"]')).not.toContainText([
      'Run status: Completed',
    ]);
    expect(corral.errors).toEqual([]);
  } finally {
    finish.release();
  }
});

test('live plans, context, manual collapse and an answer use the primary session flow', async ({
  page,
  corral,
}, testInfo) => {
  const next = gate();
  const later = gate();
  const ask = gate();
  const subscriptions: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (/\/runs\/[^/]+\/events$/.test(url.pathname)) subscriptions.push(url.pathname);
  });
  corral.fake?.setResponses([
    loadTools('update_plan', 'ask_user'),
    () => updatePlan(corral, 0),
    async () => {
      await next.waiting;
      return updatePlan(corral, 1);
    },
    async () => {
      await later.waiting;
      return updatePlan(corral, 2);
    },
    async () => {
      await ask.waiting;
      return fauxAssistantMessage(
        [
          fauxToolCall('ask_user', {
            key: 'layout',
            questions: [{ id: 'layout', kind: 'text', prompt: 'Which layout should I keep?' }],
          }),
        ],
        { stopReason: 'toolUse' },
      );
    },
    (context) => {
      expect(JSON.stringify(context.messages)).toContain('The compact layout');
      return fauxAssistantMessage('The compact chat layout is ready for review.');
    },
  ]);

  try {
    await session(page, corral);
    await expect(
      page.getByTestId('chat-composer').getByRole('button', { name: /^Model(: .+)?$/ }),
    ).toHaveAttribute('aria-description', /^From next request · /);
    await send(page, 'Review and update the chat layout in several steps.');
    const plan = page.getByTestId('composer-work-plan');
    const bar = activityBar(page);
    const count = bar.getByTestId('activity-plan');
    const toggle = bar.locator('[data-activity-toggle]');
    await expect(count).toHaveText('Plan 0/7');
    await expect(bar).toBeVisible();
    await expect(bar.getByRole('link')).toHaveCount(0);
    // The run's record opens from its turn, not from the top bar.
    await page.getByTestId('turn-run').last().click();
    await expect
      .poll(() => new URL(page.url()).searchParams.get('run'))
      .toBe(current(corral).runId);
    await expect(page.getByTestId('run-summary')).toBeVisible();
    await closePanel(page);
    // A new plan is one line: its count and current step. The person expands it.
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(bar.getByTestId('activity-step')).toContainText(titles[0] ?? '');
    await expect(plan.getByRole('listitem')).toHaveCount(0);
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(plan.getByRole('listitem')).toHaveCount(5);
    await expect(page.getByTestId('run-monitor')).toBeHidden();
    await page.screenshot({ path: testInfo.outputPath('composer-plan-restored.png') });

    const widgets = await openOverview(page);
    await expect(widgets).toBeVisible();
    await expect(widgets.getByTestId('overview-plan')).toHaveCount(0);
    await expect(plan.getByRole('listitem')).toHaveCount(5);
    expect(await widgets.evaluate((node) => !!node.closest('[data-testid="chat-timeline"]'))).toBe(
      false,
    );
    expect(await plan.evaluate((node) => !!node.closest('[data-testid="chat-timeline"]'))).toBe(
      false,
    );
    const context = widgets.getByTestId('context-usage-chip');
    await expect(context).toBeVisible();
    await context.click();
    const inspector = page.getByTestId('context-inspector');
    await expect(inspector).toBeVisible();
    await expect(inspector).toContainText('System prompt');
    await expect(inspector).toContainText('Built-in tools');
    await expect(inspector).toContainText('Messages');
    // Escape steps back from the detail to the widgets, onto the card that opened it.
    await page.keyboard.press('Escape');
    await expect(inspector).toBeHidden();
    await expect(context.getByRole('button', { name: 'Open Context details' })).toBeFocused();
    await closeOverview(page);
    expect(
      subscriptions.filter((path) => path.includes(`/runs/${current(corral).runId}/events`)),
    ).toHaveLength(1);

    await plan.getByRole('button', { name: 'Show all 7', exact: true }).click();
    await expect(plan.getByRole('listitem')).toHaveCount(7);

    const input = requestBox(page);
    await input.fill('다음 요청 日本語');
    const originalInput = await input.elementHandle();
    await input.evaluate((element: HTMLTextAreaElement) => {
      element.setSelectionRange(3, 3);
      element.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    });
    next.release();
    await expect(count).toHaveText('Plan 1/7');
    expect(await originalInput?.evaluate((element) => element.isConnected)).toBe(true);
    await expect(input).toHaveValue('다음 요청 日本語');
    expect(await input.evaluate((element: HTMLTextAreaElement) => element.selectionStart)).toBe(3);
    await input.dispatchEvent('keydown', {
      key: 'Enter',
      ctrlKey: true,
      isComposing: true,
      keyCode: 229,
      bubbles: true,
    });
    await input.dispatchEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true });
    expect(corral.server.coordinator.listRuns()).toHaveLength(1);
    expect(current(corral).projection.status).toBe('running');
    await input.dispatchEvent('compositionend', { data: '語', bubbles: true });

    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(plan.getByRole('listitem')).toHaveCount(0);
    later.release();
    await expect(count).toHaveText('Plan 2/7');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    // Verify the unfinished checklist while its operational body is still owned by the live run.
    const liveSnapshot = current(corral);
    const liveRef = Object.values(liveSnapshot.projection.workPlans ?? {})[0];
    if (!liveRef) throw new Error('The live run must retain the plan reference');
    expect(liveRef.revision).toBe(3);
    const liveBody = JSON.parse(
      corral.server.coordinator.getArtifactText(liveSnapshot.runId, liveRef.bodyRef) ?? 'null',
    );
    expect(
      liveBody.items.filter((item: { status: string }) => item.status === 'completed'),
    ).toHaveLength(2);
    expect(liveBody.items[2].status).toBe('in_progress');
    ask.release();
    const question = page.getByRole('form', { name: 'Waiting for you' });
    // The question comes to the conversation's needed-now tray, in view: the bar does not repeat it.
    await expect(page.locator('[data-pending-tray]').getByRole('form')).toBeVisible();
    await expect(bar).not.toHaveAttribute('data-line', 'waiting');
    // Faux responses do not serialize a provider request or invoke onPayload.
    // Their assembled context must not be promoted to a complete measurement.
    await expect((await openOverview(page)).getByTestId('context-usage-chip')).not.toContainText(
      /Context about \d+%/,
    );
    await closeOverview(page);
    await expect(question).toBeVisible();
    await expect(question).toHaveCount(1);
    await question.getByRole('textbox', { name: 'Your answer' }).fill('The compact layout');
    await question.getByRole('button', { name: 'Send answer' }).click();
    await expect(page.getByTestId('chat-result')).toContainText('ready for review');
    await expect.poll(() => current(corral).projection.status).toBe('succeeded');
    await expect(count).toHaveText('Plan 2/7');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(bar).not.toHaveAttribute('data-line', 'waiting');
    await expect(input).toHaveValue('다음 요청 日本語');

    // Settlement retains the reference metadata, without keeping a historical plan-body archive.
    const snapshot = current(corral);
    const ref = Object.values(snapshot.projection.workPlans ?? {})[0];
    expect(ref?.revision).toBe(3);
    if (!ref) throw new Error('The Coordinator must retain the plan reference');
    expect(ref.bodyRef).toBe(liveRef.bodyRef);
    expect(corral.server.coordinator.getArtifactText(snapshot.runId, ref.bodyRef)).toBeNull();
    await toggle.click();
    await expect(plan.getByRole('listitem')).toHaveCount(7);
    expect(corral.errors).toEqual([]);
  } finally {
    next.release();
    later.release();
    ask.release();
  }
});

test.describe('serialized provider context', () => {
  test.use({ compatibleEndpoint: true, codexLogin: false, reasoningApi: false });

  test('the real provider payload reaches the context percentage and composition through a local endpoint', async ({
    page,
    corral,
  }) => {
    let request = 0;
    if (!corral.endpoint) throw new Error('The local compatible endpoint is required');
    corral.endpoint.setReply(() => {
      request += 1;
      if (request === 1)
        return { toolCall: { name: 'load_tools', args: { names: ['update_plan', 'ask_user'] } } };
      if (request === 2)
        return {
          toolCall: {
            name: 'update_plan',
            args: {
              scope: 'execution',
              expectedRevision: 0,
              criteriaVersionId: current(corral).projection.currentCriteriaVersionId,
              items: [
                { id: 'answer', title: 'Check the request and answer', status: 'in_progress' },
              ],
            },
          },
        };
      if (request === 3)
        return {
          toolCall: {
            name: 'ask_user',
            args: {
              key: 'context-check',
              questions: [{ id: 'confirm', kind: 'text', prompt: 'Keep the measured context?' }],
            },
          },
        };
      return 'The request used the recorded provider payload.';
    });
    await session(page, corral);
    await send(page, 'Read this text, make a short plan, and ask before answering.');
    await expect(
      page.locator('[data-pending-tray]').getByRole('form', { name: 'Waiting for you' }),
    ).toBeVisible();

    // Read back the persisted public event through the Coordinator's existing stream.
    const events: RunEvent[] = [];
    const stop = corral.server.coordinator.subscribe(current(corral).runId, 0, (event) =>
      events.push(event),
    );
    await expect
      .poll(() => events.filter((event) => event.type === 'model.payload_recorded').length)
      .toBe(3);
    stop();
    const payload = events.filter((event) => event.type === 'model.payload_recorded').at(-1);
    if (payload?.type !== 'model.payload_recorded')
      throw new Error('The provider must publish its final serialized payload measurement');
    const usage = payload.payload.contextUsage;
    expect(usage).toMatchObject({ coverage: 'request', completeness: 'complete' });
    expect(usage?.parts.find((part) => part.category === 'system_tools')?.tokens).toBeGreaterThan(
      0,
    );
    expect(usage?.usedTokens).toBe(usage?.parts.reduce((total, part) => total + part.tokens, 0));
    const context = (await openOverview(page)).getByTestId('context-usage-chip');
    await expect(context).toContainText(
      `Context about ${Math.round(((usage?.usedTokens ?? 0) / 8000) * 100)}%`,
    );
    await context.click();
    const inspector = page.getByTestId('context-inspector');
    await expect(inspector).toBeVisible();
    await expect(inspector).toContainText('/ 8,000 tokens');
    const requests = corral.endpoint.models.length;
    await inspector.getByRole('button', { name: 'Input only', exact: true }).press('Enter');
    await expect(
      inspector.getByRole('button', { name: 'Input only', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true');
    await expect(inspector).toContainText('Since previous request');
    expect(corral.endpoint.models).toHaveLength(requests);
    for (const [category, label] of [
      ['messages', 'Messages'],
      ['system_prompt', 'System prompt'],
      ['system_tools', 'Built-in tools'],
    ]) {
      const tokens = usage?.parts.find((part) => part.category === category)?.tokens;
      expect(tokens).toBeGreaterThan(0);
      await expect(inspector.getByRole('listitem').filter({ hasText: label })).toContainText(
        Number(tokens).toLocaleString('en-US'),
      );
    }
    await page.keyboard.press('Escape');
    await expect(inspector).toBeHidden();
    await closeOverview(page);
    const question = page.getByRole('form', { name: 'Waiting for you' });
    await question.getByRole('textbox', { name: 'Your answer' }).fill('Keep it.');
    await question.getByRole('button', { name: 'Send answer' }).click();
    await expect(page.getByTestId('chat-result')).toContainText('recorded provider payload');
    await expect.poll(() => current(corral).projection.status).toBe('succeeded');
    expect(corral.endpoint.models.every((model) => model === 'llama3.2')).toBe(true);
    expect(corral.errors).toEqual([]);
  });
});

test('a newer result leaves the earlier result open and preserves the draft', async ({
  page,
  corral,
}) => {
  await session(page, corral);
  corral.fake?.answerWith('Earlier result.');
  await send(page, 'Write the earlier result.');
  const earlierAnswer = page.getByTestId('chat-result').filter({ hasText: 'Earlier result.' });
  await expect(earlierAnswer).toBeVisible();
  await expect.poll(() => current(corral).projection.status).toBe('succeeded');
  const earlier = current(corral);
  const earlierRunId = earlier.runId;
  const earlierResultId = earlier.projection.output?.artifactVersionIds[0];
  if (!earlierResultId) throw new Error('The first completed run must have a final result');
  const earlierLink = page
    .getByTestId('chat-timeline')
    .getByRole('link', { name: 'Open in Results', exact: true })
    .and(page.locator(`[href*="result=${encodeURIComponent(earlierResultId)}"]`));
  const earlierBody = corral.server.coordinator.getArtifactText(earlierRunId, earlierResultId);
  expect(earlierBody).toContain('Earlier result.');
  const earlierAuthor = earlier.projection.artifacts[earlierResultId]?.authorExecutionId;
  expect(earlierAuthor).toBeTruthy();
  const next = gate();
  corral.fake?.setResponses([
    loadTools('update_plan'),
    () => updatePlan(corral, 0),
    async () => {
      await next.waiting;
      return fauxAssistantMessage('The next version is available.');
    },
  ]);
  try {
    await send(page, 'Update the layout with a new result.');
    const toggle = activityBar(page).getByTestId('activity-plan');
    await expect(toggle).toHaveText('Plan 0/7');
    const activeRunId = current(corral).runId;
    expect(activeRunId).not.toBe(earlierRunId);
    await requestBox(page).fill('Do not replace this draft.');

    await earlierLink.click();
    await expect.poll(() => new URL(page.url()).searchParams.get('run')).toBe(earlierRunId);
    await expect(page).toHaveURL(new RegExp(`result=${earlierResultId}`));
    await expect(page.getByTestId('result-body')).toContainText('Earlier result.');
    // The run record shows the earlier run; the conversation's bar keeps the active run's plan
    // (chat-widgets-contract.md 3.1).
    await expect(toggle).toHaveText('Plan 0/7');
    expect(current(corral).runId).toBe(activeRunId);
    await closePanel(page);
    await expect(toggle).toHaveText('Plan 0/7');
    await expect(requestBox(page)).toHaveValue('Do not replace this draft.');
    expect(current(corral).runId).toBe(activeRunId);
    await earlierLink.click();
    await expect.poll(() => new URL(page.url()).searchParams.get('run')).toBe(earlierRunId);
    await expect(page).toHaveURL(new RegExp(`result=${earlierResultId}`));
    await expect(page.getByTestId('result-body')).toContainText('Earlier result.');

    next.release();
    await expect.poll(() => current(corral).projection.status).toBe('succeeded');
    // Ended, the run that was active is the last run, and the bar still reads its plan.
    await expect(toggle).toHaveText(/^Plan \d+\/7$/);
    const laterAnswer = page
      .getByTestId('chat-result')
      .filter({ hasText: 'The next version is available.' });
    await expect(laterAnswer).toBeVisible();

    const retained =
      corral.server.coordinator.getSnapshot(earlierRunId).projection.artifacts[earlierResultId];
    expect(retained?.authorExecutionId).toBe(earlierAuthor);
    expect(corral.server.coordinator.getArtifactText(earlierRunId, earlierResultId)).toBe(
      earlierBody,
    );
    expect(corral.server.coordinator.getConversationTurn(earlierRunId)?.answer).toContain(
      'Earlier result.',
    );
    expect(current(corral).runId).toBe(activeRunId);
    await expect.poll(() => new URL(page.url()).searchParams.get('run')).toBe(earlierRunId);
    await expect(page).toHaveURL(new RegExp(`result=${earlierResultId}`));
    await expect(page.getByTestId('result-body')).toHaveText('Earlier result.');
    await closePanel(page);
    await expect(earlierAnswer).toBeVisible();
    await expect(requestBox(page)).toHaveValue('Do not replace this draft.');

    await earlierLink.click();
    await expect.poll(() => new URL(page.url()).searchParams.get('run')).toBe(earlierRunId);
    await expect(page).toHaveURL(new RegExp(`result=${earlierResultId}`));
    await expect(page.getByTestId('result-body')).toHaveText('Earlier result.');
    await expect(requestBox(page)).toHaveValue('Do not replace this draft.');
    expect(corral.errors).toEqual([]);
  } finally {
    next.release();
  }
});

test('a finished checklist does not finish its run, and the plan stays one line unless opened', async ({
  page,
  corral,
}) => {
  const completePlan = gate();
  const completeRun = gate();
  corral.fake?.setResponses([
    loadTools('update_plan'),
    () => updatePlan(corral, 0),
    async () => {
      await completePlan.waiting;
      return updatePlan(corral, 7, 1);
    },
    async () => {
      await completeRun.waiting;
      return fauxAssistantMessage('The completed checklist has a final result.');
    },
  ]);
  try {
    await session(page, corral);
    await send(page, 'Complete the checklist and then submit its result.');
    const plan = page.getByTestId('composer-work-plan');
    const count = activityBar(page).getByTestId('activity-plan');
    const toggle = activityBar(page).locator('[data-activity-toggle]');
    await expect(count).toHaveText('Plan 0/7');
    completePlan.release();
    await expect(count).toContainText('7/7');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    // Live with the plan complete, the line says the plan alone; the run row says it goes on.
    await expect(count).toHaveText('Plan 7/7');
    expect(current(corral).projection.status).toBe('running');
    completeRun.release();
    await expect.poll(() => current(corral).projection.status).toBe('succeeded');
    await expect(page.getByTestId('chat-result')).toContainText('final result');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(count).toHaveText('Plan 7/7');
    await expect(plan.getByRole('listitem')).toHaveCount(0);
    expect(corral.errors).toEqual([]);
  } finally {
    completePlan.release();
    completeRun.release();
  }
});

test('session details use only the free margin and return focus on resize and Escape', async ({
  page,
  corral,
}) => {
  await page.setViewportSize({ width: 1800, height: 850 });
  await session(page, corral);
  const trigger = page.getByRole('button', { name: 'Session details', exact: true });
  const inline = page.getByRole('complementary', { name: 'Session details' });
  const popup = page.getByRole('dialog', { name: 'Session details' });
  await expect(inline).toBeVisible();
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  const input = requestBox(page);
  const before = await input.boundingBox();
  await trigger.click();
  await expect(inline).toHaveCount(0);
  await expect(trigger).toBeFocused();
  expect(await input.boundingBox()).toEqual(before);
  await trigger.click();
  const folder = inline.getByRole('link', { name: 'No folder' });
  await page.getByTestId('chat-timeline').focus();
  await page.keyboard.press('Tab');
  await expect(folder).toBeFocused();
  await page.setViewportSize({ width: 1200, height: 850 });
  await expect(inline).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await trigger.click();
  await expect(popup).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(popup).toBeHidden();
  await expect(trigger).toBeFocused();
  expect(corral.errors).toEqual([]);
});
