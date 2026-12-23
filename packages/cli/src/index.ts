import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, existsSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  CodingEvalSuite,
  Identifier,
  parseGoalCommand,
  ReasoningLevel,
  RunStatus,
  UserAnswerFile,
} from '@corral/contracts';
import {
  afterWorkRound,
  applyEvent,
  exportRunArchive,
  InProcessTransport,
  openRunArchive,
  type RunProjection,
  type RuntimeTransport,
} from '@corral/core';
import type { StudioConnection } from '@corral/server';
import { openReadOnlyDatabase, SqliteRunStore } from '@corral/storage-sqlite';
import { runGoal } from './conversation-goal.ts';
import { executeOnce, loadSuite, runSuite, summaryTable } from './exec.ts';
import { headless, writeProof } from './headless.ts';
import { CliError, readInput, readJson } from './input.ts';
import { serveMcp } from './mcp.ts';
import { RUN_LIST_LIMIT, type RunView, runReader } from './observe.ts';
import { workDesk } from './outside-work.ts';

const terminal = (p: Pick<RunProjection, 'status'>) =>
  ['succeeded', 'failed', 'cancelled', 'interrupted'].includes(p.status);
const commandId = () => `cmd_${randomUUID()}`;

export interface WatchOptions {
  write(line: string): void;
  signal: AbortSignal;
  commandId(): string;
  /** Only connected for an interactive --watch terminal. */
  onLine?(listener: (line: string) => void): () => void;
}

/** Every terminal action uses the same commands, IDs and revisions as Studio. */
export async function watchRun(
  transport: RuntimeTransport,
  runId: string,
  options: WatchOptions,
): Promise<RunProjection> {
  const snapshot = await transport.getSnapshot(runId);
  let current = snapshot.projection;
  if (terminal(current)) return current;
  return new Promise((resolveRun, reject) => {
    let done = false;
    let cancelling = false;
    let unsubscribe = () => {};
    let unlisten = () => {};
    let lastStatus = '';
    const shownApprovals = new Set<string>();
    const finish = (error?: unknown) => {
      if (done) return;
      done = true;
      unsubscribe();
      unlisten();
      options.signal.removeEventListener('abort', interrupt);
      if (error) reject(error);
      else resolveRun(current);
    };
    const show = () => {
      if (current.status !== lastStatus) {
        lastStatus = current.status;
        options.write(`Run ${runId}: ${current.status}`);
      }
      for (const approval of Object.values(current.approvals)) {
        if (approval.status !== 'pending' || shownApprovals.has(approval.approvalId)) continue;
        shownApprovals.add(approval.approvalId);
        options.write(
          `Approval ${approval.approvalId} is waiting. Use Studio or type: approve ${approval.approvalId} / reject ${approval.approvalId}`,
        );
      }
      if (terminal(current)) finish();
    };
    const interrupt = () => {
      if (cancelling || done) return;
      cancelling = true;
      void transport
        .sendCommand({
          schemaVersion: '0.1',
          commandId: options.commandId(),
          runId,
          type: 'cancel',
          payload: { scope: { kind: 'run' }, reason: 'CLI interrupted' },
        })
        .then((receipt) => {
          if (receipt.status === 'rejected' && !terminal(current))
            finish(new Error('cancellation was rejected'));
        })
        .catch(finish);
    };
    options.signal.addEventListener('abort', interrupt, { once: true });
    unlisten =
      options.onLine?.((line) => {
        const [decision, approvalId, extra] = line.trim().split(/\s+/);
        const approval = approvalId ? current.approvals[approvalId] : undefined;
        if (
          extra ||
          (decision !== 'approve' && decision !== 'reject') ||
          !approval ||
          approval.status !== 'pending' ||
          !approval.subjectVersionIds[0]
        ) {
          options.write('Expected: approve <pending-approval-id> or reject <pending-approval-id>');
          return;
        }
        void transport
          .sendCommand({
            schemaVersion: '0.1',
            commandId: options.commandId(),
            runId,
            type: 'resolve_approval',
            expectedControlRevision: current.controlRevision,
            payload: {
              approvalId: approval.approvalId,
              decision,
              subjectVersionId: approval.subjectVersionIds[0],
            },
          })
          .then((receipt) => {
            if (receipt.status === 'rejected')
              options.write(`Approval rejected: ${receipt.error?.code ?? 'UNKNOWN'}`);
          })
          .catch(finish);
      }) ?? (() => {});
    unsubscribe = transport.subscribe(runId, snapshot.seq, {
      onEvent: (event) => {
        current = applyEvent(current, event);
        show();
      },
      onError: finish,
    });
    if (done) unsubscribe();
    else {
      show();
      if (options.signal.aborted) interrupt();
    }
  });
}

