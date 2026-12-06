import type {
  ContextUsageSnapshot,
  CorralDefinition,
  EventPayload,
  ExternalTurnView,
  NormalizedUsage,
  RunEvent,
} from '@corral/contracts';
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
    request: { text: string; bytes: number } | null;
    role: { text: string; bytes: number } | null;
    step: { text: string | null; bytes: number } | null;
    criteria: { lines: string[]; changed: boolean } | null;
    directives: {
      directiveId: string;
      text: string;
      origin: 'user' | 'advice' | 'corral';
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
  size: {
    usage: Pick<ContextUsageSnapshot, 'coverage' | 'completeness' | 'usedTokens' | 'parts'> | null;
    stage: 'payload' | 'assembled' | null;
    assembledBytes: number | null;
    sentBytes: number | null;
    provider: NormalizedUsage | null;
  };
  fresh: { skillBodies: string[]; versions: string[]; toolResults: number };
  changed: { messagesDelta: number | null; sections: string[] } | null;
}

type Recorded = EventPayload<'model.request_recorded'>;
type Payload = EventPayload<'model.payload_recorded'>;
type Prepared = EventPayload<'model.request_prepared'>;

const bytesOf = (text: string) => new TextEncoder().encode(text).length;

const OWN_SECTIONS = new Set(['corral_identity', 'corral_step_instruction']);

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

const messagesOf = (measured: ReturnType<typeof usageOf>) =>
  measured?.usage.coverage === 'request' && measured.usage.completeness === 'complete'
    ? (measured.usage.parts.find((part) => part.category === 'messages')?.tokens ?? null)
    : null;

export function requestInputs(
  events: readonly RunEvent[],
  projection: RunProjection | null,
  definition: CorralDefinition | null,
  executionId: string,
): RequestInputs[] {
  let started: EventPayload<'run.started'> | null = null;
  let created: EventPayload<'execution.created'> | null = null;
  const directives = new Map<string, { text: string; origin: 'user' | 'advice' | 'corral' }>();
  const patches = new Map<string, EventPayload<'patch.committed'>>();
  const applied: string[] = [];
  const recorded = new Map<string, Recorded>();
  const payloads = new Map<string, Payload>();
  const prepared: Prepared[] = [];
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
        if (event.payload.kind === 'node_future') patches.set(event.payload.patchId, event.payload);
        break;
      case 'patch.activated':
        if ('executionId' in event.payload && event.payload.executionId === executionId)
          applied.push(event.payload.patchId);
        break;
      case 'model.request_recorded':
        recorded.set(event.payload.modelCallId, event.payload);
        break;
      case 'model.payload_recorded':
        payloads.set(event.payload.modelCallId, event.payload);
        break;
      case 'model.request_prepared':
        if (event.payload.executionId === executionId) prepared.push(event.payload);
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
  const node = definition?.nodes.find((item) => item.id === created?.nodeId);
  const roleId = node && 'roleId' in node ? node.roleId : null;
  const role = definition?.roles.find((item) => item.id === roleId);
  const patchedPrompt = applied
    .toReversed()
    .map((id) => patches.get(id)?.after.prompt)
    .find((value): value is string => typeof value === 'string');
  const prompt = patchedPrompt ?? role?.prompt ?? null;
  const stepText = node && 'stepInstruction' in node ? (node.stepInstruction ?? null) : null;
  const scheduled = !!node && 'invocation' in node && node.invocation === 'scheduled';
  const readsBrief =
    scheduled &&
    'inputBindings' in node &&
    !!node.inputBindings?.some(
      (binding) => binding.kind === 'run_input' && binding.name === 'brief',
    );
  const skillRefs = ((roleId ? started?.harnesses?.[roleId]?.resources : undefined) ?? []).filter(
    (resource) => resource.kind === 'skill' && resource.skillName,
  );
  const toolOf = new Map<string, { toolCallId: string; name: string }>();
  for (const tool of Object.values(projection?.toolCalls ?? {}))
    if (tool.resultRef && !projection?.artifacts[tool.resultRef] && !toolOf.has(tool.resultRef))
      toolOf.set(tool.resultRef, tool);
  const firstAt = new Map<string, number>();
  const out: RequestInputs[] = [];
  let last: { record: Recorded; payload: Payload | undefined; refs: Set<string> } | null = null;
  prepared.forEach((request, index) => {
    const no = index + 1;
    const record = recorded.get(request.modelCallId);
    const payload = payloads.get(request.modelCallId);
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
    const before = new Set((last?.payload?.skills ?? []).map((skill) => skill.name));
    const measured = usageOf(record, payload);
    const usage = measured?.usage;
    const refs = request.inputArtifactVersionIds;
    const known = (id: string) => !!projection?.artifacts[id] || toolOf.has(id);
    const section = (name: string) => record?.sections.find((item) => item.name === name);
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
    const messages = messagesOf(measured);
    const earlier = last ? messagesOf(usageOf(last.record, last.payload)) : null;
    out.push({
      modelCallId: request.modelCallId,
      no,
      recorded: !!record,
      sent: !!payload,
      purpose: record?.purpose ?? null,
      instructions: {
        request:
          readsBrief && definition && record?.purpose !== 'compaction'
            ? { text: definition.input.brief, bytes: bytesOf(definition.input.brief) }
            : null,
        role:
          prompt === null || !section('corral_identity')
            ? null
            : { text: prompt, bytes: bytesOf(prompt) },
        step: section('corral_step_instruction')
          ? { text: stepText, bytes: stepText === null ? 0 : bytesOf(stepText) }
          : null,
        criteria:
          created?.criteriaVersionId && definition && section('corral_state')
            ? created.criteriaVersionId === started?.criteriaVersionId
              ? { lines: definition.input.criteria, changed: false }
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
        provider: projection?.modelCalls[request.modelCallId]?.usage ?? null,
      },
      fresh: {
        skillBodies: [...sent.keys()].filter((name) => !before.has(name)),
        versions: last
          ? refs.filter((id) => !!projection?.artifacts[id] && !last?.refs.has(id))
          : [],
        toolResults: last ? refs.filter((id) => toolOf.has(id) && !last?.refs.has(id)).length : 0,
      },
      changed:
        record && last
          ? {
              messagesDelta: messages !== null && earlier !== null ? messages - earlier : null,
              sections: changedSections(),
            }
          : null,
    });
    if (record) last = { record, payload, refs: new Set(refs) };
  });
  return out;
}
