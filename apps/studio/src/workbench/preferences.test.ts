import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  changePreferences,
  isSendKey,
  PREFERENCES_KEY,
  parsePreferences,
  preferences,
  sendKeyRole,
  syncSharedPreferences,
} from './preferences.ts';

describe('workbench preferences', () => {
  it('reads explicit themes and clamps an off-screen sidebar', () => {
    expect(
      parsePreferences('{"version":1,"theme":"dark","sidebarWidth":900,"sidebarOpen":false}'),
    ).toEqual({
      version: 1,
      theme: 'dark',
      palette: null,
      sidebarWidth: 420,
      sidebarOpen: false,
      sendKey: 'enter',
      followUp: 'join',
      promptSuggestions: false,
      notify: false,
      inAppNotifications: true,
      chatDensity: 'basic',
      density: 'default',
      newAdvisor: null,
    });
  });
  it('honors an explicit sidebar width even when it matches the wide default', () => {
    expect(parsePreferences('{"version":1,"sidebarWidth":256}').sidebarWidth).toBe(256);
  });
  it('leaves sidebar sizing automatic for missing, corrupt or future preferences', () => {
    for (const raw of [
      null,
      '{',
      '{"version":2}',
      '{"version":1,"theme":"unknown","sidebarWidth":"300"}',
    ]) {
      expect(parsePreferences(raw)).toEqual({
        version: 1,
        theme: 'system',
        palette: null,
        sidebarWidth: null,
        sidebarOpen: true,
        sendKey: 'enter',
        followUp: 'join',
        promptSuggestions: false,
        notify: false,
        inAppNotifications: true,
        chatDensity: 'basic',
        density: 'default',
        newAdvisor: null,
      });
    }
  });
  it('reads a named theme by its id, and anything else, or nothing, as no named theme', () => {
    expect(parsePreferences('{"version":1,"palette":"builtin:monokai"}').palette).toBe(
      'builtin:monokai',
    );
    expect(parsePreferences('{"version":1,"palette":"custom:0f3a-9c"}').palette).toBe(
      'custom:0f3a-9c',
    );
    // A record written before themes existed has no palette and reads as the default colors.
    expect(parsePreferences('{"version":1,"theme":"dark"}').palette).toBeNull();
    for (const palette of ['monokai', 'builtin:', 'custom:Bad Id', 'theme:x', 7, { id: 'x' }])
      expect(parsePreferences(JSON.stringify({ version: 1, palette })).palette).toBeNull();
  });
  it('keeps advisor effort, upgrades old profile IDs and rejects invalid or external choices', () => {
    const read = (value: object) => parsePreferences(JSON.stringify({ version: 1, ...value }));
    const choice = { modelProfile: 'terra' };
    expect(read({ newAdvisor: 'terra' }).newAdvisor).toEqual(choice);
    expect(read({ newAdvisor: choice }).newAdvisor).toEqual(choice);
    const newAdvisor = { ...choice, reasoning: { mode: 'fixed', level: 'high' } };
    expect(read({ newAdvisor }).newAdvisor).toEqual(newAdvisor);
    for (const value of [
      3,
      '',
      { id: 'terra' },
      { ...choice, reasoning: { mode: 'fixed', level: 'invalid' } },
      { ...choice, externalAgent: { agentId: 'external' } },
    ])
      expect(read({ newAdvisor: value })).toMatchObject({ newAdvisor: null });
  });
  it('keeps the chosen send key and reads anything else as Enter', () => {
    expect(parsePreferences('{"version":1,"sendKey":"mod-enter"}').sendKey).toBe('mod-enter');
    expect(parsePreferences('{"version":1,"sendKey":"space"}').sendKey).toBe('enter');
  });
});

