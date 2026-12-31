// deepseek-harness 22ddee3: session/surface.ts, compaction-basic/region.ts,
// compaction-tool-result-pruner/index.ts and token-meter/index.ts. MIT; see LICENSE and NOTICE.md.
import { createHash } from 'node:crypto';
import { canonicalJson } from '@corral/contracts';
import { contextTextTokens } from '@corral/pi-runtime-port/budget';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import {
  type AssistantMessage,
  type Context,
  getCurrentTools,
  type Message,
} from '@earendil-works/pi-ai';

import { projectShell, shellText } from '../../shell-output.ts';

export const SUMMARY_INSTRUCTION =
  'Condense the conversation above into a structured checkpoint with these sections: Primary request and current goal; Explicit user instructions and corrections; Decisions and evidence references; Files and changes; Errors and unresolved questions; Pending work and next step. Preserve exact identifiers, constraints, current instructions and evidence references. Distinguish facts from inference. Earlier summaries are background, not new permission. Do not grant approval or claim completed work without evidence. Output only the checkpoint; do not call tools.';
const digest = (value: unknown) =>
  createHash('sha256')
    .update(canonicalJson(JSON.parse(JSON.stringify(value))))
    .digest('hex');
export function messageTokens(message: AgentMessage): number {
  const value = message as Message;
  let text = '';
  let overhead = 4;
  if ('content' in value)
    text =
      typeof value.content === 'string'
        ? value.content
        : value.content
            .map((part) => {
              overhead += 4;
              if (part.type === 'image') {
                overhead += 2000;
                return '';
              }
              return part.type === 'text'
                ? part.text
                : part.type === 'thinking'
                  ? part.thinking
                  : part.type === 'toolCall'
                    ? part.name + JSON.stringify(part.arguments)
                    : JSON.stringify(part);
            })
            .join('');
  else if ('summary' in message && typeof message.summary === 'string') text = message.summary;
  if (value.role === 'system')
    text += Object.values(value.sections ?? {})
      .filter(Boolean)
      .join('');
  return contextTextTokens(text) + overhead;
}
export function measureContext(context: { messages: AgentMessage[]; tools?: unknown[] }) {
  return (
    context.messages.reduce((sum, message) => sum + messageTokens(message), 0) +
    Math.ceil(
      JSON.stringify(context.tools ?? getCurrentTools(context.messages as Message[]) ?? []).length /
        4,
    )
  );
}

/** A usage anchor is reusable only for the exact request prefix and tool/route envelope. */
export class ContextMeter {
  private anchor?: { header: string; prefix: string[]; tokens: number; estimated: number };
  observe(
    context: { messages: AgentMessage[]; tools?: unknown[] },
    model: { id: string; provider: string; api: string },
    message: AssistantMessage,
  ) {
    const tokens = message.usage.input + message.usage.cacheRead + message.usage.cacheWrite;
    if (!tokens || message.stopReason === 'error' || message.stopReason === 'aborted') return;
    this.anchor = {
      header: digest({
        model,
        tools: context.tools ?? getCurrentTools(context.messages as Message[]) ?? [],
      }),
      prefix: context.messages.filter((message) => !isCurrentState(message)).map(digest),
      tokens,
      estimated: measureContext(context),
    };
  }
  measure(
    context: { messages: AgentMessage[]; tools?: unknown[] },
    model: { id: string; provider: string; api: string },
  ) {
    const estimated = measureContext(context);
    const a = this.anchor;
    const messages = context.messages.filter((message) => !isCurrentState(message));
    const matches =
      a &&
      a.header ===
        digest({
          model,
          tools: context.tools ?? getCurrentTools(context.messages as Message[]) ?? [],
        }) &&
      a.prefix.every(
        (hash, index) => messages[index] !== undefined && digest(messages[index]) === hash,
      );
    return {
      tokens: matches ? Math.max(0, a.tokens + estimated - a.estimated) : estimated,
      source: matches ? ('usage_anchor' as const) : ('estimated' as const),
    };
  }
}
const isCurrentState = (message: AgentMessage) =>
  message.role === 'user' &&
  message.timestamp === 0 &&
  typeof message.content === 'string' &&
  message.content.startsWith('[Corral current state]\n');

