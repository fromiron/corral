// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { expect, it, vi } from 'vitest';
import messages from '../../../../packages/react/src/messages/en.json' with { type: 'json' };
import korean from '../../../../packages/react/src/messages/ko.json' with { type: 'json' };
import { CheckpointPanel } from './CheckpointPanel.tsx';

const fixture = vi.hoisted(() => ({ services: {} }));
vi.mock('../services.tsx', () => ({ useServices: () => fixture.services }));
vi.mock('../pages/FilesViews.tsx', () => ({ WORKSPACE_CHANGED: 'workspace-changed' }));
vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    to,
    search,
    params,
    ...rest
  }: {
    children?: unknown;
    to: string;
    search?: unknown;
    params?: { sessionId?: string };
  }) => (
    <a
      {...rest}
      href={to.replace('$sessionId', params?.sessionId ?? '')}
      data-search={JSON.stringify(search ?? null)}
    >
      {children as never}
    </a>
  ),
}));

it('shows checkpoint timestamps and source requests without merging identical trees', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const checkpoints = [1, 2].map((n) => ({
    checkpointId: `checkpoint${n}`,
    kind: 'before_run',
    label: n === 1 ? 'Before Run' : 'Message branch baseline',
    target: 'working_copy',
    state: 'ready',
    tree: 'a'.repeat(40),
    runId: `run${n}`,
    createdAt: `2026-10-27T0${n}:00:00Z`,
    pinned: false,
  }));
  fixture.services = {
    mode: 'server',
    workspaces: {
      // A step's start record serves "Run again from here", not a restore in place.
      checkpoints: async () => ({
        checkpoints: [
          ...checkpoints,
          {
            ...checkpoints[1],
            checkpointId: 'step_1',
            kind: 'step_start',
            label: 'Step start',
            createdAt: '2026-10-27T03:00:00Z',
            pinned: true,
          },
        ],
        restores: [],
      }),
    },
    repository: {
      getSession: async () => ({
        entries: [
          { runId: 'run1', text: 'First request' },
          { runId: 'run2', text: 'Second request' },
        ],
      }),
    },
  };
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en" messages={messages} timeZone="UTC">
          <CheckpointPanel sessionId="session" />
        </IntlProvider>,
      ),
    );
    const rows = container.querySelectorAll('[data-testid="checkpoint-row"]');
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain('First request');
    expect(rows[0]?.textContent?.match(/Before Run/g)).toHaveLength(1);
    expect(rows[1]?.textContent).toContain('Second request');
    expect(rows[1]?.textContent).not.toContain('Message branch baseline');
    expect(rows[1]?.textContent).toContain('No changes since the previous checkpoint');
    expect([...container.querySelectorAll('time')].map((time) => time.dateTime)).toEqual(
      checkpoints.map((item) => item.createdAt),
    );
  } finally {
    await act(async () => root.unmount());
  }
});

it('names a checkpoint saved before a restore in the app language, not by the server label', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const saved = (checkpointId: string, kind: string, label: string, hour: number) => ({
    checkpointId,
    kind,
    label,
    target: 'working_copy',
    state: 'ready',
    tree: `${hour}`.repeat(40),
    createdAt: `2026-10-27T0${hour}:00:00Z`,
    pinned: false,
  });
  fixture.services = {
    mode: 'server',
    workspaces: {
      checkpoints: async () => ({
        checkpoints: [
          saved('kept', 'before_restore', 'Before checkpoint restore', 3),
          saved('merged', 'before_restore', 'Before whole-file integration', 2),
          saved('asked', 'before_request', 'Before request', 1),
          { ...saved('direct', 'before_run', 'Before request', 0), target: 'original' },
        ],
        restores: [
          {
            operationId: 'restore_1',
            checkpointId: 'asked',
            beforeCheckpointId: 'kept',
            from: 'a'.repeat(40),
            to: 'b'.repeat(40),
            state: 'applied',
            createdAt: '2026-10-27T03:00:00Z',
          },
        ],
      }),
    },
    repository: { getSession: async () => ({ entries: [] }) },
  };
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="ko" messages={korean} timeZone="UTC">
          <CheckpointPanel sessionId="session" />
        </IntlProvider>,
      ),
    );
    const rows = [...container.querySelectorAll('[data-testid="checkpoint-row"]')].map(
      (row) => row.textContent ?? '',
    );
    expect(rows[0]).toContain('체크포인트 복구 전');
    expect(rows[1]).toContain('복구 전');
    expect(rows[1]).not.toContain('체크포인트 복구 전');
    expect(rows[2]).toContain('요청 전');
    expect(rows[3]).toContain('실행 전 · 원본 폴더');
    expect(container.textContent).not.toMatch(/Before|Checkpoints\./);
  } finally {
    await act(async () => root.unmount());
  }
});

