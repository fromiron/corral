import {
  EXTERNAL_AGENT_LIMIT,
  EXTERNAL_TEXT_LIMIT,
  EXTERNAL_TOOL_LIMIT,
  type ExternalAgentDetail,
} from '@corral/contracts';
import { unknownRecord } from './client-policy.ts';
import { externalToolKind } from './runtime-model.ts';

type Fields = Record<string, unknown>;
type Tool = ExternalAgentDetail['tools']['items'][number];
type Text = ExternalAgentDetail['task'];
const MESSAGE_LIMIT = 128;
const ID_LIMIT = 512;

function contentText(value: unknown, prior: Text = null): Text {
  if (prior?.truncated) return prior;
  let text = prior?.text ?? '';
  for (const item of Array.isArray(value) ? value : [value]) {
    const block = unknownRecord(item);
    const part = typeof item === 'string' ? item : block?.type === 'text' ? block.text : null;
    if (typeof part !== 'string') continue;
    text += part.slice(0, EXTERNAL_TEXT_LIMIT + 1 - text.length);
    if (text.length > EXTERNAL_TEXT_LIMIT)
      return {
        text: text.slice(0, EXTERNAL_TEXT_LIMIT).replace(/[\uD800-\uDBFF]$/, ''),
        truncated: true,
      };
  }
  return text ? { text, truncated: false } : null;
}

function latestMessage() {
  const seen = new Set<string>();
  let current: string | undefined;
  let value: Text = null;
  return {
    update(id: string, content: unknown, chunk: boolean, initial: Text = null) {
      if (current !== id) {
        if (seen.has(id)) return;
        const oldest = seen.values().next().value;
        if (seen.size >= MESSAGE_LIMIT && oldest !== undefined) seen.delete(oldest);
        seen.add(id);
        current = id;
        value = initial;
      }
      if (content !== undefined) value = contentText(content, chunk ? value : null);
    },
    withdraw(id: string) {
      if (id === current) value = null;
    },
    get value() {
      return value;
    },
  };
}

function childReport() {
  let task = latestMessage();
  let reply = latestMessage();
  const tools = new Map<string, Tool>();
  let truncated = false;
  let closed = false;
  return {
    state(state: string, prompt?: unknown) {
      if (closed && (state === 'running' || state === 'waiting')) {
        closed = false;
        task = latestMessage();
        reply = latestMessage();
        tools.clear();
        truncated = false;
      }
      if (closed) return;
      if (prompt !== undefined) task.update('prompt', prompt, false);
      closed = ['idle', 'completed', 'failed', 'cancelled'].includes(state);
    },
    request(key: string, update: Fields, pending: Text) {
      if (closed) return;
      if (pending || update.content !== undefined)
        task.update(key, update.content, update.sessionUpdate === 'session_message_chunk', pending);
    },
    withdraw(key: string) {
      if (!closed) task.withdraw(key);
    },
    update(update: Fields) {
      if (closed) return;
      const { sessionUpdate, messageId, toolCallId, kind, status } = update;
      switch (sessionUpdate) {
        case 'user_message':
        case 'user_message_chunk':
        case 'agent_message':
        case 'agent_message_chunk': {
          if (typeof messageId !== 'string' || !messageId || messageId.length > ID_LIMIT) return;
          const message = sessionUpdate.startsWith('user') ? task : reply;
          message.update(`message:${messageId}`, update.content, sessionUpdate.endsWith('_chunk'));
          break;
        }
        case 'tool_call':
        case 'tool_call_update': {
          if (typeof toolCallId !== 'string' || !toolCallId || toolCallId.length > ID_LIMIT) return;
          if (unknownRecord(update._meta)?.toolNotRun) {
            tools.delete(toolCallId);
            return;
          }
          const prior = tools.get(toolCallId);
          if (!prior && tools.size >= EXTERNAL_TOOL_LIMIT) {
            truncated = true;
            return;
          }
          tools.set(toolCallId, {
            kind: typeof kind === 'string' ? externalToolKind(kind) : (prior?.kind ?? 'other'),
            status:
              status === 'completed' ||
              status === 'failed' ||
              status === 'cancelled' ||
              status === 'pending' ||
              status === 'in_progress'
                ? status
                : (prior?.status ?? 'unknown'),
          });
        }
      }
    },
    detail(): ExternalAgentDetail | null {
      if (!task.value && !reply.value && !tools.size) return null;
      return {
        authority: 'driver_reported',
        task: task.value,
        reply: reply.value,
        tools: { items: [...tools.values()], truncated },
      };
    },
  };
}

export function childDetails() {
  const reports = new Map<number, ReturnType<typeof childReport>>();
  const addresses = new Map<string, { sender: boolean; recipient: boolean; pending: Text }>();
  return {
    include(agent: number) {
      if (agent < 1 || agent > EXTERNAL_AGENT_LIMIT) return;
      const child = reports.get(agent) ?? childReport();
      reports.set(agent, child);
      return child;
    },
    get: (agent: number) => reports.get(agent),
    message(owner: number, target: number | undefined, update: Fields) {
      if (
        typeof update.messageId !== 'string' ||
        !update.messageId ||
        update.messageId.length > ID_LIMIT
      )
        return;
      const key = JSON.stringify([owner, update.messageId]);
      const address = addresses.get(key) ?? { sender: false, recipient: false, pending: null };
      if (update.sessionUpdate === 'session_message') {
        if ('senderSessionId' in update) address.sender = !!update.senderSessionId;
        if ('recipientSessionId' in update) address.recipient = !!update.recipientSessionId;
      }
      const oldest = addresses.keys().next().value;
      if (addresses.size >= MESSAGE_LIMIT && oldest !== undefined && !addresses.has(key))
        addresses.delete(oldest);
      addresses.set(key, address);
      const linked = address.sender && address.recipient ? target : undefined;
      for (const [agent, report] of reports) if (agent !== linked) report.withdraw(key);
      if (linked !== undefined) {
        this.include(linked)?.request(key, update, address.pending);
        address.pending = null;
      } else if (
        update.recipientSessionId === null ||
        update.senderSessionId === null ||
        (address.sender && address.recipient)
      ) {
        address.pending = null;
      } else if (update.content !== undefined) {
        address.pending = contentText(
          update.content,
          update.sessionUpdate === 'session_message_chunk' ? address.pending : null,
        );
      }
    },
    *entries() {
      for (const [agent, child] of reports) {
        const detail = child.detail();
        if (detail) yield [agent, detail] as const;
      }
    },
  };
}
