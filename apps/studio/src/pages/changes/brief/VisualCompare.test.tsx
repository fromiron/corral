// @vitest-environment jsdom
import { ApiError } from '@corral/client';
import type { VisualScenarioConfig } from '@corral/contracts';
import { act } from 'react';
import { assert, expect, it, vi } from 'vitest';
import {
  BASE,
  click,
  HEAD,
  OLDER,
  observed,
  orderScreen,
  pair,
  press,
  render,
  stale,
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

it('opens on an enlarged pair of a small changed area and keeps the full captures one tab away', async () => {
  const region = { x: 600, y: 300, width: 40, height: 24 };
  const draw = (shot: ReturnType<typeof pair>) => (
    <VisualCompare
      block={visualBlock({ pairs: [shot], provenance: observed() })}
      imageUrl={imageUrl}
    />
  );
  const { container, rerender } = await render(draw(pair({ changedRegions: [region] })));
  const detail = container.querySelector('[data-testid="changed-detail"]');
  expect([...detail!.querySelectorAll('img')].map((image) => image.getAttribute('src'))).toEqual([
    '/captures/capture_base.png',
    '/captures/capture_head.png',
  ]);
  expect(tab('Changed area')?.getAttribute('aria-selected')).toBe('true');
  await click(tab('Side'));
  expect(detail?.closest('[role="tabpanel"]')?.hasAttribute('hidden')).toBe(true);
  for (const shot of [
    pair({ changedRegions: [{ ...region, x: 100, width: 1000 }] }),
    pair({ changedRegions: [region], stability: 'unstable' }),
  ]) {
    await rerender(draw({ ...shot, head: { ...shot.head, captureId: crypto.randomUUID() } }));
    expect(tab('Changed area')).toBeUndefined();
    expect(tab('Side')?.getAttribute('aria-selected')).toBe('true');
  }
});

it('crops a narrow screen vertically and keeps its full width', async () => {
  const size = { width: 390, height: 844 };
  const shot = pair({ changedRegions: [{ x: 20, y: 400, width: 100, height: 30 }] });
  const draw = (region: { x: number; y: number; width: number; height: number }) => (
    <VisualCompare
      block={visualBlock({
        pairs: [
          {
            ...shot,
            changedRegions: [region],
            base: { ...shot.base, ...size },
            head: { ...shot.head, ...size, captureId: `mobile_${region.height}` },
          },
        ],
        provenance: observed(),
      })}
      imageUrl={imageUrl}
    />
  );
  const { container, rerender } = await render(draw({ x: 20, y: 400, width: 100, height: 30 }));
  const frame = container.querySelector<HTMLElement>('[data-testid="changed-detail"] figure > div');
  expect(frame?.style.aspectRatio).toBe('390 / 120');
  expect(tab('Changed area')?.getAttribute('aria-selected')).toBe('true');
  await rerender(draw({ x: 0, y: 40, width: 390, height: 700 }));
  expect(tab('Changed area')).toBeUndefined();
});

it('frames the focused element when the changed pixels have no small region', async () => {
  const focusRegion = { x: 600, y: 300, width: 40, height: 24 };
  const draw = (shot: Partial<ReturnType<typeof pair>>) => (
    <VisualCompare
      block={visualBlock({ pairs: [pair({ focusRegion, ...shot })], provenance: observed() })}
      imageUrl={imageUrl}
    />
  );
  const { container, rerender } = await render(draw({}));
  expect(tab('Area to check')?.getAttribute('aria-selected')).toBe('true');
  expect(textOf(container)).not.toContain('Every pixel outside the marked area is identical.');
  const ratio = () =>
    container.querySelector<HTMLElement>('[data-testid="changed-detail"] figure > div')?.style
      .aspectRatio;
  expect(ratio()).toBe('360 / 120');
  await rerender(draw({ changedRegions: [{ x: 600, y: 400, width: 40, height: 24 }] }));
  expect(tab('Changed area')).toBeDefined();
  expect(ratio()).toBe('360 / 220');
  await rerender(draw({ changedRegions: [{ x: 20, y: 700, width: 40, height: 24 }] }));
  expect(ratio()).toBe('360 / 120');
});

it('keeps the current route first and switches older sizes and themes inside the expanded view', async () => {
  const current = pair({ route: '/cart', capturedRunNumber: 3, pixelDiffRatio: 0 });
  const earlier = pair({
    route: '/orders',
    capturedRunNumber: 1,
    headTree: OLDER,
    head: { ...pair().head, captureId: 'orders_head', provenance: observed(OLDER) },
    provenance: observed(OLDER),
    reusedFrom: {
      runId: 'run_1',
      runNumber: 1,
      forTree: HEAD,
      changes: { kind: 'changed', path: 'CHANGELOG.md', count: 3 },
    },
  });
  const wide = pair({
    ...earlier,
    viewport: { label: 'desktop', width: 1440, height: 900 },
    head: { ...earlier.head, captureId: 'wide_head' },
    reusedFrom: { runId: 'run_3', runNumber: 3, forTree: HEAD, changes: { kind: 'unknown' } },
    capturedRunNumber: 2,
  });
  const dark = pair({ ...wide, theme: 'dark', head: { ...wide.head, captureId: 'dark_head' } });
  const { container } = await render(
    <VisualCompare
      block={visualBlock({
        pairs: [current, earlier, wide, dark],
        scenarioStatuses: [{ scenarioId: 'home', scenarioRevision: 1, provenance: observed() }],
        provenance: observed(),
      })}
      imageUrl={imageUrl}
      expandable
    />,
    undefined,
    'ko',
  );
  expect(textOf(container)).toContain('/cart');
  expect(textOf(container)).toContain('화면 1/2');
  expect(textOf(container)).toContain('실행 #3에서 촬영');
  expect(textOf(container)).not.toContain('실행 #1');
  await click(container.querySelector('button[aria-label="화면 비교 크게 보기"]'));
  const dialog = document.querySelector('[role="dialog"]');
  assert(dialog);
  const select = async (name: string, option: number) => {
    await click(dialog.querySelector(`[role="combobox"][aria-label="${name}"]`));
    const options = [...document.querySelectorAll(`[aria-label="${name}"] [role="option"]`)];
    const labels = options.map(textOf);
    await click(options[option]);
    return labels;
  };
  expect(await select('시나리오', 1)).toEqual([
    expect.stringContaining('/cart'),
    expect.stringContaining('/orders'),
  ]);
  expect(textOf(dialog)).toContain('/orders');
  expect(textOf(dialog)).toContain('화면 2/2');
  expect(textOf(dialog)).toContain(
    '실행 #1에서 촬영, 이후 CHANGELOG.md 외 2개가 바뀜. 화면에 영향이 있는지는 확인하지 않음',
  );
  expect(textOf(dialog)).not.toContain('실행 #3');
  const beforeFrame = () => dialog.querySelector('[data-testid="side-by-side"] figure section');
  const scrolled = beforeFrame();
  assert(scrolled);
  scrolled.scrollTop = 150;
  expect(await select('뷰포트', 1)).toEqual(['desktop · 1280×800', 'desktop · 1440×900']);
  expect(beforeFrame()?.scrollTop).toBe(0);
  expect(textOf(dialog)).toContain('실행 #2에서 촬영, 이후 변경은 확인하지 못함');
  expect(textOf(dialog)).not.toContain('CHANGELOG.md');
  await select('테마', 1);
  expect(dialog.isConnected).toBe(true);
  expect(dialog.querySelector('img[src="/captures/dark_head.png"]')).not.toBeNull();
  await press(dialog, 'Escape');
  expect(container.querySelector('img[src="/captures/dark_head.png"]')).not.toBeNull();
});

it('separates the agent explanation from observed images, actions and blocked writes', async () => {
  const shot = pair({ screen: orderScreen, routeSource: 'agent_retry', blockedWriteRequests: 1 });
  const { container } = await render(
    <VisualCompare
      block={visualBlock({ pairs: [shot], provenance: observed() })}
      scenarios={[scenario]}
      profiles={[
        {
          scenarioId: scenario.scenarioId,
          scenarioRevision: 1,
          origin: 'http://localhost:4100',
          profileId: 'test_login',
          expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        },
      ]}
      onCapture={vi.fn()}
      imageUrl={imageUrl}
      expandable
    />,
    undefined,
    'ko',
  );
  const ai = container.querySelector('section[aria-label="AI 설명"]');
  expect(textOf(ai)).toContain('Pending orders');
  expect(textOf(ai)).toContain('The status filter changed.');
  const evidence = container.querySelector('[data-testid="brief-visual"]');
  expect(textOf(evidence)).toContain('관측');
  expect(textOf(evidence)).not.toContain('The status filter changed.');
  expect(textOf(evidence)).toContain('에이전트가 다시 고른 화면');
  expect(textOf(evidence)).toMatch(/\/orders.*Filters.*Pending/);
  expect(textOf(evidence)).toContain('보내는 요청 1건을 막고 찍었습니다');
  expect(textOf(evidence)).not.toContain('로그인');
  expect(evidence?.querySelectorAll('img')).toHaveLength(2);
  await click(tab('픽셀 차이'));
  expect(evidence?.querySelector('[data-testid="pixel-share"]')).not.toBeNull();
  await click(container.querySelector('button[aria-label="화면 비교 크게 보기"]'));
  const dialog = document.querySelector('[role="dialog"]');
  expect(textOf(dialog)).toContain('보내는 요청 1건을 막고 찍었습니다');
  expect(textOf(dialog)).toMatch(/\/orders.*Filters.*Pending/);
});

it.each([
  ['ko', '준비 신호는 변경 후 버전에만 있었습니다.', '픽셀 차이'],
  ['en', 'Only the new version had the ready signal.', 'Pixel diff'],
] as const)(
  'distinguishes actions on one route and keeps the ready-only comparison usable in %s',
  async (locale, note, diff) => {
    const details = pair({
      screen: { ...orderScreen, actions: [{ kind: 'click', role: 'button', name: 'Details' }] },
      head: { ...pair().head, captureId: 'details_head' },
    });
    const { container } = await render(
      <VisualCompare
        block={visualBlock({
          pairs: [pair({ screen: orderScreen, readyOnlyAfter: true }), details],
          provenance: observed(),
        })}
        imageUrl={imageUrl}
      />,
      undefined,
      locale,
    );
    expect(textOf(container)).toContain(note);
    await click(tab(diff));
    expect(container.querySelector('[data-testid="pixel-share"]')).not.toBeNull();
    await click(container.querySelector('[role="combobox"]'));
    const options = [...document.querySelectorAll('[role="option"]')];
    expect(options.map(textOf)).toEqual([
      expect.stringMatching(/\/orders.*Filters/),
      expect.stringMatching(/\/orders.*Details/),
    ]);
    await click(options[1]);
    expect(textOf(container)).not.toContain(note);
    expect(container.querySelector('img[src="/captures/details_head.png"]')).not.toBeNull();
  },
);

it('shows the reached base state after the head without offering a misleading diff or curtain', async () => {
  const shot = pair({
    screen: orderScreen,
    routeSource: 'agent_proposal',
    previousStateUnavailable: true,
    pixelDiffRatio: 0,
  });
  const { container } = await render(
    <VisualCompare
      block={visualBlock({ pairs: [shot], provenance: observed() })}
      imageUrl={imageUrl}
      expandable
    />,
    undefined,
    'ko',
  );
  const check = (root: Element | null) => {
    expect(textOf(root)).toContain('이전 버전에서는 이 상태를 열 수 없습니다');
    expect(textOf(root)).not.toMatch(/픽셀|커튼|크기가 다|기능이 없/);
    const images = [...(root?.querySelectorAll('img') ?? [])];
    expect(images.map((img) => img.getAttribute('src'))).toEqual([
      '/captures/capture_head.png',
      '/captures/capture_base.png',
    ]);
    expect(textOf(images[1]?.closest('figure'))).toContain('여기까지 열림');
  };
  check(container);
  await click(container.querySelector('button[aria-label="화면 비교 크게 보기"]'));
  check(document.querySelector('[role="dialog"]'));
});

it('keeps an identical proposed screen available alongside a changed comparison', async () => {
  const same = pair({
    scenarioId: 'auto_option_filters',
    screen: orderScreen,
    routeSource: 'agent_proposal',
    pixelDiffRatio: 0,
    head: { ...pair().head, captureId: 'filters_head' },
  });
  const { container } = await render(
    <VisualCompare
      block={visualBlock({ pairs: [same, pair()], provenance: observed() })}
      imageUrl={imageUrl}
    />,
  );
  expect(
    container.querySelector('img[src="/captures/capture_head.png"]')?.closest('details'),
  ).toBeNull();
  const disclosure = container
    .querySelector('img[src="/captures/filters_head.png"]')
    ?.closest('details');
  expect(disclosure?.open).toBe(false);
  expect(textOf(disclosure?.querySelector('summary'))).toMatch(/\/orders.*no visible difference/i);
  await click(disclosure?.querySelector('summary'));
  expect(disclosure?.open).toBe(true);
  expect(textOf(disclosure)).toContain('Pending orders');
  expect(disclosure?.querySelectorAll('img')).toHaveLength(2);
});

it('distinguishes two proposed states of one route and switches the explanation with the images', async () => {
  const before = pair({
    scenarioId: 'screen_filters',
    screen: orderScreen,
    routeSource: 'agent_proposal',
  });
  const after = pair({
    scenarioId: 'screen_details',
    screen: {
      ...orderScreen,
      actions: [{ kind: 'click', role: 'button', name: 'Details' }],
      focus: 'Order summary',
      reason: 'The dialog has more details.',
    },
    routeSource: 'agent_proposal',
    head: { ...pair().head, captureId: 'details_head' },
  });
  const { container } = await render(
    <VisualCompare
      block={visualBlock({ pairs: [before, after], provenance: observed() })}
      imageUrl={imageUrl}
      scenarios={[before, after].map(({ scenarioId }) => ({
        scenarioId,
        revision: 1,
        name: '/orders',
      }))}
    />,
  );
  await click(container.querySelector('[role="combobox"]'));
  const options = [...document.querySelectorAll('[role="option"]')];
  expect(textOf(options[0])).toMatch(/\/orders.*Filters/);
  expect(textOf(options[1])).toMatch(/\/orders.*Details/);
  await click(options[1]);
  expect(textOf(container)).toContain('Order summary');
  expect(textOf(container)).not.toContain('Pending orders');
  expect(container.querySelector('img[src="/captures/details_head.png"]')).not.toBeNull();
});

it.each([
  [
    'en',
    'Blocked 3 external requests. External CDN assets may be missing.',
    'Default home screen',
    'Saved scenario',
    'Expand comparison',
  ],
  [
    'ko',
    '외부 요청 3건을 차단했습니다. 외부 CDN 자원이 빠졌을 수 있습니다.',
    '기본 홈 화면',
    '저장된 시나리오',
    '화면 비교 크게 보기',
  ],
] as const)(
  'tracks the displayed pair’s route and blocked requests in %s',
  async (locale, warning, home, saved, expand) => {
    const block = visualBlock({
      pairs: [
        pair({ routeSource: 'home_fallback', blockedExternalRequests: 3 }),
        pair({ theme: 'dark', routeSource: 'configured', blockedExternalRequests: 0 }),
      ],
      provenance: observed(),
    });
    const { container } = await render(
      <VisualCompare block={block} imageUrl={imageUrl} expandable />,
      undefined,
      locale,
    );
    expect(textOf(container)).toContain(home);
    expect(textOf(container)).toContain(warning);
    await click(container.querySelector(`button[aria-label="${expand}"]`));
    const dialog = document.querySelector('[role="dialog"]');
    expect(textOf(dialog)).toContain(home);
    expect(textOf(dialog)).toContain(warning);
    await press(dialog ?? document.body, 'Escape');
    await click(container.querySelector('[role="combobox"]'));
    await click(document.querySelectorAll('[role="option"]')[1]);
    expect(textOf(container)).toContain(saved);
    expect(textOf(container)).not.toContain(home);
    expect(textOf(container)).not.toMatch(/외부 요청|external requests/);
  },
);

it('moves the curtain by 1% per arrow, 10% with Shift, and to either end with Home and End', async () => {
  const { container } = await render(
    <VisualCompare
      block={visualBlock({ pairs: [pair()], provenance: observed() })}
      imageUrl={imageUrl}
    />,
  );
  await click(tab('Curtain'));
  const input = slider(container);
  const before = () =>
    container.querySelector<HTMLImageElement>('[data-testid="curtain"] img[data-split]');
  expect(input.getAttribute('aria-label')).toBe('Before and after split');
  expect(input.getAttribute('aria-valuetext')).toBe('Before 50%');
  expect(before()?.getAttribute('src')).toBe('/captures/capture_base.png');
  expect(before()?.style.clipPath).toBe('inset(0px 50% 0px 0px)');

  await press(input, 'ArrowRight');
  expect(input.getAttribute('aria-valuetext')).toBe('Before 51%');
  expect(before()?.getAttribute('data-split')).toBe('51');
  await press(input, 'ArrowRight', { shiftKey: true });
  expect(input.getAttribute('aria-valuetext')).toBe('Before 61%');
  await press(input, 'Home');
  expect(input.getAttribute('aria-valuetext')).toBe('Before 0%');
  expect(before()?.style.clipPath).toBe('inset(0px 100% 0px 0px)');
  await press(input, 'End');
  expect(input.getAttribute('aria-valuetext')).toBe('Before 100%');
  expect(before()?.getAttribute('data-split')).toBe('100');
});

it('names each image by side, tree, size and theme', async () => {
  const { container } = await render(
    <VisualCompare
      block={visualBlock({ pairs: [pair()], provenance: observed() })}
      imageUrl={imageUrl}
    />,
  );
  await click(tab('Curtain'));
  const images = [...container.querySelectorAll<HTMLImageElement>('[data-testid="curtain"] img')];
  expect(images.map((image) => [image.getAttribute('src'), image.alt])).toEqual([
    ['/captures/capture_head.png', `After ${HEAD.slice(0, 7)}, 1,280×800, Light`],
    ['/captures/capture_base.png', `Before ${BASE.slice(0, 7)}, 1,280×800, Light`],
  ]);
  expect(container.querySelector('[data-testid="curtain"]')?.className).toContain('bg-muted');
});

it('states the changed share of pixels in words on Pixel diff', async () => {
  const shares = [
    [0.034, '3.4% of pixels changed'],
    [0, 'No pixels changed'],
  ] as const;
  for (const [ratio, words] of shares) {
    const shot = pair();
    shot.pixelDiffRatio = ratio;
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

it('shows both images by default and lets the reviewer switch to the curtain', async () => {
  const { container } = await render(
    <VisualCompare
      block={visualBlock({ pairs: [pair()], provenance: observed() })}
      imageUrl={imageUrl}
    />,
  );
  expect(tab('Side by side')?.getAttribute('aria-selected')).toBe('true');
  const side = container.querySelector('[data-testid="side-by-side"]');
  expect([...(side?.querySelectorAll('figcaption') ?? [])].map(textOf)).toEqual([
    `Before · ${BASE.slice(0, 7)}`,
    `After · ${HEAD.slice(0, 7)}`,
  ]);
  expect(side?.className).toContain('group-data-min-36/capture:grid-cols-2');
  await click(tab('Curtain'));
  expect(slider(container).closest('[hidden]')).toBeNull();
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
  expect(textOf(note)).toContain('No visual scenario is set up for this project.');
  expect(note?.querySelector('a[href="/tools"]')).not.toBeNull();
  expect(container.querySelector('input[type="range"]')).toBeNull();
  expect(container.querySelector('[data-testid="pixel-share"]')).toBeNull();
  expect(textOf(container)).not.toContain('Capture pair');
  expect(textOf(container)).not.toContain('Capture Home page again');
});

it('never offers manual recapture for a synthetic automatic scenario without retry', async () => {
  const scenarioId = 'auto_option_home';
  const { container } = await render(
    <VisualCompare
      block={visualBlock({ pairs: [pair({ scenarioId })], provenance: observed() })}
      scenarios={[{ ...scenario, scenarioId }]}
      imageUrl={imageUrl}
      onCapture={vi.fn()}
    />,
  );
  expect(textOf(container)).toContain('Home page');
  expect(textOf(container)).not.toContain('Capture Home page again');
  expect(textOf(container)).not.toContain('Retry capture');
});

it('separates anonymous and signed-in versions of the same scenario, viewport and theme', async () => {
  const signed = pair({
    private: true,
    head: { ...pair().head, captureId: 'private_head' },
    pixelDiffRatio: 0,
  });
  const block = visualBlock({
    pairs: [signed, pair()],
    scenarioStatuses: [
      { scenarioId: 'home', scenarioRevision: 1, private: true, provenance: observed() },
    ],
    provenance: observed(),
  });
  const draw = () => (
    <VisualCompare block={block} scenarios={[scenario]} imageUrl={imageUrl} onCapture={vi.fn()} />
  );
  const { container, rerender } = await render(draw());
  const choose = async (name: string) => {
    await click(container.querySelector('[role="combobox"]'));
    await click(
      [...document.querySelectorAll('[role="option"]')].find((item) => textOf(item) === name),
    );
  };
  const image = () =>
    container
      .querySelector('[data-testid="side-by-side"] figure:last-child img')
      ?.getAttribute('src');
  expect(image()).toBe('/captures/capture_head.png');
  expect(textOf(container)).not.toContain('Excluded from public exports');
  await choose('Home page · Signed in');
  await rerender(draw());
  expect(image()).toBe('/captures/private_head.png');
  expect(textOf(container)).toContain('Private · Excluded from public exports');
  await choose('Home page · Anonymous');
  expect(image()).toBe('/captures/capture_head.png');
  expect(textOf(container)).not.toContain('Excluded from public exports');
});

it('offers a separate signed-in action for the exact saved scenario and identifies private pairs', async () => {
  const profile = {
    profileId: 'auth_local',
    scenarioId: 'home',
    scenarioRevision: 1,
    origin: 'http://localhost:4100',
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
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
  await click(action('Capture Home page again'));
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
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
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

it('shows the captured component before actions and switches sides without losing zoom', async () => {
  const capture = vi.fn();
  const { container } = await render(
    <VisualCompare
      block={visualBlock({ pairs: [pair({ componentState: 'hover' })], provenance: observed() })}
      scenarios={[scenario]}
      imageUrl={imageUrl}
      onCapture={capture}
    />,
  );
  const image = container.querySelector('img');
  const action = [...container.querySelectorAll('button')].find(
    (b) => textOf(b) === 'Capture Home page again',
  );
  assert(action);
  expect(image?.compareDocumentPosition(action)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(textOf(container)).toContain('Hover');
  const figures = [...container.querySelectorAll('[role="tabpanel"]:not([hidden]) figure')];
  expect(
    figures.map((figure) => textOf(figure.querySelector('figcaption')).split(' · ')[0]),
  ).toEqual(['Before', 'After']);
  for (const figure of figures) {
    expect(figure.querySelector('img')).not.toBeNull();
    expect(figure.firstElementChild?.tagName).toBe('FIGCAPTION');
  }
  await click(tab('Before'));
  const visible = () =>
    container.querySelector<HTMLImageElement>('[role="tabpanel"]:not([hidden]) img');
  expect(visible()?.getAttribute('src')).toBe('/captures/capture_base.png');
  await click(container.querySelector('button[aria-label="Zoom in"]'));
  expect(textOf(container)).toContain('150%');
  await click(tab('After'));
  expect(visible()?.getAttribute('src')).toBe('/captures/capture_head.png');
  expect(textOf(container)).toContain('150%');
  await click(container.querySelector('button[aria-label="150% · Fit to view"]'));
  expect(textOf(container)).toContain('100%');
  expect(capture).not.toHaveBeenCalled();
});

it('zooms around the visible center and resets the pan when fitted', async () => {
  const { container } = await render(
    <VisualCompare
      block={visualBlock({ pairs: [pair()], provenance: observed() })}
      imageUrl={imageUrl}
    />,
  );
  await click(tab('Curtain'));
  const frame = container.querySelector<HTMLElement>('[data-testid="curtain"]');
  assert(frame);
  let width = 480;
  Object.defineProperties(frame, {
    clientWidth: { value: 320 },
    scrollWidth: { get: () => width },
  });
  const zoomIn = container.querySelector('button[aria-label="Zoom in"]');
  await click(zoomIn);
  expect(frame.scrollLeft).toBe(80);
  frame.scrollLeft = 140;
  frame.dispatchEvent(new Event('scroll'));
  width = 640;
  await click(zoomIn);
  expect(frame.scrollLeft).toBe(240);
  width = 320;
  await click(container.querySelector('button[aria-label="200% · Fit to view"]'));
  width = 480;
  await click(zoomIn);
  expect(frame.scrollLeft).toBe(80);
});

it('expands a fitted image directly without intercepting the curtain or requesting another capture', async () => {
  const capture = vi.fn();
  const { container } = await render(
    <VisualCompare
      expandable
      block={visualBlock({ pairs: [pair()], provenance: observed() })}
      scenarios={[scenario]}
      imageUrl={imageUrl}
      onCapture={capture}
    />,
  );
  await click(tab('Curtain'));
  expect(container.querySelector('[data-testid="curtain"] img')?.closest('button')).toBeNull();
  await click(tab('Side by side'));
  const image = container.querySelector('[data-testid="side-by-side"] img');
  expect(image?.closest('button')?.getAttribute('aria-label')).toMatch(/Expand comparison.*Before/);
  await click(image);
  const dialog = document.querySelector('[role="dialog"]');
  expect(dialog?.querySelectorAll('[data-testid="side-by-side"] img')).toHaveLength(2);
  expect(dialog?.querySelector('img')?.closest('button')).toBeNull();
  expect(capture).not.toHaveBeenCalled();
});

it('opens the same captured side at the chosen zoom in a larger view without a new capture', async () => {
  const capture = vi.fn();
  const { container } = await render(
    <VisualCompare
      expandable
      block={visualBlock({ pairs: [pair()], provenance: observed() })}
      scenarios={[scenario]}
      imageUrl={imageUrl}
      onCapture={capture}
    />,
  );
  await click(tab('After'));
  await click(container.querySelector('button[aria-label="Zoom in"]'));
  const expand = container.querySelector('button[aria-label="Expand comparison"]');
  expect(expand?.querySelector('svg')).toBeTruthy();
  await click(expand);
  const dialog = document.querySelector('[role="dialog"]');
  expect(dialog?.querySelector('img')?.getAttribute('src')).toBe('/captures/capture_head.png');
  expect(textOf(dialog)).toContain('150%');
  expect(capture).not.toHaveBeenCalled();
});

it('keeps the scenario, component state and previous version visible in an expanded comparison', async () => {
  const provenance = stale();
  const { container } = await render(
    <VisualCompare
      expandable
      block={visualBlock({ pairs: [pair({ componentState: 'focus', provenance })], provenance })}
      scenarios={[scenario]}
      imageUrl={imageUrl}
    />,
  );
  await click(container.querySelector('button[aria-label="Expand comparison"]'));
  const dialog = document.querySelector('[role="dialog"]');
  expect(textOf(dialog)).toContain('Home page');
  expect(textOf(dialog)).toContain('Component · Focus');
  expect(textOf(dialog)).toContain('Stale');
  expect(textOf(dialog)).toContain('1280×800');
});

it('never highlights or overlays pixels across different image dimensions', async () => {
  const shot = pair();
  shot.head.width = 640;
  const { container } = await render(
    <VisualCompare
      block={visualBlock({ pairs: [shot], provenance: observed() })}
      imageUrl={imageUrl}
    />,
  );
  expect(container.querySelector('[data-testid="side-by-side"]')).not.toBeNull();
  expect(tab('Curtain')).toBeUndefined();
  expect(tab('Pixel diff')).toBeUndefined();
  expect(textOf(container.querySelector('[data-testid="pixel-share"]'))).toContain(
    'differ in size',
  );
  expect(textOf(container.querySelector('[data-testid="pixel-share"]'))).toContain(
    '1,280×800 → 640×800',
  );
  expect(container.querySelector('.mix-blend-difference')).toBeNull();
});

it('keeps project actions and saved logins out of read-only and unrelated one-off evidence', async () => {
  const block = visualBlock({
    pairs: [pair({ scenarioId: 'once_9876543' })],
    provenance: observed(),
  });
  const profile = {
    profileId: 'auth_local',
    scenarioId: 'home',
    scenarioRevision: 1,
    origin: 'http://localhost:4100',
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
  };
  const { container, rerender } = await render(
    <VisualCompare
      block={block}
      scenarios={[scenario]}
      profiles={[profile]}
      imageUrl={imageUrl}
      onCapture={vi.fn()}
    />,
  );
  expect(textOf(container)).not.toContain('once_9876543');
  expect(textOf(container)).not.toContain(profile.origin);
  expect(textOf(container)).not.toContain('Capture pair');
  expect(textOf(container)).not.toContain('Capture Home page again');
  await rerender(
    <VisualCompare
      block={visualBlock({ provenance: unavailable('scenario_not_configured') })}
      imageUrl={imageUrl}
      setupAction={<a href="/tools">Open project tools</a>}
    />,
  );
  expect(container.querySelector('a')).toBeNull();
});

it('suppresses an expired sign-in while retaining anonymous capture and local removal', async () => {
  const capture = vi.fn();
  const forget = vi.fn();
  const { container } = await render(
    <VisualCompare
      block={visualBlock({ pairs: [pair()], provenance: observed() })}
      scenarios={[scenario]}
      imageUrl={imageUrl}
      onCapture={capture}
      onForget={forget}
      profiles={[
        {
          profileId: 'expired',
          scenarioId: 'home',
          scenarioRevision: 1,
          origin: 'http://localhost:4100',
          expiresAt: '2020-01-01T00:00:00Z',
        },
      ]}
    />,
  );
  expect(textOf(container)).not.toContain('Capture signed in');
  expect(textOf(container)).toContain('expired');
  await click(
    [...container.querySelectorAll('button')].find((b) => textOf(b) === 'Capture Home page again'),
  );
  expect(capture).toHaveBeenCalledExactlyOnceWith('home');
  await click(
    [...container.querySelectorAll('button')].find((b) => textOf(b) === 'Forget sign-in'),
  );
  expect(forget).toHaveBeenCalledExactlyOnceWith('home', 'expired');
});

it('still shows the highlight when a same-size legacy capture has no recorded percentage', async () => {
  const shot = pair();
  delete shot.pixelDiffRatio;
  const { container } = await render(
    <VisualCompare
      block={visualBlock({ pairs: [shot], provenance: observed() })}
      imageUrl={imageUrl}
    />,
  );
  await click(tab('Pixel diff'));
  expect(container.querySelector('.mix-blend-difference')).not.toBeNull();
  expect(textOf(container.querySelector('[data-testid="pixel-share"]'))).toBe(
    'No pixel count was recorded.',
  );
});

it('withholds a broken comparison and retries just the images without running commands', async () => {
  const capture = vi.fn();
  const { container } = await render(
    <VisualCompare
      block={visualBlock({ pairs: [pair()], provenance: observed() })}
      imageUrl={imageUrl}
      scenarios={[scenario]}
      onCapture={capture}
    />,
  );
  await click(tab('Curtain'));
  const previous = container.querySelector('img[src="/captures/capture_head.png"]');
  assert(previous);
  await act(async () => {
    previous.dispatchEvent(new Event('error'));
  });
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
  expect(container.querySelector('[data-testid="curtain"]')).toBeNull();
  expect(container.querySelector('input[type="range"]')).toBeNull();
  await click([...container.querySelectorAll('button')].find((b) => textOf(b) === 'Reload images'));
  expect(container.querySelector('img[src="/captures/capture_head.png"]')).not.toBe(previous);
  expect(container.querySelectorAll('[data-testid="curtain"] img')).toHaveLength(2);
  expect(capture).not.toHaveBeenCalled();
});

it('never offers a previous sign-in when the current Brief reports a missing scenario', async () => {
  const { container } = await render(
    <VisualCompare
      block={visualBlock({ provenance: unavailable('scenario_not_configured') })}
      scenarios={[scenario]}
      profiles={[
        {
          profileId: 'saved',
          scenarioId: 'home',
          scenarioRevision: 1,
          origin: 'http://localhost:4100',
          expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        },
      ]}
      imageUrl={imageUrl}
      onCapture={vi.fn()}
    />,
  );
  expect(textOf(container)).not.toContain('Capture signed in');
  expect(textOf(container)).not.toContain('localhost');
});

it('starts on the changed mobile theme and keeps the selected desktop after a refresh', async () => {
  const desktop = pair({ pixelDiffRatio: 0 });
  const viewport = { label: 'mobile', width: 390, height: 844 };
  const draw = () => (
    <VisualCompare
      block={visualBlock({
        pairs: [desktop, pair({ viewport, pixelDiffRatio: 0 }), pair({ viewport, theme: 'dark' })],
        provenance: observed(),
      })}
      imageUrl={imageUrl}
    />
  );
  const { container, rerender } = await render(draw());
  const viewportChoice = () => container.querySelector('[role="combobox"]');
  expect(textOf(viewportChoice())).toContain('mobile');
  expect(textOf(container)).toContain('Dark');
  await click(viewportChoice());
  await click(
    [...document.querySelectorAll('[role="option"]')].find((item) =>
      textOf(item).includes('desktop'),
    ),
  );
  await rerender(draw());
  expect(textOf(viewportChoice())).toContain('desktop');
  expect(textOf(container)).toContain('Light');
});

it('labels a moving screen and does not claim its pixel count is a confirmed change', async () => {
  const { container } = await render(
    <VisualCompare
      block={visualBlock({ pairs: [pair({ stability: 'unstable' })], provenance: observed() })}
      imageUrl={imageUrl}
    />,
  );
  await click(tab('Pixel diff'));
  expect(textOf(container)).toContain(
    'Screen kept moving, so the difference could not be confirmed',
  );
  expect(textOf(container)).not.toContain('3.4% of pixels changed');
});

it('opens the changed pair when a saved and automatic capture share a viewport and theme', async () => {
  const earlier = pair({ pixelDiffRatio: 0 });
  const current = pair({ head: { ...pair().head, captureId: 'current_head' } });
  const { container } = await render(
    <VisualCompare
      block={visualBlock({ pairs: [earlier, current], provenance: observed() })}
      imageUrl={imageUrl}
    />,
  );
  expect(
    container
      .querySelector('[data-testid="side-by-side"] figure:last-child img')
      ?.getAttribute('src'),
  ).toBe('/captures/current_head.png');
});

it('shows npm runtime guidance when recapturing a saved scenario fails with missing_npm', async () => {
  const onCapture = vi.fn().mockRejectedValue(
    new ApiError(
      403,
      'CAPABILITY_DENIED',
      'Couldn’t verify the host npm executable (missing_npm).',
      {
        reason: 'runtime_unavailable',
      },
    ),
  );
  const { container } = await render(
    <VisualCompare
      block={visualBlock({ pairs: [pair()], provenance: observed() })}
      scenarios={[scenario]}
      imageUrl={imageUrl}
      onCapture={onCapture}
    />,
  );
  await click(
    [...container.querySelectorAll('button')].find((b) => textOf(b) === 'Capture Home page again'),
  );
  expect(onCapture).toHaveBeenCalledExactlyOnceWith('home');
  expect(textOf(container)).toContain('npm executable on this computer');
  expect(textOf(container)).not.toContain('Corral couldn’t confirm the capture');
});
