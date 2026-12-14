import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Gate, linearCorral } from '@corral/testkit';
import { expect, test } from './harness.ts';

test('Trace inspection round trip preserves the selected comparison, recorded call, scroll and focus', async ({
  page,
  corral,
}, testInfo) => {
  test.setTimeout(60_000);
  page.setDefaultTimeout(8_000);
  await page.setViewportSize({ width: 1440, height: 640 });
  await corral.open('/');
  const url = corral.server.url;
  const { csrfToken } = await (await page.request.get(`${url}/api/v1/session`)).json();
  const send = async (path: string, data: unknown, method = 'POST') => {
    const response = await page.request.fetch(`${url}/api/v1${path}`, {
      method,
      headers: { origin: url, 'x-corral-csrf': csrfToken },
      data,
    });
    if (!response.ok())
      throw new Error(`fixture ${path}: ${response.status()} ${await response.text()}`);
    return response.json();
  };
  const dir = join(corral.workspace, 'source');
  mkdirSync(dir);
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', ...args],
      { cwd: dir },
    );
  git('init', '-q');
  writeFileSync(join(dir, 'README.md'), 'A project\n');
  git('add', '.');
  git('commit', '-qm', 'Fixture');
  await send('/projects/default/workspace', { path: dir }, 'PUT');
  await send(
    '/projects/default/workspace',
    {
      verifyCommands: [
        { id: 'types', name: 'Types', argv: ['node', '--version'], timeoutMs: 10000 },
      ],
    },
    'PATCH',
  );
  const definition = linearCorral(['writer', 'reader', 'editor', 'reviewer', 'publisher']);
  const [writer] = definition.roles;
  assert(writer);
  writer.allowedWorkTools = ['write_artifact', 'list_files', 'read_file', 'write_file'];
  const { record } = await send('/corrals', { definition, projectId: 'default' });
  const runs: { sessionId: string; runId: string }[] = [];
  for (const name of ['Version one', 'Version two', 'Version three']) {
    const { session } = await send('/sessions', {
      projectId: 'default',
      title: name,
      corralId: record.corralId,
    });
    await send(`/sessions/${session.sessionId}/worktree`, {});
    const { runId } = await send('/runs', {
      schemaVersion: '0.1',
      commandId: `sample-${runs.length}`,
      sessionId: session.sessionId,
      corralId: record.corralId,
      definitionRevision: record.definitionRevision,
      mode: 'mock',
      permissionMode: runs.length ? 'accept_edits' : 'auto',
    });
    await expect
      .poll(() => corral.server.coordinator.getSnapshot(runId).projection.status)
      .toBe('succeeded');
    runs.push({ sessionId: session.sessionId, runId });
  }
  const [first, second] = runs;
  assert(first && second);
  const recorded = Object.values(
    corral.server.coordinator.getSnapshot(first.runId).projection.toolCalls,
  ).find((tool) => tool.name === 'write_file' && tool.phase === 'finished');
  assert(recorded);
  const compareUrl = `${url}/compare?runs=${runs.map(({ runId }) => runId).join(',')}`;
  await page.goto(compareUrl);
  const filter = page.getByRole('searchbox', { name: 'Find an attempt' });
  await filter.fill('model-a');
  await page.getByRole('button', { name: 'model-a 3 repeats' }).click();
  const box = (runId: string) => page.locator(`[data-attempt="${runId}"]`).getByRole('checkbox');
  await expect(page.locator(`[data-attempt="${first.runId}"]`)).toContainText('Permissions · Auto');
  await expect(page.locator(`[data-attempt="${second.runId}"]`)).toContainText(
    'Permissions · Accept edits',
  );
  await box(first.runId).click();
  await box(second.runId).click();
  const diffToggle = page.getByRole('button', { name: 'Show differences', exact: true });
  await diffToggle.click();
  const candidate = page.locator(`a[href*="${first.sessionId}"][href*="trace=true"]`);
  await candidate.scrollIntoViewIfNeeded();
  await candidate.focus();
  const offset = (el: Element) => {
    for (let p = el.parentElement; p; p = p.parentElement)
      if (p.scrollHeight > p.clientHeight && /(auto|scroll)/.test(getComputedStyle(p).overflowY))
        return p.scrollTop;
    return document.scrollingElement?.scrollTop ?? 0;
  };
  const compareOffset = await candidate.evaluate(offset);
  await candidate.press('Enter');
  const backCompare = page.getByRole('link', { name: 'Back to comparison', exact: true });
  await expect(backCompare).toBeVisible();
  await expect(page.getByTestId('trace-context')).toBeVisible();
  const step = page.locator(`[data-step-entry="${recorded.executionId}"]`);
  const disclosure = step.locator('button[aria-expanded]');
  await expect(disclosure).toBeVisible();
  if ((await disclosure.getAttribute('aria-expanded')) !== 'true') await disclosure.click();
  const fileGate = new Gate();
  await page.route(
    (uri) =>
      uri.pathname.endsWith(`/sessions/${first.sessionId}/changes`) &&
      uri.searchParams.get('scope') === 'call' &&
      uri.searchParams.get('toolCallId') === recorded.toolCallId,
    async (route) => {
      await fileGate.wait();
      await route.continue();
    },
    { times: 1 },
  );
  const inspector = page.getByTestId('trace-call');
  const review = inspector.getByRole('button', { name: 'Review changes', exact: true });
  try {
    await step.locator(`[data-trace-call="${recorded.toolCallId}"] button`).click();
    await expect(inspector).toContainText('Checking file changes');
    await review.scrollIntoViewIfNeeded();
    await review.focus();
    const beforeFiles = await review.boundingBox();
    fileGate.open();
    await expect(inspector.locator('[data-trace-confirmed-files]')).toContainText(
      'notes/writer.md',
    );
    const afterFiles = await review.boundingBox();
    assert(beforeFiles && afterFiles);
    expect(Math.abs(beforeFiles.y - afterFiles.y)).toBeLessThan(1);
    await expect(review).toBeFocused();
  } finally {
    fileGate.open();
  }
  const canvas = page.locator('[data-run-workspace-view="summary"]:visible');
  const traceOffset = await canvas.evaluate((el) => {
    el.scrollTop = Math.min(108, el.scrollHeight - el.clientHeight);
    return el.scrollTop;
  });
  expect(traceOffset).toBeGreaterThan(0);
  await review.focus();
  const before = testInfo.outputPath('trace-call-evidence.png');
  await page.screenshot({ path: before });
  await testInfo.attach('trace-call-evidence', {
    path: before,
    contentType: 'image/png',
  });
  await review.press('Enter');
  const backTrace = page.getByRole('button', { name: 'Back to Trace', exact: true });
  await expect(backTrace).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`toolCallId=${recorded.toolCallId}`));
  await expect(page.getByTestId('file-diff')).toContainText('notes/writer.md');
  const addedLine = page
    .getByTestId('file-diff')
    .locator('[data-line-type="change-addition"]')
    .first();
  await expect(addedLine).toBeVisible();
  await expect(page.getByTestId('file-diff').getByRole('code')).toContainText(
    'writer (writer) turn 2',
  );
  const full = testInfo.outputPath('existing-call-review.png');
  await page.screenshot({ path: full });
  await testInfo.attach('existing-call-review', {
    path: full,
    contentType: 'image/png',
  });
  await backTrace.click();
  await expect(inspector).toHaveAttribute('data-trace-call-detail', recorded.toolCallId);
  await expect(review).toBeFocused();
  await expect(inspector.locator('[data-trace-confirmed-files]')).toContainText('notes/writer.md');
  await expect.poll(() => canvas.evaluate((el) => el.scrollTop)).toBe(traceOffset);
  await canvas.evaluate((el) => el.scrollBy(0, 40));
  await expect.poll(() => canvas.evaluate((el) => el.scrollTop)).toBe(traceOffset + 40);
  await expect(review).toBeFocused();
  await backCompare.click();
  await expect(candidate).toBeFocused();
  expect(new URL(page.url()).searchParams.get('runs')).toBe(
    runs.map(({ runId }) => runId).join(','),
  );
  await expect(filter).toHaveValue('model-a');
  await expect(box(first.runId)).toBeChecked();
  await expect(box(second.runId)).toBeChecked();
  await expect(page.getByRole('button', { name: 'Side by side', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  expect(await candidate.evaluate(offset)).toBe(compareOffset);
  await candidate.click();
  await expect(backCompare).toBeVisible();
  await page.reload();
  await expect(backCompare).toBeVisible();
  await page.goBack();
  await expect(candidate).toBeFocused();
  const firstChanges = page.locator(`[data-part="changes"][data-run="${first.runId}"]`);
  for (const [tab, link] of [
    ['Brief', firstChanges.getByRole('link', { name: 'Open Brief', exact: true })],
    ['Checks', page.locator(`[data-part="check"][data-run="${first.runId}"] a`)],
  ] as const) {
    await link.focus();
    const top = await link.evaluate(offset);
    await link.press('Enter');
    const selected = page.getByRole('tab', { name: tab, exact: true, selected: true });
    await expect(selected).toBeVisible();
    await expect(backCompare).toBeVisible();
    await page.reload();
    await expect(selected).toBeVisible();
    await backCompare.press('Enter');
    await expect(link).toBeFocused();
    await expect(filter).toHaveValue('model-a');
    await expect(box(first.runId)).toBeChecked();
    await expect(box(second.runId)).toBeChecked();
    await expect(page.getByRole('button', { name: 'Side by side', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect.poll(() => link.evaluate(offset)).toBe(top);
  }
  for (const [scope, link] of [
    ['runs', page.getByRole('link', { name: 'Compare files', exact: true })],
    ['run', firstChanges.getByRole('link', { name: 'View changes', exact: true })],
    ['run', firstChanges.getByRole('link', { name: /notes\/writer\.md/ })],
  ] as const) {
    await link.focus();
    await link.press('Enter');
    await expect(page).toHaveURL(new RegExp(`scope=${scope}(?:&|$)`));
    const target = new URL(page.url());
    expect(target.searchParams.get('runId')).toBe(first.runId);
    expect(target.searchParams.get('otherRunId')).toBe(scope === 'runs' ? second.runId : null);
    const read = page.waitForResponse((response) => {
      const request = new URL(response.url());
      return (
        request.pathname.endsWith(`/sessions/${first.sessionId}/changes`) &&
        request.searchParams.get('scope') === scope &&
        request.searchParams.get('runId') === first.runId &&
        request.searchParams.get('otherRunId') === target.searchParams.get('otherRunId')
      );
    });
    await page.reload();
    expect((await read).ok()).toBe(true);
    await expect(page.getByRole('link', { name: 'Back to comparison', exact: true })).toBeVisible();
    await page.getByRole('link', { name: 'Back to comparison', exact: true }).press('Enter');
    await expect(filter).toHaveValue('model-a');
    await expect(box(first.runId)).toBeChecked();
    await expect(box(second.runId)).toBeChecked();
    await expect(page.getByRole('button', { name: 'Side by side', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(new URL(page.url()).searchParams.get('runs')).toBe(
      runs.map(({ runId }) => runId).join(','),
    );
  }
  await page.goto(`${url}/sessions/${first.sessionId}?panel=run&run=${first.runId}&trace=true`);
  await expect(page.getByTestId('trace-context')).toBeVisible();
  await expect(backCompare).toHaveCount(0);
  await page.goto(`${compareUrl}&session=${first.sessionId}`);
  const origin = page.getByRole('link', { name: 'Back to the starting conversation' });
  await expect(origin).toHaveAttribute('href', `/sessions/${first.sessionId}`);
  await origin.press('Enter');
  await expect(page).toHaveURL(
    (address) =>
      address.pathname === `/sessions/${first.sessionId}` &&
      address.searchParams.get('panel') === 'run' &&
      address.searchParams.get('run') === first.runId &&
      !address.searchParams.has('compare') &&
      !address.searchParams.has('trace') &&
      !address.searchParams.has('atSeq'),
  );
  await expect(page.getByTestId('chat-timeline')).toBeVisible();
  await expect(
    page.getByRole('banner').getByRole('button', { name: 'Chat', exact: true }),
  ).toHaveAttribute('aria-pressed', 'true');
});
