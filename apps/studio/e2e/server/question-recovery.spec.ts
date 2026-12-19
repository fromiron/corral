import { fauxAssistantMessage, fauxToolCall } from '@corral/server/testing';
import { newConversation, requestBox, stopRun } from '../workbench.ts';
import { expect, loadTools, test } from './harness.ts';

test.use({ live: true, codexLogin: true, reasoningApi: true });

for (const early of [true, false]) {
  test(`an unanswered question recorded ${early ? 'before' : 'after'} the start entry survives restart`, async ({
    page,
    corral,
  }) => {
    const prompt = 'Which layout should I keep?';
    const answer = 'Compact';
    let release = () => {};
    const startRecorded = new Promise<void>((resolve) => {
      release = resolve;
    });
    let delivered = false;
    corral.fake?.setResponses([
      loadTools('ask_user'),
      async () => {
        if (!early) await startRecorded;
        return fauxAssistantMessage(
          [
            fauxToolCall('ask_user', {
              key: 'layout',
              questions: [{ id: 'layout', kind: 'text', prompt }],
            }),
          ],
          { stopReason: 'toolUse' },
        );
      },
      (context) => {
        delivered = JSON.stringify(context.messages).includes(answer);
        return fauxAssistantMessage('Recorded.');
      },
    ]);
    await corral.open('/');
    await newConversation(page);
    await expect(page).toHaveURL(/\/sessions\/session_/);
    const path = new URL(page.url()).pathname;
    if (early) {
      // Delay the start receipt, not the user. An already running agent may ask before
      // the composer records the message that started it.
      let delayed = false;
      await page.route('**/api/v1/runs', async (route) => {
        if (delayed || route.request().method() !== 'POST') return route.continue();
        delayed = true;
        const response = await route.fetch();
        await expect
          .poll(() => corral.server.coordinator.listRuns()[0]?.status)
          .toBe('awaiting_user');
        await route.fulfill({ response });
      });
    }
    try {
      await requestBox(page).fill('Help me decide a layout option.');
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      await expect
        .poll(async () => {
          const session = await page.request.get(`${corral.server.url}/api/v1${path}`);
          return (await session.json()).entries[0]?.runId;
        })
        .toBeTruthy();
    } finally {
      release();
    }
    const timeline = page.getByTestId('chat-timeline');
    const question = page.getByTestId('chat-composer').locator('[data-question]');
    await expect(question).toContainText(prompt);
    await page.reload();
    await expect(question).toContainText(prompt);
    await expect(
      question.getByRole('button', { name: 'Send answer to this run', exact: true }),
    ).toBeVisible();
    await corral.restart();
    if (!early) await page.setViewportSize({ width: 390, height: 844 });
    await corral.open(path);
    await expect(question).toContainText(prompt);
    await expect(question.getByRole('button', { name: 'Attach files' })).toHaveCount(0);
    await expect(question).toContainText('Another accepted request closes this question');
    await expect(
      timeline.getByRole('button', { name: 'Run original request again', exact: true }),
    ).toBeVisible();
    const input = question.getByRole('textbox', { name: 'Your answer' });
    await input.fill(answer);
    await input.press('Enter');
    expect(corral.server.coordinator.listRuns()).toHaveLength(1);
    await input.press('Tab');
    const send = question.getByRole('button', {
      name: 'Send this answer as a new request',
      exact: true,
    });
    await expect(send).toBeFocused();
    await expect(send).toBeInViewport({ ratio: 1 });
    await send.press('Enter');
    await expect(timeline).toContainText('Recorded.');
    expect(delivered).toBe(true);
    expect(corral.server.coordinator.listRuns().map((run) => run.status)).toEqual([
      'succeeded',
      'interrupted',
    ]);
    await corral.restart();
    await corral.open(path);
    const reply = timeline.getByTestId('recovered-answer');
    await expect(reply.locator('blockquote')).toContainText(prompt);
    await expect(reply.locator('blockquote')).not.toContainText(answer);
    await expect(reply).toContainText('Agent asked');
    await expect(reply).toContainText('My answer');
    await expect(reply).toContainText(answer);
    await expect(timeline.getByTestId('question-receipt')).toHaveCount(0);
    await expect(question).toHaveCount(0);
    expect(corral.server.coordinator.listRuns()).toHaveLength(2);
  });
}

