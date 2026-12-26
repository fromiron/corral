import { fauxAssistantMessage, fauxToolCall } from '@corral/server/testing';
import type { Locator, Page } from '@playwright/test';
import { expect, test } from '../server/harness.ts';
import { newConversation, requestBox } from '../workbench.ts';
import { waitForStill } from './probe.ts';
import {
  checkChrome,
  checkLabels,
  entryMessage,
  hold,
  measure,
  msg,
  note,
  nothingWaiting,
  outputApart,
  releasedBeforeTurn,
  shot,
  slowedAsAsked,
} from './scene.ts';

// A message can arrive before or during the response. An explicitly queued task runs afterwards.
const SCENE_NAME = 'join-interrupt';

/** A meta line that starts with `words` (the role it names may follow). */
const starts = (words: string) => new RegExp(`^${words.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);

const thinking = (seconds: number) => ({
  type: 'thinking' as const,
  thinking: 'Weighing the next step. '.repeat(Math.ceil(seconds * 6)),
});

function place(message: Locator) {
  return message.evaluate((node) => {
    const timeline = node.closest('[data-testid="chat-timeline"]');
    if (!timeline) return null;
    const box = node.getBoundingClientRect();
    const origin = timeline.getBoundingClientRect();
    return {
      top: Math.round((box.top - origin.top + timeline.scrollTop) * 10) / 10,
      height: Math.round(box.height * 10) / 10,
    };
  });
}

test.use({ live: true, codexLogin: true, streamTokensPerSecond: 30 });

const VARIANTS = [
  { name: '', scene: SCENE_NAME, arrange: async (_page: Page) => {} },
  {
    name: ', each output read apart from its success',
    scene: `${SCENE_NAME}-output-apart`,
    arrange: (page: Page) => outputApart(page, 2),
  },
  {
    name: ', the answer released before its turn is read',
    scene: `${SCENE_NAME}-released-before-turn`,
    arrange: (page: Page) => releasedBeforeTurn(page, 10),
  },
];

for (const variant of VARIANTS)
  test(`③ two steering messages and a separate queued request, by the keyboard alone${variant.name}`, async ({
    page,
    corral,
  }) => {
    test.setTimeout(240_000);
    const SCENE = variant.scene;
    await variant.arrange(page);
    const first = hold();
    const second = hold();
    const third = hold();
    const requests: string[] = [];
    const runs = () => [...corral.server.coordinator.listRuns()].reverse();
    const projection = (index: number) => {
      const run = runs()[index];
      return run ? corral.server.coordinator.getSnapshot(run.runId).projection : null;
    };
    const directive = (text: string) =>
      Object.values(projection(0)?.directives ?? {}).find((item) => item.text === text);
    const plan = () =>
      fauxToolCall('update_plan', {
        items: [{ title: 'Look at the session store', status: 'in_progress' }],
      });
    const reply = 'Reading the store one file at a time.';
    corral.fake?.setResponses([
      async (context) => {
        requests.push(JSON.stringify(context.messages));
        first.reach();
        await first.opened;
        return fauxAssistantMessage([plan()], { stopReason: 'toolUse' });
      },
      // released, its words stream and thinking after them keeps the response open.
      async (context) => {
        requests.push(JSON.stringify(context.messages));
        second.reach();
        await second.opened;
        return fauxAssistantMessage([{ type: 'text', text: reply }, thinking(30), plan()], {
          stopReason: 'toolUse',
        });
      },
      async (context) => {
        requests.push(JSON.stringify(context.messages));
        third.reach();
        await third.opened;
        return fauxAssistantMessage([
          { type: 'text', text: 'Looked at session.ts as asked.' },
          thinking(15),
        ]);
      },
      (context) => {
        requests.push(JSON.stringify(context.messages));
        return fauxAssistantMessage('Checked the cache.');
      },
    ]);

    await page.setViewportSize({ width: 1280, height: 800 });
    await slowedAsAsked(page);
    await corral.open('/projects/default');
    await newConversation(page);
    const box = requestBox(page);
    await expect(box).toBeFocused();
    const status = (text: string) => entryMessage(page, text).getByTestId('entry-status');

    // The request starts a run, whose first response is held.
    await page.keyboard.type('Find why login is slow');
    await page.keyboard.press('Enter');
    await first.reached;
    await waitForStill(page);
    await expect(box).toBeFocused();
    await checkLabels(page, SCENE, 'run held');

    await page.keyboard.type('Run the tests too');
    await waitForStill(page);
    await measure(page, SCENE, 'join-send', async () => {
      await page.keyboard.press('Enter');
      await expect(box).toHaveValue('');
    });

    // Released: the next request reads it, and its line says so.
    await measure(page, SCENE, 'join-read', async () => {
      first.open();
      await second.reached;
      await expect.poll(() => directive('Run the tests too')?.status).toBe('delivered');
      await expect(status('Run the tests too')).toHaveText(
        starts(msg('Sessions.meta.interrupted')),
      );
    });
    expect(requests[1]).toContain('Run the tests too');

    second.open();
    await expect(page.getByTestId('live-text')).toContainText(reply, { timeout: 30_000 });
    await waitForStill(page);
    await page.keyboard.type('Look at session.ts instead');
    await waitForStill(page);
    const joined = entryMessage(page, 'Run the tests too');
    const joinedAt = await place(joined);
    const writingAt = await place(page.getByTestId('live-text'));
    // The words have ended: the run's next step takes its line under them.
    await measure(
      page,
      SCENE,
      'interrupt',
      async () => {
        await page.keyboard.press('Enter');
        await third.reached;
        await expect.poll(() => directive('Look at session.ts instead')?.status).toBe('delivered');
        await expect(status('Look at session.ts instead')).toHaveText(
          starts(msg('Sessions.meta.interrupted')),
        );
      },
      { bodyGrows: true },
    );
    expect(requests[2]).toContain('Look at session.ts instead');
    expect(
      Object.values(projection(0)?.modelCalls ?? {}).some((call) => call.interrupted === true),
    ).toBe(true);
    // The cut words stay.
    const cut = page.getByTestId('stopped-text');
    await expect(cut).toContainText(reply);
    const cutAt = await place(cut);
    const firstAfter = await place(joined);
    const secondAfter = await place(entryMessage(page, 'Look at session.ts instead'));
    expect(Math.abs((firstAfter?.top ?? NaN) - (joinedAt?.top ?? NaN))).toBeLessThanOrEqual(1);
    expect(Math.abs((cutAt?.top ?? NaN) - (writingAt?.top ?? NaN))).toBeLessThanOrEqual(1);
    expect(firstAfter?.top).toBeLessThan(cutAt?.top ?? NaN);
    expect(secondAfter?.top).toBeGreaterThan(cutAt?.top ?? NaN);

    // Request separate work after the agent sends the final text.
    third.open();
    await expect(page.getByTestId('live-text')).toContainText('Looked at session.ts as asked.', {
      timeout: 30_000,
    });
    await waitForStill(page);
    await page.keyboard.type('Also check the cache');
    await waitForStill(page);
    await measure(page, SCENE, 'join-send-late', async () => {
      await page.keyboard.press('Alt+Enter');
      await expect(box).toHaveValue('');
      await expect(page.getByRole('region', { name: 'Queued requests' })).toContainText(
        'Also check the cache',
      );
    });

    // The role ends first; the message starts a new request, drawn once, and its run ends.
    await measure(
      page,
      SCENE,
      'queued-start',
      async () => {
        await expect(page.getByRole('region', { name: 'Queued requests' })).toHaveCount(0, {
          timeout: 60000,
        });
        await expect.poll(() => runs().length, { timeout: 30_000 }).toBe(2);
        await expect.poll(() => projection(1)?.status, { timeout: 30_000 }).toBe('succeeded');
        await expect(page.getByTestId('live-text')).toHaveCount(0);
      },
      { resultLine: true },
    );
    expect(projection(0)?.status).toBe('succeeded');
    expect(requests[3]).toContain('Also check the cache');
    await expect(page.getByText('Also check the cache', { exact: true })).toHaveCount(1);

    // The cut words are still where they stood, at the same height, marked as cut.
    await expect(cut).toContainText(reply);
    await expect(cut.getByRole('note')).toHaveText(msg('MessageBody.interrupted'));
    const cutAfter = await place(cut);
    // Its height is recorded: the note that marks it as cut comes under its words.
    note(SCENE, 'cut reply', { afterInterrupt: cutAt, afterEnd: cutAfter });
    expect
      .soft(
        Math.abs((cutAfter?.top ?? Number.NaN) - (cutAt?.top ?? Number.NaN)),
        `${SCENE}: the cut reply's place`,
      )
      .toBeLessThanOrEqual(1);

    await checkLabels(page, SCENE, 'end');
    await checkChrome(page, SCENE, 'end');
    await shot(page, SCENE, 'end');
    nothingWaiting(corral.server.coordinator, SCENE);
    expect(corral.errors).toEqual([]);
  });