export interface CliIO {
  newCommandId?: () => string;
  cwd: string;
  defaultPort?: number;
  write(line: string): void;
  signal: AbortSignal;
  onLine?(listener: (line: string) => void): () => void;
  lines?(): AsyncIterable<string>;
}

const usage = [
  'Usage:',
  '  corral dev [--demo] [--port <number>] [--workspace <dir>]',
  '  corral config inspect <dir> [--json]',
  '  corral verify <dir> (--list | --check <id> --trust-hash <hash>)',
  '  corral runs [--session <id>] [--status <status>] [--limit <number>] [--json]',
  '  corral status <run-id> [--wait] [--timeout <seconds>] [--json]',
  '  corral proof <run-id> [--db <path>] [--json]',
  '  corral mcp [--workspace <dir>]',
  '  corral eval list <dir> [--json]',
  '  corral run (--input <file> | --text <brief>) [--model-profile <id>] [--effort <level>] [--session <id>] [--watch] [--demo] [--port <number>]',
  '  corral inspect <run-id> | corral inspect --archive <file>',
  '  corral export <run-id> [--redact | --private] [--out <file>]',
  '  corral local-ai install|status [--data-dir <dir>]',
  '  corral exec (--input <file> | --text <brief>) [--session <id>] [--model-profile <id>] [--effort <level>] [--answers <file>] [--studio <bootstrap-link>] [--demo] [--json]',
  '  corral exec --text "/goal [criteria|clear]" [--session <id>] [--workspace <dir>]',
  '  corral eval <suite.json> [--demo] [--out <file>]',
  '  corral eval <coding-suite.json> --hashline-binary <fixture-driver> [--out <file>]',
].join('\n');

const DEFAULT_PORT = 4317;
const MAX_WAIT_SECONDS = 86_400;
const GENERIC_FAILURE = 'Command failed. Check the input, workspace, port and local model setup.';

