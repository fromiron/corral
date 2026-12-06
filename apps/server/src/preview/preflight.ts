import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, mkdir, mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { isAbsolute, join, posix, win32 } from 'node:path';
import {
  createPreviewBrowserTransport,
  type PreviewBrowserOptions,
  type PreviewBrowserTarget,
} from '@corral/adapter-pi';
import { McpClient } from '@earendil-works/pi-mcp';

export function browserCandidates(
  explicit?: string,
  platform = process.platform,
  env = process.env,
  home = homedir(),
): string[] {
  let installed: string[] = [];
  if (platform === 'darwin') {
    installed = ['Google Chrome', 'Chromium'].flatMap((name) =>
      ['/Applications', posix.join(home, 'Applications')].map((root) =>
        posix.join(root, `${name}.app`, 'Contents/MacOS', name),
      ),
    );
  } else if (platform === 'linux') {
    installed = [
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
    ];
  } else if (platform === 'win32') {
    installed = [
      win32.join(env.ProgramFiles ?? 'C:\\Program Files', 'Google/Chrome/Application/chrome.exe'),
      win32.join(
        env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)',
        'Microsoft/Edge/Application/msedge.exe',
      ),
    ];
  }
  return [explicit, env.CORRAL_BROWSER_EXECUTABLE, ...installed].filter(
    (path): path is string => !!path,
  );
}

function playwrightExecutable(): string | undefined {
  const adapter = createRequire(import.meta.resolve('@corral/adapter-pi'));
  const backend = createRequire(adapter.resolve('@playwright/mcp/package.json'));
  return backend('playwright').chromium.executablePath();
}

type Executable = { path: string; mtimeMs: number };
export async function resolvePreviewBrowser(
  candidates: string[],
  fallback = playwrightExecutable,
): Promise<Executable | null> {
  async function inspect(path?: string) {
    if (!path || !isAbsolute(path)) return null;
    try {
      const info = await stat(path);
      if (!info.isFile()) return null;
      if (process.platform !== 'win32') await access(path, constants.X_OK);
      return { path, mtimeMs: info.mtimeMs };
    } catch {
      return null;
    }
  }
  for (const candidate of candidates) {
    const executable = await inspect(candidate);
    if (executable) return executable;
  }
  try {
    return await inspect(fallback());
  } catch {
    return null;
  }
}

const messages = {
  executable_not_found:
    'Install Chrome or Chromium, or set CORRAL_BROWSER_EXECUTABLE to an executable browser.',
  browser_launch: 'Check that Chrome or Chromium can start headless with its sandbox enabled.',
  page_open: 'Check local loopback access and retry the browser test page.',
  shutdown_check:
    'Browser shutdown could not be confirmed. Check for remaining preview processes and retry.',
};
type Stage = keyof typeof messages;
type Result = { ok: true; executablePath: string } | { ok: false; code: Stage; message: string };
function failure(code: Stage): Result {
  return { ok: false, code, message: messages[code] };
}

function createSession(target: PreviewBrowserTarget, options: PreviewBrowserOptions) {
  const transport = createPreviewBrowserTransport(target, options);
  const client = new McpClient({
    name: 'Corral browser preflight',
    version: '1',
    requestTimeoutMs: options.timeoutMs,
  });
  return {
    connect: () => client.connect(transport),
    callTool: (name: string, args: Record<string, unknown>) => client.callTool(name, args),
    async close() {
      try {
        await client.close();
      } finally {
        await transport.close();
      }
    },
  };
}
type ProbeSession = {
  connect(): Promise<unknown>;
  callTool(
    name: string,
    args: Record<string, unknown>,
  ): Promise<{ isError?: boolean; content: { type: string; text?: unknown }[] }>;
  close(): Promise<void>;
};
type Options = {
  directory: string;
  browserExecutable?: string;
  resolve?: () => Promise<Executable | null>;
  createSession?: (target: PreviewBrowserTarget, options: PreviewBrowserOptions) => ProbeSession;
  timeoutMs?: number;
};

