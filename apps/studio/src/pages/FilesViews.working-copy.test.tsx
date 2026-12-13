// @vitest-environment jsdom
import { ApiError } from '@corral/client';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { expect, it, vi } from 'vitest';
import messages from '../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { WORKSPACE_CHANGED, WorkingCopyPanel } from './FilesViews.tsx';

const fixture = vi.hoisted(() => ({
  copy: null as unknown,
  server: false,
  refs: vi.fn(async (_scope: unknown, _offset: number) => ({
    refs: [] as { ref: string; commit: string }[],
    nextOffset: null as number | null,
    truncated: false,
  })),
  create: vi.fn(async (_id: string, _options?: { baseRef?: string }) => null),
  binding: { isGit: true, status: { head: 'main', changed: 0 } } as unknown,
}));
vi.mock('../services.tsx', () => {
  const workspaces = {
    binding: async () => fixture.binding,
    worktree: async () => fixture.copy,
    gitRefs: fixture.refs,
    createWorktree: fixture.create,
  };
  return { useServices: () => ({ workspaces, mode: fixture.server ? 'server' : 'browser' }) };
});
vi.mock('../workbench/navigation.ts', () => ({
  useSettingsNavigation: () => ({ link: () => ({ to: '/' }) }),
}));
vi.mock('../workbench/CheckpointPanel.tsx', () => ({ CheckpointPanel: () => null }));
vi.mock('../workbench/CopyRemovalDialog.tsx', () => ({ CopyRemovalDialog: () => null }));
vi.mock('@tanstack/react-router', () => ({
  Link: ({
    to,
    params,
    children,
    ...props
  }: {
    to: string;
    params?: { sessionId: string };
    children?: ReactNode;
  }) => (
    <a {...props} href={to.replace('$sessionId', params?.sessionId ?? '')}>
      {children}
    </a>
  ),
}));

