import { createServer } from 'node:net';
import { basename, dirname } from 'node:path';

export type WorkspaceFile =
  | '.corral-state/config.json'
  | '.corral-state/corral.db'
  | '.corral-state/workspace-id';

export type StartupProblem =
  | { kind: 'damaged'; file: WorkspaceFile; detail?: string }
  | { kind: 'denied'; file: string | null }
  | { kind: 'not_a_folder' }
  | { kind: 'in_use' }
  | { kind: 'port_in_use'; port: number }
  | { kind: 'port_denied'; port: number }
  | { kind: 'unknown' };

export const STARTUP_FAILED = 'CORRAL_STARTUP_FAILED';
export const WORKSPACE_IN_USE = 'WORKSPACE_IN_USE';
export const CREDENTIALS_DAMAGED = 'CREDENTIALS_DAMAGED';

export class StartupError extends Error {
  readonly code = STARTUP_FAILED;
  readonly problem: StartupProblem;
  constructor(problem: StartupProblem) {
    super(startupMessage(problem));
    this.problem = problem;
  }
}

export const damagedFile = (file: WorkspaceFile, detail?: string) =>
  new StartupError({ kind: 'damaged', file, ...(detail ? { detail } : {}) });

const codeOf = (error: unknown) =>
  typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code: unknown }).code)
    : '';

function workspaceLabel(path: unknown): string | null {
  if (typeof path !== 'string') return null;
  if (basename(path) === '.corral-state') return '.corral-state';
  if (basename(dirname(path)) === '.corral-state') return `.corral-state/${basename(path)}`;
  return null;
}

export function startupProblem(error: unknown): StartupProblem {
  const code = codeOf(error);
  if (code === STARTUP_FAILED) return (error as StartupError).problem;
  if (code === WORKSPACE_IN_USE) return { kind: 'in_use' };
  const syscall = (error as { syscall?: unknown } | null)?.syscall;
  const port = Number((error as { port?: unknown } | null)?.port);
  if (syscall === 'listen' && code === 'EADDRINUSE') return { kind: 'port_in_use', port };
  if (syscall === 'listen' && (code === 'EACCES' || code === 'EPERM'))
    return { kind: 'port_denied', port };
  if (
    code === 'EACCES' ||
    code === 'EPERM' ||
    code === 'SQLITE_CANTOPEN' ||
    code === 'SQLITE_READONLY'
  )
    return { kind: 'denied', file: workspaceLabel((error as { path?: unknown }).path) };
  if (code === 'ENOTDIR' || code === 'EEXIST') return { kind: 'not_a_folder' };
  return { kind: 'unknown' };
}

export function startupMessage(problem: StartupProblem): string {
  switch (problem.kind) {
    case 'damaged':
      return {
        '.corral-state/config.json': `.corral-state/config.json cannot be read${problem.detail ? ` (${problem.detail})` : ''}. Fix it or restore a copy; moving it aside opens the workspace with default settings, without the model profiles, endpoints and limits saved in it.`,
        '.corral-state/corral.db':
          '.corral-state/corral.db is damaged. Restore it from a backup; moving it aside with its -wal and -shm files opens an empty workspace, and the sessions and run history in it are lost.',
        '.corral-state/workspace-id':
          '.corral-state/workspace-id is damaged. Move it aside and Corral makes a new one; sessions and runs are kept.',
      }[problem.file];
    case 'denied':
      return `Corral cannot read or write ${problem.file ?? 'the workspace folder'}. Give this user access to it, then start again.`;
    case 'not_a_folder':
      return 'The workspace path is not a folder. Choose a folder.';
    case 'in_use':
      return 'This workspace is already open in another Corral server. Stop that server or choose another folder.';
    case 'port_in_use':
      return `Port ${problem.port} is already in use. Stop the server using it or choose another port (0 picks a free one).`;
    case 'port_denied':
      return `This user may not open port ${problem.port}. Choose a port from 1024 to 65535.`;
    case 'unknown':
      return 'Corral could not open this workspace for an unknown reason.';
  }
}

export function describeStartupFailure(error: unknown): string {
  return startupMessage(startupProblem(error));
}

export function credentialsDamaged(): Error {
  return Object.assign(
    new Error(
      "credentials.json in Corral's settings folder is damaged. Move it aside, then connect again; the keys and sign-ins saved in it are lost.",
    ),
    { code: CREDENTIALS_DAMAGED },
  );
}

export function credentialsDamage(error: unknown): Error | null {
  for (let current = error, depth = 0; current && depth < 5; depth++) {
    if (codeOf(current) === CREDENTIALS_DAMAGED) return current as Error;
    current = (current as { cause?: unknown }).cause;
  }
  return null;
}

export async function ensurePortFree(host: string, port: number): Promise<void> {
  if (port === 0) return;
  await new Promise<void>((resolve, reject) => {
    const probe = createServer();
    probe.once('error', (error) => reject(new StartupError(startupProblem(error))));
    probe.listen({ host, port, exclusive: true }, () => probe.close(() => resolve()));
  });
}

export const INVALID_PORT = '--port must be a whole number from 0 to 65535.';

export function parsePort(value: string | undefined): number | null {
  if (value === undefined || !/^\d{1,5}$/.test(value)) return null;
  const port = Number(value);
  return port <= 65535 ? port : null;
}

export function argumentFailure(error: unknown, help: string): string {
  const message = error instanceof Error ? error.message : '';
  const option = /'(-[^' ]+)/.exec(message)?.[1] ?? '';
  switch (codeOf(error)) {
    case 'ERR_PARSE_ARGS_UNKNOWN_OPTION':
      return `Unknown option ${option}. See ${help}.`;
    case 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE':
      return /does not take an argument/.test(message)
        ? `${option} takes no value. See ${help}.`
        : `${option} needs a value. See ${help}.`;
    case 'ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL':
      return `Unexpected argument. See ${help}.`;
    default:
      return `The arguments could not be read. See ${help}.`;
  }
}