export async function runCli(args: string[], io: CliIO): Promise<number> {
  let server: import('@corral/server').CorralServer | undefined;
  let activeRunId: string | null = null;
  try {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: {
        db: { type: 'string' },
        check: { type: 'string' },
        list: { type: 'boolean' },
        'trust-hash': { type: 'string' },
        demo: { type: 'boolean', default: false },
        watch: { type: 'boolean', default: false },
        input: { type: 'string' },
        text: { type: 'string' },
        answers: { type: 'string' },
        session: { type: 'string' },
        studio: { type: 'string' },
        'model-profile': { type: 'string' },
        effort: { type: 'string' },
        workspace: { type: 'string' },
        port: { type: 'string' },
        static: { type: 'string' },
        redact: { type: 'boolean', default: false },
        private: { type: 'boolean', default: false },
        archive: { type: 'string' },
        'data-dir': { type: 'string' },
        json: { type: 'boolean', default: false },
        out: { type: 'string' },
        'hashline-binary': { type: 'string' },
        status: { type: 'string' },
        limit: { type: 'string' },
        wait: { type: 'boolean', default: false },
        timeout: { type: 'string' },
        help: { type: 'boolean', short: 'h' },
      },
    });
    const [command, target, extra] = positionals;
    if (values.help || !command) {
      io.write(usage);
      return 0;
    }
    if (
      !extra &&
      (command === 'runs' ||
        command === 'status' ||
        command === 'mcp' ||
        (command === 'proof' && values.db === undefined))
    )
      return await observe(command, target, values, resolve(io.cwd, values.workspace ?? '.'), io);
    if (
      ['proof', 'config', 'verify'].includes(command) ||
      (command === 'eval' && target === 'list')
    )
      return await headless(positionals, values, io);
    if (
      extra ||
      ((command === 'exec' || command === 'run') && target !== undefined) ||
      !['dev', 'run', 'inspect', 'export', 'local-ai', 'exec', 'eval'].includes(command)
    ) {
      io.write(usage);
      return 1;
    }
    if (
      (values['model-profile'] !== undefined ||
        values.effort !== undefined ||
        values.session !== undefined) &&
      command !== 'exec' &&
      command !== 'run'
    )
      throw new CliError('Use --model-profile, --effort and --session with exec or run.');
    if (command === 'local-ai') return await localAi(target, values['data-dir'], io);
    const workspace = resolve(io.cwd, values.workspace ?? '.');
    const mode = values.demo ? 'mock' : 'live';
    if (command === 'eval') {
      if (!target) {
        io.write(usage);
        return 1;
      }

      if (values['hashline-binary']) {
        const { evaluateCodingTools, hashlineFixtureDriver, HASHLINE_COMMIT } = await import(
          '@corral/server'
        );
        const suite = CodingEvalSuite.parse(readJson(resolve(io.cwd, target), 'The suite'));
        const binary = resolve(io.cwd, values['hashline-binary']);
        const digest = createHash('sha256');
        for await (const chunk of createReadStream(binary)) digest.update(chunk);
        const result = await evaluateCodingTools(suite, {
          signal: io.signal,
          hashline: (text, patch, signal) => hashlineFixtureDriver(binary, text, patch, signal),
        });
        const report = {
          ...result,
          hashline: { sourceCommit: HASHLINE_COMMIT, binaryHash: digest.digest('hex') },
        };
        io.write('| fixture | method | status | expected result | argument bytes | wall ms |');
        io.write('|---|---|---|---|---:|---:|');
        for (const row of report.results)
          io.write(
            `| ${row.fixture} | ${row.method} | ${row.status} | ${row.correct} | ${row.argumentBytes} | ${row.wallMs} |`,
          );
        io.write('Deterministic editing fixtures only; no LLM quality or token-saving claim.');
        if (values.out)
          writeFileSync(resolve(io.cwd, values.out), `${JSON.stringify(report, null, 2)}\n`);
        return report.results.some((row) => row.status === 'error') ? 1 : 0;
      }
      const loaded = loadSuite(resolve(io.cwd, target));
      if (!loaded.ok) {
        for (const error of loaded.errors) io.write(`Suite: ${error}`);
        return 1;
      }
      server = await startHeadless(values, workspace);
      const report = await runSuite(
        new InProcessTransport(
          server.coordinator,
          loaded.suite.workspace ? { workspace: { mode: 'copy' } } : {},
        ),
        loaded.suite,
        mode,
        {
          signal: io.signal,
          onResult: io.write,
          prepareWorkspace: (target) => server!.prepareEvaluation(target),
        },
      );
      io.write(summaryTable(report));
      io.write(
        report.summary.some((row) => row.quality.expectedRuns)
          ? 'Quality uses only the suite’s fixed expectations; calibration and holdout are separate.'
          : 'Cost and time only: this table does not judge answer quality.',
      );
      if (values.out)
        writeFileSync(resolve(io.cwd, values.out), `${JSON.stringify(report, null, 2)}\n`);
      return report.summary.every((s) => s.runs > 0) ? 0 : 1;
    }
    if (command === 'exec' || command === 'run') {
      const brief = briefFrom(values, io.cwd);
      if (!brief?.trim()) throw new CliError(`${command} needs --input <file> or --text <brief>.`);
      if (brief.trim().length > 20_000) throw new CliError('The brief exceeds 20,000 characters.');
      const modelProfile = values['model-profile'] ?? 'model-a';
      if (!Identifier.safeParse(modelProfile).success)
        throw new CliError('Invalid --model-profile ID.');
      if (values.session !== undefined && !Identifier.safeParse(values.session).success)
        throw new CliError('Invalid --session ID.');
      const choice = {
        modelProfile,
        ...(values.effort !== undefined
          ? { reasoning: { mode: 'fixed' as const, level: effortLevel(values.effort) } }
          : {}),
      };
      const needsSession = !!values.session;
      const session = values.session ? { sessionId: values.session } : {};
      if (io.signal.aborted) return 130;
      if (command === 'run') {
        server = await startServer(values, workspace, io);
        if (io.signal.aborted) return 130;
        const transport = new InProcessTransport(server.coordinator);
        const connection = needsSession ? await localConnection(server) : null;
        const starter = connection?.transport ?? transport;
        if (io.signal.aborted) return 130;
        const result = await starter.startRun({
          schemaVersion: '0.1',
          commandId: (io.newCommandId ?? commandId)(),
          ...session,
          brief,
          choice,
          mode,
        });
        if (!result.runId) {
          io.write(`Run rejected: ${result.receipt.error?.code ?? 'UNKNOWN'}`);
          return 1;
        }
        activeRunId = result.runId;
        io.write(`Studio session: ${server.bootstrapUrl}`);
        for (;;) {
          const projection = await watchRun(transport, activeRunId, {
            write: io.write,
            signal: io.signal,
            commandId,
            ...(values.watch && io.onLine ? { onLine: io.onLine } : {}),
          });
          if (!projection.requestId) throw new CliError('Missing work request.');
          const { work, nextRunId } = await afterWorkRound(
            transport,
            projection.requestId,
            activeRunId,
            {
              signal: io.signal,
              newCommandId: commandId,
              waitForChange: () => delay(100),
              approval: 'watch',
              onApproval: () => io.write('Review the result in Studio to adopt or reject it.'),
            },
          );
          if (nextRunId) {
            activeRunId = nextRunId;
            continue;
          }
          const status = work.phase === 'completed' ? projection.status : work.phase;
          io.write(`Run ${activeRunId}: ${status}`);
          return status === 'succeeded' ? 0 : status === 'cancelled' ? 130 : 1;
        }
      }
      const { openExecStudio } = await import('@corral/server');
      const studio = await openExecStudio(workspace, values.studio);
      const goal = values.text && !values.input ? parseGoalCommand(values.text) : null;
      const answers =
        !goal && values.answers
          ? UserAnswerFile.parse(readJson(resolve(io.cwd, values.answers), 'The --answers file'))
          : [];
      if (!studio) server = await startHeadless(values, workspace);
      const connection = studio ?? (goal || needsSession ? await localConnection(server!) : null);
      if (io.signal.aborted) return 130;
      if (goal && connection) {
        return await runGoal(
          connection,
          !!studio,
          goal,
          values.session,
          { choice, mode },
          io.newCommandId ?? commandId,
          io,
        );
      }
      const result = await executeOnce(
        connection?.transport ?? new InProcessTransport(server!.coordinator),
        { brief, choice },
        mode,
        {
          signal: io.signal,
          answers,
          keepWaiting: !!studio,
          newCommandId: io.newCommandId ?? commandId,
          ...session,
        },
      );
      const runUrl =
        studio && result.needsUser
          ? studio.origin + '/runs/' + encodeURIComponent(result.runId)
          : undefined;
      if (values.json) io.write(JSON.stringify({ ...result, ...(runUrl ? { runUrl } : {}) }));
      else {
        if (result.output) io.write(result.output);
        io.write(
          `Run ${result.runId}: ${result.status} · ${result.modelCalls} model calls · ${result.outputTokens} output tokens · ${result.wallMs} ms`,
        );
      }
      if (result.needsUser) {
        if (!values.json)
          io.write(
            runUrl
              ? `This Run needs a person. Answer in Studio at ${runUrl}`
              : 'This Run needs a person. No Studio server is running to receive the answer. Start Studio for this workspace and run the command again.',
          );
        return 3;
      }
      return result.status === 'succeeded' ? 0 : 1;
    }
    if (command === 'dev') {
      server = await startServer(values, workspace, io, true);
      io.write(`Studio session: ${server.bootstrapUrl}`);
      if (!io.signal.aborted)
        await new Promise<void>((done) =>
          io.signal.addEventListener('abort', () => done(), { once: true }),
        );
      for (const run of server.coordinator.listRuns()) {
        const projection = server.coordinator.getSnapshot(run.runId).projection;
        if (!terminal(projection))
          await watchRun(new InProcessTransport(server.coordinator), run.runId, {
            write: io.write,
            signal: io.signal,
            commandId,
          });
      }
      io.write('Corral stopped.');
      return 0;
    }
    if (command === 'inspect' && values.archive) {
      const history = openRunArchive(
        readJson(resolve(io.cwd, values.archive), 'The archive', 64 * 1024 * 1024),
      );
      io.write(JSON.stringify(history, null, 2));
      return 0;
    }
    if (!target || (values.private && values.redact)) {
      io.write(usage);
      return 1;
    }
    const dbPath = join(workspace, '.corral-state', 'corral.db');
    if (!existsSync(dbPath))
      throw new CliError('This folder has no Corral workspace. Use --workspace <dir>.');
    const db = openReadOnlyDatabase(dbPath);
    try {
      const store = new SqliteRunStore(db);
      if (command === 'export') {
        const json = JSON.stringify(
          exportRunArchive(store, target, { privateTranscript: values.private }),
          null,
          2,
        );
        if (values.out)
          writeFileSync(resolve(io.cwd, values.out), `${json}\n`, { flag: 'wx', mode: 0o600 });
        else io.write(json);
      } else {
        const run = store.getRun(target);
        if (!run) {
          io.write('No such run.');
          return 1;
        }
        io.write(JSON.stringify(run.projection, null, 2));
      }
      return 0;
    } finally {
      db.close();
    }
  } catch (error) {
    io.write(await failureLine(error));
    return 1;
  } finally {
    if (server) {
      if (activeRunId && !terminal(server.coordinator.getSnapshot(activeRunId).projection)) {
        const aborted = new AbortController();
        aborted.abort();
        await watchRun(new InProcessTransport(server.coordinator), activeRunId, {
          write: io.write,
          signal: aborted.signal,
          commandId,
        }).catch(() => {});
      }
      await server.close();
    }
  }
}