it('without a copy, the panel is the shared empty view with the one next step inside it', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  fixture.copy = null;
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en" messages={messages} timeZone="UTC">
          <WorkingCopyPanel sessionId="session" projectId="project" />
        </IntlProvider>,
      ),
    );
    const region = container.querySelector('section');
    expect(region?.getAttribute('aria-label')).toBe(messages.Files.copyHeading);
    const empty = region?.querySelector('[data-slot="empty-view"]');
    expect(empty?.textContent).toContain(messages.Files.noCopyTitle);
    // The step sits inside the dashed empty state, not after it.
    const frame = empty?.querySelector('[data-slot="empty-state"]');
    expect(frame?.className).toContain('border-dashed');
    const picker = frame?.querySelector('[aria-label="Base branch"]');
    const controls = frame?.lastElementChild;
    expect(controls?.contains(picker ?? null)).toBe(true);
    const make = controls?.lastElementChild;
    expect(make?.tagName).toBe('BUTTON');
    expect(make?.textContent).toBe('Make a worktree from main');
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it('an open copy card follows creation and removal from another entry point', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  fixture.copy = null;
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en" messages={messages} timeZone="UTC">
          <WorkingCopyPanel sessionId="session" projectId="project" />
        </IntlProvider>,
      ),
    );
    expect(container.querySelector('a[href="/sessions/session/review"]')).toBeNull();
    fixture.copy = { baseCommit: 'a'.repeat(40), missing: false };
    await act(async () => window.dispatchEvent(new Event(WORKSPACE_CHANGED)));
    expect(container.querySelector('a[href="/sessions/session/review"]')).not.toBeNull();
    // Under the worktree's title, the line says where it was made from without naming it again.
    expect(container.textContent).toContain('Made from commit aaaaaaa');
    expect(container.textContent).not.toContain('aaaaaaaa');
    expect(container.textContent).not.toContain('Worktree from commit');
    fixture.copy = null;
    await act(async () => window.dispatchEvent(new Event(WORKSPACE_CHANGED)));
    expect(container.querySelector('a[href="/sessions/session/review"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

// glossary.md, "Terms with an explanation": the worktree's title explains the term by one icon right after
// it; without a worktree, the empty state's title is the place.
const terms = messages.Terms as Record<string, string | { name: string; meaning: string }>;
const about = messages.Terms.about.replace('{term}', 'Worktree');
const described = (hint: Element) =>
  document.getElementById(hint.getAttribute('aria-describedby') ?? '')?.textContent;

it.each([
  ['without a worktree', null, () => messages.Files.noCopyTitle, '[data-slot="empty-state"] *'],
  [
    'with a worktree',
    { baseCommit: 'a'.repeat(40), missing: false },
    () => messages.Files.copyHeading,
    'h3#copy-heading',
  ],
])('%s, explains the term once, right after its title', async (_state, copy, title, selector) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  fixture.copy = copy;
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en" messages={messages} timeZone="UTC">
          <WorkingCopyPanel sessionId="session" projectId="project" />
        </IntlProvider>,
      ),
    );
    const hints = [...container.querySelectorAll('[data-term-hint]')];
    expect(hints).toHaveLength(1);
    const hint = hints[0] as HTMLElement;
    expect(hint.dataset.termHint).toBe('paddock');
    expect(hint.getAttribute('aria-label')).toBe(about);
    expect(described(hint)).toBe((terms.paddock as { meaning: string } | undefined)?.meaning);
    const heading = [...container.querySelectorAll(selector)].find(
      (element) => element.textContent === title(),
    );
    // A sibling right after the title, so the title still reads as itself.
    expect(heading).toBeDefined();
    expect(heading?.contains(hint)).toBe(false);
    expect(heading?.nextElementSibling).toBe(hint);
    // The empty title may wrap in a narrow pane: its icon stands on the first line
    // (features/term-hints.md). The worktree heading is one fixed word.
    if (copy === null) {
      expect(hint.classList.contains('my-[calc((1lh-1.5rem)/2)]')).toBe(true);
      expect(heading?.parentElement?.classList.contains('items-start')).toBe(true);
    }
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it('a folder that is not a Git repository cannot make a worktree and says why', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  fixture.copy = null;
  fixture.binding = { isGit: false, status: null };
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en" messages={messages} timeZone="UTC">
          <WorkingCopyPanel sessionId="session" projectId="project" />
        </IntlProvider>,
      ),
    );
    const frame = container.querySelector('[data-slot="empty-state"]');
    expect(frame?.textContent).toContain(messages.Files.notGitCopy);
    const make = frame?.lastElementChild as HTMLButtonElement | null | undefined;
    expect(make?.textContent).toBe(messages.Commands.makeCopy);
    expect(make?.disabled).toBe(true);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    fixture.binding = { isGit: true, status: { head: 'main', changed: 0 } };
    vi.unstubAllGlobals();
  }
});

