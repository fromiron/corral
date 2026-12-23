import type { ExternalCollaboration } from '@corral/contracts';
import type { childDetails } from './child-detail.ts';
import { unknownRecord } from './client-policy.ts';

type Participant = Extract<ExternalCollaboration, { kind: 'agent' }>;
export type ChildSessions = Map<string, { parent: string; origin: Participant['origin'] }>;
type Fields = Record<string, unknown>;
type Call = {
  name: string;
  parent?: string;
  source?: number;
  status?: string;
  recipient?: string;
  child?: string;
  reported?: boolean;
};
const id = (value: unknown) => (typeof value === 'string' && value.trim() ? value : undefined);

function workState(update: Fields): Participant['state'] {
  if (update.state === 'running') return 'running';
  if (update.state === 'requires_action') return 'waiting';
  if (update.state !== 'idle') return 'unknown';
  switch (update.stopReason) {
    case 'end_turn':
      return 'completed';
    case 'cancelled':
      return 'cancelled';
    case 'error':
    case 'refusal':
    case 'max_tokens':
    case 'max_turn_requests':
      return 'failed';
    default:
      return 'idle';
  }
}

function toolState(status?: string): Participant['state'] {
  switch (status) {
    case 'in_progress':
      return 'running';
    case 'completed':
      return 'completed';
    case 'failed':
      return 'failed';
    case 'cancelled':
      return 'cancelled';
    default:
      return 'unknown';
  }
}

type Emit = (report: ExternalCollaboration) => void;
type Delivery = { source: number; target: number; peer: string | undefined };
const messageFields = [
  'senderSessionId',
  'recipientSessionId',
  'senderMessageId',
  'recipientMessageId',
] as const;
type View = Partial<Record<(typeof messageFields)[number], string | undefined>>;

function messageIndex(
  known: (session: string) => boolean,
  include: (session: string) => number | undefined,
  emit: Emit,
) {
  const views = new Map<string, View>();
  const deliveries = new Map<string, Delivery>();
  const totals = new Map<string, number>();
  const refresh = ({ source, target }: Delivery) => {
    const seen = new Set<string>();
    let count = 0;
    for (const [key, delivery] of deliveries) {
      if (delivery.source !== source || delivery.target !== target) continue;
      const { peer } = delivery;
      if (!seen.has(key) && !(peer && seen.has(peer))) count++;
      seen.add(key);
      if (peer) seen.add(peer);
    }
    const pair = `${source}>${target}`;
    if ((totals.get(pair) ?? 0) === count) return;
    totals.set(pair, count);
    emit({ kind: 'message', source, target, count });
  };
  const record = (key: string, delivery: Delivery | undefined) => {
    const prior = deliveries.get(key);
    if (delivery) deliveries.set(key, delivery);
    else deliveries.delete(key);
    if (
      prior &&
      (!delivery || prior.source !== delivery.source || prior.target !== delivery.target)
    )
      refresh(prior);
    if (delivery) refresh(delivery);
  };
  const resolve = (owner: string, view: View): Delivery | undefined => {
    const {
      senderSessionId: from,
      recipientSessionId: to,
      senderMessageId,
      recipientMessageId,
    } = view;
    if (
      !from ||
      !to ||
      from === to ||
      (owner !== from && owner !== to) ||
      !known(from) ||
      !known(to)
    )
      return;
    const source = include(from);
    const target = include(to);
    if (source === undefined || target === undefined) return;
    const peer =
      owner === from
        ? recipientMessageId && JSON.stringify([to, recipientMessageId])
        : senderMessageId && JSON.stringify([from, senderMessageId]);
    return { source, target, peer };
  };
  return {
    tool(key: string, source: number, target: number) {
      record(`tool:${key}`, { source, target, peer: undefined });
    },
    update(owner: string, update: Fields) {
      const message = id(update.messageId);
      if (!message || !known(owner)) return;
      const key = JSON.stringify([owner, message]);
      if (update.sessionUpdate === 'session_message_chunk') return deliveries.get(key);
      const view = views.get(key) ?? {};
      for (const field of messageFields) if (field in update) view[field] = id(update[field]);
      views.set(key, view);
      const delivery = resolve(owner, view);
      record(key, delivery);
      return delivery;
    },
  };
}

