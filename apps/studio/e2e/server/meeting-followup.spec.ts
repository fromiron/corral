import { readFileSync } from 'node:fs';
import { Gate, simulatedReply } from '@corral/testkit';
import type { Page } from '@playwright/test';
import { chooseRecipients, decisionPanel, recipients, takeNotes } from '../meetings.ts';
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

test.describe('meeting message recovery', () => {
  test.use({ agentReply: { reply: simulatedReply } });
  const lost = 'Failed to load resource: net::ERR_FAILED';

  async function open(page: Page, corral: Harness) {
    const id = await createMeeting(page, corral);
    const box = page.getByRole('textbox', { name: 'Meeting message', exact: true });
    const send = page.getByRole('button', { name: 'Send', exact: true });
    const verify = page.getByRole('button', { name: 'Verify evidence', exact: true });
    const path = `/api/v1/sessions/${id}/meeting`;
    const attempts: string[] = [];
    page.on('request', (request) => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === `${path}/rounds`)
        attempts.push(request.postDataJSON().commandId);
    });
    await expect(box).toBeVisible();
    return { id, box, send, verify, attempts, view: `**${path}`, rounds: `**${path}/rounds` };
  }

  for (const method of ['Answer apart', 'Answer together']) {
    test(`restores ${method} and submits the displayed choices`, async ({ page, corral }) => {
      const { id, box, verify, rounds } = await open(page, corral);
      const together = method === 'Answer together';
      if (together) await chooseRecipients(page, 'Beta');
      await chooseRecipients(page, method);
      if (together) await verify.click();
      await box.fill('Review the options');
      await page.reload();
      await expect(box).toHaveValue('Review the options');
      await expect(recipients(page, method)).toBeVisible();
      if (together) {
        await expect(verify).toHaveAttribute('aria-pressed', 'true');
        await chooseRecipients(page, method);
        await expect(recipients(page, 'Beta')).toBeVisible();
        await chooseRecipients(page, method);
        await expect(verify).toHaveAttribute('aria-pressed', 'true');
      }
      await page.route(rounds, (route) => route.abort('failed'));
      const attempted = page.waitForRequest(rounds);
      await box.press('Enter');
      const request = (await attempted).postDataJSON();
      expect(request).toMatchObject(together ? { collaboration: 'verify' } : { blind: true });
      expect(request).not.toHaveProperty('mentions');
      await expect(page.getByRole('button', { name: 'Send again', exact: true })).toBeEnabled();
      expect((await state(page, id)).rounds).toHaveLength(0);
      expect(corral.errors).toEqual([lost]);
    });
  }

  test('a lost reply is matched to the recorded round after reload without another send', async ({
    page,
    corral,
  }) => {
    const { id, box, attempts, view, rounds } = await open(page, corral);
    await page.route(
      rounds,
      async (route) => {
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        await route.abort('failed');
      },
      { times: 1 },
    );
    await page.route(view, (route) => route.abort('failed'));
    await box.fill('Record one question');
    await box.press('Enter');
    await expect(page.getByRole('button', { name: 'Check receipt', exact: true })).toBeVisible();
    await page.unroute(view);
    await page.reload();
    await expect(
      page.getByTestId('chat-timeline').getByText('Record one question', { exact: true }),
    ).toBeVisible();
    await expect(box).toHaveValue('');
    await expect(page.getByRole('status').filter({ hasText: 'Message received.' })).toHaveCount(1);
    expect(attempts).toHaveLength(1);
    expect((await state(page, id)).rounds).toMatchObject([{ commandId: attempts[0] }]);
    expect(corral.errors).toEqual([lost, lost]);
  });

  test('a 503 after recording an answer reconciles the original command on reload', async ({
    page,
    corral,
  }) => {
    const { id, box, attempts, view, rounds } = await open(page, corral);
    await page.route(
      rounds,
      async (route) => {
        const accepted = await route.fetch();
        expect(accepted.status()).toBe(200);
        await route.fulfill({
          status: 503,
          json: {
            error: {
              code: 'STORAGE_UNAVAILABLE',
              message: 'The reply start could not be confirmed.',
            },
          },
        });
      },
      { times: 1 },
    );
    await page.route(view, (route) => route.abort('failed'));
    await box.fill('Check this proposal');
    await box.press('Enter');
    await expect(page.getByRole('button', { name: 'Check receipt', exact: true })).toBeVisible();
    await page.unroute(view);
    await page.reload();
    await expect(box).toHaveValue('');
    await expect(page.getByRole('status').filter({ hasText: 'Message received.' })).toHaveCount(1);
    expect(attempts).toHaveLength(1);
    expect((await state(page, id)).rounds).toMatchObject([{ commandId: attempts[0] }]);
    expect(corral.errors).toEqual([expect.stringContaining('503'), lost]);
  });

  test('only a manual retry of a missing message reuses its command after reload', async ({
    page,
    corral,
  }) => {
    const { id, box, send, attempts, rounds } = await open(page, corral);
    await page.route(rounds, (route) => route.abort('failed'), { times: 1 });
    await box.fill('Retry the same request');
    await box.press('Enter');
    await expect(page.getByRole('alert')).toBeVisible();
    await page.reload();
    await expect(box).toHaveValue('Retry the same request');
    await expect(page.getByRole('button', { name: 'Send again', exact: true })).toBeEnabled();
    await expect(send).toBeEnabled();
    expect(attempts).toHaveLength(1);
    expect((await state(page, id)).rounds).toHaveLength(0);
    await box.fill('  Retry the same request  ');
    await send.click();
    await expect(box).toHaveValue('');
    await expect(page.getByRole('status').filter({ hasText: 'Message received.' })).toHaveCount(1);
    expect(attempts).toEqual([attempts[0], attempts[0]]);
    expect((await state(page, id)).rounds).toMatchObject([{ commandId: attempts[0] }]);
    expect(corral.errors).toEqual([lost]);
  });

  test('an unknown receipt only checks again until the person sends a changed message', async ({
    page,
    corral,
  }) => {
    const { id, box, send, attempts, view, rounds } = await open(page, corral);
    await page.route(rounds, (route) => route.abort('failed'), { times: 1 });
    await box.fill('Review this change');
    await box.press('Enter');
    await expect(page.getByRole('alert')).toBeVisible();
    let reads = 0;
    await page.route(view, (route) => (++reads === 1 ? route.continue() : route.abort('failed')));
    await page.reload();
    const check = page.getByRole('button', { name: 'Check receipt', exact: true });
    await expect(check).toBeVisible();
    await expect(box).toHaveValue('Review this change');
    expect(attempts).toHaveLength(1);
    const before = reads;
    await box.press('Enter');
    await expect.poll(() => reads).toBeGreaterThan(before);
    await expect(check).toBeEnabled();
    expect(attempts).toHaveLength(1);
    await chooseRecipients(page, 'Beta');
    await expect(page.getByRole('alert')).toContainText('as a new message');
    await page.unroute(view);
    await send.click();
    await expect(check).toHaveCount(0);
    await expect(box).toHaveValue('');
    expect(attempts).toHaveLength(2);
    expect(attempts[1]).not.toBe(attempts[0]);
    expect((await state(page, id)).rounds).toMatchObject([
      { commandId: attempts[1], participantIds: ['p2'] },
    ]);
    expect(corral.errors).toEqual([lost, lost, lost]);
  });

  test('a late reply keeps the next draft and its answer settings', async ({ page, corral }) => {
    const { box, verify, send, rounds } = await open(page, corral);
    const reply = new Gate();
    await page.route(
      rounds,
      async (route) => {
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        await reply.wait();
        await route.fulfill({ response });
      },
      { times: 1 },
    );
    await chooseRecipients(page, 'Answer together');
    await verify.click();
    await box.fill('First question');
    try {
      await box.press('Enter');
      await expect.poll(() => reply.waiting).toBe(1);
      await box.fill('Another question');
    } finally {
      reply.open();
    }
    await expect(send).toBeEnabled();
    await expect(box).toHaveValue('Another question');
    await expect(verify).toHaveAttribute('aria-pressed', 'true');
    await page.reload();
    await expect(box).toHaveValue('Another question');
    await expect(verify).toHaveAttribute('aria-pressed', 'true');
    expect(corral.errors).toEqual([]);
  });
});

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
    test('keeps a request for minutes separate from typed words after reopening', async ({
      page,
      corral,
    }) => {
      const words = messages(locale);
      const m = words.Meetings;
      const id = await createMeeting(page, corral);
      const box = page.getByRole('textbox', { name: m.message, exact: true });
      await box.fill('@Alpha Friday?');
      await box.press('Control+Enter');
      await finish(page, id, 0);
      await box.fill('My draft');
      await takeNotes(page, words);
      await finish(page, id, 1);
      await page.reload();
      const timeline = page.getByTestId('chat-timeline');
      const action = m.selection.reason.request_minutes.replace('{name}', m.secretary);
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
    test('keeps the IDs of a handed over decision in collapsed copyable details', async ({
      page,
      corral,
    }) => {
      const m = messages(locale);
      const id = await createMeeting(page, corral);
      const box = page.getByRole('textbox', { name: m.Meetings.message, exact: true });
      await box.fill('Discuss a plan');
      await box.press('Control+Enter');
      await finish(page, id, 0);
      await takeNotes(page, m);
      await finish(page, id, 1);
      await page
        .context()
        .grantPermissions(['clipboard-read', 'clipboard-write'], { origin: corral.server.url });
      const panel = decisionPanel(page);
      // The secretary's line in the conversation opens its draft.
      await page
        .getByTestId('chat-timeline')
        .getByRole('button')
        .filter({ hasText: m.MeetingBoard.talk.drafted.replace('{goal}', '').trim() })
        .click();
      const sheet = page.getByRole('dialog', { name: m.MeetingBoard.handOff, exact: true });
      await sheet.getByText(m.MeetingsHandoff.options, { exact: true }).click();
      await sheet.getByRole('button', { name: m.MeetingsHandoff.draft, exact: true }).click();
      await expect(sheet).toBeHidden();
      expect((await state(page, id)).decisions).toHaveLength(1);
      const decision = (await state(page, id)).decisions[0];
      const row = panel.locator('[data-handoff]');
      await expect(row).toContainText(m.MeetingsHandoff.state.drafted);
      await expect(row).not.toContainText(decision.versionId, { useInnerText: true });
      await row.getByRole('button', { name: m.MeetingsHandoff.details, exact: true }).click();
      await expect(row.locator('[data-decision-document]')).toContainText(
        decision.content.acceptanceCriteria[0],
      );
      const diagnostic = page
        .locator('details')
        .filter({ has: page.locator('pre').filter({ hasText: decision.versionId }) })
        .last();
      await expect(diagnostic).not.toHaveAttribute('open');
      await expect(diagnostic.locator('pre')).not.toBeVisible();
      await diagnostic.locator('summary').click();
      await expect(diagnostic.locator('pre')).toContainText(decision.versionId);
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
      test('keeps the budget decision and unsent draft when reading the decisions', async ({
        page,
        corral,
      }) => {
        const id = await createMeeting(page, corral);
        const words = messages(locale);
        const m = words.Meetings;
        const panel = decisionPanel(page);
        const box = page.getByRole('textbox', { name: m.message, exact: true });
        await box.fill(
          locale === 'ko'
            ? '@Alpha 금요일에 어떤 기능을 공개할까요?'
            : '@Alpha what should we release on Friday?',
        );
        await box.press('Control+Enter');
        await finish(page, id, 0);
        await panel.getByRole('button', { name: words.MeetingBoard.close, exact: true }).click();
        // Beside the line that says the limit, the way to the decisions.
        const limit = page
          .getByTestId('chat-timeline')
          .getByRole('status')
          .filter({ hasText: /2 model calls|2회/ });
        const action = limit.getByRole('button', { name: words.MeetingBoard.title, exact: true });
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
        await expect(panel).toBeVisible();
        await panel
          .getByRole('button', { name: words.MeetingBoard.close, exact: true })
          .press('Enter');
        await expect(panel).toBeHidden();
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
        await takeNotes(page, m);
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
