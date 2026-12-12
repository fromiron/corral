import type { WorkSession } from '@corral/core';
import { fauxAssistantMessage } from '@corral/server/testing';
import type { Page } from '@playwright/test';
import { closeSettings, newConversation, openSettings, requestBox } from '../workbench.ts';
import { expect, test } from './harness.ts';

async function queued(page: Page) {
  const id = new URL(page.url()).pathname.split('/').at(-1);
  const result = await page.request.get(new URL(`/api/v1/sessions/${id}`, page.url()).href);
  expect(result.ok()).toBeTruthy();
  const session: WorkSession = await result.json();
  return session.entries.filter((entry) => entry.state === 'queued').map((entry) => entry.text);
}

test.use({ live: true, codexLogin: true, hasTouch: true });

test('a second tab changes the default, not this draft; explicit keys and touch each send once', async ({
  page,
  corral,
}) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  corral.fake?.setResponses([
    async () => {
      await gate;
      return fauxAssistantMessage('Done.');
    },
  ]);
  const peer = await page.context().newPage();
  try {
    await corral.open('/projects/default');
    await peer.goto(page.url());
    await newConversation(page);
    const input = requestBox(page);
    const route = page.locator('[data-slot="composer-route"]');
    const change = page.getByRole('button', { name: 'Change how to send this draft' });
    const send = page.getByRole('button', { name: 'Send', exact: true });
    await expect(change).toHaveCount(0);
    await input.fill('Open the project');
    await input.press('Enter');
    await expect(route).toContainText('Join');
    const run = corral.server.coordinator.listRuns()[0];
    if (!run) throw new Error('No running request');
    const directives = () =>
      Object.values(
        corral.server.coordinator.getSnapshot(run.runId).projection.directives ?? {},
      ).map((item) => item.text);
    await input.fill('Keep this with the current run');
    const settings = await openSettings(peer, 'General');
    const follow = settings.getByRole('combobox', { name: 'When a run is active' });
    await expect(follow).toContainText('Join current run');
    await follow.click();
    await peer.getByRole('option', { name: 'Queue for next run' }).click();
    await settings.getByRole('combobox', { name: 'Send with', exact: true }).click();
    await peer.getByRole('option', { name: 'Ctrl/⌘ + Enter' }).click();
    await closeSettings(peer);
    await expect(change).toHaveAccessibleDescription(/Ctrl\+Shift\+↵/);
    await expect(route).toContainText('Join');
    await input.press('End');
    await input.press('Enter');
    await expect(input).toHaveValue('Keep this with the current run\n');
    await input.evaluate((el) => {
      const key = (extra: KeyboardEventInit) =>
        el.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Enter',
            ctrlKey: true,
            bubbles: true,
            cancelable: true,
            ...extra,
          }),
        );
      el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      key({ isComposing: true });
      el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
      key({ keyCode: 229 });
      key({ repeat: true });
    });
    await expect(input).toHaveValue('Keep this with the current run\n');
    expect(directives()).toEqual([]);
    await input.press('Control+Enter');
    await expect.poll(directives).toEqual(['Keep this with the current run']);
    await expect(route).toContainText('Queue for next run');
    await input.fill('Also review the settings');
    await input.press('Alt+Shift+Enter');
    await expect
      .poll(directives)
      .toEqual(['Keep this with the current run', 'Also review the settings']);
    await expect(input).toHaveValue('');
    await input.fill('Write the release notes');
    await input.press('Control+Enter');
    await expect.poll(() => queued(page)).toEqual(['Write the release notes']);
    await page.setViewportSize({ width: 390, height: 844 });
    const options = page.getByRole('button', { name: 'Next request settings' });
    await options.tap();
    await expect(
      page.getByRole('combobox', { name: 'Permissions in this conversation' }),
    ).toBeVisible();
    await expect(page.getByRole('group', { name: 'Next request settings' })).toContainText(
      'Test A',
    );
    await options.tap();
    await expect(options).toHaveAttribute('aria-expanded', 'false');
    await input.fill('Use the compact layout');
    await change.tap();
    await page.getByRole('menuitemradio', { name: /Join/ }).tap();
    await expect(input).toBeFocused();
    await expect(input).toHaveValue('Use the compact layout');
    await expect(route).toContainText('Join');
    await page.reload();
    await expect(input).toHaveValue('Use the compact layout');
    await expect(route).toContainText('Join');
    await send.tap();
    await expect
      .poll(directives)
      .toEqual([
        'Keep this with the current run',
        'Also review the settings',
        'Use the compact layout',
      ]);
    await expect(input).toHaveValue('');
    await input.fill('Run the release checks');
    await send.tap();
    await expect
      .poll(() => queued(page))
      .toEqual(['Write the release notes', 'Run the release checks']);
    expect(corral.server.coordinator.listRuns()).toHaveLength(1);
    expect(corral.errors).toEqual([]);
  } finally {
    release();
    await peer.close();
  }
});
