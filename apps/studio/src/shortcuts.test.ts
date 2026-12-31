// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { passesTyping, SHORTCUTS, shortcutFor, shortcutKeys, shortcutLabel } from './shortcuts.ts';

// Workbench polish P4: one shortcut table; what help shows is what the key handler matches.

const press = (init: KeyboardEventInit & { keyCode?: number }) =>
  ({
    key: '',
    code: '',
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    isComposing: false,
    keyCode: 0,
    ...init,
  }) as unknown as KeyboardEvent;

afterEach(() => {
  delete (globalThis as { corralDesktop?: unknown }).corralDesktop;
});

describe('shortcut table', () => {
  it('matches the chords it lists, and nothing while an IME composes', () => {
    expect(shortcutFor(press({ key: 'k', ctrlKey: true }))?.id).toBe('palette');
    expect(shortcutFor(press({ key: 'K', ctrlKey: true }))?.id).toBe('palette');
    expect(shortcutFor(press({ key: 'k' }))).toBeNull();
    expect(shortcutFor(press({ key: 'k', ctrlKey: true, isComposing: true }))).toBeNull();
    expect(shortcutFor(press({ key: '∫', code: 'KeyB', ctrlKey: true, altKey: true }))?.id).toBe(
      'view.panel',
    );
    expect(shortcutFor(press({ key: 'b', ctrlKey: true }))?.id).toBe('view.sidebar');
    const brief = { key: 'Dead', code: 'KeyE', ctrlKey: true, altKey: true };
    expect(shortcutFor(press(brief))?.id).toBe('view.brief');
    expect(
      shortcutFor(
        Object.assign(press(brief), { getModifierState: (key: string) => key === 'AltGraph' }),
      ),
    ).toBeNull();
  });

  it('leaves the browser its own keys and takes them in the desktop app', () => {
    expect(shortcutFor(press({ key: 'n', ctrlKey: true }))).toBeNull();
    expect(shortcutFor(press({ key: 'n', code: 'KeyN', ctrlKey: true, altKey: true }))?.id).toBe(
      'session.new',
    );
    expect(shortcutLabel('session.jump')).toBeUndefined();
    (globalThis as { corralDesktop?: unknown }).corralDesktop = {};
    expect(shortcutFor(press({ key: 'n', ctrlKey: true }))?.id).toBe('session.new');
    expect(shortcutFor(press({ key: '3', code: 'Digit3', ctrlKey: true }))).toEqual({
      id: 'session.jump',
      digit: 3,
    });
  });

  it('quotes a reply passage with Alt+Q, by the key it is on a Mac keyboard too', () => {
    expect(shortcutFor(press({ key: 'q', code: 'KeyQ', altKey: true }))?.id).toBe('reply.quote');
    expect(shortcutFor(press({ key: 'œ', code: 'KeyQ', altKey: true }))?.id).toBe('reply.quote');
    expect(shortcutFor(press({ key: 'q', code: 'KeyQ' }))).toBeNull();
    expect(shortcutLabel('reply.quote')).toBe('Alt+Q');
  });

  it('toggles the bottom dock with Mod+J, the same in the desktop app and a browser', () => {
    expect(shortcutFor(press({ key: 'j', code: 'KeyJ', ctrlKey: true }))?.id).toBe('view.dock');
    expect(shortcutFor(press({ key: 'J', code: 'KeyJ', ctrlKey: true }))?.id).toBe('view.dock');
    expect(shortcutLabel('view.dock')).toBe('Ctrl+J');
    (globalThis as { corralDesktop?: unknown }).corralDesktop = {};
    expect(shortcutFor(press({ key: 'j', code: 'KeyJ', ctrlKey: true }))?.id).toBe('view.dock');
  });

  it('keeps the dock’s key out of the composer and text fields, but takes it in a terminal', () => {
    const composer = document.createElement('textarea');
    const field = document.createElement('input');
    const screen = document.createElement('div');
    screen.setAttribute('data-terminal-screen', '');
    // xterm's own input is a textarea inside the terminal's screen.
    const terminalInput = document.createElement('textarea');
    screen.append(terminalInput);
    document.body.append(composer, field, screen);
    try {
      expect(passesTyping('view.dock', composer)).toBe(false);
      expect(passesTyping('view.dock', field)).toBe(false);
      expect(passesTyping('view.dock', terminalInput)).toBe(true);
      // Other keys keep their rule in a terminal: the panel's toggle stays quiet there.
      expect(passesTyping('view.panel', terminalInput)).toBe(false);
      expect(passesTyping('palette', composer)).toBe(true);
      field.dataset.appSearch = '';
      expect(passesTyping('view.dock', field)).toBe(true);
    } finally {
      composer.remove();
      field.remove();
      screen.remove();
    }
  });

  it('hears the app keys that edit no text in the composer, and only there', () => {
    const composer = document.createElement('textarea');
    composer.setAttribute('data-composer-input', '');
    const field = document.createElement('textarea');
    document.body.append(composer, field);
    try {
      for (const id of [
        'view.sidebar',
        'session.new',
        'session.jump',
        'settings',
        'nav.back',
        'nav.forward',
      ] as const) {
        expect(passesTyping(id, composer)).toBe(true);
        expect(passesTyping(id, field)).toBe(false);
      }
      for (const id of [
        'view.panel',
        'view.brief',
        'view.dock',
        'reply.quote',
        'browser.annotate',
      ] as const)
        expect(passesTyping(id, composer)).toBe(false);
    } finally {
      composer.remove();
      field.remove();
    }
  });

  it('goes to the previous and next conversation by the bracket keys’ place, with Shift in the desktop app and Alt in a browser', () => {
    const left = { code: 'BracketLeft', ctrlKey: true };
    const right = { code: 'BracketRight', ctrlKey: true };
    expect(shortcutFor(press({ ...left, key: '“', altKey: true }))?.id).toBe('session.previous');
    expect(shortcutFor(press({ ...right, key: '‘', altKey: true }))?.id).toBe('session.next');
    expect(shortcutFor(press({ ...left, key: '{', shiftKey: true }))).toBeNull();
    expect(shortcutFor(press({ ...left, key: '[' }))?.id).toBe('nav.back');
    expect(shortcutLabel('session.previous')).toBe('Ctrl+Alt+[');
    (globalThis as { corralDesktop?: unknown }).corralDesktop = {};
    expect(shortcutFor(press({ ...left, key: '{', shiftKey: true }))?.id).toBe('session.previous');
    expect(shortcutFor(press({ ...right, key: '}', shiftKey: true }))?.id).toBe('session.next');
    expect(shortcutFor(press({ ...left, key: '“', altKey: true }))).toBeNull();
    expect(shortcutLabel('session.next')).toBe('Ctrl+Shift+]');
    const composer = document.createElement('div');
    composer.innerHTML = '<div data-composer-input><textarea></textarea></div><input />';
    expect(passesTyping('session.previous', composer.querySelector('textarea'))).toBe(true);
    expect(passesTyping('session.next', composer.querySelector('input'))).toBe(false);
  });

  it('gives every shortcut a distinct chord', () => {
    const chords = SHORTCUTS.map((s) => JSON.stringify(s.chord));
    expect(new Set(chords).size).toBe(chords.length);
  });
});

