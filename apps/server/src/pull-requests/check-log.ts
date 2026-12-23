import { CI_LOG_LINES, type PullRequestCheckLog } from '@corral/contracts';
import type { RollupCheck } from './checks.ts';
import type { GhResult } from './gh.ts';

const LOG_BYTES = 256 * 1024;
const PREFIX = /^[^\t]*\t([^\t]*)\t/;
const TIME = /^\s*\d{4}-\d\d-\d\dT[\d:.]+Z ?/;
const STYLE = /(?:(?!\t)\p{Cc}|\^\[)\[[0-9;?]*[A-Za-z]/gu;
const CONTROL = /(?!\t)\p{Cc}/gu;
const MARK = /^##\[([a-z]+)\]/;
const CHECKOUT =
  /(?:file:\/\/)?\/(?:home|Users)\/runner\/work\/([^/\s]+)\/\1\/|(?<!\w)[A-Za-z]:\\a\\([^\\\s]+)\\\2\\/g;

export function actionsJob(check: RollupCheck, repository: string) {
  const url = check.detailsUrl || check.targetUrl || '';
  const match =
    /^https:\/\/github\.com\/([^/]+\/[^/]+)\/actions\/runs\/([1-9]\d{0,19})\/job\/([1-9]\d{0,19})(?:[?#].*)?$/i.exec(
      url,
    );
  return match?.[1]?.toLowerCase() === repository.toLowerCase()
    ? { runId: match[2]!, jobId: match[3]! }
    : { runId: null, jobId: null };
}

export function unavailableLog(result: GhResult): 'no_log' | 'not_ready' | null {
  if (result.code === 0) return result.stdout.trim() ? null : 'no_log';
  const reason = result.stderr ?? '';
  if (/still in progress/i.test(reason)) return 'not_ready';
  return /\bHTTP (?:404|410)\b|\blog not found\b/i.test(reason) ? 'no_log' : null;
}

export function tailBytes<T>(items: readonly T[], limit: number, textOf: (item: T) => string) {
  let left = limit;
  let from = items.length;
  while (from > 0) {
    left -= Buffer.byteLength(textOf(items[from - 1]!)) + 1;
    if (left < 0) break;
    from--;
  }
  return items.slice(from);
}

export function readCheckLog(
  jobId: string,
  result: GhResult,
  clean: (text: string) => string,
): Extract<PullRequestCheckLog, { step: unknown }> {
  const raw = result.stdout.replace(/\r?\n$/, '').split('\n');
  const tail = raw.slice(-CI_LOG_LINES).map((line) => {
    const prefix = PREFIX.exec(line);
    const text = line
      .slice(prefix?.[0].length ?? 0)
      .replace(TIME, '')
      .replace(STYLE, '')
      .replace(CONTROL, '');
    return {
      step: prefix?.[1] ?? null,
      error: MARK.exec(text)?.[1] === 'error',
      text: text.replace(MARK, '').replace(CHECKOUT, ''),
    };
  });
  const together = clean(tail.map((line) => line.text).join('\n')).split('\n');
  const cleaned = tail.map((line, at) => ({
    ...line,
    text: together.length === tail.length ? together[at]! : clean(line.text),
  }));
  const kept = tailBytes(cleaned, LOG_BYTES, (line) => line.text);
  const last = cleaned.at(-1)!;
  const lines = kept.length
    ? kept
    : [
        {
          ...last,
          text: Array.from(last.text.slice(-LOG_BYTES / 4))
            .slice(1)
            .join(''),
        },
      ];
  const step = (lines.find((line) => line.error) ?? lines.at(-1)!).step;
  const skipped = (result.skippedLines ?? 0) + raw.length - lines.length;
  return {
    jobId,
    step: step && step !== 'UNKNOWN STEP' ? clean(step) : null,
    firstLine: skipped + 1,
    lines: lines.map(({ text, error }) => ({ text, error })),
    truncated: skipped > 0 || !kept.length,
  };
}
