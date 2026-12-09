import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { Http, type HttpOptions, HttpSseTransport } from '@corral/client';
import type { AutoModelChoice, CreateRunRequest, StartRunRequest } from '@corral/contracts';
import type { StartRunResult } from '@corral/core';
import { acquireDatabaseLock } from '@corral/storage-sqlite';
import { z } from 'zod';

const Record = z.strictObject({
  workspaceId: z.uuid(),
  backendSessionId: z.string(),
  pid: z.int().positive(),
  origin: z.string(),
  bootstrap: z.string().min(1),
});
type Record = z.infer<typeof Record>;
function statePath(id: string) {
  const base =
    process.env.XDG_RUNTIME_DIR || process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state');
  return join(base, 'corral', id, 'server-runtime.json');
}
function read(path: string) {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}
function forget(path: string, raw: string) {
  if (read(path) === raw) rmSync(path, { force: true });
}
export function publishStudio(
  origin: string,
  workspaceId: string,
  backendSessionId: string,
  bootstrap: string,
) {
  const path = statePath(workspaceId);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  rmSync(path, { force: true });
  const raw = JSON.stringify({
    origin,
    workspaceId,
    backendSessionId,
    bootstrap,
    pid: process.pid,
  } satisfies Record);
  writeFileSync(path, raw, { flag: 'wx', mode: 0o600 });
  return () => forget(path, raw);
}
function ownerAlive(root: string, pid: number) {
  try {
    process.kill(pid, 0);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EPERM') return false;
  }
  const lock = join(root, '.corral', 'server.lock.db');
  if (!existsSync(lock)) return false;
  try {
    acquireDatabaseLock(lock)();
    return false;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'WORKSPACE_IN_USE';
  }
}
function address(raw: string) {
  try {
    const url = new URL(raw);
    if (
      url.protocol === 'http:' &&
      !url.username &&
      !url.password &&
      url.pathname === '/' &&
      !url.search &&
      ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    )
      return url;
  } catch {}
  throw new Error('Studio requires a loopback bootstrap link.');
}
export interface StudioConnection {
  origin: string;
  http: Http;
  transport: HttpSseTransport;
}
export async function openExecStudio(
  workspace: string,
  explicit?: string,
  choice?: AutoModelChoice,
): Promise<StudioConnection | null> {
  const id = read(join(workspace, '.corral', 'workspace-id'))?.trim();
  if (!id || !z.uuid().safeParse(id).success) {
    if (explicit) throw new Error('Studio workspace does not match.');
    return null;
  }
  const path = statePath(id);
  const raw = explicit ? null : read(path);
  if (!explicit && !raw) return null;
  let origin: string, token: string;
  try {
    const stored = raw ? Record.parse(JSON.parse(raw)) : null;
    const url = address(explicit ?? stored!.origin);
    origin = url.origin;
    token = explicit
      ? (new URLSearchParams(url.hash.slice(1)).get('bootstrap') ?? '')
      : stored!.bootstrap;
    if (
      !token ||
      (stored &&
        (stored.workspaceId !== id ||
          stored.origin !== origin ||
          !ownerAlive(workspace, stored.pid)))
    )
      throw new Error();
    const health = await fetch(origin + '/api/v1/health', {
      redirect: 'error',
      signal: AbortSignal.timeout(3000),
    });
    const info = (await health.json()) as {
      workspaceId?: string;
      backendSessionId?: string;
      studio?: boolean;
    };
    if (
      !health.ok ||
      !info.studio ||
      info.workspaceId !== id ||
      (stored && info.backendSessionId !== stored.backendSessionId)
    )
      throw new Error();
  } catch {
    if (raw !== null) {
      forget(path, raw);
      return null;
    }
    throw new Error('Studio link is unavailable or belongs to another workspace.');
  }
  return connectExecStudio(origin, token, choice);
}
export async function connectExecStudio(
  origin: string,
  token: string,
  choice?: AutoModelChoice,
): Promise<StudioConnection> {
  const login = await fetch(origin + '/api/v1/session', {
    method: 'POST',
    redirect: 'error',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  const cookie = login.headers.get('set-cookie')?.split(';')[0];
  if (!login.ok || !cookie) throw new Error('Studio authentication failed.');
  const options: HttpOptions = {
    baseUrl: origin,
    fetch: (input, init) => {
      const headers = new Headers(init?.headers);
      headers.set('origin', origin);
      headers.set('cookie', cookie);
      return fetch(input, { ...init, headers, redirect: 'error' });
    },
  };
  const http = new Http(options);
  class ExecTransport extends HttpSseTransport {
    override async startRun(request: StartRunRequest | CreateRunRequest): Promise<StartRunResult> {
      if (!('definition' in request)) return super.startRun(request);
      const payload = {
        commandId: request.commandId,
        mode: request.mode,
        ...(choice
          ? { choice, brief: request.definition.input.brief }
          : { definition: request.definition }),
      };
      const response = await http.request('/cli/runs', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      const result = (await response.json()) as StartRunResult;
      if (!result.receipt) throw new Error('Studio could not start the request.');
      return result;
    }
  }
  return { origin, http, transport: new ExecTransport(options) };
}
