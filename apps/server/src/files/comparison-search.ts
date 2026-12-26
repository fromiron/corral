import type {
  ComparisonSearch,
  ComparisonSearchMatch,
  ComparisonSearchResult,
} from '@corral/contracts';
import { isSecretName, redactCredentialsMap } from '@corral/core';
import { blobSizes, git, readBlobBatch } from './git.ts';

export const COMPARISON_SEARCH_LIMITS = {
  files: 200,
  matches: 200,
  readBytes: 8 * 1024 * 1024,
  fileBytes: 512 * 1024,
  preview: 400,
};

const REGULAR = new Set(['100644', '100755']);
const ABSENT = /^0+$/;

export { isSecretName };

interface Side {
  side: 'base' | 'head';
  mode: string;
  blob: string;
}

interface Changed {
  path: string;
  sides: Side[];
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

async function readSides(cwd: string, files: Changed[], signal: AbortSignal) {
  const eligible = files.flatMap((file) =>
    isSecretName(file.path) ? [] : file.sides.filter((side) => REGULAR.has(side.mode)),
  );
  const sizes = await blobSizes(cwd, [...new Set(eligible.map((side) => side.blob))], { signal });
  const requested = new Map<string, number>();
  const included: Side[] = [];
  let remaining = COMPARISON_SEARCH_LIMITS.readBytes;
  let stop: Side | undefined;
  for (const side of eligible) {
    const size = sizes.get(side.blob);
    if (size === undefined || size > COMPARISON_SEARCH_LIMITS.fileBytes) continue;
    if (size > remaining) {
      stop = side;
      break;
    }
    remaining -= size;
    requested.set(side.blob, size);
    included.push(side);
  }
  const blobs = await readBlobBatch(cwd, requested, { signal });
  const bodies = new Map(included.map((side) => [side, blobs.get(side.blob)]));
  return { bodies, stop };
}

function charStart(text: string, index: number) {
  return index > 0 && index < text.length && /[\uDC00-\uDFFF]/.test(text.charAt(index))
    ? index - 1
    : index;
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
  const { bodies, stop } = await readSides(cwd, files, signal);
  const matcher = new RegExp(
    input.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
    input.caseSensitive ? 'gu' : 'giu',
  );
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
      if (side === stop) {
        result.truncated = true;
        break scan;
      }
      const bytes = bodies.get(side);
      if (!bytes) {
        skipped = true;
        continue;
      }
      const text = isText(bytes);
      if (text === null) {
        skipped = true;
        continue;
      }
      searched = true;
      if (!matcher.test(text)) continue;
      matcher.lastIndex = 0;
      for (const [index, line] of text.split(/\r\n|\r|\n/).entries()) {
        const found: RegExpExecArray[] = [];
        for (const match of line.matchAll(matcher)) {
          found.push(match);
          if (result.matches.length + found.length > limits.matches) break;
        }
        if (!found.length) continue;
        const { text: redacted, mapSpan } = redactCredentialsMap(line);
        const located = found.map((match) => mapSpan(match.index, match[0].length));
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
