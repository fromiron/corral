import { fauxAssistantMessage } from '@corral/server/testing';
import type { Page } from '@playwright/test';
import { expect, type Harness, test } from './harness.ts';

/** A live single-agent Run that failed before its output, with recovery next to the reply. */
async function failedRunRecovery(page: Page, corral: Harness) {
  corral.fake!.setResponses([
    fauxAssistantMessage('Stopped before an output.', {
      stopReason: 'error',
      errorMessage: 'Fixture failure',
    }),
  ]);
  await corral.open('/projects');
  const started = await page.evaluate(async () => {
    const { csrfToken } = await (await fetch('/api/v1/session')).json();
    const call = async (path: string, body: unknown) => {
      const response = await fetch(`/api/v1${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error(`setup failed: ${path} ${response.status}`);
      return response.json();
    };
    const session = (
      await call('/sessions', {
        projectId: 'default',
        title: 'Recovery fixture',
      })
    ).session;
    const result = await call('/runs', {
      schemaVersion: '0.1',
      commandId: 'start-recovery',
      sessionId: session.sessionId,
      choice: { modelProfile: 'model-a' },
      brief: 'Start recovery fixture.',
      mode: 'live',
    });
    return { sessionId: session.sessionId as string, runId: result.runId as string };
  });
  await page.goto(
    `${corral.server.url}/sessions/${started.sessionId}?panel=run&run=${started.runId}&view=run`,
  );
  await page.reload();
  const detail = page.getByTestId('run-monitor');
  await detail.getByRole('button', { name: 'Run info', exact: true }).click();
  await detail
    .getByTestId('status-context')
    .getByRole('button', { name: /^Context and cost/ })
    .click();
  const recovery = page.getByTestId('chat-timeline').getByTestId('runtime-recovery');
  await expect(recovery).toBeVisible();
  await expect(detail.getByTestId('runtime-recovery')).toHaveCount(0);
  return { started, recovery };
}

test.describe('runtime continuation', () => {
  test.use({ live: true, codexLogin: true });
  test('offers no checkpoint to continue from once a failed Run has ended', async ({
    page,
    corral,
  }) => {
    const { recovery } = await failedRunRecovery(page, corral);
    await expect(recovery).toContainText(
      'No verified runtime checkpoint. Send a new request to continue from the existing results.',
    );
    await expect(
      recovery.getByRole('button', { name: 'Start a new Run from checkpoint' }),
    ).toHaveCount(0);
    await expect(recovery).not.toContainText('RuntimeRecovery.blockers');
    expect(corral.errors).toEqual([]);
  });
});
