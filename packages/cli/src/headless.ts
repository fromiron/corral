import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { PublicProofBriefView } from '@corral/contracts';
import { openReadOnlyDatabase, SqliteRunStore } from '@corral/storage-sqlite';
import { listEvals } from '../../../apps/server/src/harness-diff/evals.ts';
import { inspectConfig, inspectPlaybooks } from '../../../apps/server/src/repo-config/inspect.ts';
import type { CliIO } from './index.ts';
import { CliError } from './input.ts';

interface Options {
  json?: boolean;
  db?: string;
  check?: string;
  list?: boolean;
  'trust-hash'?: string;
}
export async function headless(args: string[], options: Options, io: CliIO) {
  const [command, target, dir] = args;
  if (command === 'proof') {
    if (!target || !options.db || args.length !== 2)
      throw new CliError('Use corral proof <runId> --db <path>.');
    const db = openReadOnlyDatabase(resolve(io.cwd, options.db));
    try {
      const raw = new SqliteRunStore(db).getPublicProof(target);
      if (!raw) throw new CliError('This run has no recorded public proof.');
      const proof = PublicProofBriefView.parse(JSON.parse(raw));
      if (options.json) io.write(JSON.stringify(proof));
      else {
        io.write(
          `Verdict: ${proof.latestVerdict ?? 'not recorded'}\nCriteria: ${proof.criteriaMatrix.rows.length}\nProvenance: ${proof.overallProvenance.kind}`,
        );
        for (const row of proof.checksCompare.rows)
          io.write(`${row.name}: ${row.base.verdict} → ${row.head.verdict}`);
      }
    } finally {
      db.close();
    }
    return 0;
  }
  if (command === 'eval') {
    if (args.length !== 3 || target !== 'list' || !dir)
      throw new CliError('Use corral eval list <dir>.');
    const cases = listEvals(resolve(io.cwd, dir));
    io.write(
      options.json
        ? JSON.stringify(cases)
        : cases.map((c) => `${c.id}  ${c.status}  ${c.name}`).join('\n') || 'No regression evals.',
    );
    return 0;
  }
  if (command === 'config' && (args.length !== 3 || target !== 'inspect' || !dir))
    throw new CliError('Use corral config inspect <dir>.');
  if (
    command === 'verify' &&
    (args.length !== 2 || !target || Boolean(options.list) === Boolean(options.check))
  )
    throw new CliError('Choose --list or --check <id>.');
  const root = resolve(io.cwd, (command === 'config' ? dir : target)!);
  const { files, ...view } = inspectConfig(root);
  if (command === 'config') {
    const { documents, issues } = inspectPlaybooks(root, '.corral/playbooks', 'repository');
    const playbooks = [...documents.values()].map(({ path, fileHash }) => ({ path, fileHash }));
    const invalid = [...view.invalid, ...issues];
    const counts = {
      files: Object.keys(files).length + playbooks.length,
      items: view.items.length + playbooks.length,
      invalid: invalid.length,
      notLoaded: view.notLoaded.length,
    };
    if (options.json) io.write(JSON.stringify({ ...view, playbooks, invalid, counts }));
    else {
      io.write(
        `${view.state}  ${view.diskHash ?? view.reason ?? ''}\n${counts.files} files, ${counts.items} definitions, ${counts.invalid} invalid, ${counts.notLoaded} not loaded`,
      );
      for (const book of playbooks) io.write(`${book.path}  ${book.fileHash}`);
      for (const x of invalid) io.write(`${x.path}  ${x.reason}`);
      for (const x of view.notLoaded) io.write(`${x.path}  Not loaded`);
    }
    return invalid.length || view.state === 'unreadable' ? 1 : 0;
  }
  if (options.list) {
    io.write(
      options.json
        ? JSON.stringify(view.commands)
        : view.commands.map((c) => `${c.id}  ${c.name}  ${JSON.stringify(c.argv)}`).join('\n') ||
            'No checks.',
    );
    return view.state === 'unreadable' ? 1 : 0;
  }
  if (!view.diskHash || options['trust-hash'] !== view.diskHash)
    throw new CliError('Execution requires --trust-hash matching the current shared config hash.');
  const check = view.commands.find((c) => c.id === options.check);
  if (!check) throw new CliError('Unknown check ID.');
  const entry = view.entries?.['check:' + check.id];
  if (!entry?.valid) throw new CliError('The registered entry is unavailable.');
  if (entry.dynamic)
    throw new CliError('Open the project session to review this invocation on its pinned tree.');
  return new Promise<number>((done, reject) => {
    if (io.signal.aborted) throw new CliError('Check was cancelled.');
    const grouped = process.platform !== 'win32';
    const child = spawn(check.argv[0]!, check.argv.slice(1), {
      cwd: root,
      stdio: 'inherit',
      detached: grouped,
    });
    child.on('error', () => reject(new CliError('Check could not be started or was cancelled.')));
    const stop = () => {
      if (!child.pid) return;
      try {
        process.kill(grouped ? -child.pid : child.pid, 'SIGKILL');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH')
          reject(new CliError('Check termination failed.'));
      }
    };
    const timeout = setTimeout(stop, check.timeoutMs);
    io.signal.addEventListener('abort', stop, { once: true });
    child.once('close', (code) => {
      clearTimeout(timeout);
      io.signal.removeEventListener('abort', stop);
      done(io.signal.aborted ? 1 : (code ?? 1));
    });
  });
}
