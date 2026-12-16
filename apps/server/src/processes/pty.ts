import { createHash, randomUUID } from 'node:crypto';
import { access, mkdtemp, realpath, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type HostProcessReservation,
  linuxBootId,
  reserveHostProcessGroup,
  restoreHostProcessGroupReservation,
} from '@corral/adapter-pi/processes';
import {
  MAX_TERMINAL_INPUT_BYTES,
  type Scheduler,
  type TerminalAck,
  TerminalControllerChange,
  TerminalCreate,
  type TerminalDiagnostic,
  type TerminalEvent,
  type TerminalForeground,
  TerminalIdentity,
  TerminalInput,
  type TerminalList,
  TerminalResize,
  type TerminalStreamMessage,
  type TerminalView,
  type WorkspaceTarget,
} from '@corral/contracts';
import { canonicalJson, ToolRefusal } from '@corral/core';
import type { IPty, IPtyForkOptions } from 'node-pty';
import type { WorkbenchOperations } from '../files/workbench-operations.ts';
import type { CandidateOutput } from '../preview/candidates.ts';
import { attestTerminalConnection } from './connection-owner.ts';
import { ptyForeground } from './pty-foreground.ts';
import {
  cleanupPtyLaunch,
  cleanupPtySession,
  observePtyLaunch,
  PtyIdentityError,
  type PtyLaunchEvidence,
  type PtySessionIdentity,
  waitForPtySession,
} from './pty-session.ts';
import { commandEnvironment, listShells, type ShellInfo } from './shells.ts';

type Pty = Pick<IPty, 'pid' | 'write' | 'resize' | 'kill' | 'onData' | 'onExit'>;
type Spawn = (file: string, args: string[], options: IPtyForkOptions) => Pty;
/** A terminal's view as the host holds and stores it; `foreground` is read only when it is shown. */
type HeldView = Omit<TerminalView, 'foreground'>;
type StoredTerminal = {
  kind: 'terminal';
  terminal: HeldView;
  identity?: PtySessionIdentity;
  launch?: PtyLaunchEvidence;
  startupDiagnostic?: TerminalDiagnostic;
};
type Listener = (event: TerminalStreamMessage) => void;
type Entry = {
  view: HeldView;
  identity?: PtySessionIdentity;
  launch?: PtyLaunchEvidence;
  startupDiagnostic?: TerminalDiagnostic;
  child?: Pty;
  candidates?: CandidateOutput;
  reservation?: HostProcessReservation;
  home?: string;
  stopped: boolean;
  failed: boolean;
  events: TerminalEvent[];
  bytes: number;
  listeners: Set<Listener>;
  lastFrameHash?: string;
  completion: Promise<void>;
  resolveCompletion: () => void;
  settling?: Promise<void>;
  recovering?: Promise<void>;
  cancelRetention?: () => void;
};

export interface PtyRuntimeOptions {
  operations: WorkbenchOperations;
  observeCandidates?: (view: HeldView) => CandidateOutput;
  target(
    sessionId: string,
    expected?: WorkspaceTarget,
  ): { target: WorkspaceTarget; path: string; writable: boolean };
  prepare(input: TerminalCreate): Promise<string>;
  shells?: () => Promise<ShellInfo[]>;
  spawn?: Spawn;
  capture?: (pid: number, owner: string) => PtySessionIdentity | Promise<PtySessionIdentity>;
  bootId?: typeof linuxBootId;
  observeLaunch?: typeof observePtyLaunch;
  cleanup?: typeof cleanupPtySession;
  cleanupLaunch?: typeof cleanupPtyLaunch;
  newGeneration?: () => string;
  timers?: Scheduler;
  historyBytes?: number;
  /** Reads whether the shell holds its PTY's foreground (default: the Linux process table). */
  foreground?: (shell: PtySessionIdentity) => TerminalForeground;
}

const hash = (value: unknown) => createHash('sha256').update(canonicalJson(value)).digest('hex');
const timers: Scheduler = {
  after(ms, callback) {
    const timer = setTimeout(callback, ms);
    timer.unref();
    return () => clearTimeout(timer);
  },
};

/** User terminals retain their writer and host permit until the entire OS session is gone. */
export class PtyRuntime {
  private readonly entries = new Map<string, Entry>();
  private readonly options: PtyRuntimeOptions;
  private closing = false;