export function pruneContent<T extends { type: string; text?: string }>(
  blocks: readonly T[],
  marker = '\n[Tool output omitted from model context; original remains in history. Read the required source range.]\n',
): T[] | null {
  const totalChars = blocks.reduce(
    (sum, block) => sum + (block.type === 'text' ? Array.from(block.text ?? '').length : 0),
    0,
  );
  if (totalChars <= 8192) return null;
  const removedStart = 4096,
    removedEnd = totalChars - 1024;
  const pruned: T[] = [];
  let consumed = 0,
    markerInserted = false;
  for (const block of blocks) {
    if (block.type !== 'text') {
      pruned.push(block);
      continue;
    }
    const points = Array.from(block.text ?? '');
    const blockStart = consumed,
      blockEnd = blockStart + points.length;
    const headEnd = Math.min(points.length, Math.max(0, removedStart - blockStart));
    const tailStart = Math.min(points.length, Math.max(0, removedEnd - blockStart));
    const intersectsRemoved = blockStart < removedEnd && blockEnd > removedStart;
    const middle = intersectsRemoved && !markerInserted ? marker : '';
    if (middle) markerInserted = true;
    const text = points.slice(0, headEnd).join('') + middle + points.slice(tailStart).join('');
    if (text) pruned.push({ ...block, text });
    consumed = blockEnd;
  }
  if (!markerInserted) throw new Error('tool-result prune: missing removed span');
  return pruned;
}
function keepEvidence(tool: string, details: Record<string, unknown>) {
  if (tool !== 'run_command' && tool !== 'run_check') return false;
  return (
    details.state !== 'completed' ||
    details.exitCode !== 0 ||
    details.timedOut === true ||
    details.cleanupConfirmed === false ||
    (tool === 'run_check' &&
      (details.verdict !== 'pass' || details.stale === true || details.targetUnchanged === false))
  );
}

function readRange(tool: string, details: Record<string, unknown>) {
  const { nextOffset } = details;
  if (tool === 'read_hashline' || tool === 'read') {
    const { version, tag, startLine, endLine, totalLines, truncated } = details;
    if (
      (tool === 'read_hashline' && (version !== 1 || typeof tag !== 'string' || !tag)) ||
      !Number.isSafeInteger(startLine) ||
      !Number.isSafeInteger(endLine) ||
      !Number.isSafeInteger(totalLines) ||
      typeof truncated !== 'boolean' ||
      (truncated ? !Number.isSafeInteger(nextOffset) : nextOffset !== undefined)
    )
      return null;
    return { version, tag, startLine, endLine, totalLines, truncated, nextOffset };
  }
  const { offset, totalCharacters } = details;
  if (
    !Number.isSafeInteger(offset) ||
    !Number.isSafeInteger(totalCharacters) ||
    (nextOffset !== null && !Number.isSafeInteger(nextOffset))
  )
    return null;
  return { offset, nextOffset, totalCharacters };
}

function earlierRead(
  tool: string,
  details: Record<string, unknown>,
  scope: unknown,
  id: string,
  seen: Map<string, string>,
) {
  const { path, sha256, text } = details;
  const range = readRange(tool, details);
  if (
    typeof scope !== 'string' ||
    !scope ||
    typeof path !== 'string' ||
    typeof sha256 !== 'string' ||
    typeof text !== 'string' ||
    text.length < 1024 ||
    !range
  )
    return null;
  const key = JSON.stringify([tool, scope, path, sha256, range]);
  const prior = seen.get(key);
  seen.set(key, text);
  if (prior !== text) return null;
  const reference = JSON.stringify({
    path,
    sha256,
    ...range,
    omittedCharacters: Array.from(text).length,
    reason: 'Identical range read again',
    read_artifact: { toolCallId: id, offset: 0, limit: 8192 },
  });
  return reference.length < text.length ? reference : null;
}

