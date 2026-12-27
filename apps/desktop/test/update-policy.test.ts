import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserWindow } from 'electron';
import { expect, it, vi } from 'vitest';
import { compatibleUpdate, updateChannel } from '../src/update-policy.ts';
import { DesktopUpdater } from '../src/updater.ts';

const release = vi.hoisted(() => ({
  version: '1.2.0',
  corralSchemaVersions: ['0.1'],
  corralStorage: { minVersion: 2, maxVersion: 2 },
  files: [{ url: 'Corral.AppImage', sha512: 'digest' }],
}));
const desktop = vi.hoisted(() => ({
  messages: [] as string[],
  installed: false,
}));
vi.mock('electron', () => ({
  app: { isPackaged: true, getLocale: () => 'en' },
  dialog: {
    async showMessageBox(_parent: BrowserWindow, options: { message: string }) {
      desktop.messages.push(options.message);
      return { response: 1 };
    },
  },
}));
vi.mock('electron-updater', () => ({
  default: {
    autoUpdater: {
      on() {},
      checkForUpdates: async () => ({ isUpdateAvailable: true, updateInfo: release }),
      downloadUpdate: async () => [],
      quitAndInstall() {
        desktop.installed = true;
      },
    },
  },
}));

it('updater requires an explicit HTTPS feed and Windows publisher', () => {
  expect(() => updateChannel({ url: 'http://example.com', channel: 'latest' }, 'win32')).toThrow();
  expect(() =>
    updateChannel({ url: 'https://user:secret@example.com', channel: 'latest' }, 'win32'),
  ).toThrow();
  expect(() => updateChannel({ url: 'https://example.com', channel: 'latest' }, 'win32')).toThrow();
  expect(
    updateChannel(
      { url: 'https://example.com/releases/', channel: 'stable', publisherName: 'Corral Owner' },
      'win32',
    ).channel,
  ).toBe('stable');
});

it('schema-unknown releases and insecure downloads cannot reach installation', () => {
  const info = {
    corralSchemaVersions: ['0.1'],
    corralStorage: { minVersion: 5, maxVersion: 8 },
    files: [{ url: 'Corral.exe', sha512: 'digest' }],
  };
  expect(compatibleUpdate(info, 7)).toBe(true);
  expect(compatibleUpdate(info, 9)).toBe(false);
  expect(compatibleUpdate(info, 4)).toBe(false);
  expect(compatibleUpdate({ ...info, corralStorage: undefined }, 7)).toBe(false);
  expect(compatibleUpdate({ ...info, corralSchemaVersions: ['future'] }, 7)).toBe(false);
  expect(compatibleUpdate({ files: info.files }, 7)).toBe(false);
  expect(
    compatibleUpdate(
      { ...info, files: [{ url: 'http://example.com/app.exe', sha512: 'digest' }] },
      7,
    ),
  ).toBe(false);
});

it('includes both storage endpoints and checks the wire schema separately', () => {
  const both = { ...release, corralStorage: { minVersion: 1, maxVersion: 2 } };
  expect(compatibleUpdate(both, 1)).toBe(true);
  expect(compatibleUpdate(both, 2)).toBe(true);
  expect(compatibleUpdate(both, 3)).toBe(false);
  expect(compatibleUpdate(release, 1)).toBe(false);
  expect(compatibleUpdate(release, 2)).toBe(true);
  expect(compatibleUpdate({ ...release, corralSchemaVersions: ['2'] }, 2)).toBe(false);
  expect(compatibleUpdate({ ...release, corralStorage: { minVersion: 2, maxVersion: 1 } }, 2)).toBe(
    false,
  );
});

it('rechecks the active workspace after download before preparing an update restart', async ({
  onTestFinished,
}) => {
  const runtime = mkdtempSync(join(tmpdir(), 'corral-updater-'));
  onTestFinished(() => {
    vi.unstubAllGlobals();
    rmSync(runtime, { recursive: true, force: true });
  });
  vi.stubGlobal('process', { ...process, platform: 'linux', resourcesPath: runtime, env: {} });
  writeFileSync(join(runtime, 'app-update.yml'), '');
  writeFileSync(
    join(runtime, 'update-channel.json'),
    JSON.stringify({ url: 'https://owner.invalid/', channel: 'latest' }),
  );
  let workspaceVersion = 2;
  let prepared = false;
  const updater = new DesktopUpdater({
    runtime,
    storageVersion: async () => workspaceVersion,
    parent: () => ({}) as BrowserWindow,
    changed() {},
    prepare: async () => {
      prepared = true;
      return true;
    },
    recover: async () => {},
  });
  const select = async (label: string) => {
    const item = await vi.waitUntil(() => updater.menuItems().find((item) => item.label === label));
    (item.click as () => void)();
  };
  await select('Check for updates');
  await select('Download 1.2.0');
  workspaceVersion = 1;
  await select('Restart to apply 1.2.0…');
  await vi.waitFor(() =>
    expect(desktop.messages.at(-1)).toMatch(/compatibility with the current workspace/),
  );
  expect(prepared).toBe(false);
  expect(desktop.installed).toBe(false);
  workspaceVersion = 2;
  await select('Restart to apply 1.2.0…');
  await vi.waitFor(() => expect(desktop.installed).toBe(true));
  expect(prepared).toBe(true);
});
