import type { FileChangeView } from '@corral/client';
import { expect, it } from 'vitest';
import { attributedPaths } from './traceInspection.ts';

it('reports only verified paths of an applied writer, never raw arguments or overlapping changes', () => {
  const file = (path: string, provenance: FileChangeView['provenance']): FileChangeView => ({
    path,
    provenance,
    status: 'modified',
    binary: false,
    additions: 1,
    deletions: 0,
    beforeBlob: 'a',
    afterBlob: 'b',
  });
  const changes = {
    callEvidence: { kind: 'file_operation' as const, paths: ['owned', 'moved'] },
    from: 'before',
    to: 'after',
    unavailable: null,
    files: [
      file('owned', 'managed_agent'),
      file('mixed', 'mixed'),
      file('external', 'external_observed'),
    ],
    hashOnly: [
      { path: 'moved', beforeHash: 'a', afterHash: null },
      { path: 'noop', beforeHash: 'b', afterHash: 'b' },
    ],
  };
  expect(attributedPaths(changes)).toEqual(['owned', 'moved']);
  expect(attributedPaths({ ...changes, callEvidence: { kind: 'command_window' } })).toEqual([]);
  const { callEvidence: _evidence, ...legacy } = changes;
  expect(attributedPaths(legacy)).toEqual([]);
  expect(attributedPaths({ ...changes, unavailable: 'not_confirmed' })).toEqual([]);
  expect(
    attributedPaths({ ...changes, callEvidence: { kind: 'file_operation', paths: [] } }),
  ).toEqual([]);
});
