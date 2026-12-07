import { z } from 'zod';
import { Identifier } from './ids.ts';

export const PreviewControlEpoch = z.int().min(0);
export const PreviewControlViewer = z.strictObject({ viewerId: Identifier });
export const PreviewControlRequest = PreviewControlViewer.extend({
  expectedEpoch: PreviewControlEpoch,
});
export type PreviewControlRequest = z.infer<typeof PreviewControlRequest>;

export const PreviewControlState = z.strictObject({
  leaseId: Identifier,
  phase: z.enum(['agent', 'taking', 'human', 'releasing', 'closed']),
  epoch: PreviewControlEpoch,
  snapshotRef: Identifier.nullable(),
});
export type PreviewControlState = z.infer<typeof PreviewControlState>;

export const PreviewControlInterruption = z.enum([
  'humanControl',
  'epochMismatch',
  'viewerMismatch',
  'closed',
]);
export type PreviewControlInterruption = z.infer<typeof PreviewControlInterruption>;
export const PreviewControlError = z.strictObject({
  code: z.literal('BrowserControlInterrupted'),
  reason: PreviewControlInterruption,
});

export const PreviewControlTaken = z.strictObject({
  leaseId: Identifier,
  epoch: PreviewControlEpoch,
  at: z.iso.datetime(),
});
export const PreviewControlReleased = PreviewControlTaken.extend({
  reason: z.enum(['returned', 'disconnected', 'revoked']),
  snapshotRef: Identifier.nullable(),
});
export const PreviewControlObservation = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('preview.control_taken'), payload: PreviewControlTaken }),
  z.strictObject({ type: z.literal('preview.control_released'), payload: PreviewControlReleased }),
]);
export type PreviewControlObservation = z.infer<typeof PreviewControlObservation>;
