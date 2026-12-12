import type { ChangedInput } from '@corral/contracts';
import { diffLines } from '@corral/core';

const CONTEXT = 3;
const INPUT_LIMIT = 12_000;
const RECORD_LIMIT = 24_000;
const MAX_CELLS = 4_000_000;
const NO_NEWLINE = '\0';

export type InputTexts = Record<string, { hash: string; text?: string }>;
type Mark = ' ' | '-' | '+';

function lines(text: string) {
  const all = text.split('\n');
  const last = all.pop();
  if (last) all.push(last + NO_NEWLINE);
  return all;
}

function middle(a: string[], b: string[]): { mark: Mark; text: string }[] {
  if (!a.length || !b.length || a.length * b.length > MAX_CELLS)
    return [
      ...a.map((text) => ({ mark: '-' as const, text })),
      ...b.map((text) => ({ mark: '+' as const, text })),
    ];
  return diffLines(a.join('\n'), b.join('\n')).map((line) => ({
    mark: line.kind === 'same' ? ' ' : line.kind === 'removed' ? '-' : '+',
    text: line.text,
  }));
}

const range = (start: number, count: number) =>
  count === 1 ? String(start) : `${count ? start : start - 1},${count}`;

function* unified(input: ChangedInput, before: string, after: string) {
  let header = `--- ${input.previousHash === null ? '/dev/null' : `a/${input.path}`}\n+++ ${input.currentHash === null ? '/dev/null' : `b/${input.path}`}\n`;
  const a = lines(before);
  const b = lines(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (
    end < a.length - start &&
    end < b.length - start &&
    a[a.length - 1 - end] === b[b.length - 1 - end]
  )
    end++;
  const lead = Math.max(0, start - CONTEXT);
  const ops = [
    ...a.slice(lead, start).map((text) => ({ mark: ' ' as Mark, text })),
    ...middle(a.slice(start, a.length - end), b.slice(start, b.length - end)),
    ...a
      .slice(a.length - end, a.length - end + CONTEXT)
      .map((text) => ({ mark: ' ' as Mark, text })),
  ];
  const oldAt: number[] = [];
  const newAt: number[] = [];
  let oldLine = lead + 1;
  let newLine = lead + 1;
  for (const op of ops) {
    oldAt.push(oldLine);
    newAt.push(newLine);
    if (op.mark !== '+') oldLine++;
    if (op.mark !== '-') newLine++;
  }
  let next = 0;
  while (next < ops.length) {
    let first = next;
    while (first < ops.length && ops[first]?.mark === ' ') first++;
    if (first === ops.length) return;
    let last = first;
    for (let at = first + 1; at < ops.length && at - last - 1 <= 2 * CONTEXT; at++)
      if (ops[at]?.mark !== ' ') last = at;
    const from = Math.max(0, first - CONTEXT);
    next = Math.min(ops.length, last + CONTEXT + 1);
    const hunk = ops.slice(from, next);
    const oldCount = hunk.filter((op) => op.mark !== '+').length;
    const newCount = hunk.filter((op) => op.mark !== '-').length;
    header += `@@ -${range(oldAt[from] ?? 1, oldCount)} +${range(newAt[from] ?? 1, newCount)} @@\n`;
    for (const op of hunk) {
      yield op.text.endsWith(NO_NEWLINE)
        ? `${header}${op.mark}${op.text.slice(0, -1)}\n\\ No newline at end of file\n`
        : `${header}${op.mark}${op.text}\n`;
      header = '';
    }
  }
}

function bounded(parts: Iterable<string>, limit: number) {
  let text = '';
  for (const part of parts) {
    if (text.length + part.length > limit) return { text, truncated: true };
    text += part;
  }
  return { text, truncated: false };
}

export function inputDiffs(
  changed: readonly ChangedInput[],
  previous: InputTexts | undefined,
  current: InputTexts | undefined,
): ChangedInput[] {
  let room = RECORD_LIMIT;
  return changed.map(({ path, previousHash, currentHash }) => {
    const input = { path, previousHash, currentHash };
    const side = (inputs: InputTexts | undefined, hash: string | null) => {
      if (hash === null) return '';
      const known = inputs?.[path];
      if (known?.hash !== hash) return undefined;
      return known.text ?? null;
    };
    const before = side(previous, previousHash);
    const after = side(current, currentHash);
    if (before === null || after === null) return { ...input, noDiff: 'binary' as const };
    if (before === undefined || after === undefined)
      return { ...input, noDiff: 'missing' as const };
    const { text, truncated } = bounded(unified(input, before, after), Math.min(INPUT_LIMIT, room));
    room -= text.length;
    return {
      ...input,
      ...(text ? { diff: text } : {}),
      ...(truncated ? { truncated: true as const } : {}),
    };
  });
}
