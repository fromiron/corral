// One table of keyboard shortcuts (Workbench polish P4). Tooltips, the ? help, Settings ›
// Shortcuts and the global key handler all read it, so what is shown is what works.
import { bindingError, readShortcutBindings } from './shortcutBindings.ts';

const isMac = () => /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? '');
/** The desktop app owns its keys; a browser keeps Ctrl+N/W/T and digit keys for itself. */
const isDesktop = () => Boolean((globalThis as { corralDesktop?: unknown }).corralDesktop);

export interface Chord {
  mod?: boolean;
  shift?: boolean;
  alt?: boolean;
  /** `event.key`, compared without case; `Digit` matches 1–9. */
  key: string;
}

export type ShortcutId =
  | 'palette'
  | 'help'
  | 'session.new'
  | 'session.jump'
  | 'session.previous'
  | 'session.next'
  | 'view.sidebar'
  | 'view.panel'
  | 'search.contents'
  | 'search.conversation'
  | 'view.dock'
  | 'composer.focus'
  | 'settings'
  | 'nav.back'
  | 'nav.forward'
  | 'run.stop'
  | 'reply.quote'
  | 'browser.annotate';

export interface Shortcut {
  id: ShortcutId;
  /** Keys in the desktop app, and in a browser unless `web` says otherwise. */
  chord: Chord;
  /** A browser's own keys win there; null hides the shortcut in a browser. */
  web?: Chord | null;
}

export const SHORTCUTS: readonly Shortcut[] = [
  { id: 'palette', chord: { mod: true, key: 'k' } },
  { id: 'help', chord: { mod: true, key: '/' } },
  { id: 'session.new', chord: { mod: true, key: 'n' }, web: { mod: true, alt: true, key: 'n' } },
  { id: 'session.jump', chord: { mod: true, key: 'Digit' }, web: null },
  {
    id: 'session.previous',
    chord: { mod: true, shift: true, key: '[' },
    web: { mod: true, alt: true, key: '[' },
  },
  {
    id: 'session.next',
    chord: { mod: true, shift: true, key: ']' },
    web: { mod: true, alt: true, key: ']' },
  },
  { id: 'search.contents', chord: { mod: true, shift: true, key: 'f' } },
  { id: 'search.conversation', chord: { mod: true, key: 'f' } },
  { id: 'view.sidebar', chord: { mod: true, key: 'b' } },
  { id: 'view.panel', chord: { mod: true, alt: true, key: 'b' } },
  // The bottom dock (features/session-panel.md 하단 도크): the same keys in a browser.
  { id: 'view.dock', chord: { mod: true, key: 'j' } },
  { id: 'composer.focus', chord: { mod: true, key: 'l' } },
  { id: 'settings', chord: { mod: true, key: ',' } },
  { id: 'nav.back', chord: { mod: true, key: '[' } },
  { id: 'nav.forward', chord: { mod: true, key: ']' } },
  { id: 'run.stop', chord: { mod: true, key: '.' } },
  // Quotes the passage chosen in a reply (reply-citation.md); with no such passage it does nothing.
  { id: 'reply.quote', chord: { alt: true, key: 'q' } },
  // The browser tab's annotation mode (features/browser-annotate.md 켜고 끄기): heard only with the
  // focus in that tab; there is no browser tab in a browser.
  { id: 'browser.annotate', chord: { mod: true, shift: true, key: 'd' }, web: null },
];

/** Keys that work only inside one place (composer, editor); listed in help, not bound here. */
export const LOCAL_KEYS = [
  {
    id: 'send',
    keys: (sendWithEnter: boolean) => sendKeyLabel(sendWithEnter ? 'enter' : 'mod-enter'),
  },
  {
    id: 'interrupt',
    keys: (sendWithEnter: boolean) =>
      sendKeyLabels(sendWithEnter ? 'enter' : 'mod-enter', 'Enter').interrupt,
  },
  { id: 'joinRun', keys: () => sendKeyLabels('enter', 'Enter').join },
  { id: 'queueNext', keys: () => sendKeyLabels('enter', 'Enter').queue },
  {
    id: 'newline',
    keys: (sendWithEnter: boolean) =>
      sendWithEnter ? formatChord({ shift: true, key: 'Enter' }) : 'Enter',
  },
  { id: 'recall', keys: () => '↑' },
  { id: 'mention', keys: () => '@' },
  { id: 'slash', keys: () => '/' },
  { id: 'stash', keys: () => stashKeyLabel() },
  { id: 'save', keys: () => formatChord({ mod: true, key: 's' }) },
  { id: 'undo', keys: () => formatChord({ mod: true, key: 'z' }) },
  { id: 'redo', keys: () => formatChord({ mod: true, shift: true, key: 'z' }) },
  { id: 'close', keys: () => 'Esc' },
  { id: 'regionNext', keys: () => 'F6' },
  { id: 'regionPrevious', keys: () => formatChord({ shift: true, key: 'F6' }) },
] as const;

/** Shortcuts that work while the focus is in a text field (the composer, an input). */
const WHILE_TYPING: readonly ShortcutId[] = ['palette', 'help', 'composer.focus', 'run.stop'];
const COMPOSER_ALSO_HEARS: readonly ShortcutId[] = [
  'view.sidebar',
  'session.new',
  'session.jump',
  'session.previous',
  'session.next',
  'settings',
  'nav.back',
  'nav.forward',
];

/**
 * Whether a shortcut acts while the focus is in a text field. The dock's key also acts in a
 * terminal, whose input is a textarea inside its screen: the dock closes and the shell never
 * gets the key.
 */
