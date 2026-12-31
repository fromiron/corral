import { foldedAnswer } from '../briefChat.ts';
import { placeChatRow } from '../ChatView.tsx';

interface Part {
  node: Text;
  offset: number;
}
export interface FindRow {
  id: string;
  request?: string;
  within?: readonly { entryId: string; text: string }[];
  replies: readonly string[];
}
interface Hit {
  row: string;
  part: string;
  occurrence: number;
  range?: Range;
  folded?: HTMLButtonElement;
}
const SEARCH_HIGHLIGHT = 'corral-conversation-find';
const CURRENT_HIGHLIGHT = 'corral-conversation-find-current';

function renderedText(element: HTMLElement) {
  const parts: Part[] = [];
  let text = '';
  function visit(node: Node) {
    if (
      node instanceof Element &&
      node.matches('button, [role="toolbar"], [data-copy-skip], [hidden], svg')
    )
      return;
    if (node.nodeType === Node.TEXT_NODE) {
      parts.push({ node: node as Text, offset: text.length });
      text += node.textContent ?? '';
      return;
    }
    const block =
      node instanceof Element && node.matches('p, pre, li, tr, br, h1, h2, h3, h4, blockquote');
    if (block && text && !text.endsWith('\n')) text += '\n';
    for (const child of node.childNodes) visit(child);
    if (block && text && !text.endsWith('\n')) text += '\n';
  }
  visit(element);
  return { text, parts };
}

function spanRange(parts: Part[], start: number, end: number) {
  const first = parts.find((p) => p.offset <= start && start < p.offset + p.node.length);
  const last = parts.find((p) => p.offset < end && end <= p.offset + p.node.length);
  if (!first || !last) return undefined;
  const range = first.node.ownerDocument.createRange();
  range.setStart(first.node, start - first.offset);
  range.setEnd(last.node, end - last.offset);
  return range;
}

function collect(timeline: HTMLElement, rows: readonly FindRow[], query: string) {
  const hits: Hit[] = [];
  if (!query.trim()) return hits;
  const literal = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(literal, 'giu');
  const mounted = new Map(
    Array.from(timeline.querySelectorAll<HTMLElement>('[data-chat-item]'), (node) => [
      node.dataset.chatItem,
      node,
    ]),
  );
  for (const row of rows) {
    const root = mounted.get(row.id);
    const add = (part: string, source: string, body?: HTMLElement, fold?: HTMLButtonElement) => {
      const drawn = body && renderedText(body);
      const text = part.startsWith('reply') ? (drawn?.text ?? source) : source;
      let occurrence = 0;
      for (const match of text.matchAll(pattern)) {
        const range = drawn && spanRange(drawn.parts, match.index, match.index + match[0].length);
        hits.push({
          row: row.id,
          part,
          occurrence: occurrence++,
          ...(range ? { range } : {}),
          ...(!range && fold ? { folded: fold } : {}),
        });
      }
    };
    const addSent = (part: string, source: string, sent: HTMLElement | null | undefined) => {
      const body =
        sent?.querySelector<HTMLElement>(':scope > div:first-child p.whitespace-pre-wrap') ??
        undefined;
      const fold = body?.parentElement?.parentElement?.querySelector<HTMLButtonElement>(
        'button[aria-expanded="false"][aria-controls]',
      );
      add(part, source, body, fold ?? undefined);
    };
    if (row.request) addSent('request', row.request, root?.querySelector<HTMLElement>('article'));
    for (const { entryId, text } of row.within ?? [])
      addSent(
        `within:${entryId}`,
        text,
        root?.querySelector<HTMLElement>(`[data-testid="entry-${entryId}"]`),
      );
    const replies = root
      ? Array.from(
          root.querySelectorAll<HTMLElement>(
            '[data-reply-body], div[data-testid="chat-result"] .corral-markdown',
          ),
        ).filter((node) => !node.parentElement?.closest('[data-reply-body]'))
      : [];
    if (replies.length) {
      for (const [i, body] of replies.entries()) {
        const fold = foldedAnswer(body);
        const original = fold && row.replies.at(-1);
        add(`reply:${i}`, original ?? '', original ? undefined : body, fold);
      }
    } else {
      for (const [i, text] of row.replies.entries()) add(`reply:${i}`, text);
    }
  }
  return hits;
}

