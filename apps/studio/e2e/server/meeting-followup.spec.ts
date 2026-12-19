import { readFileSync } from 'node:fs';
import { simulatedReply } from '@corral/testkit';
import type { Page } from '@playwright/test';
import { expect, type Harness, test } from './harness.ts';

const messages = (locale: string) =>
  JSON.parse(
    readFileSync(
      new URL(`../../../../packages/react/src/messages/${locale}.json`, import.meta.url),
      'utf8',
    ),
  );
const title = 'Follow-up meeting';
async function createMeeting(page: Page, corral: Harness) {
  await corral.open('/');
  const id = await page.evaluate(async (name) => {
    const { csrfToken } = await (await fetch('/api/v1/session')).json();
    const response = await fetch('/api/v1/sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
      body: JSON.stringify({
        projectId: 'default',
        title: name,
        meeting: {
          version: 1,
          participants: [
            { participantId: 'p1', name: 'Alpha', prompt: '', modelProfile: 'model-a' },
            { participantId: 'p2', name: 'Beta', prompt: '', modelProfile: 'model-b' },
          ],
          secretary: { modelProfile: 'model-a' },
        },
      }),
    });
    if (!response.ok) throw new Error('Could not create meeting fixture');
    return (await response.json()).session.sessionId as string;
  }, title);
  await page.goto(`${corral.server.url}/sessions/${id}`);
  return id;
}
async function state(page: Page, id: string) {
  return (
    await page.request.get(new URL(`/api/v1/sessions/${id}/meeting`, page.url()).href)
  ).json();
}
async function finish(page: Page, id: string, index: number) {
  await expect
    .poll(async () =>
      (await state(page, id)).rounds[index]?.answers.every(
        (answer: { status: string }) => answer.status === 'answered',
      ),
    )
    .toBe(true);
}

