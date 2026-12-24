import { newConversation, openAllProjects, requestBox } from '../workbench.ts';
import { expect, test } from './harness.ts';

test.describe('settings guidance', () => {
  test.use({ live: true });
  test('direct settings entry selects one category and retains the current project', async ({
    page,
    corral,
  }) => {
    await corral.open('/projects/default?settings=models');
    const menu = page.getByTestId('settings-sidebar');
    await expect(menu.locator('[aria-current="page"]')).toHaveCount(1);
    await expect(menu.locator('[aria-current="page"]')).toHaveAccessibleName('Models');
    await expect(menu.locator('[data-active="true"]')).toHaveCount(1);
    await expect(menu.getByRole('link', { name: 'Models', exact: true })).toBeFocused();
    await page.screenshot({ path: test.info().outputPath('settings.png') });
    await menu.getByRole('link', { name: 'My project', exact: true }).click();
    await expect(page).toHaveURL(/settings=project&settingsProject=default/);
    // Below 1,024 px the list becomes one choice at the top, which says the page it is on.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(menu).toHaveCount(0);
    const pages = page.getByRole('combobox', { name: 'Settings', exact: true });
    await expect(pages).toBeInViewport();
    await expect(pages).toContainText('My project');
    await page.screenshot({ path: test.info().outputPath('settings-narrow.png') });
    expect(corral.errors).toEqual([]);
  });
});

