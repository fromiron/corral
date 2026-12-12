import { requestBox, slash, stopRun } from '../workbench.ts';
import { expect, test } from './harness.ts';

test.describe('saved requests with a stale instruction draft', () => {
  let reply = Promise.resolve();
  let release = () => {};
  const hold = () => {
    reply = new Promise<void>((resolve) => {
      release = resolve;
    });
  };
  test.use({ agentReply: { reply: () => 'Saved request response', beforeReply: () => reply } });
  for (const path of ['retry', 'queue', 'auto'] as const) {
    test(`${path} starts its saved request and preserves the stale draft`, async ({
      page,
      corral,
    }) => {
      hold();
      try {
        await corral.open('/');
        await page.getByRole('button', { name: 'New conversation', exact: true }).click();
        const box = requestBox(page);
        await box.fill('Original request');
        await page.getByRole('button', { name: 'Send', exact: true }).click();
        await expect.poll(() => corral.server.coordinator.listRuns()[0]?.status).toBe('running');
        const first = corral.server.coordinator.listRuns()[0];
        if (!first) throw new Error('First run missing');
        // A next request (Alt+Enter) sent while the run works waits behind it. The server starts
        // it when the run ends unless the session's auto start is off.
        await expect(page.locator('[data-slot="composer-keys"]')).toContainText('Next');
        await box.fill('Saved queued request');
        await box.press('Alt+Enter');
        // With auto start on, the card has no Start now while the run works.
        await expect(page.getByRole('region', { name: 'Queued requests' })).toContainText(
          'Saved queued request',
        );
        await expect(page.getByRole('button', { name: 'Start now', exact: true })).toHaveCount(0);
        if (path !== 'auto')
          await page
            .getByRole('switch', {
              name: 'Start the next queued request when the run ends',
              exact: true,
            })
            .click();
        await slash(page, 'steer');
        await expect(page.getByTestId('composer-destination')).toContainText('· Join');
        await box.fill('Keep this  stale instruction');
        await stopRun(page);
        release();
        hold();
        await expect
          .poll(
            () =>
              corral.server.coordinator.listRuns().find((run) => run.runId === first.runId)?.status,
          )
          .toBe('cancelled');
        await expect(box).toHaveValue('Keep this  stale instruction');
        if (path === 'retry')
          await page
            .getByRole('button', { name: 'Run original request again', exact: true })
            .click();
        if (path === 'queue')
          await page.getByRole('button', { name: 'Start now', exact: true }).click();
        await expect.poll(() => corral.server.coordinator.listRuns().length).toBe(2);
        await expect(box).toHaveValue('Keep this  stale instruction');
        const sessionId = new URL(page.url()).pathname.split('/').at(-1);
        // `/steer` chose the send once; no target was picked, so the kept draft is not fixed to
        // the ended run's execution (composer-flow.md "합류 대상").
        expect(
          await page.evaluate(
            (id) => JSON.parse(localStorage.getItem(`corral:session-draft:${id}`) ?? '{}').intent,
            sessionId,
          ),
        ).toBeNull();
        expect(corral.errors).toEqual([]);
      } finally {
        release();
      }
    });
  }
});

