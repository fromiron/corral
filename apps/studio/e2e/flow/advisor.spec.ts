import { mkdirSync } from 'node:fs';
import { fauxAssistantMessage } from '@corral/server/testing';
import type { Page } from '@playwright/test';
import en from '../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { expect, test } from '../server/harness.ts';
import { newConversation, requestBox } from '../workbench.ts';
import { sessionAdvisor } from './advisor-session.ts';
import { waitForStill } from './probe.ts';

// The conversation's advisor on the tool line (features/advisor.md "두는 곳" 대화, "보이는 곳";
// features/composer-flow.md "튐 없는 본문"): turning it on and off moves neither the input nor the
// line of a control that was there, at every width. Recovery appears where the request stopped.

/** Where a run of this scene leaves its screenshots, when one is asked for. */
const SHOTS = process.env.CORRAL_REFUSAL_SHOTS;

/** Where the input and every control on the tool line sit, rounded to the pixel. */
async function toolLine(page: Page) {
  return page.evaluate(() => {
    const host = document.querySelector('[data-slot="composer-host"]');
    if (!host) return null;
    const place = (node: Element) => {
      const box = node.getBoundingClientRect();
      return [box.left, box.top, box.width, box.height].map((value) => Math.round(value));
    };
    return {
      input: place(host.querySelector('textarea') as Element),
      host: place(host),
      controls: [...host.querySelectorAll('button, [data-slot="composer-keys"]')]
        .filter((node) => node.getBoundingClientRect().width > 0)
        .map((node) => [node.getAttribute('aria-label') ?? node.textContent ?? '', ...place(node)]),
    };
  });
}

const advisor = (page: Page) => page.locator('[data-slot="composer-advisor"]');

/** Off, it is an entry of the add menu; on, it stands on the tool line. */
async function turn(page: Page, state: 'on' | 'off') {
  if (state === 'on') {
    await expect(advisor(page)).toBeHidden();
    await page.getByRole('button', { name: en.Composer.attachmentActions }).click();
    await page.getByRole('menuitem', { name: en.Composer.advisor.name }).click();
  } else await advisor(page).click();
  await page.getByRole('switch', { name: 'Advisor' }).click();
  await expect(advisor(page)).toHaveAttribute('data-state', state);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('switch', { name: 'Advisor' })).toHaveCount(0);
}

