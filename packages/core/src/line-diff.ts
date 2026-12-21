export interface DiffLine {
  kind: 'same' | 'added' | 'removed';
  text: string;
}

const MAX_CELLS = 4_000_000;
const MAX_EDITS = 2_000;

export function diffLines(before: string, after: string): DiffLine[] {
  const a = before.split('\n');
  if (before === after) return a.map((text) => ({ kind: 'same', text }));
  const b = after.split('\n');
  if (a.length * b.length > MAX_CELLS) {
    const aligned = myers(a, b, MAX_EDITS);
    if (aligned) return aligned;
    return [
      ...a.map((text) => ({ kind: 'removed' as const, text })),
      ...b.map((text) => ({ kind: 'added' as const, text })),
    ];
  }
  const { gains, words } = suffixLcsGains(a, b);
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const bit = a.length - i - 1;
    if (a[i] === b[j]) {
      out.push({ kind: 'same', text: a[i] ?? '' });
      i++;
      j++;
    } else if (!((gains[j * words + (bit >>> 5)] ?? 0) & (1 << (bit & 31)))) {
      out.push({ kind: 'removed', text: a[i++] ?? '' });
    } else {
      out.push({ kind: 'added', text: b[j++] ?? '' });
    }
  }
  while (i < a.length) out.push({ kind: 'removed', text: a[i++] ?? '' });
  while (j < b.length) out.push({ kind: 'added', text: b[j++] ?? '' });
  return out;
}

// Bit n-1-i in row j is set exactly when LCS(a[i:], b[j:]) exceeds LCS(a[i+1:], b[j:]).
// On a mismatch only a set bit forces an addition. Ties keep the original removal-first order.
function suffixLcsGains(a: string[], b: string[]) {
  const words = Math.ceil(a.length / 32);
  const overlap = a.length > b.length ? new Set(b) : undefined;
  const positions = new Map<string, Uint32Array>();
  for (let bit = 0; bit < a.length; bit++) {
    const line = a[a.length - bit - 1] ?? '';
    if (overlap && !overlap.has(line)) continue;
    let mask = positions.get(line);
    if (!mask) {
      mask = new Uint32Array(words);
      positions.set(line, mask);
    }
    mask[bit >>> 5] = (mask[bit >>> 5] ?? 0) | (1 << (bit & 31));
  }
  const gains = new Uint32Array((b.length + 1) * words);
  for (let j = b.length - 1; j >= 0; j--) {
    const matches = positions.get(b[j] ?? '');
    const row = j * words;
    let carry = 1;
    let borrow = 0;
    for (let word = 0; word < words; word++) {
      const previous = gains[row + words + word] ?? 0;
      const candidates = (previous | (matches?.[word] ?? 0)) >>> 0;
      const shifted = ((previous << 1) | carry) >>> 0;
      const difference = candidates - shifted - borrow;
      gains[row + word] = candidates & ~difference;
      borrow = difference < 0 ? 1 : 0;
      carry = previous >>> 31;
    }
  }
  return { gains, words };
}

function myers(a: string[], b: string[], maxEdits: number): DiffLine[] | null {
  const n = a.length;
  const m = b.length;
  if (Math.abs(n - m) > maxEdits) return null;
  const limit = Math.min(n + m, maxEdits);
  const offset = limit + 1;
  const furthest = new Int32Array(2 * limit + 3);
  const additions: Uint32Array[] = [];
  for (let d = 0; d <= limit; d++) {
    const row = new Uint32Array((d >>> 5) + 1);
    additions.push(row);
    for (let step = 0; step <= d; step++) {
      const k = 2 * step - d;
      const index = offset + k;
      const removeFrom = furthest[index - 1] ?? 0;
      const addFrom = furthest[index + 1] ?? 0;
      const down = step === 0 || (step !== d && removeFrom < addFrom);
      if (down) row[step >>> 5] = (row[step >>> 5] ?? 0) | (1 << (step & 31));
      let x = down ? addFrom : removeFrom + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      furthest[index] = x;
      if (x >= n && y >= m) return replayEdits(additions, a, b);
    }
  }
  return null;
}

// A single bit per decision recovers the edits. Replaying them forward recovers each equal run.
function replayEdits(additions: Uint32Array[], a: string[], b: string[]): DiffLine[] {
  const moves = new Uint8Array(additions.length);
  let k = a.length - b.length;
  for (let d = additions.length - 1; d > 0; d--) {
    const step = (k + d) >>> 1;
    const add = ((additions[d]?.[step >>> 5] ?? 0) >>> (step & 31)) & 1;
    moves[d] = add;
    k += add ? 1 : -1;
  }
  const out: DiffLine[] = [];
  let x = 0;
  let y = 0;
  for (let d = 0; d < moves.length; d++) {
    if (d > 0) {
      if (moves[d]) out.push({ kind: 'added', text: b[y++] ?? '' });
      else out.push({ kind: 'removed', text: a[x++] ?? '' });
    }
    while (x < a.length && y < b.length && a[x] === b[y]) {
      out.push({ kind: 'same', text: a[x++] ?? '' });
      y++;
    }
  }
  return out;
}
