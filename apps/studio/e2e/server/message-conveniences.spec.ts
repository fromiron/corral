import { fauxAssistantMessage } from '@corral/server/testing';
import { Gate } from '@corral/testkit';
import type { JSHandle } from '@playwright/test';
import { closeSettings, newConversation, openSettings, requestBox, stopRun } from '../workbench.ts';
import { expect, test } from './harness.ts';

test.use({ live: true, codexLogin: true });

test('shows the sent message through preparation and inserts an editable follow-up', async ({
  page,
  corral,
}) => {
  await corral.open('/');
  const settings = await openSettings(page);
  const toggle = settings.getByRole('switch', { name: 'AI message suggestions' });
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await expect(toggle).toBeChecked();
  await closeSettings(page);
  await newConversation(page);
  const ready = new Gate();
  await page.route('**/api/v1/runs/prepare', async (route) => {
    await ready.wait();
    await route.continue();
  });
  const prediction = 'Show me how to test both focus states on mobile.';
  corral.fake?.setResponses([
    fauxAssistantMessage('Start by checking the two focus states.'),
    fauxAssistantMessage(prediction),
  ]);
  const box = requestBox(page);
  const request = 'Plan a keyboard accessibility check for the account settings on a small phone';
  const timeline = page.getByTestId('chat-timeline');
  let continuity: JSHandle<() => boolean>;
  await box.fill(request);
  await box.press('Enter');
  try {
    await expect.poll(() => ready.waiting).toBe(1);
    await expect(timeline.getByText(request, { exact: true })).toBeVisible();
    await expect(timeline.getByRole('status').filter({ hasText: 'Sending' })).toBeVisible();
    await expect(box).toHaveValue('');
    continuity = await timeline.evaluateHandle((element, text) => {
      let missing = false;
      const observer = new MutationObserver(() => {
        if (!element.textContent?.includes(text)) missing = true;
      });
      observer.observe(element, { childList: true, subtree: true, characterData: true });
      return () => {
        observer.disconnect();
        return !missing;
      };
    }, request);
  } finally {
    ready.open();
  }
  await expect(timeline.getByTestId('chat-result')).toContainText('two focus states');
  expect(await continuity.evaluate((kept) => kept())).toBe(true);
  await expect(timeline.getByText(request, { exact: true })).toHaveCount(1);
  const insert = page.getByRole('button', { name: 'Insert suggestion' });
  await expect(insert).toBeVisible();
  await insert.click();
  await expect(box).toBeFocused();
  await expect(box).toHaveValue(prediction);
  const prefix = request.slice(0, -6);
  await box.fill(prefix);
  await expect(insert).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(insert).toBeHidden();
  await box.press('Tab');
  await expect(box).toHaveValue(prefix);
  await expect(box).not.toBeFocused();
  await page.setViewportSize({ width: 1280, height: 800 });
  await box.focus();
  await box.press('End');
  await expect(insert).toBeVisible();
  await box.press('ArrowRight');
  await expect(box).toHaveValue(request);
  expect(corral.fake?.seen.hostRequests).toHaveLength(1);
  expect(corral.server.coordinator.listRuns()).toHaveLength(1);
  expect(corral.errors).toEqual([]);
});

test('renders safe code, copies exact text, and edits a collapsed request as a new draft', async ({
  page,
  context,
  corral,
}) => {
  await corral.open('/');
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await newConversation(page);
  const source = 'const message: string = "<script>safe</script>";\n';
  corral.fake?.answerWith(
    `**Readable answer**\n\n\`\`\`ts\n${source}\`\`\`\n\n[unsafe](javascript:alert(1))`,
  );
  const request = `${'A long request. '.repeat(650)}END-OF-REQUEST`;
  await requestBox(page).fill(request);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const timeline = page.getByTestId('chat-timeline');
  const result = page.getByTestId('chat-result');
  await expect(result.locator('strong')).toHaveText('Readable answer');
  await expect(result.locator('pre code')).toHaveText(source);
  await expect(result.locator('pre code span').first()).toBeVisible();
  await expect(result.locator('[data-code-language]')).toHaveText('ts');
  await expect(result.locator('script, a[href^="javascript:"]')).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('message-actions.png') });
  await result.getByRole('button', { name: 'Copy code', exact: true }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(source);
  await expect(timeline).not.toContainText('END-OF-REQUEST');
  const copyRequest = timeline.getByRole('button', { name: 'Copy message', exact: true }).first();
  await copyRequest.hover({ force: true });
  await copyRequest.click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(request);
  await timeline.getByRole('button', { name: 'Show full message', exact: true }).click();
  await expect(timeline).toContainText('END-OF-REQUEST');
  const runs = corral.server.coordinator.listRuns();
  const original = page.url();
  const editRequest = timeline.getByRole('button', { name: 'Edit in a branch', exact: true });
  await editRequest.hover({ force: true });
  await editRequest.click();
  await expect(page).not.toHaveURL(original);
  await expect(requestBox(page)).toHaveValue(request);
  expect(corral.server.coordinator.listRuns()).toEqual(runs);
  await page.goto(original);
  await expect(page.getByTestId('chat-result').locator('pre code')).toHaveText(source);
  expect(corral.errors).toEqual([]);
});

