import { PublicArchive, publicRunAt, publicTimeline } from './public-history.ts';

export { publicProof, publicRunAt } from './public-history.ts';

import {
  AgentConfig,
  BinaryArtifact,
  BranchedFrom,
  ContentHash,
  ContinuedConversation,
  ConversationTurn,
  EffectiveHarnessSnapshot,
  HarnessBindingRef,
  Identifier,
  ImageGenerationProfile,
  MeetingHandoffOrigin,
  MeetingRunOrigin,
  ModelChoice,
  ModelProfileSnapshot,
  PermissionMode,
  PermissionModeSource,
  ProviderContinuationTarget,
  ProviderHandoffMetadata,
  PublicProofBriefView,
  RecoveryOf,
  ResumedFrom,
  RunEvent,
  RunInput,
  RunLimits,
  RunReferences,
  SkillRef,
} from '@corral/contracts';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { z } from 'zod';
import { canReadArtifactBody } from './artifact-retention.ts';
import { canonicalJson } from './canonical-json.ts';
import { checkpointReferences } from './context-checkpoint.ts';
import { specHash } from './definition-hash.ts';
import { applyEvent, emptyProjection } from './projection.ts';
import type { RunStore } from './store/run-store.ts';

/** The run record holding a session follow-up's copied turns. */
export const SESSION_CONVERSATION = 'session_conversation';

const Snapshot = z.strictObject({
  invokedSkill: SkillRef.extend({ name: z.string() }).optional(),
  projectInstructionsRevision: ContentHash.optional(),
  externalPolicy: HarnessBindingRef.optional(),
  externalMcpSelections: z
    .record(Identifier, EffectiveHarnessSnapshot.shape.projectTools.unwrap())
    .optional(),
  meeting: MeetingRunOrigin.optional(),
  meetingHandoff: MeetingHandoffOrigin.optional(),
  aside: z.literal(true).optional(),
  permissionMode: PermissionMode,
  permissionModeSource: PermissionModeSource,
  trustedCheckFingerprints: z.array(ContentHash).optional(),
  checks: EffectiveHarnessSnapshot.shape.projectTools,
  imageProfiles: z.record(Identifier, ImageGenerationProfile).optional(),
  resumedFrom: ResumedFrom.optional(),
  recoveryOf: RecoveryOf.optional(),
  branchedFrom: BranchedFrom.optional(),
  conversation: ContinuedConversation.optional(),
  authoredRequest: z.string().optional(),
  requestReferences: RunReferences.optional(),
  continuationTarget: ProviderContinuationTarget.optional(),
  providerHandoff: ProviderHandoffMetadata.optional(),
  requestId: Identifier,
  round: z.int().positive(),
  main: AgentConfig,
  advisor: AgentConfig.optional(),
  reviewer: ModelChoice.optional(),
  input: RunInput,
  limits: RunLimits,
  specHash: ContentHash,
  criteriaVersionId: Identifier,
  mode: z.enum(['mock', 'live']),
  models: z.record(Identifier, ModelProfileSnapshot),
  harnesses: z.record(Identifier, EffectiveHarnessSnapshot).optional(),
  startedAt: z.iso.datetime(),
});
const PrivateArchive = z.strictObject({
  media: z
    .record(
      Identifier,
      z.strictObject({
        descriptor: BinaryArtifact,
        dataHex: z
          .string()
          .max(64 * 1024 * 1024)
          .regex(/^(?:[a-f0-9]{2})+$/),
      }),
    )
    .optional(),
  format: z.literal('corral-history'),
  formatVersion: z.literal(3),
  unavailableBodyRefs: z.array(Identifier).optional(),
  conversationTurn: ConversationTurn.extend({
    artifactVersionId: Identifier.nullable(),
  }).optional(),
  conversationTurnHash: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  visibility: z.literal('private'),
  inertFallback: z.literal(true).default(true),
  runId: Identifier,
  lastSeq: z.int().positive(),
  snapshot: Snapshot,
  events: z.array(RunEvent).min(1).max(1_000_000),
  artifacts: z.record(Identifier, z.string()),
  bodyHashes: z.record(Identifier, z.string().regex(/^[0-9a-f]{64}$/)),
});
const Archive = z.discriminatedUnion('visibility', [PublicArchive, PrivateArchive]);
export type RunArchive = z.infer<typeof Archive>;

