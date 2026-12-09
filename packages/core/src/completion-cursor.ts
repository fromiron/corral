import { Identifier } from '@corral/contracts';
import { z } from 'zod';

const Boundary = z.strictObject({ at: z.iso.datetime().nullable(), ids: z.array(Identifier) });
export type CompletionBoundary = z.infer<typeof Boundary>;
export const emptyCompletionBoundary: CompletionBoundary = { at: null, ids: [] };

export function laterCompletionBoundary(
  a: CompletionBoundary,
  b: CompletionBoundary,
): CompletionBoundary {
  if (a.at === b.at) return { at: a.at, ids: [...new Set([...a.ids, ...b.ids])].sort() };
  return (a.at ?? '') > (b.at ?? '') ? a : b;
}
export function encodeCompletionCursor(value: CompletionBoundary) {
  return [value.at ?? '0', ...value.ids].join('~');
}
export function decodeCompletionCursor(value: string): CompletionBoundary | null {
  if (value === '0') return emptyCompletionBoundary;
  const [at, ...ids] = value.split('~');
  const result = Boundary.safeParse({ at, ids });
  return result.success ? result.data : null;
}
