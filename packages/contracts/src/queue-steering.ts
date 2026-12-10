import { z } from 'zod';
import { ContentHash } from './harness.ts';
import { Identifier } from './ids.ts';

export const QueuedDirectiveSource = z.strictObject({
  sessionId: Identifier,
  entryId: Identifier,
  entryRevision: ContentHash,
  attemptNo: z.int().positive(),
});
export type QueuedDirectiveSource = z.infer<typeof QueuedDirectiveSource>;

export const QueuedSteeringReceipt = QueuedDirectiveSource.extend({
  executionId: Identifier,
  directiveId: Identifier,
});
export type QueuedSteeringReceipt = z.infer<typeof QueuedSteeringReceipt>;

export const QueueDeliveryFailure = z.enum([
  'target_cancelled',
  'target_finished',
  'target_failed',
  'host_restarted',
  'adapter_refused',
]);
export type QueueDeliveryFailure = z.infer<typeof QueueDeliveryFailure>;
