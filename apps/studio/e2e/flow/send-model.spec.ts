import { fauxAssistantMessage, fauxToolCall } from '@corral/server/testing';
import type { Page } from '@playwright/test';
import { expect, loadTools, test } from '../server/harness.ts';
import { newConversation, requestBox } from '../workbench.ts';
import { createProbe, type ShiftResult, shiftedByResultLine, waitForStill } from './probe.ts';

// Scene ③ (features/composer-flow.md "전송"): while a run goes,
// the keyboard alone joins, interrupts and queues. A join is read at the model's next request,
// an interrupt cuts the streaming response and is read by the request after it, and a next
// request waits in the queue until the server starts it when the run ends. Sending, and the
// run ending and the next one starting, move nothing already on screen. The words an interrupt
// cut stay where they stood, above the run's later reply and its answer.
// Intervals are bounded by held responses: a reply's words are all on screen before an interval
// starts, and a thinking block after them keeps the response open meanwhile, so no interval holds
// a reply still growing. The interrupt comes once the reply is one line long, and once it has
// wrapped over several lines.

const probeOptions = {
  itemSelector: '[data-chat-item]',
  rowSelector: '[data-sidebar-index][data-session-kind]',
  containerSelector: '[data-testid="chat-timeline"], [data-slot="scroll-area-viewport"]',
};

/** A point a held response waits at: `reached` when the response is asked for, then `open`. */
function hold() {
  let open!: () => void;
  let reach!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  const reached = new Promise<void>((resolve) => {
    reach = resolve;
  });
  return { open, opened, reach, reached };
}

/** Thinking streamed after a reply's words: the response stays open with its words complete. */
const thinking = (seconds: number) => ({
  type: 'thinking' as const,
  thinking: 'Weighing the next step. '.repeat(Math.ceil(seconds * 6)),
});

/** Waits until the reply being written shows all of `text`, then until the screen is still. */
async function written(page: Page, text: string) {
  await expect(page.getByTestId('live-text')).toContainText(text.trim(), { timeout: 30_000 });
  await waitForStill(page);
}

function expectStill(result: ShiftResult, { resultLine = false } = {}) {
  expect(result.samples.frames, `${result.name}: frames`).toBeGreaterThan(0);
  expect(result.maxInputBottomChangePx ?? 0, `${result.name}: input`).toBe(0);
  const moved = result.items.filter(
    (item) =>
      item.kind === 'item' &&
      (item.maxContainerShiftXPx > 1 ||
        (item.maxContainerShiftYPx > 1 && !(resultLine && shiftedByResultLine(item)))),
  );
  expect(moved, `${result.name}: moved items`).toEqual([]);
}

