import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fauxAssistantMessage } from '@corral/server/testing';
import type { Page } from '@playwright/test';
import {
  closePanel,
  closeSettings,
  makeSessionWorktree,
  newConversation,
  openChangesView,
  openPanelTab,
  openProjectSettings,
  openReviewFile,
  panelContent,
  panelToggle,
  requestBox,
  selectPanelTab,
  settingsScreen,
  showTree,
} from '../workbench.ts';
import { expect, type Harness, test } from './harness.ts';

// Work folder → working copy → a run that writes through the broker → review and a check

function gitRepo(extra: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'corral-e2e-repo-'));
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@e', ...args], { cwd: dir });
  git('init', '-q');
  writeFileSync(join(dir, 'README.md'), 'hello\n');
  for (const [path, content] of Object.entries(extra)) writeFileSync(join(dir, path), content);
  git('add', '.');
  git('commit', '-q', '-m', 'first');
  return dir;
}

test('saving a registered check refreshes the open command and fingerprint without reloading', async ({
  page,
  corral,
}) => {
  const original = gitRepo();
  try {
    await corral.open('/projects/default?settings=project&settingsProject=default');
    const settings = settingsScreen(page);
    await settings.getByLabel('Path on this computer').fill(original);
    await settings.getByRole('button', { name: 'Link folder', exact: true }).click();
    const checks = settings.getByRole('textbox', { name: 'Checks', exact: true });
    const save = async (command: string) => {
      await checks.fill(`Unit = ${command}`);
      await page.getByRole('button', { name: 'Save checks' }).click();
    };
    const fingerprint = async (command: string) => {
      await expect(checks).toBeEnabled();
      const response = await page.request.get(
        `${corral.server.url}/api/v1/harness/projects/default/checks/check_1/launch`,
      );
      const launch = await response.json();
      expect(launch.command.argv.join(' ')).toBe(command);
      return launch.fingerprint;
    };
    await save('node --version');
    const previous = await fingerprint('node --version');
    const row = page.getByRole('button', { name: 'Unit check_1', exact: true });
    await row.click();
    await expect(page.getByText(`SHA-256 ${previous}`)).toBeVisible();
    const details = page.getByRole('list', { name: 'Registered checks' });
    const binding = Promise.withResolvers<void>();
    let readingBinding = false;
    await page.route('**/api/v1/projects/default/workspace', async (route) => {
      if (route.request().method() === 'GET') {
        readingBinding = true;
        await binding.promise;
      }
      await route.continue();
    });
    const refresh = Promise.withResolvers<void>();
    await page.route('**/api/v1/harness/projects/default/tools', async (route) => {
      await refresh.promise;
      await route.continue();
    });
    let current: string;
    try {
      await save('node --help');
      await expect.poll(() => readingBinding).toBe(true);
      await expect(details).not.toContainText(previous);
      await expect(details).not.toContainText('node --version');
      binding.resolve();
      current = await fingerprint('node --help');
      expect(current).not.toBe(previous);
      await expect(details).not.toContainText(previous);
    } finally {
      binding.resolve();
      refresh.resolve();
    }
    await expect(details).toContainText('node --help');
    await expect(details).toContainText(current);
    await row.click();
    await expect(row).toHaveAttribute('aria-expanded', 'false');
    await row.click();
    await expect(page.getByText(`SHA-256 ${current}`)).toBeVisible();
    await expect(details).not.toContainText(previous);
    expect(corral.errors).toEqual([]);
  } finally {
    rmSync(original, { recursive: true, force: true });
  }
});

async function openRegisteredCheck(page: Page, corral: Harness, original: string) {
  await corral.open('/projects/default');
  const url = corral.server.url;
  const workspace = `${url}/api/v1/projects/default/workspace`;
  const tools = `${url}/api/v1/harness/projects/default`;
  const { csrfToken } = await (await page.request.get(`${url}/api/v1/session`)).json();
  const headers = { origin: url, 'x-corral-csrf': csrfToken };
  const linked = await page.request.put(workspace, { headers, data: { path: original } });
  expect(linked.status()).toBe(201);
  const saveElsewhere = async (flag: string) => {
    const { binding } = await (await page.request.get(workspace)).json();
    const saved = await page.request.patch(workspace, {
      headers,
      data: {
        expectedChecksRevision: binding.checksRevision,
        expectedBindingId: binding.bindingId,
        verifyCommands: [{ id: 'check_1', name: 'Unit', argv: ['node', flag], timeoutMs: 30000 }],
      },
    });
    expect(saved.status()).toBe(200);
    const launch = await (await page.request.get(`${tools}/checks/check_1/launch`)).json();
    expect(launch.command.argv).toEqual(['node', flag]);
    return launch.fingerprint as string;
  };
  const previous = await saveElsewhere('--version');
  await page.goto(`${url}/projects/default?settings=project&settingsProject=default`);
  const checks = page.getByRole('textbox', { name: 'Checks', exact: true });
  await expect(checks).toHaveValue('Unit = node --version');
  const row = page.getByRole('button', { name: 'Unit check_1', exact: true });
  const details = page.getByRole('list', { name: 'Registered checks' });
  await expect(row).toBeVisible();
  return { checks, row, details, saveElsewhere, previous, tools };
}

