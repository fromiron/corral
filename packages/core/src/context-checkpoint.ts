import { ContextCheckpointV2, canonicalJson, RuntimeCheckpointState } from '@corral/contracts';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';

const hash = (text: string) => bytesToHex(sha256(utf8ToBytes(text)));

export function checkpointForReplay(state: RuntimeCheckpointState): RuntimeCheckpointState {
  const edited = new Set<string>();
  const sources = state.sources?.map((source) => {
    if (!source.sourceRef.startsWith('result_') || !source.text.includes('"piResult"'))
      return source;
    let result: { piResult?: { details?: Record<string, unknown> } };
    try {
      result = JSON.parse(source.text);
    } catch {
      return source;
    }
    const details = result?.piResult?.details;
    if (!details?.diff && !details?.patch) return source;
    if (source.toolCallId) edited.add(source.toolCallId);
    edited.add(source.sourceRef);
    details.diff = '';
    details.patch = '';
    return { ...source, text: JSON.stringify(result) };
  });
  const messages = state.context.context.messages.map((message) => {
    if (message.role !== 'toolResult') return message;
    const details = message.details as Record<string, unknown> | undefined;
    if (message.toolName === 'edit' && (details?.diff || details?.patch))
      return { ...message, details: { ...details, diff: '', patch: '' } };
    const ref = details?.toolCallId ?? details?.artifactVersionId;
    if (message.toolName === 'read_artifact' && typeof ref === 'string' && edited.has(ref))
      return {
        ...message,
        details: {},
        content: [{ type: 'text', text: 'Prior edit result. Read the updated file if needed.' }],
      };
    return message;
  });
  if (!edited.size && messages.every((m, i) => m === state.context.context.messages[i]))
    return state;
  const context = { messages };
  return {
    ...state,
    context: { ...state.context, context, contextHash: hash(canonicalJson(context)) },
    ...(sources ? { sources } : {}),
  };
}

/** Existing immutable artifact bodies provide content-addressed storage within the Run. */
export function encodeContextCheckpoint(
  state: RuntimeCheckpointState,
  committedSources: NonNullable<ContextCheckpointV2['sources']> = [],
) {
  const chunks = new Map<string, string>();
  const reference = (value: unknown) => {
    const text = canonicalJson(value),
      contentHash = hash(text),
      artifactVersionId = `ctx_${contentHash}`;
    chunks.set(artifactVersionId, text);
    return { artifactVersionId, hash: contentHash, bytes: utf8ToBytes(text).length };
  };
  const stored = ContextCheckpointV2.parse({
    version: 2,
    piVersion: state.context.piVersion,
    runtime: state.context.runtime,
    contextHash: state.context.contextHash,
    messages: state.context.context.messages.map(reference),
    agent: reference(state.agent),
    criteria: reference(state.criteria),
    protectedContext: reference(state.protectedContext),
    ...(committedSources.length || state.sources?.length
      ? { sources: [...committedSources, ...(state.sources ?? []).map(reference)] }
      : {}),
  });
  return { stored, chunks, text: canonicalJson(stored) };
}
export function checkpointReferences(raw: unknown): string[] {
  if ((raw as { version?: unknown } | null)?.version !== 2) return [];
  const stored = ContextCheckpointV2.parse(raw);
  return [
    ...stored.messages,
    stored.agent,
    stored.criteria,
    stored.protectedContext,
    ...(stored.sources ?? []),
  ].map((item) => item.artifactVersionId);
}
export function decodeContextCheckpoint(
  raw: unknown,
  read: (id: string) => string | null,
): RuntimeCheckpointState {
  let state: RuntimeCheckpointState;
  if ((raw as { version?: unknown } | null)?.version !== 2) {
    state = RuntimeCheckpointState.parse(raw);
  } else {
    const stored = ContextCheckpointV2.parse(raw);
    const value = (ref: typeof stored.agent) => {
      const text = read(ref.artifactVersionId);
      if (text === null || hash(text) !== ref.hash || utf8ToBytes(text).length !== ref.bytes)
        throw new Error('checkpoint referenced content is missing or changed');
      return JSON.parse(text) as unknown;
    };
    state = RuntimeCheckpointState.parse({
      version: 1,
      context: {
        version: 1,
        runtime: stored.runtime,
        piVersion: stored.piVersion,
        context: { messages: stored.messages.map(value) },
        contextHash: stored.contextHash,
      },
      agent: value(stored.agent),
      criteria: value(stored.criteria),
      protectedContext: value(stored.protectedContext),
      ...(stored.sources ? { sources: stored.sources.map(value) } : {}),
    });
  }
  if (hash(canonicalJson(state.context.context)) !== state.context.contextHash)
    throw new Error('checkpoint projection changed');
  return state;
}