test.describe('incomplete response', () => {
  test.use({ streamTokensPerSecond: 40 });
  test('a reloaded conversation continues its live answer across HTTP registration', async ({
    page,
    corral,
  }) => {
    await corral.open('/');
    await newConversation(page);
    const answer = Array.from({ length: 600 }, (_, i) => `word${i}`).join(' ');
    corral.fake?.answerWith(answer);
    await requestBox(page).fill('Count the words in order.');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    const live = page.getByTestId('live-text');
    await expect(live).toContainText('word8');
    const run = corral.server.coordinator.listRuns()[0]!;
    const saved = () =>
      Object.values(corral.server.coordinator.getSnapshot(run.runId).partialOutputs ?? {})[0]
        ?.text ?? '';
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**/runs/*/events?*', async (route) => {
      await blocked;
      await route.continue();
    });
    try {
      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect(live).toContainText('word8');
      const prefix = saved();
      await expect.poll(() => saved().length).toBeGreaterThan(prefix.length + 30);
      const marker = saved().trim().split(/\s+/).at(-2)!;
      release();
      await expect(live).toContainText(marker);
      const text = await live.innerText();
      const words = text.match(/word\d+(?=\s)/g) ?? [];
      expect(words.length).toBeGreaterThan(8);
      expect(words).toEqual(words.map((_, i) => `word${i}`));
      expect(corral.server.coordinator.listRuns().map((r) => r.runId)).toEqual([run.runId]);
      await page.screenshot({ path: test.info().outputPath('reloaded-live-answer.png') });
    } finally {
      release();
      await page.unroute('**/runs/*/events?*');
    }
  });
  test('reloading two active conversations keeps their independent prefixes and live suffixes', async ({
    page,
    context,
    corral,
  }) => {
    test.setTimeout(90_000);
    await corral.open('/');
    const other = await context.newPage();
    const first = new Gate();
    const second = new Gate();
    try {
      await other.goto(corral.server.url);
      const conversations = [
        { tab: page, label: 'amber' },
        { tab: other, label: 'violet' },
      ];
      for (const { tab, label } of conversations) {
        await newConversation(tab);
        corral.fake!.holdNextWorkerText((index) =>
          index === 24 ? first.wait() : index === 60 ? second.wait() : undefined,
        );
        corral.fake!.answerWith(Array.from({ length: 180 }, (_, i) => `${label}${i}`).join(' '));
        await requestBox(tab).fill(`List the ${label} sequence.`);
        await tab.getByRole('button', { name: 'Send', exact: true }).click();
        await expect(tab.getByTestId('live-text')).toContainText(`${label}0`);
      }
      await expect.poll(() => first.waiting).toBe(2);
      const runs = corral.server.coordinator.listRuns();
      expect(runs).toHaveLength(2);
      const saved = (url: string) => {
        const id = new URL(url).pathname.split('/').at(-1);
        const run = runs.find((r) => r.sessionId === id)!;
        const { projection, partialOutputs } = corral.server.coordinator.getSnapshot(run.runId);
        expect(projection.status).toBe('running');
        return Object.values(partialOutputs ?? {})[0]!.text;
      };
      const prefixes = conversations.map(({ tab }) => saved(tab.url()));
      await Promise.all(
        conversations.map(({ tab }) => tab.reload({ waitUntil: 'domcontentloaded' })),
      );
      await Promise.all(
        conversations.map(async ({ tab }, i) => {
          await expect(tab.getByTestId('live-text')).toContainText(prefixes[i]!.trim(), {
            timeout: 20_000,
          });
        }),
      );
      first.open();
      await expect.poll(() => second.waiting).toBe(2);
      await Promise.all(
        conversations.map(async ({ tab, label }, i) => {
          const text = saved(tab.url());
          expect(text.startsWith(prefixes[i]!)).toBe(true);
          expect(text.length).toBeGreaterThan(prefixes[i]!.length);
          const live = tab.getByTestId('live-text');
          await expect(live).toContainText(text.trim());
          const words =
            (await live.innerText()).match(new RegExp(`${label}\\d+(?=\\s)`, 'g')) ?? [];
          expect(words.length).toBeGreaterThan(4);
          expect(words).toEqual(words.map((_, n) => `${label}${n}`));
          await expect(live).not.toContainText(conversations[1 - i]!.label);
          await tab.screenshot({ path: test.info().outputPath(`parallel-live-${label}.png`) });
        }),
      );
      expect(corral.server.coordinator.listRuns().map((r) => r.runId)).toEqual(
        runs.map((r) => r.runId),
      );
    } finally {
      first.open();
      second.open();
      await other.close();
    }
  });
  test('keeps rendered partial text after cancel, reload and server restart', async ({
    page,
    corral,
  }) => {
    await corral.open('/');
    await newConversation(page);
    corral.fake?.answerWith(
      `**Saved partial reply**\n\n${'Still writing a long response. '.repeat(1000)}`,
    );
    await requestBox(page).fill('Write a long response so I can stop it.');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    const partial = page.getByTestId('live-text');
    await expect(partial.locator('strong')).toHaveText('Saved partial reply');
    await stopRun(page);
    await expect(partial).toContainText('Incomplete response');
    const runId = corral.server.coordinator.listRuns()[0]?.runId;
    if (!runId) throw new Error('Missing conversation run');
    await expect
      .poll(() => corral.server.coordinator.getSnapshot(runId).projection.status)
      .toBe('cancelled');
    expect(corral.server.coordinator.getSnapshot(runId).projection.output).toBeNull();
    await page.reload();
    await expect(page.getByTestId('live-text').locator('strong')).toHaveText('Saved partial reply');
    const path = new URL(page.url()).pathname;
    await corral.restart();
    await corral.open(path);
    await expect(page.getByTestId('live-text')).toContainText('Incomplete response');
    await expect(page.getByTestId('live-text').locator('strong')).toHaveText('Saved partial reply');
    await expect(page.getByTestId('chat-result')).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath('interrupted-reply.png') });
  });
});