/** Public archives deliberately allowlist metadata: new payload fields stay private by default. */
export function exportRunArchive(
  store: RunStore,
  runId: string,
  options: { privateTranscript?: boolean } = {},
): RunArchive {
  return store.transaction(() => {
    const run = store.getRun(runId);
    if (!run) throw new Error('no such run');
    const events = store.readEvents(runId, 0);
    if (!options.privateTranscript) {
      const proof = store.getPublicProof?.(runId);
      const origin = run.snapshot.meetingHandoff;
      return {
        format: 'corral-history',
        formatVersion: 1,
        visibility: 'public',
        inertFallback: true,
        status: run.projection.status,
        ...publicTimeline(events),
        proofBrief: proof ? PublicProofBriefView.parse(JSON.parse(proof)) : null,
        meetingDecision: origin
          ? {
              decisionVersionHash: bytesToHex(sha256(utf8ToBytes(origin.decisionVersionId))),
              linkedCriteria: origin.criteriaItemMap?.length ?? 0,
              leftOut: origin.leftOutCriteria?.length ?? 0,
            }
          : null,
        counts: {
          executions: run.projection.executionOrder.length,
          artifacts: Object.keys(run.projection.artifacts).length,
          modelCalls: Object.keys(run.projection.modelCalls).length,
        },
      };
    }
    const versionIds = new Set([
      ...(run.snapshot.input.images ?? []).map((image) => image.imageId),
      ...(run.snapshot.resumedFrom ? [run.snapshot.resumedFrom.contextRef] : []),
      ...(run.snapshot.branchedFrom?.contextRef ? [run.snapshot.branchedFrom.contextRef] : []),
      ...(run.snapshot.meeting?.contextSource ? ['meeting_context'] : []),
      ...(run.snapshot.conversation ? [SESSION_CONVERSATION] : []),
      run.snapshot.criteriaVersionId,
      ...Object.keys(run.projection.artifacts),
      ...recordReferences(events),
    ]);
    const contextRefs = new Set(
      events.flatMap((event) =>
        event.type === 'runtime.checkpoint_created' ? [event.payload.contextRef] : [],
      ),
    );
    const userAnswerRefs = new Set(
      events.flatMap((event) =>
        event.type === 'user_input.answered' ? [event.payload.answerRef] : [],
      ),
    );
    const artifacts: Record<string, string> = {};
    const media: Record<string, { descriptor: BinaryArtifact; dataHex: string }> = {};
    for (const id of versionIds) {
      // Export only the available current result; operational contexts and old versions are not archives.
      if (
        userAnswerRefs.has(id) ||
        !run.projection.output?.artifactVersionIds.includes(id) ||
        !canReadArtifactBody(run.projection, id)
      )
        continue;
      const text = store.getArtifactText(runId, id);
      if (text === null) continue;
      artifacts[id] = text;
      if (contextRefs.has(id))
        for (const ref of checkpointReferences(JSON.parse(text))) versionIds.add(ref);
      const descriptor = run.projection.artifacts[id]?.media;
      if (descriptor) {
        const bytes = store.getArtifactBinary?.(runId, id);
        if (
          !bytes ||
          bytes.length !== descriptor.bytes ||
          bytesToHex(sha256(bytes)) !== descriptor.sha256
        )
          throw new Error('private history is missing verified generated image bytes');
        media[id] = { descriptor, dataHex: bytesToHex(bytes) };
      }
    }
    return PrivateArchive.parse({
      format: 'corral-history',
      formatVersion: 3,
      unavailableBodyRefs: [...versionIds].filter((id) => !(id in artifacts)),
      ...(store.getConversationTurn(runId)
        ? {
            conversationTurn: store.getConversationTurn(runId),
            conversationTurnHash: bytesToHex(
              sha256(utf8ToBytes(canonicalJson(store.getConversationTurn(runId)))),
            ),
          }
        : {}),
      visibility: 'private',
      runId,
      lastSeq: run.projection.lastSeq,
      snapshot: run.snapshot,
      events,
      artifacts,
      ...(Object.keys(media).length ? { media } : {}),
      bodyHashes: Object.fromEntries(
        Object.entries(artifacts).map(([id, text]) => [id, bytesToHex(sha256(utf8ToBytes(text)))]),
      ),
    });
  });
}

export class RetiredArchiveFormat extends Error {
  readonly code = 'ARCHIVE_FORMAT_RETIRED';
  constructor() {
    super('This private history archive uses an unsupported version');
  }
}

