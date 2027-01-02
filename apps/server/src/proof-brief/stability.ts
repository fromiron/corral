import { setTimeout as delay } from 'node:timers/promises';

export const PROOF_STABILITY_VERSION = 3;
const QUIET_MS = 1000;
const LONG_POLL_MS = 5000;
export const LONG_WAIT_MS = 4000;
const SAMPLE_MS = 150;

export class ProofRequests<Key> {
  private readonly pending = new Map<Key, number>();
  private lastActivity = 0;

  start(key: Key, type: string, accept?: string) {
    if (type === 'eventsource' || accept?.includes('text/event-stream')) return;
    const poll = type === 'fetch' || type === 'xhr';
    this.pending.set(key, poll ? performance.now() + LONG_POLL_MS : Infinity);
  }

  finish(key: Key) {
    if (this.pending.delete(key)) this.lastActivity = performance.now();
  }

  get quietSince() {
    let since = this.lastActivity;
    for (const until of this.pending.values()) since = Math.max(since, until);
    return since;
  }
}

class Deadline extends Error {}

export async function bounded<T>(
  work: Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  let abort: (() => void) | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Deadline()), timeoutMs);
        if (!signal) return;
        abort = () => reject(signal.reason);
        if (signal.aborted) abort();
        else signal.addEventListener('abort', abort, { once: true });
      }),
    ]);
  } finally {
    clearTimeout(timer);
    if (abort) signal?.removeEventListener('abort', abort);
  }
}

type Sample<T> = { image: T; pixels: Buffer; width: number; height: number };

export async function settleProofFrame<T>(
  read: () => Promise<Sample<T>>,
  requests: { readonly quietSince: number },
  { longWait, shortWait }: { longWait?: boolean; shortWait?: boolean },
  signal?: AbortSignal,
) {
  const start = performance.now();
  const deadline = start + (shortWait ? 2000 : 8000);
  const earliest = start + (longWait && !shortWait ? LONG_WAIT_MS : 0);
  let last: Sample<T> | undefined;
  let unchangedSince = start;
  for (;;) {
    signal?.throwIfAborted();
    const before = performance.now();
    if (before >= deadline) break;
    let frame: Sample<T>;
    try {
      frame = await bounded(read(), deadline - before, signal);
    } catch (error) {
      if (last && error instanceof Deadline) break;
      throw error;
    }
    signal?.throwIfAborted();
    const now = performance.now();
    if (
      !last ||
      last.width !== frame.width ||
      last.height !== frame.height ||
      !last.pixels.equals(frame.pixels)
    )
      unchangedSince = now;
    last = frame;
    if (now > deadline) break;
    if (before >= earliest && before >= Math.max(unchangedSince, requests.quietSince) + QUIET_MS)
      return { image: frame.image, stability: 'stable' as const };
    if (now + SAMPLE_MS >= deadline) break;
    await delay(SAMPLE_MS, undefined, { signal });
  }
  if (!last) throw new Deadline();
  return { image: last.image, stability: 'unstable' as const };
}
