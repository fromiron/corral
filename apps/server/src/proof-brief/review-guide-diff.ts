import type { git } from '../files/git.ts';
import { proofLabel } from './extra-block.ts';
import { proofGitEnvironment, treeText } from './tree-file.ts';

export const REVIEW_DIFF_OPTIONS = [
  'diff',
  '--no-ext-diff',
  '--no-textconv',
  '--no-renames',
  '--ignore-submodules=none',
  '--no-relative',
  '--no-color',
];

const MAX_PATCH_CHARS = 24_000;
const MAX_PATCH_FILES = 24;

function diffSide(text: string | null) {
  if (text === null) return null;
  const raw = text.split('\n');
  const safe = proofLabel(text, { preserveLines: true }).split('\n');
  return raw.length === safe.length ? { raw, safe } : null;
}
export function redactedHunks(
  hunks: readonly string[],
  beforeText: string | null,
  afterText: string | null,
) {
  const before = diffSide(beforeText);
  const after = diffSide(afterText);
  const result: string[] = [];
  for (const hunk of hunks) {
    const [header = '', ...rows] = hunk.replace(/\n$/, '').split('\n');
    const range = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(header);
    if (!range) return null;
    result.push(range[0]);
    let oldLine = Number(range[1]) - 1;
    let newLine = Number(range[2]) - 1;
    for (const row of rows) {
      const mark = row[0];
      if (mark === '\\') continue;
      if (mark !== '-' && mark !== '+' && mark !== ' ') return null;
      const raw = row.slice(1);
      let oldText: string | undefined;
      let newText: string | undefined;
      if (mark !== '+') {
        if (!before || before.raw[oldLine] !== raw) return null;
        oldText = before.safe[oldLine++];
      }
      if (mark !== '-') {
        if (!after || after.raw[newLine] !== raw) return null;
        newText = after.safe[newLine++];
      }
      const text =
        oldText !== undefined && newText !== undefined && oldText !== newText
          ? '[credential redacted]'
          : (oldText ?? newText);
      if (text === undefined) return null;
      result.push(mark + text);
    }
  }
  return result.join('\n');
}

export async function reviewGuidePatch(
  {
    directory,
    baseTree,
    headTree,
    paths,
  }: {
    directory: string;
    baseTree: string;
    headTree: string;
    paths: readonly string[];
  },
  runGit: typeof git,
  signal: AbortSignal,
) {
  const readGit: typeof git = (cwd, args, options) => runGit(cwd, args, { ...options, signal });
  const sections: string[] = [];
  let remaining = MAX_PATCH_CHARS;
  for (const path of paths.slice(0, MAX_PATCH_FILES)) {
    signal.throwIfAborted();
    const raw = await readGit(
      directory,
      [
        '-c',
        'diff.suppressBlankEmpty=false',
        ...REVIEW_DIFF_OPTIONS,
        '--unified=3',
        '--no-indent-heuristic',
        '--diff-algorithm=myers',
        baseTree,
        headTree,
        '--',
        `:(literal)${path}`,
      ],
      { env: proofGitEnvironment, maxBuffer: 256 * 1024 },
    ).then(
      ({ stdout }) => stdout.toString('utf8'),
      () => '',
    );
    signal.throwIfAborted();
    const [, ...hunks] = raw.split(/(?=^@@ )/m);
    let body = null;
    if (hunks.length) {
      const [before, after] = await Promise.all([
        treeText(directory, baseTree, path, readGit),
        treeText(directory, headTree, path, readGit),
      ]);
      signal.throwIfAborted();
      body = redactedHunks(hunks, before, after);
    }
    const section = body
      ? `diff --git ${JSON.stringify(`a/${path}`)} ${JSON.stringify(`b/${path}`)}\n${body}`
      : `[Patch omitted for ${JSON.stringify(path)}: unable to verify a text excerpt]`;
    sections.push(section);
    remaining -= section.length + 1;
    if (remaining <= 0) break;
  }
  const patch = sections.join('\n');
  const excerpt =
    patch.length > MAX_PATCH_CHARS
      ? `${patch.slice(0, MAX_PATCH_CHARS)}\n[Excerpt truncated]`
      : patch;
  const omitted = paths.length - sections.length;
  return omitted ? `${excerpt}\n[Patch omitted for ${omitted} more changed files]` : excerpt;
}
