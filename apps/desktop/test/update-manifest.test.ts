import { createHash } from 'node:crypto';
import { parseUpdateInfo, resolveFiles } from 'electron-updater/out/providers/Provider.js';
import { expect, it } from 'vitest';
import { generateUpdateManifests } from '../scripts/update-manifest.ts';
import { compatibleUpdate, updateChannel } from '../src/update-policy.ts';

const options = {
  url: 'https://owner.invalid/releases/',
  publisherName: 'Corral Owner',
  version: '1.2.0',
  storageMinVersion: 4,
  storageMaxVersion: 6,
};
const targets = [
  ['win32', 'latest.yml', 'Corral-1.2.0-x64-setup.exe'],
  ['linux', 'latest-linux.yml', 'Corral-1.2.0-x86_64.AppImage'],
  ['darwin', 'latest-mac.yml', 'Corral-1.2.0-arm64.zip'],
] as const;
const files = targets.map(([, , name]) => ({ name, bytes: [Buffer.from(name)] }));

it('publishes deterministic descriptors consumable by the generic updater on each platform', async () => {
  const feed = await generateUpdateManifests(options, files);
  expect(await generateUpdateManifests(options, [...files].reverse())).toEqual(feed);
  for (const [platform, name, artifact] of targets) {
    const channel = updateChannel(JSON.parse(feed['update-channel.json'] ?? ''), platform);
    const info = parseUpdateInfo(feed[name] ?? null, name, new URL(name, channel.url));
    expect(compatibleUpdate(info, 4)).toBe(true);
    expect(compatibleUpdate(info, 6)).toBe(true);
    expect(compatibleUpdate(info, 7)).toBe(false);
    const [download] = resolveFiles(info, new URL(channel.url));
    expect(download?.url.href).toBe(options.url + artifact);
    expect(download?.info).toMatchObject({
      sha512: createHash('sha512').update(artifact).digest('base64'),
      size: Buffer.byteLength(artifact),
    });
  }
});

it('uses the requested channel and release timestamp', async () => {
  const releaseDate = '2026-12-01T12:34:56.000Z';
  const feed = await generateUpdateManifests({ ...options, channel: 'beta', releaseDate }, files);
  expect(JSON.parse(feed['beta-mac.yml'] ?? '')).toMatchObject({
    version: options.version,
    releaseDate,
  });
  expect(Object.keys(feed).sort()).toEqual([
    'beta-linux.yml',
    'beta-mac.yml',
    'beta.yml',
    'update-channel.json',
  ]);
});

it.each([{ url: 'http://owner.invalid' }, { publisherName: undefined }, { storageMaxVersion: 3 }])(
  'rejects incompatible release configuration %o',
  async (patch) => {
    await expect(generateUpdateManifests({ ...options, ...patch }, files)).rejects.toThrow();
  },
);

it.each([
  '../Corral-1.2.0-arm64.zip',
  'http://owner.invalid/Corral-1.2.0-arm64.zip',
  'Corral-1.2.0-x64-portable.exe',
])('rejects invalid update asset %s', async (name) => {
  await expect(
    generateUpdateManifests(options, [
      ...files.slice(0, 2),
      { name, bytes: [Buffer.from('invalid')] },
    ]),
  ).rejects.toThrow();
});