const runLine = (run: RunView) =>
  [run.runId, run.status, run.needsPerson ? 'needs a person' : '', run.startedAt, run.url]
    .filter(Boolean)
    .join('  ');

function wholeNumber(value: string | undefined, name: string, max: number): number | undefined {
  if (value === undefined) return undefined;
  const number = Number(value);
  if (!/^\d+$/.test(value) || number < 1 || number > max)
    throw new CliError(`${name} must be a whole number from 1 to ${max}.`);
  return number;
}

async function observe(
  command: 'runs' | 'status' | 'mcp' | 'proof',
  target: string | undefined,
  values: {
    session?: string;
    status?: string;
    limit?: string;
    wait?: boolean;
    timeout?: string;
    json?: boolean;
  },
  workspace: string,
  io: CliIO,
): Promise<number> {
  const reader = runReader(workspace);
  if (command === 'mcp') {
    if (target || !io.lines) throw new CliError('Register corral mcp as a stdio MCP server.');
    await serveMcp(io.lines(), io.write, reader, workDesk(workspace, io.cwd));
    return 0;
  }
  if (command === 'runs') {
    if (target) throw new CliError('Use corral status <run-id> to read one run.');
    const status = RunStatus.optional().safeParse(values.status);
    if (!status.success)
      throw new CliError(`--status must be one of ${RunStatus.options.join(', ')}.`);
    const runs = await reader.list({
      sessionId: values.session,
      status: status.data,
      limit: wholeNumber(values.limit, '--limit', RUN_LIST_LIMIT),
    });
    io.write(values.json ? JSON.stringify(runs) : runs.map(runLine).join('\n') || 'No runs.');
    return 0;
  }
  if (!target) throw new CliError(`Use corral ${command} <run-id>.`);
  if (command === 'proof') {
    writeProof(await reader.brief(target), values.json, io);
    return 0;
  }
  const seconds = wholeNumber(values.timeout, '--timeout', MAX_WAIT_SECONDS) ?? 600;
  let run: Awaited<ReturnType<typeof reader.status>>;
  try {
    run = await reader.status(
      target,
      values.wait ? { ms: seconds * 1000, signal: io.signal } : undefined,
    );
  } catch (error) {
    if (io.signal.aborted) return 130;
    throw error;
  }
  if (values.json) io.write(JSON.stringify(run));
  else {
    io.write(runLine(run));
    for (const check of run.checks) io.write(`${check.name}: ${check.verdict}`);
  }
  if (!values.wait || run.status === 'succeeded') return 0;
  if (run.needsPerson) return 3;
  return terminal(run) ? 1 : 4;
}