export function openRunArchive(input: unknown) {
  if (
    input &&
    typeof input === 'object' &&
    'formatVersion' in input &&
    'visibility' in input &&
    !(input.visibility === 'private' ? [3] : [1]).includes(Number(input.formatVersion))
  ) {
    if (input.visibility === 'private' && [1, 2].includes(Number(input.formatVersion)))
      throw new RetiredArchiveFormat();
    throw new Error(
      `Unsupported archive format version ${typeof input.formatVersion === 'number' ? input.formatVersion : '(invalid)'}`,
    );
  }
  const archive = Archive.parse(input);
  for (const [index, event] of archive.events.entries()) {
    if (event.runSeq !== index + 1) throw new Error('archive event sequence is incomplete');
  }
  if (archive.visibility === 'public') {
    if (archive.lastSeq !== undefined && archive.lastSeq !== archive.events.length)
      throw new Error('Public replay is incomplete');
    const first = archive.events[0];
    if (!first) throw new Error('Public replay is empty');
    if ('payload' in first && first.type !== 'run.started')
      throw new Error('Public replay has no run start');
    const eventIds = new Set<string>();
    for (const event of archive.events) {
      if (Object.hasOwn(event, 'payload') !== Object.hasOwn(first, 'payload'))
        throw new Error('Public replay envelope mismatch');
      if (!('eventId' in event)) continue;
      if ('runId' in first && first.runId !== event.runId)
        throw new Error('Public replay run mismatch');
      if (eventIds.has(event.eventId)) throw new Error('Duplicate public event ID');
      eventIds.add(event.eventId);
    }
    if (!('payload' in first)) return freeze(archive);
    const replay = publicRunAt(archive, archive.events.length);
    if (
      archive.status !== replay.status ||
      archive.counts.executions !== replay.executionOrder.length ||
      archive.counts.artifacts !== Object.keys(replay.artifacts).length ||
      archive.counts.modelCalls !== Object.keys(replay.modelCalls).length
    )
      throw new Error('Public archive metadata does not match replay');
    return freeze(archive);
  }
  const first = archive.events[0];
  if (first?.type !== 'run.started') throw new Error('archive has no run start');
  if (archive.lastSeq !== archive.events.length)
    throw new Error('archive event sequence is incomplete');
  const snapshot = archive.snapshot;
  if (
    specHash(snapshot) !== snapshot.specHash ||
    first.payload.specHash !== snapshot.specHash ||
    first.payload.requestId !== snapshot.requestId ||
    first.payload.round !== snapshot.round ||
    first.payload.mode !== snapshot.mode ||
    first.payload.permissionMode !== snapshot.permissionMode ||
    first.payload.permissionModeSource !== snapshot.permissionModeSource ||
    canonicalJson(first.payload.trustedCheckFingerprints ?? []) !==
      canonicalJson(snapshot.trustedCheckFingerprints ?? []) ||
    canonicalJson(first.payload.checks ?? null) !== canonicalJson(snapshot.checks ?? null) ||
    canonicalJson(first.payload.imageProfiles ?? null) !==
      canonicalJson(snapshot.imageProfiles ?? null) ||
    canonicalJson(first.payload.meeting ?? null) !== canonicalJson(snapshot.meeting ?? null) ||
    Boolean(first.payload.aside) !== Boolean(snapshot.aside) ||
    canonicalJson(first.payload.branchedFrom ?? null) !==
      canonicalJson(snapshot.branchedFrom ?? null) ||
    canonicalJson(first.payload.resumedFrom ?? null) !==
      canonicalJson(snapshot.resumedFrom ?? null) ||
    canonicalJson(first.payload.recoveryOf ?? null) !==
      canonicalJson(snapshot.recoveryOf ?? null) ||
    canonicalJson(first.payload.conversation ?? null) !==
      canonicalJson(snapshot.conversation ?? null) ||
    canonicalJson(first.payload.providerHandoff ?? null) !==
      canonicalJson(snapshot.providerHandoff ?? null) ||
    (first.payload.criteriaVersionId !== undefined &&
      first.payload.criteriaVersionId !== snapshot.criteriaVersionId) ||
    canonicalJson(
      first.payload.modelProfiles.toSorted((a, b) => a.profile.localeCompare(b.profile)),
    ) !==
      canonicalJson(
        Object.values(snapshot.models).toSorted((a, b) => a.profile.localeCompare(b.profile)),
      ) ||
    Date.parse(first.recordedAt) < Date.parse(snapshot.startedAt) ||
    first.payload.inputHash !== bytesToHex(sha256(utf8ToBytes(canonicalJson(snapshot.input))))
  )
    throw new Error('archive snapshot does not match its run start');
  {
    const projection = archive.events.reduce((projection, event) => {
      if (event.runId !== archive.runId) throw new Error('archive contains a different run');
      return applyEvent(projection, event);
    }, emptyProjection(archive.runId));
    const required = new Set([
      snapshot.criteriaVersionId,
      ...Object.keys(projection.artifacts),
      ...recordReferences(archive.events),
      ...(snapshot.input.images ?? []).map((image) => image.imageId),
      ...(snapshot.conversation ? [SESSION_CONVERSATION] : []),
      ...(snapshot.resumedFrom ? [snapshot.resumedFrom.contextRef] : []),
      ...(snapshot.branchedFrom?.contextRef ? [snapshot.branchedFrom.contextRef] : []),
      ...(snapshot.meeting?.contextSource ? ['meeting_context'] : []),
    ]);
    const unavailable = new Set(archive.unavailableBodyRefs ?? []);
    for (const id of required)
      if (!(id in archive.artifacts) && !unavailable.has(id))
        throw new Error('archive body availability manifest is incomplete');
    for (const id of unavailable)
      if (!required.has(id) || id in archive.artifacts)
        throw new Error('archive body availability manifest is inconsistent');
    for (const [id, text] of Object.entries(archive.artifacts)) {
      const artifact = projection.artifacts[id];
      if (
        !artifact ||
        !projection.output?.artifactVersionIds.includes(id) ||
        !canReadArtifactBody(projection, id)
      )
        throw new Error('archive contains a retired or operational body');
      const hash = bytesToHex(sha256(utf8ToBytes(text)));
      if (
        hash !== archive.bodyHashes[id] ||
        hash !== artifact.contentHash ||
        utf8ToBytes(text).length !== artifact.byteLength
      )
        throw new Error('archive artifact content does not match its committed hash');
      if (artifact.media) {
        const blob = archive.media?.[id];
        if (!blob || canonicalJson(blob.descriptor) !== canonicalJson(artifact.media))
          throw new Error('archive generated image descriptor is missing or changed');
        const bytes = hexToBytes(blob.dataHex);
        if (
          bytes.length !== artifact.media.bytes ||
          bytesToHex(sha256(bytes)) !== artifact.media.sha256
        )
          throw new Error('archive generated image content does not match its committed hash');
      }
    }
    if (
      Object.keys(archive.bodyHashes).length !== Object.keys(archive.artifacts).length ||
      Object.keys(archive.media ?? {}).some(
        (id) => !archive.artifacts[id] || !projection.artifacts[id]?.media,
      )
    )
      throw new Error('archive body manifest is inconsistent');
    if (
      archive.conversationTurn &&
      (archive.conversationTurn.runId !== archive.runId ||
        bytesToHex(sha256(utf8ToBytes(canonicalJson(archive.conversationTurn)))) !==
          archive.conversationTurnHash)
    )
      throw new Error('archive conversation turn changed');
    return freeze({ ...archive, projection });
  }
}

