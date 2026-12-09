import type { ContextPinRequest, RoleSkillRef, RunReference } from '@corral/contracts';

// what the composer's `/` and `@` menus read from the text, and what they put back.
// The text keeps a readable token for each reference; the structured reference travels with
// the request only while its token is still in the text.

export type MentionKind = 'file' | 'folder' | 'result' | 'run' | 'role';

export interface MentionItem {
  id: string;
  kind: MentionKind;
  /** Human label: a path, a result name and scope, a run number, or a role name. */
  label: string;
  detail?: string;
  /** A draft-local token bound to this exact reference, independent of its name. */
  token?: string;
  lines?: { start: number; end: number };
  reference: RunReference;
}

export type MentionSource = 'files' | 'results' | 'roles';

export interface PinItem {
  id: string;
  kind: 'thread' | 'github_number';
  label: string;
  detail?: string;
  githubKind?: 'issue' | 'pull_request';
  token: string;
  request: ContextPinRequest;
}

export type ComposerSkill = RoleSkillRef & { name: string };

export interface ComposerSources {
  github: (query: string) => Promise<PinItem[]>;
  skills?: () => Promise<ComposerSkill[]>;
}

export interface MentionSearch {
  items: MentionItem[];
  unread: MentionSource[];
  pins?: PinItem[];
}

export interface Trigger {
  kind: 'slash' | 'mention' | 'github_number';
  query: string;
  start: number;
  end: number;
}