async function localConnection(server: import('@corral/server').CorralServer) {
  const { connectExecStudio } = await import('@corral/server');
  const token = new URLSearchParams(new URL(server.bootstrapUrl).hash.slice(1)).get('bootstrap');
  if (!token) throw new CliError('Local Studio session is unavailable.');
  return connectExecStudio(server.url, token);
}

function briefFrom(values: { input?: string; text?: string }, cwd: string): string | undefined {
  if (values.input !== undefined && values.text !== undefined)
    throw new CliError('Use --input <file> or --text <brief>, not both.');
  if (values.text !== undefined) {
    if (!values.text.trim()) throw new CliError('The --text brief is empty.');
    return values.text;
  }
  return values.input === undefined
    ? undefined
    : readInput(resolve(cwd, values.input), 'The --input file');
}

function effortLevel(value: string) {
  const level = ReasoningLevel.safeParse(value);
  if (!level.success)
    throw new CliError(`--effort must be one of ${ReasoningLevel.options.join(', ')}.`);
  return level.data;
}

async function failureLine(error: unknown): Promise<string> {
  if (error instanceof CliError) return error.message;
  const { argumentFailure, startupMessage } = await import('@corral/server');
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && code.startsWith('ERR_PARSE_ARGS'))
    return argumentFailure(error, 'corral --help');
  if (code === 'SQLITE_CORRUPT' || code === 'SQLITE_NOTADB')
    return startupMessage({ kind: 'damaged', file: '.corral-state/corral.db' });
  return GENERIC_FAILURE;
}

