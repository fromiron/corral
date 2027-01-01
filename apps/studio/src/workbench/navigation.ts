import type { ProjectSummary } from '@corral/core';
import { createContext, useContext } from 'react';

export const sessionIdInPath = (path: string) => /^\/sessions\/([^/]+)/.exec(path)?.[1];

export interface SettingsSearch {
  projectId?: string;
  returnTo?: string;
}

/** Only an existing work surface may be a settings return destination. */
export function workHref(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 2048 || /[\\\r\n]/.test(value)) return;
  if (
    !/^\/(?:projects(?:\/[^/?#]+)?|sessions\/[^/?#]+(?:\/review)?|runs\/[^/?#]+|demo|compare|inbox|assistant|issues|pulls|library(?:\/(?:skills|bots|mcp|hooks|harness))?)(?:[?#]|$)/.test(
      value,
    )
  )
    return;
  const url = new URL(value, 'http://corral.local');
  if (
    !['newSession', 'draft', 'settings', 'settingsProject'].some((key) => url.searchParams.has(key))
  )
    return value;
  url.searchParams.delete('settings');
  url.searchParams.delete('settingsProject');
  url.searchParams.delete('newSession');
  url.searchParams.delete('draft');
  return `${url.pathname}${url.search}${url.hash}`;
}

export function validateSettingsSearch(search: Record<string, unknown>): SettingsSearch {
  const returnTo = workHref(search.returnTo);
  return {
    ...(typeof search.projectId === 'string' && search.projectId.length <= 256 && search.projectId
      ? { projectId: search.projectId }
      : {}),
    ...(returnTo ? { returnTo } : {}),
  };
}

export const SettingsNavigationContext = createContext<{
  projects: ProjectSummary[];
  projectId?: string;
  returnTo: string;
  search: SettingsSearch;
  overlay?: boolean;
  section?: string;
  /** What the link that led here chose, read from history state; never in the address. */
  item?: string;
  candidate?: string;
  link: (
    section: SettingsSection | LibraryView,
    projectId?: string,
    /** A row or a resource for the section to choose once on opening. */
    item?: string,
    candidate?: string,
  ) => {
    to: string;
    search: Record<string, unknown>;
    hash?: string;
    replace?: boolean;
    resetScroll: false;
    state?: (
      previous: import('@tanstack/react-router').ParsedLocation['state'],
    ) => import('@tanstack/react-router').ParsedLocation['state'];
  };
  close?: () => void;
  finishFirstModel?: () => Promise<void>;
  selectProject?: (projectId: string) => void;
}>({
  projects: [],
  returnTo: '/projects',
  search: {},
  link: (section, projectId, item) =>
    isLibraryView(section)
      ? libraryLink(section, { ...(projectId ? { project: projectId } : {}) }, item)
      : standaloneSettingsLink(section, { projectId }),
});

export const useSettingsNavigation = () => useContext(SettingsNavigationContext);

export const SETTINGS_SECTIONS = [
  'general',
  'shortcuts',
  'about',
  'models',
  'usage',
  'project',
] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];
/** Sections with one page each; every project adds a `project` page of its own below them. */
export const SETTINGS_GROUPS = [
  { id: 'app', items: ['general', 'shortcuts', 'about'] },
  { id: 'models', items: ['models', 'usage'] },
] as const satisfies readonly { id: string; items: readonly SettingsSection[] }[];

/** What agents are given is kept in the library, never a second time in settings. */
export const LIBRARY_VIEWS = ['skills', 'bots', 'mcp', 'hooks', 'harness'] as const;
export type LibraryView = (typeof LIBRARY_VIEWS)[number];
export const isLibraryView = (value: unknown): value is LibraryView =>
  LIBRARY_VIEWS.includes(value as LibraryView);

