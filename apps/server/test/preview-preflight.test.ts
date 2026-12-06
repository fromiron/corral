import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import {
  browserCandidates,
  createPreviewBrowserVerifier,
  resolvePreviewBrowser,
  verifyPreviewBrowserPreflight,
} from '../src/preview/preflight.ts';

const roots: string[] = [];
async function temp() {
  const root = await mkdtemp(join(tmpdir(), 'corral-preflight-test-'));
  roots.push(root);
  return root;
}
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

it('orders explicit, environment and platform candidates before Playwright', () => {
  expect(
    browserCandidates('/configured', 'darwin', { CORRAL_BROWSER_EXECUTABLE: '/env' }, '/user'),
  ).toEqual([
    '/configured',
    '/env',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/user/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/user/Applications/Chromium.app/Contents/MacOS/Chromium',
  ]);
  expect(browserCandidates(undefined, 'linux', {}, '/user')).toContain(
    '/usr/bin/google-chrome-stable',
  );
});

it.skipIf(process.platform === 'win32')(
  'requires an executable regular file, including for the fallback',
  async () => {
    const root = await temp();
    const plain = join(root, 'plain'),
      executable = join(root, 'chrome');
    await writeFile(plain, '', { mode: 0o600 });
    await writeFile(executable, '', { mode: 0o700 });
    expect(
      await resolvePreviewBrowser([join(root, 'missing'), root, plain], () => plain),
    ).toBeNull();
    expect((await resolvePreviewBrowser([plain], () => executable))?.path).toBe(executable);
    expect(
      (
        await resolvePreviewBrowser([executable], () => {
          throw Error();
        })
      )?.path,
    ).toBe(executable);
  },
);

it('reports an unavailable executable before starting a probe', async () => {
  const result = await verifyPreviewBrowserPreflight({
    directory: await temp(),
    resolve: async () => null,
  });
  expect(result).toMatchObject({ ok: false, code: 'executable_not_found' });
});

it.each(['browser_launch', 'page_open', 'shutdown_check', 'lease'] as const)(
  'reports %s and keeps raw backend errors private',
  async (failure) => {
    const directory = await temp();
    let closed = false;
    const result = await verifyPreviewBrowserPreflight({
      directory,
      resolve: async () => ({ path: '/fake/chrome', mtimeMs: 1 }),
      createSession: (target, options) => ({
        async connect() {},
        async callTool(name) {
          if (name === 'browser_snapshot' && failure === 'browser_launch')
            return { isError: true, content: [{ type: 'text', text: 'private-error' }] };
          const text =
            failure === 'page_open'
              ? 'wrong page'
              : await (await fetch(target.url, { headers: target.headers })).text();
          return { content: [{ type: 'text', text }] };
        },
        async close() {
          closed = true;
          if (failure === 'shutdown_check') throw Error('private-error');
          if (failure === 'lease') {
            await mkdir(options.leaseDirectory, { recursive: true });
            await writeFile(join(options.leaseDirectory, 'remaining.json'), '{}');
          }
        },
      }),
    });
    expect(result).toMatchObject({
      ok: false,
      code: failure === 'lease' ? 'shutdown_check' : failure,
    });
    expect(JSON.stringify(result)).not.toContain('private-error');
    expect(closed).toBe(true);
  },
);

it('shares concurrent checks and invalidates a pass after replacement of the executable', async () => {
  let mtimeMs = 1;
  let launches = 0;
  const verify = createPreviewBrowserVerifier({
    directory: await temp(),
    resolve: async () => ({ path: '/fake/chrome', mtimeMs }),
    createSession: (target) => ({
      async connect() {
        launches++;
      },
      async callTool() {
        return {
          content: [
            {
              type: 'text',
              text: await (await fetch(target.url, { headers: target.headers })).text(),
            },
          ],
        };
      },
      async close() {},
    }),
  });
  const results = await Promise.all([verify(), verify(), verify()]);
  expect(results.every((result) => result.ok)).toBe(true);
  expect(launches).toBe(1);
  mtimeMs++;
  expect((await verify()).ok).toBe(true);
  expect(launches).toBe(2);
});

it('returns shutdown_check when transport teardown never confirms', async () => {
  const result = await verifyPreviewBrowserPreflight({
    directory: await temp(),
    resolve: async () => ({ path: '/fake/chrome', mtimeMs: 1 }),
    timeoutMs: 50,
    createSession: () => ({
      async connect() {
        throw new Error();
      },
      async callTool() {
        throw new Error();
      },
      close: () => new Promise(() => {}),
    }),
  });
  expect(result).toMatchObject({ ok: false, code: 'shutdown_check' });
});

it.skipIf(!process.env.CORRAL_PREFLIGHT_SMOKE_EXECUTABLE)(
  'real Chrome reads the loopback sentinel and leaves zero leases',
  async () => {
    const directory = await temp();
    const executable = process.env.CORRAL_PREFLIGHT_SMOKE_EXECUTABLE;
    if (!executable) throw Error('Missing smoke executable');
    expect(
      await verifyPreviewBrowserPreflight({
        directory,
        resolve: () => resolvePreviewBrowser([executable], () => undefined),
      }),
    ).toEqual({ ok: true, executablePath: executable });
    expect(await readdir(directory)).toEqual([]);
  },
  60000,
);