it('does not execute a restore whose preview has no changed files', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const restore = vi.fn();
  const item = {
    checkpointId: 'empty',
    kind: 'before_run',
    target: 'working_copy',
    state: 'ready',
    tree: 'a'.repeat(40),
    manifestHash: 'b'.repeat(64),
    createdAt: '2026-10-27T00:00:00Z',
    pinned: false,
  };
  fixture.services = {
    mode: 'server',
    workspaces: {
      checkpoints: async () => ({ checkpoints: [item], restores: [] }),
      planCheckpointRestore: async () => ({
        checkpointId: item.checkpointId,
        manifestHash: item.manifestHash,
        expectedTree: item.tree,
        targetTree: item.tree,
        files: [],
      }),
      restoreCheckpoint: restore,
    },
    repository: { getSession: async () => ({ entries: [] }) },
  };
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en" messages={messages} timeZone="UTC">
          <CheckpointPanel sessionId="session" />
        </IntlProvider>,
      ),
    );
    await act(async () =>
      [...container.querySelectorAll('button')]
        .find((button) => button.textContent === 'Preview restore')
        ?.click(),
    );
    const button = [...container.querySelectorAll('button')].find(
      (button) => button.textContent === 'Restore worktree',
    );
    expect(button?.disabled).toBe(true);
    await act(async () => button?.click());
    expect(restore).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Already matches this checkpoint');
  } finally {
    await act(async () => root.unmount());
  }
});

// features/permission-surface.md "직접 모드": a direct plan says which files it leaves alone and
// why, shows the real trees, and still sends the plan's own confirmation value back unchanged.
it.each(['en', 'ko'] as const)(
  'a direct restore plan lists the files it does not restore, with why (%s)',
  async (locale) => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    const words = (
      await import(`../../../../packages/react/src/messages/${locale}.json`, {
        with: { type: 'json' },
      })
    ).default as typeof messages;
    const restore = vi.fn(async () => ({}));
    const item = {
      checkpointId: 'before_request',
      kind: 'before_run',
      label: 'Before request',
      target: 'original',
      state: 'ready',
      tree: 'a'.repeat(40),
      manifestHash: 'b'.repeat(64),
      createdAt: '2026-10-27T00:00:00Z',
      pinned: false,
    };
    const plan = {
      target: 'original',
      checkpointId: item.checkpointId,
      manifestHash: item.manifestHash,
      expectedTree: 'e'.repeat(64),
      currentTree: 'c'.repeat(40),
      targetTree: 'a'.repeat(40),
      excludedPaths: [
        { path: 'src/shared.ts', reason: 'ambiguous' },
        { path: 'build/out.log', reason: 'unfinished' },
      ],
      excludedCounts: { ambiguous: 3, unfinished: 1 },
      files: [{ path: 'src/own.ts', status: 'modified' }],
    };
    fixture.services = {
      mode: 'server',
      workspaces: {
        checkpoints: async () => ({ checkpoints: [item], restores: [] }),
        planCheckpointRestore: async () => plan,
        restoreCheckpoint: restore,
      },
      repository: { getSession: async () => ({ entries: [] }) },
    };
    const container = document.createElement('div');
    const root = createRoot(container);
    const press = (label: string) =>
      act(async () =>
        [...container.querySelectorAll('button')]
          .find((button) => button.textContent === label)
          ?.click(),
      );
    try {
      await act(async () =>
        root.render(
          <IntlProvider locale={locale} messages={words} timeZone="UTC">
            <CheckpointPanel sessionId="session" copy={false} />
          </IntlProvider>,
        ),
      );
      const lanes = [...container.querySelectorAll('[data-testid="checkpoint-lane"]')];
      expect(lanes).toHaveLength(1);
      expect(container.textContent).not.toContain('Before request');
      expect(lanes[0]?.textContent).toContain(words.Checkpoints.original);
      expect(container.textContent).not.toContain(words.Checkpoints.capture);
      await press(words.Checkpoints.preview);
      const excluded = container.querySelector('[data-restore-excluded]');
      expect(excluded?.textContent).toContain(
        locale === 'en' ? '4 files are not restored' : '복구하지 않는 파일 4개',
      );
      expect([...(excluded?.querySelectorAll('li') ?? [])].map((row) => row.textContent)).toEqual([
        `src/shared.ts · ${words.Checkpoints.excludedReason.ambiguous}`,
        `build/out.log · ${words.Checkpoints.excludedReason.unfinished}`,
      ]);
      expect(excluded?.textContent).toContain(locale === 'en' ? 'and 2 more' : '외 2개');
      expect(container.textContent).toContain(`${'c'.repeat(8)} → ${'a'.repeat(8)}`);
      expect(container.textContent).not.toContain('e'.repeat(8));
      await press(words.Checkpoints.restoreOriginal);
      expect(restore).toHaveBeenCalledExactlyOnceWith(
        'session',
        expect.objectContaining({ expectedTree: 'e'.repeat(64) }),
      );
    } finally {
      await act(async () => root.unmount());
    }
  },
);