test.describe('sending while a run goes', () => {
  test.use({ live: true, codexLogin: true, streamTokensPerSecond: 30 });

  for (const variant of [
    { name: '', reply: 'Reading the store one file at a time.', lines: 1 },
    {
      name: ' after the reply wraps',
      reply: 'Reading the store one file at a time before changing anything. '.repeat(3),
      lines: 2,
    },
  ])
    test(`join, interrupt and next request by keyboard${variant.name}`, async ({
      page,
      corral,
    }) => {
      test.setTimeout(180_000);
      const first = hold();
      const streaming = hold();
      const third = hold();
      // What each model request carried, in order.
      const requests: string[] = [];
      const runs = () => [...corral.server.coordinator.listRuns()].reverse();
      const projection = (index: number) => {
        const run = runs()[index];
        return run ? corral.server.coordinator.getSnapshot(run.runId).projection : null;
      };
      const plan = (revision: number) => {
        const current = projection(0);
        return fauxToolCall('update_plan', {
          scope: 'execution',
          expectedRevision: revision,
          criteriaVersionId: current?.currentCriteriaVersionId ?? null,
          items: [{ id: 'look', title: 'Look at the session store', status: 'in_progress' }],
        });
      };
      corral.fake?.setResponses([
        loadTools('update_plan'),
        // (1) The first request is held, so a join sent now waits for the next one.
        async (context) => {
          requests.push(JSON.stringify(context.messages));
          first.reach();
          await first.opened;
          return fauxAssistantMessage([plan(0)], { stopReason: 'toolUse' });
        },
        // (2) A reply streams slowly and then thinks on; the interrupt cuts it once its words
        // are all on screen.
        (context) => {
          requests.push(JSON.stringify(context.messages));
          streaming.reach();
          return fauxAssistantMessage(
            [{ type: 'text', text: variant.reply }, thinking(30), plan(1)],
            { stopReason: 'toolUse' },
          );
        },
        // (3) After the interrupt; held, so a next request is queued while the run goes.
        async (context) => {
          requests.push(JSON.stringify(context.messages));
          third.reach();
          await third.opened;
          // Thinking after the answer's words holds the run open until the interval starts.
          return fauxAssistantMessage([
            { type: 'text', text: 'Looked at session.ts as asked.' },
            thinking(10),
          ]);
        },
        // (4) The queued request, started by the server once the first run ended.
        (context) => {
          requests.push(JSON.stringify(context.messages));
          return fauxAssistantMessage('Summary written.');
        },
      ]);

      await corral.open('/projects/default');
      await newConversation(page);
      const box = requestBox(page);
      await box.fill('Find why login is slow');
      await box.press('Enter');
      await first.reached;
      // The tool line names the target and says what the keys send now.
      await expect(page.locator('[data-slot="composer-target"]')).toBeVisible();
      await expect(page.locator('[data-slot="composer-keys"]')).toContainText('Join');
      await expect(page.locator('[data-slot="composer-keys"]')).toContainText('Interrupt');
      await waitForStill(page);

      // Join: the send key. Accepted now, read at the model's next request.
      await box.fill('Run the tests too');
      await waitForStill(page);
      let probe = createProbe(page, probeOptions);
      await probe.start('join-send');
      await box.press('Enter');
      await expect(box).toHaveValue('');
      await expect(page.locator('[data-chat-item]').last()).toContainText('Run the tests too');
      await waitForStill(page);
      expectStill(await probe.stop());
      const joined = () =>
        Object.values(projection(0)?.directives ?? {}).find(
          (item) => item.text === 'Run the tests too',
        );
      await expect.poll(() => joined()?.status).toBe('queued');
      first.open();
      await streaming.reached;
      expect(requests[1]).toContain('Run the tests too');
      await expect.poll(() => joined()?.status).toBe('delivered');

      // Interrupt: the interrupt key cuts the streaming reply; the next request carries it.
      await written(page, variant.reply);
      const replyHeight = await page
        .getByTestId('live-text')
        .evaluate((node) => node.getBoundingClientRect().height);
      if (variant.lines > 1) expect(replyHeight).toBeGreaterThan(30);
      else expect(replyHeight).toBeLessThan(30);
      await box.fill('Look at session.ts instead');
      await waitForStill(page);
      probe = createProbe(page, probeOptions);
      await probe.start('interrupt-send');
      await box.press('Control+Enter');
      await third.reached;
      await waitForStill(page);
      expectStill(await probe.stop());
      expect(requests[2]).toContain('Look at session.ts instead');
      expect(
        Object.values(projection(0)?.modelCalls ?? {}).some((call) => call.interrupted === true),
      ).toBe(true);
      expect(projection(0)?.status).toBe('running');

      // Next request: Alt+Enter queues it; the server starts it once the run ends.
      await box.fill('Then write the summary');
      await waitForStill(page);
      probe = createProbe(page, probeOptions);
      await probe.start('queue-send');
      await box.press('Alt+Enter');
      await expect(page.getByRole('region', { name: 'Queued requests' })).toContainText(
        'Then write the summary',
      );
      await waitForStill(page);
      expectStill(await probe.stop());
      expect(runs()).toHaveLength(1);

      // The run's answer is written under the cut words, which stay in their place.
      third.open();
      await written(page, 'Looked at session.ts as asked.');
      const cut = page.getByTestId('stopped-text');
      await expect(cut).toContainText(variant.reply.trim());
      expect(
        await cut.evaluate((node) => node.getBoundingClientRect().height),
      ).toBeGreaterThanOrEqual(replyHeight);

      // The run ends and the server starts the queued request: nothing on screen moves.
      probe = createProbe(page, probeOptions);
      await probe.start('run-end-next-start');
      await expect.poll(() => runs().length, { timeout: 30_000 }).toBe(2);
      await expect.poll(() => projection(1)?.status, { timeout: 30_000 }).toBe('succeeded');
      await expect(page.getByRole('region', { name: 'Queued requests' })).toHaveCount(0);
      await waitForStill(page);
      expectStill(await probe.stop(), { resultLine: true });
      expect(projection(0)?.status).toBe('succeeded');
      // Still the interrupted response, above the answer.
      await expect(cut).toContainText(variant.reply.trim());
      await expect(cut.getByRole('note')).toHaveText('Incomplete response — generation stopped');
      expect(requests[3]).toContain('Then write the summary');
      expect(corral.errors).toEqual([]);
    });

  test('one destination and one Send; shortcuts stay in Change at 1280, 760 and 390', async ({
    page,
    corral,
  }) => {
    const held = hold();
    corral.fake?.setResponses([
      async () => {
        held.reach();
        await held.opened;
        return fauxAssistantMessage('Done.');
      },
    ]);
    try {
      await corral.open('/projects/default');
      await newConversation(page);
      await requestBox(page).fill('Find why login is slow');
      await requestBox(page).press('Enter');
      await held.reached;
      for (const [locale, interrupt] of [
        ['en', 'Interrupt'],
        ['ko', '끼어들기'],
      ] as const) {
        if (locale === 'ko') {
          await page.evaluate(() => localStorage.setItem('corral:locale', 'ko'));
          await page.reload();
        }
        await page.locator('[data-slot="composer-host"] textarea').fill('Also check the logs');
        const change = page.locator('[data-slot="composer-send-menu"]');
        const target = page.locator('[data-slot="composer-route"]');
        for (const width of [1280, 760, 390]) {
          await page.setViewportSize({ width, height: 800 });
          await expect(change).toHaveAccessibleDescription(new RegExp(interrupt));
          await expect(target).toBeVisible();
          await expect(change.locator('svg')).toHaveCount(0);
          await change.focus();
          await page.keyboard.press('Enter');
          const rows = page.getByRole('menuitemradio');
          await expect(rows).toHaveCount(3);
          for (const [index, key] of ['Alt+Shift+↵', 'Alt+↵', 'Ctrl+↵'].entries())
            await expect(rows.nth(index)).toContainText(key);
          await page.keyboard.press('Escape');
          await expect(page.locator('[data-slot="composer-host"] textarea')).toBeFocused();
          const whole = await target.evaluate((node) => node.scrollWidth <= node.clientWidth);
          expect(whole, `${locale} ${width}`).toBe(true);
        }
      }
    } finally {
      held.open();
    }
    expect(corral.errors).toEqual([]);
  });
});