  constructor(options: PtyRuntimeOptions) {
    this.options = options;
    // Restarted processes still occupy the shared host budget until explicitly reconciled.
    for (const receipt of options.operations.list('terminal')) {
      if (receipt.state !== 'uncertain') continue;
      const entry = this.entry(receipt.target.sessionId, receipt.operationId);
      entry.reservation = restoreHostProcessGroupReservation();
    }
  }

  async list(sessionId: string): Promise<TerminalList> {
    let target: WorkspaceTarget | null = null;
    let reason: string | null = null;
    try {
      const current = this.options.target(sessionId);
      target = current.target;
      if (!current.writable) reason = 'The working copy is not available for a terminal writer';
    } catch {
      reason = 'The managed working copy is unavailable';
    }
    if (process.platform !== 'linux')
      reason = 'Interactive terminal cleanup is currently qualified on Linux only';
    if (this.closing) reason = 'The host is closing';
    const shells = (await (this.options.shells ?? listShells)()).map(({ id, label }) => ({
      id,
      label,
    }));
    return {
      target,
      available: reason === null,
      reason,
      shells,
      terminals: this.options.operations
        .list('terminal', sessionId)
        .map((receipt) => this.get(sessionId, receipt.operationId)),
    };
  }

  get(sessionId: string, terminalId: string): TerminalView {
    return this.present(this.entry(sessionId, terminalId));
  }

  /**
   * The view as it is shown, with the shell's foreground read now: only a running shell with an
   * established identity is read; before and after that the host cannot tell.
   */
  private present(entry: Entry): TerminalView {
    const read = this.options.foreground ?? ptyForeground;
    let foreground: TerminalForeground = 'unknown';
    if (entry.view.state === 'running' && entry.identity) {
      try {
        foreground = read(entry.identity);
      } catch {
        foreground = 'unknown';
      }
    }
    return { ...structuredClone(entry.view), foreground };
  }

  private running(sessionId: string, terminalId: string) {
    const entry = this.entries.get(terminalId);
    if (
      entry?.view.target.sessionId === sessionId &&
      entry.view.state === 'running' &&
      entry.identity &&
      !entry.stopped
    )
      return entry;
    return undefined;
  }

  completion(sessionId: string, terminalId: string) {
    return this.running(sessionId, terminalId)?.completion;
  }

  async attestConnection(sessionId: string, terminalId: string, port: number, peerPort: number) {
    const entry = this.running(sessionId, terminalId);
    return Boolean(
      entry?.identity &&
        (await attestTerminalConnection(entry.identity, port, peerPort)) &&
        this.running(sessionId, terminalId) === entry,
    );
  }

  async create(sessionId: string, raw: TerminalCreate): Promise<TerminalView> {
    const input = TerminalCreate.parse(raw);
    if (sessionId !== input.target.sessionId)
      throw new ToolRefusal('REVISION_CONFLICT', 'terminal session changed');
    const requestHash = hash(input);
    const prior = this.options.operations.get(input.operationId);
    if (prior) {
      if (prior.kind !== 'terminal' || prior.requestHash !== requestHash)
        throw new ToolRefusal('REVISION_CONFLICT', 'terminal create request changed');
      return this.get(sessionId, input.operationId);
    }
    if (this.closing || process.platform !== 'linux')
      throw new ToolRefusal(
        'CAPABILITY_DENIED',
        'interactive terminal is unavailable on this host',
      );
    const current = this.options.target(sessionId, input.target);
    if (!current.writable)
      throw new ToolRefusal(
        'CAPABILITY_DENIED',
        'the working copy is not available for a terminal writer',
      );
    const view: HeldView = {
      terminalId: input.operationId,
      target: input.target,
      generation: (this.options.newGeneration ?? (() => `terminal_${randomUUID()}`))(),
      shellId: input.shellId,
      state: 'starting',
      initialCols: input.cols,
      initialRows: input.rows,
      cols: input.cols,
      rows: input.rows,
      lastSequence: 0,
      replayAvailable: true,
      controllerGeneration: 0,
      controller: null,
      exitCode: null,
      error: null,
    };
    this.options.operations.admit(
      { operationId: input.operationId, target: input.target, kind: 'terminal', requestHash },
      current.path,
      { kind: 'terminal', terminal: view },
    );
    const entry = this.newEntry(view);
    this.entries.set(input.operationId, entry);
    try {
      entry.reservation = reserveHostProcessGroup();
    } catch {
      entry.failed = true;
      entry.view.error = 'Host process capacity is full';
      await this.settle(entry);
      return this.get(sessionId, input.operationId);
    }
    void this.launch(entry, input);
    return this.get(sessionId, input.operationId);
  }