test('discarding a conflicting check draft refreshes the open command and fingerprint', async ({
  page,
  corral,
}) => {
  const original = gitRepo();
  try {
    const { checks, row, details, saveElsewhere, previous } = await openRegisteredCheck(
      page,
      corral,
      original,
    );
    await row.click();
    await expect(details).toContainText(previous);
    await checks.fill('Unit = node --check');
    const current = await saveElsewhere('--help');
    await page.getByRole('button', { name: 'Save checks' }).click();
    await page.getByRole('button', { name: 'Discard draft and use saved checks' }).click();
    await expect(checks).toHaveValue('Unit = node --help');
    await expect(details).toContainText('node --help');
    await expect(details).toContainText(current);
    await expect(details).not.toContainText(previous);
    await row.click();
    await expect(row).toHaveAttribute('aria-expanded', 'false');
    await row.click();
    await expect(page.getByText(`SHA-256 ${current}`)).toBeVisible();
    expect(corral.errors).toEqual([
      'Failed to load resource: the server responded with a status of 409 (Conflict)',
    ]);
  } finally {
    rmSync(original, { recursive: true, force: true });
  }
});

test('Read again recovers when the inspected check is ahead of the project settings', async ({
  page,
  corral,
}) => {
  const original = gitRepo();
  try {
    const { row, details, saveElsewhere, previous, tools } = await openRegisteredCheck(
      page,
      corral,
      original,
    );
    const stale = await (await page.request.get(`${tools}/tools`)).json();
    const current = await saveElsewhere('--help');
    await page.route(`${tools}/tools`, (route) => route.fulfill({ json: stale }), { times: 1 });
    await row.click();
    await expect(details.getByRole('alert')).toContainText('The command could not be read.');
    await details.getByRole('button', { name: 'Read again' }).click();
    await expect(details).toContainText('node --help');
    await expect(details).toContainText(current);
    await expect(details).not.toContainText(previous);
    await expect(details.getByRole('alert')).toBeHidden();
    expect(corral.errors).toEqual([]);
  } finally {
    rmSync(original, { recursive: true, force: true });
  }
});

test('malformed checks keep the draft and saved commands until the list is explicitly cleared', async ({
  page,
  corral,
}) => {
  const original = gitRepo();
  try {
    await corral.open('/projects/default?settings=project&settingsProject=default');
    const settings = settingsScreen(page);
    await settings.getByLabel('Path on this computer').fill(original);
    await settings.getByRole('button', { name: 'Link folder', exact: true }).click();
    const checks = settings.getByRole('textbox', { name: 'Checks', exact: true });
    const save = page.getByRole('button', { name: 'Save checks' });
    const path = '/api/v1/projects/default/workspace';
    const writes: unknown[] = [];
    page.on('request', (request) => {
      if (request.method() === 'PATCH' && request.url().endsWith(path))
        writes.push(request.postDataJSON().verifyCommands);
    });
    const saved = () =>
      page.evaluate(async (url) => (await (await fetch(url)).json()).binding.verifyCommands, path);
    const unit = 'Unit = node --help';
    await checks.fill(unit);
    await save.click();
    await expect(checks).toBeEnabled();
    const initial = await saved();
    expect(initial).toMatchObject([{ name: 'Unit', argv: ['node', '--help'] }]);
    const mixed = `${unit}\n\nLint node --version`;
    await checks.fill(mixed);
    await save.click();
    await expect(checks).toBeFocused();
    await expect(checks).toHaveAccessibleDescription(/Line 3: write it as name = command/);
    await expect(checks).toHaveValue(mixed);
    expect(
      await checks.evaluate((field: HTMLTextAreaElement) =>
        field.value.slice(field.selectionStart, field.selectionEnd),
      ),
    ).toBe('Lint node --version');
    expect(await saved()).toEqual(initial);

    await checks.fill('Unit node --help');
    await expect(checks).toHaveAccessibleDescription(/Line 1: write it as name = command/);
    await save.click();
    await expect(checks).toHaveValue('Unit node --help');
    expect(await saved()).toEqual(initial);
    expect(writes).toEqual([initial]);

    await checks.fill('');
    await expect(checks).not.toHaveAttribute('aria-invalid', 'true');
    await save.click();
    await expect(checks).toBeEnabled();
    expect(writes).toEqual([initial, []]);
    await page.reload();
    await expect(checks).toHaveValue('');
    expect(await saved()).toEqual([]);
    expect(corral.errors).toEqual([]);
  } finally {
    rmSync(original, { recursive: true, force: true });
  }
});

