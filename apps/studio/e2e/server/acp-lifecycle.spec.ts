import { fileURLToPath } from 'node:url';
import { linearCorral } from '@corral/testkit';
import type { Page } from '@playwright/test';
import { expect, test } from './harness.ts';

test.use({ live: true, codexLogin: true });

async function post<T>(page: Page, path: string, body: unknown): Promise<T> {
  return page.evaluate(
    async ({ path, body }) => {
      const { csrfToken } = await (await fetch('/api/v1/session')).json();
      const res = await fetch(`/api/v1${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(`${path}: ${res.status}`);
      return res.json();
    },
    { path, body },
  );
}

for (const language of ['en', 'ko'] as const) {
  const ko = language === 'ko';
  for (const failure of [false, true]) {
    test(`ACP ${failure ? 'crash' : 'reported work'} stays legible in ${language}`, async ({
      corral,
      page,
    }, testInfo) => {
      await page.addInitScript((locale) => localStorage.setItem('corral:locale', locale), language);
      await corral.open('/');
      const { agentId } = await post<{ agentId: string }>(page, '/external-agents', {
        name: ko ? '로컬 에이전트' : 'Local agent',
        preset: 'custom',
        command: [
          process.execPath,
          fileURLToPath(
            new URL('../../../../packages/adapter-acp/test/acp-fixture.mjs', import.meta.url),
          ),
        ],
      });
      const {
        session: { sessionId },
      } = await post<{ session: { sessionId: string } }>(page, '/sessions', {
        projectId: 'default',
        title: ko ? '릴리스 노트 검토' : 'Release notes review',
      });
      const definition = linearCorral(['reviewer']);
      const role = definition.roles[0];
      if (!role) throw new Error('Missing fixture role');
      role.name = ko ? '리뷰어' : 'Reviewer';
      role.externalAgentId = agentId;
      role.prompt = failure
        ? '@die'
        : [
            '@tool read notes.md',
            '@tool read changelog.md',
            '@tool execute verify',
            '@tool edit notes.md',
            ko
              ? '@say 릴리스 노트의 변경 사항을 대조했습니다.'
              : '@say I compared the changes in the release notes.',
          ].join('\n');
      role.allowedWorkTools = ['read_file', 'write_file'];
      const started = corral.server.coordinator.startRun({
        schemaVersion: '0.1',
        commandId: 'release-notes',
        sessionId,
        mode: 'live',
        permissionMode: 'accept_checks',
        definition,
      });
      if (!started.runId) throw new Error(JSON.stringify(started.receipt.error));
      const runId = started.runId;
      await post(page, `/sessions/${sessionId}/entries`, {
        intent: 'next',
        text: ko
          ? '릴리스 노트와 변경 기록을 대조해 줘.'
          : 'Compare the release notes with the changelog.',
        state: 'started',
        runId,
      });
      await expect
        .poll(() => corral.server.coordinator.getSnapshot(runId).projection.status, {
          timeout: 15000,
        })
        .toBe(failure ? 'interrupted' : 'succeeded');
      await page.setViewportSize({ width: 1440, height: 900 });
      const address = failure
        ? `/sessions/${sessionId}`
        : `/sessions/${sessionId}?panel=run&run=${runId}&trace=true`;
      await corral.open(address);
      const monitor = page.getByTestId('run-monitor');
      if (!failure) {
        await expect(monitor).toBeVisible();
        const usage = monitor.getByTestId('trace-usage');
        const rows = usage.locator('[data-trace-usage-agent]');
        await expect(rows).toHaveCount(1);
        await expect(rows.first()).toContainText('5');
        const ledger = monitor.getByTestId('trace-ledger');
        await ledger.locator('button[aria-expanded="false"]').first().press('Enter');
        const reported = ko ? '에이전트 보고' : 'Agent-reported';
        const read = ko ? '읽기' : 'Read';
        const first = ledger.getByRole('button', { name: new RegExp(`${read} 1/2 · ${reported}`) });
        const second = ledger.getByRole('button', {
          name: new RegExp(`${read} 2/2 · ${reported}`),
        });
        await expect(first).toHaveCount(1);
        await expect(second).toHaveCount(1);
        for (const button of [first, second]) {
          await button.press('Enter');
          const inspector = monitor.getByTestId('trace-call');
          const key = await button.locator('..').getAttribute('data-trace-call');
          if (!key) throw new Error('Missing recorded call');
          await expect(inspector).toHaveAttribute('data-trace-call-detail', key);
          await expect(inspector).toContainText(reported);
          await expect(inspector).not.toContainText('external_read');
          await expect(inspector).not.toContainText('notes.md');
          await expect(inspector).not.toContainText(runId);
        }
        const runInfo = monitor.getByRole('button', {
          name: ko ? '실행 정보' : 'Run info',
          exact: true,
        });
        await runInfo.focus();
        await page.keyboard.press('Enter');
        const meta = monitor.locator('[data-run-meta]');
        const id = meta.getByText(runId, { exact: true });
        await expect(id).toBeHidden();
        await meta.locator('summary').press('Enter');
        await expect(id).toBeVisible();
        await expect(
          meta.getByRole('button', { name: ko ? '실행 ID 복사' : 'Copy run ID' }),
        ).toBeVisible();
        await meta.locator('summary').press('Enter');
        for (const section of ['reads', 'commands']) {
          const button = monitor
            .locator(`[data-run-info="${section}"]`)
            .getByRole('button')
            .first();
          await button.focus();
          if ((await button.getAttribute('aria-expanded')) !== 'true')
            await page.keyboard.press('Enter');
          await expect(button).toHaveAttribute('aria-expanded', 'true');
        }
      }
      const chat = page.getByTestId('chat-timeline');
      if (failure) {
        await expect(chat).toContainText(
          ko
            ? '외부 에이전트가 예기치 않게 종료되었습니다.'
            : 'The external agent stopped unexpectedly.',
        );
        await expect(chat).not.toContainText(
          ko ? '에이전트 작업자가 멈춤' : 'Agent worker stopped',
        );
        await expect(
          chat.locator('details').filter({ hasText: 'acp_worker_lost' }),
        ).not.toHaveAttribute('open');
      } else {
        await expect(monitor.locator('[data-run-info="reads"]')).toContainText(
          ko ? '에이전트 보고: 읽기 2회 · 쓰기 1회' : 'Agent reported 2 reads · 1 write',
        );
        await expect(monitor.locator('[data-run-info="commands"]')).toContainText(
          ko ? '에이전트 보고: 명령 1회' : 'Agent reported 1 command',
        );
      }
      await page.evaluate(() => document.fonts.ready);
      for (const width of [1440, 1080, 390]) {
        await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
        if (!failure) await monitor.locator('[data-run-info="commands"]').scrollIntoViewIfNeeded();
        await expect(failure ? chat : monitor).toBeVisible();
        await page.screenshot({
          path: testInfo.outputPath(`${failure ? 'crash' : 'work'}-${language}-${width}.png`),
        });
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        ).toBe(true);
      }
      if (!failure) {
        const tab = monitor.getByRole('tab', {
          name: ko ? '워크플로우·그래프' : 'Workflow & graph',
          exact: true,
        });
        const close = monitor.getByRole('button', {
          name: ko ? '상세 닫기' : 'Close details',
          exact: true,
        });
        await close.focus();
        await page.keyboard.press('Enter');
        await tab.focus();
        await page.keyboard.press('Enter');
        await expect(monitor.getByTestId('run-work-flow')).toBeVisible();
        await monitor.getByRole('tab', { name: ko ? '그래프' : 'Graph', exact: true }).focus();
        await page.keyboard.press('Enter');
        await expect(monitor.locator('[data-run-workspace-view="graph"]')).toBeVisible();
        const trace = monitor.getByRole('tab', { name: ko ? '트레이스' : 'Trace', exact: true });
        await trace.focus();
        await page.keyboard.press('Enter');
        await expect(trace).toHaveAttribute('aria-selected', 'true');
      }
      await expect(page).toHaveURL(new RegExp(`/sessions/${sessionId}`));
      expect(corral.errors).toEqual([]);
    });
  }
}