for (const locale of ['en', 'ko']) {
  test.describe(`meeting follow-up ${locale}`, () => {
    test.use({ timezoneId: 'Asia/Tokyo', agentReply: { reply: simulatedReply } });
    test.beforeEach(async ({ page }) => {
      await page.addInitScript((language) => {
        localStorage.setItem('corral:locale', language);
        if (!localStorage.getItem('corral:workbench:v1'))
          localStorage.setItem(
            'corral:workbench:v1',
            JSON.stringify({ version: 1, sendKey: 'mod-enter' }),
          );
      }, locale);
    });
    test('respects send keys and restores an archived meeting from notice, menu and palette', async ({
      page,
      corral,
    }) => {
      const m = messages(locale);
      const id = await createMeeting(page, corral);
      const box = page.getByRole('textbox', { name: m.Meetings.message, exact: true });
      await box.fill('First line');
      await box.press('Enter');
      await expect(box).toHaveValue('First line\n');
      expect((await state(page, id)).rounds).toHaveLength(0);
      await box.press('Control+Enter');
      await finish(page, id, 0);
      await box.fill('Preserve my draft');
      const menu = page.getByRole('banner').getByRole('button', {
        name: m.Desktop.sessionActions.replace('{title}', title),
        exact: true,
      });
      const archive = async () => {
        await menu.click();
        await page.getByRole('menuitem', { name: m.Sessions.archive, exact: true }).click();
      };
      const notice = page.getByText(m.Sessions.archivedSending, { exact: true });
      await archive();
      await expect(notice).toBeVisible();
      await page.reload();
      await expect(notice).toBeVisible();
      await expect(box).toHaveValue('Preserve my draft');
      await page.getByRole('button', { name: m.Sessions.restoreSession, exact: true }).click();
      await expect(notice).toHaveCount(0);
      await archive();
      await menu.click();
      await page.getByRole('menuitem', { name: m.Sessions.restore, exact: true }).click();
      await expect(notice).toHaveCount(0);
      await archive();
      await page.keyboard.press('Control+k');
      const palette = page.getByRole('dialog');
      await palette.getByRole('combobox').fill(m.Commands.restore);
      // The command itself, not the palette's closing search for the same words.
      await palette.getByRole('option', { name: new RegExp(`^${m.Commands.restore} `) }).click();
      await expect(notice).toHaveCount(0);
      await expect(
        page.getByTestId('app-sidebar').locator(`[data-session-row] a[href="/sessions/${id}"]`),
      ).toBeVisible();
      await expect(box).toHaveValue('Preserve my draft');
      await page.evaluate(() => {
        const saved = JSON.parse(localStorage.getItem('corral:workbench:v1') ?? '{}');
        localStorage.setItem('corral:workbench:v1', JSON.stringify({ ...saved, sendKey: 'enter' }));
      });
      await page.reload();
      await expect(box).toHaveValue('Preserve my draft');
      await box.press('End');
      await box.press('Shift+Enter');
      await expect(box).toHaveValue('Preserve my draft\n');
      expect((await state(page, id)).rounds).toHaveLength(1);
      await box.press('Enter');
      await finish(page, id, 1);
      await page.screenshot({ path: test.info().outputPath(`meeting-restored-${locale}.png`) });
      expect(corral.errors).toEqual([]);
    });
    test('keeps a whiteboard action separate from typed words after reopening', async ({
      page,
      corral,
    }) => {
      const m = messages(locale).Meetings;
      const id = await createMeeting(page, corral);
      const box = page.getByRole('textbox', { name: m.message, exact: true });
      const views = page.locator('[data-meeting-views]');
      await box.fill('@Alpha Friday?');
      await box.press('Control+Enter');
      await finish(page, id, 0);
      await box.fill('My draft');
      await views.getByRole('button', { name: m.views.board, exact: true }).press('Enter');
      const ask = page
        .locator('[data-meeting-whiteboard]')
        .getByRole('button', { name: m.summarise, exact: true });
      await expect(ask).toBeEnabled();
      await ask.press('Enter');
      await finish(page, id, 1);
      await views.getByRole('button', { name: m.views.chat, exact: true }).press('Enter');
      await page.reload();
      const timeline = page.getByTestId('chat-timeline');
      const action = m.selection.reason.request_minutes;
      await expect(timeline.getByText(action, { exact: true })).toBeVisible();
      await expect(box).toHaveValue('My draft');
      const message = '@secretary ' + action;
      await box.fill(message);
      await box.press('Control+Enter');
      await finish(page, id, 2);
      await expect(timeline.getByText(message, { exact: true })).toBeVisible();
      const rounds = (await state(page, id)).rounds;
      expect(rounds[1]).toMatchObject({
        kind: 'secretary',
        message: null,
        selection: { reason: 'request_minutes' },
      });
      expect(rounds[2]).toMatchObject({ kind: 'secretary', message });
      expect(corral.errors).toEqual([]);
    });
    test('formats minutes in local time and keeps decision IDs in collapsed copyable details', async ({
      page,
      corral,
    }) => {
      const m = messages(locale);
      const id = await createMeeting(page, corral);
      const box = page.getByRole('textbox', { name: m.Meetings.message, exact: true });
      await box.fill('Discuss a plan');
      await box.press('Control+Enter');
      await finish(page, id, 0);
      await page.getByRole('button', { name: m.Meetings.summarise, exact: true }).click();
      await finish(page, id, 1);
      await page.getByRole('button', { name: m.Meetings.viewMinutes, exact: true }).first().click();
      await page
        .context()
        .grantPermissions(['clipboard-read', 'clipboard-write'], { origin: corral.server.url });
      const minutes = (await state(page, id)).minutes[0];
      const time = page.locator(`time[datetime="${minutes.createdAt}"]`);
      // The expected text comes from the browser's own ICU: Node's may carry other locale data
      // (its Korean short time reads "AM" where Chromium's reads "오전").
      await expect(time).toHaveText(
        await page.evaluate(
          ([at, tag]) =>
            new Intl.DateTimeFormat(tag, {
              dateStyle: 'short',
              timeStyle: 'medium',
              timeZone: 'Asia/Tokyo',
            }).format(new Date(at)),
          [minutes.createdAt, locale] as const,
        ),
      );
      await page
        .getByRole('button', { name: m.MeetingsDecisions.editCandidate, exact: true })
        .click();
      await page.getByRole('button', { name: m.MeetingsDecisions.adopt, exact: true }).click();
      await expect.poll(async () => (await state(page, id)).decisions.length).toBe(1);
      const decision = (await state(page, id)).decisions[0];
      // The gate names the decision by its version and its goal; the IDs stay in its details.
      const gate = page.locator('[data-decision-gate="decision"]');
      await expect(gate.locator('[data-gate-state]')).toHaveText(
        m.MeetingsDecisions.version.replace('{number}', '1'),
      );
      await expect(
        gate.getByRole('heading', { name: decision.content.goal, exact: true }),
      ).toBeVisible();
      await expect(gate).not.toContainText(decision.versionId, { useInnerText: true });
      const diagnostic = page
        .locator('details')
        .filter({ has: page.locator('pre').filter({ hasText: decision.versionId }) })
        .last();
      await expect(diagnostic).not.toHaveAttribute('open');
      await expect(diagnostic.locator('pre')).not.toBeVisible();
      await diagnostic.locator('summary').click();
      await expect(diagnostic.locator('pre')).toHaveText(decision.versionId);
      await diagnostic
        .getByRole('button', { name: m.Meetings.copyDiagnostics, exact: true })
        .click();
      await expect(
        diagnostic.getByRole('button', { name: m.Meetings.diagnosticsCopied, exact: true }),
      ).toBeVisible();
      await page.screenshot({ path: test.info().outputPath(`meeting-decision-${locale}.png`) });
      expect(corral.errors).toEqual([]);
    });
    test.describe('message budget', () => {
      test.use({
        providerOptions: { setup: () => ({ meetingBudget: { maxCalls: 2, maxConcurrent: 2 } }) },
        agentReply: {
          reply: (_turn, input) =>
            input.agent.name === 'Alpha'
              ? locale === 'ko'
                ? '이번에는 검색만 먼저 공개하죠. @Beta 어떻게 생각하세요?'
                : 'Let’s launch search first. @Beta what do you think?'
              : locale === 'ko'
                ? '필터는 다음 주에 공개해요.'
                : 'Save filters for next week.',
        },
      });
      test('keeps the budget decision and unsent draft when reviewing the whiteboard', async ({
        page,
        corral,
      }) => {
        const id = await createMeeting(page, corral);
        const m = messages(locale).Meetings;
        const box = page.getByRole('textbox', { name: m.message, exact: true });
        await box.fill(
          locale === 'ko'
            ? '@Alpha 금요일에 어떤 기능을 공개할까요?'
            : '@Alpha what should we release on Friday?',
        );
        await box.press('Control+Enter');
        await finish(page, id, 0);
        const action = page.getByRole('button', { name: m.budgetBoard, exact: true });
        await expect(action).toBeVisible();
        await expect
          .poll(async () => (await state(page, id)).rounds[1]?.answers[0].status)
          .toBe('stopped');
        expect((await state(page, id)).rounds[1].budgetLimit).toEqual({ kind: 'total', limit: 2 });
        const draft = locale === 'ko' ? '다음 주 일정은' : 'Next week’s schedule';
        await box.fill(draft);
        for (const width of [1440, 1080, 390]) {
          await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
          await expect(action).toBeInViewport();
          await expect
            .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
            .toBe(true);
          await page.screenshot({
            path: test.info().outputPath(`meeting-budget-${locale}-${width}.png`),
          });
        }
        await action.press('Enter');
        await expect(page.locator('[data-meeting-whiteboard]')).toBeVisible();
        await page
          .locator('[data-meeting-views]')
          .getByRole('button', { name: m.views.chat, exact: true })
          .press('Enter');
        await expect(box).toHaveValue(draft);
        await page.reload();
        await expect(box).toHaveValue(draft);
        await expect(action).toHaveCount(1);
        expect((await state(page, id)).rounds).toHaveLength(2);
        expect(corral.errors).toEqual([]);
      });
    });

    test.describe('provider failure', () => {
      test.use({
        agentReply: {
          reply: simulatedReply,
          beforeReply: async (_turn, input) => {
            if (input.agent.name === 'Secretary') throw new Error('HTTP 500: provider unavailable');
          },
        },
      });
      test('shows the reported cause in diagnostics with a readable localized explanation', async ({
        page,
        corral,
      }) => {
        const m = messages(locale);
        const id = await createMeeting(page, corral);
        const box = page.getByRole('textbox', { name: m.Meetings.message, exact: true });
        await box.fill('Discuss a plan');
        await box.press('Control+Enter');
        await finish(page, id, 0);
        await page.getByRole('button', { name: m.Meetings.summarise, exact: true }).click();
        await expect(
          page.getByText(m.Meetings.requestFailed.replace('{status}', '500'), { exact: true }),
        ).toBeVisible();
        const answer = page.getByRole('article', { name: m.Meetings.secretary, exact: true });
        await expect(answer.locator('details')).not.toHaveAttribute('open');
        await expect(answer.locator('pre')).not.toBeVisible();
        await answer.locator('summary').click();
        await expect(answer.locator('pre')).toContainText('HTTP 500: provider unavailable');
        await expect(
          page.getByRole('button', { name: m.Meetings.retrySummary, exact: true }),
        ).toBeVisible();
        await page.screenshot({ path: test.info().outputPath(`meeting-failure-${locale}.png`) });
        expect(corral.errors).toEqual([]);
      });
    });
  });
}