async function deadline<T>(pending: Promise<T>, ms: number) {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      pending,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Browser check timed out')), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function locate(options: Options) {
  return options.resolve
    ? options.resolve()
    : resolvePreviewBrowser(browserCandidates(options.browserExecutable));
}

export async function verifyPreviewBrowserPreflight(options: Options): Promise<Result> {
  const executable = await locate(options).catch(() => null);
  return executable ? probe(options, executable) : failure('executable_not_found');
}

async function probe(options: Options, executable: Executable): Promise<Result> {
  let stage: Stage = 'page_open';
  let launched = false;
  let result: Result;
  let root: string | undefined;
  let session: ProbeSession | undefined;
  const secret = randomUUID();
  const sentinel = `Corral browser check ${randomUUID()}`;
  const page = createServer((request, response) => {
    if (request.url !== '/check' || request.headers['x-corral-preview'] !== secret) {
      response.writeHead(403).end();
      return;
    }
    response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }).end(sentinel);
  });
  const timeoutMs = options.timeoutMs ?? 15000;
  try {
    await new Promise<void>((resolve, reject) => {
      page.once('error', reject);
      page.listen(0, '127.0.0.2', resolve);
    });
    const address = page.address();
    if (!address || typeof address === 'string') throw new Error();
    const origin = `http://127.0.0.2:${address.port}`;
    const target = {
      origin,
      url: `${origin}/check`,
      headers: { 'x-corral-preview': secret },
      webSocketOrigins: [],
    };
    stage = 'browser_launch';
    await mkdir(options.directory, { recursive: true, mode: 0o700 });
    root = await mkdtemp(join(options.directory, 'preflight-'));
    const leaseDirectory = join(root, 'leases');
    await mkdir(leaseDirectory, { mode: 0o700 });
    session = (options.createSession ?? createSession)(target, {
      cwd: root,
      directory: root,
      leaseDirectory,
      executablePath: executable.path,
      timeoutMs,
      revalidate: async () => target,
    });
    await deadline(session.connect(), timeoutMs);
    if ((await deadline(session.callTool('browser_snapshot', {}), timeoutMs)).isError)
      throw new Error();
    launched = true;
    stage = 'page_open';
    if (
      (await deadline(session.callTool('browser_navigate', { url: target.url }), timeoutMs)).isError
    )
      throw new Error();
    const snapshot = await deadline(session.callTool('browser_snapshot', {}), timeoutMs);
    if (
      snapshot.isError ||
      !snapshot.content.some(
        (item) =>
          item.type === 'text' && typeof item.text === 'string' && item.text.includes(sentinel),
      )
    )
      throw new Error();
    result = { ok: true, executablePath: executable.path };
  } catch {
    result = failure(stage);
  }
  try {
    if (session) {
      const shutdownBy = performance.now() + timeoutMs;
      try {
        if (launched && (await deadline(session.callTool('browser_close', {}), timeoutMs)).isError)
          result = failure('shutdown_check');
      } finally {
        await deadline(session.close(), Math.max(1, shutdownBy - performance.now()));
      }
    }
    if (root) {
      if ((await readdir(join(root, 'leases'))).length) return failure('shutdown_check');
      await rm(root, { recursive: true, force: true });
    }
  } catch {
    return failure('shutdown_check');
  } finally {
    if (page.listening) {
      const closed = new Promise<void>((resolve) => page.close(() => resolve()));
      page.closeAllConnections();
      await closed;
    }
  }
  return result;
}

export function createPreviewBrowserVerifier(settings: Options) {
  const options = { ...settings };
  let cached: { path: string; mtimeMs: number; pending: Promise<Result> } | undefined;
  return async () => {
    const executable = await locate(options).catch(() => null);
    if (!executable) {
      cached = undefined;
      return failure('executable_not_found');
    }
    if (cached?.path === executable.path && cached.mtimeMs === executable.mtimeMs)
      return cached.pending;
    const pending = probe(options, executable);
    cached = { ...executable, pending };
    const result = await pending;
    if (!result.ok && cached?.pending === pending) cached = undefined;
    return result;
  };
}