test('a session works in its own copy, and its changes are reviewed and checked', async ({
  page,
  corral,
}) => {
  // The whole loop: link, copy, run, review, a second run, approve, apply, revert.
  test.setTimeout(60_000);
  const original = gitRepo();
  try {
    await corral.open('/');
    const folder = await openProjectSettings(page);
    await folder.getByLabel('Path on this computer').fill(original);
    await folder.getByRole('button', { name: 'Link folder' }).click();
    await expect(folder).toContainText('no uncommitted changes');
    await folder
      .getByRole('textbox', { name: /Checks/ })
      .fill("Notes exist = node -e \"require('fs').statSync('notes/main.md')\"");
    await folder.getByRole('button', { name: 'Save checks' }).click();
    await closeSettings(page);

    await newConversation(page);
    await expect(page).toHaveURL(/\/sessions\/session_/);
    const sessionPath = new URL(page.url()).pathname;

    await openPanelTab(page, 'Files');
    // A source-folder file opens read-only as its own 문서 tab.
    await page.getByRole('treeitem', { name: 'README.md', exact: true }).click();
    const content = page.getByRole('region', { name: 'File content', exact: true });
    await expect(content.getByText('hello', { exact: true })).toBeVisible();
    writeFileSync(join(original, 'README.md'), 'updated outside Corral\n');
    await showTree(page);
    await page.getByRole('button', { name: 'Refresh files', exact: true }).click();
    await selectPanelTab(page, /^README\.md, project source folder$/);
    await expect(content.getByText('updated outside Corral', { exact: true })).toBeVisible();
    writeFileSync(join(original, 'README.md'), 'hello\n');
    await makeSessionWorktree(page);
    await closePanel(page);
    await expect(page.getByTestId('pre-run')).toContainText('can change the worktree');

    await requestBox(page).fill('Write the notes');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    // The main agent records notes/main.md after listing the new notes folder.
    const card = page
      .getByTestId('chat-timeline')
      .getByRole('region', { name: 'Assistant reply', exact: true });
    await expect(card).toContainText(/^Assistant·Completed·/, { timeout: 20_000 });
    // The finished run says its result, with the lines it added and removed, in one closed line;
    // opened, it lists the file, which opens this run's review.
    const result = card.getByTestId('run-result-line');
    await expect(result).toContainText(/1 worktree file changed\s*\+[1-9]\d*\s*−0/);
    await expect(result).toHaveAttribute('aria-expanded', 'false');
    await result.click();
    await expect(result).toHaveAttribute('aria-expanded', 'true');
    const changedFile = card.getByTestId('run-result-files').getByRole('button', {
      name: /^notes\/main\.md · Added/,
    });
    await expect(changedFile).toBeVisible();
    const actions = card.getByTestId('run-result');
    await expect(actions.getByRole('button', { name: 'Inspect failure' })).toBeVisible();
    await expect(actions.getByRole('button', { name: 'Trace', exact: true })).toHaveCount(0);

    // The changes and the evidence for them read top to bottom, decided on in one bar.
    await openPanelTab(page, 'Changes');
    const evidence = page.getByTestId('review-evidence');
    await expect(page.getByTestId('review-summary')).toContainText('1 file');
    await expect(evidence.locator('[data-evidence="checks"]')).toBeVisible();
    await expect(page).toHaveURL(new URL(`${sessionPath}?panel=changes`, corral.server.url).href);
    const runId = corral.server.coordinator.listRuns()[0]?.runId;
    if (!runId) throw new Error('The completed run must have an ID');
    await changedFile.click();
    await expect(page).toHaveURL(
      ({ pathname, searchParams }) =>
        pathname === sessionPath &&
        searchParams.get('panel') === 'changes' &&
        searchParams.get('review') === 'true' &&
        searchParams.get('scope') === 'run' &&
        searchParams.get('runId') === runId &&
        searchParams.get('file') === 'notes/main.md',
    );
    const addedLine = page
      .getByTestId('file-diff')
      .locator('[data-line-type="change-addition"]')
      .first();
    await expect(addedLine).toBeVisible();
    await page.getByRole('combobox', { name: 'Compare', exact: true }).click();
    await page.getByRole('option', { name: 'Whole conversation', exact: true }).click();
    await expect(page).toHaveURL((url) => url.searchParams.get('scope') === 'session');
    const file = await openReviewFile(page, /notes\/main\.md/);
    await expect(file.locator('[data-review-file]')).toContainText('Added');
    await expect(file.locator('[data-review-file]')).toContainText('Corral');
    await expect(addedLine).toBeVisible();
    await openChangesView(page, 'Check records');
    const started = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname.endsWith('/verifications'),
    );
    await page.getByRole('button', { name: 'Run Notes exist' }).click();
    // A person's check runs its dynamic inline command as it is, without asking (repo-config.md).
    expect((await started).status()).toBe(202);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    // A completed run shows its verdict alone.
    await expect(
      page.getByTestId('check-result').first().getByText('Pass', { exact: true }),
    ).toBeVisible({
      timeout: 20_000,
    });
    await expect(
      page.getByTestId('check-result').first().getByText('Completed', { exact: true }),
    ).toHaveCount(0);

    // The linked folder itself was never written by the run.
    expect(existsSync(join(original, 'notes'))).toBe(false);
    await openChangesView(page, 'Changes');
    await expect(addedLine).toBeVisible();

    // a comment on a line goes out as a request for changes, as a new run.
    const decisionArea = page.getByTestId('review-decision');
    await file.getByRole('button', { name: 'Add comment', exact: true }).click();
    const draft = page.getByRole('textbox', { name: 'Comment on line 1' });
    await draft.fill('Start with a title.');

    // In the panel beside the conversation the review is narrower than its three columns: the
    // file opens under its own row and the comment is written above the bar.
    const diff = file.getByTestId('file-diff');
    await expect
      .poll(async () => (await diff.boundingBox())?.width ?? 0)
      .toBeGreaterThanOrEqual(400);
    await expect(decisionArea).toBeVisible();
    // At 390 there is no room beside the conversation: the panel withdraws, and its toggle shows
    // the review again as a drawer, which is beside the conversation again at 1280.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(panelToggle(page)).toHaveAttribute('aria-pressed', 'false');
    await panelToggle(page).click();
    await expect
      .poll(() =>
        page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        ),
      )
      .toBe(0);
    await expect(diff).toBeVisible();
    await expect(draft).toHaveValue('Start with a title.');
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(draft).toHaveValue('Start with a title.');
    await decisionArea
      .locator('form')
      .getByRole('button', { name: 'Add comment', exact: true })
      .click();
    await expect(page.getByTestId('inline-comment')).toContainText('Start with a title.');
    await decisionArea.getByRole('button', { name: 'Request changes (1)', exact: true }).click();
    await expect(page.getByTestId('review-request')).toContainText('Start with a title.');
    await decisionArea.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.getByTestId('decision')).toContainText('Changes requested');

    // One action is the approval and the apply to the folder; its receipt reverts it.
    await page.reload();
    const applying = page.getByTestId('run-apply');
    await page.getByTestId('review-decision').getByTestId('apply-original').click();
    const receipt = applying.getByTestId('apply-receipt').first();
    await expect(receipt).toContainText(/Applied \d+ files? to the source folder\./);
    await expect(page.getByTestId('decision')).toContainText('Approved');
    expect(existsSync(join(original, 'notes', 'main.md'))).toBe(true);
    await receipt.getByRole('button', { name: 'Revert', exact: true }).click();
    await expect(receipt).toContainText('The apply was reverted.');
    expect(existsSync(join(original, 'notes', 'main.md'))).toBe(false);
    await decisionArea.getByRole('button', { name: 'More ways to apply' }).click();
    await page.getByRole('menuitem', { name: 'Apply or revert a part' }).click();
    const parts = page.getByRole('region', { name: 'Apply or revert a part', exact: true });
    await parts
      .getByRole('checkbox', { name: /^Lines? \d/ })
      .first()
      .check();
    await parts.getByRole('button', { name: 'Preview applying to the folder' }).click();
    await expect(parts).toContainText('Target: source folder');
    await parts.getByRole('button', { name: 'Approve and apply to the folder' }).click();
    await expect.poll(() => existsSync(join(original, 'notes', 'main.md'))).toBe(true);
    await openChangesView(page, 'Checkpoints');
    await expect(page).toHaveURL(new URL(`${sessionPath}?panel=changes`, corral.server.url).href);
    const checkpoints = page.getByRole('region', { name: 'File checkpoints', exact: true });
    await checkpoints.getByRole('button', { name: 'Refresh checkpoints', exact: true }).click();
    const originalBackup = checkpoints
      .getByTestId('checkpoint-row')
      .filter({ hasText: 'Before checkpoint restore' })
      .filter({ hasText: 'Source folder' })
      .first();
    await originalBackup.getByRole('button', { name: 'Preview restore' }).click();
    const originalPreview = checkpoints.getByRole('region', { name: 'Preview restore' });
    await expect(originalPreview).toContainText('Source folder');
    await originalPreview.getByRole('button', { name: 'Restore source folder' }).click();
    await expect.poll(() => existsSync(join(original, 'notes', 'main.md'))).toBe(false);

    await checkpoints.getByLabel('Checkpoint name').fill('After review');
    await checkpoints.getByRole('button', { name: 'Save checkpoint', exact: true }).click();
    await expect(
      checkpoints.getByTestId('checkpoint-row').filter({ hasText: 'After review' }),
    ).toContainText('Ready');
    const baseline = checkpoints
      .getByTestId('checkpoint-row')
      .filter({ hasText: 'Before Run' })
      .last();
    await baseline.getByRole('button', { name: 'Preview restore' }).click();
    const preview = checkpoints.getByRole('region', { name: 'Preview restore' });
    await expect(preview).toContainText('notes/main.md');
    await preview.getByRole('button', { name: 'Restore worktree' }).click();
    await expect(
      checkpoints.getByTestId('checkpoint-restore').filter({ hasText: 'Worktree' }).first(),
    ).toContainText('Restore: Applied');
    await expect(
      checkpoints
        .getByTestId('checkpoint-row')
        .filter({ hasText: 'Before checkpoint restore' })
        .filter({ hasText: 'Worktree' }),
    ).toBeVisible();
    expect(corral.errors).toEqual([]);
  } finally {
    rmSync(original, { recursive: true, force: true });
  }
});

