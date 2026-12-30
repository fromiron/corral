import { isAbsolute, win32 } from 'node:path';

export function externalUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 8192) return null;
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password
      ? url.href
      : null;
  } catch {
    return null;
  }
}

export function trustedSender(
  url: string,
  origin: string | null,
  startup: string,
  mainFrame: boolean,
) {
  if (!mainFrame) return false;
  if (url === startup) return true;
  try {
    return !!origin && new URL(url).origin === origin;
  } catch {
    return false;
  }
}

type DesktopFrame = { url: string };
type DesktopOwner = {
  contents: { mainFrame: DesktopFrame };
  origin: string | null;
  startup: string;
};

export function desktopIpcHandler(
  getOwner: () => DesktopOwner | null,
  action: (...args: unknown[]) => unknown,
) {
  return (event: { sender: unknown; senderFrame: DesktopFrame | null }, ...args: unknown[]) => {
    const owner = getOwner();
    if (
      !owner ||
      event.sender !== owner.contents ||
      !trustedSender(
        event.senderFrame?.url ?? '',
        owner.origin,
        owner.startup,
        event.senderFrame === owner.contents.mainFrame,
      )
    )
      throw new Error('Untrusted desktop request');
    return action(...args);
  };
}

export function localRoute(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !value.startsWith('/') ||
    value.startsWith('//') ||
    value.includes('\\')
  )
    return '/';
  try {
    const url = new URL(value, 'http://corral.local');
    return url.origin === 'http://corral.local' ? `${url.pathname}${url.search}` : '/';
  } catch {
    return '/';
  }
}

// what the native menu may ask the page to do. The page runs these through its own
// command registry; nothing else crosses from the menu.
export const DESKTOP_COMMANDS = [
  'palette',
  'help',
  'session.new',
  'session.previous',
  'session.next',
  'view.sidebar',
  'view.panel',
  'view.brief',
  'panel:changes',
  'panel:checks',
  'panel:trace',
  'settings',
  'composer.focus',
  'nav.back',
  'nav.forward',
] as const;
export type DesktopCommand = (typeof DESKTOP_COMMANDS)[number];

export function desktopCommand(value: unknown): DesktopCommand | null {
  return typeof value === 'string' && (DESKTOP_COMMANDS as readonly string[]).includes(value)
    ? (value as DesktopCommand)
    : null;
}

/**
 * The studio's shortcuts that have no menu item (apps/studio/src/shortcuts.ts). Their chords are
 * checked and kept clear of the menu's, but never bound here.
 */
const PAGE_ONLY_SHORTCUTS = [
  'search.contents',
  'search.conversation',
  'run.stop',
  'session.jump',
  'view.dock',
  'reply.quote',
  'browser.annotate',
];

const VIEW_COMMANDS: readonly DesktopCommand[] = [
  'panel:changes',
  'view.brief',
  'panel:checks',
  'panel:trace',
];

export function desktopViews(value: unknown = []): Set<DesktopCommand> {
  if (
    !Array.isArray(value) ||
    value.length > VIEW_COMMANDS.length ||
    !value.every((id) => VIEW_COMMANDS.includes(id))
  )
    throw new Error('Invalid session views');
  return new Set(value);
}

/** Validate the renderer's command IDs/chords before they become native accelerators. */
export function desktopAccelerators(value: unknown): Partial<Record<DesktopCommand, string>> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid shortcut bindings');
  const accelerators: Partial<Record<DesktopCommand, string>> = {};
  const seen = new Set<string>();
  for (const [id, raw] of Object.entries(value)) {
    if (id.startsWith('panel:') || (!desktopCommand(id) && !PAGE_ONLY_SHORTCUTS.includes(id)))
      throw new Error('Unknown shortcut command');
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
      throw new Error('Invalid shortcut chord');
    const chord = raw as Record<string, unknown>;
    if (
      Object.keys(chord).some((key) => !['key', 'mod', 'shift', 'alt'].includes(key)) ||
      (chord.mod !== undefined && typeof chord.mod !== 'boolean') ||
      typeof chord.key !== 'string' ||
      (chord.alt !== undefined && typeof chord.alt !== 'boolean') ||
      (chord.shift !== undefined && typeof chord.shift !== 'boolean')
    )
      throw new Error('Invalid shortcut chord');
    // An Alt-only chord (the reply quote) is the page's own; a native accelerator needs Mod.
    if (chord.mod !== true && chord.alt === true) continue;
    if (chord.mod !== true) throw new Error('Invalid shortcut chord');
    if (id === 'session.jump') {
      if (chord.key !== 'Digit') throw new Error('Session jump uses digit keys');
      for (let digit = 1; digit <= 9; digit++) {
        const key = [
          'CommandOrControl',
          chord.alt ? 'Alt' : '',
          chord.shift ? 'Shift' : '',
          String(digit),
        ]
          .filter(Boolean)
          .join('+');
        if (seen.has(key)) throw new Error('Conflicting shortcut bindings');
        seen.add(key);
      }
      continue;
    }
    const key = chord.key.toLowerCase();
    const ownFind =
      key === 'f' &&
      !chord.alt &&
      (chord.shift ? id === 'search.contents' : id === 'search.conversation');
    if (!/^[a-z0-9,./[\]]$/.test(key) || (!ownFind && 'acvxzysfqwt'.includes(key)))
      throw new Error('This shortcut is reserved for editing or the operating system');
    const accelerator = [
      'CommandOrControl',
      chord.alt ? 'Alt' : '',
      chord.shift ? 'Shift' : '',
      key.toUpperCase(),
    ]
      .filter(Boolean)
      .join('+');
    if (seen.has(accelerator)) throw new Error('Conflicting shortcut bindings');
    seen.add(accelerator);
    const command = desktopCommand(id);
    if (command) accelerators[command] = accelerator;
  }
  return accelerators;
}