// Needs a new scenario: once Run #2 succeeds, Run #1's results are released (api-contract.md
// 산출물 본문 수명) and leave the @ menu, so two same-name results no longer come from two runs.
test.fixme('same-name result references stay distinct after reload and deleting one', async ({
  page,
  corral,
}) => {
  await corral.open('/');
  await page.getByRole('button', { name: 'New conversation', exact: true }).click();
  const box = requestBox(page);
  for (const [index, text] of ['First result', 'Second result'].entries()) {
    await box.fill(text);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => corral.server.coordinator.listRuns().length).toBe(index + 1);
    await expect.poll(() => corral.server.coordinator.listRuns()[0]?.status).toBe('succeeded');
    await expect(page.getByTestId('composer-destination')).toContainText(
      'new run in this conversation · new request',
    );
  }
  await box.fill('@notes');
  const results = page.getByRole('listbox', { name: 'References', exact: true });
  await results
    .getByRole('option')
    .filter({ hasText: /notes v1 · Run #2/ })
    .first()
    .click();
  await box.press('End');
  await box.press('Space');
  await box.press('@');
  await results
    .getByRole('option')
    .filter({ hasText: /notes v1 · Run #1/ })
    .first()
    .click();
  const remove = page.getByRole('list', { name: 'References', exact: true }).getByRole('button');
  await expect(remove).toHaveCount(2);
  expect(await remove.nth(0).getAttribute('aria-label')).not.toBe(
    await remove.nth(1).getAttribute('aria-label'),
  );
  const sessionId = new URL(page.url()).pathname.split('/').at(-1);
  const before = await page.evaluate(
    (id) => JSON.parse(localStorage.getItem(`corral:session-draft:${id}`) ?? '{}'),
    sessionId,
  );
  await page.reload();
  await expect(remove).toHaveCount(2);
  await remove.nth(0).click();
  await expect(remove).toHaveCount(1);
  const after = await page.evaluate(
    (id) => JSON.parse(localStorage.getItem(`corral:session-draft:${id}`) ?? '{}'),
    sessionId,
  );
  expect(after.references.map((item: { reference: unknown }) => item.reference)).toEqual([
    before.references[1].reference,
  ]);
  await expect(results).toHaveCount(0);
  let submitted: { references: unknown[] } | undefined;
  await page.route('**/api/v1/runs/auto', async (route) => {
    submitted = route.request().postDataJSON();
    await route.continue();
  });
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(() => submitted?.references).toEqual([before.references[1].reference]);
  await expect.poll(() => corral.server.coordinator.listRuns().length).toBe(3);
  await expect(remove).toHaveCount(0);
  expect(corral.errors).toEqual([]);
});

test.describe('queued request destination', () => {
  let release: ReturnType<typeof Promise.withResolvers<void>>;
  let reached: ReturnType<typeof Promise.withResolvers<void>>;

  test.use({
    agentReply: {
      reply: () => 'Notes ready.',
      beforeReply: async (turn) => {
        if (turn !== 1) return;
        reached.resolve();
        await release.promise;
      },
    },
  });

  for (const promote of [true, false]) {
    test(
      promote
        ? 'Send now links to the same execution as Join'
        : 'an untouched queue starts its own run',
      async ({ page, corral }) => {
        release = Promise.withResolvers<void>();
        reached = Promise.withResolvers<void>();
        try {
          await corral.open('/');
          await page.getByRole('button', { name: 'New conversation', exact: true }).click();
          const box = requestBox(page);
          await box.fill('Prepare release notes');
          await box.press('Enter');
          await reached.promise;
          const first = corral.server.coordinator.listRuns()[0];
          if (!first) throw new Error('First run missing');
          const path = new URL(page.url()).pathname;
          const session = async () =>
            (await page.request.get(`${corral.server.url}/api/v1${path}`)).json();
          const timeline = page.getByTestId('chat-timeline');
          await expect(page.locator('[data-slot="composer-keys"]')).toContainText('Next');
          await box.fill('Keep the summary short');
          await box.press('Enter');
          await expect(timeline).toContainText('Keep the summary short');
          await box.fill('Include the API list');
          await box.press('Alt+Enter');
          const queue = page.getByRole('region', { name: 'Queued requests' });
          await expect(queue).toContainText('Include the API list');
          const entry = (await session()).entries.at(-1);
          const article = page.getByTestId(`entry-${entry.entryId}`);
          if (promote) {
            const sendNow = queue.getByRole('button', { name: 'Send now', exact: true });
            await expect(queue.getByText('Run #1', { exact: true })).toBeVisible();
            await expect(sendNow).toHaveAccessibleDescription(/Run #1 · .+ · Join/);
            await sendNow.press('Enter');
            await expect(article.getByTestId('entry-status')).toContainText('Accepted');
          }
          release.resolve();
          await expect
            .poll(() => corral.server.coordinator.listRuns().length)
            .toBe(promote ? 1 : 2);
          await expect
            .poll(() => corral.server.coordinator.listRuns()[0]?.status)
            .toBe('succeeded');
          await page.reload();
          await expect(article).toContainText('Include the API list');
          const saved = await session();
          const direct = saved.entries[1];
          const next = saved.entries[2];
          expect(direct).toMatchObject({ intent: 'steer', runId: first.runId });
          await expect(
            page
              .getByTestId(`entry-${direct.entryId}`)
              .getByRole('button', { name: /Open Run #1 · .* where this message was sent/ }),
          ).toBeVisible();
          expect(await article.ariaSnapshot()).not.toContain('Next request, after the current run');
          if (!promote) {
            expect(next).toMatchObject({
              state: 'started',
              runId: corral.server.coordinator.listRuns()[0]?.runId,
            });
            expect(next.runId).not.toBe(first.runId);
            await expect(article.getByRole('region', { name: 'Run #2' })).toBeVisible();
            return;
          }
          expect(corral.server.coordinator.listRuns()).toHaveLength(1);
          expect(next.steering).toMatchObject({
            runId: first.runId,
            executionId: direct.executionId,
            status: 'delivered',
          });
          await expect(article.getByTestId('entry-status')).toContainText('Delivered');
          await article
            .getByRole('button', { name: 'Open Run #1 where this message was sent' })
            .press('Enter');
          await expect
            .poll(() => new URL(page.url()).searchParams.get('execution'))
            .toBe(direct.executionId);
        } finally {
          release.resolve();
        }
      },
    );
  }
});
