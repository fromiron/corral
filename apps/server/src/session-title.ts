import type { ConversationTurn } from '@corral/contracts';

export const TITLE_PROMPT =
  'Write a concise conversation title in the language used by the person. Use the messages as source material. Return just one line of title text.';
export type TitleMessage = { role: 'user' | 'assistant'; text: string };
const truncated = '\n[Content truncated]\n';
function bounded(text: string, limit: number) {
  if (text.length <= limit) return text;
  const take = limit - truncated.length;
  return (
    text.slice(0, Math.ceil(take / 2)).replace(/[\uD800-\uDBFF]$/u, '') +
    truncated +
    (take > 1 ? text.slice(-Math.floor(take / 2)).replace(/^[\uDC00-\uDFFF]/u, '') : '')
  );
}
export const titleTurn = (t: Pick<ConversationTurn, 'request' | 'answer'>): TitleMessage[] => [
  { role: 'user', text: t.request },
  ...(t.answer ? [{ role: 'assistant' as const, text: t.answer }] : []),
];
export function titleMessages(messages: TitleMessage[]) {
  const kept: TitleMessage[] = [];
  let left = 8000;
  for (let i = messages.length - 1; i >= 0 && left > truncated.length; i--) {
    const m = messages[i]!;
    if (!m.text.trim()) continue;
    const text = bounded(m.text, Math.min(2000, left));
    left -= text.length;
    kept.push({ role: m.role, text });
  }
  return kept.reverse();
}
