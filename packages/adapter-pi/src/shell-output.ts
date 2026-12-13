const MIN_RAW_BYTES = 512;
const MIN_SAVED_BYTES = 384;
const MIN_SAVED_RATIO = 0.2;
const hazard =
  /\b(?:not ok|errors?|warnings?|fail(?:ed|ures?)?|panic|fatal|xpass|xfailed|cancelled|skipped|traceback|exception|todo)\b|^\s+at .+[:(]\d+/im;
const passed = /^\s*(?:PASS |[✓✔] |ok \d+ - |test .+ \.\.\. ok$)/;

export function shellText(details: Record<string, unknown>) {
  const output = details.output as Record<string, unknown> | undefined;
  if (
    details.cleanupConfirmed !== true ||
    details.timedOut !== false ||
    details.signal != null ||
    output?.truncated !== false ||
    typeof output.text !== 'string' ||
    hazard.test(output.text)
  )
    return null;
  return output.text;
}

function foldFrames(line: string) {
  if (!line.includes('\r')) return line;
  const frames = line.split('\r').filter(Boolean);
  if (frames.length < 2 || !frames.every((frame) => /\d+%|\d+\s*\/\s*\d+/.test(frame))) return line;
  return frames.at(-1) ?? line;
}

export function projectShell(details: Record<string, unknown>, text: string, id: string) {
  const rawBytes = Buffer.byteLength(text);
  if (rawBytes < MIN_RAW_BYTES) return null;
  const lines = text.split(/\r?\n/).map(foldFrames);
  const folded: string[] = [];
  for (let i = 0; i < lines.length; ) {
    const line = lines[i] ?? '';
    const pass = passed.test(line);
    let end = i + 1;
    while (end < lines.length && (pass ? passed.test(lines[end] ?? '') : lines[end] === line))
      end++;
    if (end - i < 3) folded.push(...lines.slice(i, end));
    else if (pass) folded.push(`[${end - i} passing test rows]`);
    else folded.push(line, `[repeated ${end - i} times in total]`);
    i = end;
  }
  const { contextSource: _source, output, ...rest } = details;
  const projection = JSON.stringify({
    ...rest,
    output: { ...(output as object), text: folded.join('\n') },
    summary: true,
    read_artifact: { toolCallId: id, offset: 0, limit: 8192 },
  });
  const saved =
    Buffer.byteLength(JSON.stringify({ ...rest, output })) - Buffer.byteLength(projection);
  return saved >= MIN_SAVED_BYTES && saved >= rawBytes * MIN_SAVED_RATIO ? projection : null;
}
