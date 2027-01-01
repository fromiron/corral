import {
  ConversationTurn,
  Identifier,
  type RunStatus,
  TERMINAL_RUN_STATUSES,
} from '@corral/contracts';
import {
  openRunArchive,
  type RuntimeSnapshot,
  type RuntimeTransport,
  type StoredConversationTurn,
} from '@corral/core';
import type { RunSessionState } from '@corral/react';
import { forgetOnReset } from './viewMemory.ts';

type HistoryReader = (runId: string) => Promise<unknown>;
type ViewTransport = Pick<
  RuntimeTransport,
  'getSnapshot' | 'getRunSnapshot' | 'getConversationTurn'
>;
type RunView = Awaited<ReturnType<typeof loadRunView>>;
type RunData = { snapshot: RuntimeSnapshot; conversationTurn: StoredConversationTurn | null };
type TurnRead = { status: RunStatus; value?: Promise<StoredConversationTurn | null> };
type RunRead = {
  pending?: {
    data: Promise<RunData>;
    summary?: Promise<RunView>;
    details?: Promise<RunView>;
  };
  turn?: TurnRead;
};
type Reader = { active: Map<string, RunRead>; turns: Map<string, TurnRead> };
const StoredTurn = ConversationTurn.extend({ artifactVersionId: Identifier.nullable() });
const TURN_LIMIT = 16;
let runReads = new WeakMap<ViewTransport, WeakMap<HistoryReader, Reader>>();
forgetOnReset(() => {
  runReads = new WeakMap();
});

/** Finished turns are read-only snapshots; opening their work log uses the existing archive reader. */
export async function readRunView(
  transport: ViewTransport,
  readHistory: HistoryReader,
  runId: string,
  details: boolean,
) {
  let readers = runReads.get(transport);
  if (!readers) {
    readers = new WeakMap();
    runReads.set(transport, readers);
  }
  let reads = readers.get(readHistory);
  if (!reads) {
    reads = { active: new Map(), turns: new Map() };
    readers.set(readHistory, reads);
  }
  const { active, turns } = reads;
  const prior = active.get(runId);
  const run: RunRead = prior?.pending ? prior : {};
  if (!run.pending) {
    const turn = prior?.turn ?? turns.get(runId);
    turns.delete(runId);
    run.pending = { data: readRunData(transport, runId, run, turn) };
    active.set(runId, run);
  }
  try {
    const key = details ? 'details' : 'summary';
    run.pending[key] ??= loadRunView(transport, readHistory, runId, details, run.pending.data);
    const view = await run.pending[key];
    if (view.conversationTurn && run.turn && active.get(runId) === run) {
      turns.set(runId, run.turn);
      if (turns.size > TURN_LIMIT) {
        const oldest = turns.keys().next();
        if (!oldest.done) turns.delete(oldest.value);
      }
    }
    return { ...view, conversationTurn: view.conversationTurn && { ...view.conversationTurn } };
  } finally {
    if (active.get(runId) === run) active.delete(runId);
  }
}

async function readRunData(
  transport: ViewTransport,
  runId: string,
  run: RunRead,
  prior?: TurnRead,
): Promise<RunData> {
  const snapshot = await transport.getSnapshot(runId);
  // Settlement, usage and retention can change even while a previous archive is still loading.
  delete run.pending;
  const { projection } = snapshot;
  if (projection.runId !== runId) throw new Error('The run is unavailable.');
  const { status } = projection;
  if (!TERMINAL_RUN_STATUSES.has(status) || !transport.getConversationTurn)
    return { snapshot, conversationTurn: null };
  // The store captures the primary turn once, independently of artifact body release.
  run.turn = prior?.status === status ? prior : { status };
  run.turn.value ??= readTurn(transport, runId, run.turn);
  return { snapshot, conversationTurn: await run.turn.value };
}

async function readTurn(
  transport: ViewTransport,
  runId: string,
  read: TurnRead,
): Promise<StoredConversationTurn | null> {
  let stored: StoredConversationTurn | null = null;
  try {
    const value = await transport.getConversationTurn?.(runId);
    if (value == null) return null;
    const turn = StoredTurn.safeParse(value);
    if (!turn.success || turn.data.runId !== runId || turn.data.status !== read.status)
      throw new Error('The conversation turn does not match this run.');
    stored = turn.data;
    return stored;
  } finally {
    if (!stored) delete read.value;
  }
}

async function loadRunView(
  transport: ViewTransport,
  readHistory: HistoryReader,
  runId: string,
  details: boolean,
  data: Promise<RunData>,
) {
  if (!details) {
    const [runtime, snapshot] = await Promise.all([data, transport.getRunSnapshot(runId)]);
    if (!snapshot) throw new Error('The run is unavailable.');
    const { projection, partialOutputs } = runtime.snapshot;
    return {
      runId,
      projection,
      snapshot,
      events: [],
      streams: partialStreams(partialOutputs),
      artifactTexts: {} as Record<string, string>,
      conversationTurn: runtime.conversationTurn,
      streamError: null,
    };
  }
  const [record, { snapshot, conversationTurn }] = await Promise.all([readHistory(runId), data]);
  const archive = openRunArchive(record);
  if (archive.visibility !== 'private' || archive.runId !== runId)
    throw new Error('The run history does not match this turn.');
  const streams = partialStreams(snapshot.partialOutputs);
  for (const call of Object.values(archive.projection.modelCalls)) {
    const text = call.responseRef ? archive.artifacts[call.responseRef] : undefined;
    if (text !== undefined)
      streams[call.modelCallId] = { text, next: 0, broken: false, completed: true };
  }
  return {
    runId,
    projection: archive.projection,
    snapshot: archive.snapshot,
    events: [...archive.events],
    streams,
    artifactTexts: archive.artifacts,
    conversationTurn,
    streamError: null,
  };
}

function partialStreams(outputs: RuntimeSnapshot['partialOutputs']): RunSessionState['streams'] {
  return Object.fromEntries(
    Object.entries(outputs ?? {}).map(([id, output]) => [
      id,
      {
        text: output.text,
        next: output.next,
        broken: false,
        partial: true,
        truncated: output.truncated,
      },
    ]),
  );
}
