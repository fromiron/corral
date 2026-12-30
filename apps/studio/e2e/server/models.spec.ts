import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { FAKE_CODEX_ACCESS, FAKE_REDIRECT_OK } from '@corral/server/testing';
import type { Locator, Page } from '@playwright/test';
import {
  chooseModel,
  closeSettings,
  lastRunSucceeded,
  modelSettingsGroup,
  newConversation,
  requestBox,
} from '../workbench.ts';
import { expect, test } from './harness.ts';

/** Models live under Settings (Workbench polish: one way into settings). */
async function openModels(page: Page) {
  await page
    .getByTestId('app-sidebar')
    .getByRole('button', { name: 'Settings', exact: true })
    .click();
  await page.getByRole('link', { name: 'Models', exact: true }).click();
}

/** A row of Settings › Models › Connections, by its provider's name. */
const connection = (page: Page, name: string) => page.getByRole('article', { name, exact: true });

/** Opens a connection row; the row itself is the toggle. */
async function expand(row: Locator) {
  await row.getByRole('button', { expanded: false }).click();
  await expect(row.getByRole('button', { expanded: true })).toBeVisible();
}

/**
 * A kit text field by its name. (Its label also holds an aria-hidden copy of the text, so the
 * accessible name is what matches exactly, not the label's text.)
 */
const field = (scope: Locator, name: string) => scope.getByRole('textbox', { name, exact: true });

/** The Add provider dialog, whatever face it shows (its title names the face). */
const sheet = (page: Page) =>
  page
    .getByRole('dialog')
    .filter({ has: page.getByRole('button', { name: 'Close', exact: true }) });

/** Add provider → OpenAI-compatible address: the address face. */
async function openAddressFace(page: Page) {
  await page.getByRole('button', { name: 'Add provider', exact: true }).click();
  const dialog = sheet(page);
  await dialog.getByRole('button', { name: /^OpenAI-compatible address/ }).click();
  await expect(field(dialog, 'Address')).toBeVisible();
  return dialog;
}

/** The last face of Add provider: the models the connection made usable. */
const foundModels = (dialog: Locator) =>
  dialog.getByRole('list', { name: 'Models now available', exact: true });

/** Signs in to the fake OpenAI through the API the Settings page uses (as this tab). */
async function signInOpenAI(page: Page) {
  await page.evaluate(async (redirect) => {
    const { csrfToken } = await (await fetch('/api/v1/session')).json();
    const headers = { 'x-corral-csrf': csrfToken };
    const login = await fetch('/api/v1/model-auth/openai/login', { method: 'POST', headers });
    if (!login.ok) throw new Error(`Sign-in request failed: ${login.status}`);
    const callback = await fetch('/api/v1/model-auth/openai/login/callback', {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ url: redirect }),
    });
    if (!callback.ok) throw new Error(`Sign-in callback failed: ${callback.status}`);
  }, FAKE_REDIRECT_OK);
}

const readConfig = (page: Page) =>
  page.evaluate(async () => (await fetch('/api/v1/model-config')).json());

/**
 * An OpenAI-compatible address on 127.0.0.1 whose `/models` lists `ids` (the harness's endpoint
 * serves inference only). Close it when the test ends.
 */
async function serveModelList(ids: string[]) {
  const server = createServer((request, response) => {
    if (request.method === 'GET' && request.url === '/v1/models') {
      response
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ object: 'list', data: ids.map((id) => ({ id, object: 'model' })) }));
    } else response.writeHead(404).end();
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    close: () => new Promise<void>((done) => server.close(() => done())),
  };
}

test.use({ live: true });

async function chat(page: Page) {
  if (!new URL(page.url()).pathname.startsWith('/sessions/')) await newConversation(page);
  await requestBox(page).fill('Give a short response.');
}
async function answer(page: Page, expected: string) {
  await requestBox(page).press('Enter');
  await expect(page.getByTestId('chat-timeline')).toContainText(expected);
  await expect(lastRunSucceeded(page)).toBeVisible();
}