/** The open trigger just before the caret, if any. */
export function triggerAt(text: string, caret: number): Trigger | null {
  const before = text.slice(0, caret);
  const slash = /^\/(\S*)$/.exec(before);
  if (slash) return { kind: 'slash', query: slash[1] ?? '', start: 0, end: caret };
  const mention = /(^|\s)@("?[^\s@"]*)$/.exec(before);
  if (mention) {
    const start = mention.index + (mention[1]?.length ?? 0);
    return { kind: 'mention', query: (mention[2] ?? '').replace(/^"/, ''), start, end: caret };
  }
  const number = /(^|\s)#([\p{L}\p{M}\p{N}_-]*)$/u.exec(before);
  if (number) {
    const start = number.index + (number[1]?.length ?? 0);
    return { kind: 'github_number', query: number[2] ?? '', start, end: caret };
  }
  return null;
}

export function threadPin(session: { sessionId: string; title: string }): PinItem {
  return {
    id: `thread:${session.sessionId}`,
    kind: 'thread',
    label: session.title,
    token: `@${quoted(session.title)}`,
    request: { kind: 'thread', sessionId: session.sessionId },
  };
}

export function githubPin(number: number): PinItem {
  return {
    id: `github_number:${number}`,
    kind: 'github_number',
    label: `#${number}`,
    token: `#${number}`,
    request: { kind: 'github_number', number },
  };
}

export function valueCommand<
  C extends {
    slash?: string | undefined;
    takesValue?: boolean;
    multiline?: boolean;
    disabled?: boolean;
  },
>(text: string, commands: readonly C[]): { command: C; value: string | undefined } | null {
  const block = /^\/(\S+)(?:\s+([\s\S]+))?$/.exec(text.trim());
  const whole = block
    ? commands.find((c) => c.takesValue && c.multiline && c.slash === block[1])
    : undefined;
  if (whole) return { command: whole, value: block?.[2]?.trim() || undefined };
  const match = /^\/(\S+)(?:[ \t]+(.+))?$/.exec(text.trim());
  const command = match
    ? commands.find((c) => c.takesValue && !c.disabled && c.slash === match[1])
    : undefined;
  return command ? { command, value: match?.[2]?.trim() || undefined } : null;
}

export function withoutMentions(text: string, picked: readonly MentionItem[]) {
  const named = picked.filter(
    (item, index) =>
      picked.findIndex((other) => other.id === item.id) === index &&
      pickedReferences(text, [item]).length > 0,
  );
  return {
    rest: named.reduce((left, item) => removeMention(left, item, picked), text).trim(),
    tokens: named.map(mentionToken),
  };
}

/** Replaces the trigger with `token` and a following space; returns the new caret too. */
export function replaceTrigger(
  text: string,
  trigger: Trigger,
  token: string,
): { text: string; caret: number } {
  const head = `${text.slice(0, trigger.start)}${token} `;
  return { text: `${head}${text.slice(trigger.end)}`, caret: head.length };
}

const quoted = (label: string) => (/[\s"]/.test(label) ? JSON.stringify(label) : label);

export function mentionToken(
  item: Pick<MentionItem, 'kind' | 'label' | 'lines' | 'token'>,
): string {
  if (item.token) return item.token;
  const label = item.kind === 'folder' ? `${item.label.replace(/\/+$/, '')}/` : item.label;
  const lines = item.lines
    ? `:L${item.lines.start}${item.lines.end === item.lines.start ? '' : `-L${item.lines.end}`}`
    : '';
  return `@${quoted(label)}${lines}`;
}

export function mentionLabel(item: MentionItem): string {
  return [
    item.token ? item.label : mentionToken(item).slice(1),
    item.kind === 'result' ? item.detail : null,
    item.token,
  ]
    .filter(Boolean)
    .join(' · ');
}

export function selectMention(item: MentionItem, picked: readonly MentionItem[]): MentionItem {
  const existing = picked.find(
    (other) => JSON.stringify(other.reference) === JSON.stringify(item.reference),
  );
  if (existing) return existing;
  if (item.kind !== 'result' && !picked.some((other) => mentionToken(other) === mentionToken(item)))
    return item;
  // A number is never given again while a chip has a higher one: the numbers follow the order
  // the chips were picked, which a restored request reads them back in.
  const number =
    1 +
    Math.max(
      0,
      ...picked.map((other) => Number(/^@result:(\d+)$/.exec(mentionToken(other))?.[1] ?? 0)),
    );
  return { ...item, token: `@result:${number}` };
}

const mentionPattern = (token: string) =>
  new RegExp(`(^|\\s)${token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=\\s|$)`, 'g');

export interface PinSpan {
  id: number;
  token: string;
  start: number;
}

export function isWholePinAt(text: string, start: number, token: string): boolean {
  if (start < 0 || start + token.length > text.length) return false;
  if (text.slice(start, start + token.length) !== token) return false;
  const before = start === 0 ? '' : (text[start - 1] ?? '');
  const after = start + token.length === text.length ? '' : (text[start + token.length] ?? '');
  return (!before || /\s/.test(before)) && (!after || /\s/.test(after));
}

export function removePinAt(
  text: string,
  start: number,
  token: string,
): { text: string; caret: number } {
  if (!isWholePinAt(text, start, token)) return { text, caret: Math.max(0, start) };
  const end = start + token.length;
  const before = start > 0 ? text[start - 1] : '';
  const after = end < text.length ? text[end] : '';
  if (before === ' ' && after === ' ')
    return { text: `${text.slice(0, start - 1)}${text.slice(end)}`, caret: start - 1 };
  if (start === 0 && after === ' ') return { text: text.slice(end + 1), caret: 0 };
  return { text: `${text.slice(0, start)}${text.slice(end)}`, caret: start };
}

export function shiftPinSpans(
  prev: string,
  next: string,
  spans: readonly PinSpan[],
  caretAfter: number | null,
): PinSpan[] {
  if (prev === next || spans.length === 0) return [...spans];
  const minLen = Math.min(prev.length, next.length);
  let maxPrefix = 0;
  while (maxPrefix < minLen && prev[maxPrefix] === next[maxPrefix]) maxPrefix += 1;
  let maxSuffix = 0;
  while (
    maxSuffix < minLen &&
    prev[prev.length - 1 - maxSuffix] === next[next.length - 1 - maxSuffix]
  )
    maxSuffix += 1;
  const delta = next.length - prev.length;
  let editStart: number;
  let editEndPrev: number;
  if (maxPrefix + maxSuffix <= minLen) {
    editStart = maxPrefix;
    editEndPrev = prev.length - maxSuffix;
  } else {
    const minStart = minLen - maxSuffix;
    const target = caretAfter === null ? maxPrefix : delta >= 0 ? caretAfter - delta : caretAfter;
    editStart = Math.max(minStart, Math.min(maxPrefix, target));
    editEndPrev = delta >= 0 ? editStart : editStart - delta;
  }
  return spans.map((span) => {
    if (span.start < 0) return span;
    const spanEnd = span.start + span.token.length;
    let nextStart: number;
    if (editEndPrev <= span.start) {
      nextStart = span.start + delta;
    } else if (editStart >= spanEnd) {
      nextStart = span.start;
    } else {
      return { ...span, start: -1 };
    }
    return isWholePinAt(next, nextStart, span.token)
      ? { ...span, start: nextStart }
      : { ...span, start: -1 };
  });
}

export const countPins = (text: string, token: string) =>
  [...text.matchAll(mentionPattern(token))].length;

export const hasPin = (text: string, token: string, ordinal = 0) =>
  countPins(text, token) > ordinal;

export function removePin(text: string, token: string, ordinal = 0) {
  let seen = -1;
  return text.replace(mentionPattern(token), (match, before: string, at: number) => {
    seen += 1;
    if (seen !== ordinal) return match;
    return before === ' ' && text[at + match.length] === ' ' ? '' : before;
  });
}

/** Remove this exact reference, leaving longer paths and line ranges intact. */
export function removeMention(
  text: string,
  item: MentionItem,
  picked: readonly MentionItem[] = [],
): string {
  const token = mentionToken(item);
  const pattern = mentionPattern(token);
  // Older drafts can share a label; keep a token for their remaining exact references.
  const shared = picked.some((other) => other.id !== item.id && mentionToken(other) === token);
  let removals = shared
    ? Math.max(0, Math.min(1, [...text.matchAll(pattern)].length - 1))
    : Infinity;
  return text.replace(pattern, (match, before: string, at: number) => {
    if (removals-- <= 0) return match;
    return before === ' ' && text[at + match.length] === ' ' ? '' : before;
  });
}

/** The references of `picked` whose token is in `text` as a whole word, without repeats. */
export function pickedReferences(text: string, picked: readonly MentionItem[]): RunReference[] {
  const out: RunReference[] = [];
  const seen = new Set<string>();
  for (const item of picked) {
    const found = mentionPattern(mentionToken(item)).test(text);
    const key = JSON.stringify(item.reference);
    if (found && !seen.has(key)) {
      seen.add(key);
      out.push(item.reference);
    }
  }
  return out;
}

const RESULT_NUMBER = /(?:^|\s)@result:(\d+)(?=\s|$)/g;

/** The names a run and a role go by in the text, as the `@` menu gives them. */
export interface MentionNames {
  run(runId: string): string | null;
  role(roleId: string): string | null;
}

/**
 * The chips of a saved request's references, taken back into the box with its text. A saved
 * request keeps the references, not the chips, so each is bound again to its own token: a file
 * or folder by its path, a run by its name, a role by its name. A result, and a reference whose
 * own token an earlier one already holds, takes the `@result:n` tokens in ascending numbers, in
 * the order the references were saved: the numbers are given in the order the chips were
 * picked and never reused, so they follow that order. A token no reference owns stays text, and
 * a reference whose token is not in the text is not restored; it would not be sent either.
 */
export function restoredMentions(
  text: string,
  references: readonly RunReference[],
  names: MentionNames,
): MentionItem[] {
  const own = (reference: RunReference): MentionItem | null => {
    const id = `${reference.kind}:${JSON.stringify(reference)}`;
    if (reference.kind === 'file')
      return {
        id,
        kind: 'file',
        label: reference.path,
        ...(reference.lines ? { lines: reference.lines } : {}),
        reference,
      };
    if (reference.kind === 'folder')
      return { id, kind: 'folder', label: reference.path, reference };
    const label =
      reference.kind === 'run'
        ? names.run(reference.runId)
        : reference.kind === 'role'
          ? names.role(reference.roleId)
          : null;
    return label && (reference.kind === 'run' || reference.kind === 'role')
      ? { id, kind: reference.kind, label, reference }
      : null;
  };
  const present = (token: string) => mentionPattern(token).test(text);
  const used = new Set<string>();
  const items: (MentionItem | null)[] = references.map(() => null);
  const taken = new Set<number>();
  references.forEach((reference, n) => {
    const item = own(reference);
    if (!item) return;
    const token = mentionToken(item);
    if (!present(token)) return;
    if (used.has(token)) {
      taken.add(n);
      return;
    }
    used.add(token);
    items[n] = item;
  });
  const numbers = [...new Set([...text.matchAll(RESULT_NUMBER)].map((match) => Number(match[1])))]
    .sort((a, b) => a - b)
    .map((number) => `@result:${number}`)
    .filter((token) => !used.has(token));
  references.forEach((reference, n) => {
    if (items[n] || (reference.kind !== 'result' && !taken.has(n))) return;
    const token = numbers.shift();
    if (!token) return;
    const item = own(reference);
    items[n] = item
      ? { ...item, token }
      : {
          id: `${reference.kind}:${JSON.stringify(reference)}`,
          kind: 'result',
          label: '',
          reference,
          token,
        };
  });
  return items.filter((item): item is MentionItem => item !== null);
}

/** Fixed window coordinates for the composer menu. */
export interface MenuPlacement {
  position: 'fixed';
  left: number;
  width: number;
  maxHeight: number;
  top?: number;
  bottom?: number;
}

// The menu's tallest size (max-h-72) and its gap to the input and the window edge.
const MENU_MAX = 288;
const GAP = 8;

/**
 * Where the menu goes in the window: above the input when it fits there (or has more room
 * than below), else below. It is fixed to the window so a short composer scroller or a
 * clipped dock pane never cuts it off (#93).
 */
export function menuPlacement(
  anchor: { top: number; bottom: number; left: number; width: number },
  viewportHeight: number,
): MenuPlacement {
  const above = anchor.top - GAP * 2;
  const below = viewportHeight - anchor.bottom - GAP * 2;
  const up = above >= MENU_MAX || above >= below;
  return {
    position: 'fixed',
    left: anchor.left,
    width: anchor.width,
    maxHeight: Math.max(96, Math.min(MENU_MAX, up ? above : below)),
    ...(up ? { bottom: viewportHeight - anchor.top + GAP } : { top: anchor.bottom + GAP }),
  };
}
