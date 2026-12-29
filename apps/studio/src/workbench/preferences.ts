import { SessionAdvisor } from '@corral/core';
import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';
import { isPaletteId, type PaletteId } from './themes/palette.ts';

export type ChatDensity = 'results' | 'basic' | 'detailed';
export type Theme = 'system' | 'light' | 'dark';
/** The design kit's size step for the whole app. */
export type InterfaceDensity = 'default' | 'compact';
export interface Preferences {
  version: 1;
  /** Light or dark; under a named theme, that theme's base. */
  theme: Theme;
  /** A named theme (themes/appearance.ts), or null for the kit's own palette. */
  palette: PaletteId | null;
  sidebarOpen: boolean;
  sidebarWidth: number | null;
  /** Enter sends and Shift+Enter adds a line, or Ctrl/⌘+Enter sends and Enter adds a line. */
  sendKey: 'enter' | 'mod-enter';
  followUp: 'join' | 'queue';
  promptSuggestions: boolean;
  /** Desktop app: a system notification when something needs the person (off by default). */
  notify: boolean;
  inAppNotifications: boolean;
  chatDensity: ChatDensity;
  density: InterfaceDensity;
  newAdvisor: SessionAdvisor | null;
}

export const PREFERENCES_KEY = 'corral:workbench:v1';
const defaults: Preferences = {
  version: 1,
  theme: 'system',
  palette: null,
  sidebarOpen: true,
  sidebarWidth: null,
  sendKey: 'enter',
  followUp: 'join',
  promptSuggestions: false,
  notify: false,
  inAppNotifications: true,
  chatDensity: 'basic',
  density: 'default',
  newAdvisor: null,
};

export function parsePreferences(raw: string | null): Preferences {
  try {
    const value = JSON.parse(raw ?? 'null');
    if (value?.version !== 1) return { ...defaults };
    const advisor =
      typeof value.newAdvisor === 'string' ? { modelProfile: value.newAdvisor } : value.newAdvisor;
    return {
      version: 1,
      theme: ['system', 'light', 'dark'].includes(value.theme) ? value.theme : 'system',
      palette: isPaletteId(value.palette) ? value.palette : null,
      sidebarOpen: typeof value.sidebarOpen === 'boolean' ? value.sidebarOpen : true,
      sidebarWidth:
        typeof value.sidebarWidth === 'number' && Number.isFinite(value.sidebarWidth)
          ? Math.min(420, Math.max(220, value.sidebarWidth))
          : defaults.sidebarWidth,
      sendKey: value.sendKey === 'mod-enter' ? 'mod-enter' : 'enter',
      followUp: value.followUp === 'queue' ? 'queue' : 'join',
      promptSuggestions: value.promptSuggestions === true,
      notify: value.notify === true,
      inAppNotifications: value.inAppNotifications !== false,
      chatDensity:
        value.chatDensity === 'results' || value.chatDensity === 'detailed'
          ? value.chatDensity
          : 'basic',
      density: value.density === 'compact' ? 'compact' : 'default',
      newAdvisor: advisor ? (SessionAdvisor.safeParse(advisor).data ?? null) : null,
    };
  } catch {
    return { ...defaults };
  }
}

function read(): Preferences {
  try {
    return parsePreferences(globalThis.localStorage?.getItem(PREFERENCES_KEY) ?? null);
  } catch {
    return { ...defaults };
  }
}

export const preferences = createStore<Preferences>(() => read());
let notificationGeneration = 0;
preferences.subscribe((next, previous) => {
  if (next.inAppNotifications !== previous.inAppNotifications) notificationGeneration++;
});
export const inAppGeneration = () => notificationGeneration;

export function syncSharedPreferences(event: StorageEvent) {
  if (event.key !== PREFERENCES_KEY && event.key !== null) return;
  const { sendKey, followUp, promptSuggestions, inAppNotifications } = read();
  const current = preferences.getState();
  if (
    current.sendKey !== sendKey ||
    current.followUp !== followUp ||
    current.promptSuggestions !== promptSuggestions ||
    current.inAppNotifications !== inAppNotifications
  )
    preferences.setState({ sendKey, followUp, promptSuggestions, inAppNotifications });
}
export const usePreferences = () => useStore(preferences);

export function changePreferences(patch: Partial<Omit<Preferences, 'version'>>) {
  const next = parsePreferences(JSON.stringify({ ...preferences.getState(), ...patch }));
  preferences.setState(next);
  try {
    localStorage.setItem(PREFERENCES_KEY, JSON.stringify(next));
  } catch {
    /* Session only. */
  }
}

/** Applies the theme to the page; returns whether it is dark. */
export function applyTheme(theme: Theme): boolean {
  const dark =
    theme === 'dark' || (theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = theme;
  document.documentElement.classList.toggle('dark', dark);
  document.documentElement.classList.toggle('light', !dark);
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
  return dark;
}

export { isSendKey, sendKeyRole } from './sendKey.ts';