  control(sessionId: string, terminalId: string, raw: TerminalControllerChange): TerminalView {
    const input = TerminalControllerChange.parse(raw);
    const entry = this.exact(sessionId, terminalId, input);
    if (entry.view.state !== 'running')
      throw new ToolRefusal('TARGET_TERMINAL', 'terminal is not running');
    const view = entry.view;
    if (input.expectedGeneration !== view.controllerGeneration)
      throw new ToolRefusal('REVISION_CONFLICT', 'terminal controller changed');
    if (input.action === 'release') {
      if (view.controller?.attachmentId !== input.attachmentId)
        throw new ToolRefusal('CAPABILITY_DENIED', 'this attachment does not own the controller');
      view.controller = null;
      view.controllerGeneration += 1;
    } else {
      if (view.controller?.attachmentId === input.attachmentId && !input.takeover)
        return this.present(entry);
      if (view.controller && !input.takeover)
        throw new ToolRefusal('REVISION_CONFLICT', 'another attachment owns the controller');
      view.controllerGeneration += 1;
      view.controller = {
        attachmentId: input.attachmentId,
        generation: view.controllerGeneration,
        acceptedSequence: 0,
      };
    }
    entry.lastFrameHash = undefined;
    this.emit(entry, { type: 'status', terminal: this.present(entry) });
    return this.present(entry);
  }

  input(sessionId: string, terminalId: string, raw: TerminalInput): TerminalAck {
    const input = TerminalInput.parse(raw);
    if (Buffer.byteLength(input.data, 'utf8') > MAX_TERMINAL_INPUT_BYTES)
      throw new ToolRefusal('LIMIT_REACHED', 'terminal input exceeds the byte limit');
    return this.frame(sessionId, terminalId, input, 'input', (entry) =>
      entry.child?.write(input.data),
    );
  }

  resize(sessionId: string, terminalId: string, raw: TerminalResize): TerminalAck {
    const input = TerminalResize.parse(raw);
    return this.frame(sessionId, terminalId, input, 'resize', (entry) => {
      entry.child?.resize(input.cols, input.rows);
      entry.view.cols = input.cols;
      entry.view.rows = input.rows;
      this.event(entry, { type: 'resize', cols: input.cols, rows: input.rows });
    });
  }

  async stop(sessionId: string, terminalId: string, raw: TerminalIdentity): Promise<TerminalView> {
    const entry = this.exact(sessionId, terminalId, TerminalIdentity.parse(raw));
    entry.stopped = true;
    if (!['exited', 'failed'].includes(entry.view.state)) entry.view.stopped = true;
    if (entry.view.state === 'uncertain') {
      entry.recovering ??= this.recoverUncertain(entry).finally(() => {
        delete entry.recovering;
      });
      await entry.recovering;
    } else if (entry.child) {
      await this.settle(entry);
    } else if (entry.view.state === 'starting' || entry.view.state === 'stopping') {
      entry.view.state = 'stopping';
      this.emit(entry, { type: 'status', terminal: this.present(entry) });
      await entry.completion;
    }
    return this.get(sessionId, terminalId);
  }

  subscribe(
    sessionId: string,
    terminalId: string,
    cursor: { generation: string; afterSeq: number },
    listener: Listener,
  ) {
    const entry = this.entry(sessionId, terminalId);
    if (
      cursor.generation !== entry.view.generation ||
      !Number.isSafeInteger(cursor.afterSeq) ||
      cursor.afterSeq < 0 ||
      cursor.afterSeq > entry.view.lastSequence
    )
      throw new ToolRefusal('REVISION_CONFLICT', 'terminal replay cursor changed');
    if (!entry.view.replayAvailable && cursor.afterSeq !== entry.view.lastSequence)
      throw new ToolRefusal(
        'REVISION_CONFLICT',
        'terminal replay is unavailable; create a new terminal view',
      );
    if (entry.listeners.size >= 16)
      throw new ToolRefusal('RESOURCE_CAPACITY', 'terminal viewer capacity reached');
    entry.listeners.add(listener);
    return {
      view: this.present(entry),
      events: entry.events.filter((event) => event.sequence > cursor.afterSeq),
      close: () => entry.listeners.delete(listener),
    };
  }

