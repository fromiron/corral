import { expect, it } from 'vitest';
import { resolveSessionDetailsCardLayout } from './sessionDetailsCardLayout.ts';

it.each([
  [1303, 640, 'popover'],
  [1304, 640, 'inline'],
  [1304, 159, 'popover'],
  [1304, 160, 'inline'],
] as const)('fits a centered conversation at %i × %i', (width, height, mode) => {
  expect(resolveSessionDetailsCardLayout(width, height, false).mode).toBe(mode);
});

it.each([220, 256, 420])('uses the canvas remaining after a %ipx sidebar and rail', (sidebar) => {
  const viewport = 1304 + sidebar + 52;
  const mode = (width: number, panel: boolean) =>
    resolveSessionDetailsCardLayout(width - sidebar - 52, 600, panel).mode;
  expect(mode(viewport - 1, false)).toBe('popover');
  expect(mode(viewport, false)).toBe('inline');
  expect(mode(viewport - 400, true)).toBe('popover');
  expect(mode(viewport + 400, true)).toBe('popover');
  expect(mode(viewport, false)).toBe('inline');
});

it.each([
  [160, 'essential'],
  [319, 'essential'],
  [320, 'compact'],
  [479, 'compact'],
  [480, 'full'],
] as const)('fits the detail level to %ipx of usable height', (height, density) => {
  expect(resolveSessionDetailsCardLayout(1304, height, false).density).toBe(density);
});
