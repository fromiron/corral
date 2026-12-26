import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  assertSpdxDocument,
  CORE_GATES,
  createInventory,
  GATES,
  type ReleaseEvidence,
  verifyEvidence,
  verifyGates,
} from './policy.ts';

test('a generated inventory passes the vendored SPDX 2.3 schema and a broken one does not', () => {
  const inventory = createInventory(
    { MIT: [{ name: 'safe', versions: ['1.0.0'] }] },
    'abc',
    '2026-10-15T00:00:00Z',
  );
  assertSpdxDocument(inventory);
  assert.throws(() => assertSpdxDocument({ ...inventory, spdxVersion: 1 }), /\/spdxVersion/);
});

test('inventory includes each exact transitive version and excludes local paths', () => {
  const inventory = createInventory(
    { MIT: [{ name: 'safe', versions: ['1.0.0', '2.0.0'], paths: ['/secret/home'] }] },
    'abc',
    '2026-10-15T00:00:00Z',
  );
  assert.equal(inventory.packages.length, 2);
  assert.equal(inventory.spdxVersion, 'SPDX-2.3');
  assert(!JSON.stringify(inventory).includes('/secret'));
});

test('unknown or unreviewed licenses fail closed', () => {
  for (const license of ['UNKNOWN', 'UNLICENSED', 'GPL-3.0-only']) {
    assert.throws(
      () =>
        createInventory(
          { [license]: [{ name: 'unsafe', versions: ['1.0.0'] }] },
          'abc',
          '2026-10-15T00:00:00Z',
        ),
      /license/,
    );
  }
});

test('inventory recognizes the reviewed diagram dependencies only at their pinned versions', () => {
  const reviewed = [
    ['elkjs', '0.12.2', 'EPL-2.0 OR GPL-3.0-or-later', 'EPL-2.0 OR GPL-3.0-or-later'],
    ['khroma', '2.1.0', 'Unknown', 'MIT'],
    ['victory-vendor', '38.2.1', 'MIT AND ISC AND BSD-3-Clause', 'MIT AND ISC AND BSD-3-Clause'],
  ] as const;
  for (const [name, version, reported, declared] of reviewed) {
    const inventory = (name: string, version: string) =>
      createInventory(
        { [reported]: [{ name, versions: [version] }] },
        'fixture',
        '2026-12-01T00:00:00Z',
      );
    assert.equal(inventory(name, version).packages[0]?.licenseDeclared, declared);
    assert.throws(() => inventory(name, '99.0.0'), /Unreviewed license/);
    assert.throws(() => inventory('another-package', version), /Unreviewed license/);
  }
});

test('the pinned LGPL port is reviewed without allowing other LGPL packages', () => {
  const inventory = createInventory(
    { 'LGPL-3.0-only': [{ name: '@corral/pi-runtime-port', versions: ['0.0.0'] }] },
    'fixture',
    '2026-10-24T00:00:00Z',
  );
  assert(
    inventory.packages[0]?.downloadLocation.includes('1a812ed7b84e0bd1b117080eb4e51c76eba35d48'),
  );
  assert.throws(
    () =>
      createInventory(
        { 'LGPL-3.0-only': [{ name: 'unreviewed', versions: ['0.0.0'] }] },
        'fixture',
        '2026-10-24T00:00:00Z',
      ),
    /license/,
  );
});

test('Pierre’s reviewed lowercase Apache identifier is canonical in the SBOM', () => {
  const inventory = createInventory(
    { 'apache-2.0': [{ name: '@pierre/diffs', versions: ['1.5.2'] }] },
    'abc',
    '2026-10-17T00:00:00Z',
  );
  assert.equal(inventory.packages[0]?.licenseDeclared, 'Apache-2.0');
});

test('a permissive license does not approve an unreviewed prerelease', () => {
  assert.throws(
    () =>
      createInventory(
        { MIT: [{ name: 'unreviewed-package', versions: ['1.0.0-rc.1'] }] },
        'abc',
        '2026-10-15T00:00:00Z',
      ),
    /Unreviewed prerelease/,
  );
});

