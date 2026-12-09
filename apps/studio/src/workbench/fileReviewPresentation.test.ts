import type { FileOperationView } from '@corral/client';
import type { FileCheckpoint } from '@corral/contracts';
import { expect, it } from 'vitest';
import { unchangedCheckpoints, uniqueFileOperations } from './fileReviewPresentation.ts';

it('deduplicates only the operation identity, retaining repeated writes to one path', () => {
  const first = {
    id: 'one',
    path: 'same.ts',
    run_id: 'run',
    state: 'applied',
  } as FileOperationView;
  const second = { ...first, id: 'two' };
  expect(uniqueFileOperations([first, first, second])).toEqual([first, second]);
});

it('compares checkpoints in creation order within the same target without combining their provenance', () => {
  const item = { state: 'ready', tree: 'same', target: 'working_copy' } as FileCheckpoint;
  const first = { ...item, checkpointId: 'first', createdAt: '2026-10-29T01:00:00Z' };
  const second = { ...item, checkpointId: 'second', createdAt: '2026-10-29T02:00:00Z' };
  const original = { ...second, checkpointId: 'original', target: 'original' as const };
  expect(unchangedCheckpoints([second, original, first])).toEqual(new Set(['second']));
  expect(unchangedCheckpoints([{ ...second, createdAt: first.createdAt }, first])).toEqual(
    new Set(['second']),
  );
});
