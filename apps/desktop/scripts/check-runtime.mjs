import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

// Resolve from the deployed server manifest, never this build script or the checkout.
const server = realpathSync.native(resolve(process.argv[2]));
const runtime = dirname(server);
const contained = (file) => {
  const actual = realpathSync.native(file);
  const inside = relative(runtime, actual);
  assert(
    !isAbsolute(inside) && inside !== '..' && !inside.startsWith(`..${sep}`),
    `Runtime dependency escaped its package: ${file}`,
  );
  return actual;
};
contained(process.execPath);
const watcher = await import(pathToFileURL(contained(join(server, 'diagnostic-watch.js'))).href);
assert.equal(typeof watcher.watchPeer, 'function');
const cli = contained(join(server, 'cli/src/main.js'));
const help = spawnSync(process.execPath, [cli, '--help'], { cwd: tmpdir(), encoding: 'utf8' });
assert.equal(help.status, 0, help.stderr);
assert.match(help.stdout, /corral exec/);
contained(join(runtime, 'apps/studio/dist/index.html'));
const require = createRequire(join(server, 'package.json'));
const resolved = (name) => contained(require.resolve(name));
for (const name of [
  '@corral/core',
  '@corral/contracts',
  '@corral/adapter-pi',
  '@corral/storage-sqlite',
  '@corral/local-intelligence',
  '@corral/code-intelligence',
])
  resolved(name);