describe('the keys of a shortcut, one per keycap', () => {
  const keysOf = (label: string) => shortcutKeys(label).keys;

  it('splits a chord at its plus signs and keeps a plus key whole', () => {
    expect(keysOf('Ctrl+Shift+P')).toEqual(['Ctrl', 'Shift', 'P']);
    expect(keysOf('Ctrl+1–9')).toEqual(['Ctrl', '1–9']);
    expect(keysOf('Ctrl++')).toEqual(['Ctrl', '+']);
    expect(keysOf('+')).toEqual(['+']);
    expect(keysOf('Enter')).toEqual(['Enter']);
    expect(keysOf('?')).toEqual(['?']);
  });

  it('takes a Mac chord glyph by glyph, which is written without plus signs', () => {
    expect(keysOf('⌘⇧P')).toEqual(['⌘', '⇧', 'P']);
    expect(keysOf('⌥Enter')).toEqual(['⌥', 'Enter']);
    expect(keysOf('⌘1–9')).toEqual(['⌘', '1–9']);
    expect(keysOf('⌘⇧+')).toEqual(['⌘', '⇧', '+']);
    expect(keysOf('↑')).toEqual(['↑']);
  });

  it('says what stands between the keys: a plus sign, and nothing in a Mac chord', () => {
    for (const label of ['Ctrl+Shift+P', 'Ctrl++', '⌘⇧P', '⌘⇧+', '⌘+', '⌥Enter', '+', 'Enter']) {
      const { keys, joiner } = shortcutKeys(label);
      expect(keys.join(joiner)).toBe(label);
    }
    expect(shortcutKeys('Ctrl++').joiner).toBe('+');
    expect(shortcutKeys('⌘+').joiner).toBe('');
  });

  it('gives back every shortcut’s label when its keys are joined the way the label is written', () => {
    for (const shortcut of SHORTCUTS) {
      const label = shortcutLabel(shortcut.id);
      if (!label) continue;
      const { keys, joiner } = shortcutKeys(label);
      expect(keys.join(joiner)).toBe(label);
    }
  });
});
