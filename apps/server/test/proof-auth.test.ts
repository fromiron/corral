import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';

const rootDirs: string[] = [];
afterEach(() => {
  for (const dir of rootDirs.splice(0)) rmSync(dir, { force: true, recursive: true });
});
const now = Date.parse('2026-12-01T01:00:00Z');
const scope = {
  sessionId: 'session_one',
  projectId: 'project_a',
  bindingId: 'bind',
  copyGeneration: 2,
  scenarioId: 'account',
  scenarioRevision: 1,
  fingerprint: 'a'.repeat(64),
};
const cookie = {
  name: 'fixture',
  value: 'test-session-marker',
  domain: 'localhost',
  path: '/dashboard',
  expires: now / 1000 + 3600,
  httpOnly: true,
  secure: false,
  sameSite: 'Strict' as const,
};
const origin = 'http://localhost:4100';
const storageState = {
  cookies: [cookie],
  origins: [{ origin, localStorage: [{ name: 'fixture-key', value: 'test-storage-marker' }] }],
};
const login = { origin, storageState, signedInText: 'Sign out' };
async function fixture() {
  const { ProofAuthStore } = await import('../src/proof-brief/auth-state.ts');
  const base = mkdtempSync(join(tmpdir(), 'corral-profile-'));
  rootDirs.push(base);
  let time = now;
  let next = 0;
  const store = new ProofAuthStore(
    base,
    () => time,
    () => 'auth_' + ++next,
  );
  return {
    store,
    base,
    advance: (ms: number) => {
      time += ms;
    },
  };
}
it('protects each test sign-in, reveals only metadata and rejects displaced profiles and changed bindings', async () => {
  const { store, base, advance } = await fixture();
  const receipt = store.save(scope, login);
  expect(receipt).toEqual({
    profileId: 'auth_1',
    origin,
    scenarioId: 'account',
    scenarioRevision: 1,
    expiresAt: '2026-12-01T02:00:00.000Z',
  });
  const files = readdirSync(base, { recursive: true, withFileTypes: true });
  const file = files.find((item) => item.isFile());
  assert(file);
  const target = join(file.parentPath, file.name);
  expect(readFileSync(target, 'utf8')).toContain('test-session-marker');
  if (process.platform !== 'win32') {
    for (const item of files)
      expect(statSync(join(item.parentPath, item.name)).mode & 0o777).toBe(
        item.isFile() ? 0o600 : 0o700,
      );
  }
  for (const changed of [
    { projectId: 'other' },
    { sessionId: 's' },
    { copyGeneration: 3 },
    { bindingId: 'other' },
    { scenarioId: 'other' },
    { scenarioRevision: 2 },
    { fingerprint: 'b'.repeat(64) },
  ]) {
    expect(store.read({ ...scope, ...changed }, receipt.profileId)).toBeNull();
  }
  const active = store.read(scope, receipt.profileId);
  assert(active?.storageState.cookies[0]);
  expect(active.storageState).toEqual(storageState);
  active.storageState.cookies[0].value = 'mutated';
  expect(store.read(scope, receipt.profileId)?.storageState.cookies[0]?.value).toBe(cookie.value);
  const fresh = store.save(scope, login);
  expect(store.forget(scope, receipt.profileId)).toBe(false);
  expect(store.read(scope, receipt.profileId)).toBeNull();
  expect(store.describe(scope)).toEqual(fresh);
  advance(3600_000);
  expect(store.read(scope, fresh.profileId)).toBeNull();
  expect(store.describe(scope)).toBeNull();
});
it('hides expired sign-ins without deleting their files on a passive metadata read', async () => {
  const { store, base, advance } = await fixture();
  const saved = store.save(scope, login);
  const stored = () =>
    readdirSync(base, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
  advance(3600_000);
  expect(store.describe(scope)).toBeNull();
  expect(stored()).toHaveLength(1);
  expect(store.read(scope, saved.profileId)).toBeNull();
  expect(stored()).toHaveLength(0);
});

it('refuses cross-origin state, nonlocal addresses, expired credentials, insecure fixtures and unexpected private fields', async () => {
  const { store, base } = await fixture();
  for (const invalid of [
    { origin: 'http://localhost:4101' },
    { origin: 'http://127.0.0.1:4100' },
    { storageState: { cookies: [{ ...cookie, domain: 'other.example' }], origins: [] } },
    {
      storageState: {
        cookies: [],
        origins: [...storageState.origins, { origin: 'https://other.example', localStorage: [] }],
      },
    },
    { storageState: { ...storageState, credentials: [{ key: 'notAllowed' }] } },
    { storageState: { cookies: [{ ...cookie, expires: now / 1000 - 1 }], origins: [] } },
    { storageState: { cookies: [{ ...cookie, sameSite: 'None' }], origins: [] } },
    { storageState: { cookies: [], origins: [] } },
    { signedInText: '   ' },
    { signedInText: 'Bearer secret-credential' },
    ...[
      'https://localhost:4100',
      'http://localhost',
      'http://user:pass@localhost:4100',
      'http://127.0.0.1:70000',
      'http://127.0.0.1:7000/',
      'http://localhost:80',
      'http://localhost:4100/path',
      'http://127.1:4100',
      'http://192.168.0.1:4100',
      'http://localhost.test:4100',
    ].map((origin) => ({
      origin,
      storageState: { ...storageState, origins: [{ ...storageState.origins[0], origin }] },
    })),
  ]) {
    expect(() => store.save(scope, { ...login, ...invalid })).toThrow(/^Test sign-in unavailable$/);
  }
  expect(readdirSync(base)).toHaveLength(0);
  const receipt = store.save(scope, login);
  if (process.platform !== 'win32') {
    const file = readdirSync(base, { recursive: true, withFileTypes: true }).find((item) =>
      item.isFile(),
    );
    assert(file);
    chmodSync(join(file.parentPath, file.name), 0o644);
    expect(store.read(scope, receipt.profileId)).toBeNull();
  }
});
it('keeps proof.test, managed preview, fixture and developer origins exact and erases only the selected scope', async () => {
  const { store } = await fixture();
  for (const [i, source] of [
    'http://proof.test',
    'http://127.0.0.2:5000',
    'http://127.0.0.1:5000',
    origin,
  ].entries()) {
    const binding = { ...scope, sessionId: 's' + i };
    const state = {
      cookies: [],
      origins: [{ origin: source, localStorage: [{ name: 'app', value: 'fixture' }] }],
    };
    const profile = store.save(binding, { ...login, origin: source, storageState: state });
    expect(store.read(binding, profile.profileId)?.storageState).toEqual(state);
    expect(profile.expiresAt).toBe('2026-12-02T01:00:00.000Z');
  }
  const other = { ...scope, projectId: 'project_b' };
  const profile = store.save(other, login);
  store.removeSession(scope.projectId, 's1');
  expect(store.describe({ ...scope, sessionId: 's1' })).toBeNull();
  expect(store.describe({ ...scope, sessionId: 's2' })).not.toBeNull();
  store.removeProject(scope.projectId);
  expect(store.describe({ ...scope, sessionId: 's2' })).toBeNull();
  expect(store.describe(other)).toEqual(profile);
  expect(store.forget(other, profile.profileId)).toBe(true);
  expect(store.describe(other)).toBeNull();
});

it('seeds separate copies for each side and discards a successful base when head loses authentication', async () => {
  const { capturePair, CaptureFailure } = await import('../src/proof-brief/pair-capture.ts');
  const { gitText } = await import('../src/files/git.ts');
  const { PNG } = await import('pngjs');
  const dir = mkdtempSync(join(tmpdir(), 'corral-auth-copy-'));
  rootDirs.push(dir);
  await gitText(dir, ['init', '-q']);
  const tree = await gitText(dir, ['write-tree']);
  const sides: string[] = [];
  const opts = {
    scenario,
    authState: structuredClone(login),
    baseTree: tree,
    headTree: tree,
    copyRoot: join(dir, 'copies'),
    sourceDirectory: dir,
    preflight: async () => true,
    current: async () => true,
    now: () => new Date(now).toISOString(),
  };
  const capture: import('../src/proof-brief/pair-capture.ts').CaptureInput['capture'] = async ({
    authState,
    side,
  }) => {
    if (!authState || authState.storageState.cookies[0]?.value !== cookie.value)
      throw new Error('missing seed');
    sides.push(side);
    authState.storageState.cookies[0].value = 'changed';
    return [PNG.sync.write(new PNG({ width: 240, height: 120 }))];
  };
  const pair = await capturePair({ ...opts, capture });
  expect(sides).toEqual(['base', 'head']);
  expect(pair.block.pairs).toMatchObject([{ private: true }]);
  expect(pair.images.size).toBe(2);
  expect(JSON.stringify(pair.block)).not.toContain('test-session-marker');
  expect(opts.authState).toEqual(login);
  const aborted = await capturePair({
    ...opts,
    capture: async (input) => {
      if (input.side === 'head') throw new CaptureFailure('auth_failed');
      return capture(input);
    },
  });
  expect(aborted.block).toMatchObject({
    pairs: [],
    provenance: { kind: 'unavailable', reason: 'auth_failed' },
  });
  expect(aborted.images.size).toBe(0);
});
const scenario: import('@corral/contracts').VisualScenarioConfig = {
  scenarioId: 'account',
  revision: 1,
  serviceCommandId: 'fixture',
  name: 'Account',
  route: '/dashboard',
  viewports: [{ label: 'phone', width: 240, height: 120 }],
  themes: ['light'],
  readiness: { kind: 'selector', value: '#ready', timeoutMs: 2500 },
};

it.skipIf(!process.env.CORRAL_BROWSER_EXECUTABLE)(
  'captures only a signed-in owned app across the four logical origins and refuses redirects and rotations',
  async () => {
    const { capturePair } = await import('../src/proof-brief/pair-capture.ts');
    const { browserCapture } = await import('../src/proof-brief/browser.ts');
    const { systemTimers } = await import('../src/runtime.ts');
    const { gitText } = await import('../src/files/git.ts');
    const { writeFile } = await import('node:fs/promises');
    const { createServer } = await import('node:http');
    let escaped = 0;
    const outside = createServer((_req, res) => {
      escaped++;
      res.end('outside');
    });
    await new Promise<void>((ok) => outside.listen(0, '127.0.0.1', ok));
    const outsidePort = (outside.address() as { port: number }).port;
    const dir = mkdtempSync(join(tmpdir(), 'corral-auth-browser-'));
    rootDirs.push(dir);
    try {
      await gitText(dir, ['init', '-q']);
      const script = `import http from 'node:http';
import {readFileSync} from 'node:fs';
const mode=readFileSync('mode','utf8');
const actual='http://127.0.0.1:'+process.env.PORT;
http.createServer((req,res)=>{
 if(req.headers['x-corral-preview']||req.headers.host!=='127.0.0.1:'+process.env.PORT)return res.writeHead(403).end();
 if(mode==='redirect'&&req.url==='/dashboard')return res.writeHead(302,{location:'/login'}).end();
 if(mode==='expired')return res.writeHead(401).end();
 if(req.url==='/check'){
   const ok=req.method==='POST'&&req.headers.cookie==='fixture=test-session-marker'&&req.headers.origin===actual&&req.headers.referer===actual+'/dashboard';
   return res.writeHead(ok?200:403).end();
 }
 if(req.url==='/favicon.ico')return res.writeHead(204).end();
 if(req.url!=='/dashboard'&&req.url!=='/login')return res.writeHead(404).end();
 if(mode==='cookie')res.setHeader('set-cookie','fixture=changed; HttpOnly; Path=/; SameSite=Strict');
 res.setHeader('content-type','text/html').end(\`<div id="ready">Page</div><script>
 (async()=>{
 if(localStorage.getItem('app')!=='local-fixture'||document.cookie)return;
 const database=await new Promise(ok=>{const request=indexedDB.open('localData');request.onsuccess=()=>ok(request.result)});
 const record=await new Promise(ok=>{const request=database.transaction('data').objectStore('data').get('session');request.onsuccess=()=>ok(request.result)});
 database.close();
 if(record!=='example')return;
 if(\${JSON.stringify(mode)}==='storage')localStorage.setItem('app','changed');
 if(\${JSON.stringify(mode)}==='database'){const request=indexedDB.deleteDatabase('localData');await new Promise(ok=>request.onsuccess=ok);}
 const check=await fetch('/check',{method:'POST'});
 await fetch('http://127.0.0.1:${outsidePort + 0}/outside',{mode:'no-cors'}).catch(()=>{});
 if(check.ok&&\${JSON.stringify(mode)}!=='signed-out')document.querySelector('div').textContent='Sign out';
 })();
 </script>\`);
}).listen(Number(process.env.PORT),process.env.HOST);`;
      await writeFile(join(dir, 'app.mjs'), script);
      const createTree = async (mode: string) => {
        await writeFile(join(dir, 'mode'), mode);
        await gitText(dir, ['add', 'app.mjs', 'mode']);
        return gitText(dir, ['write-tree']);
      };
      const base = await createTree('base');
      assert(process.env.CORRAL_BROWSER_EXECUTABLE);
      const capture = browserCapture(
        { id: 'fixture', command: 'node app.mjs' },
        process.env.CORRAL_BROWSER_EXECUTABLE,
        systemTimers,
        () => {},
      );
      const run = async (source: string, mode: string) => {
        const authState = {
          origin: source,
          signedInText: 'Sign out',
          storageState: {
            cookies: [{ ...cookie, expires: -1, domain: new URL(source).hostname, path: '/' }],
            origins: [
              {
                origin: source,
                localStorage: [{ name: 'app', value: 'local-fixture' }],
                indexedDB: [
                  {
                    name: 'localData',
                    version: 1,
                    stores: [
                      {
                        name: 'data',
                        autoIncrement: false,
                        records: [{ key: 'session', value: 'example' }],
                        indexes: [],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        };
        return capturePair({
          scenario,
          authState,
          baseTree: base,
          headTree: await createTree(mode),
          sourceDirectory: dir,
          copyRoot: join(dir, 'copies'),
          now: () => new Date().toISOString(),
          preflight: async () => true,
          current: async () => true,
          capture,
        });
      };
      for (const source of [
        'http://proof.test',
        origin,
        'http://127.0.0.2:6551',
        'http://127.0.0.1:' + outsidePort,
      ]) {
        const result = await run(source, 'head');
        expect(result.block.provenance, source).toMatchObject({ kind: 'observed' });
        expect(result.block.pairs).toMatchObject([{ private: true }]);
        expect(result.images.size).toBe(2);
      }
      for (const mode of ['redirect', 'expired', 'cookie', 'storage', 'database', 'signed-out']) {
        const result = await run(origin, mode);
        expect(result.block.provenance, mode).toEqual({
          kind: 'unavailable',
          reason: 'auth_failed',
        });
        expect(result.images.size).toBe(0);
      }
      expect(escaped).toBe(0);
    } finally {
      outside.closeAllConnections();
      await new Promise<void>((resolve) => outside.close(() => resolve()));
    }
  },
  120000,
);
