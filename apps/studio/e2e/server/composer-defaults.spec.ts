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

test('a second tab changes the send key while steering and queueing keep the draft and send once', async ({
  page,
  corral,
}) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const pendingReply = async () => {
    await gate;
    return fauxAssistantMessage('Done.');
  };
  // Each steering message can interrupt the current reply and start a new model call.
  corral.fake?.setResponses([pendingReply, pendingReply, pendingReply, pendingReply]);
  const peer = await page.context().newPage();
  try {
    await corral.open('/projects/default');
    await peer.goto(page.url());
    await newConversation(page);
    const input = requestBox(page);
    const steer = 'Message the agent working on this request';
    const queue = page.getByRole('button', { name: 'Send as the next request' });
    const queueDescription = 'Send to: after the current run in this conversation · next request';
    const send = page.getByRole('button', { name: 'Send', exact: true });
    await expect(queue).toHaveCount(0);
    await input.fill('Open the project');
    await input.press('Enter');
    await expect(input).toHaveAccessibleDescription(steer);
    const run = corral.server.coordinator.listRuns()[0];
    if (!run) throw new Error('No running request');
    const directives = () =>
      Object.values(
        corral.server.coordinator.getSnapshot(run.runId).projection.directives ?? {},
      ).map((item) => item.text);
    await input.fill('Keep this with the current run');
    const settings = await openSettings(peer, 'General');
    const destination = settings.getByRole('combobox', { name: 'Send while a request is running' });
    await expect(destination).toContainText('Add to current request');
    await destination.click();
    await peer.getByRole('option', { name: 'Queue as next request' }).click();
    await settings.getByRole('combobox', { name: 'Send with', exact: true }).click();
    await peer.getByRole('option', { name: 'Ctrl/⌘ + Enter' }).click();
    await closeSettings(peer);
    await expect(input).toHaveAccessibleDescription(steer);
    await expect(input).toHaveValue('Keep this with the current run');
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
    await expect(input).toHaveValue('');
    await expect(input).toHaveAccessibleDescription(queueDescription);
    await input.fill('Send the next report');
    await input.press('Control+Enter');
    await expect.poll(() => queued(page)).toEqual(['Send the next report']);
    const single = page.getByRole('region', { name: 'Queued requests' });
    await expect(single).toContainText('1 message queued');
    const activity = page.getByTestId('activity-bar');
    const disclosure = activity.locator('[data-activity-toggle]');
    await expect(disclosure).toHaveCount(1);
    await expect(activity.getByRole('region', { name: 'Queued requests' })).toBeVisible();
    const singleHeight = await single.evaluate((el) => el.getBoundingClientRect().height);
    expect(singleHeight).toBeGreaterThan(0);
    expect(singleHeight).toBeLessThanOrEqual(40);
    await expect(single.getByRole('switch')).toHaveCount(0);
    await single
      .getByRole('button', { name: 'Remove queued request: Send the next report' })
      .click();
    await expect.poll(() => queued(page)).toEqual([]);
    await openSettings(peer, 'General');
    await destination.click();
    await peer.getByRole('option', { name: 'Add to current request' }).click();
    await closeSettings(peer);
    await expect(input).toHaveAccessibleDescription(steer);
    await input.fill('Also review the settings');
    await input.press('Control+Enter');
    await expect
      .poll(directives)
      .toEqual(['Keep this with the current run', 'Also review the settings']);
    await expect(input).toHaveValue('');
    await input.fill('Write the release notes');
    await input.press('Alt+Enter');
    await expect.poll(() => queued(page)).toEqual(['Write the release notes']);
    await page.setViewportSize({ width: 390, height: 844 });
    await input.fill('Use the compact layout');
    await queue.tap();
    await expect(input).toHaveAccessibleDescription(queueDescription);
    await expect(input).toBeFocused();
    await expect(input).toHaveValue('Use the compact layout');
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
    await page.getByRole('button', { name: steer }).tap();
    await expect(input).toBeFocused();
    await expect(input).toHaveValue('Use the compact layout');
    await expect(input).toHaveAccessibleDescription(steer);
    await page.reload();
    await expect(input).toHaveValue('Use the compact layout');
    await expect(input).toHaveAccessibleDescription(steer);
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
    await queue.tap();
    await expect(input).toHaveAccessibleDescription(queueDescription);
    await send.tap();
    await expect
      .poll(() => queued(page))
      .toEqual(['Write the release notes', 'Run the release checks']);
    const summary = single.getByRole('button', { name: /2 messages queued/ });
    await expect(summary).toHaveAttribute('aria-expanded', 'false');
    await expect(single).toContainText('Next: Write the release notes');
    await expect(disclosure).toHaveCount(1);
    expect(await single.evaluate((el) => el.getBoundingClientRect().height)).toBe(singleHeight);
    await expect(single.getByRole('button', { name: 'Send now' })).toHaveCount(0);
    await summary.tap();
    await expect(single.getByRole('button', { name: 'Send now' })).toHaveCount(2);
    await expect(
      single.getByRole('button', { name: 'Move queued request to draft: Run the release checks' }),
    ).toBeInViewport();
    await summary.tap();
    await expect(summary).toHaveAttribute('aria-expanded', 'false');
    expect(corral.server.coordinator.listRuns()).toHaveLength(1);
    expect(corral.errors).toEqual([]);
  } finally {
    release();
    await peer.close();
  }
});
