import type {
  ContextUsageSnapshot,
  CorralDefinition,
  EventPayload,
  NormalizedUsage,
  RunEvent,
} from '@corral/contracts';
import type { RunProjection } from '@corral/core';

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
  instructions: {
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
  material: { versions: string[]; otherRefs: number; conversationTurns: number | null };
  corral: { name: string; bytes: number }[];
  size: {
    usage: Pick<ContextUsageSnapshot, 'coverage' | 'completeness' | 'usedTokens' | 'parts'> | null;
    assembledBytes: number | null;
    sentBytes: number | null;
    provider: NormalizedUsage | null;
  };
  fresh: { skillBodies: number };
  changed: { messagesDelta: number | null; sections: string[] } | null;
}

type Recorded = EventPayload<'model.request_recorded'>;
type Payload = EventPayload<'model.payload_recorded'>;
type Prepared = EventPayload<'model.request_prepared'>;

const bytesOf = (text: string) => new TextEncoder().encode(text).length;

const OWN_SECTIONS = new Set(['corral_identity', 'corral_step_instruction']);

function usageOf(recorded: Recorded | undefined, payload: Payload | undefined) {
  if (payload?.contextUsage) return payload.contextUsage;
  const assembled = recorded?.contextUsage;
  if (!assembled) return null;
  return assembled.completeness === 'complete'
    ? { ...assembled, completeness: 'partial' as const }
    : assembled;
}

const messagesOf = (usage: ReturnType<typeof usageOf>) =>
  usage?.coverage === 'request' && usage.completeness === 'complete'
    ? (usage.parts.find((part) => part.category === 'messages')?.tokens ?? null)
    : null;

/** docs/specs/features/request-inputs.md */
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
  const reads: { name: string; resourceHash: string; after: number }[] = [];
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
            after: prepared.length,
          });
        break;
    }
  }
  if (!created) return [];
  const node = definition?.nodes.find((item) => item.id === created?.nodeId);
  const roleId = node && 'roleId' in node ? node.roleId : null;
  const role = definition?.roles.find((item) => item.id === roleId);
  const patched = (key: 'prompt' | 'stepInstruction') => {
    for (const id of applied.toReversed()) {
      const value = patches.get(id)?.after[key];
      if (typeof value === 'string') return value;
    }
    return null;
  };
  const prompt = patched('prompt') ?? role?.prompt ?? null;
  const stepText =
    patched('stepInstruction') ??
    (node && 'stepInstruction' in node ? (node.stepInstruction ?? null) : null);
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
  const firstAt = new Map<string, number>();
  const out: RequestInputs[] = [];
  let last: { record: Recorded; payload: Payload | undefined } | null = null;
  prepared.forEach((request, index) => {
    const no = index + 1;
    const record = recorded.get(request.modelCallId);
    const payload = payloads.get(request.modelCallId);
    for (const id of request.directiveIds) if (!firstAt.has(id)) firstAt.set(id, no);
    const sent = new Map((payload?.skills ?? []).map((skill) => [skill.name, skill]));
    const read = new Set(
      reads.filter((item) => item.after < no).map((item) => `${item.name}:${item.resourceHash}`),
    );
    const stateOf = (name: string, hash: string, mode: string | undefined): SkillState =>
      payload && sent.get(name)?.resourceHash === hash
        ? 'sent'
        : read.has(`${name}:${hash}`)
          ? payload
            ? 'read_absent'
            : 'read'
          : mode === 'explicit'
            ? 'unlisted'
            : 'listed';
    const rows = skillRefs.map((resource) => {
      const name = resource.skillName ?? '';
      const state = stateOf(name, resource.hash, resource.skillMode);
      return {
        library: resource.library === true,
        skill: {
          name,
          resourceHash: resource.hash,
          entry: resource.entry ?? null,
          state,
          bytes: state === 'sent' ? (sent.get(name)?.bytes ?? null) : null,
          bodyHash: state === 'sent' ? (sent.get(name)?.bodyHash ?? null) : null,
        } satisfies RequestSkill,
      };
    });
    const shown = rows.filter(
      (row) => !row.library || (row.skill.state !== 'listed' && row.skill.state !== 'unlisted'),
    );
    const before = new Set((last?.payload?.skills ?? []).map((skill) => skill.name));
    const usage = usageOf(record, payload);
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
    const messages = messagesOf(usage);
    const earlier = last ? messagesOf(usageOf(last.record, last.payload)) : null;
    out.push({
      modelCallId: request.modelCallId,
      no,
      recorded: !!record,
      sent: !!payload,
      instructions: {
        role: prompt === null ? null : { text: prompt, bytes: bytesOf(prompt) },
        step: section('corral_step_instruction')
          ? { text: stepText, bytes: stepText === null ? 0 : bytesOf(stepText) }
          : null,
        criteria:
          created?.criteriaVersionId && definition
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
        versions: request.inputArtifactVersionIds.filter((id) => !!projection?.artifacts[id]),
        otherRefs: request.inputArtifactVersionIds.filter((id) => !projection?.artifacts[id])
          .length,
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
        assembledBytes: record?.contextBytes ?? null,
        sentBytes: payload?.payloadBytes ?? null,
        provider: projection?.modelCalls[request.modelCallId]?.usage ?? null,
      },
      fresh: {
        skillBodies: [...sent.keys()].filter((name) => !before.has(name)).length,
      },
      changed:
        record && last
          ? {
              messagesDelta: messages !== null && earlier !== null ? messages - earlier : null,
              sections: changedSections(),
            }
          : null,
    });
    if (record) last = { record, payload };
  });
  return out;
}
