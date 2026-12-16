import {
  newConversation,
  openConversationDetails,
  openLibrary,
  openProject,
  requestBox,
} from '../workbench.ts';
import { expect, test } from './harness.ts';

for (const lost of ['before', 'after', 'after-reload'] as const) {
  test(`retries a first request lost ${lost} creation without a second conversation or automatic send`, async ({
    page,
    corral,
  }) => {
    await corral.open('/projects/default');
    const starter = page.getByRole('textbox', { name: 'First request', exact: true });
    const first = page.getByTestId('project-request');
    const data = 'A request to retry manually.';
    await starter.fill(data);
    const sessions = async () =>
      (await page.request.get(corral.server.url + '/api/v1/sessions?projectId=default')).json();
    const keys: string[] = [];
    const gate = Promise.withResolvers<void>();
    await page.route('**/api/v1/sessions', async (route) => {
      const request = route.request();
      if (request.method() !== 'POST') return route.continue();
      keys.push(request.postDataJSON().operationId);
      if (keys.length > 1) return route.continue();
      if (lost !== 'before') expect((await route.fetch()).status()).toBe(201);
      await gate.promise;
      await route.abort('connectionreset');
    });
    await expect(first.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
    await starter.press('Enter');
    try {
      if (lost === 'after') await expect.poll(() => keys.length).toBe(1);
      else
        await expect(
          first.getByRole('status').filter({ hasText: 'Opening conversation' }),
        ).toBeVisible();
    } finally {
      gate.resolve();
    }
    await expect(first.getByRole('alert')).toContainText('try again');
    await expect(starter).toHaveValue(data);
    expect(await sessions()).toHaveLength(lost === 'before' ? 0 : 1);
    expect(corral.server.coordinator.listRuns()).toHaveLength(0);
    if (lost !== 'after') await page.reload();
    await expect(starter).toHaveValue(data);
    expect(corral.server.coordinator.listRuns()).toHaveLength(0);
    expect(keys).toHaveLength(1);
    await first.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page).toHaveURL(/\/sessions\/session_/);
    await expect
      .poll(() => corral.server.coordinator.listRuns().map((r) => r.status))
      .toEqual(['succeeded']);
    const stored = await sessions();
    expect(stored).toHaveLength(1);
    expect(keys[0]).toBeTruthy();
    expect(keys).toEqual([keys[0], keys[0]]);
    expect(stored[0].entries).toMatchObject([{ text: data }]);
    await page.reload();
    await expect(requestBox(page)).toHaveValue('');
    expect(corral.server.coordinator.listRuns()).toHaveLength(1);
  });
}

