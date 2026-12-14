import { z } from 'zod';
import { ContentHash, ResourcePath } from './harness.ts';

export const CodeOperation = z.enum([
  'outline',
  'references',
  'calls',
  'imports',
  'search',
  'scan',
]);
export const CodeGraphQuery = z
  .strictObject({
    op: CodeOperation,
    paths: z.array(ResourcePath).min(1).max(16),
    query: z.string().trim().min(1).max(512).optional(),
  })
  .refine(
    ({ op, query, paths }) =>
      new Set(paths).size === paths.length && (!['search', 'references'].includes(op) || !!query),
  );
export type CodeGraphQuery = z.infer<typeof CodeGraphQuery>;

export const CodeRule = z.enum([
  'no-history-comment',
  'no-debugger',
  'no-empty-catch',
  'todo-marker',
  'no-nested-ternary',
  'no-boolean-literal-compare',
  'no-any-cast',
  'no-debug-statement',
]);
export type CodeRule = z.infer<typeof CodeRule>;
const level = z.enum(['error', 'warning', 'info']);
const position = z.strictObject({ line: z.int().nonnegative(), column: z.int().nonnegative() });
export const CodeMatch = z.strictObject({
  file: ResourcePath,
  lang: z.string().min(1).max(50),
  ruleId: CodeRule,
  severity: level,
  message: z.string().max(1024),
  range: z.strictObject({
    start: position,
    end: position,
    byteOffset: z.tuple([z.int().nonnegative(), z.int().nonnegative()]),
  }),
});
export type CodeMatch = z.infer<typeof CodeMatch>;
const name = z.string().max(2000);
const graphItem = z.strictObject({
  file: ResourcePath,
  name: name.optional(),
  kind: name.optional(),
  parent: name.optional(),
  caller: name.optional(),
  line: z.int().positive().optional(),
  column: z.int().nonnegative().optional(),
  endLine: z.int().positive().optional(),
});
export const CodeResponse = z.strictObject({
  id: z.int().positive(),
  rules: z.array(CodeRule).max(8),
  items: z.array(z.union([CodeMatch, graphItem])).max(512),
  truncated: z.boolean(),
  unsupported: z.array(ResourcePath).max(128),
  summary: z.strictObject({
    files: z.int().min(0).max(128),
    errors: z.array(ResourcePath).max(128),
    matches: z.int().nonnegative(),
  }),
});
export type CodeResponse = z.infer<typeof CodeResponse>;

const verdict = z.enum(['pass', 'warning', 'info', 'fail', 'inconclusive']);
export const CodeFinding = z.strictObject({
  file: ResourcePath,
  ruleId: CodeRule,
  severity: level,
  line: z.int().positive(),
  column: z.int().positive(),
  fingerprint: ContentHash,
});
export type CodeFinding = z.infer<typeof CodeFinding>;
export const CodeScan = z.strictObject({
  verdict,
  files: z.int().nonnegative(),
  errors: z.int().nonnegative(),
  unsupported: z.int().nonnegative(),
  rules: z
    .array(z.strictObject({ ruleId: CodeRule, verdict, count: z.int().nonnegative() }))
    .max(8),
  findings: z.array(CodeFinding).max(512),
});
export type CodeScan = z.infer<typeof CodeScan>;
