import {
  type CodeEngine,
  type CodeFile,
  combineScans,
  incompleteScan,
  scanVerdict,
} from '@corral/code-intelligence';
import { type CodeScan, ResourcePath, TreeHash } from '@corral/contracts';
import { isSecretName } from '@corral/core';
import { git } from '../files/git.ts';
import { treeEnv } from '../files/integration-files.ts';

export type ScanTarget = {
  sessionId: string;
  runId: string;
  bindingId: string;
  generation: number;
  baseTree: string;
  headTree: string;
};
type Blob = { path: string; oid: string; size: number };
const tidy =
  /\.(?:[cm]?js|jsx|[cm]?ts|tsx|py|pyi|py3|bzl|bazel|go|rs|java|kt|kts|ktm|cs|rb|rbw|gemspec|php|swift|c|h|cpp|cc|cxx|hpp|hxx|hh|c\+\+|cu|ino|sh|bash|zsh|bats|cgi|command|env|fcgi|ksh|tmux|tool|lua)$/i;

export function structuralPath(path: string) {
  return (
    !isSecretName(path) &&
    !path.startsWith('skills/') &&
    !path.includes(':') &&
    !path
      .split('/')
      .some((part) => /^(?:\.env.*|\.git|\.corral(?:-state)?|node_modules)$/i.test(part))
  );
}

export async function scanTrees(
  engine: Pick<CodeEngine, 'query'>,
  root: string,
  target: ScanTarget,
  current: () => void,
  signal: AbortSignal,
) {
  const options = { env: treeEnv, signal };
  const decode = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const scan = async (tree: string): Promise<CodeScan> => {
    current();
    const list = await git(root, ['ls-tree', '-rlz', TreeHash.parse(tree)], {
      ...options,
      maxBuffer: 16 << 20,
    });
    const parts: CodeScan[] = [];
    const blobs: Blob[] = [];
    let bytes = 0,
      count = 0,
      errors = 0,
      unsupported = 0,
      total = 0;
    const flush = async () => {
      if (!blobs.length) return;
      current();
      const input = Buffer.from(blobs.map((b) => b.oid + '\n').join(''));
      const { stdout } = await git(root, ['cat-file', '--batch'], {
        ...options,
        input,
        maxBuffer: bytes + 65536,
      });
      const files: CodeFile[] = [];
      let cursor = 0;
      for (const blob of blobs) {
        const end = stdout.indexOf(10, cursor);
        if (
          end < cursor ||
          stdout.toString('ascii', cursor, end) !== blob.oid + ' blob ' + blob.size ||
          stdout[end + 1 + blob.size] !== 10
        )
          throw Error('invalid Git object');
        const text = stdout.subarray(end + 1, end + 1 + blob.size);
        cursor = end + 2 + blob.size;
        try {
          if (text.includes(0)) throw Error();
          files.push({ path: blob.path, text: decode.decode(text) });
        } catch {
          errors++;
        }
      }
      if (cursor !== stdout.length) throw Error('unexpected Git object');
      if (files.length) {
        const reply = await engine.query(
          { workspace: target.bindingId, generation: target.generation, root, revision: tree },
          { op: 'scan', files },
          current,
          signal,
        );
        const part = scanVerdict(reply, files);
        count += part.findings.length;
        parts.push(part);
      }
      blobs.length = 0;
      bytes = 0;
    };
    let scanned = 0;
    for (const row of decode.decode(list.stdout).split('\0')) {
      if (!row) continue;
      const tab = row.indexOf('\t');
      const path = row.slice(tab + 1);
      if (!tidy.test(path) || !structuralPath(path)) {
        unsupported++;
        continue;
      }
      const match = /^100(?:644|755) blob ([a-f0-9]{40}|[a-f0-9]{64})\s+(\d+)$/.exec(
        row.slice(0, tab),
      );
      if (!match) {
        unsupported++;
        continue;
      }
      const size = Number(match[2]);
      if (!ResourcePath.safeParse(path).success || size > 1048576) {
        errors++;
        continue;
      }
      scanned++;
      total += size;
      if (scanned > 8192 || total > 64 * 1048576 || count > 512) {
        errors++;
        break;
      }
      if (blobs.length === 128 || bytes + size > 2 * 1048576) await flush();
      blobs.push({ oid: match[1]!, size, path });
      bytes += size;
    }
    await flush();
    const result = combineScans(parts, errors);
    result.unsupported += unsupported;
    return result;
  };
  const side = (tree: string) =>
    scan(tree).catch(() => {
      current();
      return incompleteScan();
    });
  const base = await side(target.baseTree);
  const head = await side(target.headTree);
  return base.files + head.files + base.errors + head.errors ? { base, head } : null;
}