export function observeCollaboration(children: ChildSessions, emit: Emit) {
  const sessions = new Map<string, number>();
  const agents = new Map<number, Participant>();
  const launches = new Map<string, number>();
  const calls = new Map<string, Call>();
  const publish = (
    agent: number,
    parent: number,
    origin: Participant['origin'],
    state: Participant['state'],
  ) => {
    const prior = agents.get(agent);
    if (prior && (prior.parent !== parent || (prior.state === state && prior.origin === origin)))
      return;
    const report: Participant = { kind: 'agent', agent, parent, origin, state };
    agents.set(agent, report);
    emit(report);
  };
  const include = (
    session: string,
    state: Participant['state'] = 'unknown',
  ): number | undefined => {
    const current = sessions.get(session);
    if (current !== undefined) return current;
    const known = children.get(session);
    if (!known) return;
    const parent = include(known.parent);
    if (parent === undefined) return;
    const agent = agents.size + 1;
    sessions.set(session, agent);
    publish(agent, parent, known.origin, state);
    return agent;
  };
  const messages = messageIndex(
    (session) => sessions.has(session) || children.has(session),
    include,
    emit,
  );
  const activeParent = (owner: number, parent: string) => {
    const key = JSON.stringify([owner, parent]);
    const prior = launches.get(key);
    if (prior) return prior;
    const call = calls.get(key);
    if (
      !call ||
      call.source === undefined ||
      !['Skill', 'Task', 'Agent'].includes(call.name) ||
      (call.status !== 'pending' && call.status !== 'in_progress')
    )
      return;
    const agent = agents.size + 1;
    launches.set(key, agent);
    publish(agent, call.source, call.name === 'Skill' ? 'skill' : 'agent', 'running');
    return agent;
  };
  const tool = (owner: number, update: Fields, flat: boolean) => {
    const toolId = id(update.toolCallId);
    if (!toolId) return;
    const key = JSON.stringify([owner, toolId]);
    const meta = unknownRecord(update._meta);
    if (meta?.toolNotRun) {
      calls.delete(key);
      return;
    }
    const info = unknownRecord(meta?.claudeCode);
    const grok = unknownRecord(meta?.['x.ai/tool']);
    const name =
      grok?.kind === 'task' && grok.namespace === 'grok_build' && grok.name === 'spawn_subagent'
        ? grok.name
        : id(info?.toolName);
    const call: Call = calls.get(key) ?? { name: name ?? '' };
    if (call.status === 'failed' || call.status === 'cancelled') return;
    const tracked = ['Agent', 'Task', 'Skill', 'SendMessage', 'spawn_subagent'].includes(call.name);
    if (!tracked && !info?.parentToolUseId) return;
    if (name && name !== call.name) return;
    const parent = id(info?.parentToolUseId);
    if (parent) call.parent = parent;
    if (typeof update.status === 'string') call.status = update.status;
    if (update.rawInput !== undefined)
      call.recipient = id(unknownRecord(update.rawInput)?.to) ?? '';
    if (Array.isArray(update.content)) {
      const link = update.content.map(unknownRecord).find((entry) => entry?.type === 'session');
      if (link && id(link.sessionId)) call.child = String(link.sessionId);
    }
    const source = flat && call.parent ? activeParent(owner, call.parent) : owner;
    if (source === undefined || !tracked || (call.source !== undefined && call.source !== source))
      return;
    call.source = source;
    calls.set(key, call);
    const target = call.child ? include(call.child) : undefined;
    if (call.name === 'SendMessage') {
      const recipient = call.recipient === 'main' ? 0 : target;
      if (
        call.status === 'completed' &&
        !call.reported &&
        recipient !== undefined &&
        source !== recipient
      ) {
        call.reported = true;
        messages.tool(key, source, recipient);
      }
      return;
    }
    if (target && call.name === 'Skill') {
      const prior = agents.get(target);
      if (prior?.parent === source) {
        const child = call.child && children.get(call.child);
        if (child) child.origin = 'skill';
        publish(target, source, 'skill', prior.state);
      }
      return;
    }
    if (!flat) return;
    if (call.name === 'spawn_subagent') {
      const result = unknownRecord(update.rawOutput);
      if (call.status !== 'completed' || result?.type !== 'SubagentCompleted') return;
      const subagent = id(result.subagent_id);
      const launch = subagent ? JSON.stringify([owner, 'grok', subagent]) : key;
      if (launches.has(launch)) return;
      const agent = agents.size + 1;
      launches.set(launch, agent);
      publish(agent, source, 'agent', 'completed');
      return;
    }
    const existing = launches.get(key);
    const state = toolState(call.status);
    if (state === 'unknown') return;
    if (!existing && (call.name === 'Skill' || (state !== 'running' && state !== 'completed')))
      return;
    const agent = existing ?? agents.size + 1;
    launches.set(key, agent);
    publish(agent, source, call.name === 'Skill' ? 'skill' : 'agent', state);
  };
  return (
    root: string,
    addressed: unknown,
    update: Fields,
    flat: boolean,
    details?: ReturnType<typeof childDetails>,
  ) => {
    sessions.set(root, 0);
    const address = id(addressed);
    if (!address) return;
    if (
      update.sessionUpdate === 'session_message' ||
      update.sessionUpdate === 'session_message_chunk'
    ) {
      const delivery = messages.update(address, update);
      const owner = sessions.get(address);
      if (owner !== undefined) {
        const target =
          delivery && agents.get(delivery.target)?.parent === delivery.source
            ? delivery.target
            : undefined;
        details?.message(owner, target, update);
      }
      return;
    }
    if (
      update.sessionUpdate === 'state_update' &&
      (update.state === 'running' || update.state === 'requires_action')
    )
      include(address, workState(update));
    if (
      update.sessionUpdate === 'subagent_update' ||
      update.sessionUpdate === 'tool_call' ||
      update.sessionUpdate === 'tool_call_update'
    )
      include(address);
    const owner = sessions.get(address);
    if (owner === undefined) return;
    switch (update.sessionUpdate) {
      case 'subagent_update': {
        const child = id(update.sessionId);
        if (!child || child === root) return;
        const known = children.get(child);
        if (known && known.parent !== address) return;
        if (!known) children.set(child, { parent: address, origin: 'agent' });
        const agent = sessions.get(child) ?? agents.size + 1;
        const prior = agents.get(agent);
        sessions.set(child, agent);
        const state =
          update.state === undefined
            ? (prior?.state ?? 'unknown')
            : workState(unknownRecord(update.state) ?? {});
        publish(agent, owner, known?.origin ?? 'agent', state);
        details?.include(agent)?.state(state, update.prompt ?? unknownRecord(update._meta)?.prompt);
        break;
      }
      case 'state_update': {
        const prior = agents.get(owner);
        if (prior) {
          const state = workState(update);
          publish(owner, prior.parent, prior.origin, state);
          if (state === 'running' || state === 'waiting') details?.include(owner);
          details?.get(owner)?.state(state);
        }
        break;
      }
      case 'tool_call':
      case 'tool_call_update':
        tool(owner, update, flat);
        details?.get(owner)?.update(update);
        break;
      default:
        details?.get(owner)?.update(update);
    }
  };
}
