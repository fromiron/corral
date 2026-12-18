import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { newConversation, projectTab, requestBox, selectPlaybook } from '../workbench.ts';
import { expect, test } from './harness.ts';

for (const locale of ['en', 'ko'] as const) {
  test(`the ${locale} project survives a refused folder link and ${locale === 'en' ? 'closing' : 'retrying'}`, async ({
    page,
    corral,
  }) => {
    const ko = locale === 'ko';
    const name = 'Folder retry';
    const folder = join(corral.workspace, 'example');
    await corral.open('/projects');
    if (ko) {
      await page.evaluate(() => localStorage.setItem('corral:locale', 'ko'));
      await page.reload();
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page
      .getByRole('button', { name: ko ? '새 프로젝트' : 'New project', exact: true })
      .click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('textbox', { name: ko ? '이름' : 'Name', exact: true }).fill(name);
    const field = dialog.getByRole('textbox', {
      name: ko ? '연결할 폴더(선택)' : 'Folder to link (optional)',
    });
    await field.fill(folder + '-missing');
    await dialog.getByRole('button', { name: ko ? '프로젝트 만들기' : 'Create project' }).click();
    const outcome = ko
      ? '프로젝트 생성 완료 · 폴더 연결 실패'
      : 'Project created · Folder not linked';
    const note = ko
      ? '지금 닫아도 프로젝트는 목록에 남습니다.'
      : 'The project will stay in the list if you close this dialog.';
    await expect(dialog).toHaveAccessibleName(outcome);
    await expect(dialog).toHaveAccessibleDescription(note);
    await expect(dialog.getByText(note)).toBeInViewport();
    await expect(
      dialog.getByText(
        ko
          ? '이 폴더가 없습니다. 경로를 확인하세요.'
          : 'This folder does not exist. Check the path.',
      ),
    ).toBeVisible();
    const api = corral.server.url + '/api/v1/projects';
    const projects = async () =>
      (
        (await (await page.request.get(api)).json()) as { projectId: string; name: string }[]
      ).filter((p) => p.name === name);
    const created = await projects();
    expect(created).toHaveLength(1);
    const path = '/projects/' + created[0]?.projectId;
    if (ko) {
      mkdirSync(folder);
      await field.fill(folder);
      await expect(dialog.getByText(note)).toBeVisible();
      await dialog.getByRole('button', { name: '폴더 연결', exact: true }).click();
      await expect(page).toHaveURL(corral.server.url + path);
    } else {
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      await expect(page.getByRole('link', { name, exact: true })).toBeVisible();
    }
    await page.reload();
    if (ko) await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
    else await expect(page.getByRole('link', { name, exact: true })).toHaveAttribute('href', path);
    expect((await projects()).map((p) => p.projectId)).toEqual([created[0]?.projectId]);
    const workspace = await page.request.get(corral.server.url + '/api/v1' + path + '/workspace');
    expect(workspace.ok()).toBe(true);
    expect((await workspace.json()).binding !== null).toBe(ko);
  });
}

// Projects against the local server: saved in the
// workspace database, so they survive reloads, and a run stays where it started.

test('a playbook run stays in its project after reloading and switching projects', async ({
  page,
  corral,
}) => {
  await corral.open('/projects');
  await expect(page.getByRole('banner').getByTestId('sidebar-connection')).toHaveText('Simulated');
  await expect(page.getByRole('separator', { name: 'Sidebar width' })).toHaveCount(0);
  await page.getByRole('button', { name: 'New project', exact: true }).click();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Client A');
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page).toHaveURL(/\/projects\/project_[a-z0-9]+$/);
  const projectPath = new URL(page.url()).pathname;

  await newConversation(page);
  await selectPlaybook(page, 'Fix a bug');
  await requestBox(page).fill('Investigate the problem.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByTestId('chat-timeline').getByTestId('entry-playbook')).toHaveText(
    /Fix a bug/,
  );
  await page.goto(corral.server.url + projectPath);
  const runs = page.getByRole('region', { name: 'Runs' });
  await projectTab(page, 'Runs');
  await expect(runs.getByRole('listitem')).toHaveCount(1);

  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: 'Client A' })).toBeVisible();
  await projectTab(page, 'Runs');
  await expect(runs.getByRole('listitem')).toHaveCount(1);
  await page.goto(corral.server.url + '/projects/default');
  await projectTab(page, 'Runs');
  await expect(page.getByText('No runs yet.')).toBeVisible();

  // The run's own page shows the project it started in.
  await page.goto(`${corral.server.url}${projectPath}`);
  await projectTab(page, 'Runs');
  await runs.getByRole('link').first().click();
  await expect(page.getByRole('navigation', { name: 'Current location' })).toContainText(
    'Client A',
  );
  await expect(page.getByRole('button', { name: /Corral menu · Local · simulated/ })).toBeVisible();
  expect(corral.errors).toEqual([]);
});