// features/permission-surface.md "직접 모드": the host shows the worktree setup on this view only
// when a conversation without a worktree has no checkpoint to list, so the view says which it is.
it.each([
  ['a checkpoint of the source folder', [{ kind: 'before_run', state: 'ready' }], true],
  [
    'only an expired one and a step start',
    [
      { kind: 'before_run', state: 'expired' },
      { kind: 'step_start', state: 'ready' },
    ],
    false,
  ],
  ['none', [], false],
] as const)('tells its host what it lists without a worktree: %s', async (_name, given, listed) => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const onRead = vi.fn();
  fixture.services = {
    mode: 'server',
    workspaces: {
      checkpoints: async () => ({
        checkpoints: given.map((item, index) => ({
          ...item,
          checkpointId: `point_${index}`,
          target: 'original',
          tree: 'a'.repeat(40),
          createdAt: `2026-10-27T0${index}:00:00Z`,
          pinned: false,
        })),
        restores: [],
      }),
    },
    repository: { getSession: async () => ({ entries: [] }) },
  };
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en" messages={messages} timeZone="UTC">
          <CheckpointPanel sessionId="session" copy={false} onRead={onRead} />
        </IntlProvider>,
      ),
    );
    expect(onRead).toHaveBeenLastCalledWith(listed);
    expect(container.querySelectorAll('[data-testid="checkpoint-lane"]')).toHaveLength(
      listed ? 1 : 0,
    );
  } finally {
    await act(async () => root.unmount());
  }
});

it('lists a restore preview’s files in the row the review uses, each opening the review at that file', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const item = {
    checkpointId: 'saved',
    kind: 'before_run',
    target: 'working_copy',
    state: 'ready',
    tree: 'a'.repeat(40),
    manifestHash: 'b'.repeat(64),
    createdAt: '2026-10-27T00:00:00Z',
    pinned: false,
  };
  fixture.services = {
    mode: 'server',
    workspaces: {
      checkpoints: async () => ({ checkpoints: [item], restores: [] }),
      planCheckpointRestore: async () => ({
        checkpointId: item.checkpointId,
        manifestHash: item.manifestHash,
        expectedTree: 'c'.repeat(40),
        targetTree: item.tree,
        files: [
          { path: 'src/gone.ts', status: 'deleted' },
          { path: 'src/kept.ts', status: 'modified' },
        ],
      }),
    },
    repository: { getSession: async () => ({ entries: [] }) },
  };
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <IntlProvider locale="en" messages={messages} timeZone="UTC">
          <CheckpointPanel sessionId="session" />
        </IntlProvider>,
      ),
    );
    await act(async () =>
      [...container.querySelectorAll('button')]
        .find((button) => button.textContent === 'Preview restore')
        ?.click(),
    );
    const rows = [...container.querySelectorAll('a[data-review-file]')];
    expect(rows.map((row) => row.getAttribute('data-review-file'))).toEqual([
      'src/gone.ts',
      'src/kept.ts',
    ]);
    expect(rows[0]?.textContent).toContain('Deleted');
    expect(rows[0]?.getAttribute('href')).toBe('/sessions/session');
    expect(JSON.parse(rows[0]?.getAttribute('data-search') ?? 'null')).toEqual({
      panel: 'changes',
      review: true,
      scope: 'session',
      file: 'src/gone.ts',
    });
  } finally {
    await act(async () => root.unmount());
  }
});
