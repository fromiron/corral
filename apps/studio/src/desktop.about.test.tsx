// @vitest-environment jsdom
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../packages/react/src/messages/en.json' with { type: 'json' };
import { readBundledNotices } from '../../desktop/src/notices.ts';
import { DesktopAbout } from './desktop.tsx';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const undo of cleanup.splice(0)) await undo();
  vi.unstubAllGlobals();
});

async function version(serverVersion: string) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanup.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages}>
        <DesktopAbout serverVersion={serverVersion} />
      </IntlProvider>,
    ),
  );
  const row = container.querySelector('section');
  return {
    heading: row?.querySelector('h3')?.textContent,
    value: row?.querySelector('p')?.textContent,
  };
}

it('writes the version once: the row’s name, then the version or the development build', async () => {
  expect(await version('1.4.0')).toEqual({ heading: messages.Desktop.version, value: '1.4.0' });
  expect(await version('0.0.0')).toEqual({
    heading: messages.Desktop.version,
    value: messages.Desktop.developmentBuild,
  });
});

async function desktopAbout(updates: boolean, bridge = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.resetModules();
  vi.stubGlobal('corralDesktop', {
    ...bridge,
    info: async () => ({
      version: '0.0.1-alpha.1',
      platform: 'linux',
      overlay: true,
      status: 'ready',
      gitAvailable: true,
      workspace: '/data/my work/default',
      node: '26.13.1',
      updates,
      cliPath: null,
    }),
  });
  const { DesktopAbout: About } = await import('./desktop.tsx');
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanup.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages}>
        <About />
      </IntlProvider>,
    ),
  );
  return container;
}

it('says under the version that a build without an update channel is updated by hand', async () => {
  expect((await desktopAbout(false)).textContent).toContain(messages.Desktop.manualUpdates);
  expect((await desktopAbout(true)).textContent).not.toContain(messages.Desktop.manualUpdates);
});

it('reads a distributed license as text inside About', async () => {
  const text = 'Distribution notice\n<em>verbatim</em>';
  const dir = await mkdtemp(join(tmpdir(), 'corral-notices-'));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'Node-LICENSE'), text);
  const notices = await readBundledNotices(dir);
  const container = await desktopAbout(false, { notices: async () => notices });
  const open = [...container.querySelectorAll('button')].find(
    (button) => button.textContent === 'View open-source notices',
  );
  expect(open).toBeDefined();
  await act(async () => open?.click());
  expect(container.textContent).toContain('Node-LICENSE');
  expect(container.querySelector('pre')?.textContent).toBe(text);
  expect(container.querySelector('pre em')).toBeNull();
});

it('shows where the CLI was linked, the PATH edit and the undo action', async () => {
  const receipt = {
    status: 'installed',
    command: '/home/person/.local/bin/corral',
    target: '/bundle/bin/corral',
    pathChange: '/home/person/.zshrc',
  };
  const setCliPath = vi.fn(async (action: string) => ({
    ...receipt,
    status: action === 'install' ? 'installed' : 'removed',
  }));
  const container = await desktopAbout(false, { setCliPath });
  const button = (label: string) =>
    [...container.querySelectorAll('button')].find((item) => item.textContent === label);
  expect(button('Add to PATH')).toBeDefined();
  await act(async () => button('Add to PATH')?.click());
  for (const path of [receipt.command, receipt.target, receipt.pathChange])
    expect(container.textContent).toContain(path);
  const writeText = vi.fn(async () => {});
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
  await act(async () => button('Copy command')?.click());
  expect(writeText).toHaveBeenCalledWith(
    "/home/person/.local/bin/corral mcp --workspace '/data/my work/default'",
  );
  expect(button('Copied')).toBeDefined();
  await act(async () => button('Remove from PATH')?.click());
  expect(setCliPath.mock.calls).toEqual([['install'], ['remove']]);
  expect(button('Add to PATH')).toBeDefined();
  expect(container.textContent).not.toContain('mcp --workspace');
});
