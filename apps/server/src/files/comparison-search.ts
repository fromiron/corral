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
        for (const match of line.matchAll(matcher)) {
          if (result.matches.length === limits.matches) {
            result.truncated = true;
            break scan;
          }
          const start = Math.max(0, match.index - 120);
          const hit: ComparisonSearchMatch = {
            path: file.path,
            side: side.side,
            line: index + 1,
            column: match.index + 1,
            length: match[0].length,
            preview: redactCredentials(line.slice(start, start + limits.preview)).slice(
              0,
              limits.preview,
            ),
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