  async close() {
    this.closing = true;
    await Promise.allSettled(
      [...this.entries.values()].map(async (entry) => {
        if (
          entry.view.state === 'starting' ||
          entry.view.state === 'running' ||
          entry.view.state === 'stopping'
        )
          await this.stop(entry.view.target.sessionId, entry.view.terminalId, {
            target: entry.view.target,
            generation: entry.view.generation,
          });
        await entry.settling;
        await entry.recovering;
        entry.cancelRetention?.();
        entry.listeners.clear();
        entry.events = [];
      }),
    );
  }

  private newEntry(view: HeldView): Entry {
    let resolveCompletion = () => {};
    const completion = new Promise<void>((resolve) => {
      resolveCompletion = resolve;
    });
    return {
      view,
      stopped: false,
      failed: false,
      events: [],
      bytes: 0,
      listeners: new Set(),
      completion,
      resolveCompletion,
    };
  }

  private entry(sessionId: string, terminalId: string): Entry {
    const receipt = this.options.operations.get(terminalId);
    if (receipt?.kind !== 'terminal' || receipt.target.sessionId !== sessionId)
      throw new ToolRefusal('TARGET_NOT_FOUND', 'terminal is unavailable');
    let entry = this.entries.get(terminalId);
    if (!entry) {
      const stored = receipt.result as StoredTerminal;
      entry = this.newEntry({
        ...stored.terminal,
        ...(receipt.state === 'cancelled' ? { stopped: true } : {}),
        replayAvailable: false,
        controller: null,
      });
      entry.identity = stored.identity;
      entry.launch = stored.launch;
      entry.startupDiagnostic = stored.startupDiagnostic;
      entry.resolveCompletion();
      this.entries.set(terminalId, entry);
    }
    if (receipt.state === 'uncertain') {
      entry.view.state = 'uncertain';
      entry.view.controller = null;
      entry.view.replayAvailable = false;
      entry.view.error ??= 'The host stopped before terminal cleanup was confirmed';
    }
    return entry;
  }

  private exact(sessionId: string, terminalId: string, input: TerminalIdentity): Entry {
    const entry = this.entry(sessionId, terminalId);
    if (
      input.generation !== entry.view.generation ||
      canonicalJson(input.target) !== canonicalJson(entry.view.target)
    )
      throw new ToolRefusal('REVISION_CONFLICT', 'terminal identity changed');
    return entry;
  }

  private frame(
    sessionId: string,
    terminalId: string,
    input: TerminalInput | TerminalResize,
    kind: string,
    apply: (entry: Entry) => void,
  ): TerminalAck {
    const entry = this.exact(sessionId, terminalId, input);
    const controller = entry.view.controller;
    if (
      entry.view.state !== 'running' ||
      !controller ||
      controller.attachmentId !== input.attachmentId ||
      controller.generation !== input.controllerGeneration
    )
      throw new ToolRefusal('REVISION_CONFLICT', 'terminal controller changed');
    const requestHash = hash({ kind, ...input });
    if (input.sequence === controller.acceptedSequence && entry.lastFrameHash === requestHash)
      return {
        generation: entry.view.generation,
        controllerGeneration: controller.generation,
        acceptedSequence: controller.acceptedSequence,
      };
    if (input.sequence !== controller.acceptedSequence + 1)
      throw new ToolRefusal('REVISION_CONFLICT', 'terminal frame sequence changed');
    try {
      apply(entry);
    } catch {
      entry.view.controller = null;
      entry.view.controllerGeneration += 1;
      entry.view.error = 'Terminal input outcome is unknown; do not resend the previous frame';
      this.emit(entry, { type: 'status', terminal: this.present(entry) });
      throw new ToolRefusal('REVISION_CONFLICT', 'terminal frame outcome is unknown');
    }
    controller.acceptedSequence = input.sequence;
    entry.lastFrameHash = requestHash;
    return {
      generation: entry.view.generation,
      controllerGeneration: controller.generation,
      acceptedSequence: controller.acceptedSequence,
    };
  }

  private stored(entry: Entry): StoredTerminal {
    return {
      kind: 'terminal',
      terminal: entry.view,
      ...(entry.identity ? { identity: entry.identity } : {}),
      ...(entry.launch ? { launch: entry.launch } : {}),
      ...(entry.startupDiagnostic ? { startupDiagnostic: entry.startupDiagnostic } : {}),
    };
  }

