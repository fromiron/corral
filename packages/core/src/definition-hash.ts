import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { canonicalJson } from './canonical-json.ts';
import type { RunSnapshot } from './store/run-store.ts';

export function sha256Hex(text: string): string {
  return bytesToHex(sha256(utf8ToBytes(text)));
}

export function specHash(
  snapshot: Pick<
    RunSnapshot,
    'input' | 'main' | 'advisor' | 'advisorReview' | 'reviewer' | 'checks' | 'limits'
  >,
): string {
  const { input, main, advisor, advisorReview, reviewer, checks, limits } = snapshot;
  return sha256Hex(
    canonicalJson({
      input,
      main,
      advisor: advisor ?? null,
      ...(advisorReview ? { advisorReview } : {}),
      reviewer: reviewer ?? null,
      ...(checks ? { checks } : {}),
      limits,
    }),
  );
}

export function reviewCriteriaHash(criteria: readonly string[]): string {
  return sha256Hex(canonicalJson(criteria));
}
