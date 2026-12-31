import type {
  ContextUsageSnapshot,
  EventPayload,
  ExternalTurnView,
  NormalizedUsage,
  ProjectInstructionRef,
  RunEvent,
} from '@corral/contracts';
import type { RunSnapshot } from '@corral/core';
import { externalTurnViews, type RunProjection } from '@corral/core';

export type SkillState = 'sent' | 'read_absent' | 'read' | 'listed' | 'unlisted';
export type DirectiveState = 'first' | 'carried' | 'absent';

export interface RequestSkill {
  name: string;
  resourceHash: string;
  entry: string | null;
  state: SkillState;
  bytes: number | null;
  bodyHash: string | null;
}

export interface RequestInputs {
  modelCallId: string;
  no: number;
  recorded: boolean;
  sent: boolean;
  purpose: Recorded['purpose'] | null;
  instructions: {
    project?: ProjectInstructionRef & { estimatedTokens?: number };
    request: { text: string; bytes: number } | null;
    role: { text: string; bytes: number } | null;
    criteria: { lines: string[]; changed: boolean } | null;
    directives: {
      directiveId: string;
      text: string;
      origin: 'user' | 'corral';
      state: DirectiveState;
      since: number;
    }[];
  };
  skills: RequestSkill[];
  otherSkills: { count: number; indexBytes: number | null };
  material: {
    versions: string[];
    toolResults: { toolCallId: string; name: string }[];
    texts: number;
    otherRefs: number;
    conversationTurns: number | null;
  };
  corral: { name: string; bytes: number }[];
  toolOutputs: (NonNullable<Payload['toolOutputs']>[number] & {
    name: string;
    resultRef: string;
  })[];
  size: {
    usage: Pick<ContextUsageSnapshot, 'coverage' | 'completeness' | 'usedTokens' | 'parts'> | null;
    stage: 'payload' | 'assembled' | null;
    assembledBytes: number | null;
    sentBytes: number | null;
    provider: NormalizedUsage | null;
  };
  fresh: { skillBodies: string[]; versions: string[]; toolResults: number };
  changed: { previousNo?: number; messagesDelta: number | null; sections: string[] } | null;
  comparison?: RequestComparison;
}

interface RequestComparison {
  previousNo: number;
  compacted: boolean;
  estimated: {
    total: number;
    addedMessages?: number;
    removedMessages?: number;
    messages?: number;
    tools?: number;
    skills?: number;
    instructions?: number;
    systemPrompt?: number;
    memory?: number;
    unattributed?: number;
  };
  reported: { input?: number; cached?: number; cacheWrite?: number; output?: number };
}

type Recorded = EventPayload<'model.request_recorded'>;
type Payload = EventPayload<'model.payload_recorded'>;
type Prepared = EventPayload<'model.request_prepared'>;

const bytesOf = (text: string) => new TextEncoder().encode(text).length;

const OWN_SECTIONS = new Set(['corral_identity', 'corral_project_instructions']);

export function externalTurnsOf(
  projection: RunProjection | null | undefined,
  executionId: string,
): ExternalTurnView[] {
  if (!projection) return [];
  return externalTurnViews(projection.usage).filter((turn) => turn.executionId === executionId);
}

export function requestUsage(
  assembled: ContextUsageSnapshot | undefined,
  sent: ContextUsageSnapshot | undefined,
): { usage: ContextUsageSnapshot; stage: 'payload' | 'assembled' } | null {
  if (sent) return { usage: sent, stage: 'payload' };
  if (!assembled) return null;
  return {
    usage:
      assembled.completeness === 'complete' ? { ...assembled, completeness: 'partial' } : assembled,
    stage: 'assembled',
  };
}

const usageOf = (recorded: Recorded | undefined, payload: Payload | undefined) =>
  requestUsage(recorded?.contextUsage, payload?.contextUsage);

function completeInput(usage: ContextUsageSnapshot | undefined) {
  if (
    usage?.coverage !== 'request' ||
    usage.completeness !== 'complete' ||
    usage.usedTokens === undefined
  )
    return null;
  const parts = new Map<ContextUsageSnapshot['parts'][number]['category'], number>();
  let sum = 0;
  for (const part of usage.parts) {
    if (part.omission || parts.has(part.category)) return null;
    parts.set(part.category, part.tokens);
    sum += part.tokens;
  }
  return sum === usage.usedTokens ? { method: usage.method, total: sum, parts } : null;
}

interface Turn {
  no: number;
  request: Prepared;
  record: Recorded;
  payload: Payload | undefined;
  provider: NormalizedUsage | null;
  cacheWrite: number | null;
  compactions: number;
  refs: Set<string>;
}