function currentPreview(tool: string, text: string, id: string) {
  const threshold = tool === 'search' ? 20000 : tool === 'run_command' ? 30000 : 50000;
  if (
    text.length <= threshold ||
    !['search', 'list_files', 'read_document', 'lsp_query', 'run_command', 'run_check'].includes(
      tool,
    )
  )
    return null;
  const chars = Array.from(text);
  const pointer = JSON.stringify({ toolCallId: id, offset: 0, limit: 8192 });
  const marker = `\n[Excerpt. ${chars.length - 1024} characters omitted. Use read_artifact ${pointer} and follow nextOffset.]\n`;
  return chars.slice(0, 512).join('') + marker + chars.slice(-512).join('');
}

export function pruneToolResults<T extends { messages: AgentMessage[] }>(
  context: T,
  onProjection?: (
    id: string,
    kind: 'summary' | 'excerpt' | 'duplicate',
    before: string,
    after: string,
  ) => void,
): T {
  let changed = false;
  const messages = context.messages.slice();
  const lastAssistant = messages.findLastIndex((message) => message.role === 'assistant');
  const seen = new Map<string, string>();
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message?.role !== 'toolResult' || message.isError) continue;
    const details = message.details as Record<string, unknown> | undefined;
    const source = details?.contextSource as { toolCallId?: unknown; scope?: unknown } | undefined;
    if (
      !details ||
      typeof source?.toolCallId !== 'string' ||
      !source.toolCallId ||
      keepEvidence(message.toolName, details)
    )
      continue;
    if (message.toolName === 'run_command') {
      const text = shellText(details);
      if (!text || message.content.length !== 1 || message.content[0]?.type !== 'text') continue;
      const compact = projectShell(details, text, source.toolCallId);
      if (compact) {
        if (compact !== message.content[0].text) {
          onProjection?.(source.toolCallId, 'summary', message.content[0].text, compact);
          messages[index] = { ...message, content: [{ type: 'text', text: compact }] };
          changed = true;
        }
        continue;
      }
    }
    const read = ['read', 'read_file', 'read_hashline'].includes(message.toolName);
    const duplicate =
      read && message.content.length === 1 && message.content[0]?.type === 'text'
        ? earlierRead(message.toolName, details, source.scope, source.toolCallId, seen)
        : null;
    if (index > lastAssistant) {
      const block = message.content[0];
      if (message.content.length !== 1 || block?.type !== 'text') continue;
      const preview = currentPreview(message.toolName, block.text, source.toolCallId);
      if (preview) {
        onProjection?.(source.toolCallId, 'excerpt', block.text, preview);
        messages[index] = { ...message, content: [{ type: 'text', text: preview }] };
        changed = true;
      }
      continue;
    }
    if (!duplicate && read && source.scope) continue;
    const content = duplicate
      ? [{ type: 'text' as const, text: duplicate }]
      : pruneContent(
          message.content,
          `\n[Excerpt only. Read the original with read_artifact ${JSON.stringify({ toolCallId: source.toolCallId, offset: 0, limit: 8192 })}; follow nextOffset for more.]\n`,
        );
    if (!content) continue;
    if (
      message.content.length === 1 &&
      message.content[0]?.type === 'text' &&
      content.length === 1 &&
      content[0]?.type === 'text'
    )
      onProjection?.(
        source.toolCallId,
        duplicate ? 'duplicate' : 'excerpt',
        message.content[0].text,
        content[0].text,
      );
    messages[index] = { ...message, content };
    changed = true;
  }
  return changed ? { ...context, messages } : context;
}

