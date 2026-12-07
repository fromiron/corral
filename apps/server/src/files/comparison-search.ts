import type {
  ComparisonSearch,
  ComparisonSearchMatch,
  ComparisonSearchResult,
} from '@corral/contracts';
import { redactCredentials } from '@corral/core';
import { git } from './git.ts';

export const COMPARISON_SEARCH_LIMITS = {
  files: 200,
  matches: 200,
  readBytes: 8 * 1024 * 1024,
  fileBytes: 512 * 1024,
  preview: 400,
};

const REGULAR = new Set(['100644', '100755']);
const ABSENT = /^0+$/;
const SECRET_NAME =
  /(?:^|\/)(?:\.env(?:\..*)?|\.envrc|\.npmrc|\.pypirc|\.netrc|\.pgpass|\.htpasswd|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?|credentials(?:\.json)?|secrets?\.(?:json|ya?ml|toml)|[^/]*\.(?:pem|key|p12|pfx|jks|keystore|crt|cer|der|gpg|asc|kdbx))$/i;

interface Side {
  side: 'base' | 'head';
  mode: string;
  blob: string;
}

interface Changed {
  path: string;
  sides: Side[];
}

export function isSecretName(path: string) {
  return SECRET_NAME.test(path);
}

function changedFiles(raw: Buffer): Changed[] {
  const fields = raw.toString('utf8').split('\0');
  const files: Changed[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const meta = /^:(\d{6}) (\d{6}) ([0-9a-f]{40,64}) ([0-9a-f]{40,64}) [A-Z]/.exec(
      fields[i] ?? '',
    );
    const path = fields[i + 1];
    if (!meta || !path) continue;
    const sides: Side[] = [];
    if (!ABSENT.test(meta[3] as string))
      sides.push({ side: 'base', mode: meta[1] as string, blob: meta[3] as string });
    if (!ABSENT.test(meta[4] as string))
      sides.push({ side: 'head', mode: meta[2] as string, blob: meta[4] as string });
    files.push({ path, sides });
  }
  return files;
}

async function blobSizes(cwd: string, blobs: string[], signal: AbortSignal) {
  const sizes = new Map<string, number>();
  if (blobs.length === 0) return sizes;
  const out = await git(
    cwd,
    ['cat-file', '--batch-check=%(objectname) %(objecttype) %(objectsize)'],
    {
      input: Buffer.from(`${blobs.join('\n')}\n`),
      signal,
    },
  );
  for (const line of out.stdout.toString('utf8').split('\n')) {
    const [name, type, size] = line.split(' ');
    if (name && type === 'blob' && size) sizes.set(name, Number(size));
  }
  return sizes;
}

const MARK = 0xe000;
const MARKS = /[\uE000-\uE1FF]/g;

function charStart(text: string, index: number) {
  return index > 0 && index < text.length && /[\uDC00-\uDFFF]/.test(text.charAt(index))
    ? index - 1
    : index;
}

function locate(
  line: string,
  redacted: string,
  hits: readonly { index: number; length: number }[],
) {
  const none = hits.map(() => null);
  if (line.search(MARKS) >= 0) return none;
  let marked = '';
  let at = 0;
  for (const [n, hit] of hits.entries()) {
    marked += `${line.slice(at, hit.index)}${String.fromCharCode(MARK + 2 * n)}${line.slice(hit.index, hit.index + hit.length)}${String.fromCharCode(MARK + 2 * n + 1)}`;
    at = hit.index + hit.length;
  }
  const masked = redactCredentials(`${marked}${line.slice(at)}`);
  const starts = new Map<number, number>();
  const ends = new Map<number, number>();
  let plain = 0;
  for (let i = 0; i < masked.length; i++) {
    const mark = masked.charCodeAt(i) - MARK;
    if (mark >= 0 && mark < 2 * hits.length) (mark % 2 ? ends : starts).set(mark >> 1, plain);
    else plain++;
  }
  if (masked.replace(MARKS, '') !== redacted) return none;
  return hits.map((hit, n) => {
    const start = starts.get(n);
    return start !== undefined &&
      ends.get(n) === start + hit.length &&
      redacted.slice(start, start + hit.length) === line.slice(hit.index, hit.index + hit.length)
      ? start
      : null;
  });
}

function isText(bytes: Buffer): string | null {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

export async function searchComparison(
  cwd: string,
  input: ComparisonSearch,
  signal: AbortSignal,
): Promise<ComparisonSearchResult> {
  const limits = COMPARISON_SEARCH_LIMITS;
  const listed = changedFiles(
    (
      await git(cwd, ['diff-tree', '-r', '-z', '--no-renames', '--raw', input.from, input.to], {
        signal,
      })
    ).stdout,
  );
  const result: ComparisonSearchResult = {
    from: input.from,
    to: input.to,
    query: input.query,
    caseSensitive: input.caseSensitive,
    matches: [],
    searchedFiles: 0,
    totalFiles: listed.length,
    skippedFiles: 0,
    truncated: listed.length > limits.files,
  };
  const files = listed.slice(0, limits.files);
  const sizes = await blobSizes(
    cwd,
    files.flatMap((file) =>
      isSecretName(file.path)
        ? []
        : file.sides.filter((side) => REGULAR.has(side.mode)).map((side) => side.blob),
    ),
    signal,
  );
  const matcher = new RegExp(
    input.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
    input.caseSensitive ? 'gu' : 'giu',
  );
  let remaining = limits.readBytes;
  let searched = false;
  let skipped = false;
  const tally = () => {
    if (searched) result.searchedFiles++;
    if (skipped) result.skippedFiles++;
    searched = false;
    skipped = false;
  };
  scan: for (const file of files) {
    if (signal.aborted) throw signal.reason;
    for (const side of file.sides) {
      const size = sizes.get(side.blob);
      if (
        isSecretName(file.path) ||
        !REGULAR.has(side.mode) ||
        size === undefined ||
        size > limits.fileBytes
      ) {
        skipped = true;
        continue;
      }
      if (size > remaining) {
        result.truncated = true;
        break scan;
      }
      remaining -= size;
      const bytes = (
        await git(cwd, ['cat-file', 'blob', side.blob], {
          signal,
          maxBuffer: limits.fileBytes + 1,
        })
      ).stdout;
      const text = isText(bytes);
      if (text === null) {
        skipped = true;
        continue;
      }
      searched = true;
      for (const [index, line] of text.split(/\r\n|\r|\n/).entries()) {
        const found: RegExpExecArray[] = [];
        for (const match of line.matchAll(matcher)) {
          found.push(match);
          if (result.matches.length + found.length > limits.matches) break;
        }
        if (!found.length) continue;
        const redacted = redactCredentials(line);
        const located = locate(
          line,
          redacted,
          found.map((match) => ({ index: match.index, length: match[0].length })),
        );
        const from = charStart(
          redacted,
          Math.max(0, (located.find((at) => at !== null) ?? 0) - 120),
        );
        const to = charStart(redacted, Math.min(redacted.length, from + limits.preview));
        const preview = redacted.slice(from, to);
        for (const [position, match] of found.entries()) {
          if (result.matches.length === limits.matches) {
            result.truncated = true;
            break scan;
          }
          const at = located[position] ?? null;
          const length = match[0].length;
          const hit: ComparisonSearchMatch = {
            path: file.path,
            side: side.side,
            line: index + 1,
            column: match.index + 1,
            length,
            preview,
            highlight:
              at !== null && at >= from && at + length <= to ? { start: at - from, length } : null,
          };
          result.matches.push(hit);
        }
      }
    }
    tally();
  }
  tally();
  return result;
}