test('opens an ACP preset from the keyboard and keeps the model provider search', async ({
  page,
  corral,
}) => {
  await corral.open('/');
  await openModels(page);
  await modelSettingsGroup(page, 'Connections');
  await page.getByRole('button', { name: 'Add provider', exact: true }).click();
  const dialog = sheet(page);
  const providers = dialog.getByRole('tab', { name: 'Model providers' });
  const agents = dialog.getByRole('tab', { name: 'ACP agents' });
  await expect(providers).toHaveAttribute('aria-selected', 'true');
  const providerSearch = field(dialog, 'Search providers');
  await expect(providerSearch).toBeFocused();
  await providerSearch.fill('ollama');
  await page.keyboard.press('Shift+Tab');
  await expect(providers).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(agents).toBeFocused();
  await expect(agents).toHaveAttribute('aria-selected', 'true');
  const agentSearch = field(dialog, 'Search ACP agents');
  await page.keyboard.press('Tab');
  await expect(agentSearch).toBeFocused();
  await agentSearch.fill('codex');
  await page.keyboard.press('ArrowDown');
  await expect(dialog.getByRole('button', { name: /^Codex ACP/ })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(dialog.getByRole('heading', { name: 'Codex ACP' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(agents).toHaveAttribute('aria-selected', 'true');
  await expect(agentSearch).toHaveValue('codex');
  await providers.click();
  await expect(providerSearch).toHaveValue('ollama');
});

test('offers a newly discovered ACP model in the already open conversation', async ({
  page,
  corral,
}) => {
  await corral.open('/');
  await newConversation(page);
  const request = page.getByRole('region', { name: 'Request', exact: true });
  const model = request.getByRole('button', { name: /^Model:/ });
  await expect(model).toBeVisible();
  await openModels(page);
  await modelSettingsGroup(page, 'Connections');
  await page.getByRole('button', { name: 'Add provider', exact: true }).click();
  const dialog = sheet(page);
  await dialog.getByRole('tab', { name: 'ACP agents' }).click();
  await dialog.getByRole('button', { name: /^Custom command/ }).click();
  const worker = fileURLToPath(
    new URL('../../../../packages/adapter-acp/test/catalog-worker.mjs', import.meta.url),
  );
  await field(dialog, 'Command, one argument per line').fill(`${process.execPath}\n${worker}`);
  await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'Refresh models', exact: true })).toBeVisible();
  await expect(dialog.getByRole('list', { name: 'Models', exact: true })).toContainText('Beta');
  await dialog.getByRole('button', { name: 'Done', exact: true }).click();
  await closeSettings(page);
  await model.click();
  const beta = page.getByRole('option', { name: /^Beta,/ });
  await expect(beta).toBeVisible();
  await beta.click();
  await expect(model).toHaveAccessibleName('Model: Beta');
  const reasoning = page.getByRole('radiogroup', { name: 'Reasoning effort' });
  const max = reasoning.getByRole('radio', { name: 'max', exact: true });
  await max.click();
  await expect(max).toBeChecked();
  await expect(model).toContainText('max');
  await page.getByRole('option', { name: /^Alpha,/ }).click();
  await expect(max).toHaveCount(0);
  const high = reasoning.getByRole('radio', { name: 'high', exact: true });
  await high.click();
  await expect(high).toBeChecked();
  await beta.click();
  await expect(max).toBeChecked();
  await page.getByRole('option', { name: /^Alpha,/ }).click();
  await expect(high).toBeChecked();
});

test('signing in from Settings shows the connection and its models, never the token', async ({
  page,
  corral,
}) => {
  await corral.open('/');
  await openModels(page);
  const openai = connection(page, 'OpenAI');
  await expect(openai).toContainText('Not connected');
  await expand(openai);
  await expect(openai.getByRole('switch', { name: 'Use Test A' })).toHaveCount(0);
  await openai.getByRole('button', { name: 'Connect: OpenAI', exact: true }).click();
  const dialog = sheet(page);
  // A provider with both ways starts nothing until one is chosen (model-connections.md).
  await dialog.getByRole('button', { name: 'Subscription', exact: true }).click();
  const link = dialog.getByRole('link', { name: 'Open sign-in page' });
  await expect(link).toHaveAttribute('href', 'https://auth.example.test/authorize?state=s1');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  // The person signs in on the provider's page; here the redirect address is pasted instead.
  await dialog.getByRole('button', { name: 'Paste the address instead' }).click();
  await field(dialog, 'Address the browser stopped on').fill(FAKE_REDIRECT_OK);
  await dialog.getByRole('button', { name: 'Use this address' }).click();

  // The last face shows the models the sign-in made usable.
  await expect(foundModels(dialog)).toContainText('Test A', { timeout: 10_000 });
  await expect(foundModels(dialog)).toContainText('Test B');
  await dialog.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('[data-settings-screen]')).toHaveCount(0);
  await expect(requestBox(page)).toBeFocused();
  await openModels(page);
  await expect(openai).toContainText('Subscription · 2 models');
  await expand(openai);
  await expect(openai.getByRole('switch', { name: 'Use Test A', exact: true })).toBeChecked();
  await expect(openai.getByRole('switch', { name: 'Use Test B', exact: true })).toBeChecked();
  expect(await page.content()).not.toContain('secret');
  expect(corral.errors).toEqual([]);
});

