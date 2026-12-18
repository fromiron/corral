import type { PlaybookRef, PlaybookSelection, PlaybookSnapshot } from '@corral/contracts';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { canonicalJson } from './canonical-json.ts';
import type { RunSnapshot } from './store/run-store.ts';

export function sha256Hex(text: string): string {
  return bytesToHex(sha256(utf8ToBytes(text)));
}

export function playbookRef({ id, scope, hash, source }: PlaybookRef): PlaybookRef {
  return { id, scope, hash, ...(source ? { source } : {}) };
}

export function matchesPlaybookSelection(
  selection: PlaybookSelection | undefined,
  playbook: PlaybookSnapshot | undefined,
): boolean {
  if (!selection || !playbook) return !selection && !playbook;
  const content = canonicalJson(playbook.content);
  if (playbook.id !== playbook.content.id || sha256Hex(content) !== playbook.hash) return false;
  return selection.kind === 'draft'
    ? playbook.scope === 'draft' && canonicalJson(selection.content) === content
    : canonicalJson(selection.ref) === canonicalJson(playbookRef(playbook));
}

export function specHash(
  snapshot: Pick<
    RunSnapshot,
    'input' | 'main' | 'advisor' | 'advisorReview' | 'reviewer' | 'playbook' | 'limits'
  >,
): string {
  const { input, main, advisor, advisorReview, reviewer, playbook, limits } = snapshot;
  return sha256Hex(
    canonicalJson({
      input,
      main,
      advisor: advisor ?? null,
      ...(advisorReview ? { advisorReview } : {}),
      reviewer: reviewer ?? null,
      playbook: playbook ?? null,
      limits,
    }),
  );
}

export function reviewCriteriaHash(criteria: readonly string[]): string {
  return sha256Hex(canonicalJson(criteria));
}