test('stale, failed or missing evidence never declares a release ready', () => {
  assert.throws(() => verifyEvidence({ candidate: 'old', gates: {} }, 'new'), /candidate/);
  assert.throws(() => verifyEvidence({ candidate: 'new', gates: {} }, 'new'), /gate/);
  assert.throws(
    () =>
      verifyEvidence(
        {
          candidate: 'new',
          gates: { spec: { status: 'failed', completedAt: '2026-10-15T00:00:00Z' } },
        },
        'new',
      ),
    /gate/,
  );
});

const evidence = (): ReleaseEvidence => ({
  candidate: 'new',
  gates: Object.fromEntries(
    GATES.map((gate) => [gate, { status: 'passed', completedAt: '2026-10-15T00:00:00Z' }]),
  ),
});
test('deterministic and separately capped live proof match the candidate', () => {
  const current = evidence();
  verifyEvidence(current, 'new', false);
  current.live = {
    candidate: 'new',
    passed: true,
    completedAt: '2026-10-15T00:00:00Z',
    callsCap: 10,
    outputTokensPerCall: 256,
  };
  verifyEvidence(current, 'new');
});
test('the core gate leaves out only the browser suites, and its evidence never declares a release ready', () => {
  assert.deepEqual(
    GATES.filter((gate) => !CORE_GATES.includes(gate)),
    ['e2e', 'demo-production', 'performance'],
  );
  const core: ReleaseEvidence = {
    candidate: 'new',
    gates: Object.fromEntries(
      CORE_GATES.map((gate) => [gate, { status: 'passed', completedAt: '2026-10-15T00:00:00Z' }]),
    ),
  };
  verifyGates(core, 'new', CORE_GATES);
  assert.throws(() => verifyEvidence(core, 'new', false), /Missing or failed gate: e2e/);
  core.gates.tests = { status: 'failed', completedAt: '2026-10-15T00:00:00Z' };
  assert.throws(() => verifyGates(core, 'new', CORE_GATES), /Missing or failed gate: tests/);
  assert.throws(() => verifyGates(core, 'old', CORE_GATES), /candidate/);
});
test('absent, failed, stale and uncapped live proof remains a blocking result', () => {
  assert.throws(() => verifyEvidence(evidence(), 'new'), /live smoke/);
  for (const patch of [
    { passed: false },
    { candidate: 'old' },
    { callsCap: 11 },
    { outputTokensPerCall: 257 },
    { outputTokensPerCall: 0 },
    { callsCap: Number.NaN },
  ]) {
    const current = evidence();
    current.live = {
      candidate: 'new',
      passed: true,
      completedAt: '2026-10-15T00:00:00Z',
      callsCap: 10,
      outputTokensPerCall: 256,
      ...patch,
    };
    assert.throws(() => verifyEvidence(current, 'new'), /live smoke/);
  }
});

test('CPU flamegraph encodes measured sample time and escapes function labels', async () => {
  const { flamegraph } = await import('./profile.ts');
  const svg = flamegraph({
    nodes: [
      { id: 1, callFrame: { functionName: '(root)' }, children: [2] },
      { id: 2, callFrame: { functionName: '<unsafe>' } },
    ],
    samples: [1, 2],
    timeDeltas: [1000, 3000],
  });
  assert(svg.includes('width="900.00"'));
  assert(svg.includes('&lt;unsafe&gt;'));
  assert(!svg.includes('<unsafe>'));
  assert.throws(() => flamegraph({ nodes: [] }), /no timed samples/);
});