async function notesReview(page: Page, corral: Harness, original: string) {
  const url = corral.server.url;
  const { csrfToken } = await (await page.request.get(`${url}/api/v1/session`)).json();
  const send = async (path: string, data: object, method = 'POST') => {
    const response = await page.request.fetch(`${url}/api/v1${path}`, {
      method,
      headers: { origin: url, 'x-corral-csrf': csrfToken },
      data,
    });
    expect(response.ok(), path).toBe(true);
    return response.json();
  };
  const { binding } = await send('/projects/default/workspace', { path: original }, 'PUT');
  const { session } = await send('/sessions', {
    projectId: 'default',
    title: 'Notes',
    criteria: ['Include a heading'],
  });
  const { sessionId } = session;
  const path = `/sessions/${sessionId}`;
  await send(`${path}/worktree`, {});
  const copy = join(`${corral.workspace}-worktrees`, binding.bindingId, sessionId);
  mkdirSync(join(copy, 'notes'));
  const write = async (commandId: string) => {
    const { runId } = await send('/runs', {
      schemaVersion: '0.1',
      commandId,
      sessionId,
      brief: 'Write the notes',
      choice: { modelProfile: 'model-a' },
      mode: 'mock',
    });
    await expect
      .poll(() => corral.server.coordinator.getSnapshot(runId).projection.status)
      .toBe('succeeded');
    return runId;
  };
  const changeCriteria = async () => {
    const { revision } = await (await page.request.get(`${url}/api/v1${path}`)).json();
    await send(path, { expectedRevision: revision, criteria: ['Include a summary'] }, 'PATCH');
  };
  return { url, path, copy, write, changeCriteria };
}

