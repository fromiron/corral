import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

interface Crate {
  name: string;
  version: string;
  license: string;
  repository: string;
  rust_version: string | null;
}

function pins(root: string) {
  const base = join(root, 'packages/local-intelligence/helper');
  const manifest = readFileSync(join(base, 'Cargo.toml'), 'utf8')
    .split('[dependencies]')[1]!
    .split('\n[')[0]!;
  const locked = readFileSync(join(base, 'Cargo.lock'), 'utf8').split('[[package]]');
  return [...manifest.matchAll(/^(\w+)\s*=\s*(?:\{\s*version\s*=\s*)?"=([^"]+)"/gm)].map(
    ([, name, version]) => {
      const entry = locked.find((item) =>
        item.includes(`name = "${name}"\nversion = "${version}"`),
      );
      const checksum = entry?.match(/checksum = "([a-f0-9]{64})"/)?.[1];
      assert(checksum, `Missing locked helper dependency: ${name}@${version}`);
      return { name: name!, version: version!, checksum };
    },
  );
}

export function recordHelperDependencies(root: string) {
  const { packages } = JSON.parse(
    execFileSync(
      'cargo',
      [
        'metadata',
        '--locked',
        '--format-version',
        '1',
        '--manifest-path',
        join(root, 'packages/local-intelligence/helper/Cargo.toml'),
      ],
      { encoding: 'utf8', maxBuffer: 64 << 20 },
    ),
  ) as { packages: Crate[] };
  return pins(root).map((pin) => {
    const crate = packages.find((item) => item.name === pin.name && item.version === pin.version)!;
    assert(crate?.license && crate.repository);
    return {
      ...pin,
      license: crate.license,
      repository: crate.repository,
      source: `https://docs.rs/${pin.name}/${pin.version}/`,
      rustVersion: crate.rust_version,
      scope: 'native-helper',
      nodeCompatibility: 'Separate JSON-lines process; no Node ABI or peer dependencies.',
    };
  });
}

export function checkHelperDependencies(root: string) {
  const { helperDependencies } = JSON.parse(
    readFileSync(join(root, 'docs/dependency-lock.json'), 'utf8'),
  );
  for (const pin of pins(root)) {
    const record = helperDependencies?.find(
      (item: Crate) => item.name === pin.name && item.version === pin.version,
    );
    assert(
      record?.checksum === pin.checksum &&
        record.license &&
        record.repository &&
        record.source &&
        record.nodeCompatibility,
      `Unreviewed helper dependency: ${pin.name}@${pin.version}`,
    );
  }
}
