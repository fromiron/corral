import type { RunEvent, TextAttachment, TextAttachmentProvenance } from '@corral/contracts';

export type AttachedState =
  | { kind: 'injected'; recordedAt: string }
  | { kind: 'not_found' }
  | { kind: 'unconfirmed' };

export interface AttachedReference {
  sha256: string;
  name: string;
  bytes: number;
  source: TextAttachmentProvenance | null;
  state: AttachedState;
}

export function attachedReferences(
  runId: string | null,
  entries: readonly {
    runId?: string | null | undefined;
    attachments?: TextAttachment[] | undefined;
  }[],
  events: readonly RunEvent[],
): AttachedReference[] {
  if (!runId) return [];
  const offered = new Map<string, TextAttachment>();
  const offer = (items: readonly TextAttachment[] | undefined) => {
    for (const item of items ?? []) if (!offered.has(item.sha256)) offered.set(item.sha256, item);
  };
  for (const entry of entries) if (entry.runId === runId) offer(entry.attachments);
  for (const event of events)
    if (event.runId === runId && event.type === 'directive.accepted')
      offer(event.payload.attachments);
  if (!offered.size) return [];
  const confirmed = events.flatMap((event) =>
    event.runId === runId && event.type === 'model.payload_recorded' && event.payload.attachments
      ? [{ recordedAt: event.recordedAt, found: event.payload.attachments }]
      : [],
  );
  return [...offered.values()].map((item) => {
    const first = confirmed.find((record) =>
      record.found.some((found) => found.sha256 === item.sha256 && found.bytes === item.bytes),
    );
    return {
      sha256: item.sha256,
      name: item.name,
      bytes: item.bytes,
      source: item.provenance ?? null,
      state: first
        ? { kind: 'injected', recordedAt: first.recordedAt }
        : confirmed.length
          ? { kind: 'not_found' }
          : { kind: 'unconfirmed' },
    };
  });
}
