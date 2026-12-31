import type {
  ChecksCompareBlock,
  CriteriaMatrixBlock,
  ProofBriefView,
  ProofProvenance,
  ReviewGuideView,
  ScreenProposal,
  VisualCapturePair,
  VisualCompareBlock,
} from '@corral/contracts';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, vi } from 'vitest';
import messages from '../../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import ko from '../../../../../../packages/react/src/messages/ko.json' with { type: 'json' };

import {
  BriefAnchorContext,
  type BriefTarget,
  briefAnchor,
} from '../../../workbench/briefAnchor.ts';

export { messages };

export const BASE = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
export const HEAD = 'f0e1d2c3b4a5968778695a4b3c2d1e0f98765432';
export const OLDER = '0123456789abcdef0123456789abcdef01234567';
const at = '2026-12-01T10:00:00.000Z';

type Kind<K extends ProofProvenance['kind']> = Extract<ProofProvenance, { kind: K }>;

export const observed = (tree = HEAD): Kind<'observed'> => ({
  kind: 'observed',
  tree,
  sourceKind: 'verification_report',
  sourceId: 'verification_head',
  recordedAt: at,
});
export const stale = (recordedTree = OLDER, currentTree = HEAD): Kind<'stale'> => ({
  kind: 'stale',
  recordedTree,
  currentTree,
  sourceKind: 'verification_report',
  sourceId: 'verification_old',
  recordedAt: at,
});
export const agentSummary: ProofProvenance = { kind: 'agent_summary' };
export const unavailable = (reason: Kind<'unavailable'>['reason']): Kind<'unavailable'> => ({
  kind: 'unavailable',
  reason,
});

export const criteriaBlock = (block: Partial<CriteriaMatrixBlock> = {}): CriteriaMatrixBlock => ({
  kind: 'criteria_matrix',
  rows: [],
  unlinkedChecks: [],
  latestVerdict: null,
  provenance: agentSummary,
  ...block,
});

export const checksBlock = (block: Partial<ChecksCompareBlock> = {}): ChecksCompareBlock => ({
  kind: 'checks_compare',
  rows: [],
  provenance: observed(),
  ...block,
});

export const pair = (overrides: Partial<VisualCapturePair> = {}): VisualCapturePair => ({
  baseTree: BASE,
  headTree: HEAD,
  scenarioId: 'home',
  scenarioRevision: 1,
  viewport: { label: 'desktop', width: 1280, height: 800 },
  theme: 'light',
  base: { captureId: 'capture_base', width: 1280, height: 800, provenance: observed(BASE) },
  head: { captureId: 'capture_head', width: 1280, height: 800, provenance: observed(HEAD) },
  pixelDiffRatio: 0.034,
  provenance: observed(),
  ...overrides,
});

export const visualBlock = (block: Partial<VisualCompareBlock> = {}): VisualCompareBlock => ({
  kind: 'visual_compare',
  pairs: [],
  provenance: unavailable('not_run'),
  ...block,
});

export const orderScreen = {
  route: '/orders',
  actions: [
    { kind: 'click', role: 'button', name: 'Filters' },
    { kind: 'select', role: 'combobox', name: 'Status', value: 'Pending' },
  ],
  ready: { text: 'Matching orders' },
  focus: 'Pending orders',
  reason: 'The status filter changed.',
  files: ['src/Orders.tsx'],
} satisfies ScreenProposal;

export const reviewGuide: ReviewGuideView = {
  guideId: 'guide_one',
  comparison: {
    bindingId: 'repository',
    sessionId: 'session',
    copyGeneration: 1,
    baseRef: 'refs/corral/session/base',
    baseTree: BASE,
    headRef: 'refs/heads/session',
    headSha: HEAD,
    headTree: HEAD,
    mergeBase: BASE,
    criteriaHash: 'd'.repeat(64),
  },
  status: 'current',
  provenance: { kind: 'agent_summary', recordedAt: at },
  stops: [
    {
      title: 'Read the parser',
      rationale: 'Follow the new token handling.',
      filePath: 'src/parser.ts',
      startLine: 12,
      endLine: 15,
    },
  ],
  coverage: { totalFiles: 5, coveredFiles: 2, uncoveredFiles: ['a.ts', 'b.ts', 'c.ts'] },
};

export const briefView = (brief: Partial<ProofBriefView> = {}): ProofBriefView => ({
  sessionId: 'session',
  baseTree: BASE,
  headTree: HEAD,
  latestVerdict: 'revise',
  overallProvenance: observed(),
  criteriaMatrix: criteriaBlock(),
  checksCompare: checksBlock(),
  visualCompare: visualBlock(),
  extraBlocks: [],
  ...brief,
});

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.unstubAllGlobals();
});

export async function render(node: ReactNode, target?: BriefTarget, locale: 'en' | 'ko' = 'en') {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  Element.prototype.getAnimations ??= () => [];
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  let at = 0;
  let opening = target ? { sessionId: 'session', anchor: briefAnchor(++at, target) } : null;
  const draw = (next: ReactNode) =>
    act(async () => {
      node = next;
      root.render(
        <IntlProvider locale={locale} messages={locale === 'ko' ? ko : messages} timeZone="UTC">
          <BriefAnchorContext value={opening}>{next}</BriefAnchorContext>
        </IntlProvider>,
      );
    });
  await draw(node);
  for (let i = 0; i < 3; i++) await act(async () => {});
  return {
    container,
    rerender: draw,
    anchorBrief: (sessionId: string, target?: BriefTarget) => {
      opening = target ? { sessionId, anchor: briefAnchor(++at, target) } : null;
      return draw(node);
    },
  };
}

export const textOf = (element: Element | null | undefined) =>
  element?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

export async function press(element: Element, key: string, init: KeyboardEventInit = {}) {
  await act(async () => {
    (element as HTMLElement).focus();
    element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...init }));
  });
}

export async function click(element: Element | null | undefined) {
  if (!element) throw new Error('Nothing to click');
  await act(async () => (element as HTMLElement).click());
}

function RouterLink({
  children,
  to,
  params,
  search,
  ...rest
}: {
  children?: ReactNode;
  to: string;
  params?: Record<string, string>;
  search?: Record<string, string>;
}) {
  return (
    <a
      {...rest}
      href={`${to.replace('$sessionId', params?.sessionId ?? '')}?${new URLSearchParams(search).toString()}`}
    >
      {children}
    </a>
  );
}

export const routerMock = () => ({ Link: RouterLink, useNavigate: () => async () => {} });

export const captureOffer = {
  sessionId: 'session',
  runId: 'run_2',
  candidateId: 'option_checkout',
  scenarioName: 'Checkout',
  route: '/checkout',
  viewports: ['Desktop', 'Mobile'],
  recipe: {
    command: 'pnpm dev',
    cwd: 'apps/web',
    preparation: 'pnpm_frozen' as const,
    installCommand:
      'pnpm install --frozen-lockfile --ignore-scripts --ignore-pnpmfile --no-runtime',
  },
  scopeHash: 'f'.repeat(64),
};