async function opened<T>(start: () => Promise<T>): Promise<T> {
  try {
    return await start();
  } catch (error) {
    const { startupMessage, startupProblem } = await import('@corral/server');
    const problem = startupProblem(error);
    if (problem.kind === 'unknown') throw error;
    throw new CliError(startupMessage(problem));
  }
}

/**
 * `corral local-ai install|status`: the local AI bundle (embedding model and runtime library)
 * lives in the OS's standard per-user data directory, one folder per release. Installing
 * downloads ≈200 MB from the pinned URLs in the bundled manifest and checks every file's size
 * and sha256.
 */
async function localAi(action: string | undefined, dataDir: string | undefined, io: CliIO) {
  const {
    bundleDir,
    bundledManifest,
    defaultLocalAiDir,
    installBundle,
    installState,
    runtimeTarget,
  } = await import('@corral/local-intelligence');
  const root = dataDir ? resolve(io.cwd, dataDir) : defaultLocalAiDir();
  const bundle = bundledManifest();
  const target = runtimeTarget(bundle, process.platform, process.arch);
  const dir = bundleDir(root, bundle);
  const install = '`corral local-ai install`';
  if (action === 'status') {
    const state = installState(root, target, bundle);
    io.write(
      state === 'current'
        ? `${bundle.release} installed in ${dir}`
        : state === 'stale'
          ? `an older release is installed in ${root}; run ${install}`
          : state === 'unsupported'
            ? `local AI has no runtime for ${process.platform}-${process.arch}`
            : `not installed (${dir}); run ${install}`,
    );
    return 0;
  }
  if (action !== 'install') {
    io.write(usage);
    return 1;
  }
  if (!target) throw new Error(`local AI has no runtime for ${process.platform}-${process.arch}`);
  io.write(`Installing ${bundle.release} into ${dir}.`);
  let current = '';
  await installBundle(root, {
    bundle,
    target,
    signal: io.signal,
    onProgress: ({ file, total }) => {
      if (file === current) return;
      current = file;
      io.write(`Downloading ${file} (${Math.round(total / 1e6)} MB).`);
    },
  });
  io.write(`${bundle.release} installed.`);
  return 0;
}

