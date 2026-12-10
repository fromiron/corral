import { z } from 'zod';
import { TextRange } from './attachments.ts';
import { ContentHash, ResourcePath } from './harness.ts';
import { Identifier } from './ids.ts';
import { WorkspaceTarget } from './workbench.ts';

export const FileBrowseScope = z.strictObject({
  kind: z.enum(['project', 'session']),
  id: Identifier,
});
export type FileBrowseScope = z.infer<typeof FileBrowseScope>;

export const ContentSearchTarget = z.union([
  WorkspaceTarget,
  FileBrowseScope.extend({ kind: z.literal('project'), bindingId: Identifier }),
]);
export type ContentSearchTarget = z.infer<typeof ContentSearchTarget>;

export const ContentSearch = z.strictObject({
  target: ContentSearchTarget,
  queryId: Identifier,
  query: z
    .string()
    .min(1)
    .max(200)
    .refine((value) => !/[\r\n\0]/.test(value), 'search one line at a time'),
  caseSensitive: z.boolean().default(false),
});
export type ContentSearch = z.infer<typeof ContentSearch>;
export const ContentSearchMatch = z.strictObject({
  path: ResourcePath,
  sha256: ContentHash,
  range: TextRange,
  preview: z.string().max(400),
});
export type ContentSearchMatch = z.infer<typeof ContentSearchMatch>;
export interface ContentSearchResult {
  target: ContentSearchTarget;
  queryId: string;
  query: string;
  caseSensitive: boolean;
  matches: ContentSearchMatch[];
  scannedFiles: number;
  skippedFiles: number;
  truncated: boolean;
}

const Tree = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
export const ComparisonSearch = z.strictObject({
  from: Tree,
  to: Tree,
  query: ContentSearch.shape.query,
  caseSensitive: z.boolean().default(false),
});
export type ComparisonSearch = z.infer<typeof ComparisonSearch>;
export interface ComparisonSearchMatch {
  path: string;
  side: 'base' | 'head';
  line: number;
  column: number;
  length: number;
  preview: string;
  highlight: { start: number; length: number } | null;
}
export interface ComparisonSearchResult {
  from: string;
  to: string;
  query: string;
  caseSensitive: boolean;
  matches: ComparisonSearchMatch[];
  searchedFiles: number;
  totalFiles: number;
  skippedFiles: number;
  truncated: boolean;
}
