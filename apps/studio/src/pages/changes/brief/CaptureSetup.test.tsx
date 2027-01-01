// @vitest-environment jsdom
import { ApiError } from '@corral/client';
import type {
  ProofCaptureOnceRequest,
  ProofCaptureOptions,
  VisualCompareBlock,
} from '@corral/contracts';
import { act } from 'react';
import { assert, expect, it, vi } from 'vitest';
import {
  BASE,
  click,
  HEAD,
  OLDER,
  observed,
  pair,
  render,
  textOf,
  unavailable,
  visualBlock,
} from './brief.fixture.tsx';
import { CaptureSetup } from './CaptureSetup.tsx';

const host = vi.hoisted(() => ({ workspaces: {} }));
vi.mock('../../../services.tsx', () => ({ useServices: () => ({ mode: 'server', ...host }) }));

const candidate = {
  id: 'package_app',
  source: 'package' as const,
  command: 'pnpm dev',
  cwd: 'apps/shop',
  framework: 'Vite',
  port: 5173,
  preparation: 'pnpm_frozen' as const,
  route: '/shop',
  readiness: { kind: 'selector' as const, value: 'main', timeoutMs: 8000 },
  viewports: [{ label: 'desktop', width: 1280, height: 800 }],
  themes: ['light' as const],
};

function setup(options: Partial<ProofCaptureOptions> = {}) {
  const proofCaptureOptions = vi.fn(
    async (): Promise<ProofCaptureOptions> => ({
      baseTree: BASE,
      headTree: HEAD,
      copyGeneration: 7,
      fingerprint: 'f'.repeat(64),
      canSave: true,
      candidates: [candidate],
      ...options,
    }),
  );
  const captureProofBriefOnce = vi.fn(
    async (
      _sessionId: string,
      _request: ProofCaptureOnceRequest,
      _signal: AbortSignal,
    ): Promise<VisualCompareBlock> => visualBlock({ pairs: [pair()], provenance: observed() }),
  );
  const reload = vi.fn();
  host.workspaces = {
    proofCaptureOptions,
    captureProofBriefOnce,
    proofCaptureImageUrl: (id: string, image: string) => `/${id}/${image}`,
  };
  const view = (sessionId = 'session', enabled = true) => (
    <CaptureSetup
      sessionId={sessionId}
      enabled={enabled}
      baseTree={BASE}
      headTree={HEAD}
      reload={reload}
      settingsAction={<a href="/settings">Project settings</a>}
    />
  );
  return { proofCaptureOptions, captureProofBriefOnce, reload, view };
}

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const button = (name: string) =>
  [...document.querySelectorAll('button')].find((b) => textOf(b) === name);
const checkbox = (label: string) =>
  [...document.querySelectorAll('[role="checkbox"]')].find((box) =>
    (box.getAttribute('aria-label') ?? textOf(box)).includes(label),
  );
