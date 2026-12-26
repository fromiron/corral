// One rule for text that came from tools and is shown or handed on: credential-looking values are
// masked, the workspace folders become `[workspace]` and any other absolute path becomes `[path]`.
// Pure, so the server's check output and the advisor's review input stay the same rule.

interface RedactSegment {
  text: string;
  rawStart: number | null;
}

interface RedactEdit {
  start: number;
  end: number;
  replacement: string;
}

function applyRedactEdits(
  segments: RedactSegment[],
  edits: readonly RedactEdit[],
): RedactSegment[] {
  if (edits.length === 0) return segments;
  const next: RedactSegment[] = [];
  let segIndex = 0;
  let segPos = 0;
  const pushKept = (from: number, to: number) => {
    if (to <= from) return;
    while (segIndex < segments.length) {
      const seg = segments[segIndex];
      if (!seg || segPos + seg.text.length > from) break;
      segPos += seg.text.length;
      segIndex += 1;
    }
    let i = segIndex;
    let pos = segPos;
    while (i < segments.length && pos < to) {
      const seg = segments[i];
      if (!seg) break;
      const segEnd = pos + seg.text.length;
      const a = Math.max(from, pos);
      const b = Math.min(to, segEnd);
      if (b > a) {
        next.push({
          text: seg.text.slice(a - pos, b - pos),
          rawStart: seg.rawStart === null ? null : seg.rawStart + (a - pos),
        });
      }
      if (segEnd <= to) {
        pos = segEnd;
        i += 1;
      } else break;
    }
    segIndex = i;
    segPos = pos;
  };
  let cursor = 0;
  for (const edit of edits) {
    pushKept(cursor, edit.start);
    if (edit.replacement) next.push({ text: edit.replacement, rawStart: null });
    cursor = edit.end;
  }
  const total = segments.reduce((sum, seg) => sum + seg.text.length, 0);
  pushKept(cursor, total);
  return next;
}

function runRedactStep(
  segments: RedactSegment[],
  pattern: RegExp,
  editOf: (match: RegExpExecArray) => RedactEdit,
): RedactSegment[] {
  const combined =
    segments.length <= 1 ? (segments[0]?.text ?? '') : segments.map((seg) => seg.text).join('');
  const edits: RedactEdit[] = [];
  for (let match = pattern.exec(combined); match; match = pattern.exec(combined)) {
    edits.push(editOf(match));
  }
  return applyRedactEdits(segments, edits);
}