function recordReferences(events: readonly RunEvent[]): Set<string> {
  const ids = new Set<string>();
  const tools = new Map<string, string>();
  const questions = new Set<string>();
  const answered = new Set<string>();
  const add = (id: unknown) => {
    if (typeof id === 'string') ids.add(id);
  };
  for (const event of events) {
    if (event.type === 'tool.requested') tools.set(event.payload.toolCallId, event.payload.name);
    if (event.type === 'message.question_created') questions.add(event.payload.questionId);
    if (event.type === 'message.answer_committed') answered.add(event.payload.questionId);
    if ('criteriaVersionId' in event.payload) add(event.payload.criteriaVersionId);
    if (event.type === 'patch.committed' && event.payload.kind === 'criteria') {
      add(event.payload.before.criteriaVersionId);
      add(event.payload.after.criteriaVersionId);
    }
    if (event.type === 'model.finished') {
      add(event.payload.responseRef);
      add(event.payload.progressRef);
    }
    if (event.type === 'model.request_prepared')
      for (const id of event.payload.inputArtifactVersionIds) add(id);
    if (event.type === 'runtime.checkpoint_created') {
      add(event.payload.contextRef);
      add(event.payload.manifestRef);
    }
    if (event.type === 'approval.requested' && event.payload.tool) add(event.payload.tool.bodyRef);
    if (
      event.type === 'work_plan.updated' ||
      event.type === 'user_input.requested' ||
      event.type === 'extension.ui_requested' ||
      event.type === 'extension.ui_notified'
    )
      add(event.payload.bodyRef);
    if (event.type === 'user_input.answered' || event.type === 'extension.ui_answered')
      add(event.payload.answerRef);
    if (event.type === 'tool.finished' && event.payload.resultRef) {
      const kind = tools.get(event.payload.toolCallId);
      const ref = event.payload.resultRef;
      if (kind === 'ask' || kind === 'reply') {
        if (!questions.has(ref) || !answered.has(ref))
          throw new Error('archive tool references a missing answered question');
      } else add(ref);
    }
  }
  return ids;
}

function freeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}