test('favorites a different chat model without selecting it and shares the star with Connections', async ({
  page,
  corral,
}) => {
  await corral.open('/');
  await signInOpenAI(page);
  await page.reload();
  await newConversation(page);
  const draft = requestBox(page);
  await draft.fill('Keep this draft');
  const model = page
    .getByRole('region', { name: 'Request', exact: true })
    .getByRole('button', { name: /^Model:/ });
  await expect(model).toContainText('Test A');
  const saved = await readConfig(page);
  await model.click();
  const search = page.getByRole('combobox', { name: 'Search models' });
  await search.fill('Test B');
  await page
    .getByRole('button', { name: 'Add Test B · ChatGPT subscription to favorites' })
    .click();
  await expect(search).toHaveValue('Test B');
  await expect(model).toContainText('Test A');
  await page.keyboard.press('Escape');
  await expect(draft).toHaveValue('Keep this draft');
  await page.reload();
  await expect(model).toContainText('Test A');
  await model.click();
  await expect(page.getByRole('button', { name: 'Favorites', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.getByRole('option')).toHaveCount(1);
  await expect(page.getByRole('option')).toContainText('Test B');
  await page.keyboard.press('Escape');
  await openModels(page);
  const openai = connection(page, 'OpenAI');
  await expand(openai);
  await openai.getByRole('button', { name: 'Remove Test B from favorites' }).click();
  await closeSettings(page);
  await model.click();
  await expect(page.getByRole('button', { name: 'All models' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.getByRole('option')).toHaveCount(2);
  expect(await readConfig(page)).toEqual(saved);
  expect(corral.fake?.seen.tokens).toHaveLength(0);
  expect(corral.errors).toEqual([]);
});

test('a live run is refused until sign-in, then runs on the signed-in model', async ({
  page,
  corral,
}) => {
  corral.fake?.answerWith('Live answer from the model.');
  await corral.open('/');
  await chat(page);
  const warning = page.getByTestId('models-not-ready');
  await expect(warning).toBeVisible();
  for (const width of [1280, 480, 320]) {
    await page.setViewportSize({ width, height: 800 });
    const layout = await warning.evaluate((notice) => {
      const card = notice.closest('[data-slot="composer-card"]');
      const frame = card?.getBoundingClientRect();
      const input = card?.querySelector('textarea')?.getBoundingClientRect();
      const box = notice.getBoundingClientRect();
      return {
        inset: frame && box.top > frame.top && box.left > frame.left && box.right < frame.right,
        aboveDraft: input && box.bottom < input.top,
        fits: notice.scrollWidth <= notice.clientWidth && box.right <= innerWidth,
      };
    });
    expect(layout).toEqual({ inset: true, aboveDraft: true, fits: true });
    const links = warning.getByRole('link');
    await expect(links).toHaveCount(2);
    for (const link of await links.all()) await expect(link).toBeInViewport({ ratio: 1 });
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();

  // Sign in through the API the Settings page uses (as this tab), then run again.
  await page.evaluate(async (redirect) => {
    const { csrfToken } = await (await fetch('/api/v1/session')).json();
    const headers = { 'x-corral-csrf': csrfToken };
    const login = await fetch('/api/v1/model-auth/openai/login', {
      method: 'POST',
      headers,
    });
    if (!login.ok) throw new Error(`Sign-in request failed: ${login.status}`);
    const callback = await fetch('/api/v1/model-auth/openai/login/callback', {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ url: redirect }),
    });
    if (!callback.ok) throw new Error(`Sign-in callback failed: ${callback.status}`);
  }, FAKE_REDIRECT_OK);
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const [openai] = await (await fetch('/api/v1/model-auth')).json();
        return openai.signedIn;
      }),
    )
    .toBe(true);
  await page.reload();
  await expect(requestBox(page)).toHaveValue('Give a short response.');
  await answer(page, 'Live answer from the model.');
  expect(corral.fake?.seen.tokens.every((token) => token === 'access-1-secret')).toBe(true);
});

test.describe('a borrowed Codex CLI login', () => {
  test.use({ codexLogin: true });

  test('is shown as the Codex login, read only, and live runs use it', async ({ page, corral }) => {
    corral.fake?.answerWith('Answer through the Codex login.');
    await corral.open('/');
    await openModels(page);
    const openai = connection(page, 'OpenAI');
    await expect(openai).toContainText('Codex CLI sign-in ·');
    // Signing out of Codex happens in Codex; a Corral sign-in can take over instead.
    await expand(openai);
    await expect(openai.getByRole('button', { name: 'Sign in to Corral instead' })).toBeVisible();
    await expect(openai.getByRole('button', { name: /^Disconnect/ })).toHaveCount(0);
    await expect(openai.getByRole('switch', { name: 'Use Test A', exact: true })).toBeChecked();
    await expect(openai.getByRole('button', { name: 'Add Test A to favorites' })).toBeEnabled();
    const content = await page.content();
    expect(content).not.toContain(FAKE_CODEX_ACCESS);
    expect(content).not.toContain('secret');
    expect(content).not.toContain('auth.json');

    await page.getByRole('button', { name: 'Close settings', exact: true }).click();
    await chat(page);
    await answer(page, 'Answer through the Codex login.');
    expect(corral.fake?.seen.tokens.length).toBeGreaterThan(0);
    expect(corral.fake?.seen.tokens.every((token) => token === FAKE_CODEX_ACCESS)).toBe(true);
    expect(corral.errors).toEqual([]);
  });
});

