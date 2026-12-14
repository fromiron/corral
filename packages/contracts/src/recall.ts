import { z } from 'zod';
import { ContentHash } from './harness.ts';
import { Identifier } from './ids.ts';

export const RecallSource = z.enum(['answer', 'summary', 'meeting']);
export type RecallSource = z.infer<typeof RecallSource>;
export const RecallRequest = z.strictObject({
  query: z.string().trim().min(1).max(240),
  sources: z
    .array(RecallSource)
    .min(1)
    .max(3)
    .refine((values) => new Set(values).size === values.length)
    .optional(),
  limit: z.int().min(1).max(6).optional(),
  rerank: z.boolean().optional(),
});
export type RecallRequest = z.infer<typeof RecallRequest>;
const RecallHit = z.strictObject({
  source: RecallSource,
  sessionId: Identifier,
  runId: Identifier,
  throughRunId: Identifier.optional(),
  sourceHash: ContentHash,
  excerpt: z
    .string()
    .min(1)
    .refine((value) => [...value].length <= 480),
});
export const RecallResult = z.strictObject({
  trust: z.literal('untrusted_reference'),
  ranking: z.enum(['lexical', 'hybrid']),
  hits: z.array(RecallHit).max(6),
});
export type RecallResult = z.infer<typeof RecallResult>;