export type SettingsOverlaySearch = { settings?: SettingsSection; settingsProject?: string };
export function validateSettingsOverlay(search: Record<string, unknown>): SettingsOverlaySearch {
  if (!SETTINGS_SECTIONS.includes(search.settings as SettingsSection)) return {};
  return {
    settings: search.settings as SettingsSection,
    ...(typeof search.settingsProject === 'string' &&
    search.settingsProject.length > 0 &&
    search.settingsProject.length <= 256
      ? { settingsProject: search.settingsProject }
      : {}),
  };
}
export function withoutSettings(search: object) {
  const {
    settings: _settings,
    settingsProject: _project,
    ...work
  } = search as SettingsOverlaySearch & Record<string, unknown>;
  return work;
}
type HistoryState = import('@tanstack/react-router').ParsedLocation['state'];
/** What settings keep in history state; none of it is in the address. */
type SettingsHistoryState = HistoryState & {
  settingsOwner?: string;
  settingsOrigin?: number;
  settingsOneShot?: boolean;
  /** The row or resource a link chose. */
  settingsItem?: string;
  settingsCandidate?: string;
};
/** History state for a link into settings. A section change inside them keeps who opened them
 * and drops the chosen row, which belongs to the section that was opened. */
export function settingsOpenState(
  previous: HistoryState,
  open: { overlay?: boolean; owner: string; oneShot: boolean; item?: string; candidate?: string },
): HistoryState {
  const rest = withoutSettingsItem(previous);
  const base: SettingsHistoryState = open.overlay
    ? rest
    : {
        ...rest,
        settingsOwner: open.owner,
        settingsOrigin: previous.__TSR_index,
        settingsOneShot: open.oneShot,
      };
  if (open.item) base.settingsItem = open.item;
  if (open.candidate) base.settingsCandidate = open.candidate;
  return base;
}
export function withoutSettingsItem(previous: HistoryState): HistoryState {
  const {
    settingsItem: _item,
    settingsCandidate: _candidate,
    ...rest
  } = previous as SettingsHistoryState;
  return rest;
}
export function settingsClosedState(previous: HistoryState): HistoryState {
  const {
    settingsOwner: _owner,
    settingsOrigin: _origin,
    settingsOneShot: _oneShot,
    settingsItem: _item,
    settingsCandidate: _candidate,
    ...rest
  } = previous as SettingsHistoryState;
  return rest;
}
export function settingsItemOf(state: unknown): string | undefined {
  const item = (state as { settingsItem?: unknown } | undefined)?.settingsItem;
  return typeof item === 'string' && item.length > 0 && item.length <= 1024 ? item : undefined;
}
export function settingsCandidateOf(state: unknown): string | undefined {
  const candidate = (state as { settingsCandidate?: unknown } | undefined)?.settingsCandidate;
  return typeof candidate === 'string' && candidate.length <= 100 ? candidate : undefined;
}
const USAGE_PROVIDER = 'provider:';
export const usageProviderItem = (provider: string) => `${USAGE_PROVIDER}${provider}`;
export const usageProviderOf = (item: string | undefined) =>
  item?.startsWith(USAGE_PROVIDER) ? item.slice(USAGE_PROVIDER.length) : undefined;
export function standaloneSettingsLink(section: SettingsSection, search: SettingsSearch = {}) {
  return { to: `/settings/${section}`, search: { ...search }, resetScroll: false as const };
}
export interface LibrarySearch {
  project?: string;
  returnTo?: string;
}

export function validateLibrarySearch(search: Record<string, unknown>): LibrarySearch {
  const returnTo = workHref(search.returnTo);
  return {
    ...(typeof search.project === 'string' && search.project && search.project.length <= 256
      ? { project: search.project }
      : {}),
    ...(returnTo ? { returnTo } : {}),
  };
}

export function libraryLink(view: LibraryView, search: LibrarySearch = {}, item?: string) {
  return {
    to: `/library/${view}`,
    search: { ...search },
    resetScroll: false as const,
    ...(item
      ? {
          state: (previous: HistoryState) =>
            ({ ...settingsClosedState(previous), settingsItem: item }) as HistoryState,
        }
      : {}),
  };
}

/** Window/desktop command listeners must honor the same boundary as DOM focus. */
export function settingsInteractionBlocked() {
  return Boolean(document.querySelector('[data-settings-screen], [data-settings-guard]'));
}