test('adds multiple decision providers by model name without creating chat connections', async ({
  page,
  corral,
}) => {
  corral.fake?.addDecisionModels();
  await corral.open('/settings/models');
  const add = page.getByRole('button', { name: 'Add decision provider' });
  const dialog = sheet(page);
  const row = (name: string) => page.getByRole('form', { name: `${name} decision key` });
  for (const [name, search] of [
    ['TypeSafe', 'jev-latest'],
    ['OpenAI', 'luna'],
  ] as const) {
    await add.click();
    await field(dialog, 'Search providers or decision models').fill(search);
    await dialog.getByRole('button', { name: new RegExp(`^${name}\\b`) }).click();
    await expect(dialog.getByRole('tab')).toHaveCount(0);
    await dialog.getByLabel('API key', { exact: true }).fill(`fixture-judge-${name}`);
    await dialog.getByRole('button', { name: 'Save key' }).click();
    await expect(dialog).toBeHidden();
    await expect(row(name)).toContainText('Decisions only');
  }
  await expect(connection(page, 'OpenAI')).toContainText('Not connected');
  await expect(connection(page, 'TypeSafe')).toHaveCount(0);
  await page.getByRole('combobox', { name: 'Meeting judge type' }).click();
  await page.getByRole('option', { name: 'Dedicated decision model' }).click();
  await chooseModel(page, 'Meeting judge model', /Jev/);
  await page.getByRole('button', { name: 'Save meeting default' }).click();
  await expect(page.getByText('Saved for new meetings', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: /Meeting judge model: Jev/ })).toBeVisible();
  await expect(row('TypeSafe')).toContainText('Decisions only');
  await row('OpenAI').getByRole('button', { name: 'Remove key' }).click();
  await row('OpenAI').getByRole('button', { name: 'Confirm removal' }).click();
  await expect(row('OpenAI')).toHaveCount(0);
  expect((await readConfig(page)).newMeetingJudge).toEqual({
    kind: 'classifier',
    provider: 'typesafe',
    modelId: 'jev-latest',
  });
  expect(await page.content()).not.toContain('fixture-judge-');
  expect(corral.fake?.seen.hostRequests).toHaveLength(0);
  expect(corral.errors).toEqual([]);
});

test.describe('advisor reasoning', () => {
  test.use({ codexLogin: true, reasoningApi: true });
  test('keeps the default and conversation efforts independent across reloads', async ({
    page,
    corral,
  }) => {
    await corral.open('/projects/default');
    await openModels(page);
    await page.getByRole('switch', { name: 'Advisor', exact: true }).click();
    const defaultAdvisor = page.getByRole('button', { name: /^Advisor model:/ });
    const high = page.getByRole('radio', { name: 'High', exact: true });
    await defaultAdvisor.click();
    await high.click();
    await expect(high).toBeChecked();
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 390, height: 844 });
    await defaultAdvisor.scrollIntoViewIfNeeded();
    await expect(defaultAdvisor.getByText('High', { exact: true })).toBeInViewport({ ratio: 1 });
    await page.setViewportSize({ width: 1280, height: 800 });
    await closeSettings(page);
    await page.reload();
    await newConversation(page);
    await requestBox(page).fill('Keep this draft');
    const advisor = page.locator('[data-slot="composer-advisor"]');
    const sessionModel = page
      .locator('[data-slot="advisor-popover"]')
      .getByRole('button', { name: /^Model:/ });
    await advisor.click();
    await sessionModel.click();
    await expect(high).toBeChecked();
    const low = page.getByRole('radio', { name: 'Low', exact: true });
    await low.click();
    await expect(low).toBeChecked();
    await page.reload();
    await expect(requestBox(page)).toHaveValue('Keep this draft');
    await advisor.click();
    await sessionModel.click();
    await expect(low).toBeChecked();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await openModels(page);
    await defaultAdvisor.click();
    await expect(high).toBeChecked();
    expect(corral.fake?.seen.tokens).toHaveLength(0);
    expect(corral.errors).toEqual([]);
  });
});

