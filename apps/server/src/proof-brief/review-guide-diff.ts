import { isSecretName } from '@corral/core';
import { git, readBlobBatch } from '../files/git.ts';
import { decodeText, MAX_TEXT, safeRelative } from '../files/service.ts';
import { proofLabel } from './extra-block.ts';
import { proofGitEnvironment } from './tree-file.ts';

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

type ChangedLines = {
  base: Map<number, string>;
  head: Map<number, string>;
  ranges: { base: number; head: number; removed: number; added: number }[];
};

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
  changed?: ChangedLines,
) {
  const before = diffSide(beforeText);
  const after = diffSide(afterText);
  const result: string[] = [];
  for (const hunk of hunks) {
    const [header = '', ...rows] = hunk.replace(/\n$/, '').split('\n');
    const range = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(header);
    if (!range) return null;
    result.push(range[0]);
    let oldLine = Number(range[1]) - 1;
    let newLine = Number(range[3]) - 1;
    changed?.ranges.push({
      base: oldLine + 1,
      head: newLine + 1,
      removed: Number(range[2] ?? 1),
      added: Number(range[4] ?? 1),
    });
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
      if (mark === '-') changed?.base.set(oldLine, text);
      if (mark === '+') changed?.head.set(newLine, text);
      result.push(mark + text);
    }
  }
  return result.join('\n');
}

async function verifiedHunks(
  directory: string,
  baseTree: string,
  headTree: string,
  path: string,
  readGit: typeof git,
  changed?: ChangedLines,
) {
  try {
    if (safeRelative(path) !== path) return null;
  } catch {
    return null;
  }
  const raw = await readGit(
    directory,
    [
      '-c',
      'diff.suppressBlankEmpty=false',
      ...REVIEW_DIFF_OPTIONS,
      '--patch-with-raw',
      '--no-abbrev',
      '-z',
      changed ? '--unified=0' : '--unified=3',
      '--inter-hunk-context=0',
      '--no-indent-heuristic',
      '--diff-algorithm=myers',
      baseTree,
      headTree,
      '--',
      `:(literal)${path}`,
    ],
    { env: proofGitEnvironment, maxBuffer: 256 * 1024 + Buffer.byteLength(path) + 160 },
  ).then(
    ({ stdout }) => stdout.toString('utf8'),
    () => '',
  );
  const [header, name, separator, patch, extra] = raw.split('\0', 5);
  if (
    name !== path ||
    separator !== '' ||
    !patch ||
    extra !== undefined ||
    Buffer.byteLength(patch) > 256 * 1024
  )
    return null;
  const entry =
    /^:(?:100644|100755|000000) (?:100644|100755|000000) ([a-f0-9]{40}|[a-f0-9]{64}) ([a-f0-9]{40}|[a-f0-9]{64}) [AMD]$/.exec(
      header ?? '',
    );
  if (!entry) return null;
  const [, ...hunks] = patch.split(/(?=^@@ )/m);
  if (!hunks.length) return null;
  const ids = entry.slice(1).filter((id) => !/^0+$/.test(id));
  const options = { env: proofGitEnvironment };
  const requested = new Map(ids.map((id) => [id, { maxBytes: MAX_TEXT }]));
  const bodies = await readBlobBatch(directory, requested, options, readGit).catch(() => null);
  if (!bodies) return null;
  const side = (id: string | undefined) => {
    const body = id && bodies.get(id);
    return body ? decodeText(body, true) : null;
  };
  return redactedHunks(hunks, side(entry[1]), side(entry[2]), changed);
}

export async function verifiedDiff(
  directory: string,
  baseTree: string,
  headTree: string,
  path: string,
  runGit = git,
  purpose: 'brief' | 'guide' = 'brief',
): Promise<ChangedLines | null> {
  if (baseTree === headTree || (purpose === 'brief' && isSecretName(path))) return null;
  const changed: ChangedLines = { base: new Map(), head: new Map(), ranges: [] };
  return (await verifiedHunks(directory, baseTree, headTree, path, runGit, changed))
    ? changed
    : null;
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
    const body = await verifiedHunks(directory, baseTree, headTree, path, readGit);
    signal.throwIfAborted();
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
