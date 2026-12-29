// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PREFERENCES_KEY, parsePreferences } from './workbench/preferences.ts';

// workbench.md: the static loading state is drawn in the app's background and muted text colors
// and follows the saved light or dark choice (else the system's) from the first frame.
const studio = join(import.meta.dirname, '..');
const react = join(studio, '..', '..', 'packages', 'react', 'src');
const html = readFileSync(join(studio, 'index.html'), 'utf8');
const pair = (css: string, name: string) =>
  new RegExp(`--${name}:\\s*light-dark\\(\\s*(#\\w+),\\s*(#\\w+)\\s*\\)`)
    .exec(css)
    ?.slice(1, 3)
    .map((value) => value.toLowerCase()) ?? [];
const early = readFileSync(join(studio, 'public', 'theme-early.js'), 'utf8');

describe('the loading placeholder', () => {
  afterEach(() => {
    localStorage.clear();
    document.documentElement.className = '';
  });

  it("paints the app's background and muted text, light or dark, before any script runs", () => {
    const style = /<style>([^<]*)<\/style>/.exec(html)?.[1]?.toLowerCase() ?? '';
    const [lightBackground, darkBackground] = pair(
      readFileSync(join(react, 'tokens.css'), 'utf8'),
      'surface-1',
    );
    const [lightText, darkText] = pair(
      readFileSync(join(react, 'tokens.css'), 'utf8'),
      'muted-foreground',
    );
    const dark = `{background:${darkBackground};color:${darkText}}`;
    expect(style).toContain(
      `html{color-scheme:light}body{background:${lightBackground};color:${lightText};`,
    );
    expect(style).toContain(`html.dark{color-scheme:dark}html.dark body${dark}`);
    expect(style).toContain(
      `@media (prefers-color-scheme:dark){html:not(.light){color-scheme:dark}html:not(.light) body${dark}}`,
    );
  });

  it("yields to the app's own styles once they load: a layer declared before any of theirs", () => {
    const style = /<style>([^<]*)<\/style>/.exec(html)?.[1] ?? '';
    expect(style.startsWith('@layer corral-loading{')).toBe(true);
    expect(style.endsWith('}}}')).toBe(true);
    expect(html.indexOf('<style>')).toBeLessThan(html.indexOf('<script type="module"'));
  });

  it('loads the saved theme as a classic script in the head, ahead of the app', () => {
    const head = /<head>([\s\S]*)<\/head>/.exec(html)?.[1] ?? '';
    expect(head).toContain('<script src="/theme-early.js"></script>');
  });

  it.each([
    ['dark', 'dark'],
    ['light', 'light'],
    ['system', ''],
  ])('marks the page with a saved %s theme, as the app will read it', (theme, mark) => {
    const saved = JSON.stringify({ version: 1, theme });
    localStorage.setItem(PREFERENCES_KEY, saved);
    new Function(early)();
    expect(document.documentElement.className).toBe(mark);
    expect(parsePreferences(saved).theme).toBe(theme);
  });

  it('leaves the system scheme for whatever the app would not read either', () => {
    for (const saved of [null, '{not json', JSON.stringify({ theme: 'dark' })]) {
      if (saved !== null) localStorage.setItem(PREFERENCES_KEY, saved);
      new Function(early)();
      expect(document.documentElement.className).toBe('');
      expect(parsePreferences(saved).theme).toBe('system');
    }
  });
});
