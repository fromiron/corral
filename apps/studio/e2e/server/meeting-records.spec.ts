import type { Page } from '@playwright/test';
import { expect, type Harness, test } from './harness.ts';

/** A meeting whose minutes hold 40 long points, open on its whiteboard at the given size. */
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
          cards: issues.map((text, index) => ({
            cardId: `reading_card_${index + 1}`,
            kind: 'issue',
            text,
            sourceRefs: [],
          })),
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
  await viewSwitch(page, 'Whiteboard').click();
}

const viewSwitch = (page: Page, name: 'Conversation' | 'Whiteboard') =>
  page.locator('[data-meeting-views]').getByRole('button', { name, exact: true });
const lastPoint = 'Discussion point 40: a longer explanation that needs space to read.';

// The whiteboard takes the conversation's place; on a wide screen the conversation can stand
// beside it (meeting-whiteboard-plan.md, 화이트보드).
test('the whiteboard scrolls to its last card, and the conversation beside it keeps the composer reachable', async ({
  page,
  corral,
}) => {
  await openLongRecords(page, corral, { width: 1280, height: 720 });
  const board = page.locator('[data-meeting-whiteboard]');
  await expect(board).toBeVisible();
  await expect(page.getByTestId('chat-timeline')).toBeHidden();
  const last = board.getByText(lastPoint, { exact: true });
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport();
  await page.getByRole('button', { name: 'Conversation alongside', exact: true }).click();
  const composer = page.getByTestId('chat-composer');
  await expect(page.getByTestId('chat-timeline')).toBeVisible();
  await expect(composer).toBeInViewport({ ratio: 0.9 });
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport();
  await expect(composer).toBeInViewport({ ratio: 0.9 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1280);
  await page.screenshot({ path: test.info().outputPath('meeting-whiteboard-beside.png') });
  await viewSwitch(page, 'Conversation').click();
  await expect(board).toBeHidden();
  await expect(page.getByTestId('chat-timeline')).toBeVisible();
  expect(corral.errors).toEqual([]);
});

// On a narrow screen the whiteboard is the same view of the page, not a drawer over it.
test('the whiteboard is a view on a narrow screen and leaves the send button reachable on return', async ({
  page,
  corral,
}) => {
  await openLongRecords(page, corral, { width: 390, height: 844 });
  const board = page.locator('[data-meeting-whiteboard]');
  await expect(board).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const last = board.getByText(lastPoint, { exact: true });
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport();
  await expect(viewSwitch(page, 'Conversation')).toBeInViewport();
  await viewSwitch(page, 'Conversation').click();
  await expect(board).toBeHidden();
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
  await page.screenshot({ path: test.info().outputPath('meeting-whiteboard-narrow.png') });
  expect(corral.errors).toEqual([]);
});