test('moves the chat API key to Decisions only and retains the judge across a restart', async ({
  page,
  corral,
}) => {
  corral.fake?.addDecisionModels();
  await corral.open('/');
  await openModels(page);
  const openai = connection(page, 'OpenAI');
  await openai.getByRole('button', { name: 'Connect: OpenAI', exact: true }).click();
  const dialog = sheet(page);
  await dialog.getByRole('button', { name: 'API key', exact: true }).click();
  await expect(dialog.getByRole('tab', { name: 'Decisions only' })).toBeVisible();
  await dialog.getByLabel('API key', { exact: true }).fill('fixture-chat-to-judge');
  await dialog.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(foundModels(dialog)).toContainText('Test A');
  await dialog.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(page.locator('[data-settings-screen]')).toHaveCount(0);
  await openModels(page);
  const judge = page.getByRole('form', { name: 'OpenAI decision key' });
  await judge.getByRole('button', { name: 'Move to Decisions only' }).click();
  await expect(openai).toContainText('API key · 3 models');
  await judge.getByRole('button', { name: 'Confirm move' }).click();
  await expect(openai).toContainText('Not connected');
  await expect(judge).toContainText('Decisions only');
  await page.goto('about:blank');
  await corral.restart();
  await corral.open('/settings/models');
  await expect(judge).toContainText('Decisions only');
  await expect(openai).toContainText('Not connected');
  const choices = await page.evaluate(async () => (await fetch('/api/v1/meeting-judges')).json());
  expect(choices).toMatchObject([
    { judge: { kind: 'classifier', provider: 'openai', modelId: 'gpt-6-luna' } },
  ]);
  expect(await page.content()).not.toContain('fixture-chat-to-judge');
  expect(JSON.stringify(await readConfig(page))).not.toContain('fixture-chat-to-judge');
  expect(corral.errors).toEqual([]);
});

test('a model switched off from a connection can be restored there after restart', async ({
  page,
  corral,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await corral.open('/settings/models');
  await signInOpenAI(page);
  await page.reload();
  const openai = connection(page, 'OpenAI');
  await expect(openai).toContainText('Subscription · 2 models');
  await expand(openai);
  const first = openai.getByRole('switch', { name: 'Use Test A' });
  const second = openai.getByRole('switch', { name: 'Use Test B' });
  await first.focus();
  await first.press('ArrowDown');
  await expect(second).toBeFocused();
  await second.press('Space');
  await expect(second).not.toBeChecked();
  await expect(first).toBeChecked();
  await expect(openai).toContainText('1 of 2 enabled');
  const list = openai.getByRole('list', { name: 'Models of OpenAI' });
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await expect
      .poll(() =>
        list.evaluate((el) => {
          const bounds = el.getBoundingClientRect();
          const name = el.querySelector('[title="Test B"]')?.getBoundingClientRect();
          return (
            el.scrollWidth <= el.clientWidth &&
            !!name &&
            name.width >= 48 &&
            name.left >= bounds.left &&
            name.right <= bounds.right
          );
        }),
      )
      .toBe(true);
  }
  await page.goto('about:blank');
  await corral.restart();
  await corral.open('/settings/models');
  await expand(openai);
  await expect(first).toBeChecked();
  await expect(second).not.toBeChecked();
  await expect(openai.getByRole('button', { name: 'Add Test B to favorites' })).toBeDisabled();
  await second.click();
  await expect(second).toBeChecked();
  await expect(openai.getByRole('button', { name: 'Add Test B to favorites' })).toBeEnabled();
  await expect(openai).toContainText('Subscription · 2 models');
  expect((await readConfig(page)).disabledModels).toEqual([]);
  expect(corral.errors).toEqual([]);
});

