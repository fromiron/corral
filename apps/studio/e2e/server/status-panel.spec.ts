import { fauxAssistantMessage, fauxToolCall } from '@corral/server/testing';
import { approvalResearchTeam } from '../../src/demo/testing/approval-team.ts';
import { newConversation } from '../workbench.ts';
import { expect, loadTools, test } from './harness.ts';

test.use({ live: true, codexLogin: true, reasoningApi: true });

for (const [locale, width] of [
  ['en', 1440],
  ['ko', 390],
] as const) {
  test(`a question docks without taking the request draft (${locale})`, async ({
    page,
    corral,
  }) => {
    let release = () => {};
    const ready = new Promise<void>((resolve) => {
      release = resolve;
    });
    const prompt =
      locale === 'en'
        ? 'Which layout should we keep?'
        : '어떤 레이아웃을 남길까요? 표와 목록에서 함께 사용할 버전을 골라 주세요. 화면이 좁을 때의 줄바꿈도 확인해 주세요.';
    const draft = locale === 'en' ? 'Also check the mobile layout.' : '모바일 화면도 확인해 줘.';
    corral.fake?.setResponses([
      loadTools('ask_user'),
      async () => {
        await ready;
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
      () => fauxAssistantMessage('Done.'),
    ]);
    await corral.open('/');
    await newConversation(page);
    await page.setViewportSize({ width, height: 900 });
    if (locale === 'ko') {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.evaluate(() => localStorage.setItem('corral:locale', 'ko'));
      await page.reload();
    }
    const dock = page.getByTestId('chat-composer');
    const box = dock.locator('[data-slot="composer-card"] textarea').first();
    const bar = dock.getByTestId('activity-bar');
    try {
      await box.fill(locale === 'en' ? 'Choose the list layout.' : '목록 화면을 골라 줘.');
      await box.press('Enter');
      await expect.poll(() => corral.server.coordinator.listRuns()[0]?.status).toBe('running');
      await box.fill(draft);
      await expect(bar).toHaveAttribute('data-live', '');
    } finally {
      release();
    }
    const question = page.locator('[data-pending-tray] [data-question]');
    await expect(question).toContainText(prompt);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    await expect(box).toBeFocused();
    await expect(dock.locator('[data-question]')).toBeVisible({ timeout: 2500 });
    await expect(page.getByTestId('chat-timeline').locator('[data-question]')).toHaveCount(0);
    const answer = question.locator('input:not([type="file"])').first();
    await answer.fill('Compact');
    const details = bar.locator('[data-panel-activity]');
    await details.press('Enter');
    await expect(answer).toBeHidden();
    await details.press('Enter');
    await expect(answer).toBeVisible();
    await expect(answer).toHaveValue('Compact');
    const toggle = bar.locator('[data-activity-toggle]');
    await toggle.press('Enter');
    await expect(answer).toBeHidden();
    await toggle.press('Enter');
    await expect(answer).toBeVisible();
    await expect(answer).toHaveValue('Compact');
    await expect(box).toHaveValue(draft);
    await answer.press('Enter');
    expect(corral.server.coordinator.listRuns()[0]?.status).toBe('awaiting_user');
    const submit = question.locator('button[data-answer-submit]');
    await expect(submit).toBeEnabled();
    await submit.press('Enter');
    await expect(page.getByTestId('question-receipt')).toHaveCount(1);
    await expect(box).toHaveValue(draft);
    await expect(question).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    expect(corral.errors).toEqual([]);
  });
}

for (const language of ['en', 'ko'] as const) {
  for (const route of ['answer', 'draft'] as const) {
    test(`only the selected ${route} becomes a new request after restart at 390px (${language})`, async ({
      page,
      corral,
    }) => {
      const ko = language === 'ko';
      const sent = ko ? '모바일 레이아웃도 골라 줘.' : 'Choose a mobile layout.';
      const prompt = ko ? '어떤 버전을 둘까요?' : 'Which version should we keep?';
      const draft = ko
        ? '아래 초안: 다른 작업을 확인해 줘.'
        : 'Separate draft: check the other task.';
      const answer = ko ? '간결한 버전' : 'Compact version';
      const answerAction = ko ? '이 답변으로 새 요청' : 'Send this answer as a new request';
      const draftAction = ko ? '아래 초안으로 새 요청' : 'Send the draft below as a new request';
      corral.fake?.setResponses([
        loadTools('ask_user'),
        fauxAssistantMessage(
          [
            fauxToolCall('ask_user', {
              key: 'layout',
              questions: [{ id: 'layout', kind: 'text', prompt }],
            }),
          ],
          { stopReason: 'toolUse' },
        ),
        () => fauxAssistantMessage('Recorded.'),
      ]);
      await corral.open('/');
      await newConversation(page);
      const path = new URL(page.url()).pathname;
      const dock = page.getByTestId('chat-composer');
      const box = dock.locator('[data-slot="composer-card"] textarea').first();
      await box.fill(sent);
      await box.press('Enter');
      const question = dock.locator('[data-question]');
      await expect(question).toContainText(prompt);
      const runId = corral.server.coordinator.listRuns()[0]?.runId;
      if (!runId) throw new Error('Expected a run waiting for the question');
      await expect(dock.locator('[data-recovery-warning]')).toHaveCount(0);
      await box.fill(draft);
      await box.press('End');
      await box.blur();
      await page.evaluate((locale) => localStorage.setItem('corral:locale', locale), language);
      await page.setViewportSize({ width: 390, height: 844 });
      // Leave before stopping the server so the deliberate disconnect is not a console
      // failure. The recovery suite separately covers restarting with the question open.
      await page.goto('about:blank');
      await corral.restart();
      await corral.open(path);
      await expect(question).toContainText(prompt);
      await expect(box).toHaveValue(draft);
      const review = dock.locator(`[data-panel-link="${runId}"]`);
      await expect(review).toHaveText(ko ? '실행 #1 확인' : 'Review run #1');
      const warning = dock.locator(`[data-recovery-warning="${runId}"]`);
      await expect(warning).toContainText(ko ? '확인하지 못한 작업' : 'unconfirmed outcome');
      if (route === 'answer') {
        await review.click();
        await expect.poll(() => new URL(page.url()).searchParams.get('run')).toBe(runId);
        await expect(page.getByTestId('run-monitor')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(question).toBeVisible();
        await expect(box).toHaveValue(draft);
      }
      const input = question.locator('input:not([type="file"])').first();
      await input.fill(answer);
      const upper = question.getByRole('button', { name: answerAction, exact: true });
      const lower = dock.getByRole('button', { name: draftAction, exact: true });
      await expect(upper).toBeVisible();
      await expect(lower).toBeVisible();
      await expect(question).toContainText(
        ko
          ? '다른 요청이 접수되면 이 질문은 닫힙니다'
          : 'Another accepted request closes this question',
      );
      await expect(
        page.getByTestId('chat-timeline').getByTestId('run-result-line'),
      ).not.toContainText(ko ? '검사 미설정' : 'Checks not configured');
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        390,
      );
      await (route === 'answer' ? upper : lower).click();
      await expect(question).toHaveCount(0);
      await expect
        .poll(() => corral.server.coordinator.listRuns().map((run) => run.status))
        .toEqual(['succeeded', 'interrupted']);
      await expect(dock.locator('[data-recovery-warning]')).toHaveCount(0);
      await expect(review).toHaveCount(0);
      const state = await page.request.get(`${corral.server.url}/api/v1${path}`);
      const { entries } = await state.json();
      expect(entries).toHaveLength(2);
      expect(entries[1].text).toBe(route === 'answer' ? `${prompt}\n${answer}` : draft);
      if (route === 'answer') await expect(box).toHaveValue(draft);
      else await expect(box).toHaveValue('');
      expect(corral.errors).toEqual([]);
    });
  }
}

test('a second browser context resolving a question preserves the selected approval by ID and the composing draft', async ({
  page,
  corral,
}) => {
  corral.fake?.setResponses([
    loadTools('ask_user'),
    fauxAssistantMessage(
      [
        fauxToolCall('ask_user', {
          key: 'layout',
          questions: [{ id: 'layout', kind: 'text', prompt: 'Which layout do you prefer?' }],
        }),
      ],
      { stopReason: 'toolUse' },
    ),
    () => fauxAssistantMessage('Thank you.'),
  ]);
  await corral.open('/');
  await newConversation(page);
  const dock = page.getByTestId('chat-composer');
  const box = dock.locator('[data-slot="composer-card"] textarea').first();
  await box.fill('Please ask me which layout to keep.');
  await box.press('Enter');
  const question = dock.locator('[data-question]');
  await expect(question).toContainText('Which layout do you prefer?');
  const first = corral.server.coordinator.listRuns()[0];
  if (!first?.sessionId) throw new Error('Expected a first run in this conversation');
  const { runId, receipt } = corral.server.coordinator.startRun({
    schemaVersion: '0.1',
    commandId: 'review-approval',
    sessionId: first.sessionId,
    mode: 'mock',
    definition: approvalResearchTeam('review-approval').definition,
  });
  if (!runId) throw new Error(`Expected a pending review: ${receipt.error?.code}`);
  const snapshot = () => corral.server.coordinator.getSnapshot(runId).projection;
  await expect.poll(() => snapshot().status, { timeout: 15000 }).toBe('awaiting_user');
  const target = Object.values(snapshot().approvals).find((a) => a.status === 'pending');
  if (!target) throw new Error('Expected an approval in the second run');
  const browser = page.context().browser();
  if (!browser) throw new Error('Expected Chromium');
  const second = await browser.newContext({ storageState: await page.context().storageState() });
  const other = await second.newPage();
  await other.route('**/*', (route) =>
    new URL(route.request().url()).origin === new URL(page.url()).origin
      ? route.continue()
      : route.abort(),
  );
  try {
    await other.goto(page.url());
    const otherQuestion = other.getByTestId('chat-composer').locator('[data-question]');
    await expect(otherQuestion).toBeVisible();
    await page.bringToFront();
    await expect(dock.locator('[data-next-request]')).toBeVisible();
    await dock.locator('[data-next-request]').press('Enter');
    const bar = dock.getByTestId('activity-bar');
    await expect(bar).toHaveAttribute('data-panel-run', runId);
    await expect(bar).toContainText('2/2');
    const approval = dock.locator(`[data-approval="${target.approvalId}"]`);
    await expect(approval).toBeVisible();
    await expect(question).toBeHidden();
    await expect(approval).toContainText('draft v2');
    await box.fill('Keep this separate.');
    await box.dispatchEvent('compositionstart', { data: 'ㅎ' });
    await box.dispatchEvent('keydown', {
      key: 'Enter',
      code: 'Enter',
      keyCode: 229,
      isComposing: true,
    });
    await expect(box).toHaveValue('Keep this separate.');
    await otherQuestion.getByRole('textbox', { name: 'Your answer' }).fill('Compact');
    await otherQuestion.locator('button[data-answer-submit]').click();
    await expect(dock.locator('[data-next-request]')).toHaveCount(0);
    await expect(bar).toHaveAttribute('data-panel-run', runId);
    await expect(approval).toBeVisible();
    await expect(approval).toContainText('draft v2');
    await expect(box).toHaveValue('Keep this separate.');
    await expect(box).toBeFocused();
    await box.dispatchEvent('compositionend', { data: '한' });
    await box.press('Enter');
    await expect(approval).toBeVisible();
    expect(snapshot().approvals[target.approvalId]).toEqual(target);
    expect(corral.server.coordinator.getSnapshot(first.runId).projection.status).not.toBe(
      'awaiting_user',
    );
    expect(corral.errors).toEqual([]);
  } finally {
    await second.close();
  }
});
