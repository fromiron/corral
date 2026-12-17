import { isUtf8 } from 'node:buffer';
import type { PullRequestDiff, PullRequestDiffQuery } from '@corral/contracts';
import { z } from 'zod';
import { git } from '../files/git.ts';
import { WorkspaceError } from '../files/service.ts';
import { GhOutputLimit, type GhRunner } from './gh.ts';
import { PrReadError } from './review-sessions.ts';

const FILES = 100;
const HUNKS = 100;
const BYTES = 1024 * 1024;
const count = z.int().nonnegative();
const remoteFile = z.object({
  filename: z.string().min(1),
  previous_filename: z.string().optional(),
  status: z.string(),
  additions: count,
  deletions: count,
  patch: z.string().nullish(),
});
type RawFile = z.infer<typeof remoteFile> & { binary?: boolean };
type Local = { root: string; baseTree: string; headTree: string };
type Clean = (value: string) => string;
export function limited(text: string, bytes: number) {
  const buffer = Buffer.from(text);
  if (buffer.length <= bytes) return { text, truncated: false };
  let end = bytes;
  while (end > 0 && (buffer[end]! & 0xc0) === 0x80) end--;
  return { text: buffer.subarray(0, end).toString(), truncated: true };
}
function boundedPatch(raw: string, clean: Clean) {
  const patch = clean(raw);
  let hunks = 0;
  for (const match of patch.matchAll(/^@@ /gm)) {
    if (++hunks > HUNKS) return { ...limited(patch.slice(0, match.index), BYTES), truncated: true };
  }
  return limited(patch, BYTES);
}
async function localFiles(local: Local) {
  const args = [
    'diff',
    '--no-ext-diff',
    '--no-textconv',
    '--no-renames',
    '-z',
    local.baseTree,
    local.headTree,
    '--',
  ];
  const output = async (format: string) =>
    (await git(local.root, [args[0]!, format, ...args.slice(1)], { maxBuffer: 4 * BYTES })).stdout
      .toString()
      .split('\0');
  const [stats, names] = await Promise.all([output('--numstat'), output('--name-status')]);
  const files: RawFile[] = [];
  for (const line of stats) {
    if (!line) continue;
    const [added, removed, ...path] = line.split('\t');
    const filename = path.join('\t');
    const index = files.length * 2;
    if (names[index + 1] !== filename) throw new Error('Invalid diff');
    files.push({
      filename,
      status: names[index] === 'A' ? 'added' : names[index] === 'D' ? 'removed' : 'modified',
      binary: added === '-',
      additions: Number(added) || 0,
      deletions: Number(removed) || 0,
    });
  }
  return files;
}
async function localBlob(local: Local, tree: string, path: string, clean: Clean) {
  const result = await git(local.root, ['cat-file', 'blob', tree + ':' + path], {
    maxBuffer: BYTES + 1,
    allowTruncatedStdout: true,
  });
  if (result.truncated || result.stdout.length > BYTES) return { text: null, reason: 'blob_limit' };
  return blobText(result.stdout, clean);
}
function blobText(buffer: Buffer, clean: Clean) {
  if (buffer.length > BYTES) return { text: null, reason: 'blob_limit' };
  if (buffer.includes(0) || !isUtf8(buffer)) return { text: null, reason: 'binary' };
  const text = clean(buffer.toString());
  return Buffer.byteLength(text) > BYTES
    ? { text: null, reason: 'blob_limit' }
    : { text, reason: null };
}
async function remoteBlob(
  gh: GhRunner,
  repository: string,
  commit: string,
  path: string,
  clean: Clean,
) {
  if (path.split('/').some((part) => !part || part === '.' || part === '..'))
    return { text: null, reason: 'missing_blob' };
  const result = await gh([
    'api',
    'repos/' +
      repository +
      '/contents/' +
      path.split('/').map(encodeURIComponent).join('/') +
      '?ref=' +
      commit,
  ]);
  const blob = z
    .object({ type: z.literal('file'), size: count, encoding: z.string(), content: z.string() })
    .safeParse(JSON.parse(result.stdout));
  if (!blob.success) return { text: null, reason: 'missing_blob' };
  if (blob.data.size > BYTES) return { text: null, reason: 'blob_limit' };
  const bytes = Buffer.from(blob.data.content, 'base64');
  if (blob.data.encoding !== 'base64' || bytes.length !== blob.data.size)
    return { text: null, reason: 'missing_blob' };
  return blobText(bytes, clean);
}
async function remoteFiles(gh: GhRunner, input: PullRequestDiffQuery, page: number) {
  const result = await gh([
    'api',
    `repos/${input.expectedRepository}/pulls/${input.number}/files?per_page=${FILES}&page=${page}`,
  ]);
  return z.array(remoteFile).parse(JSON.parse(result.stdout));
}
export async function readDiff(
  gh: GhRunner,
  input: PullRequestDiffQuery,
  clean: Clean,
  local: Local | null,
  changedFiles: number,
  mergeBase: string | null,
) {
  const page = Number(input.cursor ?? 1);
  const start = (page - 1) * FILES;
  const all: RawFile[] = local ? await localFiles(local) : await remoteFiles(gh, input, page);
  const slice = local ? all.slice(start, start + FILES) : all.slice(0, FILES);
  const total = local ? all.length : Math.max(changedFiles, start + all.length);
  const more = start + slice.length < total;
  const nextCursor =
    more && slice.length === FILES && (local || page < 30) ? String(page + 1) : null;
  const files: PullRequestDiff['files'] = slice.map((row) => {
    const reason = row.binary ? 'binary' : !local && !row.patch ? 'missing_patch' : null;
    return {
      path: clean(row.filename),
      previousPath: row.previous_filename ? clean(row.previous_filename) : null,
      status: clean(row.status),
      additions: row.additions,
      deletions: row.deletions,
      binary: !!row.binary,
      incomplete: !!reason,
      reason,
    };
  });
  let file: PullRequestDiff['file'] = null;
  if (input.file !== undefined) {
    const index = files.findIndex((row) => row.path === input.file);
    const raw = slice[index];
    const summary = files[index];
    if (!raw || !summary || files.filter((row) => row.path === input.file).length !== 1)
      throw new WorkspaceError('REVISION_CONFLICT', 'The selected file is no longer on this page');
    const patch = raw.patch ? boundedPatch(raw.patch, clean) : null;
    const blob = async (before: boolean) => {
      if ((before && raw.status === 'added') || (!before && raw.status === 'removed'))
        return { text: null, reason: null };
      const path = before ? (raw.previous_filename ?? raw.filename) : raw.filename;
      if (local) return localBlob(local, before ? local.baseTree : local.headTree, path, clean);
      const sha = before ? mergeBase : input.expectedHeadSha;
      if (!sha) return { text: null, reason: 'missing_blob' };
      try {
        return await remoteBlob(gh, input.expectedRepository, sha, path, clean);
      } catch (error) {
        if (
          error instanceof GhOutputLimit ||
          (error instanceof PrReadError && error.kind !== 'read_failed')
        )
          throw error;
        return { text: null, reason: 'missing_blob' };
      }
    };
    const [before, after] = await Promise.all([blob(true), blob(false)]);
    const binary = summary.binary || before.reason === 'binary' || after.reason === 'binary';
    const reason = binary
      ? 'binary'
      : patch?.truncated
        ? 'patch_limit'
        : (before.reason ?? after.reason ?? summary.reason);
    file = {
      ...summary,
      binary,
      before: before.text,
      after: after.text,
      patch: patch?.text ?? null,
      incomplete: !!reason,
      reason,
    };
  }
  const reason =
    file?.reason ??
    (more
      ? nextCursor
        ? 'more_files'
        : 'missing_files'
      : (files.find((row) => row.incomplete)?.reason ?? null));
  return {
    files,
    file,
    source: local ? ('local_copy' as const) : ('gh_diff' as const),
    nextCursor,
    truncated: !!reason,
    reason,
  };
}