  private async recoverUncertain(entry: Entry) {
    if (!entry.identity && !entry.launch) {
      const bootId = (this.options.bootId ?? linuxBootId)();
      if (!bootId) throw new ToolRefusal('RESOURCE_CAPACITY', 'Host boot identity is unavailable');
      entry.launch = { bootId, owner: entry.view.generation };
      entry.view.diagnostic = { phase: 'recovery', code: 'host_restart_required' };
      if (
        !this.options.operations.updateTerminalEvidence(
          entry.view.terminalId,
          entry.view.generation,
          this.stored(entry),
        )
      )
        throw new ToolRefusal('REVISION_CONFLICT', 'terminal recovery receipt changed');
    }
    const confirmed = await this.cleanup(entry).catch(() => false);
    if (confirmed) {
      entry.view.state = 'exited';
      entry.view.controller = null;
      entry.view.error = null;
      this.options.operations.reconcileTerminal(entry.view.terminalId, this.stored(entry));
      entry.reservation?.releaseConfirmed();
      if (entry.home) await rm(entry.home, { recursive: true, force: true }).catch(() => {});
    } else {
      const legacy = !entry.identity && !entry.launch?.pid;
      entry.view.diagnostic = {
        phase: 'recovery',
        code: legacy ? 'host_restart_required' : 'cleanup_unconfirmed',
      };
      entry.view.error = legacy
        ? 'This older terminal has no process identity. Save work and restart the host operating system, then check termination again. Restarting Corral alone does not prove cleanup.'
        : 'Terminal process cleanup is still unconfirmed; ownership is retained';
      if (
        !this.options.operations.updateTerminalEvidence(
          entry.view.terminalId,
          entry.view.generation,
          this.stored(entry),
        )
      )
        throw new ToolRefusal('REVISION_CONFLICT', 'terminal recovery receipt changed');
    }
    this.emit(entry, { type: 'status', terminal: this.present(entry) });
  }

  private cleanup(entry: Entry): Promise<boolean> {
    if (entry.identity) return (this.options.cleanup ?? cleanupPtySession)(entry.identity);
    if (entry.launch) return (this.options.cleanupLaunch ?? cleanupPtyLaunch)(entry.launch);
    return Promise.resolve(!entry.child);
  }

  private async launch(entry: Entry, input: TerminalCreate) {
    try {
      const directory = await this.options.prepare(input);
      const shell = (await (this.options.shells ?? listShells)()).find(
        (shell) => shell.id === input.shellId,
      );
      if (!shell || !['bash', 'sh'].includes(shell.id)) throw new Error('shell unavailable');
      const cwd = await realpath(directory);
      if (cwd !== directory) throw new Error('working copy path changed');
      entry.home = await mkdtemp(join(tmpdir(), 'corral-terminal-'));
      const env = commandEnvironment(entry.home);
      delete env.CI;
      const home = homedir();
      const config = process.env.XDG_CONFIG_HOME || join(home, '.config');
      env.GH_CONFIG_DIR = process.env.GH_CONFIG_DIR || join(config, 'gh');
      const globalGit = join(home, '.gitconfig');
      env.GIT_CONFIG_GLOBAL =
        process.env.GIT_CONFIG_GLOBAL ||
        (await access(globalGit).then(
          () => globalGit,
          () => join(config, 'git', 'config'),
        ));
      for (const key of ['SSH_AUTH_SOCK', 'DBUS_SESSION_BUS_ADDRESS', 'XDG_RUNTIME_DIR'])
        if (process.env[key]) env[key] = process.env[key];
      const spawn = this.options.spawn ?? (await import('node-pty')).spawn;
      if (entry.stopped) {
        await this.settle(entry);
        return;
      }
      if (!this.options.target(input.target.sessionId, input.target).writable)
        throw new Error('working copy is no longer writable');
      const owner = entry.view.generation;
      env.CORRAL_PROCESS_OWNER = owner;
      env.TERM = 'xterm-256color';
      const args = shell.id === 'bash' ? ['--noprofile', '--norc', '-i'] : ['-i'];
      const bootId = (this.options.bootId ?? linuxBootId)();
      if (!bootId) throw new PtyIdentityError('identity_unavailable');
      entry.launch = { bootId, owner };
      if (!this.options.operations.updateRunning(input.operationId, this.stored(entry)))
        throw new Error('receipt changed');
      entry.child = spawn(shell.executable, args, {
        cwd,
        env: env as Record<string, string>,
        cols: input.cols,
        rows: input.rows,
        name: 'xterm-256color',
      });
      entry.launch = (this.options.observeLaunch ?? observePtyLaunch)(
        entry.child.pid,
        owner,
        bootId,
      );
      entry.child.onData((data) => {
        entry.candidates?.write('stdout', data);
        this.event(entry, { type: 'output', data });
      });
      entry.child.onExit(({ exitCode }) => {
        entry.view.exitCode = exitCode;
        if (entry.view.state === 'starting' && !entry.stopped) {
          entry.failed = true;
          entry.view.diagnostic = { phase: 'startup', code: 'process_exited' };
          entry.startupDiagnostic = entry.view.diagnostic;
        }
        void this.settle(entry);
      });
      if (!this.options.operations.updateRunning(input.operationId, this.stored(entry)))
        throw new Error('receipt changed');
      const capture = this.options.capture
        ? this.options.capture(entry.child.pid, owner)
        : waitForPtySession(entry.launch, this.options.timers);
      entry.identity = capture instanceof Promise ? await capture : capture;
      if (entry.stopped || entry.view.state !== 'starting') {
        await this.settle(entry);
        return;
      }
      entry.view.state = 'running';
      entry.candidates = this.options.observeCandidates?.(entry.view);
      if (!this.options.operations.updateRunning(input.operationId, this.stored(entry)))
        throw new Error('receipt changed');
      this.emit(entry, { type: 'status', terminal: this.present(entry) });
    } catch (error) {
      if (entry.stopped) {
        await this.settle(entry);
        return;
      }
      entry.failed = true;
      entry.view.error = 'Terminal startup failed';
      entry.startupDiagnostic ??= {
        phase: 'startup',
        code: error instanceof PtyIdentityError ? error.code : 'startup_failed',
      };
      entry.view.diagnostic ??= entry.startupDiagnostic;
      await this.settle(entry);
    }
  }

