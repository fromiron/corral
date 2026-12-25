import { fileURLToPath } from 'node:url';
import { agentConfig, runRequest } from '@corral/testkit';
import type { Page } from '@playwright/test';
import {
  closeSettings,
  modelSettingsGroup,
  newConversation,
  openCompareModels,
  requestBox,
} from '../workbench.ts';
import { expect, test } from './harness.ts';

test.use({ live: true, codexLogin: true });

async function post<T>(page: Page, path: string, body: unknown): Promise<T> {
  return page.evaluate(
    async ({ path, body }) => {
      const { csrfToken } = await (await fetch('/api/v1/session')).json();
      const res = await fetch(`/api/v1${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(`${path}: ${res.status}`);
      return res.json();
    },
    { path, body },
  );
}

for (const changed of [false, true]) {
  test(
    changed
      ? 'holds the first project request if the saved ACP model differs'
      : 'sends the first project request once with the searched ACP model without native profiles',
    async ({ page, corral }) => {
      await corral.open('/');
      const { agentId } = await post<{ agentId: string }>(page, '/external-agents', {
        name: 'Project driver · High',
        preset: 'custom',
        command: [
          process.execPath,
          fileURLToPath(
            new URL('../../../../packages/adapter-acp/test/acp-fixture.mjs', import.meta.url),
          ),
        ],
      });
      await post(page, `/external-agents/${agentId}/discover-catalog`, {});
      if (changed) {
        await page.route('**/api/v1/sessions/*', (route) => {
          if (route.request().method() !== 'PATCH') return route.continue();
          const patch = route.request().postDataJSON();
          patch.choice.externalAgent.config.model.value = 'default';
          return route.continue({ postData: JSON.stringify(patch) });
        });
      } else {
        await page.route('**/api/v1/model-profiles', (route) => route.fulfill({ json: [] }));
      }
      await page.goto(`${corral.server.url}/projects/default`);
      const first = page.getByTestId('project-request');
      const draft = '@say Project answer';
      await first.getByRole('textbox', { name: 'First request' }).fill(draft);
      const model = first.getByRole('button', { name: /^Model: / });
      await model.click();
      const search = page.getByRole('combobox', { name: 'Search models' });
      await search.fill('hig');
      await expect(page.getByRole('option')).toHaveCount(1);
      await page.getByRole('option', { name: /^High, Project driver/ }).click();
      await expect(model).toHaveAccessibleName('Model: High');
      await search.press('Escape');
      await first.getByRole('button', { name: 'Send', exact: true }).click();
      const { coordinator } = corral.server;
      if (changed) {
        await expect(page.getByText(/Review the draft before sending/)).toBeVisible();
        await expect(requestBox(page)).toHaveValue(draft);
        expect(coordinator.listRuns()).toHaveLength(0);
      } else {
        await expect.poll(() => coordinator.listRuns().map((r) => r.status)).toEqual(['succeeded']);
        const [run] = coordinator.listRuns();
        expect(run && coordinator.getRunSnapshot(run.runId)?.main).toMatchObject({
          externalAgentId: agentId,
          externalAgentConfig: { model: { configId: 'model', value: 'high' } },
        });
        await expect(requestBox(page)).toHaveValue('');
      }
      expect(corral.errors).toEqual([]);
    },
  );
}

test('saves separate ACP model and effort choices for a participant and the secretary', async ({
  page,
  corral,
}) => {
  await corral.open('/');
  const { agentId } = await post<{ agentId: string }>(page, '/external-agents', {
    preset: 'custom',
    name: 'Meeting driver',
    command: [
      process.execPath,
      fileURLToPath(
        new URL('../../../../packages/adapter-acp/test/catalog-worker.mjs', import.meta.url),
      ),
    ],
  });
  await post(page, `/external-agents/${agentId}/check`, {});
  await post(page, `/external-agents/${agentId}/discover-catalog`, {});
  await page.goto(`${corral.server.url}/projects/default`);
  await page.getByRole('button', { name: 'New meeting', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Create a meeting' });
  await dialog.getByRole('button', { name: 'Remove participant 3', exact: true }).click();
  for (const [label, name, level] of [
    ['Participant 1 model', 'Alpha', 'low'],
    ['Secretary model', 'Beta', 'max'],
  ] as const) {
    const field = dialog.getByRole('button', { name: new RegExp(`^${label}:`) });
    await field.click();
    await page
      .getByRole('listbox', { name: label, exact: true })
      .getByRole('option', { name: new RegExp(`^${name},`) })
      .click();
    await expect(field).toContainText(name);
    await expect(field).toHaveAttribute('aria-expanded', 'true');
    const picker = page.getByRole('dialog', { name: label, exact: true });
    const effort = picker.getByRole('radio', { name: level, exact: true });
    await effort.click();
    await expect(effort).toBeChecked();
    await expect(effort).toBeFocused();
    await picker.getByRole('combobox', { name: 'Search models' }).press('Escape');
    await expect(picker).toBeHidden();
  }
  await dialog.getByRole('button', { name: 'Create meeting', exact: true }).click();
  await expect(page).toHaveURL(/\/sessions\/session_/);
  const response = await page.request.get(
    new URL(`/api/v1${new URL(page.url()).pathname}/meeting`, page.url()).href,
  );
  expect(response.ok()).toBeTruthy();
  const { config } = await response.json();
  expect(config.participants[0].externalAgent).toEqual({
    agentId,
    config: {
      model: { configId: 'model', value: 'alpha' },
      reasoning: { configId: 'effort', value: 'low' },
    },
  });
  expect(config.participants[1].externalAgent).toBeUndefined();
  expect(config.secretary.externalAgent).toEqual({
    agentId,
    config: {
      model: { configId: 'model', value: 'beta' },
      reasoning: { configId: 'effort', value: 'max' },
    },
  });
  expect(corral.errors).toEqual([]);
});

test('ACP selection explains host access at narrow width and preserves the draft on return to Pi', async ({
  page,
  corral,
}) => {
  await corral.open('/');
  await post(page, '/external-agents', {
    preset: 'custom',
    name: 'Unprobed runner',
    command: ['unprobed-runner'],
  });
  await newConversation(page);
  await page.setViewportSize({ width: 360, height: 740 });
  const box = requestBox(page);
  await box.fill('Keep this draft');
  const model = page.getByRole('button', { name: /^Model: / });
  const limits = page.getByRole('button', { name: /^Check remaining limits for / });
  await expect(limits).toBeVisible();
  await model.press('Enter');
  const search = page.getByRole('combobox', { name: 'Search models' });
  const reasoning = page.getByRole('radiogroup', { name: 'Reasoning effort' });
  await expect(reasoning).toBeVisible();
  await search.press('End');
  const panel = page.getByRole('dialog', { name: 'Model settings' });
  const note = panel.getByText(/may access files outside the worktree/i);
  const scope = panel.getByRole('button', { name: 'Execution scope' });
  await expect(scope).toHaveAttribute('aria-expanded', 'false');
  await expect(note).toBeInViewport({ ratio: 1 });
  expect(
    await note.evaluate(
      (el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight,
    ),
  ).toBe(true);
  await expect(panel.getByRole('option', { name: /^Unprobed runner/ })).toContainText(
    'Not checked',
  );
  await scope.focus();
  await scope.press('Enter');
  await expect(panel.getByText(/no Corral sandbox/i)).toBeInViewport();
  await scope.press('Enter');
  await search.focus();
  await search.press('Enter');
  await expect(model).toHaveAccessibleName('Model: Unprobed runner');
  await expect(model).toHaveAccessibleDescription(/no Corral sandbox/i);
  await expect(reasoning).toBeHidden();
  await expect(limits).toBeHidden();
  await search.press('Home');
  await search.press('Enter');
  await expect(reasoning).toBeVisible();
  await expect(note).toHaveCount(0);
  await expect(limits).toBeVisible();
  await expect(model).not.toHaveAccessibleDescription(/sandbox/i);
  await search.press('Escape');
  await expect(model).toBeFocused();
  await expect(box).toHaveValue('Keep this draft');
  await model.click();
  const runner = panel.getByRole('option', { name: /^Unprobed runner/ });
  // The menu grows as it opens: aim once the row stands still, and the note must not move it.
  let top = Number.NaN;
  await expect
    .poll(async () => {
      const before = top;
      top = (await runner.boundingBox())?.y ?? Number.NaN;
      return top === before;
    })
    .toBe(true);
  await runner.hover();
  await expect(note).toBeInViewport({ ratio: 1 });
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
  await page.mouse.down();
  await page.mouse.up();
  await expect(model).toHaveAccessibleName('Model: Unprobed runner');
  await expect(box).toHaveValue('Keep this draft');
  expect(corral.errors).toEqual([]);
});

test('keeps ACP reasoning independent for each comparison choice', async ({ page, corral }) => {
  await corral.open('/');
  const { agentId } = await post<{ agentId: string }>(page, '/external-agents', {
    preset: 'custom',
    name: 'Comparison driver',
    command: [
      process.execPath,
      fileURLToPath(
        new URL('../../../../packages/adapter-acp/test/catalog-worker.mjs', import.meta.url),
      ),
    ],
  });
  await post(page, `/external-agents/${agentId}/discover-catalog`, {});
  await newConversation(page);
  await requestBox(page).fill('Compare these two.');
  await openCompareModels(page);
  const dialog = page.getByRole('dialog', { name: 'Compare models', exact: true });
  const field = dialog.getByRole('button', { name: /^Model 1:/ });
  await field.click();
  await page.getByRole('option', { name: /^Alpha,/ }).click();
  await expect(field).toHaveAttribute('aria-expanded', 'true');
  const selector = page.getByRole('dialog', { name: 'Model 1', exact: true });
  const effort = selector.getByRole('radio', { name: 'high', exact: true });
  await effort.click();
  await expect(effort).toBeChecked();
  await expect(effort).toBeFocused();
  await selector.getByRole('combobox', { name: 'Search models' }).press('Escape');
  await expect(selector).toBeHidden();
  await dialog.getByRole('button', { name: /^Model 2:/ }).click();
  const second = page.getByRole('dialog', { name: 'Model 2', exact: true });
  await expect(second.getByRole('radio', { name: /^high$/i, checked: true })).toHaveCount(0);
  expect(corral.errors).toEqual([]);
});

test('an unchecked connection stays unchecked from Settings to the conversation model picker', async ({
  page,
  corral,
}) => {
  await corral.open('/');
  await post(page, '/external-agents', {
    preset: 'custom',
    name: 'Offline runner',
    command: ['offline-runner'],
  });
  await page
    .getByTestId('app-sidebar')
    .getByRole('button', { name: 'Settings', exact: true })
    .click();
  await page.getByRole('link', { name: 'Models', exact: true }).click();
  const connections = await modelSettingsGroup(page, 'Connections');
  const row = connections.getByRole('article', { name: /Offline runner/ });
  await row.getByRole('button', { expanded: false }).press('Enter');
  await expect(row).toContainText('Not checked');
  await expect(row).toContainText('Internal model requests');
  await closeSettings(page);
  await newConversation(page);
  const model = page.getByRole('button', { name: /^Model: / });
  await model.click();
  const picker = page.getByRole('dialog', { name: 'Model settings' });
  const runner = picker.getByRole('option', { name: /^Offline runner/ });
  await runner.hover();
  const warning = picker.getByText(/may access files outside the worktree/i);
  await expect(warning).toBeVisible();
  await expect(runner).toContainText('Not checked');
  await runner.click();
  await expect(model).toHaveAccessibleName('Model: Offline runner');
  await expect(model).toHaveAccessibleDescription(/no Corral sandbox/i);
  await expect(page.getByRole('button', { name: /^Check remaining limits for / })).toBeHidden();
  expect(corral.errors).toEqual([]);
});

for (const protocol of ['v1', 'v2'] as const) {
  test(`ACP ${protocol} keeps a skill grandchild's messages separate from its parentage`, async ({
    corral,
    page,
  }, testInfo) => {
    await corral.open('/');
    const { agentId } = await post<{ agentId: string }>(page, '/external-agents', {
      name: 'Reported collaboration',
      preset: 'custom',
      command: [
        process.execPath,
        fileURLToPath(
          new URL('../../../../packages/adapter-acp/test/acp-fixture.mjs', import.meta.url),
        ),
      ],
      protocolPreference: protocol,
      environment: [{ name: 'ACP_FIXTURE_CAPS', value: protocol }],
    });
    const {
      session: { sessionId },
    } = await post<{ session: { sessionId: string } }>(page, '/sessions', {
      projectId: 'default',
      title: 'Release checks',
    });
    const brief = 'Coordinate the release checks';
    const started = corral.server.coordinator.startRun(
      runRequest({
        commandId: 'release-checks',
        sessionId,
        mode: 'live',
        permissionMode: 'accept_checks',
        input: { brief, criteria: ['Check the report.'] },
        main: agentConfig({
          name: 'Lead',
          externalAgentId: agentId,
          prompt: protocol === 'v2' ? '@nested-sessions-many' : '@nested\n@say finished',
          allowedWorkTools: [],
          allowedCollaborationTools: [],
        }),
      }),
    );
    if (!started.runId) throw new Error(JSON.stringify(started.receipt.error));
    const runId = started.runId;
    await post(page, `/sessions/${sessionId}/entries`, {
      intent: 'next',
      text: brief,
      state: 'started',
      runId,
    });
    await expect
      .poll(() => corral.server.coordinator.getSnapshot(runId).projection.status)
      .toBe('succeeded');
    const { projection } = corral.server.coordinator.getSnapshot(runId);
    expect(projection.executionOrder).toHaveLength(1);
    const [lead] = Object.values(projection.executions);
    expect(Object.keys(lead?.reportedAgents ?? {})).toHaveLength(protocol === 'v2' ? 4 : 2);
    expect(JSON.stringify([lead?.reportedAgents, lead?.reportedMessages])).not.toMatch(
      /Private|fork-private|private-skill|orphan|second-fork/,
    );
    await page.setViewportSize({ width: 1440, height: 900 });
    await corral.open(`/sessions/${sessionId}?panel=run&run=${runId}&trace=true`);
    const monitor = page.getByTestId('run-monitor');
    const show = monitor.getByRole('tab', { name: 'Relationships' });
    await show.click({ timeout: 5000 });
    const graph = monitor.getByRole('group', { name: 'Run graph' });
    const nodes = graph.locator('[data-agent-id]');
    await expect(nodes).toHaveCount(protocol === 'v2' ? 5 : 3);
    const skill = graph.getByRole('button', { name: /^Skill 2 ·/ });
    await expect(skill).toHaveAccessibleDescription(
      /Agent 1 → Skill 2.*Skill 2 → Lead.*2 messages/,
    );
    if (protocol === 'v2') {
      await expect(skill).toHaveAccessibleDescription(/Skill 2 → Agent 3.*1 message/);
      await expect(skill).toHaveAccessibleDescription(/Agent 3 → Skill 2.*1 message/);
      const other = graph.getByRole('button', { name: /^Agent 4 ·/ });
      await expect(other).toHaveAccessibleDescription(
        /Agent 3 → Agent 4.*Agent 4 → Lead.*1 message/,
      );
      await expect(other).toHaveAccessibleDescription(/Agent 4 → Skill 2/);
    }
    await expect(graph).not.toContainText(/Private|fork-private|private-skill|orphan/);
    const counts = graph.locator('[data-relationship-message]');
    await expect(counts).toHaveCount(protocol === 'v2' ? 8 : 1);
    expect(
      await counts.evaluateAll((items) => {
        const boxes = items.map((item) => item.getBoundingClientRect());
        return boxes.some((a, i) =>
          boxes
            .slice(i + 1)
            .some(
              (b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top,
            ),
        );
      }),
    ).toBe(false);
    await graph.screenshot({ path: testInfo.outputPath('reported.png'), animations: 'disabled' });
    const direct = graph.getByRole('button', { name: /Skill 2 → Lead.*2 messages/ });
    await direct.focus();
    const reading = graph.locator('[data-relation-label]');
    await expect(reading).toHaveCount(1);
    await expect(reading).toContainText('Lead');
    await direct.press('Enter');
    await page.keyboard.press('Tab');
    await expect(direct).toHaveAttribute('aria-pressed', 'true');
    await expect(reading).toContainText('2 messages');
    await direct.click();
    await expect(direct).toHaveAttribute('aria-pressed', 'false');
    await skill.click();
    const info = page.getByRole('dialog');
    await expect(info).toContainText('Agent 1');
    await expect(info).toContainText('2 messages');
    if (protocol === 'v2') {
      await expect(info.getByText('Check the release notes.')).toBeVisible();
      await expect(info.getByText('Private content')).toBeVisible();
      await expect(info).not.toContainText(/fork-private|private-skill|private-task/);
    } else {
      await expect(info).not.toContainText(/Private content|Details unavailable/);
    }
    await expect(info.getByRole('button')).toHaveCount(1);
    if (protocol === 'v2') {
      await page.keyboard.press('Escape');
      await expect(info).toBeHidden();
      await graph.getByRole('button', { name: /^Agent 1 ·/ }).click();
      await expect(info.getByText('Check the release build.')).toBeVisible();
      const close = info.getByRole('button', { name: 'Close quick information' });
      await close.focus();
      await page.keyboard.press('Tab');
      await expect(info.getByText('Tool activity')).toBeInViewport();
      const end = info.getByText('Truncated', { exact: true });
      await expect(end).not.toBeInViewport();
      await page.keyboard.press('End');
      await expect(end).toBeInViewport();
      await expect(info.getByRole('heading', { name: 'Agent 1' })).toBeInViewport();
      await expect(close).toBeInViewport();
      await expect(info).not.toContainText('After cancellation.');
    }
    await page.reload();
    await show.click();
    await graph.getByRole('button', { name: 'List', exact: true }).click();
    await expect(graph.locator('[data-graph-pane]')).toBeHidden();
    await expect(graph.getByRole('button', { name: 'Skill 2', exact: true })).toBeVisible();
    await expect(
      graph.getByText('Reported by the external agent', { exact: true }).first(),
    ).toBeVisible();
    await expect(graph).toContainText('2 messages');
    await graph.getByRole('button', { name: 'Map', exact: true }).click();
    await expect(graph.locator('[data-graph-pane]')).toBeVisible();
    await expect(direct).toBeVisible();
    expect(corral.errors).toEqual([]);
  });
}

for (const language of ['en', 'ko'] as const) {
  const ko = language === 'ko';
  for (const failure of [false, true]) {
    test(`ACP ${failure ? 'crash' : 'reported work'} stays legible in ${language}`, async ({
      corral,
      page,
    }, testInfo) => {
      await page.addInitScript((locale) => localStorage.setItem('corral:locale', locale), language);
      await corral.open('/');
      const { agentId } = await post<{ agentId: string }>(page, '/external-agents', {
        name: ko ? '로컬 에이전트' : 'Local agent',
        preset: 'custom',
        command: [
          process.execPath,
          fileURLToPath(
            new URL('../../../../packages/adapter-acp/test/acp-fixture.mjs', import.meta.url),
          ),
        ],
      });
      const {
        session: { sessionId },
      } = await post<{ session: { sessionId: string } }>(page, '/sessions', {
        projectId: 'default',
        title: ko ? '릴리스 노트 검토' : 'Release notes review',
      });
      const brief = ko
        ? '릴리스 노트와 변경 기록을 대조해 줘.'
        : 'Compare the release notes with the changelog.';
      const prompt = failure
        ? '@die'
        : [
            '@tool read notes.md',
            '@tool read changelog.md',
            '@tool execute verify',
            '@tool edit notes.md',
            ko
              ? '@say 릴리스 노트의 변경 사항을 대조했습니다.'
              : '@say I compared the changes in the release notes.',
          ].join('\n');
      const started = corral.server.coordinator.startRun(
        runRequest({
          commandId: 'release-notes',
          sessionId,
          mode: 'live',
          permissionMode: 'accept_checks',
          input: { brief, criteria: ['Report verified changes.'] },
          main: agentConfig({
            name: ko ? '리뷰어' : 'Reviewer',
            externalAgentId: agentId,
            prompt,
            allowedWorkTools: ['read_file', 'write_file'],
            allowedCollaborationTools: [],
          }),
        }),
      );
      if (!started.runId) throw new Error(JSON.stringify(started.receipt.error));
      const runId = started.runId;
      await post(page, `/sessions/${sessionId}/entries`, {
        intent: 'next',
        text: brief,
        state: 'started',
        runId,
      });
      await expect
        .poll(() => corral.server.coordinator.getSnapshot(runId).projection.status, {
          timeout: 15000,
        })
        .toBe(failure ? 'interrupted' : 'succeeded');
      await page.setViewportSize({ width: 1440, height: 900 });
      const address = failure
        ? `/sessions/${sessionId}`
        : `/sessions/${sessionId}?panel=run&run=${runId}&trace=true`;
      await corral.open(address);
      const monitor = page.getByTestId('run-monitor');
      if (!failure) {
        await expect(monitor).toBeVisible();
        const usage = monitor.getByTestId('trace-usage');
        const rows = usage.locator('[data-trace-usage-agent]');
        await expect(rows).toHaveCount(1);
        await expect(rows.first()).toContainText('5');
        const ledger = monitor.getByTestId('run-record');
        const reported = ko ? '에이전트 보고' : 'Agent-reported';
        const read = ko ? '읽기' : 'Read';
        const first = ledger.getByRole('button', { name: new RegExp(`${read} 1/2 · ${reported}`) });
        const second = ledger.getByRole('button', {
          name: new RegExp(`${read} 2/2 · ${reported}`),
        });
        await expect(first).toHaveCount(1);
        await expect(second).toHaveCount(1);
        for (const button of [first, second]) {
          await button.press('Enter');
          const inspector = monitor.getByTestId('trace-call');
          const key = await button.locator('..').getAttribute('data-trace-call');
          if (!key) throw new Error('Missing recorded call');
          await expect(inspector).toHaveAttribute('data-trace-call-detail', key);
          await expect(inspector).toContainText(reported);
          await expect(inspector).not.toContainText('external_read');
          await expect(inspector).not.toContainText('notes.md');
          await expect(inspector).not.toContainText(runId);
        }
        const runInfo = monitor.getByRole('button', {
          name: ko ? '실행 정보' : 'Run info',
          exact: true,
        });
        await runInfo.focus();
        await page.keyboard.press('Enter');
        const meta = monitor.locator('[data-run-meta]');
        const id = meta.getByText(runId, { exact: true });
        await expect(id).toBeHidden();
        await meta.locator('summary').press('Enter');
        await expect(id).toBeVisible();
        await expect(
          meta.getByRole('button', { name: ko ? '실행 ID 복사' : 'Copy run ID' }),
        ).toBeVisible();
        await meta.locator('summary').press('Enter');
        for (const section of ['reads', 'commands']) {
          const button = monitor
            .locator(`[data-run-info="${section}"]`)
            .getByRole('button')
            .first();
          await button.focus();
          if ((await button.getAttribute('aria-expanded')) !== 'true')
            await page.keyboard.press('Enter');
          await expect(button).toHaveAttribute('aria-expanded', 'true');
        }
      }
      const chat = page.getByTestId('chat-timeline');
      if (failure) {
        await expect(chat).toContainText(
          ko
            ? '외부 에이전트가 예기치 않게 종료되었습니다.'
            : 'The external agent stopped unexpectedly.',
        );
        await expect(chat).not.toContainText(
          ko ? '에이전트 작업자가 멈춤' : 'Agent worker stopped',
        );
        await expect(
          chat.locator('details').filter({ hasText: 'acp_worker_lost' }),
        ).not.toHaveAttribute('open');
      } else {
        await expect(monitor.locator('[data-run-info="reads"]')).toContainText(
          ko ? '에이전트 보고: 읽기 2회 · 쓰기 1회' : 'Agent reported 2 reads · 1 write',
        );
        await expect(monitor.locator('[data-run-info="commands"]')).toContainText(
          ko ? '에이전트 보고: 명령 1회' : 'Agent reported 1 command',
        );
      }
      await page.evaluate(() => document.fonts.ready);
      for (const width of [1440, 1080, 390]) {
        await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
        if (!failure) await monitor.locator('[data-run-info="commands"]').scrollIntoViewIfNeeded();
        await expect(failure ? chat : monitor).toBeVisible();
        await page.screenshot({
          path: testInfo.outputPath(`${failure ? 'crash' : 'work'}-${language}-${width}.png`),
        });
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        ).toBe(true);
      }
      if (!failure) {
        const tab = monitor.getByRole('tab', {
          name: ko ? /^이벤트 \d+$/ : /^Events \d+$/,
        });
        const close = monitor.getByRole('button', {
          name: ko ? '상세 닫기' : 'Close details',
          exact: true,
        });
        await close.focus();
        await page.keyboard.press('Enter');
        await tab.focus();
        await page.keyboard.press('Enter');
        await expect(tab).toHaveAttribute('aria-selected', 'true');
        await expect(monitor.locator('[data-run-workspace-view="events"]')).toBeVisible();
        const trace = monitor.getByRole('tab', { name: ko ? '개요' : 'Overview', exact: true });
        await trace.focus();
        await page.keyboard.press('Enter');
        await expect(trace).toHaveAttribute('aria-selected', 'true');
      }
      await expect(page).toHaveURL(new RegExp(`/sessions/${sessionId}`));
      expect(corral.errors).toEqual([]);
    });
  }
}