function compareTurns(previous: Turn, current: Turn) {
  const before = completeInput(previous.payload?.contextUsage);
  const after = completeInput(current.payload?.contextUsage);
  if (!before || !after || before.method !== after.method) return;
  const delta = (category: ContextUsageSnapshot['parts'][number]['category']) =>
    (after.parts.get(category) ?? 0) - (before.parts.get(category) ?? 0);
  const estimated: RequestComparison['estimated'] = { total: after.total - before.total };
  const changes = current.payload?.inputChanges;
  const matched = changes?.previousModelCallId === previous.request.modelCallId ? changes : null;
  if (
    matched &&
    matched.addedMessageTokens <= (after.parts.get('messages') ?? 0) &&
    matched.removedMessageTokens <= (before.parts.get('messages') ?? 0) &&
    matched.addedMessageTokens - matched.removedMessageTokens === delta('messages')
  ) {
    if (matched.addedMessageTokens) estimated.addedMessages = matched.addedMessageTokens;
    if (matched.removedMessageTokens) estimated.removedMessages = -matched.removedMessageTokens;
  } else if (delta('messages')) estimated.messages = delta('messages');
  const tools = delta('system_tools') + delta('mcp_tools');
  if (tools || matched?.toolSchemasChanged) estimated.tools = tools;
  if (delta('skills') || matched?.skillsChanged) estimated.skills = delta('skills');
  if (delta('instructions')) estimated.instructions = delta('instructions');
  if (delta('system_prompt')) estimated.systemPrompt = delta('system_prompt');
  if (delta('memory_files')) estimated.memory = delta('memory_files');
  if (delta('other')) estimated.unattributed = delta('other');
  const reported: RequestComparison['reported'] = {};
  const earlier = previous.provider;
  const later = current.provider;
  if (earlier?.inputTokens != null && later?.inputTokens != null) {
    if (earlier.inputTokens !== later.inputTokens)
      reported.input = later.inputTokens - earlier.inputTokens;
    if (
      earlier.cachedInputTokens != null &&
      later.cachedInputTokens != null &&
      earlier.cachedInputTokens <= earlier.inputTokens &&
      later.cachedInputTokens <= later.inputTokens &&
      earlier.cachedInputTokens !== later.cachedInputTokens
    )
      reported.cached = later.cachedInputTokens - earlier.cachedInputTokens;
    if (
      previous.cacheWrite !== null &&
      current.cacheWrite !== null &&
      previous.cacheWrite !== current.cacheWrite
    )
      reported.cacheWrite = current.cacheWrite - previous.cacheWrite;
  }
  if (
    earlier?.outputTokens != null &&
    later?.outputTokens != null &&
    earlier.outputTokens !== later.outputTokens
  )
    reported.output = later.outputTokens - earlier.outputTokens;
  const compacted = current.compactions > previous.compactions;
  const messagesDelta = delta('messages');
  const comparison =
    compacted || Object.keys(estimated).length > 1 || Object.keys(reported).length
      ? { previousNo: previous.no, compacted, estimated, reported }
      : null;
  return { messagesDelta, comparison };
}

