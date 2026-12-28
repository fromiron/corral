import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { valid } from 'semver';
import {
  CURRENT_VERSION,
  MIN_MIGRATABLE_VERSION,
} from '../../../packages/storage-sqlite/src/schema-version.ts';
import { compatibleUpdate, updateChannel } from '../src/update-policy.ts';

interface ReleaseOptions {
  version: string;
  storageMinVersion: number;
  storageMaxVersion: number;
  url?: string;
  publisherName?: string;
  channel?: string;
  releaseDate?: string;
}

function targets(version: string) {
  assert(valid(version) && /^[0-9][0-9A-Za-z.+-]*$/.test(version), 'Invalid release version');
  const base = `Corral-${version}`;
  return [
    { suffix: '', name: `${base}-x64-setup.exe` },
    { suffix: '-linux', name: `${base}-x86_64.AppImage` },
    { suffix: '-mac', name: `${base}-arm64.zip` },
  ];
}

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

export async function generateUpdateManifests(
  options: ReleaseOptions,
  files: readonly { name: string; bytes: Iterable<Uint8Array> | AsyncIterable<Uint8Array> }[],
) {
  const channel = updateChannel({ ...options, channel: options.channel ?? 'latest' }, 'win32');
  const descriptors: Record<string, string> = { 'update-channel.json': json(channel) };
  const expected = targets(options.version);
  assert.equal(files.length, expected.length, 'Expected one update artifact per platform');
  const corralStorage = {
    minVersion: options.storageMinVersion,
    maxVersion: options.storageMaxVersion,
  };
  assert(
    Number.isSafeInteger(corralStorage.minVersion) &&
      Number.isSafeInteger(corralStorage.maxVersion) &&
      corralStorage.minVersion >= MIN_MIGRATABLE_VERSION &&
      corralStorage.minVersion <= corralStorage.maxVersion &&
      corralStorage.maxVersion <= CURRENT_VERSION,
    `Storage versions must form an inclusive range within ${MIN_MIGRATABLE_VERSION}–${CURRENT_VERSION}`,
  );
  if (options.releaseDate !== undefined)
    assert(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(
        options.releaseDate,
      ),
      'Use an ISO release timestamp with a timezone',
    );
  const releaseDate = options.releaseDate && new Date(options.releaseDate).toISOString();
  for (const { name, suffix } of expected) {
    const file = files.find((file) => file.name === name);
    assert(file, `Missing update artifact: ${name}`);
    const hash = createHash('sha512');
    let size = 0;
    for await (const chunk of file.bytes) {
      hash.update(chunk);
      size += chunk.byteLength;
    }
    assert(size > 0, `Empty update artifact: ${name}`);
    const info = {
      version: options.version,
      ...(releaseDate && { releaseDate }),
      files: [{ url: name, sha512: hash.digest('base64'), size }],
      corralSchemaVersions: ['0.1'],
      corralStorage,
    };
    assert(
      compatibleUpdate(info, corralStorage.minVersion),
      'Invalid update compatibility metadata',
    );
    descriptors[`${channel.channel}${suffix}.yml`] = json(info);
  }
  return descriptors;
}

if (import.meta.main) {
  const [directory, version, min, max, releaseDate, ...extra] = process.argv.slice(2);
  assert(
    directory && version && min && max && !extra.length,
    'Usage: node update-manifest.ts DIRECTORY VERSION STORAGE_MIN STORAGE_MAX [RELEASE_DATE]',
  );
  assert(/^\d+$/.test(min) && /^\d+$/.test(max), 'Storage versions must be nonnegative integers');
  const files = targets(version).map(({ name }) => ({
    name,
    bytes: (async function* () {
      yield* createReadStream(join(directory, name));
    })(),
  }));
  const descriptors = await generateUpdateManifests(
    {
      version,
      storageMinVersion: Number(min),
      storageMaxVersion: Number(max),
      releaseDate,
      url: process.env.CORRAL_UPDATE_URL,
      channel: process.env.CORRAL_UPDATE_CHANNEL,
      publisherName: process.env.CORRAL_UPDATE_PUBLISHER,
    },
    files,
  );
  for (const [name, body] of Object.entries(descriptors))
    await writeFile(join(directory, name), body);
}
