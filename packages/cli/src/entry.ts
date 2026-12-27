import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { argumentFailure, startupMessage } from '@corral/server/startup-errors';
import { CliError } from './input.ts';

export interface CliIO {
  newCommandId?: () => string;
  cwd: string;
  defaultPort?: number;
  write(line: string): void;
  signal: AbortSignal;
  onLine?(listener: (line: string) => void): () => void;
  lines?(): AsyncIterable<string>;
}

export const usage = [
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
  '  corral exec --goal --session <id> [--workspace <dir>]',
  '  corral eval <suite.json> [--demo] [--out <file>]',
  '  corral eval <coding-suite.json> --hashline-binary <fixture-driver> [--out <file>]',
].join('\n');

const GENERIC_FAILURE = 'Command failed. Check the input, workspace, port and local model setup.';

function parseCli(args: string[]) {
  return parseArgs({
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
      goal: { type: 'boolean' },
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
}

export type CliOptions = ReturnType<typeof parseCli>['values'];

export async function runCli(args: string[], io: CliIO): Promise<number> {
  try {
    const { values, positionals } = parseCli(args);
    const [command, target, extra] = positionals;
    if (values.help || !command) {
      io.write(usage);
      return 0;
    }
    if (values.goal) {
      if (command !== 'exec' || values.text !== undefined || values.input !== undefined)
        throw new CliError('Use corral exec --goal --session <id> without --text or --input.');
      values.text = '/goal';
    }
    if (
      !extra &&
      (command === 'runs' ||
        command === 'status' ||
        command === 'mcp' ||
        (command === 'proof' && values.db === undefined))
    ) {
      const { observe } = await import('./index.ts');
      return await observe(command, target, values, resolve(io.cwd, values.workspace ?? '.'), io);
    }
    if (
      ['proof', 'config', 'verify'].includes(command) ||
      (command === 'eval' && target === 'list')
    ) {
      const { headless } = await import('./headless.ts');
      return await headless(positionals, values, io);
    }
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
    const { runWorkspaceCommand } = await import('./index.ts');
    return await runWorkspaceCommand(command, target, values, io);
  } catch (error) {
    io.write(failureLine(error));
    return 1;
  }
}

function failureLine(error: unknown): string {
  if (error instanceof CliError) return error.message;
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && code.startsWith('ERR_PARSE_ARGS'))
    return argumentFailure(error, 'corral --help');
  if (code === 'SQLITE_CORRUPT' || code === 'SQLITE_NOTADB')
    return startupMessage({ kind: 'damaged', file: '.corral-state/corral.db' });
  return GENERIC_FAILURE;
}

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
