import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  closePanel,
  closeSettings,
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
    const trust = folder.getByRole('switch', { name: /Trust this repository/ });
    await trust.click();
    await expect(trust).toBeChecked();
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
    await expect(result).toContainText(/1 changed file\s*\+\d+ −0/);
    await expect(result).toHaveAttribute('aria-expanded', 'false');
    await result.click();
    await expect(card.getByTestId('run-result-files').getByRole('link')).toHaveAttribute(
      'href',
      /scope=run/,
    );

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
    await views.getByRole('tab', { name: 'Review', exact: true }).click();
    await expect(views.getByRole('tab', { name: 'Review', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(page).toHaveURL(/[?&]review=true(?:&|$)/);
    const file = (await showReviewFiles(page)).getByRole('button', {
      name: /notes\/team_writer_role\.md/,
    });
    await expect(file).toContainText('Added');
    await expect(file).toContainText('Corral');
    await file.click();
    await expect(
      page.getByTestId('file-diff').locator('[data-line-type="change-addition"]').first(),
    ).toBeVisible();
    // Checks are a Changes view of their own beside the review (workbench.md: "보조 보기로
    // Git·체크포인트·**검사**를 둔다").
    await views.getByRole('tab', { name: 'Checks', exact: true }).click();
    const held = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname.endsWith('/verifications'),
    );
    await page.getByRole('button', { name: 'Run Notes exist' }).click();
    // An inline interpreter command is dynamic and is held for a one-shot content review
    // (workbench.md, 검사 실행 내용 검토); approving it sends the same check again.
    const refusal = await held;
    expect([refusal.status(), (await refusal.json()).error?.code]).toEqual([
      403,
      'REPOSITORY_TRUST_REQUIRED',
    ]);
    await expect(
      page.getByRole('status').filter({ hasText: 'Execution content needs review' }),
    ).toBeVisible({ timeout: 10_000 });
    await page.getByRole('button', { name: 'Review content', exact: true }).click();
    const review = page.getByRole('dialog', { name: 'Review the check command' });
    await expect(review).toContainText('node -e');
    await review.getByRole('button', { name: 'Run this once', exact: true }).click();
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
    await expect(
      page.getByTestId('file-diff').locator('[data-line-type="change-addition"]').first(),
    ).toBeVisible();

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
    // The held launch's refusal is the one failed load the browser reports.
    expect(corral.errors).toEqual([
      'Failed to load resource: the server responded with a status of 403 (Forbidden)',
    ]);
  } finally {
    rmSync(original, { recursive: true, force: true });
    rmSync(scratch, { recursive: true, force: true });
  }
});
