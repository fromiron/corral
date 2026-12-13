// @vitest-environment jsdom
import type { VisualScenarioConfig } from '@corral/contracts';
import { expect, it, vi } from 'vitest';
import {
  BASE,
  click,
  HEAD,
  observed,
  pair,
  press,
  render,
  textOf,
  unavailable,
  visualBlock,
} from './brief.fixture.tsx';
import { VisualCompare } from './VisualCompare.tsx';

const imageUrl = (captureId: string) => `/captures/${captureId}.png`;

const scenario = {
  scenarioId: 'home',
  name: 'Home page',
  revision: 1,
  route: '/',
  serviceCommandId: 'command_dev',
  viewports: [{ label: 'desktop', width: 1280, height: 800 }],
  themes: ['light'],
  readiness: { kind: 'selector', value: 'main', timeoutMs: 5000 },
} satisfies VisualScenarioConfig;

const slider = (container: HTMLElement) => {
  const found = container.querySelector<HTMLInputElement>('input[type="range"]');
  if (!found) throw new Error('Missing the curtain slider');
  return found;
};
const tab = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find((item) =>
    textOf(item).includes(name),
  );

it('moves the curtain by 1% per arrow, 10% with Shift, and to either end with Home and End', async () => {
  const { container } = await render(
    <VisualCompare
      block={visualBlock({ pairs: [pair()], provenance: observed() })}
      imageUrl={imageUrl}
    />,
  );
  const input = slider(container);
  const head = () =>
    container.querySelector<HTMLImageElement>('[data-testid="curtain"] img[data-split]');
  expect(input.getAttribute('aria-label')).toBe('Base and head split');
  expect(input.getAttribute('aria-valuetext')).toBe('Head 50%');
  expect(head()?.style.clipPath).toBe('inset(0px 50% 0px 0px)');

  await press(input, 'ArrowRight');
  expect(input.getAttribute('aria-valuetext')).toBe('Head 51%');
  expect(head()?.getAttribute('data-split')).toBe('51');
  await press(input, 'ArrowRight', { shiftKey: true });
  expect(input.getAttribute('aria-valuetext')).toBe('Head 61%');
  await press(input, 'Home');
  expect(input.getAttribute('aria-valuetext')).toBe('Head 0%');
  expect(head()?.style.clipPath).toBe('inset(0px 100% 0px 0px)');
  await press(input, 'End');
  expect(input.getAttribute('aria-valuetext')).toBe('Head 100%');
  expect(head()?.getAttribute('data-split')).toBe('100');
});

it('names each image by side, tree, size and theme', async () => {
  const { container } = await render(
    <VisualCompare
      block={visualBlock({ pairs: [pair()], provenance: observed() })}
      imageUrl={imageUrl}
    />,
  );
  const images = [...container.querySelectorAll<HTMLImageElement>('[data-testid="curtain"] img')];
  expect(images.map((image) => [image.getAttribute('src'), image.alt])).toEqual([
    ['/captures/capture_base.png', `Base ${BASE.slice(0, 7)}, 1,280×800, Light`],
    ['/captures/capture_head.png', `Head ${HEAD.slice(0, 7)}, 1,280×800, Light`],
  ]);
  expect(container.querySelector('[data-testid="curtain"]')?.className).toContain('bg-muted');
});

it('states the changed share of pixels in words on Pixel diff', async () => {
  const shares = [
    [0.034, '3.4% of pixels changed'],
    [0, 'No pixels changed'],
    [undefined, 'The two images differ in size, so no pixel share was counted.'],
  ] as const;
  for (const [ratio, words] of shares) {
    const shot = pair();
    if (ratio === undefined) delete shot.pixelDiffRatio;
    else shot.pixelDiffRatio = ratio;
    const { container } = await render(
      <VisualCompare
        block={visualBlock({ pairs: [shot], provenance: observed() })}
        imageUrl={imageUrl}
      />,
    );
    await click(tab('Pixel diff'));
    expect(textOf(container.querySelector('[data-testid="pixel-share"]'))).toBe(words);
    container.remove();
  }
});

it('shows base and head next to each other on Side by side', async () => {
  const { container } = await render(
    <VisualCompare
      block={visualBlock({ pairs: [pair()], provenance: observed() })}
      imageUrl={imageUrl}
    />,
  );
  await click(tab('Side by side'));
  const side = container.querySelector('[data-testid="side-by-side"]');
  expect([...(side?.querySelectorAll('figcaption') ?? [])].map(textOf)).toEqual([
    `Base · ${BASE.slice(0, 7)}`,
    `Head · ${HEAD.slice(0, 7)}`,
  ]);
  expect(side?.className).toContain('@min-[36rem]/block:grid-cols-2');
});

