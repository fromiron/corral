import { z } from 'zod';

export const AcpToolOutcome = z.enum([
  'succeeded',
  'tool_failed',
  'capability_denied',
  'timed_out',
  'process_exited_unconfirmed',
]);
export type AcpToolOutcome = z.infer<typeof AcpToolOutcome>;

export const EvidenceAuthority = z.enum([
  'host_verified',
  'driver_reported',
  'simulated',
  'unobserved',
]);
export type EvidenceAuthority = z.infer<typeof EvidenceAuthority>;
