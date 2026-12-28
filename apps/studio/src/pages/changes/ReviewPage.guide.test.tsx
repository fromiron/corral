// @vitest-environment jsdom
import type { ReviewCommentView } from '@corral/client';
import type { ProofBriefView, ReviewGuideView } from '@corral/contracts';
import type { WorkSession } from '@corral/core';
import { act, useState } from 'react';
import { expect, it, vi } from 'vitest';
import type { ReviewSearch } from '../../workbench/panels/routes.ts';
import {
  BASE,
  briefView,
  click,
  HEAD,
  OLDER,
  render,
  reviewGuide,
  textOf,
} from './brief/brief.fixture.tsx';
import { ReviewContent } from './ReviewPage.tsx';

const fixture = vi.hoisted(() => ({ services: {} as Record<string, unknown> }));
vi.mock('../../services.tsx', () => ({ useServices: () => fixture.services }));
vi.mock('../FilesViews.tsx', () => ({ useBinding: () => ({ binding: null, failed: null }) }));
vi.mock('./LspProposals.tsx', () => ({ LspProposals: () => null }));
vi.mock('@tanstack/react-router', async () =>
  (await import('./brief/brief.fixture.tsx')).routerMock(),
);
vi.mock('../../workbench/useModels.ts', () => ({ useModelProfiles: () => null }));
vi.mock('../../workbench/PierreCode.tsx', () => ({
  DiffCode: ({ selection }: { selection?: { start: number; end: number } | null }) => (
    <div
      data-testid="diff"
      data-selection={selection ? `${selection.start}-${selection.end}` : ''}
    />
  ),
}));

const session = {
  sessionId: 'session',
  projectId: 'project',
  choice: null,
  title: 'Changes',
  objective: '',
  pinned: false,
  revision: 1,
  createdAt: '2026-11-10T00:00:00Z',
  updatedAt: '2026-11-10T00:00:00Z',
  archivedAt: null,
  autoStart: true,
  entries: [],
} satisfies WorkSession;
const stops = [
  ...reviewGuide.stops,
  {
    title: 'Check the caller',
    rationale: 'The caller passes the new token.',
    filePath: 'src/caller.ts',
    startLine: 3,
    endLine: 3,
  },
];
const guide: ReviewGuideView = {
  ...reviewGuide,
  stops,
  coverage: { totalFiles: 4, coveredFiles: 2, uncoveredFiles: ['pnpm-lock.yaml', 'src/late.ts'] },
};

async function open({
  shown = guide,
  scope = 'session',
  copyGeneration = 1,
  width = 1200,
}: {
  shown?: ReviewGuideView;
  scope?: 'session' | 'review';
  copyGeneration?: number;
  width?: number;
} = {}) {
  class ImmediateWorker {
    onmessage: ((event: MessageEvent) => void) | null = null;
    postMessage(message: { path: string }) {
      queueMicrotask(() =>
        this.onmessage?.({ data: { diff: { name: message.path, hunks: [] } } } as MessageEvent),
      );
    }
    terminate() {}
  }
  vi.stubGlobal('Worker', ImmediateWorker);
  const brief: ProofBriefView = briefView({ reviewGuide: shown });
  const generateReviewGuide = vi.fn(async () => guide);
  fixture.services = {
    mode: 'server',
    live: true,
    workspaceId: 'host',
    transport: { listRuns: async () => [] },
    repository: { getSession: async () => session },
    workspaces: {
      proofBrief: vi.fn(async () => brief),
      generateReviewGuide,
      worktree: async () => ({ missing: false, reviewed: true, copyGeneration }),
      comments: async (): Promise<ReviewCommentView[]> => [],
      changes: async (_id: string, range: { kind: string }) => ({
        from: range.kind === 'review' ? OLDER : BASE,
        to: HEAD,
        unavailable: null,
        files: ['src/caller.ts', 'src/late.ts', 'src/parser.ts', 'pnpm-lock.yaml'].map((path) => ({
          path,
          status: 'modified',
          additions: 1,
          deletions: 1,
          binary: false,
          provenance: 'managed_agent',
        })),
      }),
      fileVersions: async (_s: string, _f: string, _t: string, path: string) => ({
        path,
        before: { kind: 'text', text: 'old\n' },
        after: { kind: 'text', text: 'new\n'.repeat(20) },
      }),
      verifications: async () => [],
      fileOperations: async () => [],
      decisions: async () => [],
      integrations: async () => [],
    },
  };
  const reportWidth = () =>
    vi.stubGlobal(
      'ResizeObserver',
      class {
        readonly report: ResizeObserverCallback;
        constructor(report: ResizeObserverCallback) {
          this.report = report;
        }
        observe(target: Element) {
          this.report(
            [{ target, contentRect: { width } } as unknown as ResizeObserverEntry],
            this as unknown as ResizeObserver,
          );
        }
        unobserve() {}
        disconnect() {}
      },
    );
  Element.prototype.scrollIntoView ??= () => {};
  function Host() {
    useState(reportWidth);
    const [search, setSearch] = useState<ReviewSearch>({ scope });
    return (
      <ReviewContent
        evidence
        session={session}
        search={search}
        onSearch={(patch) => setSearch((previous) => ({ ...previous, ...patch }))}
      />
    );
  }
  const { container: page } = await render(<Host />);
  await vi.waitFor(() =>
    expect(page.querySelector('[data-testid="review-guide-nav"]')).not.toBeNull(),
  );
  const nav = page.querySelector<HTMLElement>('[data-testid="review-guide-nav"]')!;
  const stop = (title: string) =>
    [...nav.querySelectorAll<HTMLButtonElement>('ol button')].find((button) =>
      button.textContent?.includes(title),
    );
  const named = (label: string, within: HTMLElement = page) =>
    [...within.querySelectorAll<HTMLButtonElement>('button')].filter(
      (button) => textOf(button) === label,
    );
  return { page, nav, stop, named, generateReviewGuide };
}

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));