export function redactCredentialsMap(raw: string, preserveLines = false) {
  const credentialMask = '[credential redacted]';
  let segments: RedactSegment[] = raw ? [{ text: raw, rawStart: 0 }] : [];
  segments = runRedactStep(segments, /\b(https?:(?:\\?\/){1,2})[^\s\\/?#<>"`]*@/giu, (match) => ({
    start: match.index + match[1]!.length,
    end: match.index + match[0].length - 1,
    replacement: '[redacted]',
  }));
  segments = runRedactStep(segments, /(bearer\s+)[\w.+/=-]+/gi, (match) => ({
    start: match.index + (match[1]?.length ?? 0),
    end: match.index + match[0].length,
    replacement: '[redacted]',
  }));
  segments = runRedactStep(segments, /\b(?:sk-|rt-|eyJ)[\w.-]{8,}/g, (match) => ({
    start: match.index,
    end: match.index + match[0].length,
    replacement: '[redacted]',
  }));
  segments = runRedactStep(segments, /\b(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{20,}/g, (match) => ({
    start: match.index,
    end: match.index + match[0].length,
    replacement: '[redacted]',
  }));
  segments = runRedactStep(
    segments,
    /(?:["']|\b)[\w-]*(?:token|secret|password|api[_-]?key)[\w-]*["']?\s*[:=]\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\S+)/gis,
    (match) => ({
      start: match.index,
      end: match.index + match[0].length,
      replacement: preserveLines ? match[0].replace(/[^\r\n]+/g, credentialMask) : credentialMask,
    }),
  );
  const text = segments.map((seg) => seg.text).join('');
  const untouched: { rawStart: number; rawEnd: number; outStart: number }[] = [];
  let outPos = 0;
  for (const seg of segments) {
    if (seg.rawStart !== null) {
      const prev = untouched.at(-1);
      if (
        prev &&
        prev.rawEnd === seg.rawStart &&
        prev.outStart + (prev.rawEnd - prev.rawStart) === outPos
      ) {
        prev.rawEnd += seg.text.length;
      } else {
        untouched.push({
          rawStart: seg.rawStart,
          rawEnd: seg.rawStart + seg.text.length,
          outStart: outPos,
        });
      }
    }
    outPos += seg.text.length;
  }
  const mapSpan = (rawIndex: number, length: number): number | null => {
    const rawEnd = rawIndex + length;
    let lo = 0;
    let hi = untouched.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const seg = untouched[mid];
      if (!seg) break;
      if (rawIndex < seg.rawStart) hi = mid - 1;
      else if (rawIndex >= seg.rawEnd) lo = mid + 1;
      else return rawEnd <= seg.rawEnd ? seg.outStart + (rawIndex - seg.rawStart) : null;
    }
    return null;
  };
  return { text, mapSpan };
}

export function redactCredentials(raw: string, preserveLines = false): string {
  return redactCredentialsMap(raw, preserveLines).text;
}

const AFTER_DIVISION_COMMENT_OR_TAG_SLASH =
  /[\s:<>"'|*]|$|\/(?:\s|$)|(?<=<\/)[A-Za-z][\w.:-]*\s*>|(?<=\)\/)(?:\(|\d+(?:\.\d+)?(?![\w./-]))/;

/**
 * Masks credentials and replaces workspace and other absolute paths, in that order. A path inside
 * a workspace keeps its relative part (`[workspace]/src/a.ts`).
 */
export function redactCredentialsAndPaths(
  raw: string,
  workspaceRoots: readonly string[],
  {
    preserveLines = false,
    additionalPathPattern,
  }: {
    preserveLines?: boolean;
    additionalPathPattern?: RegExp;
  } = {},
): string {
  let text = raw;
  for (const root of workspaceRoots) if (root) text = text.split(root).join('[workspace]');
  text = redactCredentials(text, preserveLines);
  if (additionalPathPattern) text = text.replace(additionalPathPattern, '[path]');
  if (!text.includes('/') && !text.includes('\\')) return text;
  return text
    .replace(/"\\\\[^\\/\r\n"]+\\[^\\/\r\n"]+(?:\\[^\r\n"]*)?"/g, '"[path]"')
    .replace(/'\\\\[^\\/\r\n']+\\[^\\/\r\n']+(?:\\[^\r\n']*)?'/g, "'[path]'")
    .replace(/`\\\\[^\\/\r\n`]+\\[^\\/\r\n`]+(?:\\[^\r\n`]*)?`/g, '`[path]`')
    .replace(
      /\\\\[^\s\\/:<>"'|*?]+(?:\\[^\\\r\n/:<>"'|*?]+(?=\\(?!\\)))*\\(?:(?:(?!(?:[^\s\\/:<>"'|*?]*\.(?=[A-Za-z0-9]{1,10}(?![A-Za-z0-9]))\d{0,9}[A-Za-z][A-Za-z0-9]{0,9}|[^\s\\/:<>"'|*?]*[^\s\\/:<>"'|*?\d.]\.\d{3,10})[.!?]?(?:$|[\s"'<>|,;)\]}]))[^\s\\/:<>"'|*?]+ )+[^\s\\/:<>"'|*?]+(?:\.[A-Za-z0-9]{1,10})+(?![A-Za-z0-9_])|[^\s\\/:<>"'|*?]*[^\s\\/:<>"'|*?.,;!?)\]}]|[^\s\\/:<>"'|*?]+)\\?/g,
      '[path]',
    )
    .replace(
      new RegExp(
        `(?:[A-Za-z]:\\\\|(?<![:/\\w\\]])/(?!${AFTER_DIVISION_COMMENT_OR_TAG_SLASH.source}))(?:[^\\s:<>"'|]+[\\\\/])*[^\\s:<>"'|]*`,
        'g',
      ),
      '[path]',
    );
}

export function redactPortableText(text: string): string {
  return redactCredentialsAndPaths(text, [], {
    preserveLines: true,
    additionalPathPattern: /\bfile:\/\/[^\s<>"']+/gi,
  });
}