/** The local server without Studio: nothing is built or served (exec, eval). */
async function startHeadless(values: { demo?: boolean }, workspace: string) {
  const { createLiveModels, defaultLocalIntelligence, startCorralServer } = await import(
    '@corral/server'
  );
  const { ScriptedAgentAdapter, simulatedReply } = await import('@corral/testkit');
  return opened(() =>
    startCorralServer({
      workspace,
      port: 0,
      agents: new ScriptedAgentAdapter({
        turns: 2,
        simulated: true,
        reply: simulatedReply,
        appendNotes: false,
      }),
      localIntelligence: defaultLocalIntelligence(),
      ...(values.demo ? {} : { live: createLiveModels() }),
    }),
  );
}

async function startServer(
  values: { demo?: boolean; port?: string; static?: string },
  workspace: string,
  io: CliIO,
  allowSharedDevelopment = false,
) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
  const staticDir = resolve(io.cwd, values.static ?? join(root, 'apps/studio/dist'));
  const {
    createLiveModels,
    defaultLocalIntelligence,
    ensurePortFree,
    INVALID_PORT,
    loadFff,
    parsePort,
    startCorralServer,
    startupProblem,
  } = await import('@corral/server');
  const port = await choosePort(values.port, io.defaultPort ?? DEFAULT_PORT, {
    ensurePortFree,
    INVALID_PORT,
    parsePort,
    startupProblem,
  });
  if (!existsSync(join(staticDir, 'index.html'))) {
    if (values.static) throw new CliError('The --static folder has no Studio build (index.html).');
    io.write('Building Studio.');
    await new Promise<void>((done, reject) => {
      const child = spawn('pnpm', ['--filter', '@corral/studio', 'build'], {
        cwd: root,
        stdio: 'ignore',
        signal: io.signal,
      });
      child.once('error', reject);
      child.once('exit', (code) =>
        code === 0 ? done() : reject(new Error('Studio build failed')),
      );
    });
  }
  const { ScriptedAgentAdapter, simulatedReply } = await import('@corral/testkit');
  return opened(() =>
    startCorralServer({
      workspace,
      port,
      staticDir,
      allowSharedDevelopment,
      localIntelligence: defaultLocalIntelligence(),
      fff: loadFff,
      agents: new ScriptedAgentAdapter({
        turns: 2,
        simulated: true,
        reply: simulatedReply,
        appendNotes: false,
      }),
      ...(values.demo ? {} : { live: createLiveModels() }),
    }),
  );
}

async function choosePort(
  given: string | undefined,
  defaultPort: number,
  server: Pick<
    typeof import('@corral/server'),
    'ensurePortFree' | 'INVALID_PORT' | 'parsePort' | 'startupProblem'
  >,
): Promise<number> {
  if (given !== undefined) {
    const port = server.parsePort(given);
    if (port === null) throw new CliError(server.INVALID_PORT);
    await opened(() => server.ensurePortFree('127.0.0.1', port));
    return port;
  }
  try {
    await server.ensurePortFree('127.0.0.1', defaultPort);
    return defaultPort;
  } catch (error) {
    if (server.startupProblem(error).kind !== 'port_in_use') throw error;
    return 0;
  }
}