test('a missing preview in Brief opens the preview services row and keeps the draft', async ({
  page,
  corral,
}) => {
  const original = gitRepo({
    'index.html': '<button>Pay</button>\n',
    'package.json': JSON.stringify({ packageManager: 'npm@10.0.0', scripts: { dev: 'vite' } }),
  });
  try {
    await corral.open('/');
    const { url, path, copy } = await notesReview(page, corral, original);
    writeFileSync(join(copy, 'index.html'), '<button>Review order</button>\n');
    await page.goto(url + path);
    const composer = requestBox(page);
    const draft = 'Keep my checkout notes.';
    await composer.fill(draft);
    await page.locator('[data-session-brief]').click();
    const evidence = page.getByTestId('review-evidence');
    await expect(evidence).toContainText('Text in source');
    await evidence.locator('[data-evidence="setup"] summary').click();
    await evidence.getByRole('button', { name: 'Capture screens' }).click();
    const dialog = page.getByRole('dialog', { name: 'Capture before and after' });
    await expect(dialog).toContainText('No supported preview found');
    await expect(dialog.getByRole('button', { name: 'Run and capture' })).toHaveCount(0);
    await dialog.getByRole('link', { name: 'Open project settings' }).click();
    const services = settingsScreen(page).locator('[data-settings-row="preview-services"]');
    await expect(services).toBeFocused();
    await expect(services).toBeInViewport({ ratio: 0.95 });
    await closeSettings(page);
    await expect(composer).toHaveValue(draft);
    await expect(evidence).toBeVisible();
  } finally {
    rmSync(original, { recursive: true, force: true });
  }
});

test('opening code from a recent run keeps its Brief and the way back to all changes', async ({
  page,
  corral,
}) => {
  const original = gitRepo();
  try {
    await corral.open('/');
    const { url, path, copy, write } = await notesReview(page, corral, original);
    const firstId = await write('brief_history_first');
    const notes = join(copy, 'notes/main.md');
    const first = readFileSync(notes, 'utf8');
    await write('brief_history_second');
    const second = readFileSync(notes, 'utf8');
    const recorded = first.split('\n').find((line) => line && !second.includes(line));
    if (!recorded) throw new Error('Expected the second run to change the notes');

    await page.goto(url + path);
    await page.locator('[data-session-brief]').click();
    const choices = page.getByTestId('brief-runs');
    await choices.locator('summary').click();
    await choices.locator(`[data-brief-run="${firstId}"]`).press('Enter');
    const evidence = page.getByTestId('review-evidence');
    const heading = evidence.getByRole('heading', { name: 'Evidence from Run #1', exact: true });
    await expect.soft(heading).toBeFocused();
    const comparison = evidence.getByTestId('brief-comparison');
    await expect(comparison).toContainText(recorded);
    await comparison.getByRole('link', { name: 'View code' }).click();
    await expect(page.locator('[data-review-file="notes/main.md"]').first()).toBeFocused();
    await expect(page.getByTestId('file-diff')).toContainText(recorded);
    await expect(heading).toBeVisible();
    await page.reload();
    await expect(comparison).toContainText(recorded);
    await page.getByRole('button', { name: 'View all changes', exact: true }).click();
    await expect(choices).toBeVisible();
    await expect(heading).toHaveCount(0);
    await page.getByRole('button', { name: 'Compare Run #2 only' }).click();
    await expect(page).toHaveURL(({ searchParams }) => searchParams.get('scope') === 'run');
    await expect.soft(page.getByTestId('file-diff')).toBeVisible();
    await expect
      .soft(evidence.getByRole('heading', { name: 'Evidence from Run #2' }))
      .toHaveCount(0);
    await page.goBack();
    await expect(choices).toBeVisible();
    await page.goBack();
    await expect(comparison).toContainText(recorded);
    await comparison.getByRole('link', { name: 'Run history' }).click();
    await expect(page).toHaveURL(({ searchParams }) => searchParams.get('panel') === 'run');
    await selectPanelTab(page, 'Changes');
    await expect(heading).toBeVisible();
    await expect(comparison).toContainText(recorded);
    const returnToChanges = panelContent(page, 'Changes').getByRole('button', {
      name: 'Changes',
      exact: true,
    });
    await openChangesView(page, 'Check records');
    await returnToChanges.click();
    await expect(heading).toBeVisible();
    await expect(comparison).toContainText(recorded);
    await page.getByRole('button', { name: 'View all changes', exact: true }).click();
    await expect(choices).toBeVisible();
    await openChangesView(page, 'Git');
    await returnToChanges.click();
    await expect(choices).toBeVisible();
    await expect(heading).toHaveCount(0);
    expect(corral.errors).toEqual([]);
  } finally {
    rmSync(original, { recursive: true, force: true });
  }
});