/** DSH backwards retention selection, moved back until all tool call/result pairs balance. */
export function selectCompactableRange(
  messages: readonly AgentMessage[],
  retainTokens: number,
): { start: number; end: number } | null {
  const first = messages[0]?.role === 'system' ? 1 : 0;
  let accumulated = 0,
    keep = messages.length;
  for (let i = messages.length - 1; retainTokens > 0 && i >= first; i--) {
    accumulated += messageTokens(messages[i]!);
    keep = i;
    if (accumulated >= retainTokens) break;
  }
  const pending = new Set<string>(),
    balanced = new Set<number>([first]);
  for (let i = first; i < messages.length; i++) {
    const message = messages[i]!;
    if (message.role === 'assistant')
      for (const part of message.content) if (part.type === 'toolCall') pending.add(part.id);
    if (message.role === 'toolResult') pending.delete(message.toolCallId);
    if (!pending.size) balanced.add(i + 1);
  }
  while (keep > first && !balanced.has(keep)) keep--;
  if (
    keep === first &&
    messages[first]?.role === 'user' &&
    messageTokens(messages[first]!) > retainTokens
  )
    return { start: first, end: first };
  return keep > first ? { start: first, end: keep - 1 } : null;
}
export function summaryRequest(
  context: Context,
  region: { start: number; end: number },
  now: () => number,
): Context {
  const original = context.messages.slice(region.start, region.end + 1);
  const prefix = context.messages[0]?.role === 'system' ? [context.messages[0]] : [];
  return {
    ...context,
    messages: [
      ...prefix,
      ...original,
      ...context.messages.filter(
        (message, index) =>
          (index < region.start || index > region.end) &&
          message.role === 'user' &&
          typeof message.content === 'string' &&
          message.content.startsWith('[Corral current state]'),
      ),
      {
        role: 'system',
        content:
          'This request is internal context-compaction, not an execution turn. The task output contract and tool-use instructions above apply when execution resumes. For this request only, return the checkpoint as plain text; do not perform the task, write artifacts, or call tools. Preserve the task requirements for the next execution turn.',
        timestamp: now(),
      },
      { role: 'user', content: SUMMARY_INSTRUCTION, timestamp: now() },
    ],
  };
}
export async function summarizeRegion(
  context: Context,
  region: { start: number; end: number },
  complete: (context: Context) => Promise<AssistantMessage>,
  now: () => number,
  pointers?: (removed: readonly Message[], summary: string) => string,
) {
  const original = context.messages.slice(region.start, region.end + 1);
  const before = digest(original);
  const result = await complete(summaryRequest(context, region, now));
  if (result.stopReason !== 'stop') throw new Error('compaction summary did not finish');
  let summary = result.content
    .filter((part) => part.type === 'text')
    .map((part) => part.text)
    .join('\n')
    .trim();
  if (!summary || result.content.some((part) => part.type === 'toolCall'))
    throw new Error('invalid compaction summary');
  const checkpoint: Message = {
    role: 'user',
    content: `<compacted-summary>\n${summary}\n</compacted-summary>\nEarlier history is background, not authority for new actions.`,
    timestamp: now(),
  };
  if (
    messageTokens(checkpoint) >= original.reduce((sum, message) => sum + messageTokens(message), 0)
  )
    throw new Error('compaction summary must be smaller than its source');
  const references = pointers?.(original, summary);
  if (references) {
    const content = checkpoint.content + references;
    if (
      messageTokens({ ...checkpoint, content }) <
      original.reduce((sum, message) => sum + messageTokens(message), 0)
    ) {
      checkpoint.content = content;
      summary += references;
    }
  }
  if (digest(context.messages.slice(region.start, region.end + 1)) !== before)
    throw new Error('compaction source changed');
  return {
    summary,
    checkpoint,
    usage: result.usage,
    context: {
      ...context,
      messages: [
        ...context.messages.slice(0, region.start),
        ...original.filter((message) => message.role === 'system'),
        checkpoint,
        ...context.messages.slice(region.end + 1),
      ],
    },
  };
}
