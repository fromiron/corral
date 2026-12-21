import type { RunEvent } from '@corral/contracts';
import type { LucideIcon } from '@corral/react/icons';
import { useLayoutEffect, useSyncExternalStore } from 'react';
import type { Command } from './commands.ts';
import type { ShortcutId } from './shortcuts.ts';
import { modalConfirmationOpen } from './workbench/modalConfirmation.ts';
import { settingsInteractionBlocked } from './workbench/navigation.ts';

// The commands Studio can run now (Workbench polish P2/P4). Each screen registers what it can
// do; the ⌘K palette, the composer's `/` menu, the native menu and the global keys all read
// this one list, so a command works the same way from everywhere it shows up.

export interface AppCommand extends Command {
  source?: 'extension';
  targetExecutionId?: string;
  condition?: 'startup';
  /** The global shortcut that runs it. */
  shortcutId?: ShortcutId;
  /** Shown in the composer's `/` menu under this name, e.g. `pause`. */
  slash?: string;
  icon?: LucideIcon;
  takesValue?: boolean | 'required';
  multiline?: boolean;
  run(value?: string): void | Promise<void>;
  /** Present but not possible now (the reason is in `hint`); still listed so it is findable. */
  disabled?: boolean;
  hint?: string;
  detail?: string;
  /** For `session.jump`: the digit pressed. */
  jump?: (digit: number) => void;
}

/** Observed commands stay attached to the execution that loaded them; R1 runs them at startup only. */
export function harnessCommands(events: RunEvent[], group: string, hint: string): AppCommand[] {
  return events
    .filter((event) => event.type === 'harness.loaded')
    .flatMap((event) =>
      event.executionId
        ? (event.payload.commands ?? []).map((command) => ({
            id: `extension:${event.runId}:${event.executionId}:${command.alias}`,
            source: 'extension' as const,
            targetExecutionId: event.executionId,
            condition: command.condition,
            title: `/${command.alias} · ${event.executionId}`,
            group,
            keywords: [command.name, command.description, command.source],
            slash: command.alias,
            disabled: true,
            hint,
            run: () => {},
          }))
        : [],
    );
}

const sources = new Map<string, AppCommand[]>();
const listeners = new Set<() => void>();
let snapshot: AppCommand[] = [];
let signature = '';

const sign = (list: AppCommand[]) =>
  list
    .map(
      (c) =>
        `${c.id}\u0000${c.title}\u0000${c.disabled ? 1 : 0}\u0000${c.hint ?? ''}\u0000${c.shortcut ?? ''}\u0000${c.detail ?? ''}`,
    )
    .join('\u0001');

function publish() {
  const next = [...sources.values()].flat();
  const nextSignature = sign(next);
  // Closures change on every render; when nothing people can see changed, the same list is
  // kept (readers compare it by identity) and only its functions are brought up to date.
  if (nextSignature === signature) {
    next.forEach((command, index) => {
      Object.assign(snapshot[index] as AppCommand, command);
    });
    return;
  }
  signature = nextSignature;
  snapshot = next.map((command) => ({ ...command }));
  for (const listener of listeners) listener();
}

export function setCommands(source: string, commands: AppCommand[] | null) {
  if (commands) sources.set(source, commands);
  else sources.delete(source);
  publish();
}

/** Registers `commands` while the calling component is mounted; latest closures always win. */
export function useRegisterCommands(source: string, commands: AppCommand[]) {
  useLayoutEffect(() => {
    setCommands(source, commands);
  });
  useLayoutEffect(() => () => setCommands(source, null), [source]);
}

export function registeredCommands(): AppCommand[] {
  return snapshot;
}

export function useRegisteredCommands(): AppCommand[] {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => snapshot,
    () => snapshot,
  );
}

/** How the palette opens: every command, or session search with a query already typed. */
export interface PaletteRequest {
  mode?: 'commands' | 'sessions';
  query?: string;
}

export const OPEN_PALETTE = 'corral:open-palette';

/** Opens the ⌘K palette from anywhere, such as the sidebar's search field. */
export function openPalette(request: PaletteRequest = {}) {
  window.dispatchEvent(new CustomEvent<PaletteRequest>(OPEN_PALETTE, { detail: request }));
}

/** Runs the registered command for a shortcut; false when none is registered or it is off. */
export function runShortcut(id: ShortcutId, digit?: number): boolean {
  if (typeof document !== 'undefined' && (settingsInteractionBlocked() || modalConfirmationOpen()))
    return false;
  const command = snapshot.find((c) => c.shortcutId === id && !c.disabled);
  if (!command) return false;
  if (id === 'session.jump' && digit !== undefined) {
    command.jump?.(digit);
    return true;
  }
  void command.run();
  return true;
}