test('a narrow completion notification opens the recorded Brief even after another run', async ({
  page,
  corral,
}) => {
  const original = gitRepo();
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    const listening = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        url.pathname.endsWith('/notifications/run-completions') && url.searchParams.has('after')
      );
    });
    await corral.open('/');
    const { path, copy, write, changeCriteria } = await notesReview(page, corral, original);
    await listening;
    const firstId = await write('notify_first');
    const readNotes = () => readFileSync(join(copy, 'notes/main.md'), 'utf8');
    const firstNotes = readNotes();
    const notification = page.getByRole('button', { name: /Notes.*View Brief/ });
    await notification.focus();
    await changeCriteria();
    await write('notify_second');
    const nextNotes = readNotes();
    const recordedLine = firstNotes.split('\n').find((line) => line && !nextNotes.includes(line));
    if (!recordedLine) throw new Error('Expected the second run to change the notes');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(
      ({ pathname, searchParams }) =>
        pathname === path &&
        searchParams.get('panel') === 'changes' &&
        searchParams.get('review') === 'true' &&
        searchParams.get('scope') === 'run' &&
        searchParams.get('runId') === firstId,
    );
    const evidence = page.getByTestId('review-evidence');
    const heading = evidence.getByRole('heading', { name: 'Evidence from Run #1', exact: true });
    await expect(heading).toBeFocused();
    await expect(heading).toBeInViewport();
    await evidence.getByRole('button', { name: /Criteria from Run #1/ }).click();
    const criterion = evidence
      .getByRole('region', { name: 'Criteria', exact: true })
      .getByRole('listitem');
    await expect(criterion.getByText('Include a heading', { exact: true })).toBeVisible();
    await expect(evidence).not.toContainText('Include a summary');
    const comparison = evidence.getByTestId('brief-comparison');
    await expect(comparison).toContainText(recordedLine);
    await comparison.getByRole('link', { name: 'View code' }).click();
    await expect(page).toHaveURL(
      ({ searchParams }) =>
        searchParams.get('runId') === firstId && searchParams.get('file') === 'notes/main.md',
    );
    await expect(heading).toBeVisible();
    const row = page.locator('[data-review-file="notes/main.md"]').first();
    await expect(row).toBeFocused();
    await expect(row).toHaveAttribute('aria-expanded', 'true');
    const diff = page.getByTestId('file-diff');
    await expect(diff).toContainText(recordedLine);
    await expect(diff).toBeInViewport({ ratio: 0.99 });
    expect(corral.errors).toEqual([]);
  } finally {
    rmSync(original, { recursive: true, force: true });
  }
});