export function requestInputs(
  events: readonly RunEvent[],
  projection: RunProjection | null,
  snapshot: RunSnapshot | null,
  executionId: string,
): RequestInputs[] {
  let started: EventPayload<'run.started'> | null = null;
  let created: EventPayload<'execution.created'> | null = null;
  const directives = new Map<string, { text: string; origin: 'user' | 'corral' }>();
  const patches = new Map<string, EventPayload<'patch.committed'>>();
  const applied: string[] = [];
  const recorded = new Map<string, Recorded>();
  const payloads = new Map<string, Payload>();
  const prepared: { request: Prepared; compactions: number }[] = [];
  let compactions = 0;
  const reads: {
    name: string;
    resourceHash: string;
    path: string;
    bodyHash: string;
    after: number;
  }[] = [];
  for (const event of events) {
    switch (event.type) {
      case 'run.started':
        started = event.payload;
        break;
      case 'execution.created':
        if (event.payload.executionId === executionId) created = event.payload;
        break;
      case 'directive.accepted':
        if (event.payload.targetExecutionId === executionId)
          directives.set(event.payload.directiveId, {
            text: event.payload.text,
            origin: event.payload.origin,
          });
        break;
      case 'patch.committed':
        if (event.payload.kind === 'execution_future')
          patches.set(event.payload.patchId, event.payload);
        break;
      case 'patch.activated':
        if ('executionId' in event.payload && event.payload.executionId === executionId)
          applied.push(event.payload.patchId);
        break;
      case 'model.request_recorded':
        if (!event.executionId || event.executionId === executionId)
          recorded.set(event.payload.modelCallId, event.payload);
        break;
      case 'model.payload_recorded':
        if (!event.executionId || event.executionId === executionId)
          payloads.set(event.payload.modelCallId, event.payload);
        break;
      case 'model.request_prepared':
        if (event.payload.executionId === executionId)
          prepared.push({ request: event.payload, compactions });
        break;
      case 'context.compaction_changed':
        if (
          event.payload.executionId === executionId &&
          event.payload.attemptNo === created?.attemptNo &&
          event.payload.phase === 'completed'
        )
          compactions++;
        break;
      case 'skill.read':
        if (event.payload.executionId === executionId)
          reads.push({
            name: event.payload.skillName,
            resourceHash: event.payload.resourceHash,
            path: event.payload.path,
            bodyHash: event.payload.bodyHash,
            after: prepared.length,
          });
        break;
    }
  }
  if (!created) return [];
  const role =
    created.purpose === 'main'
      ? snapshot?.main
      : created.purpose === 'advisor'
        ? snapshot?.advisor
        : undefined;
  const patchedPrompt = applied
    .toReversed()
    .map((id) => patches.get(id)?.after.prompt)
    .find((value): value is string => typeof value === 'string');
  const prompt = patchedPrompt ?? role?.prompt ?? null;
  const readsBrief = created.purpose === 'main';
  const skillRefs = (started?.harnesses?.[created.purpose]?.resources ?? []).filter(
    (resource) => resource.kind === 'skill' && resource.skillName,
  );
  const toolOf = new Map<string, { toolCallId: string; name: string }>();
  for (const tool of Object.values(projection?.toolCalls ?? {}))
    if (tool.resultRef && !projection?.artifacts[tool.resultRef] && !toolOf.has(tool.resultRef))
      toolOf.set(tool.resultRef, tool);
  const firstAt = new Map<string, number>();
  const out: RequestInputs[] = [];
  let previousTurn: Turn | null = null;
  prepared.forEach(({ request, compactions }, index) => {
    const no = index + 1;
    const observed =
      projection?.mode !== 'mock' &&
      projection?.modelProfiles?.[request.profile]?.auth !== 'mock' &&
      projection?.usage?.[executionId]?.kind !== 'external_acp';
    const record = observed ? recorded.get(request.modelCallId) : undefined;
    const payload = observed ? payloads.get(request.modelCallId) : undefined;
    const call = projection?.modelCalls[request.modelCallId];
    const provider =
      observed &&
      call?.executionId === executionId &&
      call.finished &&
      call.certainty === 'reported'
        ? call.usage
        : null;
    const written = call?.rawUsage?.cacheWrite;
    const cacheWrite =
      provider?.inputTokens != null &&
      typeof written === 'number' &&
      Number.isSafeInteger(written) &&
      written > 0 &&
      written <= provider.inputTokens &&
      (provider.cachedInputTokens == null ||
        written + provider.cachedInputTokens <= provider.inputTokens)
        ? written
        : null;
    const refs = request.inputArtifactVersionIds;
    const refSet = new Set(refs);
    const turn =
      record && (record.purpose === 'turn' || record.purpose === 'retry')
        ? { no, request, record, payload, provider, cacheWrite, compactions, refs: refSet }
        : null;
    const last =
      turn &&
      previousTurn &&
      previousTurn.request.profile === request.profile &&
      previousTurn.request.configRevision === request.configRevision &&
      previousTurn.record.runtime === record?.runtime
        ? previousTurn
        : null;
    const compared = last && turn ? compareTurns(last, turn) : null;
    if (!record || turn) previousTurn = turn;
    for (const id of request.directiveIds) if (!firstAt.has(id)) firstAt.set(id, no);
    const reported = payload?.skills !== undefined;
    const sent = new Map((payload?.skills ?? []).map((skill) => [skill.name, skill]));
    const read = new Map(
      reads
        .filter((item) => item.after < no)
        .map((item) => [`${item.name}:${item.resourceHash}:${item.path}`, item.bodyHash]),
    );
    const rows = skillRefs.map((resource) => {
      const name = resource.skillName ?? '';
      const body = sent.get(name)?.resourceHash === resource.hash ? sent.get(name) : undefined;
      const readHash = read.get(`${name}:${resource.hash}:${resource.entry}`);
      const state: SkillState = body
        ? 'sent'
        : readHash !== undefined
          ? reported
            ? 'read_absent'
            : 'read'
          : resource.skillMode === 'explicit'
            ? 'unlisted'
            : 'listed';
      return {
        library: resource.library === true,
        skill: {
          name,
          resourceHash: resource.hash,
          entry: resource.entry ?? null,
          state,
          bytes: body?.bytes ?? null,
          bodyHash: body?.bodyHash ?? readHash ?? null,
        } satisfies RequestSkill,
      };
    });
    const shown = rows.filter(
      (row) => !row.library || (row.skill.state !== 'listed' && row.skill.state !== 'unlisted'),
    );
    const before = new Set(last?.payload?.skills?.map((skill) => skill.name));
    const measured = usageOf(record, payload);
    const usage = measured?.usage;
    const known = (id: string) => !!projection?.artifacts[id] || toolOf.has(id);
    const section = (name: string) => record?.sections.find((item) => item.name === name);
    const project = section('corral_project_instructions');
    const file = project?.source === 'corral' ? project.projectInstructions : undefined;
    const hashes = (value: Recorded) =>
      new Map(value.sections.map((item) => [item.name, item.hash]));
    const changedSections = () => {
      if (!record || !last) return [];
      const then = hashes(last.record);
      const now = hashes(record);
      return [...new Set([...then.keys(), ...now.keys()])].filter(
        (name) => then.get(name) !== now.get(name),
      );
    };
    out.push({
      modelCallId: request.modelCallId,
      no,
      recorded: !!record,
      sent: !!payload,
      purpose: record?.purpose ?? null,
      instructions: {
        ...(file
          ? {
              project: {
                source: file.source,
                bytes: file.bytes,
                hash: file.hash,
                ...(file.imported ? { imported: file.imported } : {}),
                ...(project?.estimatedTokens !== undefined
                  ? { estimatedTokens: project.estimatedTokens }
                  : {}),
              },
            }
          : {}),
        request:
          readsBrief && snapshot && record?.purpose !== 'compaction'
            ? { text: snapshot.input.brief, bytes: bytesOf(snapshot.input.brief) }
            : null,
        role:
          prompt === null || !section('corral_identity')
            ? null
            : { text: prompt, bytes: bytesOf(prompt) },
        criteria:
          created?.criteriaVersionId && snapshot && section('corral_state')
            ? created.criteriaVersionId === started?.criteriaVersionId
              ? { lines: snapshot.input.criteria, changed: false }
              : { lines: [], changed: true }
            : null,
        directives: [...firstAt]
          .filter(([, since]) => since <= no)
          .map(([directiveId, since]) => ({
            directiveId,
            text: directives.get(directiveId)?.text ?? '',
            origin: directives.get(directiveId)?.origin ?? 'user',
            state:
              since === no
                ? ('first' as const)
                : record?.directiveIds.includes(directiveId)
                  ? ('carried' as const)
                  : ('absent' as const),
            since,
          })),
      },
      skills: shown.map((row) => row.skill),
      otherSkills: {
        count: rows.length - shown.length,
        indexBytes:
          record?.sections.find((item) => item.name === 'skills' && item.source === 'runtime')
            ?.bytes ?? null,
      },
      material: {
        versions: refs.filter((id) => !!projection?.artifacts[id]),
        toolResults: refs.flatMap((id) => {
          const tool = toolOf.get(id);
          return tool ? [{ toolCallId: tool.toolCallId, name: tool.name }] : [];
        }),
        texts: refs.filter((id) => !known(id) && id.startsWith('source_')).length,
        otherRefs: refs.filter((id) => !known(id) && !id.startsWith('source_')).length,
        conversationTurns:
          readsBrief && started?.conversation ? started.conversation.turns.length : null,
      },
      corral: (record?.sections ?? [])
        .filter(
          (item) =>
            !OWN_SECTIONS.has(item.name) &&
            item.source !== 'skill' &&
            !(item.name === 'skills' && item.source === 'runtime'),
        )
        .map((item) => ({ name: item.name, bytes: item.bytes })),
      toolOutputs: (payload?.toolOutputs ?? []).flatMap((output) => {
        const tool = projection?.toolCalls[output.toolCallId];
        return tool?.executionId === executionId &&
          tool.phase === 'finished' &&
          tool.resultRef &&
          refSet.has(tool.resultRef) &&
          !projection?.artifacts[tool.resultRef]
          ? [{ ...output, name: tool.name, resultRef: tool.resultRef }]
          : [];
      }),
      size: {
        usage: usage
          ? {
              coverage: usage.coverage,
              completeness: usage.completeness,
              usedTokens: usage.usedTokens,
              parts: usage.parts,
            }
          : null,
        stage: measured?.stage ?? null,
        assembledBytes: record?.contextBytes ?? null,
        sentBytes: payload?.payloadBytes ?? null,
        provider,
      },
      fresh: {
        skillBodies:
          no === 1 || last?.payload?.skills
            ? [...sent.keys()].filter((name) => !before.has(name))
            : [],
        versions: last
          ? refs.filter((id) => !!projection?.artifacts[id] && !last?.refs.has(id))
          : [],
        toolResults: last ? refs.filter((id) => toolOf.has(id) && !last?.refs.has(id)).length : 0,
      },
      changed:
        record && last
          ? {
              ...(last.no === no - 1 ? {} : { previousNo: last.no }),
              messagesDelta: compared?.messagesDelta ?? null,
              sections: changedSections(),
            }
          : null,
      ...(compared?.comparison ? { comparison: compared.comparison } : {}),
    });
  });
  return out;
}
