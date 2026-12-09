import type { ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { rm } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import type { GitCloneErrorCode, GitCloneFailure, Scheduler } from '@corral/contracts';
import { killProcessGroup, processGroupGone } from '../files/process-group.ts';
import { spawnOwnedProcess } from '../processes/owned-process.ts';

type ClonePhase = NonNullable<GitCloneFailure['detail']>['phase'];
interface CloneOwner {
  child?: ChildProcess;
  stop?: 'cancelled' | 'timeout';
  promise: Promise<void>;
}
interface CloneDeps {
  spawn: typeof spawnOwnedProcess;
  timers: Scheduler;
  newId(): string;
}

const gitDiagnostics: readonly [GitCloneErrorCode, RegExp][] = [
  [
    'GIT_CLONE_AUTH_REQUIRED',
    /(?:^fatal: (authentication failed|could not read (?:Username|Password))|: (Permission denied) \((?:publickey|keyboard-interactive|password)(?:,|\))|: (The requested URL returned error: 40[13]))/im,
  ],
  [
    'GIT_CLONE_REPOSITORY_NOT_FOUND',
    /^(?:remote: (Repository not found)|fatal: (?:repository .+ (not found|does not exist)|.+ (does not appear to be a git repository)))/im,
  ],
  [
    'GIT_CLONE_NETWORK_FAILED',
    /\b(Could not resolve host(?:name)?|could not resolve proxy|failed to connect|connection (?:timed out|refused|reset by peer)|network is unreachable|couldn't connect to server)\b/i,
  ],
  ['GIT_CLONE_DESTINATION_EXISTS', /^fatal: destination path .+ (already exists)/im],
  [
    'GIT_CLONE_DESTINATION_UNWRITABLE',
    /^(?:fatal|error): (?:could not create|cannot (?:create|mkdir|write)|unable to (?:create|write)|failed to create).+: (Permission denied|Read-only file system|No space left on device|Not a directory)/im,
  ],
];

function gitFailure(
  phase: ClonePhase,
  exitCode: number | null,
  stderr: string,
  cwd: string,
  spawnError?: string,
): GitCloneFailure {
  if (spawnError === 'ENOENT' || spawnError === 'ENOTDIR') {
    const missingGit =
      spawnError === 'ENOENT' && statSync(cwd, { throwIfNoEntry: false })?.isDirectory();
    return {
      code: missingGit ? 'GIT_NOT_INSTALLED' : 'GIT_CLONE_DESTINATION_UNWRITABLE',
      detail: { phase, exitCode, diagnostic: spawnError },
    };
  }
  for (const [code, pattern] of gitDiagnostics) {
    const diagnostic = pattern.exec(stderr)?.slice(1).find(Boolean);
    if (diagnostic) return { code, detail: { phase, exitCode, diagnostic } };
  }
  return { code: 'GIT_CLONE_FAILED', detail: { phase, exitCode, diagnostic: '[redacted]' } };
}

const cloneRefusals = {
  GIT_CLONE_DESTINATION_EXISTS: 'The destination already exists. Choose a new folder.',
  GIT_CLONE_DESTINATION_UNWRITABLE:
    'The destination folder could not be created. Choose a writable parent folder.',
  IDEMPOTENCY_CONFLICT: 'This command was already used for another clone.',
};
export class CloneRequestError extends Error {
  readonly code: keyof typeof cloneRefusals;
  constructor(code: CloneRequestError['code']) {
    super(cloneRefusals[code]);
    this.code = code;
  }
}

function reserveDestination(path: string) {
  try {
    const destination = join(realpathSync(dirname(resolve(path))), basename(path));
    mkdirSync(destination);
    return destination;
  } catch (error) {
    throw new CloneRequestError(
      (error as NodeJS.ErrnoException).code === 'EEXIST'
        ? 'GIT_CLONE_DESTINATION_EXISTS'
        : 'GIT_CLONE_DESTINATION_UNWRITABLE',
    );
  }
}

export interface CloneOperation {
  id: string;
  commandId: string;
  destination: string;
  state: 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted';
  progress: string;
  error?: GitCloneFailure;
  cleanupConfirmed: boolean;
  partialDirectory: boolean;
}
interface StoredClone extends CloneOperation {
  requestHash: string;
  directoryIdentity: string;
}
function cloneView({
  requestHash: _hash,
  directoryIdentity: _directory,
  ...operation
}: StoredClone): CloneOperation {
  return operation;
}

const timers: Scheduler = {
  after: (ms, callback) => {
    const timer = setTimeout(callback, ms);
    return () => clearTimeout(timer);
  },
};

function validateSource(source: string) {
  if (/[\0\r\n]/.test(source) || source.startsWith('-'))
    throw new Error('Invalid repository source.');
  if (/^https?:\/\//i.test(source)) {
    const url = new URL(source);
    if (url.username || url.password || url.search || url.hash)
      throw new Error('Repository URLs must not contain credentials, queries or fragments.');
    if (url.protocol !== 'https:') throw new Error('Use an HTTPS or SSH repository URL.');
  } else if (/^ssh:\/\//i.test(source)) {
    const url = new URL(source);
    if (url.password || url.search || url.hash)
      throw new Error('Repository URLs must not contain credentials.');
  } else if (!/^[\w.-]+@[\w.-]+:[^\s]+$/.test(source) && !isAbsolute(source)) {
    throw new Error('Use an HTTPS URL, SSH URL or absolute local repository path.');
  }
}

export class ProjectClones {
  private readonly path: string;
  private readonly template: string;
  private operations: StoredClone[];
  private readonly live = new Map<string, CloneOwner>();
  private readonly deps: CloneDeps;
  constructor(root: string, deps: Partial<CloneDeps> = {}) {
    this.deps = { spawn: spawnOwnedProcess, timers, newId: randomUUID, ...deps };
    mkdirSync(root, { recursive: true });
    this.template = join(root, 'empty-git-template');
    mkdirSync(this.template, { recursive: true });
    this.path = join(root, 'clones.json');
    this.operations = existsSync(this.path) ? JSON.parse(readFileSync(this.path, 'utf8')) : [];
    for (const op of this.operations) {
      if (op.state === 'running') {
        op.state = 'interrupted';
        op.progress =
          'Server restarted. The partial directory is retained; no process was replayed.';
        op.cleanupConfirmed = false;
      }
    }
    this.persist();
  }
  private persist() {
    const temporary = `${this.path}.${this.deps.newId()}.tmp`;
    writeFileSync(temporary, JSON.stringify(this.operations), { mode: 0o600 });
    renameSync(temporary, this.path);
  }
  list() {
    return this.operations.map(cloneView);
  }
  get(id: string) {
    const op = this.operations.find((item) => item.id === id);
    if (!op) throw new Error('Clone operation does not exist.');
    return cloneView(op);
  }
  start(input: { commandId: string; source: string; destination: string }) {
    const requestHash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    const previous = this.operations.find((item) => item.commandId === input.commandId);
    if (previous) {
      if (previous.requestHash !== requestHash) throw new CloneRequestError('IDEMPOTENCY_CONFLICT');
      return cloneView(previous);
    }
    validateSource(input.source);
    if (!isAbsolute(input.destination)) throw new Error('Choose an absolute destination path.');
    const destination = reserveDestination(input.destination);
    const identity = lstatSync(destination, { bigint: true });
    const op: StoredClone = {
      id: `clone_${this.deps.newId()}`,
      commandId: input.commandId,
      destination,
      state: 'running',
      progress: 'Receiving repository',
      cleanupConfirmed: true,
      partialDirectory: true,
      requestHash,
      directoryIdentity: `${identity.dev}:${identity.ino}`,
    };
    this.operations.push(op);
    this.persist();
    const owner: CloneOwner = { promise: Promise.resolve() };
    this.live.set(op.id, owner);
    owner.promise = this.execute(op, input.source, owner);
    return cloneView(op);
  }
  private async execute(op: CloneOperation, source: string, owner: CloneOwner) {
    try {
      const cloned = await this.phase(
        op,
        owner,
        [
          'clone',
          '--no-checkout',
          '--no-local',
          '--progress',
          `--template=${this.template}`,
          '--',
          source,
          op.destination,
        ],
        'clone',
      );
      if (!cloned || owner.stop) return;
      let hasRefs = false;
      if (
        !(await this.phase(
          op,
          owner,
          ['-C', op.destination, 'for-each-ref', '--count=1', '--format=%(objectname)'],
          'inspect',
          (chunk) => {
            if (chunk.trim()) hasRefs = true;
          },
        ))
      )
        return;
      op.progress = 'Checking out files';
      this.persist();
      const checkedOut = await this.phase(
        op,
        owner,
        ['-C', op.destination, 'read-tree', ...(hasRefs ? ['--reset', '-u', 'HEAD'] : ['--empty'])],
        'checkout',
      );
      if (checkedOut && !owner.stop) {
        op.state = 'completed';
        op.partialDirectory = false;
        op.progress = 'Cloned. Link the folder, then explicitly choose whether to trust it.';
      }
    } catch {
      op.state = 'failed';
      op.error = { code: 'GIT_CLONE_FAILED' };
      op.progress = 'Clone failed. Check Git access and the repository address.';
    } finally {
      if (owner.stop === 'cancelled' && op.cleanupConfirmed) {
        op.state = 'cancelled';
        op.error = { code: 'GIT_CLONE_CANCELLED' };
        op.progress = 'Cancelled; processes stopped. The partial directory can be removed.';
      } else if (op.state === 'running') {
        op.state = 'failed';
        op.error ??= { code: 'GIT_CLONE_FAILED' };
        op.progress = 'Clone failed. The partial directory is retained.';
      }
      this.persist();
      this.live.delete(op.id);
    }
  }
  private async phase(
    op: CloneOperation,
    owner: CloneOwner,
    args: string[],
    phase: ClonePhase,
    output?: (chunk: string) => void,
  ) {
    if (owner.stop) return false;
    const checkout = phase !== 'clone';
    const env: Record<string, string> = {
      LC_ALL: 'C',
      GIT_TERMINAL_PROMPT: '0',
      GIT_CONFIG_COUNT: '0',
    };
    for (const key of [
      'PATH',
      'Path',
      'SystemRoot',
      'WINDIR',
      'HOME',
      'USERPROFILE',
      'APPDATA',
      'LOCALAPPDATA',
      'TEMP',
      'TMP',
      'SSH_AUTH_SOCK',
    ])
      if (process.env[key]) env[key] = process.env[key] ?? '';
    if (checkout) {
      env.GIT_CONFIG_NOSYSTEM = '1';
      env.GIT_CONFIG_GLOBAL = process.platform === 'win32' ? 'NUL' : '/dev/null';
    }
    const cwd = dirname(op.destination);
    let child: ChildProcess;
    try {
      child = this.deps.spawn(
        'git',
        ['-c', `core.hooksPath=${this.template}`, '-c', 'core.fsmonitor=false', ...args],
        { cwd, env, windowsHide: true },
      );
    } catch (error) {
      op.error = gitFailure(phase, null, '', cwd, (error as NodeJS.ErrnoException).code);
      return false;
    }
    owner.child = child;
    op.cleanupConfirmed = false;
    this.persist();
    if (output) child.stdout?.on('data', (chunk: Buffer) => output(chunk.toString()));
    else child.stdout?.resume();
    let stderr = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString();
      stderr = (stderr + text).slice(-16_384);
      const percentage = text.match(/(\d{1,3})%/);
      if (percentage) {
        op.progress = `${checkout ? 'Checking out' : 'Receiving repository'}: ${percentage[1]}%`;
        this.persist();
      }
    });
    const cancelTimeout = this.deps.timers.after(10 * 60_000, () => {
      owner.stop ??= 'timeout';
      killProcessGroup(child);
    });
    let spawnError: string | undefined;
    const code = await new Promise<number | null>((resolve) => {
      child.once('error', (error: NodeJS.ErrnoException) => {
        spawnError = error.code;
        resolve(null);
      });
      child.once('close', (code) => resolve(code));
    });
    cancelTimeout();
    killProcessGroup(child);
    op.cleanupConfirmed = child.pid ? await processGroupGone(child.pid, this.deps.timers) : true;
    if (code === 0 && op.cleanupConfirmed && !owner.stop) return true;
    op.error =
      owner.stop === 'timeout'
        ? { code: 'GIT_CLONE_TIMEOUT' }
        : gitFailure(phase, code, stderr, cwd, spawnError);
    return false;
  }
  cancel(id: string) {
    const owner = this.live.get(id);
    if (owner) {
      owner.stop ??= 'cancelled';
      if (owner.child) killProcessGroup(owner.child);
    }
    return this.get(id);
  }
  async wait(id: string) {
    await this.live.get(id)?.promise;
    return this.get(id);
  }
  async removePartial(id: string) {
    const op = this.operations.find((item) => item.id === id);
    if (!op || op.state === 'running' || op.state === 'completed' || !op.cleanupConfirmed)
      throw new Error(
        'The partial directory cannot be removed until process cleanup is confirmed.',
      );
    if (op.partialDirectory && existsSync(op.destination)) {
      const identity = lstatSync(op.destination, { bigint: true });
      if (
        identity.isSymbolicLink() ||
        `${identity.dev}:${identity.ino}` !== op.directoryIdentity ||
        realpathSync(op.destination) !== op.destination
      )
        throw new Error('The destination changed. Remove it manually after inspection.');
      await rm(op.destination, { recursive: true });
    }
    op.partialDirectory = false;
    this.persist();
    return this.get(id);
  }
  async close() {
    const pending = [...this.live.entries()];
    for (const [id] of pending) this.cancel(id);
    await Promise.allSettled(pending.map(([, owner]) => owner.promise));
  }
}