export function passesTyping(id: ShortcutId, target: Element | null): boolean {
  if (id === 'search.conversation')
    return Boolean(target?.closest('[data-composer-input], [data-conversation-find]'));
  if (id === 'search.contents') return true;
  if (WHILE_TYPING.includes(id)) return true;
  if (COMPOSER_ALSO_HEARS.includes(id) && target?.closest('[data-composer-input]')) return true;
  return id === 'view.dock' && Boolean(target?.closest('[data-terminal-screen]'));
}

export function chordOf(id: ShortcutId): Chord | null {
  return effectiveShortcuts()[id] ?? null;
}

export function effectiveShortcuts(serialized?: string): Partial<Record<ShortcutId, Chord>> {
  const overrides = readShortcutBindings(serialized);
  const bindings: Partial<Record<ShortcutId, Chord>> = {};
  for (const shortcut of SHORTCUTS) {
    const chord = isDesktop() || shortcut.web === undefined ? shortcut.chord : shortcut.web;
    if (chord && overrides[shortcut.id] !== null) bindings[shortcut.id] = chord;
  }
  for (const [id, chord] of Object.entries(overrides)) {
    if (
      chord &&
      SHORTCUTS.some((shortcut) => shortcut.id === id) &&
      !bindingError(id as ShortcutId, chord, bindings, isDesktop())
    )
      bindings[id as ShortcutId] = chord;
  }
  return bindings;
}

export function formatChord(chord: Chord): string {
  const mac = isMac();
  const key =
    chord.key === 'Digit' ? '1–9' : chord.key.length === 1 ? chord.key.toUpperCase() : chord.key;
  const parts = [
    chord.mod ? (mac ? '⌘' : 'Ctrl') : null,
    chord.alt ? (mac ? '⌥' : 'Alt') : null,
    chord.shift ? (mac ? '⇧' : 'Shift') : null,
    key,
  ].filter(Boolean);
  return parts.join(mac ? '' : '+');
}

const MAC_MODIFIER = /^[⌘⌥⇧⌃]/u;

export function shortcutKeys(label: string): { keys: string[]; joiner: '' | '+' } {
  const glyphs = [...label];
  const modifiers = glyphs.findIndex((glyph) => !MAC_MODIFIER.test(glyph));
  if (modifiers < 0) return { keys: glyphs, joiner: '' };
  if (modifiers > 0)
    return { keys: [...glyphs.slice(0, modifiers), glyphs.slice(modifiers).join('')], joiner: '' };
  const keys = label.split('+');
  return { keys: label.endsWith('+') ? [...keys.slice(0, -2), '+'] : keys, joiner: '+' };
}

/** What a tooltip or menu shows for a shortcut here, or undefined when it has none here. */
export function shortcutLabel(id: ShortcutId): string | undefined {
  const chord = chordOf(id);
  return chord ? formatChord(chord) : undefined;
}

/** Which shortcut a key press is, if any. IME composition never matches. */
export function shortcutFor(event: KeyboardEvent): { id: ShortcutId; digit?: number } | null {
  if (event.isComposing || event.keyCode === 229) return null;
  const mod = isMac() ? event.metaKey : event.ctrlKey;
  if ((isMac() ? event.ctrlKey : event.metaKey) || event.getModifierState?.('AltGraph'))
    return null;
  const bindings = effectiveShortcuts();
  for (const shortcut of SHORTCUTS) {
    const chord = bindings[shortcut.id];
    if (!chord) continue;
    if (Boolean(chord.mod) !== mod || Boolean(chord.alt) !== event.altKey) continue;
    if (Boolean(chord.shift) !== event.shiftKey) continue;
    if (chord.key === 'Digit') {
      const digit = /^Digit([1-9])$/.exec(event.code)?.[1];
      if (digit) return { id: shortcut.id, digit: Number(digit) };
      continue;
    }
    // Alt changes `key` on a Mac keyboard (⌥B is ∫); the physical key decides then.
    if (pressedKey(event, chord).toLowerCase() === chord.key.toLowerCase())
      return { id: shortcut.id };
  }
  return null;
}

const BRACKETS: Record<string, string> = { BracketLeft: '[', BracketRight: ']' };

export function pressedKey(
  event: Pick<KeyboardEvent, 'key' | 'code'>,
  chord: Pick<Chord, 'alt' | 'shift'>,
): string {
  if (chord.alt && /^Key[A-Z]$/.test(event.code)) return event.code.slice(3);
  return ((chord.alt || chord.shift) && BRACKETS[event.code]) || event.key;
}

export function isRegionKey(
  event: Pick<KeyboardEvent, 'key' | 'altKey' | 'isComposing' | 'keyCode'>,
): boolean {
  return event.key === 'F6' && !event.altKey && !event.isComposing && event.keyCode !== 229;
}

export const stashKeyLabel = () => formatChord({ mod: true, key: 's' });

export function isStashChord(
  event: Pick<KeyboardEvent, 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>,
): boolean {
  const mac = isMac();
  return (
    event.code === 'KeyS' &&
    (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) &&
    !event.altKey &&
    !event.shiftKey
  );
}

/** The key that sends a request, as the person chose it (Settings › General). */
export function sendKeyLabel(sendKey: 'enter' | 'mod-enter'): string {
  return sendKeyLabels(sendKey, 'Enter').send;
}

/** The composer's send keys, short, for its menu (features/composer-flow.md "전송"). */
export function sendKeyLabels(sendKey: 'enter' | 'mod-enter', key = '↵') {
  const enter = sendKey === 'enter';
  return {
    send: enter ? key : formatChord({ mod: true, key }),
    interrupt: formatChord({ mod: true, shift: !enter, key }),
    join: formatChord({ alt: true, shift: true, key }),
    queue: formatChord({ alt: true, key }),
  };
}