  private settle(entry: Entry): Promise<void> {
    if (entry.settling) return entry.settling;
    entry.candidates?.close();
    delete entry.candidates;
    entry.view.state = 'stopping';
    entry.view.controller = null;
    this.emit(entry, { type: 'status', terminal: this.present(entry) });
    entry.settling = (async () => {
      const confirmed = entry.child ? await this.cleanup(entry).catch(() => false) : true;
      entry.view.state = !confirmed ? 'uncertain' : entry.failed ? 'failed' : 'exited';
      if (!confirmed) {
        entry.view.error = 'Terminal process cleanup is unconfirmed';
        entry.view.diagnostic ??= { phase: 'cleanup', code: 'cleanup_unconfirmed' };
      }
      if (confirmed) {
        entry.reservation?.releaseConfirmed();
        if (entry.home) await rm(entry.home, { recursive: true, force: true }).catch(() => {});
      }
      try {
        const receipt = this.options.operations.finish(
          entry.view.terminalId,
          !confirmed
            ? 'uncertain'
            : entry.failed
              ? 'failed'
              : entry.stopped
                ? 'cancelled'
                : 'succeeded',
          this.stored(entry),
        );
        if (receipt.state === 'uncertain') entry.view.state = 'uncertain';
      } catch {
        entry.view.state = 'uncertain';
        entry.view.error = 'Terminal receipt could not be saved';
        entry.view.diagnostic = { phase: 'cleanup', code: 'receipt_unavailable' };
      }
      this.emit(entry, { type: 'status', terminal: this.present(entry) });
      entry.resolveCompletion();
      entry.cancelRetention = (this.options.timers ?? timers).after(5 * 60_000, () => {
        entry.events = [];
        entry.bytes = 0;
        entry.view.replayAvailable = false;
        this.emit(entry, { type: 'status', terminal: this.present(entry) });
        entry.listeners.clear();
      });
    })();
    return entry.settling;
  }

  private event(
    entry: Entry,
    payload: { type: 'output'; data: string } | { type: 'resize'; cols: number; rows: number },
  ) {
    const event: TerminalEvent = {
      ...payload,
      generation: entry.view.generation,
      sequence: ++entry.view.lastSequence,
    };
    const bytes = 64 + (payload.type === 'output' ? Buffer.byteLength(payload.data, 'utf8') : 32);
    if (entry.view.replayAvailable) {
      entry.bytes += bytes;
      if (entry.bytes > (this.options.historyBytes ?? 4 * 1024 * 1024)) {
        entry.view.replayAvailable = false;
        entry.events = [];
        this.emit(entry, { type: 'status', terminal: this.present(entry) });
      } else entry.events.push(event);
    }
    this.emit(entry, event);
  }

  private emit(entry: Entry, message: TerminalStreamMessage) {
    for (const listener of entry.listeners) {
      try {
        listener(message);
      } catch {
        entry.listeners.delete(listener);
      }
    }
  }
}