describe('Workbench polish: send key', () => {
  const key = (patch: Partial<Parameters<typeof isSendKey>[0]>) => ({
    key: 'Enter',
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    ...patch,
  });
  it('sends on Enter and adds a line on Shift+Enter by default', () => {
    expect(isSendKey(key({}), 'enter')).toBe(true);
    expect(isSendKey(key({ shiftKey: true }), 'enter')).toBe(false);
    expect(isSendKey(key({ key: 'a' }), 'enter')).toBe(false);
  });
  it('sends only on Ctrl/⌘+Enter when chosen', () => {
    expect(isSendKey(key({}), 'mod-enter')).toBe(false);
    expect(isSendKey(key({ ctrlKey: true }), 'mod-enter')).toBe(true);
    expect(isSendKey(key({ metaKey: true }), 'mod-enter')).toBe(true);
  });
  it('keeps explicit queueing independent of the Send preference', () => {
    for (const sendKey of ['enter', 'mod-enter'] as const) {
      expect(sendKeyRole(key({ altKey: true }), sendKey)).toBe('queue');
      expect(sendKeyRole(key({ altKey: true, shiftKey: true }), sendKey)).toBeNull();
      expect(sendKeyRole(key({ altKey: true, ctrlKey: true }), sendKey)).toBeNull();
      expect(sendKeyRole(key({ altKey: true, metaKey: true }), sendKey)).toBeNull();
    }
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  preferences.setState(parsePreferences(null));
});
it('persists presentation density and defaults old or invalid preferences to basic', () => {
  expect(parsePreferences('{"version":1}').chatDensity).toBe('basic');
  expect(parsePreferences('{"version":1,"chatDensity":"unknown"}').chatDensity).toBe('basic');
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
  for (const chatDensity of ['results', 'basic', 'detailed'] as const) {
    changePreferences({ chatDensity });
    expect(parsePreferences(values.get(PREFERENCES_KEY) ?? null).chatDensity).toBe(chatDensity);
  }
});

it('keeps in-app alerts on for legacy and malformed data, persists false and syncs it across tabs', () => {
  for (const raw of [null, '{', '{"version":1}', '{"version":1,"inAppNotifications":"false"}'])
    expect(parsePreferences(raw)).toMatchObject({ inAppNotifications: true, notify: false });
  let stored: string | null = null;
  vi.stubGlobal('localStorage', {
    getItem: () => stored,
    setItem: (_key: string, value: string) => {
      stored = value;
    },
  });
  changePreferences({ inAppNotifications: false });
  expect(parsePreferences(stored)).toMatchObject({
    version: 1,
    notify: false,
    inAppNotifications: false,
  });
  preferences.setState({ inAppNotifications: true });
  syncSharedPreferences({ key: PREFERENCES_KEY } as StorageEvent);
  expect(preferences.getState().inAppNotifications).toBe(false);
});

it('restores the saved follow-up destination and syncs changes across tabs', () => {
  expect(parsePreferences('{"version":1,"followUp":"queue"}').followUp).toBe('queue');
  expect(parsePreferences('{"version":1,"followUp":"unknown"}').followUp).toBe('join');
  let stored: string | null = null;
  vi.stubGlobal('localStorage', {
    getItem: () => stored,
    setItem: (_key: string, value: string) => {
      stored = value;
    },
  });
  changePreferences({ followUp: 'queue', sendKey: 'mod-enter' });
  expect(parsePreferences(stored)).toMatchObject({ followUp: 'queue', sendKey: 'mod-enter' });
  preferences.setState({ followUp: 'join' });
  syncSharedPreferences({ key: PREFERENCES_KEY } as StorageEvent);
  expect(preferences.getState().followUp).toBe('queue');
});

it('requires explicit opt-in and picks up another tab turning off AI suggestions', () => {
  expect(parsePreferences('{"version":1,"promptSuggestions":"yes"}').promptSuggestions).toBe(false);
  const stored = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
  });
  changePreferences({ promptSuggestions: true });
  expect(parsePreferences(stored.get(PREFERENCES_KEY) ?? null).promptSuggestions).toBe(true);
  stored.clear();
  syncSharedPreferences({ key: PREFERENCES_KEY } as StorageEvent);
  expect(preferences.getState().promptSuggestions).toBe(false);
});
