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
const MAX_PATCH_BYTES = 256 * 1024;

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

function validPath(path: string) {
  try {
    return safeRelative(path) === path;
  } catch {
    return false;
  }
}

async function verifiedHunks(
  directory: string,
  baseTree: string,
  headTree: string,
  paths: readonly string[],
  readGit: typeof git,
  context: 0 | 3,
  cached?: ReadonlyMap<string, Buffer>,
) {
  const raw = await readGit(
    directory,
    [
      '-c',
      'diff.suppressBlankEmpty=false',
      ...REVIEW_DIFF_OPTIONS,
      '--patch-with-raw',
      '--no-abbrev',
      ...(paths.length > 1 ? ['--full-index'] : []),
      '-z',
      `--unified=${context}`,
      '--inter-hunk-context=0',
      '--no-indent-heuristic',
      '--diff-algorithm=myers',
      baseTree,
      headTree,
      '--',
      ...paths.map((path) => `:(literal)${path}`),
    ],
    {
      env: proofGitEnvironment,
      maxBuffer: paths.reduce(
        (size, path) => size + MAX_PATCH_BYTES + Buffer.byteLength(path) + 160,
        0,
      ),
    },
  ).then(
    ({ stdout }) => stdout.toString('utf8'),
    () => '',
  );
  const count = paths.length;
  const parts = raw.split('\0', 2 * count + 3);
  if (parts.length !== 2 * count + 2 || parts[2 * count] !== '') return null;
  const body = parts[2 * count + 1];
  if (!body) return null;
  const patches = count === 1 ? [body] : body.split(/(?=^diff --git )/m);
  if (patches.length !== count) return null;
  const expected = new Set(paths);
  const requested = new Map<string, { maxBytes: number }>();
  const files = [];
  for (const [index, patch] of patches.entries()) {
    const path = parts[2 * index + 1];
    if (!path || !expected.delete(path)) return null;
    const entry =
      /^:(?:100644|100755|000000) (?:100644|100755|000000) ([a-f0-9]{40}|[a-f0-9]{64}) ([a-f0-9]{40}|[a-f0-9]{64}) [AMD]$/.exec(
        parts[2 * index] ?? '',
      );
    if (!entry) continue;
    if (Buffer.byteLength(patch) > MAX_PATCH_BYTES) return null;
    const [header, ...hunks] = patch.split(/(?=^@@ )/m);
    if (!hunks.length) continue;
    const [, before, after] = entry;
    if (!before || !after) return null;
    if (count > 1) {
      const pair = /^index ([a-f0-9]+)\.\.([a-f0-9]+)(?: [0-7]{6})?$/m.exec(header ?? '');
      if (pair?.[1] !== before || pair[2] !== after) return null;
    }
    for (const id of [before, after]) {
      if (!/^0+$/.test(id) && !cached?.has(id)) requested.set(id, { maxBytes: MAX_TEXT });
    }
    files.push({ path, before, after, hunks });
  }
  const bodies = await readBlobBatch(
    directory,
    requested,
    { env: proofGitEnvironment },
    readGit,
  ).catch(() => null);
  if (!bodies) return null;
  const side = (id: string) => {
    const body = bodies.get(id) ?? cached?.get(id);
    return body && body.length <= MAX_TEXT ? decodeText(body, true) : null;
  };
  const result = new Map<string, { body: string; changed: ChangedLines }>();
  for (const { path, before, after, hunks } of files) {
    const changed: ChangedLines = { base: new Map(), head: new Map(), ranges: [] };
    const body = redactedHunks(
      hunks,
      side(before),
      side(after),
      context === 0 ? changed : undefined,
    );
    if (body) result.set(path, { body, changed });
  }
  return result;
}

export async function verifiedDiff(
  directory: string,
  baseTree: string,
  headTree: string,
  path: string,
  runGit = git,
  purpose: 'brief' | 'guide' = 'brief',
  cached?: ReadonlyMap<string, Buffer>,
): Promise<ChangedLines | null> {
  if (baseTree === headTree || (purpose === 'brief' && isSecretName(path)) || !validPath(path))
    return null;
  const checked = await verifiedHunks(directory, baseTree, headTree, [path], runGit, 0, cached);
  return checked?.get(path)?.changed ?? null;
}

export async function briefDiffs(
  directory: string,
  baseTree: string,
  headTree: string,
  paths: readonly string[],
  runGit: typeof git,
  cached?: ReadonlyMap<string, Buffer>,
) {
  const result = new Map<string, ChangedLines>();
  if (baseTree === headTree) return result;
  const files = paths.filter((path) => !isSecretName(path) && validPath(path));
  if (!files.length) return result;
  const checked = await verifiedHunks(directory, baseTree, headTree, files, runGit, 0, cached);
  if (checked) {
    for (const [path, data] of checked) result.set(path, data.changed);
  } else if (files.length > 1) {
    await Promise.all(
      files.map(async (path) => {
        const diff = await verifiedDiff(
          directory,
          baseTree,
          headTree,
          path,
          runGit,
          'brief',
          cached,
        );
        if (diff) result.set(path, diff);
      }),
    );
  }
  return result;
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
    const body = validPath(path)
      ? (await verifiedHunks(directory, baseTree, headTree, [path], readGit, 3))?.get(path)?.body
      : null;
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
