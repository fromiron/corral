import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  closePanel,
  closeSettings,
  newConversation,
  openConversationDetails,
  openFolderSettings,
  openLibraryTeams,
  openPanelTab,
  openProject,
  panelToggle,
  requestBox,
  selectPanelTab,
  showReviewFiles,
  showTree,
} from '../workbench.ts';
import { expect, test } from './harness.ts';

// Work folder → working copy → a run that writes through the broker → review and a check
//. The team comes from a definition file that gives its role file tools.

function gitRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'corral-e2e-repo-'));
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@e', ...args], { cwd: dir });
  git('init', '-q');
  writeFileSync(join(dir, 'README.md'), 'hello\n');
  git('add', '.');
  git('commit', '-q', '-m', 'first');
  return dir;
}

function writerWithFiles(dir: string) {
  const path = join(dir, 'writer-files.corral.json');
  writeFileSync(
    path,
    JSON.stringify({
      schemaVersion: '0.1',
      id: 'writer_files',
      name: 'Writer with files',
      entryNodeId: 'writer',
      input: { brief: 'Write notes.', criteria: ['Be brief.'] },
      roles: [
        {
          id: 'writer_role',
          name: 'Writer',
          prompt: 'Write the notes file.',
          modelProfile: 'model-a',
          allowedWorkTools: ['write_artifact', 'list_files', 'read_file', 'write_file'],
          allowedCollaborationTools: ['submit_result'],
          outputContract: 'text',
        },
      ],
      nodes: [
        {
          id: 'writer',
          type: 'agent',
          label: 'Writer',
          roleId: 'writer_role',
          invocation: 'scheduled',
          inputBindings: [{ kind: 'run_input', name: 'brief' }],
          outputName: 'notes',
        },
        {
          id: 'output',
          type: 'output',
          label: 'Output',
          inputBindings: [{ kind: 'task_output', name: 'final', sourceNodeId: 'writer' }],
          requireApproval: false,
        },
      ],
      controlEdges: [
        { id: 'e1', source: 'writer', sourcePort: 'out', target: 'output', targetPort: 'in' },
      ],
      capabilityLinks: [],
      limits: {
        maxDelegationDepth: 2,
        maxModelConcurrency: 3,
        maxSpawns: 12,
        maxQuestions: 6,
        questionTimeoutMs: 120000,
      },
    }),
  );
  return path;
}