test('candidate proof changes for new, modified and deleted source but ignores generated output', async () => {
  const { execFileSync } = await import('node:child_process');
  const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { candidateHash } = await import('./candidate.ts');
  const root = mkdtempSync(join(tmpdir(), 'corral-candidate-'));
  try {
    execFileSync('git', ['init', '-q', '-b', 'fixture'], { cwd: root });
    writeFileSync(join(root, '.gitignore'), 'output/\n');
    writeFileSync(join(root, 'source.ts'), 'original');
    execFileSync('git', ['add', '.'], { cwd: root });
    const original = candidateHash(root);
    mkdirSync(join(root, 'output'));
    writeFileSync(join(root, 'output/evidence.json'), 'generated');
    assert.equal(candidateHash(root), original);
    mkdirSync(join(root, 'patches'));
    writeFileSync(join(root, 'patches/provider.patch'), 'provider fix');
    assert.notEqual(candidateHash(root), original, 'dependency patches remain a build input');
    rmSync(join(root, 'patches/provider.patch'));
    writeFileSync(join(root, 'source.ts'), 'edited');
    assert.notEqual(candidateHash(root), original);
    writeFileSync(join(root, 'source.ts'), 'original');
    writeFileSync(join(root, 'new.ts'), 'new');
    assert.notEqual(candidateHash(root), original);
    rmSync(join(root, 'new.ts'));
    rmSync(join(root, 'source.ts'));
    assert.notEqual(candidateHash(root), original);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('candidate proof includes committed and untracked files in an untracked nested repository', async () => {
  const { execFileSync } = await import('node:child_process');
  const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { candidateHash } = await import('./candidate.ts');
  const root = mkdtempSync(join(tmpdir(), 'corral-candidate-'));
  try {
    const nested = join(root, 'output', 'repo');
    mkdirSync(nested, { recursive: true });
    for (const cwd of [root, nested]) execFileSync('git', ['init', '-q', '-b', 'fixture'], { cwd });
    writeFileSync(join(nested, 'source.ts'), 'original');
    execFileSync('git', ['add', 'source.ts'], { cwd: nested });
    execFileSync(
      'git',
      ['-c', 'user.name=Fixture', '-c', 'user.email=test@example.org', 'commit', '-qm', 'fixture'],
      { cwd: nested },
    );
    writeFileSync(join(nested, 'draft.ts'), 'draft');
    const original = candidateHash(root);
    assert.match(original, /^[0-9a-f]{64}$/);
    writeFileSync(join(nested, 'source.ts'), 'edited');
    assert.notEqual(candidateHash(root), original);
    writeFileSync(join(nested, 'source.ts'), 'original');
    assert.equal(candidateHash(root), original);
    writeFileSync(join(nested, 'draft.ts'), 'edited draft');
    const edited = candidateHash(root);
    assert.notEqual(edited, original);
    writeFileSync(join(nested, 'new.ts'), 'new');
    assert.notEqual(candidateHash(root), edited);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const linkTest = (
  name: string,
  check: (
    root: string,
    tools: typeof import('node:fs') & {
      hash: () => string;
      join: typeof import('node:path').join;
      track: () => void;
    },
  ) => void,
) =>
  test(name, { skip: process.platform === 'win32' }, async () => {
    const { execFileSync } = await import('node:child_process');
    const fs = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { candidateHash } = await import('./candidate.ts');
    const root = fs.mkdtempSync(join(tmpdir(), 'corral-candidate-link-'));
    try {
      execFileSync('git', ['init', '-q', '-b', 'fixture'], { cwd: root });
      for (const skill of ['first', 'second']) {
        fs.mkdirSync(join(root, 'skills', skill), { recursive: true });
        fs.writeFileSync(join(root, 'skills', skill, 'SKILL.md'), 'same');
      }
      const track = () => execFileSync('git', ['add', '.'], { cwd: root });
      check(root, { ...fs, hash: () => candidateHash(root), join, track });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

linkTest('candidate proof accepts a link to a folder', (root, { hash, join, symlinkSync }) => {
  symlinkSync('skills/first', join(root, 'skill'));
  assert.match(hash(), /^[0-9a-f]{64}$/);
});

linkTest(
  'candidate proof changes when a link points somewhere else with the same content',
  (root, { hash, join, rmSync, symlinkSync }) => {
    symlinkSync('skills/first/SKILL.md', join(root, 'skill.md'));
    const original = hash();
    rmSync(join(root, 'skill.md'));
    symlinkSync('skills/second/SKILL.md', join(root, 'skill.md'));
    assert.notEqual(hash(), original);
  },
);

linkTest(
  'candidate proof does not hash a dangling link as a deleted file',
  (root, { hash, join, rmSync, symlinkSync, track }) => {
    symlinkSync('skills/missing', join(root, 'skill'));
    track();
    const dangling = hash();
    rmSync(join(root, 'skill'));
    assert.notEqual(hash(), dangling);
  },
);

linkTest(
  'candidate proof hashes a link like a plain file holding its target text',
  (root, { hash, join, rmSync, symlinkSync, writeFileSync }) => {
    symlinkSync('skills/first/SKILL.md', join(root, 'skill.md'));
    const linked = hash();
    rmSync(join(root, 'skill.md'));
    writeFileSync(join(root, 'skill.md'), 'skills/first/SKILL.md');
    assert.equal(hash(), linked);
  },
);

linkTest(
  'candidate proof ignores gitignored files when a tracked file is replaced by a directory and survives a self-symlink over a cached directory',
  (root, { hash, join, mkdirSync, rmSync, symlinkSync, track, writeFileSync }) => {
    writeFileSync(join(root, '.gitignore'), 'ignored/\n');
    writeFileSync(join(root, 'a'), 'original');
    track();
    rmSync(join(root, 'a'));
    mkdirSync(join(root, 'a', 'ignored'), { recursive: true });
    writeFileSync(join(root, 'a', 'src'), 'v1');
    writeFileSync(join(root, 'a', 'ignored', 'x'), 'one');
    const first = hash();
    writeFileSync(join(root, 'a', 'ignored', 'x'), 'two');
    assert.equal(
      hash(),
      first,
      'ignored file inside directory replacing tracked file must be excluded',
    );
    writeFileSync(join(root, 'a', 'src'), 'v2');
    assert.notEqual(
      hash(),
      first,
      'non-ignored file inside directory replacing tracked file must affect hash',
    );

    rmSync(join(root, 'skills'), { recursive: true, force: true });
    symlinkSync('skills', join(root, 'skills'));
    assert.match(hash(), /^[0-9a-f]{64}$/);
  },
);

test('feed generation hashes final artifacts before replacing a channel descriptor', async () => {
  const { execFileSync } = await import('node:child_process');
  const { createHash } = await import('node:crypto');
  const { mkdtempSync, writeFileSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const root = mkdtempSync(join(tmpdir(), 'corral-release-feed-'));
  const run = () =>
    execFileSync(
      process.execPath,
      ['apps/desktop/scripts/update-manifest.ts', root, '1.0.0', '3', '4'],
      {
        env: {
          ...process.env,
          CORRAL_UPDATE_URL: 'https://owner.invalid/feed/',
          CORRAL_UPDATE_CHANNEL: 'latest',
          CORRAL_UPDATE_PUBLISHER: 'Release Owner',
        },
        stdio: 'pipe',
      },
    );
  try {
    const latest = join(root, 'latest.yml');
    writeFileSync(latest, 'previous');
    writeFileSync(join(root, 'Corral-1.0.0-x64-setup.exe'), Buffer.from([0, 254, 255]));
    writeFileSync(join(root, 'Corral-1.0.0-x86_64.AppImage'), 'linux');
    assert.throws(run, /ENOENT/);
    assert.equal(readFileSync(latest, 'utf8'), 'previous');
    writeFileSync(join(root, 'Corral-1.0.0-arm64.zip'), 'mac');
    run();
    const { files } = JSON.parse(readFileSync(latest, 'utf8'));
    assert.deepEqual(files, [
      {
        url: 'Corral-1.0.0-x64-setup.exe',
        size: 3,
        sha512: createHash('sha512')
          .update(Buffer.from([0, 254, 255]))
          .digest('base64'),
      },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
