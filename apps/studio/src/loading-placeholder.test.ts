// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PREFERENCES_KEY } from './workbench/preferences.ts';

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
      readFileSync(join(react, 'theme.css'), 'utf8'),
      'muted-foreground',
    );
    const light = `color-scheme:light;background:${lightBackground};color:${lightText}`;
    const dark = `color-scheme:dark;background:${darkBackground};color:${darkText}`;
    expect(style).toContain(`html{${light}`);
    expect(style).toContain(`html.dark{${dark}}`);
    expect(style).toContain(`@media (prefers-color-scheme:dark){html:not(.light){${dark}}}`);
  });

  it('loads the saved theme as a classic script in the head, ahead of the app', () => {
    const head = /<head>([\s\S]*)<\/head>/.exec(html)?.[1] ?? '';
    expect(head).toContain('<script src="/theme-early.js"></script>');
  });

  it.each([
    ['dark', 'dark'],
    ['light', 'light'],
    ['system', ''],
  ])('marks the page with a saved %s theme', (theme, mark) => {
    localStorage.setItem(PREFERENCES_KEY, JSON.stringify({ theme }));
    new Function(early)();
    expect(document.documentElement.className).toBe(mark);
  });

  it('leaves the system scheme when nothing or something unreadable is saved', () => {
    new Function(early)();
    expect(document.documentElement.className).toBe('');
    localStorage.setItem(PREFERENCES_KEY, '{not json');
    new Function(early)();
    expect(document.documentElement.className).toBe('');
  });
});
