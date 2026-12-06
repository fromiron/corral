import { ProofBriefView, RunEvent, RunStatus } from '@corral/contracts';
import { z } from 'zod';
import { applyEvent, emptyProjection } from './projection.ts';
import { scrubRunEvents } from './public-event.ts';

const index = z.int().positive();
export const PublicProof = ProofBriefView;
export { publicProof } from './public-event.ts';

const artifact = z.strictObject({
  id: z.string().regex(/^ref_[0-9a-f]{24}$/),
  body: z.enum(['cleared', 'redacted']),
});
const legacyEvent = z.strictObject({
  runSeq: index,
  type: z.enum(RunEvent.options.map((event) => event.shape.type.value)),
  recordedAt: z.iso.datetime(),
});
export const PublicArchive = z.strictObject({
  format: z.literal('corral-history'),
  formatVersion: z.literal(1),
  visibility: z.literal('public'),
  inertFallback: z.literal(true).default(true),
  status: RunStatus,
  lastSeq: z.int().positive().optional(),
  events: z.array(z.union([RunEvent, legacyEvent])).max(1_000_000),
  artifacts: z.array(artifact).optional(),
  proofBrief: PublicProof.nullable().optional(),
  meetingDecision: z
    .strictObject({
      decisionVersionHash: z.string().regex(/^[a-f0-9]{64}$/),
      linkedCriteria: z.int().nonnegative(),
      leftOut: z.int().nonnegative(),
    })
    .nullable()
    .optional(),
  counts: z.strictObject({
    executions: z.int().nonnegative(),
    artifacts: z.int().nonnegative(),
    modelCalls: z.int().nonnegative(),
  }),
});

export function publicTimeline(events: RunEvent[]) {
  const records = scrubRunEvents(events);
  const bodies = new Map<string, 'cleared' | 'redacted'>();
  for (const event of records) {
    if (event.type === 'artifact.version_created')
      bodies.set(event.payload.artifactVersionId, 'redacted');
    if (event.type === 'artifact.content_released')
      for (const id of event.payload.artifactVersionIds) bodies.set(id, 'cleared');
  }
  return {
    lastSeq: records.length,
    events: records,
    artifacts: [...bodies].map(([id, body]) => ({ id, body })),
  };
}

export function publicRunAt(archive: z.infer<typeof PublicArchive>, seq: number) {
  if (!Number.isInteger(seq) || seq < 0 || seq > archive.events.length)
    throw new Error('Invalid replay sequence');
  const first = archive.events[0];
  let projection = emptyProjection(first && 'runId' in first ? first.runId : 'public_run');
  for (const event of archive.events.slice(0, seq)) {
    if (!('payload' in event))
      throw new Error('Legacy public archive contains timeline metadata only');
    projection = applyEvent(projection, event);
  }
  return projection;
}