test('reviewing an older answer keeps its files and criteria apart from the current ones', async ({
  page,
  corral,
}) => {
  const original = gitRepo();
  try {
    await corral.open('/');
    const { url, path, copy, write, changeCriteria } = await notesReview(page, corral, original);
    const firstId = await write('review_first');
    const notes = join(copy, 'notes/main.md');
    const saved = readFileSync(notes);
    await changeCriteria();
    const secondId = await write('review_second');
    expect(readFileSync(notes)).not.toEqual(saved);
    await page.goto(url + path);
    const first = page.getByTestId('chat-timeline').getByTestId('run-result').first();
    const review = first.getByRole('button', { name: 'Review changes', exact: true });
    await review.press('Enter');
    await expect(page).toHaveURL(
      ({ searchParams }) =>
        searchParams.get('scope') === 'run' &&
        searchParams.get('runId') === firstId &&
        searchParams.get('file') === 'notes/main.md',
    );
    const notice = page
      .getByRole('status')
      .filter({ hasText: 'Worktree files have changed since.' });
    await expect(notice).toBeVisible();
    await expect(page.getByTestId('file-diff')).toBeVisible();
    await expect(page.getByTestId('review-actions').getByTestId('apply-original')).toHaveCount(0);
    await page.goBack();
    await expect(review).toBeFocused();
    rmSync(notes);
    const other = join(copy, 'cart.ts');
    writeFileSync(other, 'export const count = 2;\n');
    await review.click();
    await expect(notice).toBeVisible();
    await page.getByRole('button', { name: 'View all changes', exact: true }).click();
    await expect(page).toHaveURL(({ searchParams }) => searchParams.get('scope') === 'session');
    await expect(notice).toHaveCount(0);
    const list = page.getByRole('navigation', { name: 'Review changes', exact: true });
    await expect(list.locator('[data-review-file="cart.ts"]')).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    await expect(list.locator('[data-review-file="notes/main.md"]')).toHaveCount(0);
    await closePanel(page);
    await first.getByTestId('run-result-line').click();
    await first.getByRole('button', { name: /Include a heading/ }).click();
    await expect(page).toHaveURL(
      ({ searchParams }) =>
        searchParams.get('scope') === 'run' && searchParams.get('runId') === firstId,
    );
    await expect(list.locator('[data-review-file="notes/main.md"]')).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    await expect(list.locator('[data-review-file="cart.ts"]')).toHaveCount(0);
    const evidence = page.getByTestId('review-evidence');
    await expect(evidence.getByRole('button', { name: /Criteria from Run #1/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    await expect(evidence.locator('[aria-current="true"]:visible')).toContainText(
      'Include a heading',
    );
    await expect(evidence).not.toContainText('Include a summary');
    await closePanel(page);
    const planUrl = `${url}/api/v1${path}/integration-plan?runId=${secondId}`;
    const stale = await page.request.get(planUrl);
    expect(stale.ok()).toBe(true);
    await page.route(planUrl, (route) => route.fulfill({ response: stale }));
    rmSync(other);
    writeFileSync(notes, saved);
    await review.click();
    await expect(page).toHaveURL(({ searchParams }) => searchParams.get('scope') === 'session');
    const apply = page.getByTestId('review-actions').getByTestId('apply-original');
    await expect(apply).toBeVisible();
    await expect(evidence.getByRole('button', { name: /Criteria from Run #1/ })).toHaveCount(0);
    const decision = page.getByTestId('review-decision');
    await expect(decision.getByTestId('apply-plan-changed')).toContainText(
      'The displayed changes and the apply plan don’t match',
    );
    await expect(apply).toBeDisabled();
    await page.unroute(planUrl);
    await decision.getByRole('button', { name: 'Check again', exact: true }).press('Enter');
    await expect(decision.getByTestId('apply-plan-changed')).toHaveCount(0);
    await expect(apply).toBeEnabled();
    await expect(apply).toBeFocused();
    expect(existsSync(join(original, 'notes/main.md'))).toBe(false);
    expect(existsSync(join(original, 'cart.ts'))).toBe(false);
    expect(corral.errors).toEqual([]);
  } finally {
    rmSync(original, { recursive: true, force: true });
  }
});

test.describe('single conversation results', () => {
  test.use({ live: true, codexLogin: true, hasTouch: true });
  test('Trace and Brief keep the unsent request in the original conversation', async ({
    page,
    corral,
  }) => {
    const original = gitRepo();
    try {
      // The file changes while the run goes on: its result is what has the changes.
      let write = () => {};
      const written = new Promise<void>((resolve) => {
        write = resolve;
      });
      corral.fake?.setResponses(
        Array.from({ length: 4 }, () => async () => {
          await written;
          return fauxAssistantMessage('No changes required.');
        }),
      );
      await corral.open('/');
      const { sessionId, bindingId } = await page.evaluate(async (path) => {
        const { csrfToken } = await (await fetch('/api/v1/session')).json();
        const send = async (route: string, body: unknown, method = 'POST') => {
          const response = await fetch('/api/v1' + route, {
            method,
            headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
            body: JSON.stringify(body),
          });
          if (!response.ok) throw new Error(`fixture ${route}: ${response.status}`);
          return response.json();
        };
        const { binding } = await send('/projects/default/workspace', { path }, 'PUT');
        const { session } = await send('/sessions', { projectId: 'default', title: 'Review' });
        await send(`/sessions/${session.sessionId}/worktree`, {});
        await send('/runs', {
          schemaVersion: '0.1',
          commandId: 'result_trace',
          sessionId: session.sessionId,
          brief: 'Review the notes.',
          choice: { modelProfile: 'model-a' },
          mode: 'live',
        });
        return { sessionId: session.sessionId, bindingId: binding.bindingId };
      }, original);
      writeFileSync(
        join(`${corral.workspace}-worktrees`, bindingId, sessionId, 'README.md'),
        'Review these notes.\n',
      );
      write();
      await page.goto(`${corral.server.url}/sessions/${sessionId}`);
      const result = page.getByTestId('chat-timeline').getByTestId('run-result');
      const brief = result.getByRole('button', {
        name: 'Brief, Run #1',
        exact: true,
      });
      await expect(result.getByTestId('run-result-line')).toHaveAttribute('aria-expanded', 'false');
      await expect(brief).toBeVisible();
      await expect(brief.locator('xpath=ancestor::button')).toHaveCount(0);
      await result.getByTestId('run-result-line').click();
      await expect(brief).toBeVisible();
      expect(corral.fake?.seen.hostRequests).toHaveLength(0);
      const composer = requestBox(page);
      const draft = 'Keep this draft while inspecting the result.';
      await composer.fill(draft);
      const trace = result.getByRole('button', { name: 'Trace', exact: true });
      await expect(trace).toBeVisible();
      await trace.press('Enter');
      await expect(page.getByTestId('trace-context')).toBeVisible();
      await page.getByRole('banner').getByRole('button', { name: 'Trace', exact: true }).click();
      await expect(composer).toHaveValue(draft);
      await page.setViewportSize({ width: 720, height: 800 });
      await brief.press('Enter');
      await expect(page.getByTestId('review-evidence')).toBeVisible();
      await expect(
        page.getByTestId('review-evidence').getByRole('heading', { name: 'Brief', exact: true }),
      ).toBeFocused();
      const settings = page.locator('[data-evidence="setup"]');
      const toggle = settings.locator('summary');
      await expect(toggle).toHaveText('Comparison and review settings');
      await expect(settings).not.toHaveAttribute('open');
      await toggle.press('Enter');
      await expect(settings).toHaveAttribute('open');
      await expect(toggle).toBeFocused();
      await expect(page.getByRole('button', { name: 'Generate review guide' })).toBeEnabled();
      expect(corral.fake?.seen.hostRequests).toHaveLength(0);
      await expect(page.getByRole('link', { name: 'Back to comparison' })).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('review-evidence')).toBeHidden();
      await expect(composer).toHaveValue(draft);
      await expect(brief).toBeFocused();
      await page.keyboard.press('ControlOrMeta+k');
      const palette = page.getByRole('dialog', { name: 'Command palette' });
      await palette.getByRole('combobox').fill('Open Brief');
      await expect(palette.getByRole('option').first()).toContainText('Open Brief');
      await page.keyboard.press('Enter');
      const heading = page
        .getByTestId('review-evidence')
        .getByRole('heading', { name: 'Brief', exact: true });
      await expect(heading).toBeFocused();
      await page.setViewportSize({ width: 390, height: 806 });
      await page.addStyleTag({ content: 'html { font-size: 200% !important }' });
      const reader = page.getByRole('link', { name: 'Open reading view' });
      await reader.scrollIntoViewIfNeeded();
      await expect(reader).toBeInViewport({ ratio: 1 });
      await expect(heading).toBeFocused();
      await expect(page.getByTestId('review-summary')).toBeVisible();
      const overflow = await page
        .getByTestId('review-summary')
        .evaluate((node) => node.scrollWidth - node.clientWidth);
      expect(overflow).toBeLessThanOrEqual(1);
      await page.keyboard.press('Escape');
      await expect(composer).toHaveValue(draft);
    } finally {
      rmSync(original, { recursive: true, force: true });
    }
  });
});

test('the composer can include uncommitted changes and keeps the request on an unsafe checkout', async ({
  page,
  corral,
}) => {
  const original = gitRepo();
  const git = (...args: string[]) => execFileSync('git', args, { cwd: original, encoding: 'utf8' });
  try {
    writeFileSync(join(original, 'README.md'), 'staged\n');
    git('add', 'README.md');
    writeFileSync(join(original, 'README.md'), 'work in progress\n');
    writeFileSync(join(original, 'new.txt'), 'unstaged\n');
    git('add', '-N', 'new.txt');
    await corral.open('/projects/default');
    const folder = await openProjectSettings(page);
    await folder.getByLabel('Path on this computer').fill(original);
    await folder.getByRole('button', { name: 'Link folder' }).click();
    await expect(folder.getByRole('button', { name: 'Save checks' })).toBeVisible();
    await closeSettings(page);
    await newConversation(page);
    const picker = page.getByRole('combobox', { name: 'Base branch', exact: true });
    await expect(picker).toContainText('Source HEAD');
    await picker.click();
    await page
      .getByRole('option', { name: 'Source HEAD + uncommitted changes', exact: true })
      .click();
    const text = 'Check the draft';
    const denied = page.waitForResponse(
      (response) => response.request().method() === 'POST' && response.url().endsWith('/worktree'),
    );
    await requestBox(page).fill(text);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    const refusal = await denied;
    expect(refusal.status()).toBe(403);
    expect(await refusal.json()).toMatchObject({
      error: { code: 'CAPABILITY_DENIED', reason: 'intent_to_add' },
    });
    await expect(page.getByText(/git add -N/)).toBeVisible();
    await expect(requestBox(page)).toHaveValue(text);
    await expect(picker).toContainText('uncommitted changes');
    expect(corral.server.coordinator.listRuns()).toHaveLength(0);
    git('add', 'new.txt');
    const made = page.waitForResponse(
      (response) => response.request().method() === 'POST' && response.url().endsWith('/worktree'),
    );
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    expect((await made).status()).toBe(201);
    const path = git('worktree', 'list', '--porcelain')
      .split('\n')
      .filter((line) => line.startsWith('worktree '))[1]!
      .slice(9);
    expect(readFileSync(join(path, 'README.md'), 'utf8')).toBe('work in progress\n');
    expect(execFileSync('git', ['show', ':README.md'], { cwd: path, encoding: 'utf8' })).toBe(
      'staged\n',
    );
    expect(readFileSync(join(original, 'README.md'), 'utf8')).toBe('work in progress\n');
    await expect.poll(() => corral.server.coordinator.listRuns().length).toBe(1);
    expect(corral.errors).toEqual([
      'Failed to load resource: the server responded with a status of 403 (Forbidden)',
    ]);
  } finally {
    rmSync(original, { recursive: true, force: true });
  }
});
