import researchTeam from '../../../../examples/research-team.corral.json' with { type: 'json' };
import { expectTeamSaved, openFlowGraph, panelTabNamed, teamNode } from '../workbench.ts';
import { expect, test } from './harness.ts';

test('pins a review recipe in the Loop editor and explains its stop in the Run and Inbox', async ({
  page,
  corral,
}) => {
  // Without its exhausted path, the Loop's recipe stop fails the Run instead of going on to the
  // approval with the last candidate.
  const definition = {
    ...researchTeam,
    controlEdges: researchTeam.controlEdges.filter(
      (edge) => !(edge.source === 'review_loop' && edge.sourcePort === 'exhausted'),
    ),
  };
  expect(definition.controlEdges).toHaveLength(researchTeam.controlEdges.length - 1);
  await corral.open('/');
  const ids = await page.evaluate(
    async ({ definition }) => {
      const { csrfToken } = await (await fetch('/api/v1/session')).json();
      const call = async (path: string, body: unknown) => {
        const response = await fetch(`/api/v1${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
          body: JSON.stringify(body),
        });
        if (!response.ok) throw new Error(`setup ${path}: ${response.status}`);
        return response.json();
      };
      const saved = await call('/corrals', { definition });
      const session = await call('/sessions', {
        projectId: 'default',
        corralId: saved.record.corralId,
        title: 'Recipe review',
      });
      return { corralId: saved.record.corralId, sessionId: session.session.sessionId };
    },
    { definition },
  );
  await page.goto(`${corral.server.url}/corrals/${ids.corralId}/edit`);
  await openFlowGraph(page);
  await teamNode(page, 'review_loop').click();
  await page.getByLabel('Maximum generation attempts', { exact: true }).fill('1');
  await page.getByRole('button', { name: 'Pin review recipe', exact: true }).click();
  await expect(page.getByText('Pinned recipe revision 1', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expectTeamSaved(page);
  const runId = await page.evaluate(async ({ corralId, sessionId }) => {
    const { csrfToken } = await (await fetch('/api/v1/session')).json();
    const record = await (await fetch(`/api/v1/corrals/${corralId}`)).json();
    if (
      !record.definition.nodes.find((node: { id: string }) => node.id === 'review_loop')
        .reviewRecipe
    )
      throw new Error('recipe was not saved');
    const response = await fetch('/api/v1/runs', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
      body: JSON.stringify({
        schemaVersion: '0.1',
        commandId: 'recipe-run',
        corralId,
        definitionRevision: record.definitionRevision,
        sessionId,
        mode: 'mock',
      }),
    });
    if (!response.ok) throw new Error(`run: ${response.status}`);
    return (await response.json()).runId;
  }, ids);
  await page.goto(`${corral.server.url}/runs/${runId}?view=run`);
  // Beside the conversation the run's tab says its state, in its mark and its description.
  await expect(panelTabNamed(page, 'Run #1')).toHaveAttribute('aria-description', 'Failed');
  await expect(page.getByTestId('recipe-status')).toContainText('Generation attempt limit reached');
  await expect(page.getByTestId('recipe-status')).toContainText('Revise');
  await page.goto(`${corral.server.url}/inbox`);
  await expect(
    page
      .getByRole('list', { name: 'Waiting & stopped', exact: true })
      .getByText('Review stopped: Generation attempt limit reached', { exact: false }),
  ).toBeVisible();
  expect(corral.errors).toEqual([]);
});
