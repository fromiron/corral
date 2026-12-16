import { Gate, linearCorral } from '@corral/testkit';
import { expect, test } from './harness.ts';

const laterExecutionReason = 'A subsequent step could not start.';
let gate: Gate;
test.use({
  agentReply: {
    reply: () => '',
    script: async (_, host) => {
      const { modelCallId } = await host.prepareModelRequest();
      await host.modelRequestDispatched?.(modelCallId);
      await gate.wait();
      await host.observe({
        kind: 'model_completed',
        modelCallId,
        text: '',
        usage: { inputTokens: null, outputTokens: null },
        failed: true,
      });
      return { outcome: 'failed', error: laterExecutionReason };
    },
  },
});

test('a failed model call does not borrow its execution error or disclose the failure in an earlier Replay', async ({
  page,
  corral,
}, info) => {
  gate = new Gate();
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await corral.open('/');
    const url = corral.server.url;
    const { csrfToken } = await (await page.request.get(`${url}/api/v1/session`)).json();
    const post = async (path: string, data: object) => {
      const response = await page.request.post(`${url}/api/v1${path}`, {
        headers: { origin: url, 'x-corral-csrf': csrfToken },
        data,
      });
      expect(response.ok()).toBe(true);
      return response.json();
    };
    const definition = linearCorral(['reviewer']);
    definition.name = 'Release verification';
    const { record } = await post('/corrals', { definition, projectId: 'default' });
    const { session } = await post('/sessions', {
      projectId: 'default',
      corralId: record.corralId,
      title: 'Verify the release',
    });
    const { runId } = await post('/runs', {
      schemaVersion: '0.1',
      commandId: 'inspect-failed-call',
      sessionId: session.sessionId,
      corralId: record.corralId,
      definitionRevision: record.definitionRevision,
      mode: 'mock',
    });
    await expect.poll(() => gate.waiting).toBe(1);
    const snapshot = () => corral.server.coordinator.getSnapshot(runId);
    const cursor = snapshot().seq;
    gate.open();
    await expect
      .poll(() =>
        Object.values(snapshot().projection.executions).some(
          (e) => e.error === laterExecutionReason,
        ),
      )
      .toBe(true);
    const trace = `/sessions/${session.sessionId}?panel=run&run=${runId}&trace=true`;
    await corral.open(trace);
    await page.getByRole('button', { name: 'Inspect first failed call', exact: true }).click();
    const inspector = page.getByTestId('trace-call');
    await expect(inspector).toHaveAttribute('data-call-status', 'failed');
    await expect(inspector).toContainText('No failure reason was recorded for this call.');
    await expect(inspector).not.toContainText(laterExecutionReason);
    const screenshot = info.outputPath('trace-model-failure.png');
    await page.screenshot({ path: screenshot });
    await info.attach('failed-model-call', { path: screenshot, contentType: 'image/png' });
    await corral.open(`${trace}&atSeq=${cursor}`);
    await page.getByRole('tab', { name: 'Timeline', exact: true }).click();
    await page
      .getByTestId('trace-steps')
      .locator('button[data-call-kind="model"][data-call-status="running"]')
      .click();
    await expect(inspector).toHaveAttribute('data-call-status', 'running');
    await expect(inspector).not.toContainText('No failure reason');
    await expect(inspector).not.toContainText(laterExecutionReason);
    await expect(inspector.getByRole('button', { name: 'Review changes' })).toHaveCount(0);
  } finally {
    gate.open();
  }
});