/** Window colours for the page's theme; matches packages/react/src/theme.css. */
export function themeColors(dark: unknown) {
  if (typeof dark !== 'boolean') return null;
  return dark
    ? { background: '#151615', overlay: '#151615', symbol: '#ececea' }
    : { background: '#f7f7f5', overlay: '#f7f7f5', symbol: '#1d1d1b' };
}

/** Drops control characters (terminal escapes, NUL) and trims to `max`. */
const plain = (text: string, max: number) =>
  [...text]
    .filter((char) => {
      const code = char.charCodeAt(0);
      return code >= 0x20 && code !== 0x7f;
    })
    .join('')
    .trim()
    .slice(0, max);

/** A notification's title and body as short plain text, or null. */
export function notificationText(value: unknown): { title: string; body: string } | null {
  if (!value || typeof value !== 'object') return null;
  const { title, body } = value as { title?: unknown; body?: unknown };
  if (typeof title !== 'string' || typeof body !== 'string') return null;
  const clean = { title: plain(title, 120), body: plain(body, 300) };
  return clean.title ? clean : null;
}

export function notificationTarget(value: unknown): {
  kind: string;
  sessionId: string;
  runId: string | null;
  roundId?: string;
  terminalId?: string;
  destination?: 'brief';
} | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (
    Object.keys(value).some(
      (key) =>
        !['kind', 'sessionId', 'runId', 'terminalId', 'roundId', 'destination'].includes(key),
    )
  )
    return null;
  const { kind, sessionId, runId, terminalId, roundId, destination } = value as Record<
    string,
    unknown
  >;
  const identifier = (id: unknown): id is string =>
    typeof id === 'string' && /^[A-Za-z0-9_-]{1,160}$/.test(id);
  if (!identifier(sessionId) || typeof kind !== 'string') return null;
  if (Object.hasOwn(value, 'destination'))
    return kind === 'completion' &&
      destination === 'brief' &&
      identifier(runId) &&
      !Object.hasOwn(value, 'terminalId') &&
      !Object.hasOwn(value, 'roundId')
      ? { kind, sessionId, runId, destination }
      : null;
  if (Object.hasOwn(value, 'roundId'))
    return kind === 'completion' &&
      runId === null &&
      identifier(roundId) &&
      !Object.hasOwn(value, 'terminalId')
      ? { kind, sessionId, runId, roundId }
      : null;
  if (kind === 'uncertain_terminal')
    return runId === null && identifier(terminalId) ? { kind, sessionId, runId, terminalId } : null;
  if (Object.hasOwn(value, 'terminalId')) return null;
  if ((kind === 'decision' || kind === 'completion') && identifier(runId))
    return { kind, sessionId, runId };
  if (kind === 'uncertain_write' && runId === null) return { kind, sessionId, runId };
  return null;
}

/** Up to five absolute workspace paths, the newest first, without repeats. */
export function recentWorkspaces(list: unknown, added: string): string[] {
  const previous = Array.isArray(list) ? list : [];
  return [added, ...previous]
    .filter(
      (path): path is string =>
        typeof path === 'string' && (isAbsolute(path) || win32.isAbsolute(path)),
    )
    .filter((path, index, all) => all.indexOf(path) === index)
    .slice(0, 5);
}

export function canvasRequestAllowed(
  shell: string,
  document: string,
  url: string,
  resource: string,
  method: string,
) {
  if (
    method === 'GET' &&
    ((resource === 'image' && (url.startsWith('data:') || url.startsWith('blob:null/'))) ||
      (resource === 'font' && url.startsWith('data:')))
  )
    return true;
  return (
    method === 'GET' &&
    ((resource === 'mainFrame' && url === shell) || (resource === 'subFrame' && url === document))
  );
}