it('opens each stop at its lines, keeps the focus on it and says why it matters', async () => {
  const f = await open();
  const files = [...f.page.querySelectorAll<HTMLElement>('button[data-review-file]')].map(
    (row) => row.dataset.reviewFile,
  );
  expect(files).toEqual(['src/caller.ts', 'src/late.ts', 'src/parser.ts', 'pnpm-lock.yaml']);
  expect(f.nav.textContent).toContain('Agent summary');
  const parser = f.stop('Read the parser')!;
  parser.focus();
  await click(parser);
  await settle();
  expect(document.activeElement).toBe(parser);
  expect(parser.getAttribute('aria-current')).toBe('step');
  expect(f.nav.textContent).toContain('Follow the new token handling.');
  expect(f.nav.textContent).not.toContain('The caller passes the new token.');
  expect(f.page.querySelector('section[aria-label="src/parser.ts"]')).not.toBeNull();
  await vi.waitFor(() =>
    expect(f.page.querySelector<HTMLElement>('[data-testid="diff"]')?.dataset.selection).toBe(
      '12-15',
    ),
  );
  await click(f.stop('Check the caller'));
  expect(f.nav.querySelectorAll('[aria-current="step"]')).toHaveLength(1);
  expect(f.stop('Check the caller')?.getAttribute('aria-current')).toBe('step');
  await click(f.page.querySelector('button[data-review-file="src/late.ts"]'));
  expect(f.nav.querySelector('[aria-current]')).toBeNull();
});

it('starts folded in a narrow review and opens the chosen file in the list', async () => {
  const f = await open({ width: 390 });
  const toggle = f.nav.querySelector<HTMLButtonElement>('button[aria-expanded]')!;
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  await click(toggle);
  await click(f.stop('Read the parser'));
  expect(
    f.page
      .querySelector('button[data-review-file="src/parser.ts"]')
      ?.closest('li')
      ?.querySelector('[data-testid="file-diff"]'),
  ).not.toBeNull();
});

it('takes the focus to the opened file in a narrow review and leads back to the stop', async () => {
  const f = await open({ width: 390 });
  expect(f.named('Back to the guide')).toHaveLength(0);
  await click(f.nav.querySelector('button[aria-expanded]'));
  const stop = f.stop('Read the parser')!;
  stop.focus();
  await click(stop);
  await settle();
  const row = f.page.querySelector<HTMLElement>('button[data-review-file="src/parser.ts"]');
  expect(document.activeElement).toBe(row);
  const back = f.named('Back to the guide');
  expect(back).toHaveLength(1);
  expect(row?.closest('li')?.contains(back[0]!)).toBe(true);
  expect(back[0]!.compareDocumentPosition(row!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  await click(back[0]);
  expect(document.activeElement).toBe(stop);
  await click(f.nav.querySelector('button[aria-expanded]'));
  await click(f.named('Back to the guide')[0]);
  expect(document.activeElement).toBe(f.nav.querySelector('button[aria-expanded]'));
});

it('moves the focus to the first file of the list the guide leaves out', async () => {
  const f = await open();
  await click(f.named('2 files not in the guide', f.nav)[0]);
  expect((document.activeElement as HTMLElement).dataset.reviewFile).toBe('src/late.ts');
});

it.each([
  ['a guide of the changes since last read', { shown: { ...guide, scope: 'since_read' as const } }],
  ['another copy of the worktree', { copyGeneration: 2 }],
  ['another displayed range', { scope: 'review' as const }],
])('reads as plain text for %s', async (_name, options) => {
  const f = await open(options);
  expect(f.nav.querySelectorAll('ol button')).toHaveLength(0);
  expect(f.nav.textContent).toContain('Read the parser');
  expect(f.nav.textContent).toContain('Follow the new token handling.');
  expect(f.named('2 files not in the guide', f.nav)).toHaveLength(0);
  expect(f.named('Regenerate')).toHaveLength(0);
});

it('keeps a stale guide readable, links nothing and regenerates only when asked, from one place', async () => {
  const f = await open({
    shown: { ...guide, status: 'stale', staleReason: 'files_changed' },
  });
  expect(f.nav.querySelectorAll('ol button')).toHaveLength(0);
  expect(f.nav.textContent).toContain('Follow the new token handling.');
  await click(f.page.querySelector('[data-evidence="guide"] button[aria-expanded]'));
  expect(f.named('Regenerate')).toHaveLength(1);
  expect(f.generateReviewGuide).not.toHaveBeenCalled();
  await click(f.named('Regenerate', f.nav)[0]);
  expect(f.generateReviewGuide).toHaveBeenCalledExactlyOnceWith(
    'session',
    expect.objectContaining({ scope: 'session' }),
  );
});

it('says the reading order once: the evidence row keeps the coverage and drops the stops', async () => {
  const f = await open();
  await click(f.page.querySelector('[data-evidence="guide"] button[aria-expanded]'));
  const row = f.page.querySelector('[data-testid="brief-review-guide"]');
  expect(row?.textContent).toContain('2 of 4 changed files covered');
  expect(row?.textContent).not.toContain('Read the parser');
});
