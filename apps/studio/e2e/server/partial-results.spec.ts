import { defaultReply } from '@corral/testkit';
import { openExecutionTrace, prepareInvestigation } from '../playbook.ts';
import { newConversation, requestBox, showResults } from '../workbench.ts';
import { expect, test } from './harness.ts';

const hold = Promise.withResolvers<void>();
const read = Promise.withResolvers<void>();
test.use({
  agentReply: {
    reply: defaultReply,
    beforeReply: async (turn, input) => {
      if (input.purpose === 'main' && turn === 2) {
        read.resolve();
        await hold.promise;
      }
    },
  },
});
test.afterEach(() => hold.resolve());
test('a cancelled run keeps completed investigations as partial results', async ({
  page,
  corral,
}) => {
  await corral.open('/');
  await newConversation(page);
  await prepareInvestigation(page);
  await requestBox(page).fill('Investigate the release plan.');
  await requestBox(page).press('Enter');
  await read.promise;
  const run = corral.server.coordinator.listRuns()[0];
  if (!run) throw new Error('No active run.');
  await openExecutionTrace(page);
  const controls = page.getByRole('region', { name: 'Run controls', exact: true });
  const stop = controls.getByRole('button', { name: 'Stop the run', exact: true });
  await stop.click();
  await expect(controls.getByRole('status')).toContainText('The stop has not been sent.');
  await expect(controls.getByRole('button', { name: 'Keep running', exact: true })).toBeFocused();
  await stop.last().click();
  await expect(page.getByTestId('run-status')).toContainText('Cancelled', { timeout: 15_000 });

  await expect(page.getByTestId('run-work-flow')).toBeVisible();
  // What it made before it stopped is offered as partial, and opens as the artifact it is. The
  // Results view is a table whose groups of rows are named (execution-monitor.md: "결과 보기는
  // 결과 버전마다 이름·출처 실행·버전을 보이고 기존 결과 읽기로 연다").
  const partial = (await showResults(page))
    .getByRole('rowgroup', { name: 'Partial results', exact: true })
    .getByRole('button')
    .first();
  await partial.click();
  await expect(page.getByTestId('run-document').getByTestId('artifact-viewer')).toBeVisible();
});