for (const earlier of [true, false]) {
  test(`a request queued ${earlier ? 'before' : 'after'} the question is not an answer`, async ({
    page,
    corral,
  }) => {
    const prompt = 'Which theme should I use?';
    const original = 'Plan a graphic.';
    const queued = 'Separately, list the assets.';
    let release = () => {};
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    corral.fake?.setResponses([
      loadTools('ask_user'),
      async () => {
        await hold;
        return fauxAssistantMessage(
          [
            fauxToolCall('ask_user', {
              key: 'theme',
              questions: [{ id: 'theme', kind: 'text', prompt }],
            }),
          ],
          { stopReason: 'toolUse' },
        );
      },
      () => fauxAssistantMessage('Planned.'),
    ]);
    await corral.open('/');
    await newConversation(page);
    await expect(page).toHaveURL(/\/sessions\/session_/);
    const path = new URL(page.url()).pathname;
    const timeline = page.getByTestId('chat-timeline');
    const question = page.getByTestId('chat-composer').locator('[data-question]');
    const box = requestBox(page);
    try {
      await box.fill(original);
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      await expect.poll(() => corral.server.coordinator.listRuns()[0]?.status).toBe('running');
      if (!earlier) {
        release();
        await expect(question).toContainText(prompt);
      }

      await box.fill(queued);
      await expect(page.getByRole('button', { name: 'Send as the next request' })).toBeVisible();
      await box.press('Alt+Enter');
      await expect(page.getByRole('region', { name: 'Queued requests' })).toContainText(queued);
      const auto = page.getByRole('switch', {
        name: 'Start the next queued request when the run ends',
        exact: true,
      });
      await auto.click();
      await expect(auto).not.toBeChecked();
    } finally {
      release();
    }
    await expect(question).toContainText(prompt);
    await corral.restart();
    await corral.open(path);
    await expect(timeline).toContainText('Interrupted');
    await expect(page.getByRole('region', { name: 'Queued requests' })).toContainText(queued);
    await expect(question).toHaveCount(earlier ? 1 : 0);
    await expect(timeline.getByTestId('question-receipt')).toHaveCount(0);
    await expect(timeline.getByTestId('recovered-answer')).toHaveCount(0);
    expect(corral.server.coordinator.listRuns()).toHaveLength(1);
    if (earlier) {
      await timeline
        .getByRole('button', { name: 'Run original request again', exact: true })
        .click();
      await expect(timeline).toContainText('Planned.');
      const session = await page.request.get(`${corral.server.url}/api/v1${path}`);
      expect((await session.json()).entries.map((entry: { text: string }) => entry.text)).toEqual([
        original,
        queued,
        original,
      ]);
      expect(corral.server.coordinator.listRuns()).toHaveLength(2);
    }
  });
}

for (const cancel of [true, false]) {
  test(`a live question ${cancel ? 'cancelled without answering' : 'answered from the keyboard'} keeps the right receipt after restart`, async ({
    page,
    corral,
  }) => {
    const prompt = 'Should the list show a preview?';
    const answer = 'Prefer no preview';
    let delivered = false;
    corral.fake?.setResponses([
      loadTools('ask_user'),
      () =>
        fauxAssistantMessage(
          [
            fauxToolCall('ask_user', {
              key: 'preview_key',
              questions: [{ id: 'preview_id', kind: 'text', prompt }],
            }),
          ],
          { stopReason: 'toolUse' },
        ),
      (context) => {
        delivered = JSON.stringify(context.messages).includes(answer);
        return fauxAssistantMessage('Understood.');
      },
    ]);
    await corral.open('/');
    await newConversation(page);
    await expect(page).toHaveURL(/\/sessions\/session_/);
    const path = new URL(page.url()).pathname;
    await requestBox(page).fill('Help me choose the list design.');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    const timeline = page.getByTestId('chat-timeline');
    const question = page.getByTestId('chat-composer').locator('[data-question]');
    await expect(question).toContainText(prompt);
    await page.reload();
    await expect(question).toContainText(prompt);
    if (cancel) await stopRun(page);
    else {
      const other = await page.context().newPage();
      try {
        await other.goto(page.url());
        const otherTimeline = other.getByTestId('chat-timeline');
        await expect(other.getByTestId('chat-composer').locator('[data-question]')).toContainText(
          prompt,
        );
        await requestBox(other).fill('Unsent next request');
        await page.bringToFront();
        const input = question.getByRole('textbox', { name: 'Your answer' });
        await input.fill(answer);
        await input.press('Tab');
        await page.keyboard.press('Tab');
        const send = question.getByRole('button', { name: 'Send answer to this run', exact: true });
        await expect(send).toBeFocused();
        await send.press('Enter');
        await expect(otherTimeline.getByTestId('question-receipt')).toHaveCount(1);
        await expect(other.getByTestId('chat-composer').locator('[data-question]')).toHaveCount(0);
        await expect(requestBox(other)).toHaveValue('Unsent next request');
      } finally {
        await other.close();
      }
    }
    await expect
      .poll(() => corral.server.coordinator.listRuns().map((run) => run.status))
      .toEqual([cancel ? 'cancelled' : 'succeeded']);
    expect(delivered).toBe(!cancel);
    const receipt = timeline.getByTestId('question-receipt');
    await expect(question).toHaveCount(0);
    await expect(receipt).toHaveCount(cancel ? 0 : 1);
    await corral.restart();
    await corral.open(path);
    await expect(timeline).toContainText(cancel ? 'Cancelled' : 'Understood.');
    await expect(receipt).toHaveCount(cancel ? 0 : 1);
    if (!cancel)
      await expect(receipt).toContainText('You replied to this run · Original text not retained');
    await expect(timeline).not.toContainText(prompt);
    await expect(timeline).not.toContainText(answer);
    await expect(timeline).not.toContainText('preview_key');
    const session = await page.request.get(`${corral.server.url}/api/v1${path}`);
    expect((await session.json()).entries).toHaveLength(1);
    expect(corral.server.coordinator.listRuns()).toHaveLength(1);
  });
}
