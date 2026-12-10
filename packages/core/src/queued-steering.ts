import {
  type CommandError,
  type ErrorCode,
  QueueDeliveryFailure,
  type RunEvent,
} from '@corral/contracts';
import type { RunProjection } from './projection.ts';
import type {
  QueueSteeringOffer,
  SessionEntry,
  SessionEntrySteering,
  WorkSession,
} from './repository/index.ts';

export interface QueueSteeringStore {
  readSession(sessionId: string): WorkSession | null;
  writeSession(session: WorkSession): void;
  startPending(commandId: string): boolean;
}

const refusalCodes = {
  run_missing: 'TARGET_NOT_FOUND',
  entry_missing: 'TARGET_NOT_FOUND',
  target_missing: 'TARGET_NOT_FOUND',
  run_finished: 'TARGET_TERMINAL',
  target_closed: 'TARGET_TERMINAL',
  entry_changed: 'REVISION_CONFLICT',
  entry_edited: 'REVISION_CONFLICT',
  entry_removed: 'REVISION_CONFLICT',
  entry_started: 'REVISION_CONFLICT',
  entry_starting: 'REVISION_CONFLICT',
  entry_claimed: 'REVISION_CONFLICT',
  entry_not_waiting: 'REVISION_CONFLICT',
  stale_attempt: 'REVISION_CONFLICT',
  images_not_supported: 'CAPABILITY_DENIED',
  references_not_supported: 'CAPABILITY_DENIED',
  run_only_request: 'CAPABILITY_DENIED',
  target_ineligible: 'CAPABILITY_DENIED',
  text_limit: 'LIMIT_REACHED',
  attachment_limit: 'LIMIT_REACHED',
  invalid_attachments: 'SCHEMA_INVALID',
} as const satisfies Record<string, ErrorCode>;

export class QueueSteeringRefusal extends Error {
  readonly commandError: CommandError;
  constructor(reason: keyof typeof refusalCodes) {
    super(reason);
    this.commandError = { code: refusalCodes[reason], reason, message: reason };
  }
}

export function claimableQueueEntry(
  session: WorkSession | null,
  entryId: string,
  expectedRevision: string,
  offer: (sessionId: string, entry: SessionEntry) => QueueSteeringOffer,
): SessionEntry {
  const entry = session?.entries.find((item) => item.entryId === entryId);
  if (!session || !entry) throw new QueueSteeringRefusal('entry_missing');
  const { reason, entryRevision } = offer(session.sessionId, entry);
  if (reason) throw new QueueSteeringRefusal(reason);
  if (entryRevision !== expectedRevision) throw new QueueSteeringRefusal('entry_changed');
  return entry;
}

export function recordQueuedSteering(
  store: QueueSteeringStore,
  events: readonly RunEvent[],
  projection: RunProjection,
  offer: (sessionId: string, entry: SessionEntry) => QueueSteeringOffer,
) {
  for (const event of events) {
    if (
      event.type !== 'directive.accepted' &&
      event.type !== 'directive.dispatched' &&
      event.type !== 'directive.undelivered'
    )
      continue;
    const directive = projection.directives[event.payload.directiveId];
    const source = directive?.queueEntry;
    if (!source || !directive.commandId) continue;
    const session = store.readSession(source.sessionId);
    let steering: SessionEntrySteering;
    if (event.type === 'directive.accepted') {
      claimableQueueEntry(session, source.entryId, source.entryRevision, offer);
      steering = {
        ...source,
        commandId: directive.commandId,
        runId: event.runId,
        executionId: directive.targetExecutionId,
        directiveId: directive.directiveId,
        status: 'accepted',
      };
    } else {
      const prior = session?.entries.find((entry) => entry.entryId === source.entryId)?.steering;
      if (
        prior?.status !== 'accepted' ||
        prior.runId !== event.runId ||
        prior.directiveId !== directive.directiveId ||
        prior.executionId !== event.executionId ||
        prior.attemptNo !== source.attemptNo
      )
        continue;
      if (event.type === 'directive.dispatched') {
        if (prior.attemptNo !== event.payload.executionEpoch) continue;
        steering = { ...prior, status: 'delivered', modelCallId: event.payload.modelCallId };
      } else {
        steering = {
          ...prior,
          status:
            event.payload.status === 'delivery_unknown' ? 'delivery_unknown' : 'not_delivered',
          reason: QueueDeliveryFailure.parse(event.payload.reason),
        };
      }
    }
    if (!session) continue;
    const state =
      steering.status === 'accepted' || steering.status === 'delivered' ? 'sent' : 'queued';
    store.writeSession({
      ...session,
      updatedAt: event.recordedAt,
      entries: session.entries.map((entry) =>
        entry.entryId === source.entryId ? { ...entry, state, steering } : entry,
      ),
    });
  }
}