test('a session works in its own copy, and its changes are reviewed and checked', async ({
  page,
  corral,
}) => {
  // The whole loop: link, copy, run, review, a second run, approve, apply, revert.
  test.setTimeout(60_000);
  const original = gitRepo();
  const scratch = mkdtempSync(join(tmpdir(), 'corral-e2e-def-'));
  try {
    await corral.open('/');
    const folder = await openFolderSettings(page);
    await folder.getByLabel('Path on this computer').fill(original);
    await folder.getByRole('button', { name: 'Link folder' }).click();
    await expect(folder).toContainText('no uncommitted changes');
    await folder
      .getByRole('textbox', { name: /Checks/ })
      .fill("Notes exist = node -e \"require('fs').statSync('notes/team_writer_role.md')\"");
    await folder.getByRole('button', { name: 'Save checks' }).click();
    await closeSettings(page);

    await openLibraryTeams(page);
    await page.locator('input[type=file]').setInputFiles([writerWithFiles(scratch)]);
    await expect(page).toHaveURL(/\/edit$/);
    await openProject(page);
    const details = await openConversationDetails(page);
    await details.getByLabel('Purpose').fill('Keep notes in the repository');
    // this journey runs the imported team; the session's lead calls its writer, whose
    // node is team_writer_role.
    await details.getByRole('combobox', { name: 'Crew', exact: true }).click();
    await page.getByRole('option', { name: 'Writer with files', exact: true }).click();
    await details.getByRole('button', { name: 'Start chat' }).click();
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
    await openPanelTab(page, 'Changes');

    const copy = page.getByRole('region', { name: 'Worktree' });
    await copy.getByRole('button', { name: /Make a worktree from/ }).click();
    await expect(copy.getByRole('link', { name: 'Review changes' })).toBeVisible();
    await closePanel(page);
    await expect(page.getByTestId('pre-run')).toContainText('can change the worktree');

    await requestBox(page).fill('Write the notes');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    // The turn's run card begins with its head line, role · state · elapsed (composer-flow.md
    // "튐 없는 본문" 3). Not an exact text match: the card's process rows (Writer · Completed)
    // carry the same word, so it finds more than one. The scripted lead sends two writer tasks to
    // the same file, so the second one's write is refused until it reads the file: the run still
    // completes, with failed tool steps.
    const card = page
      .getByTestId('chat-timeline')
      .getByRole('region', { name: 'Run #1', exact: true });
    await expect(card).toContainText(/^Assistant·Completed·/, { timeout: 20_000 });
    // The finished run says its result in one closed line; opened, it lists the file, which
    // opens this run's review.
    const result = card.getByTestId('run-result-line');
    const totals = card.getByTestId('run-result').getByText(/^\+[1-9]\d* −0$/);
    await expect(result).toContainText('1 file changed');
    await expect(totals).toBeHidden();
    await expect(result).toHaveAttribute('aria-expanded', 'false');
    await result.click();
    await expect(result).toHaveAttribute('aria-expanded', 'true');
    await expect(totals).toBeVisible();
    const changedFile = card.getByTestId('run-result-files').getByRole('button', {
      name: /^notes\/team_writer_role\.md · Added/,
    });
    await expect(changedFile).toBeVisible();
    const actions = card.getByTestId('run-result');
    await expect(actions.getByRole('button', { name: 'Inspect failure' })).toBeVisible();
    await expect(actions.getByRole('button', { name: 'Trace', exact: true })).toHaveCount(0);

    // With a worktree the Changes view opens on the Brief (workbench.md: "변경 화면은 대화에
    // Worktree가 있으면 브리프 보기로"), and the review is one tab away.
    await openPanelTab(page, 'Changes');
    const views = page.getByRole('tablist', { name: 'Changes views', exact: true });
    await expect(views.getByRole('tab', { name: 'Brief', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(page.getByTestId('proof-brief')).toBeVisible();
    await expect(page).toHaveURL(new URL(`${sessionPath}?panel=changes`, corral.server.url).href);
    const runId = corral.server.coordinator.listRuns()[0]?.runId;
    if (!runId) throw new Error('The completed run must have an ID');
    await changedFile.click();
    await expect(views.getByRole('tab', { name: 'Review', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(page).toHaveURL(
      ({ pathname, searchParams }) =>
        pathname === sessionPath &&
        searchParams.get('panel') === 'changes' &&
        searchParams.get('review') === 'true' &&
        searchParams.get('scope') === 'run' &&
        searchParams.get('runId') === runId &&
        searchParams.get('file') === 'notes/team_writer_role.md',
    );
    const addedLine = page
      .getByTestId('file-diff')
      .locator('[data-line-type="change-addition"]')
      .first();
    await expect(addedLine).toBeVisible();
    await page.getByRole('combobox', { name: 'Compare', exact: true }).click();
    await page.getByRole('option', { name: 'Whole conversation', exact: true }).click();
    await expect(page).toHaveURL((url) => url.searchParams.get('scope') === 'session');
    const file = (await showReviewFiles(page)).getByRole('button', {
      name: /notes\/team_writer_role\.md/,
    });
    await expect(file).toContainText('Added');
    await expect(file).toContainText('Corral');
    await file.click();
    await expect(addedLine).toBeVisible();
    // Checks are a Changes view of their own beside the review (workbench.md: "보조 보기로
    // Git·체크포인트·**검사**를 둔다").
    await views.getByRole('tab', { name: 'Checks', exact: true }).click();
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
    await views.getByRole('tab', { name: 'Review', exact: true }).click();
    await expect(addedLine).toBeVisible();

    // a comment on a line goes out as a request for changes, as a new run.
    const decisionArea = page.getByRole('complementary', {
      name: 'Comments and decision',
      exact: true,
    });
    await decisionArea.getByRole('button', { name: 'Add comment', exact: true }).click();
    const draft = page.getByRole('textbox', { name: 'Comment on line 1' });
    await draft.fill('Start with a title.');

    // In the panel beside the conversation the review is narrower than its three columns, so it
    // puts the diff first: the file list folds into its head while a file is read and the
    // decision area follows, keeping the draft (workbench.md: "중앙 diff를 우선하고
    // 파일·검사·의견을 재배치하되 초안을 유지한다").
    const diff = page.getByRole('region', { name: 'notes/team_writer_role.md', exact: true });
    await expect
      .poll(async () => (await diff.boundingBox())?.width ?? 0)
      .toBeGreaterThanOrEqual(400);
    const fileList = page
      .getByRole('navigation', { name: 'Review changes', exact: true })
      .getByRole('button', { name: '1 file', exact: true });
    await expect(fileList).toBeVisible();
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
    await expect(fileList).toBeVisible();
    await expect(diff).toBeVisible();
    await expect(draft).toHaveValue('Start with a title.');
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(draft).toHaveValue('Start with a title.');
    await decisionArea
      .locator('form')
      .getByRole('button', { name: 'Add comment', exact: true })
      .click();
    await expect(page.getByTestId('inline-comment')).toContainText('Start with a title.');
    await page.getByRole('button', { name: 'Send for changes' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Sent.' })).toBeVisible();

    // One action is the approval and the apply to the folder; its receipt reverts it.
    await page.reload();
    const applying = page.getByTestId('run-apply');
    await applying.getByTestId('apply-original').click();
    const receipt = applying.getByTestId('apply-receipt').first();
    await expect(receipt).toContainText(/Applied \d+ files? to the source folder\./);
    await expect(page.getByTestId('decision')).toContainText('Approved');
    expect(existsSync(join(original, 'notes', 'team_writer_role.md'))).toBe(true);
    await receipt.getByRole('button', { name: 'Revert', exact: true }).click();
    await expect(receipt).toContainText('The apply was reverted.');
    expect(existsSync(join(original, 'notes', 'team_writer_role.md'))).toBe(false);
    const parts = page.getByRole('region', { name: 'Apply or revert a part', exact: true });
    await parts.getByRole('button', { name: 'Apply or revert a part' }).click();
    await parts
      .getByRole('checkbox', { name: /^Lines? \d/ })
      .first()
      .check();
    await parts.getByRole('button', { name: 'Preview applying to the folder' }).click();
    await expect(parts).toContainText('Target: source folder');
    await parts.getByRole('button', { name: 'Approve and apply to the folder' }).click();
    await expect.poll(() => existsSync(join(original, 'notes', 'team_writer_role.md'))).toBe(true);
    // Checkpoints are the Changes view beside the review (workbench.md: "보조 보기로
    // Git·체크포인트·**검사**를 둔다").
    await views.getByRole('tab', { name: 'Checkpoints', exact: true }).click();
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
    await expect.poll(() => existsSync(join(original, 'notes', 'team_writer_role.md'))).toBe(false);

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
    await expect(preview).toContainText('notes/team_writer_role.md');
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
    rmSync(scratch, { recursive: true, force: true });
  }
});

test.describe('single conversation results', () => {
  test.use({ live: true, codexLogin: true });
  test('Trace and Brief keep the unsent request in the original conversation', async ({
    page,
    corral,
  }) => {
    const original = gitRepo();
    try {
      corral.fake?.replyText('No changes required.');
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
        await send('/runs/auto', {
          schemaVersion: '0.1',
          commandId: 'result_trace',
          sessionId: session.sessionId,
          brief: 'Review the notes.',
          choice: { modelProfile: 'model-a' },
          team: 'none',
          mode: 'live',
        });
        return { sessionId: session.sessionId, bindingId: binding.bindingId };
      }, original);
      writeFileSync(
        join(`${corral.workspace}-worktrees`, bindingId, sessionId, 'README.md'),
        'Review these notes.\n',
      );
      await page.goto(`${corral.server.url}/sessions/${sessionId}`);
      const result = page.getByTestId('chat-timeline').getByTestId('run-result');
      const brief = result.getByRole('button', {
        name: 'AI review guide · All changes (1)',
        exact: true,
      });
      await expect(brief).toBeVisible();
      expect(corral.fake?.seen.hostRequests).toHaveLength(0);
      await expect(result.getByTestId('run-result-line')).toHaveAttribute('aria-expanded', 'false');
      await result.getByTestId('run-result-line').click();
      const composer = requestBox(page);
      const draft = 'Keep this draft while inspecting the result.';
      await composer.fill(draft);
      const trace = result.getByRole('button', { name: 'Trace', exact: true });
      await expect(trace).toBeVisible();
      await trace.press('Enter');
      await expect(page.getByTestId('trace-context')).toBeVisible();
      await page.getByRole('banner').getByRole('button', { name: 'Chat', exact: true }).click();
      await expect(composer).toHaveValue(draft);
      await page.setViewportSize({ width: 720, height: 800 });
      await brief.press('Enter');
      await expect(page.getByTestId('proof-brief')).toBeVisible();
      await expect(
        page.getByRole('heading', { name: 'AI review guide', exact: true }),
      ).toBeFocused();
      await expect(page.getByRole('button', { name: 'Generate review guide' })).toBeEnabled();
      expect(corral.fake?.seen.hostRequests).toHaveLength(0);
      await expect(page.getByRole('link', { name: 'Back to comparison' })).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('proof-brief')).toBeHidden();
      await expect(composer).toHaveValue(draft);
      await expect(brief).toBeFocused();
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
    const folder = await openFolderSettings(page);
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
