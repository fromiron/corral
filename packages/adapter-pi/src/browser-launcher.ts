import { type ChildProcess, spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { PLAYWRIGHT_MCP_VERSION } from '@corral/contracts';
import { MANAGED_REDIRECT_LIMIT, OwnedBrowserLaunch } from './browser-policy.ts';

const launch = OwnedBrowserLaunch.parse(JSON.parse(readFileSync(process.argv[2]!, 'utf8')));
const fixture = launch.kind === 'fixture' ? launch.server : undefined;
if (
  (fixture && (fixture.transport !== 'stdio' || !fixture.browser)) ||
  !['linux', 'darwin', 'win32'].includes(process.platform)
)
  throw new Error('local browser backend unavailable');
const server = fixture?.transport === 'stdio' && fixture.browser ? fixture : undefined;
const recipe = server?.browser;
const target = launch.kind === 'preview' ? launch.target : recipe!;
const timeoutMs = launch.kind === 'preview' ? launch.timeoutMs : server!.timeoutMs;
const executablePath = launch.kind === 'preview' ? launch.executablePath : recipe!.executablePath;
const directory = dirname(process.argv[2]!);
const backend = dirname(fileURLToPath(import.meta.resolve('@playwright/mcp/package.json')));
if (
  JSON.parse(readFileSync(join(backend, 'package.json'), 'utf8')).version !== PLAYWRIGHT_MCP_VERSION
)
  throw new Error('browser backend version mismatch');
const children: ChildProcess[] = [];
const controller = new AbortController();
const stop = () => {
  controller.abort();
  for (const child of children) if (child.exitCode === null) child.kill('SIGTERM');
};
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
process.stdin.once('end', stop);

try {
  if (server && recipe) {
    const url = new URL(recipe.origin);
    const occupied = await new Promise<boolean>((resolve) => {
      const socket = createConnection({ host: '127.0.0.1', port: Number(url.port) });
      socket.once('connect', () => {
        socket.destroy();
        resolve(true);
      });
      socket.once('error', () => {
        socket.destroy();
        resolve(false);
      });
      socket.setTimeout(500, () => {
        socket.destroy();
        resolve(true);
      });
    });
    if (occupied) throw new Error('fixture port is already occupied');
    const dev = spawn(server.argv[0]!, server.argv.slice(1), {
      cwd: process.cwd(),
      env: process.env,
      stdio: 'ignore',
    });
    children.push(dev);
    dev.once('error', stop);
    dev.once('exit', stop);
    const deadline = Date.now() + Math.min(server.timeoutMs, 30000);
    let ready = false;
    while (!controller.signal.aborted && Date.now() < deadline) {
      try {
        const response = await fetch(recipe.origin, {
          redirect: 'error',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(500)]),
        });
        const body = response.body?.getReader();
        let text = '',
          size = 0;
        if (body)
          try {
            while (size <= 65536) {
              const chunk = await body.read();
              if (chunk.done) break;
              size += chunk.value.length;
              text += new TextDecoder().decode(chunk.value);
            }
          } finally {
            await body.cancel();
          }
        if (response.ok && size <= 65536 && text.includes(recipe.readyText)) {
          ready = true;
          break;
        }
      } catch {}
      await delay(50, undefined, { signal: controller.signal });
    }
    if (!ready || controller.signal.aborted) throw new Error('fixture readiness failed');
  }
  const init = join(directory, 'page.mjs');
  writeFileSync(
    init,
    `export default async ({ page }) => {
    const context = page.context();
    const policy = ${JSON.stringify({
      origin: target.origin,
      redirects: launch.kind === 'preview' ? MANAGED_REDIRECT_LIMIT : 0,
      pathPrefix: 'pathPrefix' in target ? target.pathPrefix : undefined,
      webSocketOrigins: launch.kind === 'preview' ? launch.target.webSocketOrigins : [],
    })};
    const allowed = (value, websocket = false) => {
      const url = new URL(value);
      if (url.username || url.password) return false;
      if (websocket ? !policy.webSocketOrigins.includes(url.origin) :
        url.origin !== policy.origin || !['http:', 'https:'].includes(url.protocol)) return false;
      return !policy.pathPrefix || url.pathname.startsWith(policy.pathPrefix.endsWith('/') ?
        policy.pathPrefix : policy.pathPrefix + '/');
    };
    await context.route('**/*', async route => {
      try {
        if (!allowed(route.request().url())) return await route.abort('blockedbyclient');
        let url=route.request().url();
        const method=route.request().method();
        for(let hop=0;;hop++){
          const response=await route.fetch({url,maxRedirects:0,timeout:5000});
          if(response.status()<300 || response.status()>=400) return await route.fulfill({response});
          const to=response.headers().location;
          if(hop>=policy.redirects || !to || !['GET','HEAD'].includes(method) || ![301,302,303,307,308].includes(response.status()))return await route.abort('blockedbyclient');
          url=new URL(to,url).href;
          if(!allowed(url))return await route.abort('blockedbyclient');
          await response.dispose();
        }
      } catch { await route.abort().catch(() => {}); }
    });
    await context.routeWebSocket('**/*', ws => {
      if (!allowed(ws.url(), true)) return ws.close();
      ws.connectToServer();
    });
    if (policy.webSocketOrigins.length) {
      const pageSession = await context.newCDPSession(page);
      const { targetInfo } = await pageSession.send('Target.getTargetInfo');
      if (!targetInfo.browserContextId) throw new Error('Isolated preview context required');
      await pageSession.send('Browser.setPermission', {
        browserContextId: targetInfo.browserContextId,
        origin: policy.origin,
        permission: { name: 'loopback-network' },
        setting: 'granted',
      });
    }
    context.on('page', child => child.on('download', download => { void download.cancel(); }));
    page.on('download', download => { void download.cancel(); });
  };`,
    { mode: 0o600, flag: 'wx' },
  );
  const config = join(directory, 'playwright.json');
  writeFileSync(
    config,
    JSON.stringify({
      browser: {
        browserName: 'chromium',
        isolated: true,
        launchOptions: {
          headless: true,
          executablePath,
          chromiumSandbox: true,
        },
        contextOptions: {
          serviceWorkers: 'block',
          acceptDownloads: false,
          ...(launch.kind === 'preview' ? { extraHTTPHeaders: launch.target.headers } : {}),
        },
        initPage: [init],
      },
      capabilities: ['testing'],
      webmcp: false,
      network: { allowedOrigins: [target.origin] },
      outputDir: join(directory, 'output'),
      imageResponses: 'allow',
      filePaths: 'relative',
      codegen: 'none',
      timeouts: {
        action: Math.min(timeoutMs, 5000),
        navigation: Math.min(timeoutMs, 10000),
        expect: 1000,
        idle: 60000,
      },
    }),
    { mode: 0o600, flag: 'wx' },
  );
  const mcp = spawn(process.execPath, [join(backend, 'cli.js'), '--config', config], {
    env: process.env,
    cwd: directory,
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  children.push(mcp);
  mcp.once('error', stop);
  process.stdin.pipe(mcp.stdin!);
  mcp.stdout!.pipe(process.stdout);
  await new Promise<void>((resolve) => {
    mcp.once('exit', () => resolve());
    mcp.once('error', () => resolve());
  });
} catch {
  process.stderr.write('Owned browser failed to start or stopped.\n');
  process.exitCode = 1;
} finally {
  stop();
  await delay(150);
  for (const child of children) if (child.exitCode === null) child.kill('SIGKILL');
  process.stdin.destroy();
}