const pi = await import(pathToFileURL(resolved('@corral/adapter-pi')).href);
const { startCorralServer, loadFff } = await import(
  pathToFileURL(contained(join(server, 'src/index.js'))).href
);
assert.equal(typeof startCorralServer, 'function');
const { ketchExecutable } = await import(
  pathToFileURL(contained(join(server, 'src/ketch.js'))).href
);
const ketch = contained(await ketchExecutable());
const version = spawnSync(ketch, ['--version'], { encoding: 'utf8', timeout: 5000 });
assert.equal(version.status, 0, 'Bundled search executable could not start');
assert.equal(
  version.stdout.trim().replace(/^ketch v?/, ''),
  require('ketch-cli/package.json').version,
);
// FFF ranks path search. Load it the way the server does, from this platform's binary in the
// runtime, and run one path query on a scratch folder.
const fff = await loadFff();
assert(fff.binaryExists(), 'The FFF binary for this platform is not in the runtime');
contained(fff.findBinary());
fff.FileFinder.ensureLoaded();
const searchRoot = mkdtempSync(join(tmpdir(), 'corral-fff-check-'));
try {
  mkdirSync(join(searchRoot, 'src', 'files'), { recursive: true });
  writeFileSync(join(searchRoot, 'src', 'files', 'service.ts'), '');
  writeFileSync(join(searchRoot, 'readme.md'), '');
  const finder = fff.FileFinder.create({
    basePath: searchRoot,
    disableMmapCache: true,
    disableContentIndexing: true,
    disableWatch: true,
  });
  assert(finder.ok, 'FFF could not open an index');
  try {
    const scanned = await finder.value.waitForScan(10000);
    assert(scanned.ok && scanned.value, 'FFF did not finish its scan');
    const found = finder.value.mixedSearch('srvc', { pageSize: 5 });
    assert(
      found.ok &&
        found.value.items.some(
          (entry) =>
            entry.type === 'file' &&
            entry.item.relativePath.replaceAll('\\', '/') === 'src/files/service.ts',
        ),
      'FFF path query did not find the file',
    );
  } finally {
    finder.value.destroy();
  }
} finally {
  rmSync(searchRoot, { recursive: true, force: true });
}
const storageRequire = createRequire(resolved('@corral/storage-sqlite'));
contained(storageRequire.resolve('better-sqlite3'));
const Database = storageRequire('better-sqlite3');
const database = new Database(':memory:');
assert.equal(database.prepare('SELECT 1 AS value').get().value, 1);
database.close();
// The local AI ships its pinned download manifest; it must load as built.
const local = await import(pathToFileURL(resolved('@corral/local-intelligence')).href);
local.bundledManifest();
// The helper must run on this OS/arch: it parses its arguments and tries to load the runtime
// library, which the user installs later, so a missing one is the expected protocol error.
const helper = local.builtHelperPath();
assert(helper && basename(dirname(helper)) === 'bin', 'The local AI helper is not in the runtime');
contained(helper);
const helperRun = spawnSync(
  helper,
  [
    '--lib',
    join(server, 'no-local-ai-library'),
    '--model',
    join(server, 'no-model'),
    '--max-input',
    '256',
    '--backend',
    'cpu',
    '--threads',
    '1',
    '--cache-dir',
    server,
    '--api-major',
    '1',
    '--api-minor',
    '0',
  ],
  {
    encoding: 'utf8',
    // The same minimal environment the engine gives the helper.
    env:
      process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot ?? 'C:\\Windows' } : {},
    timeout: 20000,
    windowsHide: true,
  },
);
assert.equal(
  helperRun.status,
  2,
  `Local AI helper did not start: ${helperRun.error?.message ?? helperRun.stderr}`,
);
const helperLine = JSON.parse(helperRun.stdout.trim().split('\n').at(-1));
assert(
  helperLine.type === 'fatal' && helperLine.message.startsWith('cannot load the runtime library'),
  'Local AI helper did not answer with its protocol',
);
const code = await import(pathToFileURL(resolved('@corral/code-intelligence')).href);
const binary = code.builtCodeHelperPath();
assert(binary && basename(dirname(binary)) === 'bin', 'The code helper is not in the runtime');
if (process.platform !== 'win32') {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'corral-content-check-')));
  const engine = new code.CodeEngine();
  try {
    writeFileSync(join(root, 'first'), 'miss');
    writeFileSync(join(root, 'second'), 'HIT');
    const search = engine.openContentScan(root, { query: 'hit', caseSensitive: false });
    assert(search, 'The bundled content search helper did not start');
    const result = await search.next(
      [
        { path: 'first', bytes: 4 },
        { path: 'second', bytes: 3 },
      ],
      7,
    );
    assert.equal(result.candidate, 'HIT');
    assert.equal(result.scannedFiles, 2);
    assert.equal(result.readBytes, 7);
  } finally {
    await engine.close();
    rmSync(root, { recursive: true, force: true });
  }
}
const probe = spawnSync(contained(binary), ['--serve'], {
  input: [
    { id: 1, op: 'hello' },
    { id: 2, op: 'scan', files: [{ path: 'probe.ts', text: 'debugger;' }] },
  ]
    .map((value) => JSON.stringify(value) + '\n')
    .join(''),
  encoding: 'utf8',
  timeout: 20000,
  windowsHide: true,
  env: process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot ?? 'C:\\Windows' } : {},
});
assert.equal(probe.status, 0, 'Code helper did not exit cleanly');
const [hello, scan] = probe.stdout
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line));
assert(
  hello?.id === 1 && hello.protocol === 1 && hello.languages.length === 31 && hello.rules === 60,
  'Incomplete code helper registry',
);
assert(
  scan?.id === 2 && scan.items[0]?.ruleId === 'no-debugger' && scan.summary?.errors.length === 0,
  'Bundled quality rules are unavailable',
);
contained(require.resolve('node-pty'));
const pty = require('node-pty');
assert.equal(typeof pty.spawn, 'function');
// Windows loads its PTY bindings when a terminal starts, so load them explicitly for packaging.
if (process.platform === 'win32') {
  const requirePty = createRequire(resolved('node-pty'));
  const { loadNativeModule } = requirePty('./utils.js');
  loadNativeModule('conpty');
  loadNativeModule('conpty_console_list');
}
if (process.platform === 'linux') {
  await new Promise((resolve, reject) => {
    const terminal = pty.spawn(
      '/bin/sh',
      ['-c', "printf 'CORRAL_PTY_READY\\n'; read -r input; stty size; printf 'CORRAL_PTY_DONE\\n'"],
      { cols: 80, rows: 24, cwd: server, env: { PATH: '/usr/bin:/bin', TERM: 'xterm-256color' } },
    );
    let output = '';
    let resized = false;
    const timer = setTimeout(() => {
      terminal.kill();
      reject(new Error('Bundled Node PTY shell did not finish'));
    }, 30000);
    terminal.onData((data) => {
      output += data;
      if (!resized && output.includes('CORRAL_PTY_READY')) {
        resized = true;
        terminal.resize(101, 37);
        terminal.write('continue\r');
      }
    });
    terminal.onExit(({ exitCode }) => {
      clearTimeout(timer);
      try {
        assert.equal(exitCode, 0, 'Bundled Node PTY shell failed');
        assert.match(output, /\b37 101\b/, 'PTY resize did not reach the shell');
        assert.match(output, /CORRAL_PTY_DONE/, 'PTY input did not reach the shell');
        resolve();
      } catch (error) {
        reject(error);
      }
    });
  });
}
const native = Object.keys(require.cache).filter((path) => path.endsWith('.node'));
assert(
  native.some((path) => /better-sqlite3|sqlite/.test(path)),
  'SQLite native binding was not loaded',
);
assert(
  native.some((path) => path.includes(`${sep}node-pty${sep}`)),
  'PTY native binding was not loaded',
);
assert(
  native.some((path) => path.includes('ffi-rs')),
  'FFF’s FFI native binding was not loaded',
);
for (const file of Object.keys(require.cache)) contained(file);
for (const file of native) contained(file);
const processEntry = resolved('@corral/adapter-pi/processes');
for (const name of ['windows-job.ps1', 'windows-job.cs'])
  contained(join(dirname(processEntry), name));
for (const [entry, start, protocol] of [
  [pi.WORKER_ENTRY, pi.processChannel, pi.CORE_PROTOCOL_VERSION],
  [pi.SDK_WORKER_ENTRY, pi.sdkProcessChannel, pi.SDK_PROTOCOL_VERSION],
]) {
  assert(entry.endsWith('.js'), 'Pi worker must be compiled');
  assert(Number.isInteger(protocol), 'Pi worker protocol version must be exported');
  contained(entry);
  const channel = start(entry);
  await new Promise((resolve, reject) => {
    let ready = false;
    const timer = setTimeout(() => {
      channel.kill();
      reject(new Error('Pi worker startup timeout'));
    }, 20000);
    channel.onFrame((frame) => {
      if (frame.type === 'ready' && frame.protocolVersion === protocol) {
        ready = true;
        channel.kill();
      }
    });
    channel.onExit(() => {
      clearTimeout(timer);
      if (ready) resolve();
      else reject(new Error('Pi worker did not load'));
    });
  });
}
console.log(
  `Runtime containment verified: ${Object.keys(require.cache).length} loaded modules, SQLite/PTY/FFF bindings, an FFF path query, local AI manifest and helper start, both Pi worker handshakes${process.platform === 'linux' ? ', PTY shell input/101x37 resize/exit' : ''}.`,
);
