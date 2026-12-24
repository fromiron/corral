import type { Page } from '@playwright/test';
import { decisionPanel, decisionStrip, meetingStage } from '../meetings.ts';
import { expect, type Harness, test } from './harness.ts';

/** A meeting whose minutes hold 40 long points, open at the given size. */
async function openLongRecords(
  page: Page,
  corral: Harness,
  size: { width: number; height: number },
) {
  await corral.open('/');
  const id = await page.evaluate(async () => {
    const { csrfToken } = await (await fetch('/api/v1/session')).json();
    const response = await fetch('/api/v1/sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
      body: JSON.stringify({
        projectId: 'default',
        title: 'Reading meeting records',
        meeting: {
          version: 1,
          participants: [
            { participantId: 'p1', name: 'Reader', prompt: '', modelProfile: 'model-a' },
            { participantId: 'p2', name: 'Reviewer', prompt: '', modelProfile: 'model-b' },
          ],
          secretary: { modelProfile: 'model-a' },
        },
      }),
    });
    if (!response.ok) throw new Error('Could not create meeting fixture');
    return (await response.json()).session.sessionId as string;
  });
  const issues = Array.from(
    { length: 40 },
    (_, index) => `Discussion point ${index + 1}: a longer explanation that needs space to read.`,
  );
  await page.route(`**/api/v1/sessions/${id}/meeting`, async (route) => {
    const response = await route.fetch();
    const view = await response.json();
    await route.fulfill({
      response,
      json: {
        ...view,
        // The server files each line of the minutes as a card of the board; so does this view.
        board: {
          ...view.board,
          cards: [
            ...issues.map((text, index) => ({
              cardId: `reading_card_${index + 1}`,
              kind: 'issue',
              text,
              sourceRefs: [],
            })),
            { cardId: 'reading_agreed', kind: 'agreement', text: 'Ship it.', sourceRefs: [] },
          ],
        },
        rounds: [
          {
            roundId: 'reading_round',
            commandId: 'reading_command',
            kind: 'all',
            message: 'Shall we ship?',
            basedOnRoundId: null,
            rebuttalNo: null,
            participantIds: ['p1', 'p2'],
            createdAt: '2026-01-01T00:00:00.000Z',
            stoppedAt: null,
            active: false,
            answers: ['p1', 'p2'].map((participantId) => ({
              participantId,
              runId: null,
              status: 'answered',
              text: `${participantId} agrees.`,
              detail: null,
              usage: null,
            })),
          },
        ],
        minutes: [
          {
            minutesId: 'reading_minutes',
            roundId: 'reading_round',
            createdAt: '2026-01-01T00:00:00.000Z',
            error: null,
            document: {
              issues,
              claims: [],
              agreements: [],
              remainingDissent: [],
              unverifiedFacts: [],
              candidates: [],
            },
          },
        ],
      },
    });
  });
  await page.setViewportSize(size);
  await page.goto(`${corral.server.url}/sessions/${id}`);
}

const lastPoint = 'Discussion point 40: a longer explanation that needs space to read.';

test('the full minutes scroll to their last line, and the conversation beside them keeps the composer reachable', async ({
  page,
  corral,
}) => {
  await openLongRecords(page, corral, { width: 1280, height: 720 });
  const panel = decisionPanel(page);
  const composer = page.getByTestId('chat-composer');
  const last = panel.getByText(lastPoint, { exact: true });
  await panel.getByText(/^Full minutes/).click();
  for (const layout of ['beside', 'wide']) {
    await expect(meetingStage(page)).toHaveAttribute('data-meeting-stage', layout);
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport();
    await expect(page.getByTestId('chat-timeline')).toBeVisible();
    await expect(composer).toBeInViewport({ ratio: 0.9 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      1280,
    );
    await page.screenshot({ path: test.info().outputPath(`meeting-minutes-${layout}.png`) });
    if (layout === 'beside')
      await panel.getByRole('button', { name: 'Widen', exact: true }).click();
  }
  await panel.getByRole('button', { name: 'Beside the conversation', exact: true }).click();
  await expect(meetingStage(page)).toHaveAttribute('data-meeting-stage', 'beside');
  await panel.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(panel).toBeHidden();
  await expect(page.getByTestId('chat-timeline')).toBeVisible();
  expect(corral.errors).toEqual([]);
});

test('the decisions cover a narrow screen and leave the send button reachable once closed', async ({
  page,
  corral,
}) => {
  await openLongRecords(page, corral, { width: 390, height: 844 });
  const panel = decisionPanel(page);
  await expect(panel).toBeHidden();
  await decisionStrip(page).click();
  await expect(meetingStage(page)).toHaveAttribute('data-meeting-stage', 'over');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await panel.getByText(/^Full minutes/).click();
  const last = panel.getByText(lastPoint, { exact: true });
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport();
  const close = panel.getByRole('button', { name: 'Close', exact: true });
  await expect(close).toBeInViewport();
  await close.click();
  await expect(panel).toBeHidden();
  await expect(decisionStrip(page)).toBeFocused();
  await expect(page.getByTestId('chat-timeline')).toBeVisible();
  await page
    .getByTestId('chat-composer')
    .getByRole('textbox')
    .first()
    .fill('A draft to send\nwith a second line\nand a third\nand a fourth');
  const send = page.getByTestId('chat-composer').getByRole('button', { name: 'Send', exact: true });
  await expect(send).toBeEnabled();
  await expect(page.getByTestId('chat-composer')).toBeInViewport({ ratio: 1 });
  await expect(send).toBeInViewport({ ratio: 1 });
  await send.click({ trial: true });
  await page.screenshot({ path: test.info().outputPath('meeting-decisions-narrow.png') });
  expect(corral.errors).toEqual([]);
});
