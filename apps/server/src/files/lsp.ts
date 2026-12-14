import type { ChildProcess, spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Transform } from 'node:stream';
import { pathToFileURL } from 'node:url';
import type { Clock, LspQuery, Scheduler } from '@corral/contracts';
import {
  type ToolCancellation,
  ToolExecutionError,
  ToolRefusal,
  ToolTerminationUnconfirmed,
} from '@corral/core';
import {
  ApplyWorkspaceEditRequest,
  CancellationTokenSource,
  CodeAction,
  CodeActionRequest,
  CodeActionResolveRequest,
  createProtocolConnection,
  DefinitionRequest,
  type Diagnostic,
  DidCloseTextDocumentNotification,
  DidOpenTextDocumentNotification,
  DocumentDiagnosticRequest,
  DocumentSymbolRequest,
  ExitNotification,
  InitializedNotification,
  InitializeRequest,
  type InitializeResult,
  type Location,
  type LocationLink,
  type Position,
  type ProtocolConnection,
  PublishDiagnosticsNotification,
  type Range,
  ReferencesRequest,
  RenameRequest,
  ShutdownRequest,
} from 'vscode-languageserver-protocol/node';
import { HostProcessCapacityError, spawnOwnedProcess } from '../processes/owned-process.ts';
import { documentSymbols, type OutlineEntry } from './lsp-symbols.ts';
import { killProcessGroup, processGroupGone } from './process-group.ts';

// The protocol validator requires an edit even for an unresolved literal action.
function isAction(value: unknown): value is CodeAction {
  if (value === null || typeof value !== 'object') return false;
  return CodeAction.is({
    ...value,
    ...(!('edit' in value) && !('command' in value) ? { edit: { changes: {} } } : {}),
  });
}

class LspFailure extends ToolExecutionError {
  constructor(message: string) {
    super('tool_failed', 'CAPABILITY_DENIED', message);
  }
}

interface LspInput {
  binding?: string;
  serverId?: string;
  beforeSpawn?: () => Promise<void>;
  started?: () => void;
  cwd: string;
  argv: string[];
  timeoutMs: number;
  document: { uri: string; text: string; languageId: string; version: number };
  operation: LspQuery['operation'];
  query?: string;
  position?: Position;
  range?: Range;
  newName?: string;
  only?: string[];
}
type LspBody =
  | { kind: 'symbols'; symbols: OutlineEntry[] }
  | { kind: 'locations'; locations: (Location | LocationLink)[] }
  | { kind: 'diagnostics'; diagnostics: Diagnostic[] }
  | {
      kind: 'edits';
      actions: {
        title: string;
        edit?: unknown;
        unsupported?: 'command' | 'disabled' | 'no_edit';
      }[];
    };
export type LspResponse = LspBody & {
  documentVersion?: number;
  durationMs: number;
  truncated: boolean;
};

interface Transport {
  connection: ProtocolConnection;
  initialized?: InitializeResult;
  version: number;
  resetLimit: () => void;
  close: () => Promise<void>;
  failed: Promise<never>;
}
interface Lane {
  cwd: string;
  binding: string;
  tail: Promise<void>;
  abort: AbortController;
  cancelIdle: () => void;
  current?: Transport;
  pending: number;
}

/** Transport only: the owning workspace broker supplies/validates documents and URI scope. */
export class LspRunner {
  private readonly clock: Clock;
  private readonly timers: Scheduler;
  private readonly spawn: (...args: Parameters<typeof spawn>) => ChildProcess;
  private readonly lanes = new Map<string | symbol, Lane>();
  private readonly idleMs: number;
  private disposed = false;
  private cleanupError: unknown;
  constructor(options: {
    idleMs?: number;
    clock: Clock;
    timers: Scheduler;
    spawn?: (...args: Parameters<typeof spawn>) => ChildProcess;
  }) {
    this.clock = options.clock;
    this.idleMs = options.idleMs ?? 120000;
    this.timers = options.timers;
    this.spawn = options.spawn ?? (spawnOwnedProcess as typeof spawn);
  }

  private deadline<T>(promise: Promise<T>, ms: number): Promise<T> {
    let cancel = () => {};
    return Promise.race([
      promise,
      new Promise<T>((_resolve, reject) => {
        cancel = this.timers.after(ms, () =>
          reject(new LspFailure('language server termination timeout')),
        );
      }),
    ]).finally(() => cancel());
  }

