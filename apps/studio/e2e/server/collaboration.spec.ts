import { openExecutionTrace } from '../run-fixtures.ts';
import { lastRunSucceeded, newConversation, requestBox } from '../workbench.ts';
import { expect, test } from './harness.ts';

test.use({ investigations: true });
test('two investigators ask the main agent and record their submitted results', async ({
  page,
  corral,
}) => {
  await corral.open('/');
  await newConversation(page);
  await requestBox(page).fill('Investigate two sources.');
  await requestBox(page).press('Enter');
  await expect(lastRunSucceeded(page)).toBeVisible({ timeout: 15000 });
  const run = corral.server.coordinator.listRuns()[0];
  if (!run) throw new Error('No run started.');
  const { projection } = corral.server.coordinator.getSnapshot(run.runId);
  const helpers = Object.values(projection.executions).filter((e) => e.purpose === 'inspect');
  expect(helpers).toHaveLength(2);
  expect(Object.values(projection.questions).map((q) => q.status)).toEqual([
    'answered',
    'answered',
  ]);
  await openExecutionTrace(page);
  await expect(page.getByTestId('run-status')).toContainText('Completed');
  const monitor = page.getByTestId('run-monitor');
  await monitor.getByRole('tab', { name: 'Relationships', exact: true }).click();
  const workflow = monitor.getByRole('group', { name: 'Run graph' });
  await expect(workflow).toBeVisible();
  for (const helper of helpers)
    await expect(
      workflow.locator(`[data-agent-id="${helper.taskId}"]`).getByRole('button'),
    ).toBeVisible();
  await monitor.getByRole('button', { name: 'Run info', exact: true }).click();
  const details = monitor
    .getByTestId('run-side')
    .getByRole('tabpanel', { name: 'Overview', exact: true });
  await details.getByRole('button', { name: /^Questions/ }).click();
  const questions = page.locator('[data-testid^="question-"]');
  await expect(questions).toHaveCount(2);
  for (const question of await questions.all()) {
    await expect(question).toContainText('Investigator');
    await expect(question).toContainText('Answered');
  }
  await details.getByRole('button', { name: /^Tasks/ }).click();
  const helperTask = details
    .locator('[data-testid^="task-"]')
    .filter({ hasText: 'Sources for part 1' })
    .first();
  await helperTask.getByRole('button').first().click();
  await expect(page.getByTestId('artifact-viewer')).toContainText('Investigator (inspect) turn 2');
  await expect(page.getByTestId('artifact-viewer')).toContainText('submitted');
  expect(corral.errors).toEqual([]);
});