function paint(hits: Hit[], index: number) {
  const registry = globalThis.CSS?.highlights;
  if (!registry || typeof Highlight === 'undefined') return;
  registry.delete(SEARCH_HIGHLIGHT);
  registry.delete(CURRENT_HIGHLIGHT);
  if (!hits.length) return;
  const all = new Highlight();
  for (const hit of hits) if (hit.range) all.add(hit.range);
  registry.set(SEARCH_HIGHLIGHT, all);
  const active = hits[index]?.range;
  if (active) {
    const highlight = new Highlight(active);
    highlight.priority = 1;
    registry.set(CURRENT_HIGHLIGHT, highlight);
  }
}

export function conversationFinder(
  timeline: HTMLElement,
  sessionId: string,
  rows: () => readonly FindRow[],
  publish: (current: number, total: number) => void,
  bar: HTMLElement | null = null,
) {
  let query = '';
  let index = 0;
  let hits: Hit[] = [];
  let waiting = false;
  const covered = () =>
    bar
      ? Math.max(0, bar.getBoundingClientRect().bottom - timeline.getBoundingClientRect().top) + 8
      : 0;
  const inline = { padding: timeline.style.paddingTop, scroll: timeline.style.scrollPaddingTop };
  const inset = covered();
  if (inset > (parseFloat(getComputedStyle(timeline).paddingTop) || 0)) {
    timeline.style.paddingTop = `${inset}px`;
    timeline.style.scrollPaddingTop = `${inset}px`;
  }
  const reveal = (hit: Hit) => {
    if (hit.range) {
      const rect = hit.range.getBoundingClientRect?.();
      const bounds = timeline.getBoundingClientRect();
      const hidden = covered();
      const top = bounds.top + hidden;
      const bottom =
        bounds.bottom - (parseFloat(getComputedStyle(timeline).scrollPaddingBottom) || 0);
      if (rect && (rect.top < top || rect.bottom > bottom))
        timeline.scrollTop += rect.top - bounds.top - Math.max(timeline.clientHeight / 3, hidden);
      waiting = false;
    } else if (hit.folded) {
      waiting = true;
      hit.folded.click();
    } else if (!waiting) {
      waiting = true;
      placeChatRow(sessionId, hit.row, 0);
    }
  };
  const show = (navigate: boolean) => {
    paint(hits, index);
    publish(hits.length ? index + 1 : 0, hits.length);
    const active = hits[index];
    if (active && (navigate || waiting)) reveal(active);
  };
  const refresh = () => {
    if (!query.trim()) return;
    const before = hits[index];
    hits = collect(timeline, rows(), query);
    const kept = before
      ? hits.findIndex(
          (h) =>
            h.row === before.row && h.part === before.part && h.occurrence === before.occurrence,
        )
      : -1;
    index = kept >= 0 ? kept : Math.min(index, Math.max(hits.length - 1, 0));
    show(!before && hits.length > 0);
  };
  const observer = new MutationObserver(refresh);
  observer.observe(timeline, { subtree: true, childList: true, characterData: true });
  return {
    find(text: string) {
      query = text;
      index = 0;
      waiting = false;
      hits = collect(timeline, rows(), query);
      show(true);
    },
    step(delta: number) {
      if (!hits.length) return;
      index = (index + hits.length + delta) % hits.length;
      waiting = false;
      show(true);
    },
    refresh,
    dispose() {
      observer.disconnect();
      paint([], 0);
      timeline.style.paddingTop = inline.padding;
      timeline.style.scrollPaddingTop = inline.scroll;
    },
  };
}