  async query(
    input: LspInput,
    cancellation: ToolCancellation,
    authorizeDispatch?: () => void,
  ): Promise<LspResponse> {
    const cancelled = () =>
      new ToolExecutionError(
        'tool_cancelled',
        'TARGET_TERMINAL',
        'language server query cancelled',
      );
    if (cancellation.aborted) throw cancelled();
    if (
      !input.argv.length ||
      input.argv.some((arg) => arg.includes('\0')) ||
      input.document.version < 1 ||
      Buffer.byteLength(input.document.text) > 1024 * 1024 ||
      !Number.isInteger(input.timeoutMs) ||
      input.timeoutMs < 1 ||
      input.timeoutMs > 1800000
    )
      throw new ToolRefusal('CAPABILITY_DENIED', 'language server input exceeds limits');
    if (['definition', 'references', 'rename'].includes(input.operation) && !input.position)
      throw new ToolRefusal('CAPABILITY_DENIED', 'language server position is required');
    if (
      input.operation === 'rename' &&
      (!input.newName || input.newName.length > 200 || /[\r\n\0]/.test(input.newName))
    )
      throw new ToolRefusal('CAPABILITY_DENIED', 'invalid rename identifier');
    if (input.operation === 'code_actions' && !input.range)
      throw new ToolRefusal('CAPABILITY_DENIED', 'code action range is required');

    if (this.disposed) throw cancelled();
    if (this.cleanupError) throw this.cleanupError;
    const key = input.binding ? JSON.stringify([input.cwd, input.serverId]) : Symbol();
    const binding = JSON.stringify([input.binding, input.argv]);
    let lane = this.lanes.get(key);
    if (!lane || lane.binding !== binding) {
      const tail = lane ? this.retire(key, lane) : Promise.resolve();
      lane = {
        cwd: input.cwd,
        binding,
        tail,
        abort: new AbortController(),
        cancelIdle: () => {},
        pending: 0,
      };
      this.lanes.set(key, lane);
    }
    if (lane.pending >= 16) throw new ToolRefusal('LIMIT_REACHED', 'language server queue is full');
    lane.cancelIdle();
    lane.pending++;
    const session = lane;
    const run = async () => {
      if (session.abort.signal.aborted || cancellation.aborted) throw cancelled();
      await input.beforeSpawn?.();
      if (session.abort.signal.aborted || cancellation.aborted) throw cancelled();
      return this.request(session, input, cancellation, cancelled, () => {
        if (session.abort.signal.aborted || cancellation.aborted) throw cancelled();
        authorizeDispatch?.();
      });
    };
    const task = lane.tail.then(run).finally(async () => {
      session.pending--;
      if (session.pending || session.abort.signal.aborted) return;
      if (!input.binding || !session.current) {
        if (this.lanes.get(key) === session) this.lanes.delete(key);
        await session.current?.close();
      } else
        session.cancelIdle = this.timers.after(this.idleMs, () => {
          void this.retire(key, session).catch((error) => {
            this.cleanupError = error;
          });
        });
    });
    lane.tail = task.then(
      () => {},
      () => {},
    );
    return task;
  }

  private async retire(key: string | symbol, lane: Lane) {
    if (this.lanes.get(key) === lane) this.lanes.delete(key);
    lane.cancelIdle();
    lane.abort.abort();
    await lane.tail;
    await lane.current?.close();
  }

  async closeRoot(root: string) {
    await Promise.all(
      [...this.lanes]
        .filter(([, lane]) => lane.cwd === root)
        .map(([key, lane]) => this.retire(key, lane)),
    );
  }
  async closeIdle() {
    await Promise.all(
      [...this.lanes]
        .filter(([, lane]) => !lane.pending)
        .map(([key, lane]) => this.retire(key, lane)),
    );
  }
  async dispose() {
    this.disposed = true;
    await Promise.all([...this.lanes].map(([key, lane]) => this.retire(key, lane)));
    if (this.cleanupError) throw this.cleanupError;
  }

