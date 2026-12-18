import assert from 'node:assert/strict';
import { BUILTIN_PLAYBOOKS } from '@corral/contracts';
import { expect, test } from './harness.ts';

test.use({
  agentReply: {
    reply: (_turn, input) =>
      input.purpose === 'main' ? 'Final manuscript.' : 'Supporting evidence.',
  },
});

for (const width of [1280, 390]) {
  test(`output source at ${width}px keeps investigations separate from the main answer`, async ({
    page,
    corral,
  }, testInfo) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 800 });
    await corral.open('/');
    const content = BUILTIN_PLAYBOOKS.find((book) => book.id === 'investigate');
    assert(content);
    const { csrfToken } = await (
      await page.request.get(`${corral.server.url}/api/v1/session`)
    ).json();
    const response = await page.request.post(`${corral.server.url}/api/v1/runs`, {
      headers: { origin: corral.server.url, 'x-corral-csrf': csrfToken },
      data: {
        schemaVersion: '0.1',
        commandId: 'output_source',
        mode: 'mock',
        brief: 'Compare the evidence.',
        choice: { modelProfile: 'model-a' },
        playbook: { kind: 'draft', content: { ...content, parallelInvestigation: true } },
      },
    });
    expect(response.ok()).toBe(true);
    const { runId } = await response.json();
    const projection = () => corral.server.coordinator.getSnapshot(runId).projection;
    await expect.poll(() => projection().status).toBe('succeeded');
    const p = projection();
    const output = p.output?.artifactVersionIds;
    assert(output?.length === 1);
    const id = output[0];
    const main = id ? p.artifacts[id] : undefined;
    assert(main);
    expect(p.executions[main.authorExecutionId]?.purpose).toBe('main');
    const investigations = Object.values(p.artifacts).filter(
      (a) => p.executions[a.authorExecutionId]?.purpose === 'inspect',
    );
    expect(investigations).toHaveLength(2);
    await corral.open(`/runs/${runId}?result=${id}`);
    const body = page.getByTestId('result-body');
    await expect(body).toContainText('Final manuscript.');
    await expect(body).not.toContainText('Supporting evidence.');
    await page.screenshot({ path: testInfo.outputPath('answer.png') });
    await page.reload();
    await expect(body).toContainText('Final manuscript.');
    expect(corral.errors).toEqual([]);
  });
}
