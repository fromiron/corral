import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RunIntegrationReceipt, WholeCopyPlan } from '@corral/contracts';
import type { Locator, Page } from '@playwright/test';
import en from '../../../../packages/react/src/messages/en.json' with { type: 'json' };
import ko from '../../../../packages/react/src/messages/ko.json' with { type: 'json' };
import { expect, test } from './harness.ts';

async function api(page: Page, path: string, method = 'GET', body?: unknown) {
  return page.evaluate(
    async ({ path, method, body }) => {
      const { csrfToken } = await (await fetch('/api/v1/session')).json();
      const response = await fetch(`/api/v1${path}`, {
        method,
        headers: {
          'x-corral-csrf': csrfToken,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      if (!response.ok) throw new Error(`Fixture request failed: ${response.status}`);
      return response.json();
    },
    { path, method, body },
  );
}

for (const locale of ['en', 'ko'] as const) {
  test(`file recovery reverts an apply, preserves external edits, and disables unchanged restores (${locale})`, async ({
    page,
    corral,
  }) => {
    test.setTimeout(120_000);
    const m = locale === 'en' ? en : ko;
    const original = mkdtempSync(join(tmpdir(), 'corral-e2e-recovery-'));
    try {
      const git = (...args: string[]) =>
        execFileSync(
          'git',
          ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', ...args],
          { cwd: original },
        );
      git('init', '-q');
      git('config', 'core.autocrlf', 'false');
      for (const name of ['a.txt', 'b.txt']) writeFileSync(join(original, name), 'before\n');
      git('add', '.');
      git('commit', '-qm', 'fixture');
      await page.addInitScript(
        (language) => localStorage.setItem('corral:locale', language),
        locale,
      );
      await corral.open('/');
      await api(page, '/projects/default/workspace', 'PUT', { path: original });
      const { session } = await api(page, '/sessions', 'POST', {
        projectId: 'default',
        title: 'File recovery',
      });
      const sessionId = session.sessionId as string;
      const initialChanges = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname.endsWith(`/sessions/${sessionId}/changes`) &&
          response.ok(),
      );
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`${corral.server.url}/sessions/${sessionId}/review`);
      await expect(page.getByText(m.Files.noCopyTitle, { exact: true }).first()).toBeVisible();
      expect(await (await initialChanges).json()).toMatchObject({
        unavailable: 'no_command',
        files: [],
      });
      expect(corral.server.coordinator.listRuns()).toHaveLength(0);
      await expect(page.getByTestId('no-changes')).toHaveCount(0);
      await expect(page.getByText(m.Files.noBaseline)).toHaveCount(0);
      await page.screenshot({ path: test.info().outputPath(`source-only-${locale}.png`) });
      await page.goto(`${corral.server.url}/`);
      await api(page, `/sessions/${sessionId}/worktree`, 'POST');
      const save = async (path: string, index: number) => {
        const document = await api(page, `/sessions/${sessionId}/worktree/document?path=${path}`);
        await api(page, `/sessions/${sessionId}/worktree/documents`, 'POST', {
          kind: 'save',
          operationId: `write_${index}`,
          target: document.target,
          path,
          baseHash: document.version.sha256,
          text: 'applied\n',
          editVersion: 1,
        });
      };
      await save('a.txt', 1);
      await page.goto(`${corral.server.url}/sessions/${sessionId}`);
      const results = page.getByTestId('chat-timeline').getByTestId('run-result-line');
      const send = async (request: string, count: number) => {
        await page
          .getByRole('textbox', { name: m.Sessions.requestLabel, exact: true })
          .fill(request);
        await page.getByRole('button', { name: m.Sessions.send, exact: true }).click();
        await expect(results).toHaveCount(count, { timeout: 20_000 });
      };
      await send('Say hello', 1);
      const firstRun = corral.server.coordinator.listRuns()[0]!.runId;
      await save('b.txt', 2);
      await send('Say hello again', 2);
      const readPlan = (runId: string): Promise<WholeCopyPlan> =>
        page
          .waitForResponse((response) => {
            const url = new URL(response.url());
            return (
              url.pathname.endsWith('/integration-plan') &&
              url.searchParams.get('runId') === runId &&
              response.ok()
            );
          })
          .then((response) => response.json());
      const historical = readPlan(firstRun);
      await results.first().press('Enter');
      const historyPlan = await historical;
      const chat = page.getByTestId('chat-timeline').getByTestId('run-apply').first();
      await expect(chat).toContainText(m.RunResult.wholeWorktree);
      // Nothing conflicts, so the files to write stay folded in one line until opened.
      const openPlan = async (area: Locator) => {
        await area
          .locator('button[aria-expanded="false"]:has(+ [data-testid="apply-own"])')
          .click();
        return area.getByTestId('apply-own');
      };
      await expect(await openPlan(chat)).toContainText('b.txt');
      for (const width of [1440, 1080, 390]) {
        await page.setViewportSize({ width, height: 900 });
        await expect(chat.getByTestId('apply-original')).toBeVisible();
        await chat.screenshot({
          path: test.info().outputPath(`whole-worktree-${locale}-${width}.png`),
        });
      }
      await page.setViewportSize({ width: 1080, height: 900 });
      const latestRun = corral.server.coordinator.listRuns()[0]!.runId;
      const currentCard = readPlan(latestRun);
      await results.last().press('Enter');
      const currentPlan = await currentCard;
      const openReview = async () => {
        const toggle = page.getByRole('button', { name: m.SessionPanel.toggle, exact: true });
        await expect(toggle).toBeVisible();
        if ((await toggle.getAttribute('aria-pressed')) === 'true') await toggle.click();
        await expect(toggle).toHaveAttribute('aria-pressed', 'false');
        await page.goto(`${corral.server.url}/sessions/${sessionId}/review`);
        await expect(
          page
            .getByRole('tablist', { name: m.Review.changesViews })
            .getByRole('tab', { name: m.Review.tabReview, exact: true }),
        ).toHaveAttribute('aria-selected', 'true');
      };
      const latest = readPlan(latestRun);
      await openReview();
      const reviewPlan = await latest;
      expect(reviewPlan).toEqual(currentPlan);
      expect(reviewPlan).toMatchObject({
        target: historyPlan.target,
        original: historyPlan.original,
        sourceIdentity: historyPlan.sourceIdentity,
        copyTree: historyPlan.copyTree,
        originalsHash: historyPlan.originalsHash,
        baseline: historyPlan.baseline,
      });
      const changes = (plan: WholeCopyPlan) =>
        plan.files.map(({ origins: _origins, ...file }) => file);
      expect(changes(reviewPlan)).toEqual(changes(historyPlan));
      const applying = page
        .getByRole('complementary', { name: m.Review.decisionArea })
        .getByTestId('run-apply');
      await expect(applying).toContainText(m.RunResult.wholeWorktree);
      const plan = await openPlan(applying);
      await expect(plan).toContainText('a.txt');
      await expect(plan).toContainText('b.txt');
      await expect(plan).toContainText(m.RunResult.origin.person);
      for (const width of [1440, 1080, 390]) {
        await page.setViewportSize({ width, height: 900 });
        const [visiblePlan] = await Promise.all([readPlan(latestRun), openReview()]);
        expect(visiblePlan).toEqual(currentPlan);
        await expect(applying.getByTestId('apply-original')).toBeVisible();
        await openPlan(applying);
        await expect(plan).toContainText('b.txt');
        await page.screenshot({
          path: test.info().outputPath(`direct-review-${locale}-${width}.png`),
        });
      }
      await page.setViewportSize({ width: 1080, height: 900 });
      const fromChat = locale === 'en';
      if (fromChat) {
        await page.goto(`${corral.server.url}/sessions/${sessionId}`);
        await results.first().press('Enter');
      }
      const button = (fromChat ? chat : applying).getByTestId('apply-original');
      const stored = page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          new URL(response.url()).pathname.endsWith('/integrations') &&
          response.ok(),
      );
      await button.press('Enter');
      const sent = await stored;
      const approved: RunIntegrationReceipt = await sent.json();
      expect(approved.approval.planDigest).toBe((fromChat ? historyPlan : reviewPlan).planDigest);
      expect(approved.operationId).toBe(sent.request().postDataJSON().operationId);
      const diskHash = (path: string) =>
        existsSync(join(original, path))
          ? createHash('sha256')
              .update(readFileSync(join(original, path)))
              .digest('hex')
          : null;
      const applied = approved.approval.files
        .filter((file) => file.outcome === 'apply')
        .map(({ path, after }) => ({ path, approved: after.hash, onDisk: diskHash(path) }));
      for (const file of applied) expect(file.onDisk).toBe(file.approved);
      await page.reload();
      await openReview();
      const receipt = applying.getByTestId('apply-receipt').first();
      await expect(receipt).toHaveAttribute('data-state', 'applied');
      if (fromChat) await expect(receipt).toContainText('Run #1');
      expect(
        await api(page, `/sessions/${sessionId}/integrations/${approved.operationId}`),
      ).toEqual(approved);
      expect(readFileSync(join(original, 'a.txt'), 'utf8')).toBe('applied\n');
      expect(readFileSync(join(original, 'b.txt'), 'utf8')).toBe('applied\n');
      const triage = async () => (await api(page, `/sessions/${sessionId}`)).triage;
      await expect.poll(triage).toMatchObject({ settled: true, reason: 'proof_approved' });
      writeFileSync(join(original, 'b.txt'), 'external edit\n');
      // Reverting asks nothing first: what it could not put back is left as it is and named.
      await receipt.getByRole('button', { name: m.Review.revert, exact: true }).click();
      await expect(receipt).toHaveAttribute('data-state', 'revert:partial');
      await expect
        .poll(triage)
        .toMatchObject({ settled: false, resurfaced: { reason: 'proof_withdrawn' } });
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(receipt).toContainText('b.txt');
      await expect(receipt).toContainText(m.RunResult.reason.original_changed);
      await receipt.screenshot({
        path: test.info().outputPath(`revert-partial-${locale}.png`),
      });
      expect(readFileSync(join(original, 'a.txt'), 'utf8')).toBe('before\n');
      expect(readFileSync(join(original, 'b.txt'), 'utf8')).toBe('external edit\n');
      await test.info().attach(`whole-copy-receipt-${locale}`, {
        contentType: 'application/json',
        body: JSON.stringify(
          {
            entry: fromChat ? 'historical-chat-result' : 'direct-review',
            operationId: approved.operationId,
            state: approved.state,
            approvedPlan: approved.approval.planDigest,
            applied,
            afterPartialRevert: applied.map(({ path }) => ({ path, onDisk: diskHash(path) })),
          },
          null,
          2,
        ),
      });
      for (const label of ['First checkpoint', 'Second checkpoint']) {
        await api(page, `/sessions/${sessionId}/checkpoints`, 'POST', {
          checkpointId: label.startsWith('First') ? 'checkpoint_first' : 'checkpoint_second',
          label,
        });
      }
      await page.getByRole('tab', { name: m.Checkpoints.tab, exact: true }).click();
      const checkpoints = page.getByRole('region', { name: m.Checkpoints.heading, exact: true });
      const second = checkpoints
        .getByTestId('checkpoint-row')
        .filter({ hasText: 'Second checkpoint' });
      await expect(
        checkpoints.getByTestId('checkpoint-row').filter({ hasText: 'First checkpoint' }),
      ).toBeVisible();
      await expect(second).toContainText(m.Checkpoints.unchanged);
      await expect(second.locator('time')).toBeVisible();
      await second.getByRole('button', { name: m.Checkpoints.preview, exact: true }).click();
      const preview = checkpoints.getByRole('region', { name: m.Checkpoints.preview, exact: true });
      await expect(preview).toContainText(m.Checkpoints.alreadyMatches);
      await preview.screenshot({
        path: test.info().outputPath(`unchanged-checkpoint-${locale}.png`),
      });
      await expect(
        preview.getByRole('button', { name: m.Checkpoints.restore, exact: true }),
      ).toBeDisabled();
      const history = await api(page, `/sessions/${sessionId}/checkpoints`);
      expect(history.restores).toHaveLength(0);
      expect(
        history.checkpoints.some(
          (item: { label: string }) => item.label === 'Before integration revert',
        ),
      ).toBe(true);
    } finally {
      rmSync(original, { recursive: true, force: true });
    }
  });
}