  private async connect(
    cwd: string,
    argv: string[],
    signal: AbortSignal,
    grant: () => void,
    started?: () => void,
  ): Promise<Transport> {
    const home = await mkdtemp(join(tmpdir(), 'corral-lsp-home-'));
    let child: ChildProcess | undefined, connection: ProtocolConnection | undefined;
    let closed = Promise.resolve();
    let finishing = false,
      stopped = false;
    let reject!: (cause: Error) => void;
    const failed = new Promise<never>((_resolve, fail) => {
      reject = fail;
    });
    void failed.catch(() => {});
    const stop = (cause: string) => {
      if (stopped || finishing) return;
      stopped = true;
      reject(new LspFailure(cause));
      if (child) killProcessGroup(child);
    };
    let total = 0;
    const bounded = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        total += chunk.length;
        if (total > 8 * 1024 * 1024) {
          stop('language server response limit exceeded');
          done(new LspFailure('language server response limit exceeded'));
        } else done(null, chunk);
      },
    });
    bounded.on('error', () => stop('language server response limit exceeded'));

    const cleanup = async () => {
      finishing = true;
      if (connection && !stopped) {
        await this.deadline(connection.sendRequest(ShutdownRequest.type), 300).catch(() => {});
        await this.deadline(connection.sendNotification(ExitNotification.type), 100).catch(
          () => {},
        );
      }
      if (child) killProcessGroup(child);
      connection?.dispose();

      bounded.destroy();
      const processClosed = await this.deadline(closed, 8000).then(
        () => true,
        () => false,
      );
      const groupClosed = !child?.pid || (await processGroupGone(child.pid, this.timers));

      if (!processClosed || !groupClosed)
        throw new ToolTerminationUnconfirmed('language server termination unconfirmed');
      await rm(home, { recursive: true, force: true }).catch(() => {
        throw new LspFailure('language server configuration cleanup failed');
      });
    };
    let closing: Promise<void> | undefined;
    const close = () => (closing ??= cleanup());
    try {
      if (signal.aborted) throw new LspFailure('language server generation changed');
      grant();
      child = this.spawn(argv[0] as string, argv.slice(1), {
        cwd,
        shell: false,
        detached: process.platform !== 'win32',
        stdio: ['pipe', 'pipe', 'pipe'],
        env: {
          PATH: process.env.PATH ?? '/usr/bin:/bin',
          HOME: home,
          XDG_CONFIG_HOME: home,
          LANG: 'C.UTF-8',
          GIT_TERMINAL_PROMPT: '0',
          NPM_CONFIG_USERCONFIG: join(home, 'npmrc'),
          NPM_CONFIG_GLOBALCONFIG: join(home, 'global-npmrc'),
        },
      });
      if (child.pid) started?.();
      closed = new Promise((resolve) =>
        child?.once('close', () => {
          if (!finishing) stop('language server closed before the query completed');
          resolve();
        }),
      );
      child.once('error', () => stop('language server could not start'));
      child.once('exit', () => {
        if (child) killProcessGroup(child);
      });
      child.stderr?.on('data', () => {});
      if (!child.stdout || !child.stdin) throw new LspFailure('language server pipes unavailable');
      child.stdout.pipe(bounded);
      connection = createProtocolConnection(bounded, child.stdin, {
        error: () => {},
        warn: () => {},
        info: () => {},
        log: () => {},
      });
      connection.onError(() => stop('language server protocol error'));
      connection.onClose(() => {
        if (!finishing) stop('language server connection closed');
      });
      connection.onRequest(ApplyWorkspaceEditRequest.type, () => ({
        applied: false,
        failureReason: 'Corral requires a separately approved change proposal',
      }));
      connection.onRequest('workspace/configuration', (params: { items: unknown[] }) => {
        if (!Array.isArray(params.items) || params.items.length > 100)
          throw new LspFailure('configuration request limit');
        return params.items.map(() => null);
      });
      connection.onRequest('workspace/workspaceFolders', () => [
        { name: 'workspace', uri: pathToFileURL(cwd).href },
      ]);
      connection.onRequest('window/workDoneProgress/create', () => null);
      connection.onRequest('window/showMessageRequest', () => null);

      connection.listen();
      return {
        connection,
        failed,
        close,
        version: 0,
        resetLimit: () => {
          total = 0;
        },
      };
    } catch (error) {
      await close();
      throw error;
    }
  }

  private async request(
    lane: Lane,
    input: LspInput,
    cancellation: ToolCancellation,
    cancelled: () => ToolExecutionError,
    grant: () => void,
  ): Promise<LspResponse> {
    const started = this.clock.monotonicMs();
    const token = new CancellationTokenSource();
    const { signal } = lane.abort;
    let reject!: (error: Error) => void;
    const interruption = new Promise<never>((_resolve, fail) => {
      reject = fail;
    });
    void interruption.catch(() => {});
    const stop = (cause: Error | string) => {
      reject(typeof cause === 'string' ? new LspFailure(cause) : cause);
      token.cancel();
    };
    const cancel = () => stop(cancelled());
    signal.addEventListener('abort', cancel, { once: true });
    const off = cancellation.onCancel(cancel);
    const cancelDeadline = this.timers.after(input.timeoutMs, () =>
      stop(
        new ToolExecutionError(
          'tool_timeout',
          'TARGET_TERMINAL',
          input.operation === 'diagnostics'
            ? 'language server diagnostic timeout; no diagnostic result was established'
            : 'language server query timeout',
        ),
      ),
    );
    let listener: { dispose: () => void } | undefined;
    let response: LspBody | undefined;
    let truncated = false;
    try {
      if (!lane.current)
        lane.current = await this.connect(input.cwd, input.argv, signal, grant, input.started);
      else {
        grant();
        input.started?.();
      }
      const transport = lane.current;
      transport.resetLimit();
      const { connection } = transport;
      const wait = <T>(promise: Promise<T>) =>
        Promise.race([promise, interruption, transport.failed]);
      if (signal.aborted || cancellation.aborted) throw cancelled();
      const version = Math.max(input.document.version, transport.version + 1);
      transport.version = version;
      input = { ...input, document: { ...input.document, version } };
      let opened = false;
      let publish!: (diagnostics: Diagnostic[]) => void;
      const diagnostics = new Promise<Diagnostic[]>((resolve) => {
        publish = resolve;
      });
      listener = connection.onNotification(PublishDiagnosticsNotification.type, (params) => {
        if (!opened || params.uri !== input.document.uri) return;
        if (
          params.version !== input.document.version &&
          (params.version !== undefined || version > 1)
        ) {
          stop(
            new ToolExecutionError(
              'tool_target_changed',
              'CAPABILITY_DENIED',
              'diagnostic document version changed',
            ),
          );
          return;
        }
        if (!Array.isArray(params.diagnostics)) {
          stop('invalid language server diagnostics');
          return;
        }
        publish(params.diagnostics);
      });
      if (!transport.initialized) {
        const initialized = await wait(
          connection.sendRequest(
            InitializeRequest.type,
            {
              processId: process.pid,
              rootUri: pathToFileURL(input.cwd).href,
              clientInfo: { name: 'Corral' },
              capabilities: {
                general: { positionEncodings: ['utf-16'] },
                workspace: {
                  applyEdit: false,
                  workspaceEdit: {
                    documentChanges: true,
                    resourceOperations: [],
                    failureHandling: 'abort',
                  },
                },
                textDocument: {
                  publishDiagnostics: { versionSupport: true },
                  definition: { linkSupport: true },
                  documentSymbol: { hierarchicalDocumentSymbolSupport: true },
                  rename: { prepareSupport: false },
                  codeAction: {
                    dataSupport: true,
                    disabledSupport: true,
                    resolveSupport: { properties: ['edit'] },
                    codeActionLiteralSupport: {
                      codeActionKind: { valueSet: ['quickfix', 'refactor', 'source'] },
                    },
                  },
                  diagnostic: { dynamicRegistration: false },
                },
              },
              workspaceFolders: [{ uri: pathToFileURL(input.cwd).href, name: 'workspace' }],
            },
            token.token,
          ),
        );
        if (
          initialized.capabilities.positionEncoding &&
          initialized.capabilities.positionEncoding !== 'utf-16'
        )
          throw new LspFailure('language server must negotiate UTF-16 positions');
        await wait(connection.sendNotification(InitializedNotification.type, {}));

        transport.initialized = initialized;
      }
      const initialized = transport.initialized;
      opened = true;
      await wait(
        connection.sendNotification(DidOpenTextDocumentNotification.type, {
          textDocument: input.document,
        }),
      );
      if (input.operation === 'diagnostics') {
        let items: Diagnostic[];
        if (initialized.capabilities.diagnosticProvider) {
          const result = await wait(
            connection.sendRequest(
              DocumentDiagnosticRequest.type,
              { textDocument: { uri: input.document.uri } },
              token.token,
            ),
          );
          if (result.kind !== 'full')
            throw new LspFailure(
              'language server returned unchanged diagnostics without a baseline',
            );
          items = result.items;
        } else items = await wait(diagnostics);
        if (!Array.isArray(items)) throw new LspFailure('invalid language server diagnostics');
        truncated = items.length > 256;
        response = { kind: 'diagnostics', diagnostics: items.slice(0, 256) };
      } else if (input.operation === 'symbols') {
        if (!initialized.capabilities.documentSymbolProvider)
          throw new LspFailure('language server does not support document symbols');
        const result = await wait(
          connection.sendRequest(
            DocumentSymbolRequest.type,
            { textDocument: { uri: input.document.uri } },
            token.token,
          ),
        );
        const outline = documentSymbols(result, input.document.uri, input.query);
        truncated = outline.truncated;
        response = { kind: 'symbols', symbols: outline.symbols };
      } else if (input.operation === 'rename') {
        if (!initialized.capabilities.renameProvider)
          throw new LspFailure('language server does not support rename');
        const edit = await wait(
          connection.sendRequest(
            RenameRequest.type,
            {
              textDocument: { uri: input.document.uri },
              position: input.position as Position,
              newName: input.newName as string,
            },
            token.token,
          ),
        );
        response = {
          kind: 'edits',
          actions: edit ? [{ title: `Rename to ${input.newName}`, edit }] : [],
        };
      } else if (input.operation === 'code_actions') {
        const capability = initialized.capabilities.codeActionProvider;
        if (!capability) throw new LspFailure('language server does not support code actions');
        const candidates =
          (await wait(
            connection.sendRequest(
              CodeActionRequest.type,
              {
                textDocument: { uri: input.document.uri },
                range: input.range as Range,
                context: { diagnostics: [], ...(input.only ? { only: input.only } : {}) },
              },
              token.token,
            ),
          )) ?? [];
        if (!Array.isArray(candidates) || candidates.length > 32)
          throw new LspFailure('code action limit exceeded');
        const actions: Extract<LspBody, { kind: 'edits' }>['actions'] = [];
        for (const candidate of candidates) {
          if (typeof candidate?.title !== 'string' || candidate.title.length > 1000)
            throw new LspFailure('invalid code action');
          if (typeof candidate.command === 'string') {
            actions.push({ title: candidate.title, unsupported: 'command' });
            continue;
          }
          if (!isAction(candidate)) throw new LspFailure('invalid code action');
          let action = candidate;
          if (
            !action.edit &&
            action.data !== undefined &&
            typeof capability === 'object' &&
            capability.resolveProvider
          ) {
            action = await wait(
              connection.sendRequest(CodeActionResolveRequest.type, action, token.token),
            );
            if (!isAction(action) || action.title.length > 1000)
              throw new LspFailure('invalid resolved code action');
          }
          actions.push(
            action.disabled
              ? { title: action.title, unsupported: 'disabled' }
              : action.command
                ? { title: action.title, unsupported: 'command' }
                : action.edit
                  ? { title: action.title, edit: action.edit }
                  : { title: action.title, unsupported: 'no_edit' },
          );
        }
        response = { kind: 'edits', actions };
      } else {
        const params = {
          textDocument: { uri: input.document.uri },
          position: input.position as Position,
        };
        if (
          (input.operation === 'definition' && !initialized.capabilities.definitionProvider) ||
          (input.operation === 'references' && !initialized.capabilities.referencesProvider)
        )
          throw new LspFailure('language server does not support this query');
        const result =
          input.operation === 'definition'
            ? await wait(connection.sendRequest(DefinitionRequest.type, params, token.token))
            : await wait(
                connection.sendRequest(
                  ReferencesRequest.type,
                  { ...params, context: { includeDeclaration: true } },
                  token.token,
                ),
              );
        const items = result === null ? [] : Array.isArray(result) ? result : [result];
        truncated = items.length > 256;
        response = { kind: 'locations', locations: items.slice(0, 256) };
      }

      opened = false;
      await wait(
        connection.sendNotification(DidCloseTextDocumentNotification.type, {
          textDocument: { uri: input.document.uri },
        }),
      );
      if (signal.aborted || cancellation.aborted) throw cancelled();
      return {
        ...response,
        documentVersion: version,
        durationMs: Math.max(0, Math.round(this.clock.monotonicMs() - started)),
        truncated,
      };
    } catch (error) {
      const transport = lane.current;
      delete lane.current;
      await transport?.close();
      throw error instanceof ToolExecutionError ||
        error instanceof ToolRefusal ||
        error instanceof ToolTerminationUnconfirmed
        ? error
        : error instanceof HostProcessCapacityError
          ? new ToolExecutionError('tool_capacity', 'RESOURCE_CAPACITY', error.message)
          : new LspFailure('language server query failed');
    } finally {
      signal.removeEventListener('abort', cancel);
      listener?.dispose();
      off();
      cancelDeadline();
      token.dispose();
    }
  }
}