test.describe("the conversation's advisor", () => {
  test.use({ live: true, codexLogin: true });

  test('turning it on and off keeps the input and the tool line where they were, at 1280, 760 and 390', async ({
    page,
    corral,
  }) => {
    await corral.open('/projects/default');
    await newConversation(page);
    await requestBox(page).fill('Find why login is slow');
    for (const width of [1280, 760, 390]) {
      await page.setViewportSize({ width, height: 800 });
      await waitForStill(page);
      const off = await toolLine(page);
      await turn(page, 'on');
      await waitForStill(page);
      const on = await toolLine(page);
      const others = on?.controls.filter(([name]) => name !== en.Composer.advisor.name);
      expect(on?.controls).toHaveLength((off?.controls.length ?? 0) + 1);
      // At 390 the line is packed from its start: the controls after it make room along the line.
      const along = ([name, left, ...rest]: (string | number)[]) =>
        width === 390 ? [name, ...rest] : [name, left, ...rest];
      expect({ ...on, controls: others?.map(along) }, `${width}: on`).toEqual({
        ...off,
        controls: off?.controls.map(along),
      });
      await turn(page, 'off');
      await waitForStill(page);
      expect(await toolLine(page), `${width}: off`).toEqual(off);
    }
    expect(corral.errors).toEqual([]);
  });

  test('an unavailable advisor is identified before sending and can be turned off without losing the draft', async ({
    page,
    corral,
  }) => {
    corral.fake?.setResponses([async () => fauxAssistantMessage('Done.')]);
    await corral.open('/projects/default');
    await newConversation(page);
    // The advisor's saved model is one this installation no longer has.
    await page.route('**/api/v1/sessions/*', async (route) => {
      const request = route.request();
      const body = request.method() === 'PATCH' ? request.postDataJSON() : null;
      if (!body?.advisor) return route.continue();
      await route.continue({
        postData: JSON.stringify({ ...body, advisor: { modelProfile: 'model-gone' } }),
      });
    });
    await turn(page, 'on');
    await requestBox(page).fill('Find why login is slow');
    await requestBox(page).press('Enter');
    const problem = page.getByRole('alert').filter({ hasText: 'model-gone' });
    await expect(problem).toHaveCount(1);
    await expect.soft(problem).toContainText(en.Refusal.advisor);
    await expect(page.locator('[data-chat-item]')).toHaveCount(0);
    await expect(requestBox(page)).toHaveValue('Find why login is slow');
    expect(corral.server.coordinator.listRuns()).toEqual([]);
    expect(corral.fake?.seen.tokens).toHaveLength(0);
    await page.getByRole('button', { name: en.Refusal.chooseAdvisor }).click();
    const enabled = page.getByRole('switch', { name: 'Advisor' });
    await expect(enabled).toBeChecked();
    await enabled.click();
    await expect(advisor(page)).toHaveAttribute('data-state', 'off');
    await page.keyboard.press('Escape');
    await expect(problem).toHaveCount(0);
    await expect(requestBox(page)).toHaveValue('Find why login is slow');
    await requestBox(page).press('Enter');
    await expect(page.getByTestId('chat-timeline')).toContainText('Done.');
    expect(corral.server.coordinator.listRuns()).toHaveLength(1);
    expect(corral.errors).toEqual([]);
  });

  test('a model lost between preparation and starting identifies the advisor on the refused request', async ({
    page,
    corral,
  }) => {
    await corral.open('/projects/default');
    await newConversation(page);
    await turn(page, 'on');
    const sessionId = new URL(page.url()).pathname.split('/').at(-1) as string;
    await page.route(
      '**/api/v1/runs/prepare',
      async (route) => {
        const response = await route.fetch();
        expect(await response.json()).toEqual({ ready: true, problems: [] });
        await sessionAdvisor(page, sessionId, 'model-gone');
        await route.fulfill({ response });
      },
      { times: 1 },
    );
    const refused = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' && response.url().endsWith('/api/v1/runs'),
    );
    await requestBox(page).fill('Find why login is slow');
    await requestBox(page).press('Enter');
    const response = await refused;
    expect(response.status()).toBe(400);
    expect(await response.json()).toMatchObject({
      runId: null,
      receipt: { error: { code: 'SCHEMA_INVALID', reason: 'advisor_model' } },
    });
    const line = page
      .locator('[data-chat-item]')
      .filter({ hasText: 'Find why login is slow' })
      .getByTestId('entry-status');
    await expect(line).toContainText(en.Refusal.advisor);
    expect(corral.server.coordinator.listRuns()).toEqual([]);
    // Said once: on the message's meta line, not again under the input. Assistive tech is told
    // once, from the composer.
    const drawn = (text: string) =>
      page.evaluate(
        (words) =>
          [...document.querySelectorAll('body *')].filter(
            (node) =>
              !node.closest('.sr-only') &&
              [...node.childNodes].some(
                (child) => child.nodeType === Node.TEXT_NODE && child.textContent?.trim() === words,
              ),
          ).length,
        text,
      );
    expect(await drawn(en.Refusal.advisor)).toBe(1);
    await expect(page.getByTestId('refusal')).toHaveCount(0);
    await expect(page.getByTestId('refusal-said')).toHaveText(en.Refusal.advisor);
    const action = page.getByRole('button', { name: en.Refusal.chooseAdvisor });
    await expect(action).toHaveCount(1);
    await expect(line.getByRole('button', { name: en.Refusal.chooseAdvisor })).toHaveCount(1);
    await page.mouse.move(4, 4);
    await waitForStill(page);
    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true });
      await page.setViewportSize({ width: 1280, height: 800 });
      await waitForStill(page);
      await page.screenshot({ path: `${SHOTS}/refused-light.png` });
      await page.emulateMedia({ colorScheme: 'dark' });
      await waitForStill(page);
      await page.screenshot({ path: `${SHOTS}/refused-dark.png` });
      await page.emulateMedia({ colorScheme: 'light' });
    }
    await action.click();
    await expect(page.getByRole('switch', { name: 'Advisor' })).toBeChecked();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('switch', { name: 'Advisor' })).toHaveCount(0);
    expect(corral.errors).toEqual([
      'Failed to load resource: the server responded with a status of 400 (Bad Request)',
    ]);
  });
});