test('static loading status appears while the application bundle is pending', async ({
  page,
  corral,
}) => {
  let release!: () => void;
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/assets/*.js', async (route) => {
    await ready;
    await route.continue();
  });
  const opening = corral.open('/');
  try {
    await expect(page.getByRole('status').filter({ hasText: 'Corral · Loading' })).toBeVisible();
  } finally {
    release();
  }
  await opening;
  await expect(page.getByRole('status').filter({ hasText: 'Corral · Loading' })).toHaveCount(0);
});

test('server restart explains reconnection while keeping the unsent request', async ({
  page,
  corral,
}) => {
  await corral.open('/');
  await newConversation(page);
  await requestBox(page).fill('Keep this unsent draft after reconnection.');
  await corral.restart();
  await expect(
    page.getByRole('alert').filter({ hasText: 'Connect to the local server.' }),
  ).toBeVisible();
  await expect(requestBox(page)).toHaveValue('Keep this unsent draft after reconnection.');
  await openAllProjects(page);
  await expect(
    page.getByRole('alert').filter({ hasText: 'Connect to the local server.' }),
  ).toBeVisible();
  await expect(page.getByText('Something went wrong:', { exact: false })).toHaveCount(0);
});

test('file setup remains reachable after a request without a working copy', async ({
  page,
  corral,
}) => {
  await corral.open('/');
  await newConversation(page);
  await requestBox(page).fill('Add a comment to example.js.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByTestId('chat-timeline')).toContainText('Add a comment to example.js.');
  // One button in the composer row shows the next step and says why in its name and tooltip;
  // nothing above the conversation repeats it.
  const setup = page.getByRole('button', {
    name: 'The agent cannot read or change files. Set up a worktree.',
    exact: true,
  });
  await expect(setup).toHaveText('Set up a worktree');
  await setup.hover();
  await expect(page.getByRole('tooltip')).toHaveText(
    'The agent cannot read or change files. Set up a worktree.',
  );
  await expect(page.getByTestId('chat-timeline')).not.toContainText(
    'The agent cannot read or change files.',
  );
  await page.reload();
  await expect(setup).toBeVisible();
  await setup.click();
  await expect(
    page.getByRole('link', { name: 'Open project settings', exact: true }),
  ).toBeVisible();
});

test.describe('no connected models', () => {
  test.use({ live: true, codexLogin: false });
  for (const locale of ['en', 'ko'] as const) {
    test(`the narrow ${locale} demo names its start button and returns to the draft once`, async ({
      page,
      corral,
    }) => {
      const ko = locale === 'ko';
      await corral.open(ko ? '/projects' : '/projects/default');
      if (ko) {
        await page.getByRole('button', { name: 'New project', exact: true }).click();
        await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Demo return');
        await page.getByRole('button', { name: 'Create project' }).click();
        await expect(page).toHaveURL(/\/projects\/project_[a-z0-9]+$/);
      }
      const home = page.url();
      await newConversation(page);
      if (ko) {
        await page.evaluate(() => localStorage.setItem('corral:locale', 'ko'));
        await page.reload();
      }
      await page.setViewportSize({ width: 390, height: 844 });
      const box = page.getByTestId('chat-composer').locator('textarea');
      const draft = ko ? '데모 이후 이어서 쓸 초안' : 'Finish this draft after the demo';
      await box.fill(draft);
      const conversation = page.url();
      await page
        .getByRole('link', {
          name: ko ? '시뮬레이션 데모 체험' : 'Try the simulation demo',
        })
        .click();
      await expect(page).toHaveURL(corral.server.url + '/demo');
      await expect(
        page.getByRole('heading', {
          name: ko ? '대화로 시작하기' : 'Start with a message',
          exact: true,
        }),
      ).toBeVisible();
      const start = page.getByRole('button', {
        name: ko ? '예제 실행' : 'Run example',
        exact: true,
      });
      await expect(start).toBeInViewport();
      await start.click();
      await expect(page.getByTestId('chat-timeline')).toContainText(
        ko ? '로그아웃한 뒤' : 'Fix sign-in after logout',
      );
      const leave = page.getByRole('button', {
        name: ko ? '데모: 작업공간으로 돌아가기' : 'Demo: back to the workspace',
      });
      await leave.click();
      await expect(page).toHaveURL(conversation);
      await expect(box).toHaveValue(draft);
      expect(corral.server.coordinator.listRuns()).toHaveLength(0);
      await page.goto(corral.server.url + '/demo');
      await leave.click();
      await expect(page).toHaveURL(home);
      expect(corral.errors).toEqual([]);
    });
  }

  test('leaving the demo returns home when the original conversation is gone', async ({
    page,
    corral,
  }) => {
    await corral.open('/projects/default');
    await newConversation(page);
    const api = corral.server.url + '/api/v1';
    const session = api + new URL(page.url()).pathname;
    await page.getByRole('link', { name: 'Try the simulation demo' }).click();
    await expect(page).toHaveURL(corral.server.url + '/demo');
    const { csrfToken } = await (await page.request.get(api + '/session')).json();
    const { revision } = await (await page.request.get(session + '/deletion')).json();
    const deleted = await page.request.delete(session, {
      headers: { origin: corral.server.url, 'x-corral-csrf': csrfToken },
      data: { expectedRevision: revision },
    });
    expect(deleted.status()).toBe(204);
    await page.getByRole('button', { name: 'Demo: back to the workspace' }).click();
    await expect(page).toHaveURL(corral.server.url + '/projects/default');
    await expect(page.getByRole('textbox', { name: 'First request' })).toBeVisible();
  });

  test('keeps the draft and offers connection and a separate demo', async ({ page, corral }) => {
    await corral.open('/');
    await newConversation(page);
    await requestBox(page).fill('Do not send without a connection.');
    const banner = page.getByTestId('models-not-ready');
    await expect(banner).toBeVisible();
    await expect(banner).not.toContainText('choose another model');
    await expect(banner.getByRole('link', { name: 'Try the simulation demo' })).toHaveAttribute(
      'href',
      '/demo',
    );
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
    await expect(requestBox(page)).toHaveValue('Do not send without a connection.');
    // The sidebar head's connection word is the connection entry point; no card repeats the
    // banner (workbench.md: "모델 미연결의 연결 진입점과 데모·시뮬레이션 표시는 머리의 연결 상태
    // 낱말 하나가 맡고, 같은 사실을 카드나 문장으로 반복하지 않는다").
    const word = page.getByTestId('app-sidebar').getByTestId('sidebar-connection');
    await expect(word).toHaveText('No model');
    await expect(word).toHaveRole('button');
    await expect(word).toHaveAccessibleName('No model: open model settings');
    await expect(page.getByTestId('app-sidebar')).not.toContainText('Live requests are blocked');
    await page.evaluate(() => localStorage.setItem('corral:locale', 'ko'));
    await page.reload();
    await expect(page.getByTestId('models-not-ready')).toBeVisible();
    await expect(word).toHaveText('모델 없음');
    await expect(word).toHaveAccessibleName('모델 없음: 모델 설정 열기');
    await corral.open('/projects/default?settings=project&settingsProject=default');
    await expect(
      page.getByRole('combobox', { name: '새 대화에서 쓸 하네스', exact: true }),
    ).toContainText('개인 기본값');
    await page.screenshot({ path: test.info().outputPath('select-ko.png') });
  });
});