test.describe('ordinary chat entry', () => {
  test.use({ live: true, codexLogin: true });

  test('sends the first project request once without opening a blank session or losing an attachment', async ({
    page,
    corral,
  }) => {
    await corral.open('/projects/default');
    const starter = page.getByRole('textbox', { name: 'First request', exact: true });
    await expect(starter).toBeFocused();
    await page.keyboard.type('Check the release notes.');
    await page
      .getByTestId('project-request')
      .locator('input[type=file]')
      .setInputFiles({
        name: 'notes.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('Synthetic release notes.'),
      });
    await expect(page.getByTestId('project-request').getByText(/notes\.txt/)).toBeVisible();
    await starter.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', isComposing: true });
    await page.reload();
    await expect(starter).toHaveValue('Check the release notes.');
    await expect(page.getByTestId('project-request').getByText(/notes\.txt/)).toBeVisible();
    const initial = await page.request.get(
      corral.server.url + '/api/v1/sessions?projectId=default',
    );
    expect(await initial.json()).toEqual([]);
    expect(corral.server.coordinator.listRuns()).toHaveLength(0);
    corral.fake?.answerWith('Release notes checked.');
    await expect(
      page.getByTestId('project-request').getByRole('button', { name: 'Send', exact: true }),
    ).toBeEnabled();
    await starter.press('Enter');
    await expect(page).toHaveURL(/\/sessions\/session_/);
    await expect
      .poll(() => corral.server.coordinator.listRuns().map((r) => r.status))
      .toEqual(['succeeded']);
    await expect(requestBox(page)).toHaveValue('');
    const stored = await page.request.get(
      corral.server.url + '/api/v1' + new URL(page.url()).pathname,
    );
    expect(await stored.json()).toMatchObject({
      projectId: 'default',
      corralId: null,
      entries: [{ text: 'Check the release notes.', attachments: [{ name: 'notes.txt' }] }],
    });
    await page.reload();
    await expect(page.getByTestId('chat-timeline')).toContainText('Release notes checked.');
    expect(corral.server.coordinator.listRuns()).toHaveLength(1);
    expect(corral.errors).toEqual([]);
  });

  test('leaves a first request unsent when the project permission changes between composing and delivery', async ({
    page,
    corral,
  }) => {
    await corral.open('/projects/default');
    const starter = page.getByRole('textbox', { name: 'First request', exact: true });
    await starter.fill('Keep this in the draft.');
    const send = page
      .getByTestId('project-request')
      .getByRole('button', { name: 'Send', exact: true });
    await expect(send).toBeEnabled();
    await page.route('**/api/v1/sessions/*/permission-mode*', async (route) => {
      const response = await route.fetch();
      const value = await response.json();
      const mode = value.effective.mode === 'ask' ? 'auto' : 'ask';
      await route.fulfill({ response, json: { ...value, effective: { mode, source: 'project' } } });
    });
    await send.click();
    await expect(requestBox(page)).toHaveValue('Keep this in the draft.');
    await expect(
      page.getByText(
        'The request has changed or its destination is unavailable. Review the draft before sending.',
      ),
    ).toBeVisible();
    await page.reload();
    await expect(requestBox(page)).toHaveValue('Keep this in the draft.');
    expect(corral.server.coordinator.listRuns()).toHaveLength(0);
    expect(corral.errors).toEqual([]);
  });

  test('a fresh project starts a conversation without creating a Crew', async ({
    page,
    corral,
  }) => {
    await corral.open('/');
    await expect(page.getByRole('tab', { name: /^Conversations/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(page.getByTestId('step-corral')).toHaveCount(0);
    await expect(page.getByRole('combobox', { name: 'Crew', exact: true })).toBeHidden();
    await expect(page.getByRole('textbox', { name: 'Purpose', exact: true })).toBeHidden();
    await newConversation(page);
    await expect(page).toHaveURL(/\/sessions\/session_/);
    const sessionId = new URL(page.url()).pathname.split('/').at(-1);
    expect(corral.server.coordinator.listRuns()).toHaveLength(0);
    const session = await page.request.get(`${corral.server.url}/api/v1/sessions/${sessionId}`);
    expect((await session.json()).corralId).toBeNull();

    corral.fake?.answerWith('Here is your answer.');
    await requestBox(page).fill('Answer my first question.');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => corral.server.coordinator.listRuns()[0]?.status).toBe('succeeded');
    await page.reload();
    await expect(page.getByTestId('chat-timeline')).toContainText('Answer my first question.');
    const persisted = await page.request.get(`${corral.server.url}/api/v1/sessions/${sessionId}`);
    expect((await persisted.json()).entries[0]).toMatchObject({
      text: 'Answer my first question.',
      state: 'started',
    });
    const corrals = await page.request.get(`${corral.server.url}/api/v1/corrals`);
    expect(await corrals.json()).toEqual([]);
    expect(corral.errors).toEqual([]);
  });
});

test('keeps the first project draft when switching views and opens the full composer without sending', async ({
  page,
  corral,
}) => {
  await corral.open('/projects/default');
  const starter = page.getByRole('textbox', { name: 'First request', exact: true });
  await starter.fill('A note to keep.');
  await page.getByRole('tab', { name: /^Runs/ }).click();
  await page.getByRole('tab', { name: /^Conversations/ }).click();
  await expect(starter).toHaveValue('A note to keep.');
  await page.getByRole('button', { name: 'Open in conversation', exact: true }).click();
  await expect(requestBox(page)).toHaveValue('A note to keep.');
  expect(corral.server.coordinator.listRuns()).toHaveLength(0);
  expect(corral.errors).toEqual([]);
});

test('carries a written project request through the sidebar new conversation action without running it', async ({
  page,
  corral,
}) => {
  await corral.open('/projects/default');
  const text = 'An unfinished project request.';
  await page.getByRole('textbox', { name: 'First request', exact: true }).fill(text);
  await page
    .getByTestId('app-sidebar')
    .getByRole('link', { name: 'New conversation', exact: true })
    .click();
  await expect(requestBox(page)).toHaveValue(text);
  expect(corral.server.coordinator.listRuns()).toHaveLength(0);
  expect(corral.errors).toEqual([]);
});

test('a late first request creation cannot redirect or dispatch after the user switches views', async ({
  page,
  corral,
}) => {
  await corral.open('/projects/default');
  const text = 'Hold this request for review.';
  const starter = page.getByRole('textbox', { name: 'First request', exact: true });
  await starter.fill(text);
  const reply = Promise.withResolvers<string>();
  const release = Promise.withResolvers<void>();
  await page.route('**/api/v1/sessions', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    const response = await route.fetch();
    const { session } = await response.json();
    reply.resolve(session.sessionId);
    await release.promise;
    await route.fulfill({ response });
  });
  const send = page
    .getByTestId('project-request')
    .getByRole('button', { name: 'Send', exact: true });
  await send.click();
  const session = await reply.promise;
  await page
    .getByRole('navigation', { name: 'Workspace navigation' })
    .getByRole('link', { name: 'Library' })
    .click();
  await expect(page).toHaveURL(/\/library/);
  const arrived = page.waitForResponse(
    (r) => r.url().endsWith('/api/v1/sessions') && r.request().method() === 'POST',
  );
  release.resolve();
  await arrived;
  await expect(
    page.getByTestId('app-sidebar').getByRole('link', { name: 'Library', exact: true }),
  ).toHaveAttribute('aria-current', 'page');
  await expect(
    page.getByTestId('app-sidebar').getByRole('link', { name: 'New conversation' }),
  ).toHaveCount(0);
  await expect(page).toHaveURL(/\/library/);
  await page.goto(corral.server.url + '/sessions/' + session);
  await expect(requestBox(page)).toHaveValue(text);
  expect(corral.server.coordinator.listRuns()).toHaveLength(0);
  expect(corral.errors).toEqual([]);
});

test('an explicit optional Crew choice and draft survive project navigation', async ({
  page,
  corral,
}) => {
  await corral.open('/');
  const details = await openConversationDetails(page);
  await details
    .getByRole('textbox', { name: 'Purpose', exact: true })
    .fill('Keep the optional purpose.');
  await page.keyboard.press('Escape');
  await expect(details).toBeHidden();
  // Templates are in the library; the view survives a reload.
  await openLibrary(page, 'Templates');
  await page.reload();
  await expect(
    page
      .getByRole('tablist', { name: 'Library views' })
      .getByRole('tab', { name: 'Templates', exact: true }),
  ).toHaveAttribute('aria-selected', 'true');
  await page
    .getByRole('button', { name: 'New conversation with Single agent', exact: true })
    .click();
  // The project's new conversation opens with the team chosen and the saved purpose, unstarted.
  await expect(details.getByRole('combobox', { name: 'Crew', exact: true })).toContainText(
    'Single agent',
  );
  await expect(details.getByRole('textbox', { name: 'Purpose', exact: true })).toHaveValue(
    'Keep the optional purpose.',
  );
  await page.keyboard.press('Escape');
  // The project's old link to its teams opens the library's teams of that project.
  await page.goto(`${corral.server.url}/projects/default#corrals`);
  await expect(page).toHaveURL(/\/library\/teams\?project=default$/);
  await expect(
    page.getByRole('tablist', { name: 'Library views' }).getByRole('tab', { name: 'Crews' }),
  ).toHaveAttribute('aria-selected', 'true');
  await openProject(page, 'My project');
  // Saved details are shown before the conversation starts with them.
  await page.getByRole('button', { name: 'New conversation', exact: true }).click();
  await expect(details.getByRole('combobox', { name: 'Crew', exact: true })).toContainText(
    'Single agent',
  );
  await details.getByRole('button', { name: 'Start chat', exact: true }).click();
  await expect(page).toHaveURL(/\/sessions\/session_/);
  await expect(requestBox(page)).toHaveValue('Keep the optional purpose.');
  const sessionId = new URL(page.url()).pathname.split('/').at(-1);
  const session = await page.request.get(`${corral.server.url}/api/v1/sessions/${sessionId}`);
  expect((await session.json()).corralId).toBeTruthy();
  expect(corral.server.coordinator.listRuns()).toHaveLength(0);
  expect(corral.errors).toEqual([]);
});

test.describe('model readiness guidance', () => {
  test.use({ live: true, compatibleEndpoint: true });

  // workbench.md (기본 입구): the empty Sessions tab is one empty state, with a model link only
  // when no model can be used; there are no step-by-step start cards.
  test('a ready keyless compatible model needs no connection step', async ({ page, corral }) => {
    await corral.open('/');
    await expect(page.getByText('No conversations yet', { exact: true })).toBeVisible();
    await expect(page.getByRole('main').getByRole('link', { name: 'Connect a model' })).toHaveCount(
      0,
    );
    await expect(page.getByTestId('sidebar-status')).toHaveCount(0);
    for (const step of ['step-model', 'step-run', 'step-corral'])
      await expect(page.getByTestId(step)).toHaveCount(0);
    expect(corral.server.coordinator.listRuns()).toHaveLength(0);
  });
});

test('a direct Crew library link still lets the user return to conversations', async ({
  page,
  corral,
}) => {
  await corral.open('/');
  await page.goto(`${corral.server.url}/projects/default#corrals`);
  // library.md: the old link replaces itself with the library's teams of that project.
  await expect(page).toHaveURL(/\/library\/teams\?project=default$/);
  await expect(
    page.getByRole('tablist', { name: 'Library views' }).getByRole('tab', { name: 'Crews' }),
  ).toHaveAttribute('aria-selected', 'true');
  // Back returns to the work screen before it.
  await page.goBack();
  await expect(page).toHaveURL(/\/projects\/default$/);
  await expect(page.getByRole('tab', { name: /^Conversations/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page.reload();
  await expect(page.getByRole('tab', { name: /^Conversations/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  expect(corral.server.coordinator.listRuns()).toHaveLength(0);
});