it('keeps Source HEAD usable when branches fail, pages on demand, and creates from the selected ref', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  );
  const animation = Object.getOwnPropertyDescriptor(Element.prototype, 'getAnimations');
  Object.defineProperty(Element.prototype, 'getAnimations', {
    configurable: true,
    value: () => [],
  });
  fixture.copy = null;
  fixture.server = true;
  vi.stubGlobal('fetch', async () => Response.json([]));
  const ref = 'refs/heads/release';
  fixture.refs
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({
      refs: [{ ref: 'refs/heads/main', commit: 'a'.repeat(40) }],
      nextOffset: 1,
      truncated: false,
    })
    .mockResolvedValue({
      refs: [{ ref, commit: 'b'.repeat(40) }],
      nextOffset: null,
      truncated: false,
    });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en" messages={messages} timeZone="UTC">
          <WorkingCopyPanel sessionId="session" projectId="project" />
        </IntlProvider>,
      ),
    );
    const picker = () => container.querySelector<HTMLButtonElement>('[aria-label="Base branch"]');
    const row = (label: string) =>
      [...document.querySelectorAll<HTMLElement>('[role="option"],button')].find(
        (x) => x.textContent === label,
      );
    const pick = async (label: string) => {
      if (picker()?.getAttribute('aria-expanded') !== 'true')
        await act(async () => picker()?.click());
      await vi.waitFor(() => expect(row(label)).toBeDefined());
      await act(async () => row(label)?.click());
    };
    expect(picker()?.textContent).toContain('Source HEAD');
    await pick('Retry');
    await pick('More branches');
    await pick('release');
    fixture.create.mockRejectedValueOnce(
      new ApiError(404, 'TARGET_NOT_FOUND', 'private repository error'),
    );
    await act(async () => row(messages.Commands.makeCopy)?.click());
    await vi.waitFor(() =>
      expect(fixture.create).toHaveBeenCalledWith('session', { baseRef: ref }),
    );
    expect(picker()?.textContent).toContain('release');
    expect(container.textContent).toContain('Choose another base branch.');
    expect(container.textContent).not.toContain('private repository error');
    await pick('Source HEAD');
    await act(async () => row('Make a worktree from main')?.click());
    expect(fixture.create).toHaveBeenLastCalledWith('session');
    await pick('Source HEAD + uncommitted changes');
    fixture.create.mockRejectedValueOnce(
      new ApiError(403, 'CAPABILITY_DENIED', 'internal', { reason: 'intent_to_add' }),
    );
    await act(async () => row(messages.Commands.makeCopy)?.click());
    expect(fixture.create).toHaveBeenLastCalledWith('session', { source: 'working_tree' });
    expect(container.textContent).toContain('git add -N');
    expect(picker()?.textContent).toContain('uncommitted changes');
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    if (animation) Object.defineProperty(Element.prototype, 'getAnimations', animation);
    else Reflect.deleteProperty(Element.prototype, 'getAnimations');
    fixture.refs.mockReset();
    fixture.server = false;
    fixture.create.mockClear();
  }
});

it('reads the exact conversation removal receipt and names the automatic rule in the existing empty state', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  fixture.server = true;
  fixture.copy = null;
  const fetch = vi.fn(async (_input: RequestInfo | URL) =>
    Response.json([
      {
        projectId: 'project',
        sessionId: 'session',
        copyGeneration: 2,
        commandId: 'clean',
        outcome: 'removed',
        trigger: 'automatic',
        rule: 'pr_merged',
        reasons: [],
        recordedAt: '2026-01-01T01:00:00Z',
      },
    ]),
  );
  vi.stubGlobal('fetch', fetch);
  const box = document.createElement('div');
  document.body.append(box);
  const root = createRoot(box);
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en" messages={messages} timeZone="UTC">
          <WorkingCopyPanel projectId="project" sessionId="session" />
        </IntlProvider>,
      ),
    );
    expect(box.querySelector('[data-slot="empty-view"]')?.textContent).toContain(
      'Worktree removed automatically · PR merged',
    );
    expect(box.textContent).not.toContain(messages.Files.noCopyTitle);
    expect(box.textContent).toContain('Make a worktree from main');
    expect(box.querySelector('[aria-label="Base branch"]')).toBeInstanceOf(HTMLButtonElement);
    expect(fetch.mock.calls.map((call) => call[0])).toContain(
      '/api/v1/projects/project/worktree-cleanup/receipts?sessionId=session',
    );
    fetch.mockImplementation(async () =>
      Response.json([
        {
          projectId: 'project',
          sessionId: 'session',
          outcome: 'removed',
          rule: 'candidate',
          trigger: 'manual',
        },
      ]),
    );
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(box.querySelector('[data-slot="empty-view"]')?.textContent).toContain(
      messages.Files.noCopyTitle,
    );
    expect(box.textContent).not.toContain('Worktree removed automatically');
  } finally {
    fixture.server = false;
    await act(async () => root.unmount());
    box.remove();
    vi.unstubAllGlobals();
  }
});
