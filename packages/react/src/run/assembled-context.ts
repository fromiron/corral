export type AssembledPart =
  | { kind: 'text' | 'thinking'; text: string }
  | { kind: 'call'; name: string }
  | { kind: 'image' };

export interface AssembledMessage {
  key: string;
  role: 'user' | 'assistant' | 'toolResult' | 'other';
  toolName: string | null;
  parts: (AssembledPart & { key: string })[];
}

const ROLES = new Set(['user', 'assistant', 'toolResult']);

function part(value: unknown): AssembledPart[] {
  if (typeof value === 'string') return value ? [{ kind: 'text', text: value }] : [];
  if (!value || typeof value !== 'object') return [];
  const item = value as Record<string, unknown>;
  if (item.type === 'text' && typeof item.text === 'string')
    return [{ kind: 'text', text: item.text }];
  if (item.type === 'thinking' && typeof item.thinking === 'string' && item.thinking)
    return [{ kind: 'thinking', text: item.thinking }];
  if (item.type === 'toolCall' && typeof item.name === 'string')
    return [{ kind: 'call', name: item.name }];
  if (item.type === 'image') return [{ kind: 'image' }];
  return [];
}

export function assembledMessages(
  messages: readonly Record<string, unknown>[],
): AssembledMessage[] {
  return messages.map((message, index) => {
    const role =
      typeof message.role === 'string' && ROLES.has(message.role) ? message.role : 'other';
    const content = message.content;
    const parts = Array.isArray(content) ? content.flatMap(part) : part(content);
    return {
      key: String(index),
      role: role as AssembledMessage['role'],
      toolName: typeof message.toolName === 'string' ? message.toolName : null,
      parts: parts.map((item, at) => ({ ...item, key: `${index}.${at}` })),
    };
  });
}