test('an API key typed under Models runs live, is never shown, and can be removed', async ({
  page,
  corral,
}) => {
  corral.fake?.answerWith('Answer with an entered key.');
  await corral.open('/');
  await openModels(page);
  const openai = connection(page, 'OpenAI');
  await openai.getByRole('button', { name: 'Connect: OpenAI', exact: true }).click();
  const dialog = sheet(page);
  await dialog.getByRole('button', { name: 'API key', exact: true }).click();
  const key = dialog.getByLabel('API key', { exact: true });
  await key.fill('sk-e2e-entered-secret');
  await expect(key).toHaveAttribute('type', 'password');
  await dialog.getByRole('button', { name: 'Show API key', exact: true }).click();
  await expect(key).toHaveAttribute('type', 'text');
  await dialog.getByRole('button', { name: 'Hide API key', exact: true }).click();
  await expect(key).toHaveAttribute('type', 'password');
  await dialog.getByRole('button', { name: 'Connect', exact: true }).click();
  // The key field gives way to the models the key reaches; the key is not kept in the page.
  await expect(foundModels(dialog)).toContainText('Test B (API only)');
  await expect(dialog.getByLabel('API key')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(page.locator('[data-settings-screen]')).toHaveCount(0);
  await expect(requestBox(page)).toBeFocused();
  await openModels(page);
  await expect(openai).toContainText('API key · 3 models');
  expect(await page.content()).not.toContain('sk-e2e-entered-secret');

  await page.getByRole('button', { name: 'Close settings', exact: true }).click();
  await chat(page);
  await answer(page, 'Answer with an entered key.');
  expect(corral.fake?.seen.tokens.every((token) => token === 'sk-e2e-entered-secret')).toBe(true);

  await openModels(page);
  await expand(openai);
  const disconnect = openai.getByRole('button', { name: 'Disconnect OpenAI', exact: true });
  await expect(disconnect).toBeInViewport({ ratio: 1 });
  await disconnect.click();
  await expect(openai).toContainText('Not connected');
  expect(corral.errors).toEqual([]);
});

test('opening a connection from the keyboard keeps the focused row and its actions in view with reduced motion', async ({
  page,
  corral,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await corral.open('/settings/models');
  await signInOpenAI(page);
  await page.reload();
  const openai = connection(page, 'OpenAI');
  await expect(openai).toContainText('Subscription · 2 models');
  await openai.getByRole('button', { expanded: false }).press('Enter');
  await expect(
    openai.getByRole('button', { name: 'Disconnect OpenAI', exact: true }),
  ).toBeInViewport({ ratio: 1 });
  const toggle = openai.getByRole('button', { expanded: true });
  await expect(toggle).toBeFocused();
  await expect(toggle).toBeInViewport({ ratio: 1 });
  expect(corral.errors).toEqual([]);
});

test.describe('a keyless OpenAI-compatible endpoint', () => {
  test.use({ compatibleEndpoint: true });

  test('shows the endpoint and runs live without a key', async ({ page, corral }) => {
    corral.endpoint?.setReply(() => 'Answer from the local model.');
    await corral.open('/');
    await openModels(page);
    const local = connection(page, 'Local server');
    await expect(local).toContainText('No key · 1 model');
    // Nothing to sign in to or connect: no key field, no Connect, no Disconnect.
    await expect(page.getByRole('button', { name: 'Connect: Local server' })).toHaveCount(0);
    await expand(local);
    await expect(local).toContainText(new URL(corral.endpoint?.baseUrl ?? '').host);
    await expect(local.getByLabel('API key')).toHaveCount(0);
    await expect(local.getByRole('button', { name: /^Disconnect/ })).toHaveCount(0);
    await expect(local.getByRole('switch', { name: 'Use llama3.2', exact: true })).toBeChecked();
    await expect(local.getByRole('button', { name: 'Add llama3.2 to favorites' })).toBeEnabled();

    await page.getByRole('button', { name: 'Close settings', exact: true }).click();
    await chat(page);
    await answer(page, 'Answer from the local model.');
    expect(corral.endpoint?.authorizations.every((a) => a === 'Bearer no-key')).toBe(true);
    expect(corral.errors).toEqual([]);
  });
});

test.describe('editing models on the Models page', () => {
  test('an endpoint key stays out of config and is sent again after a partial save', async ({
    page,
    corral,
  }) => {
    await corral.open('/settings/models');
    const dialog = await openAddressFace(page);
    await field(dialog, 'Name').fill('Hive');
    await field(dialog, 'Address').fill('https://models.example.test/v1');
    const key = dialog.getByLabel('API key', { exact: true });
    await expect(key).toHaveAttribute('type', 'password');
    await key.fill('fixture-inline-key');
    await dialog.getByRole('button', { name: 'Show API key', exact: true }).click();
    await expect(key).toHaveAttribute('type', 'text');
    await dialog.getByRole('button', { name: 'Hide API key', exact: true }).click();
    await expect(key).toHaveAttribute('type', 'password');
    let failOnce = true;
    await page.route('**/model-auth/hive/api-key', async (route) => {
      if (failOnce) {
        failOnce = false;
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({
            error: { code: 'COMMAND_NOT_SUPPORTED', message: 'fixture key store unavailable' },
          }),
        });
      } else await route.continue();
    });
    await dialog.getByRole('button', { name: 'Connect', exact: true }).click();
    // The address is saved; the key is not, and the face says so where it happened.
    await expect(dialog.getByRole('alert')).toContainText('fixture key store unavailable');
    const stored = await readConfig(page);
    expect(stored.modelProviders[0].id).toBe('hive');
    expect(stored.modelProfiles.every((p: { provider: string }) => p.provider === 'openai')).toBe(
      true,
    );
    expect(JSON.stringify(stored)).not.toContain('fixture-inline-key');
    // A key the server answered about leaves the page; it is typed again and sent on its own.
    await expect(key).toHaveValue('');
    await key.fill('fixture-inline-key');
    await dialog.getByRole('button', { name: 'Connect', exact: true }).click();
    // Saved this time; the address itself is not reachable from the test, and the face says that.
    await expect(dialog.getByRole('alert')).toContainText('Couldn’t reach the address');
    await expect(key).toHaveValue('');
    const again = await readConfig(page);
    expect(again.modelProviders.map((p: { id: string }) => p.id)).toEqual(['hive']);
    expect(JSON.stringify(again)).not.toContain('fixture-inline-key');
    // Once saved, the key has one home, and the saved key never comes back into a field.
    await expect(key).toHaveAttribute('placeholder', 'Leave blank to keep the saved key');
    expect(await page.content()).not.toContain('fixture-inline-key');

    // A new address that never listed its models leaves with the dialog, key and all.
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(connection(page, 'Hive')).toHaveCount(0);
    await expect
      .poll(async () => (await readConfig(page)).modelProviders.map((p: { id: string }) => p.id))
      .toEqual([]);
    expect(corral.errors.filter((e) => !e.includes('503'))).toEqual([]);
  });

  test('an added local connection keeps its models across reloads without creating a profile', async ({
    page,
    corral,
  }) => {
    const ollama = await serveModelList(['llama3.2']);
    try {
      await corral.open('/');
      await signInOpenAI(page);
      const before = await readConfig(page);
      await openModels(page);
      const dialog = await openAddressFace(page);
      await field(dialog, 'Name').fill('Ollama');
      await field(dialog, 'Address').fill(ollama.baseUrl);
      await dialog.getByRole('tab', { name: 'No key', exact: true }).click();
      await dialog.getByRole('button', { name: 'Connect', exact: true }).click();
      await expect(foundModels(dialog)).toContainText('llama3.2');
      await dialog.getByRole('button', { name: 'Done', exact: true }).click();
      const local = connection(page, 'Ollama');
      await expect(local).toContainText('No key · 1 model');
      await expand(local);
      const model = local.getByRole('switch', { name: 'Use llama3.2', exact: true });
      await expect(model).toBeChecked();
      const saved = await readConfig(page);
      expect(saved.modelProfiles).toEqual(before.modelProfiles);
      // The address's models are fetched, not written into the workspace.
      expect(saved.modelProviders).toMatchObject([{ id: 'ollama', models: [] }]);

      await page.reload();
      await expand(local);
      await expect(model).toBeChecked();
      await expect(local.getByRole('button', { name: 'Add llama3.2 to favorites' })).toBeEnabled();
      await expect(
        local.getByRole('button', { name: /Make a profile|Open profile/, includeHidden: true }),
      ).toHaveCount(0);
      expect(corral.errors).toEqual([]);
    } finally {
      await ollama.close();
    }
  });

  test('an address off this computer over http is refused by field, and nothing changes', async ({
    page,
    corral,
  }) => {
    await corral.open('/settings/models');
    const writes: string[] = [];
    page.on('request', (request) => {
      if (request.method() !== 'GET' && request.url().includes('/api/v1/model'))
        writes.push(`${request.method()} ${new URL(request.url()).pathname}`);
    });
    const dialog = await openAddressFace(page);
    await field(dialog, 'Name').fill('LAN box');
    const address = field(dialog, 'Address');
    await address.fill('http://10.0.0.5/v1');
    await dialog.getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(address).toHaveAttribute('aria-invalid', 'true');
    await expect(address).toHaveAccessibleDescription(
      'Use https, or http only on this computer (localhost, 127.0.0.1).',
    );
    // Leaving with the typed address asks first; discarding it saves nothing.
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByRole('button', { name: 'Discard changes', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(connection(page, 'LAN box')).toHaveCount(0);
    expect(writes).toEqual([]);
    expect((await readConfig(page)).modelProviders).toEqual([]);
    expect(corral.errors).toEqual([]);
  });
});

test('saves and clears the context window from a connection without changing saved profiles', async ({
  page,
  corral,
}) => {
  await corral.open('/settings/models');
  await signInOpenAI(page);
  await page.reload();
  const before = await readConfig(page);
  const openai = connection(page, 'OpenAI');
  await expand(openai);
  const model = openai.getByRole('listitem').filter({ hasText: 'Test A' });
  const context = model.getByRole('button', { name: /^Context window / });
  await expect(context).toHaveAccessibleName('Context window 128,000');
  await context.click();
  const input = page.getByRole('textbox', { name: 'Context window for Test A', exact: true });
  await input.fill('64k');
  await input.press('Enter');
  await expect(context).toHaveAccessibleName('Context window 64,000; the model’s own is 128,000');
  const saved = await readConfig(page);
  expect(saved.modelContextWindows).toEqual([
    { provider: 'openai', model: 'gpt-test-a', contextWindow: 64_000 },
  ]);
  expect(saved.modelProfiles).toEqual(before.modelProfiles);

  await page.reload();
  await expand(openai);
  await context.click();
  await expect(input).toHaveValue('64000');
  await page.getByRole('button', { name: 'Clear', exact: true }).click();
  await expect(context).toHaveAccessibleName('Context window 128,000');
  const cleared = await readConfig(page);
  expect(cleared.modelContextWindows).toEqual([]);
  expect(cleared.modelProfiles).toEqual(before.modelProfiles);
  expect(corral.errors).toEqual([]);
});

test('endpoint renaming keeps original model metadata', async ({ page, corral }) => {
  const local = await serveModelList(['fixture-model']);
  try {
    await corral.open('/settings/models');
    await page.evaluate(async (baseUrl) => {
      const { csrfToken } = await (await fetch('/api/v1/session')).json();
      const config = await (await fetch('/api/v1/model-config')).json();
      const result = await fetch('/api/v1/model-config', {
        method: 'PUT',
        headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
        body: JSON.stringify({
          revision: config.revision,
          modelProfiles: config.modelProfiles,
          modelProviders: [
            {
              id: 'original',
              name: 'Local',
              baseUrl,
              access: 'none',
              models: [
                {
                  id: 'fixture-model',
                  name: 'Metadata',
                  contextWindow: 128000,
                  maxOutput: 8192,
                  reasoning: true,
                  imageInput: true,
                },
              ],
            },
          ],
        }),
      });
      if (!result.ok) throw new Error('fixture save failed');
    }, local.baseUrl);
    await page.reload();
    const row = connection(page, 'Local');
    await expand(row);
    await row.getByRole('button', { name: 'Edit address', exact: true }).click();
    const dialog = sheet(page);
    await field(dialog, 'Name').fill('Renamed');
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(foundModels(dialog)).toContainText('Metadata');
    await dialog.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(connection(page, 'Renamed')).toBeVisible();
    const saved = await readConfig(page);
    expect(saved.modelProviders).toHaveLength(1);
    expect(saved.modelProviders[0]).toMatchObject({
      id: 'original',
      name: 'Renamed',
      models: [
        {
          id: 'fixture-model',
          name: 'Metadata',
          contextWindow: 128000,
          maxOutput: 8192,
          reasoning: true,
          imageInput: true,
        },
      ],
    });
  } finally {
    await local.close();
  }
});

test('slow OAuth status reads do not overlap or starve the completed login', async ({
  page,
  corral,
}) => {
  await corral.open('/settings/models');
  await connection(page, 'OpenAI')
    .getByRole('button', { name: 'Connect: OpenAI', exact: true })
    .click();
  const dialog = sheet(page);
  await dialog.getByRole('button', { name: 'Subscription', exact: true }).click();
  await expect(dialog.getByRole('link', { name: 'Open sign-in page' })).toBeVisible();
  let pending = 0,
    peak = 0;
  await page.route('**/api/v1/model-auth', async (route) => {
    pending++;
    peak = Math.max(peak, pending);
    try {
      await new Promise((resolve) => setTimeout(resolve, 1900));
      const response = await route.fetch();
      await route.fulfill({ response });
    } catch {
      /* The test context may close while an old broken poll is still outstanding. */
    } finally {
      pending--;
    }
  });
  await page.evaluate(async (redirect) => {
    const { csrfToken } = await (await fetch('/api/v1/session')).json();
    const response = await fetch('/api/v1/model-auth/openai/login/callback', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
      body: JSON.stringify({ url: redirect }),
    });
    if (!response.ok) throw new Error('fixture OAuth callback failed');
  }, FAKE_REDIRECT_OK);
  // The dialog follows the finished sign-in to the models it made usable.
  await expect(foundModels(dialog)).toContainText('Test A', { timeout: 9000 });
  expect(peak).toBe(1);
});

test('connecting the first model returns to the selected project draft without starting a conversation', async ({
  page,
  corral,
}) => {
  const local = await serveModelList(['local-writer']);
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await corral.open('/projects/default');
    const home = page.url();
    const card = page.getByTestId('project-request');
    const draft = card.getByRole('textbox', { name: 'First request', exact: true });
    const connect = card.getByRole('link', { name: 'Connect a model', exact: true });
    const created: string[] = [];
    page.on('request', (request) => {
      const path = new URL(request.url()).pathname;
      if (request.method() === 'POST' && /^\/api\/v1\/(sessions|runs)$/.test(path))
        created.push(path);
    });
    await draft.fill('Keep this sentence unchanged.');
    await draft.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(5, 18));
    await connect.click();
    const dialog = await openAddressFace(page);
    await field(dialog, 'Name').fill('Local writer');
    await field(dialog, 'Address').fill(local.baseUrl);
    await dialog.getByRole('tab', { name: 'No key', exact: true }).click();
    await dialog.getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(foundModels(dialog)).toContainText('local-writer');
    await dialog.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(page).toHaveURL(home);
    await expect(connect).toHaveCount(0);
    await expect(card.getByRole('button', { name: 'Link folder', exact: true })).toBeFocused();
    await expect(draft).toHaveValue('Keep this sentence unchanged.');
    expect(
      await draft.evaluate((node: HTMLTextAreaElement) => [node.selectionStart, node.selectionEnd]),
    ).toEqual([5, 18]);
    expect(created).toEqual([]);
    expect(corral.server.coordinator.listRuns()).toHaveLength(0);
    expect(corral.errors).toEqual([]);
  } finally {
    await local.close();
  }
});