it('offers only the captured viewport and theme combinations', async () => {
  const { container } = await render(
    <VisualCompare
      block={visualBlock({
        pairs: [pair(), pair({ theme: 'dark' })],
        provenance: observed(),
      })}
      imageUrl={imageUrl}
    />,
  );
  expect(textOf(container)).toContain('desktop · 1280×800');
  const choices = container.querySelectorAll('[role="combobox"]');
  expect(choices).toHaveLength(1);
  expect(textOf(choices[0])).toContain('Light');
  await click(choices[0]);
  expect([...document.querySelectorAll('[role="option"]')].map(textOf)).toEqual(['Light', 'Dark']);
});

it('captures a pair for a configured scenario and says when the capture failed', async () => {
  const onCapture = vi.fn(async () => {
    throw new Error('Chromium exited');
  });
  const { container } = await render(
    <VisualCompare
      block={visualBlock({ provenance: unavailable('not_run') })}
      scenarios={[scenario]}
      imageUrl={imageUrl}
      onCapture={onCapture}
    />,
  );
  const note = container.querySelector('[data-testid="unavailable-visual"]');
  expect(textOf(note)).toContain('No pair has been captured yet. Capture a pair.');
  expect(container.querySelector('input[type="range"]')).toBeNull();
  const capture = [...container.querySelectorAll('button')].find(
    (button) => textOf(button) === 'Capture pair',
  );
  await click(capture);
  expect(onCapture).toHaveBeenCalledExactlyOnceWith('home');
  expect(textOf(container.querySelector('[role="alert"]'))).toBe(
    'The pair could not be captured: Chromium exited',
  );
});

it('points to the scenario setup instead of a slider or a zero when none is configured', async () => {
  const { container } = await render(
    <VisualCompare
      block={visualBlock({ provenance: unavailable('scenario_not_configured') })}
      imageUrl={imageUrl}
      onCapture={vi.fn()}
      setupAction={<a href="/tools">Open project tools</a>}
    />,
  );
  const note = container.querySelector('[data-testid="unavailable-visual"]');
  expect(textOf(note)).toContain('Comparison unavailable');
  expect(textOf(note)).toContain(
    'No visual scenario is set up for this project. Add one under Folders & tools.',
  );
  expect(note?.querySelector('a[href="/tools"]')).not.toBeNull();
  expect(container.querySelector('input[type="range"]')).toBeNull();
  expect(container.querySelector('[data-testid="pixel-share"]')).toBeNull();
  expect(textOf(container)).not.toContain('Capture pair');
});

it('offers a separate signed-in action for the exact saved scenario and identifies private pairs', async () => {
  const profile = {
    profileId: 'auth_local',
    scenarioId: 'home',
    scenarioRevision: 1,
    origin: 'http://localhost:4100',
    expiresAt: '2026-12-31T00:00:00Z',
  };
  const capture = vi.fn(async () => undefined),
    forget = vi.fn(async () => undefined);
  const { container } = await render(
    <VisualCompare
      block={visualBlock({ pairs: [{ ...pair(), private: true }], provenance: observed() })}
      scenarios={[scenario]}
      profiles={[profile]}
      imageUrl={imageUrl}
      onCapture={capture}
      onForget={forget}
    />,
  );
  const action = (name: string) =>
    [...container.querySelectorAll('button')].find((b) => textOf(b) === name);
  expect(textOf(container)).toContain('Private');
  expect(textOf(container)).toContain(profile.origin);
  await click(action('Capture pair'));
  expect(capture).toHaveBeenCalledExactlyOnceWith('home');
  await click(action('Capture signed in'));
  expect(capture).toHaveBeenLastCalledWith('home', profile.profileId);
  await click(action('Forget sign-in'));
  expect(forget).toHaveBeenCalledExactlyOnceWith('home', profile.profileId);
});

it('reports a refused new sign-in instead of silently leaving the previous images visible', async () => {
  const profile = {
    profileId: 'auth_local',
    scenarioId: 'home',
    scenarioRevision: 1,
    origin: 'http://localhost:4100',
    expiresAt: '2026-12-31T00:00:00Z',
  };
  const { container } = await render(
    <VisualCompare
      block={visualBlock({ pairs: [pair()], provenance: observed() })}
      scenarios={[scenario]}
      profiles={[profile]}
      imageUrl={imageUrl}
      onCapture={async () => visualBlock({ provenance: unavailable('auth_unavailable') })}
    />,
  );
  await click(
    [...container.querySelectorAll('button')].find(
      (button) => textOf(button) === 'Capture signed in',
    ),
  );
  expect(textOf(container.querySelector('[role="alert"]'))).toContain('sign-in');
});
