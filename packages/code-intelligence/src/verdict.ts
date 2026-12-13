import { createHash } from 'node:crypto';
import { type CodeFinding, CodeResponse, type CodeRule, type CodeScan } from '@corral/contracts';
import type { CodeFile } from './index.ts';

export function incompleteScan(errors = 1): CodeScan {
  return { verdict: 'inconclusive', files: 0, errors, unsupported: 0, rules: [], findings: [] };
}

function severity(findings: CodeFinding[]): CodeScan['verdict'] {
  if (findings.some((f) => f.severity === 'error')) return 'fail';
  if (findings.some((f) => f.severity === 'warning')) return 'warning';
  return findings.length ? 'info' : 'pass';
}

function report(
  files: number,
  unsupported: number,
  errors: number,
  active: Iterable<CodeRule>,
  findings: CodeFinding[],
): CodeScan {
  const rules = [...new Set(active)].sort().map((ruleId) => {
    const hits = findings.filter((f) => f.ruleId === ruleId);
    return {
      ruleId,
      verdict: errors ? ('inconclusive' as const) : severity(hits),
      count: hits.length,
    };
  });
  return {
    files,
    unsupported,
    errors,
    rules,
    findings,
    verdict: errors || (!files && unsupported > 0) ? 'inconclusive' : severity(findings),
  };
}

export function scanVerdict(raw: CodeResponse, files: readonly CodeFile[]): CodeScan {
  const checked = CodeResponse.safeParse(raw);
  if (!checked.success) return incompleteScan();
  const { items, rules, summary, truncated, unsupported } = checked.data;
  const sources = new Map(files.map((f) => [f.path, Buffer.from(f.text)]));
  const missed = new Set([...unsupported, ...summary.errors]);
  if (
    sources.size !== files.length ||
    summary.matches !== items.length ||
    missed.size !== unsupported.length + summary.errors.length ||
    [...missed].some((path) => !sources.has(path)) ||
    summary.files + missed.size !== files.length ||
    (summary.files > 0 && !rules.length)
  )
    return incompleteScan();
  const findings: CodeFinding[] = [];
  for (const item of items) {
    const source = sources.get(item.file);
    if (!source || missed.has(item.file) || !('ruleId' in item) || !rules.includes(item.ruleId))
      return incompleteScan();
    const [from, to] = item.range.byteOffset;
    if (to <= from || to > source.length) return incompleteScan();
    const fingerprint = createHash('sha256')
      .update(JSON.stringify([item.file, item.ruleId]))
      .update(source.subarray(from, to))
      .digest('hex');
    findings.push({
      file: item.file,
      ruleId: item.ruleId,
      severity: item.severity,
      line: item.range.start.line + 1,
      column: item.range.start.column + 1,
      fingerprint,
    });
  }
  return report(
    summary.files,
    unsupported.length,
    summary.errors.length + Number(truncated),
    rules,
    findings,
  );
}

export function combineScans(parts: CodeScan[], errors = 0): CodeScan {
  const files = parts.reduce((n, p) => n + p.files, 0);
  const unsupported = parts.reduce((n, p) => n + p.unsupported, 0);
  const findings = parts.flatMap((p) => p.findings);
  const missing = parts.reduce(
    (n, p) => n + Math.max(p.errors, Number(p.verdict === 'inconclusive')),
    errors,
  );
  return report(
    files,
    unsupported,
    missing + Number(findings.length > 512),
    parts.flatMap((p) => p.rules.map((r) => r.ruleId)),
    findings.slice(0, 512),
  );
}

export function cliVerdict(
  exitCode: number | null,
  output: string,
  files: readonly CodeFile[],
  rules: readonly CodeRule[],
): CodeScan {
  if (exitCode !== 0 || Buffer.byteLength(output) > 2 * 1024 * 1024) return incompleteScan();
  try {
    const rows = output
      .trimEnd()
      .split('\n')
      .map((line) => JSON.parse(line));
    const { files: scanned, matches, errors } = rows.pop().summary;
    if (!Array.isArray(errors)) return incompleteScan();
    if (errors.length) return incompleteScan(errors.length);
    return scanVerdict(
      {
        id: 1,
        rules: [...rules],
        items: rows,
        unsupported: [],
        truncated: false,
        summary: { files: scanned, matches, errors: [] },
      },
      files,
    );
  } catch {
    return incompleteScan();
  }
}
