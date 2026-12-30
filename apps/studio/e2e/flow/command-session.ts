import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Page } from '@playwright/test';
import type { Harness } from '../server/harness.ts';
import {
  askBeforeTools,
  closePanel,
  closeSettings,
  earlierRequests,
  makeSessionWorktree,
  newConversation,
  openProjectSettings,
} from '../workbench.ts';
/** A conversation whose agent may run commands in a working copy, with history to scroll. */
export async function commandSession(page: Page, corral: Harness) {
  const original = mkdtempSync(join(tmpdir(), 'corral-activity-'));
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@e', ...args], { cwd: original });
  git('init', '-q');
  writeFileSync(join(original, 'README.md'), '# Activity\n');
  git('add', '.');
  git('commit', '-q', '-m', 'source');
  await corral.open('/');
  const folder = await openProjectSettings(page);
  await folder.getByLabel('Path on this computer').fill(original);
  await folder.getByRole('button', { name: 'Link folder' }).click();
  await closeSettings(page);
  await newConversation(page);
  const sessionId = await makeSessionWorktree(page);
  // The conversation alone again, so the scene measures it at its own width.
  await closePanel(page);
  await askBeforeTools(page);
  await earlierRequests(page, sessionId, 20);
  await page.reload();
  return {
    sessionId,
    cleanup: () => rm(original, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
  };
}
