import { isUtf8 } from 'node:buffer';
import { git as runGit } from './git.ts';

type Git = typeof runGit;

export interface AuthoredRange {
  from: string;
  to: string;
  capturedAt: number;
  startHead: string;
  endHead: string;
}

const ENV = { GIT_NO_LAZY_FETCH: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
const HEAD_MOVES_SCAN_LIMIT = 512;
const REF_MOVE_REFLOG_SUBJECT =
  /^(?:$|(?:checkout|reset|branch|clone|fetch)\b|[^:]*\((?:start|finish|abort|reset)\): |(?:merge|pull|rebase|cherry-pick)\b[^()]*: fast-forward$)/i;

function parseReflogEntry(line: string) {
  const [commit = '', selector = '', ...subject] = line.split(' ');
  return {
    commit,
    fetched: selector.startsWith('refs/remotes/'),
    subject: subject.join(' '),
  };
}

const isLocalReflogCreation = (entry: ReturnType<typeof parseReflogEntry>) =>
  !entry.fetched && !REF_MOVE_REFLOG_SUBJECT.test(entry.subject);

const remergeDiffSupport = new WeakMap<Git, boolean>();
async function supportsRemergeDiff(cwd: string, git: Git) {
  const known = remergeDiffSupport.get(git);
  if (known !== undefined) return known;
  const version = await git(cwd, ['version']).catch(() => null);
  if (!version) return false;
  const match = /^git version (\d+)\.(\d+)/.exec(version.stdout.toString('utf8'));
  const major = Number(match?.[1]);
  const supported = !!match && (major > 2 || (major === 2 && Number(match[2]) >= 36));
  remergeDiffSupport.set(git, supported);
  return supported;
}

export const isGitImport = (path: string, authored: ReadonlySet<string> | null) =>
  authored !== null && !authored.has(path);

export const unixSeconds = (iso: string) => Math.floor(Date.parse(iso) / 1000);

export async function headAt(cwd: string, iso: string, git: Git = runGit): Promise<string | null> {
  const at = unixSeconds(iso);
  if (!Number.isFinite(at)) return null;
  const head = await git(
    cwd,
    ['log', '--walk-reflogs', '--max-count=1', `--until=@${at}`, '--format=%H', 'HEAD'],
    { env: ENV },
  ).then(
    (result) => result.stdout.toString('utf8').trim(),
    () => '',
  );
  return /^[0-9a-f]{40,64}$/.test(head) ? head : null;
}

export async function listAuthoredPaths(
  cwd: string,
  range: AuthoredRange,
  git: Git = runGit,
): Promise<Set<string> | null> {
  const { from, to, capturedAt, startHead, endHead } = range;
  if (startHead === '' || endHead === '' || startHead === endHead) return null;

  const run = (args: string[], stdin?: string, signal?: AbortSignal) =>
    git(cwd, ['-c', 'log.showSignature=false', ...args], {
      env: ENV,
      ...(stdin === undefined ? {} : { input: Buffer.from(stdin) }),
      ...(signal ? { signal } : {}),
    });
  const listLines = async (args: string[], stdin?: string, signal?: AbortSignal) =>
    (await run(args, stdin, signal)).stdout
      .toString('utf8')
      .split('\n')
      .filter((line) => line !== '');
  const listPaths = async (args: string[], stdin?: string) =>
    (
      await run(
        [
          '-c',
          'diff.relative=false',
          ...args,
          '--name-only',
          '-z',
          '--no-renames',
          '--no-ext-diff',
        ],
        stdin,
      )
    ).stdout
      .toString('utf8')
      .split('\0');

  const listRefsContaining = async (
    commits: ReadonlySet<string>,
    namespace: 'refs/remotes' | 'refs/heads',
  ) => {
    const roots = (
      await listLines(
        ['rev-list', '--no-walk=unsorted', '--parents', '--stdin'],
        `${[...commits].join('\n')}\n`,
      )
    ).flatMap((line) => {
      const [commit = '', ...parents] = line.split(' ');
      return parents.some((parent) => commits.has(parent)) ? [] : [commit];
    });
    const outputs: Buffer[] = [];
    for (let index = 0; index < roots.length; index += 256)
      outputs.push(
        (
          await run([
            'for-each-ref',
            '--format=%(refname)',
            ...roots.slice(index, index + 256).flatMap((commit) => ['--contains', commit]),
            namespace,
          ])
        ).stdout,
      );
    if (outputs.some((output) => !isUtf8(output)))
      return {
        revisionArgs: [namespace === 'refs/heads' ? '--branches' : '--remotes'],
        refs: [] as string[],
      };
    const refs = outputs.flatMap((output) => output.toString('utf8').split('\n'));
    return { revisionArgs: [] as string[], refs: [...new Set(refs.filter((ref) => ref !== ''))] };
  };

  const walkReflogs = async (revisionArgs: string[], refs: string[]) =>
    (
      await listLines(
        [
          'log',
          '--walk-reflogs',
          ...revisionArgs,
          `--max-age=${capturedAt}`,
          '--format=%H %gD %gs',
          '--ignore-missing',
          '--stdin',
        ],
        `${refs.join('\n')}\n`,
      )
    ).map(parseReflogEntry);

  const listImportedCommits = async (candidates: ReadonlySet<string>) => {
    const remote = await listRefsContaining(candidates, 'refs/remotes');
    if (remote.revisionArgs.length === 0 && remote.refs.length === 0) return new Set<string>();
    const fetchedTips = new Set(
      (await walkReflogs(remote.revisionArgs, remote.refs))
        .filter((entry) => entry.fetched && entry.subject !== 'update by push')
        .map((entry) => entry.commit),
    );
    if (fetchedTips.size === 0) return fetchedTips;
    const fetched = new Set(
      (
        await listLines(
          ['rev-list', `--max-age=${capturedAt}`, '--stdin'],
          `${[...fetchedTips, `^${startHead}`].join('\n')}\n`,
        )
      ).filter((commit) => candidates.has(commit)),
    );
    if (fetched.size === 0) return fetched;
    const local = await listRefsContaining(fetched, 'refs/heads');
    const createdHere = new Set(
      (await walkReflogs(['--exclude=refs/*', '--all', ...local.revisionArgs], local.refs))
        .filter(isLocalReflogCreation)
        .map((entry) => entry.commit),
    );
    return new Set([...fetched].filter((commit) => !createdHere.has(commit)));
  };

  const remerge = await supportsRemergeDiff(cwd, git);
  const listMergeSharedPaths = async (args: string[], stdin?: string) => {
    const merges = await listLines(['rev-list', '--merges', '--parents', ...args], stdin);
    const shared: string[] = [];
    for (const merge of merges) {
      const parents = merge.split(' ').slice(1);
      const [base] = await listLines(['merge-base', '--octopus', ...parents]).catch(
        (): string[] => [],
      );
      if (base === undefined) continue;
      const changed = await Promise.all(parents.map((parent) => listPaths(['diff', base, parent])));
      const counts = new Map<string, number>();
      for (const path of changed.flatMap((paths) => [...new Set(paths)])) {
        if (path === '') continue;
        counts.set(path, (counts.get(path) ?? 0) + 1);
      }
      for (const [path, count] of counts) if (count > 1) shared.push(path);
    }
    return shared;
  };
  const listCommitPaths = async (args: string[], stdin?: string) =>
    remerge
      ? listPaths(['log', ...args, '--format=', '--diff-merges=remerge'], stdin)
      : (
          await Promise.all([
            listPaths(['log', ...args, '--format=', '--cc'], stdin),
            listMergeSharedPaths(args, stdin),
          ])
        ).flat();

  const [recentCommits, ...pathLists] = await Promise.all([
    listLines(['rev-list', `--max-age=${capturedAt}`, `${startHead}..${endHead}`]),
    listPaths(['diff', startHead, from]),
    listPaths(['diff', endHead, to]),
    listCommitPaths([`${endHead}..${startHead}`]),
  ]);

  const unprovenCommits = new Set(recentCommits);
  if (recentCommits.length > 0 && recentCommits.length <= HEAD_MOVES_SCAN_LIMIT) {
    const moves = await listLines(
      [
        'log',
        '--walk-reflogs',
        `--max-count=${HEAD_MOVES_SCAN_LIMIT}`,
        'HEAD',
        `--since=@${capturedAt}`,
        '--format=%H %gD %gs',
      ],
      undefined,
      AbortSignal.timeout(1000),
    ).catch((): string[] => []);
    for (const line of moves) {
      const entry = parseReflogEntry(line);
      if (isLocalReflogCreation(entry)) unprovenCommits.delete(entry.commit);
    }
  }

  const importedCommits =
    unprovenCommits.size === 0
      ? new Set<string>()
      : await listImportedCommits(unprovenCommits).catch(() => new Set<string>());
  const ownCommits = recentCommits.filter((commit) => !importedCommits.has(commit));
  const ownCommitPaths =
    ownCommits.length === 0
      ? []
      : await listCommitPaths(['--no-walk=unsorted', '--stdin'], `${ownCommits.join('\n')}\n`);
  return new Set([...pathLists.flat(), ...ownCommitPaths].filter((path) => path.length > 0));
}