async function fill(name: string, value: string) {
  const field = dialog()?.querySelector<HTMLInputElement>(`input[name="${name}"]`);
  assert(field, name);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

it.each([
  [
    'en',
    'Capture screens',
    'Serve static files directly',
    'No install',
    'isolated browser',
    'Run only if you trust the command',
  ],
  [
    'ko',
    '캡처하기',
    '정적 파일 직접 제공',
    '설치 없음',
    '격리된 브라우저',
    '명령과 변경 전후의 프로젝트 코드',
  ],
] as const)(
  'explains static file serving in capture setup in %s',
  async (locale, open, method, install, scripts, trust) => {
    const api = setup({
      candidates: [{ ...candidate, source: 'static', route: '/index.html' }],
      canSave: false,
    });
    await render(api.view(), undefined, locale);
    await click(button(open));
    expect(textOf(dialog())).toContain(method);
    expect(textOf(dialog())).toContain(install);
    expect(textOf(dialog())).toContain(scripts);
    expect(textOf(dialog())).not.toContain(trust);
    expect(textOf(dialog())).not.toMatch(/npm|pnpm/);
    expect(dialog()?.querySelector<HTMLInputElement>('input[name="route"]')?.value).toBe(
      '/index.html',
    );
  },
);

it('clears scenario saving when switching from a registered preview to static files', async () => {
  const api = setup({
    candidates: [
      { ...candidate, source: 'registered' },
      { ...candidate, id: 'static', source: 'static', route: '/index.html' },
    ],
  });
  await render(api.view());
  await click(button('Capture screens'));
  await click(checkbox('Save as a project scenario'));
  await fill('saveAs', 'Shop');
  await click(dialog()?.querySelector('[role="combobox"][aria-label="Preview method"]'));
  await click(
    [...document.querySelectorAll('[role="option"]')].find((item) =>
      textOf(item).includes('/index.html'),
    ),
  );
  expect(checkbox('Save as a project scenario')).toBeUndefined();
  expect(dialog()?.querySelector('input[name="saveAs"]')).toBeNull();
  const actions = dialog()?.querySelectorAll('button') ?? [];
  await click([...actions].find((item) => textOf(item) === 'Capture screens'));
  const request = api.captureProofBriefOnce.mock.calls[0]?.[1];
  expect(request).toMatchObject({ candidateId: 'static', route: '/index.html' });
  expect(request).not.toHaveProperty('saveAs');
});

it('defers discovery and runs only the selected anonymous suggestion on explicit launch', async () => {
  const api = setup();
  await render(api.view());
  expect(api.proofCaptureOptions).not.toHaveBeenCalled();
  expect(dialog()).toBeNull();
  await click(button('Capture screens'));
  expect(textOf(dialog())).toContain('pnpm dev');
  expect(textOf(dialog())).toContain('5173');
  expect(textOf(dialog())).toContain('apps/shop');
  expect(textOf(dialog())).toContain('pnpm install');
  expect(dialog()?.querySelector<HTMLInputElement>('input[name="route"]')?.value).toBe('/shop');
  expect(dialog()?.querySelector<HTMLInputElement>('input[name="readiness"]')?.value).toBe('main');
  expect(api.captureProofBriefOnce).not.toHaveBeenCalled();
  await click(button('Run and capture'));
  expect(api.captureProofBriefOnce).toHaveBeenCalledExactlyOnceWith(
    'session',
    {
      operationId: expect.stringMatching(/^capture_/),
      fingerprint: 'f'.repeat(64),
      candidateId: candidate.id,
      route: candidate.route,
      viewports: candidate.viewports,
      readiness: candidate.readiness,
      themes: candidate.themes,
    },
    expect.any(AbortSignal),
  );
  expect(api.reload).toHaveBeenCalledOnce();
  expect(dialog()?.querySelector('img[src="/session/capture_head"]')).not.toBeNull();
  expect
    .soft(dialog()?.querySelectorAll('[role="tabpanel"]:not([hidden]) figure img'))
    .toHaveLength(2);
  expect(document.activeElement).toBe(dialog()?.querySelector('h2'));
});

it('sends the chosen mobile component and saves only with an explicit name', async () => {
  const api = setup();
  await render(api.view());
  await click(button('Capture screens'));
  await click(checkbox('Mobile'));
  await click(checkbox('Desktop'));
  await click(checkbox('Capture a component'));
  await fill('selector', 'form button');
  await click(dialog()?.querySelector('[role="combobox"][aria-label="Component state"]'));
  await click(
    [...document.querySelectorAll('[role=option]')].find((item) => textOf(item) === 'Hover'),
  );
  await click(checkbox('Save as a project scenario'));
  expect(button('Run and save')?.disabled).toBe(true);
  await fill('saveAs', '  Checkout  ');
  await click(button('Run and save'));
  expect(api.captureProofBriefOnce.mock.calls[0]?.[1]).toMatchObject({
    viewports: [{ label: 'mobile' }],
    component: { selector: 'form button', state: 'hover' },
    saveAs: 'Checkout',
  });
});

it.each([
  ['en', 'runtime_unavailable', 'Capture screens', 'Run and capture', 'npm executable'],
  ['ko', 'runtime_unavailable', '캡처하기', '실행 후 캡처', 'npm 실행 파일'],
  ['en', 'missing_npm', 'Capture screens', 'Run and capture', 'npm executable'],
  ['ko', 'missing_npm', '캡처하기', '실행 후 캡처', 'npm 실행 파일'],
  [
    'en',
    'preparation_inputs_unsupported',
    'Capture screens',
    'Run and capture',
    'package-lock.json',
  ],
  ['ko', 'preparation_inputs_unsupported', '캡처하기', '실행 후 캡처', 'package-lock.json'],
] as const)(
  'shows the npm command in %s and explains %s',
  async (locale, reason, open, launch, hint) => {
    const api = setup({
      candidates: [{ ...candidate, command: 'npm run dev', preparation: 'npm_ci' }],
    });
    api.captureProofBriefOnce.mockRejectedValueOnce(
      new ApiError(403, 'CAPABILITY_DENIED', 'denied', { reason }),
    );
    await render(api.view(), undefined, locale);
    await click(button(open));
    expect(textOf(dialog())).toContain('npm ci --ignore-scripts');
    expect(textOf(dialog())).not.toContain('pnpm');
    await click(button(launch));
    const message = textOf(dialog()?.querySelector('[role="alert"]'));
    expect(message).toContain(hint);
    expect(message).not.toMatch(/pnpm|npm 12/);
    if (reason === 'preparation_inputs_unsupported')
      expect(message).toContain('npm-shrinkwrap.json');
  },
);

it.each([
  ['en', 'Capture screens', 'Run and capture', 'npm executable', 'outside the repository'],
  ['ko', '캡처하기', '실행 후 캡처', 'npm 실행 파일', '저장소 밖'],
] as const)(
  'explains a missing host npm in the %s capture result',
  async (locale, open, launch, tool, hint) => {
    const api = setup({
      candidates: [{ ...candidate, command: 'npm run dev', preparation: 'npm_ci' }],
    });
    api.captureProofBriefOnce.mockResolvedValueOnce(
      visualBlock({
        provenance: { ...unavailable('build_failed'), detail: 'missing_npm' },
        failureStage: 'install',
      }),
    );
    await render(api.view(), undefined, locale);
    await click(button(open));
    await click(button(launch));
    const message = textOf(dialog()?.querySelector('[role="alert"]'));
    expect(message).toContain(tool);
    expect(message).toContain(hint);
    expect(message).not.toMatch(/service command|서비스 명령/);
  },
);

it('does not run stale or missing candidates and offers project settings when none are found', async () => {
  const api = setup({ headTree: OLDER });
  await render(api.view());
  await click(button('Capture screens'));
  expect(dialog()?.querySelector('[role=alert]')).not.toBeNull();
  expect(button('Run and capture')).toBeUndefined();
  api.proofCaptureOptions.mockResolvedValueOnce({
    baseTree: BASE,
    headTree: HEAD,
    fingerprint: 'a'.repeat(64),
    copyGeneration: 7,
    canSave: false,
    candidates: [],
  });
  await click(button('Refresh options'));
  const message = textOf(dialog()?.querySelector('[role="status"]'));
  const constraints = dialog()?.querySelector('details');
  expect(constraints?.open).toBe(false);
  expect(textOf(constraints?.querySelector('summary') ?? null)).toContain('npm');
  expect(message).toContain('pnpm 12');
  expect(message).toContain('pnpm-lock.yaml');
  expect(message).toContain('package-lock.json');
  expect(message).toContain('npm-shrinkwrap.json');
  expect(message).toContain('standalone preview');
  expect(message).toContain('npm');
  expect(message).toContain('installed packages');
  expect(dialog()?.querySelector('a[href="/settings"]')).not.toBeNull();
  expect(button('Run and capture')).toBeUndefined();
  expect(api.captureProofBriefOnce).not.toHaveBeenCalled();
});

it.each([
  ['runtime_unavailable', 'pnpm 12 executable'],
  ['preparation_inputs_unsupported', 'pnpm-lock.yaml'],
])(
  'explains %s and restores the draft for review without retrying the capture',
  async (reason, hint) => {
    const api = setup();
    api.captureProofBriefOnce.mockRejectedValueOnce(
      new ApiError(403, 'CAPABILITY_DENIED', 'private diagnostic', { reason }),
    );
    await render(api.view());
    await click(button('Capture screens'));
    await fill('route', '/checkout');
    await click(button('Run and capture'));
    const message = textOf(dialog()?.querySelector('[role="alert"]'));
    expect(message).toContain(hint);
    expect(message).not.toContain('private diagnostic');
    expect(button('Run and capture')).toBeUndefined();
    expect(button('Retry same capture')).toBeUndefined();
    await click(button('Refresh options'));
    expect(dialog()?.querySelector<HTMLInputElement>('input[name="route"]')?.value).toBe(
      '/checkout',
    );
    expect(api.captureProofBriefOnce).toHaveBeenCalledOnce();
  },
);

it('keeps the access error when a prepared preview is denied for an unrelated reason', async () => {
  const api = setup();
  api.captureProofBriefOnce.mockRejectedValueOnce(
    new ApiError(403, 'CAPABILITY_DENIED', 'denied', { reason: 'permission_denied' }),
  );
  await render(api.view());
  await click(button('Capture screens'));
  await click(button('Run and capture'));
  expect(textOf(dialog()?.querySelector('[role="alert"]'))).toContain('project permissions');
  expect(button('Retry same capture')).toBeUndefined();
  expect(api.reload).toHaveBeenCalledOnce();
});

it('requires renewed review after a conflict, and never offers saving for a read-only configuration', async () => {
  const api = setup({ canSave: false });
  api.captureProofBriefOnce.mockRejectedValueOnce(
    new ApiError(409, 'REVISION_CONFLICT', 'changed'),
  );
  await render(api.view());
  await click(button('Capture screens'));
  expect(checkbox('Save as a project scenario')).toBeUndefined();
  await click(button('Run and capture'));
  expect(dialog()?.querySelector('[role=alert]')).not.toBeNull();
  expect(button('Run and capture')).toBeUndefined();
  await click(button('Refresh options'));
  expect(api.proofCaptureOptions).toHaveBeenCalledTimes(2);
  expect(api.captureProofBriefOnce).toHaveBeenCalledOnce();
  expect(button('Run and capture')).toBeDefined();
});

it('does not publish late results when a busy capture leaves the current conversation', async () => {
  const api = setup();
  const pending = Promise.withResolvers<VisualCompareBlock>();
  api.captureProofBriefOnce.mockReturnValueOnce(pending.promise);
  const { rerender } = await render(api.view());
  await click(button('Capture screens'));
  await click(button('Run and capture'));
  const signal = api.captureProofBriefOnce.mock.calls[0]?.[2];
  expect(button('Run and capture')?.disabled).toBe(true);
  await rerender(api.view('other'));
  expect(signal?.aborted).toBe(true);
  await act(async () => pending.resolve(visualBlock({ pairs: [pair()], provenance: observed() })));
  expect(api.reload).not.toHaveBeenCalled();
  expect(dialog()).toBeNull();
});

it('keeps the draft after a readiness failure and explains the failed capture', async () => {
  const api = setup();
  api.captureProofBriefOnce.mockResolvedValueOnce(
    visualBlock({ provenance: unavailable('readiness_failed') }),
  );
  await render(api.view());
  await click(button('Capture screens'));
  await fill('route', '/checkout');
  await click(button('Run and capture'));
  expect(textOf(dialog()?.querySelector('[role="alert"]'))).toContain('ready condition');
  expect(dialog()?.querySelector<HTMLInputElement>('input[name="route"]')?.value).toBe('/checkout');
});

it('explains how to recover when the selected component cannot take focus', async () => {
  const api = setup();
  api.captureProofBriefOnce.mockResolvedValueOnce(
    visualBlock({ provenance: unavailable('readiness_failed') }),
  );
  await render(api.view());
  await click(button('Capture screens'));
  await click(checkbox('Capture a component'));
  await fill('selector', '#payment');
  await click(dialog()?.querySelector('[role="combobox"][aria-label="Component state"]'));
  await click(
    [...document.querySelectorAll('[role=option]')].find((item) => textOf(item) === 'Focus'),
  );
  await click(button('Run and capture'));
  expect(textOf(dialog()?.querySelector('[role="alert"]'))).toContain('receive focus');
  expect(dialog()?.querySelector<HTMLInputElement>('input[name="selector"]')?.value).toBe(
    '#payment',
  );
  await fill('selector', '#pay');
  await click(button('Run and capture'));
  expect(dialog()?.querySelector('img[src="/session/capture_head"]')).not.toBeNull();
});

it('requires an explicit retry of the same request after a lost response', async () => {
  const api = setup();
  api.captureProofBriefOnce.mockRejectedValueOnce(new TypeError('fetch failed'));
  await render(api.view());
  await click(button('Capture screens'));
  await fill('route', '/cart');
  await click(button('Run and capture'));
  expect(api.captureProofBriefOnce).toHaveBeenCalledOnce();
  expect(textOf(dialog()?.querySelector('[role="alert"]'))).toContain('same request');
  expect(dialog()?.querySelector('input[name="route"]')?.matches(':disabled')).toBe(true);
  await click(button('Retry same capture'));
  expect(api.captureProofBriefOnce.mock.calls[1]?.[1]).toEqual(
    api.captureProofBriefOnce.mock.calls[0]?.[1],
  );
  expect(dialog()?.querySelector('img[src="/session/capture_head"]')).not.toBeNull();
});

it('cancels a running capture once and ignores its late reply without presenting a success', async () => {
  const api = setup();
  const pending = Promise.withResolvers<VisualCompareBlock>();
  api.captureProofBriefOnce.mockReturnValueOnce(pending.promise);
  await render(api.view());
  await click(button('Capture screens'));
  await click(button('Run and capture'));
  await click(button('Run and capture'));
  expect(api.captureProofBriefOnce).toHaveBeenCalledOnce();
  await click(button('Stop capture'));
  expect(api.captureProofBriefOnce.mock.calls[0]?.[2].aborted).toBe(true);
  await act(async () => pending.resolve(visualBlock({ pairs: [pair()], provenance: observed() })));
  expect(textOf(dialog())).toContain('Stop requested');
  expect(dialog()?.querySelector('img')).toBeNull();
  expect(api.reload).toHaveBeenCalledOnce();
});

it('clears save consent and command-specific input when switching preview candidates', async () => {
  const second = {
    ...candidate,
    id: 'preview_docs',
    command: 'pnpm docs',
    route: '/docs',
    readiness: {
      kind: 'text' as const,
      value: 'Guide',
      timeoutMs: 9000,
    },
  };
  const api = setup({ candidates: [candidate, second] });
  await render(api.view());
  await click(button('Capture screens'));
  await click(checkbox('Save as a project scenario'));
  await fill('saveAs', 'Shop');
  await click(checkbox('Capture a component'));
  await fill('selector', '#cart');
  await click(dialog()?.querySelector('[role="combobox"][aria-label="Preview command"]'));
  await click(
    [...document.querySelectorAll('[role="option"]')].find((option) =>
      textOf(option).includes('pnpm docs'),
    ),
  );
  expect(api.captureProofBriefOnce).not.toHaveBeenCalled();
  expect(dialog()?.querySelector('input[name="saveAs"]')).toBeNull();
  expect(dialog()?.querySelector('input[name="selector"]')).toBeNull();
  await click(button('Run and capture'));
  const request = api.captureProofBriefOnce.mock.calls[0]?.[1];
  expect(request).toMatchObject({
    candidateId: second.id,
    route: '/docs',
    readiness: second.readiness,
  });
  expect(request?.saveAs).toBeUndefined();
  expect(request?.component).toBeUndefined();
});

it('pauses commands during Brief refresh and retains the returned images across it', async () => {
  const api = setup();
  const view = (enabled: boolean) => api.view('session', enabled);
  const { rerender } = await render(view(true));
  await click(button('Capture screens'));
  await rerender(view(false));
  expect(button('Run and capture')?.disabled).toBe(true);
  await click(button('Run and capture'));
  expect(api.captureProofBriefOnce).not.toHaveBeenCalled();
  await rerender(view(true));
  await click(button('Run and capture'));
  await rerender(view(false));
  expect(dialog()?.querySelector('img[src="/session/capture_head"]')).not.toBeNull();
  expect(api.captureProofBriefOnce).toHaveBeenCalledOnce();
});

it('identifies each command folder and explains the trust decision on the launch action', async () => {
  const api = setup({ candidates: [candidate, { ...candidate, id: 'other', cwd: 'apps/help' }] });
  await render(api.view());
  await click(button('Capture screens'));
  const trust = button('Run and capture')?.getAttribute('aria-describedby');
  expect(textOf(document.getElementById(trust ?? ''))).toContain('trust the command');
  await click(dialog()?.querySelector('[role="combobox"][aria-label="Preview command"]'));
  expect([...document.querySelectorAll('[role="option"]')].map(textOf)).toEqual([
    expect.stringContaining('apps/shop'),
    expect.stringContaining('apps/help'),
  ]);
  expect(api.captureProofBriefOnce).not.toHaveBeenCalled();
});

it('does not offer to retry a rejected command after the session was archived', async () => {
  const api = setup();
  api.captureProofBriefOnce.mockRejectedValueOnce(new ApiError(409, 'TARGET_TERMINAL', 'archived'));
  await render(api.view());
  await click(button('Capture screens'));
  await click(button('Run and capture'));
  expect(button('Retry same capture')).toBeUndefined();
  expect(button('Run and capture')).toBeUndefined();
  expect(dialog()?.querySelector('[role="alert"]')).not.toBeNull();
  expect(api.reload).toHaveBeenCalledOnce();
});

it.each([
  ['the block', visualBlock({ pairs: [pair()], provenance: observed(OLDER) })],
  [
    'a reused pair',
    visualBlock({
      pairs: [pair({ reusedFrom: { runId: 'run_1', runNumber: 1, forTree: OLDER } })],
      provenance: observed(),
    }),
  ],
] as const)('discards evidence when %s refers to a different tree', async (_, block) => {
  const api = setup();
  api.captureProofBriefOnce.mockResolvedValueOnce(block);
  await render(api.view());
  await click(button('Capture screens'));
  await click(button('Run and capture'));
  expect(dialog()?.querySelector('img')).toBeNull();
  expect(dialog()?.querySelector('[role="alert"]')).not.toBeNull();
  expect(api.reload).toHaveBeenCalledOnce();
});

it('summarizes capture timing and uses the edited condition after the disclosure closes', async () => {
  const api = setup({
    candidates: [
      { ...candidate, readiness: { kind: 'selector', value: 'body', timeoutMs: 15000 } },
    ],
  });
  await render(api.view());
  await click(button('Capture screens'));
  const toggle = [...(dialog()?.querySelectorAll('button') ?? [])].find((item) =>
    textOf(item).startsWith('Capture timing'),
  );
  assert(toggle);
  const details = document.getElementById(toggle.getAttribute('aria-controls') ?? '');
  assert(details);
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(textOf(toggle)).toContain('Page visible');
  expect(textOf(toggle)).toContain('15 s');
  expect(details.hasAttribute('inert')).toBe(true);
  await click(toggle);
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(details.hasAttribute('inert')).toBe(false);
  await click(details.querySelector('[role="combobox"][aria-label="Wait for"]'));
  await click(
    [...document.querySelectorAll('[role=option]')].find((item) => textOf(item) === 'Visible text'),
  );
  await fill('readiness', 'Basket ready');
  await fill('readySeconds', '4.5');
  await click(toggle);
  expect(textOf(toggle)).toContain('Text visible');
  expect(textOf(toggle)).toContain('4.5 s');
  expect(textOf(toggle)).not.toContain('Basket ready');
  expect(api.captureProofBriefOnce).not.toHaveBeenCalled();
  await click(button('Run and capture'));
  expect(api.captureProofBriefOnce.mock.calls[0]?.[1].readiness).toEqual({
    kind: 'text',
    value: 'Basket ready',
    timeoutMs: 4500,
  });
});

it('distinguishes a new capture from running an existing saved component scenario', async () => {
  const api = setup({ candidates: [{ ...candidate, source: 'registered' }] });
  await render(api.view());
  await click(button('Capture screens'));
  expect(textOf(dialog())).toContain('Run saved scenarios from the comparison');
  expect(textOf(dialog())).toContain('project settings');
  expect(checkbox('Capture a component')?.getAttribute('aria-checked')).toBe('false');
  expect(checkbox('Save as a project scenario')?.getAttribute('aria-checked')).toBe('false');
  await click(button('Run and capture'));
  expect(api.captureProofBriefOnce.mock.calls[0]?.[1].component).toBeUndefined();
  expect(api.captureProofBriefOnce.mock.calls[0]?.[1].saveAs).toBeUndefined();
});

it('recovers edited options for the same command after a conflict and honors updated save access', async () => {
  const api = setup();
  api.captureProofBriefOnce.mockRejectedValueOnce(
    new ApiError(409, 'REVISION_CONFLICT', 'changed'),
  );
  await render(api.view());
  await click(button('Capture screens'));
  await fill('route', '/cart');
  await click(checkbox('Dark'));
  await click(checkbox('Capture a component'));
  await fill('selector', '#pay');
  await click(checkbox('Save as a project scenario'));
  await fill('saveAs', 'Checkout');
  await click(button('Run and save'));
  api.proofCaptureOptions.mockResolvedValueOnce({
    baseTree: BASE,
    headTree: HEAD,
    copyGeneration: 7,
    fingerprint: 'a'.repeat(64),
    canSave: false,
    candidates: [
      { ...candidate, id: 'other', command: 'pnpm docs' },
      { ...candidate, readiness: { kind: 'text', value: 'Ready', timeoutMs: 9000 } },
    ],
  });
  await click(button('Refresh options'));
  expect(dialog()?.querySelector<HTMLInputElement>('input[name="route"]')?.value).toBe('/cart');
  expect(dialog()?.querySelector<HTMLInputElement>('input[name="selector"]')?.value).toBe('#pay');
  expect(checkbox('Save as a project scenario')).toBeUndefined();
  expect(api.captureProofBriefOnce).toHaveBeenCalledOnce();
  await click(button('Run and capture'));
  const request = api.captureProofBriefOnce.mock.calls[1]?.[1];
  expect(request).toMatchObject({
    candidateId: candidate.id,
    fingerprint: 'a'.repeat(64),
    route: '/cart',
    component: { selector: '#pay', state: 'default' },
    themes: ['light', 'dark'],
    readiness: { kind: 'text', value: 'Ready', timeoutMs: 9000 },
  });
  expect(request?.saveAs).toBeUndefined();
});

it('never carries over the draft or save consent to a different working copy', async () => {
  const api = setup();
  api.captureProofBriefOnce.mockRejectedValueOnce(
    new ApiError(409, 'REVISION_CONFLICT', 'changed'),
  );
  await render(api.view());
  await click(button('Capture screens'));
  await fill('route', '/cart');
  await click(checkbox('Capture a component'));
  await fill('selector', '#pay');
  await click(checkbox('Save as a project scenario'));
  await fill('saveAs', 'Checkout');
  await click(button('Run and save'));
  api.proofCaptureOptions.mockResolvedValueOnce({
    baseTree: BASE,
    headTree: HEAD,
    copyGeneration: 8,
    fingerprint: 'b'.repeat(64),
    canSave: true,
    candidates: [candidate],
  });
  await click(button('Refresh options'));
  expect(dialog()?.querySelector<HTMLInputElement>('input[name="route"]')?.value).toBe('/shop');
  expect(dialog()?.querySelector('input[name="selector"]')).toBeNull();
  expect(dialog()?.querySelector('input[name="saveAs"]')).toBeNull();
  expect(api.captureProofBriefOnce).toHaveBeenCalledOnce();
});
