// @vitest-environment jsdom
import { ApiError } from '@corral/client';
import {
  type GitCommitMessageProposal,
  GitCommitMessageProposalRequest,
  type GitSequenceState,
  type GitStatus,
} from '@corral/contracts';
import { forgetKeptInputs } from '@corral/react';
import { act, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { createTranslator, IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { GitPanel } from './GitPanel.tsx';
import { WORKSPACE_CHANGED } from './workspaceEvents.ts';

Element.prototype.getAnimations ??= () => [];

const fixture = vi.hoisted(() => {
  const documents = { documents: {} };
  return {
    services: {},
    store: {
      getState: () => documents,
      subscribe: () => () => {},
      refresh: async () => {},
    },
  };
});
vi.mock('../services.tsx', () => ({ useServices: () => fixture.services }));
vi.mock('../router.tsx', () => ({ reviewRoute: {} }));
vi.mock('@tanstack/react-router', () => ({ Link: () => null, useNavigate: () => () => {} }));
vi.mock('./documents/store.ts', () => ({ documentStore: () => fixture.store }));

const t = createTranslator({ locale: 'en', messages, namespace: 'Git' });
const ts = createTranslator({ locale: 'en', messages, namespace: 'GitSequence' });

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  sessionStorage.clear();
  forgetKeptInputs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const target = {
  kind: 'session' as const,
  hostId: 'host',
  projectId: 'project',
  bindingId: 'binding',
  sessionId: 'session',
  copyGeneration: 1,
};
const { kind: _kind, ...copy } = target;
const HEAD = 'a'.repeat(40);
const INDEX = 'b'.repeat(64);
const stagedFile = {
  kind: 'ordinary' as const,
  path: 'src/list.ts',
  indexStatus: 'M',
  worktreeStatus: '.',
  submodule: false,
};

function status(over: Partial<GitStatus['head']> & { staged?: boolean; remotes?: string[] } = {}) {
  const { staged = false, remotes = ['origin'], ...head } = over;
  return {
    target,
    head: {
      oid: HEAD,
      branch: 'feature',
      detached: false,
      unborn: false,
      shallow: false,
      upstream: { name: 'origin/feature', ahead: 2, behind: 0 },
      ...head,
    },
    indexHash: INDEX,
    filtersDisabled: false,
    truncated: false,
    entries: staged ? [stagedFile] : [],
    branches: ['feature', 'main'],
    remotes,
  } satisfies GitStatus;
}

type Command = { operationId: string; kind: string } & Record<string, unknown>;
const applied = (command: Command, result: Record<string, unknown> = {}) => ({
  operationId: command.operationId,
  target: copy,
  kind: `git.${command.kind}`,
  state: 'succeeded',
  result: {
    kind: 'applied',
    head: HEAD,
    indexHash: INDEX,
    intent: { kind: command.kind },
    ...result,
  },
});
const refused = (command: Command, error: Record<string, unknown>) => ({
  operationId: command.operationId,
  target: copy,
  kind: `git.${command.kind}`,
  state: 'failed',
  result: { kind: 'error', intent: { kind: command.kind }, ...error },
});

async function settled() {
  for (let i = 0; i < 4; i++) await act(async () => {});
}

async function mount(workspaces: object, props: Partial<Parameters<typeof GitPanel>[0]> = {}) {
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
      unobserve() {}
      disconnect() {}
    },
  );
  fixture.services = {
    mode: 'server',
    workspaceId: 'host',
    workspaces: {
      worktree: vi.fn(async () => ({ missing: false })),
      binding: vi.fn(async () => ({ missing: false })),
      ...workspaces,
    },
  };
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <GitPanel sessionId="session" projectId="project" {...props} />
      </IntlProvider>,
    ),
  );
  await settled();
  const buttons = (label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('button')].filter(
      (element) => element.getAttribute('aria-label') === label || element.textContent === label,
    );
  const press = async (label: string) => {
    expect(buttons(label), label).toHaveLength(1);
    await act(async () => buttons(label)[0]?.click());
    await settled();
  };
  const field = (label: string) =>
    document.querySelector<HTMLInputElement | HTMLTextAreaElement>(
      `input[aria-label="${label}"], textarea[aria-label="${label}"]`,
    );
  const type = async (label: string, value: string) => {
    const element = field(label);
    expect(element, label).not.toBeNull();
    await act(async () => {
      const proto = element instanceof HTMLInputElement ? HTMLInputElement : HTMLTextAreaElement;
      Object.getOwnPropertyDescriptor(proto.prototype, 'value')?.set?.call(element, value);
      element?.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  return { container, buttons, press, field, type };
}

const pushLabels = [
  t('push'),
  t('publish', { remote: 'origin' }),
  ...[0, 1, 2, 3].map((count) => t('pushCount', { count })),
];
const pushes = (view: { buttons(label: string): HTMLButtonElement[] }) =>
  pushLabels.flatMap((label) => view.buttons(label));
const branchSection = (container: HTMLElement) =>
  [...container.querySelectorAll('details')].find((details) =>
    details.querySelector('summary')?.textContent?.includes(t('branchActions')),
  );
const openDialog = () => document.querySelector('[role="dialog"]:not([data-closed])');
const switchNamed = (label: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="switch"]')].find(
    (element) =>
      document.getElementById(element.getAttribute('aria-labelledby') ?? '')?.textContent === label,
  );

it('with nothing staged, Push stands under the head line, says how many commits it sends and leaves a receipt in words', async () => {
  let ahead = 2;
  const gitChange = vi.fn(async (_session: string, command: Command) => {
    ahead = 0;
    return applied(command);
  });
  const view = await mount({
    gitStatus: vi.fn(async () =>
      status({ upstream: { name: 'origin/feature', ahead, behind: 0 } }),
    ),
    gitChange,
  });
  expect(branchSection(view.container)?.open).toBe(false);
  const [push] = view.buttons(t('pushCount', { count: 2 }));
  expect(push?.closest('details')).toBeNull();
  expect(view.container.textContent).not.toContain(t('ahead', { count: 2 }));
  await view.press(t('pushCount', { count: 2 }));
  expect(gitChange).toHaveBeenCalledTimes(1);
  const sent = gitChange.mock.calls[0]?.[1];
  expect(sent).toMatchObject({ kind: 'push', remote: 'origin', branch: 'feature', runHooks: true });
  expect(sent).not.toHaveProperty('lease');
  expect(pushes(view)).toHaveLength(0);
  const said = view.container.querySelector('[role="status"]');
  expect(said?.textContent).toBe(t('done.push'));
  expect(said?.closest('details')).toBeNull();
});

it('offers no push that has nothing to send or nowhere to go, and none inside the branch section', async () => {
  for (const head of [
    { upstream: { name: 'origin/feature', ahead: 0, behind: 0 } },
    { upstream: { name: 'origin/feature', ahead: 0, behind: 3 } },
    { upstream: null, remotes: [] },
    { upstream: null, branch: null, detached: true },
    { upstream: null, oid: null, unborn: true },
  ]) {
    const view = await mount({ gitStatus: vi.fn(async () => status(head)), gitChange: vi.fn() });
    expect(pushes(view), JSON.stringify(head)).toHaveLength(0);
    for (const cleanup of cleanups.splice(0)) await cleanup();
  }
  const view = await mount({ gitStatus: vi.fn(async () => status()), gitChange: vi.fn() });
  expect(pushes(view)).toHaveLength(1);
  expect(pushes(view)[0]?.closest('details')).toBeNull();
});

const described = (element: Element | undefined) =>
  document.getElementById(element?.getAttribute('aria-describedby') ?? '')?.textContent;

it('keeps Push from being pressed while the upstream has commits this worktree lacks, says how many as its reason, and offers no Pull', async () => {
  const gitChange = vi.fn();
  const view = await mount({
    gitStatus: vi.fn(async () =>
      status({ upstream: { name: 'origin/feature', ahead: 1, behind: 2 } }),
    ),
    gitChange,
  });
  const [push] = view.buttons(t('pushCount', { count: 1 }));
  expect(push?.disabled).toBe(true);
  expect(view.container.textContent?.split(t('pushDiverged', { count: 2 }))).toHaveLength(2);
  expect(described(push)).toBe(t('pushDiverged', { count: 2 }));
  expect(view.container.textContent).not.toContain(t('behind', { count: 2 }));
  expect(view.buttons(t('fetch'))).toHaveLength(1);
  expect(view.buttons(t('pull'))).toHaveLength(0);
  await act(async () => push?.click());
  expect(gitChange).not.toHaveBeenCalled();
  for (const cleanup of cleanups.splice(0)) await cleanup();

  const behind = await mount({
    gitStatus: vi.fn(async () =>
      status({ upstream: { name: 'origin/feature', ahead: 0, behind: 2 } }),
    ),
    gitChange,
  });
  expect(behind.buttons(t('pull'))).toHaveLength(1);
});

it('gives a Push held by another Git change that change as its reason', async () => {
  let release: (value: unknown) => void = () => {};
  const gitChange = vi.fn(
    (_session: string, command: Command) =>
      new Promise((resolve) => {
        release = () => resolve(applied(command));
      }),
  );
  const view = await mount({ gitStatus: vi.fn(async () => status()), gitChange });
  const [push] = view.buttons(t('pushCount', { count: 2 }));
  expect(described(push)).toBeUndefined();
  await act(async () => view.buttons(t('fetch'))[0]?.click());
  expect(push?.disabled).toBe(true);
  expect(described(push)).toBe(t('changing'));
  await act(async () => release(null));
  await settled();
});

const firstPush = (firstPushCommitCount: number | null) => ({
  ...status({ upstream: null }),
  pushRemotes: [{ remote: 'origin', defaultBranch: 'main', firstPushCommitCount }],
});

it('counts a first push from Git status, offers none for zero and names the remote when the count is unknown', async () => {
  const counted = await mount({ gitStatus: vi.fn(async () => firstPush(3)), gitChange: vi.fn() });
  expect(counted.container.textContent?.split(t('noUpstream'))).toHaveLength(2);
  expect(counted.buttons(t('pushCount', { count: 3 }))).toHaveLength(1);
  expect(counted.buttons(t('publish', { remote: 'origin' }))).toHaveLength(0);
  for (const cleanup of cleanups.splice(0)) await cleanup();

  const nothing = await mount({ gitStatus: vi.fn(async () => firstPush(0)), gitChange: vi.fn() });
  expect(pushes(nothing)).toHaveLength(0);
  for (const cleanup of cleanups.splice(0)) await cleanup();

  const unknown = await mount({
    gitStatus: vi.fn(async () => firstPush(null)),
    gitChange: vi.fn(),
  });
  expect(unknown.buttons(t('publish', { remote: 'origin' }))).toHaveLength(1);
});

it('after a first push the status carries the upstream: no Push returns and the receipt names no destination', async () => {
  let pushed = false;
  const gitChange = vi.fn(async (_session: string, command: Command) => {
    pushed = true;
    return applied(command);
  });
  const view = await mount({
    gitStatus: vi.fn(async () =>
      pushed ? status({ upstream: { name: 'origin/feature', ahead: 0, behind: 0 } }) : firstPush(2),
    ),
    gitChange,
  });
  await view.press(t('pushCount', { count: 2 }));
  expect(gitChange.mock.calls[0]?.[1]).toMatchObject({
    kind: 'push',
    remote: 'origin',
    branch: 'feature',
  });
  expect(pushes(view)).toHaveLength(0);
  expect(view.container.querySelector('[role="status"]')?.textContent).toBe(t('done.push'));
});

it('sends a branch whose upstream has another name once, says where it went, and offers it again only when HEAD moves', async () => {
  let oid = HEAD;
  const gitChange = vi.fn(async (_session: string, command: Command) => applied(command));
  const view = await mount({
    gitStatus: vi.fn(async () =>
      status({ upstream: { name: 'origin/main', ahead: 1, behind: 0 }, oid }),
    ),
    gitChange,
  });
  expect(view.container.textContent).toContain('→ origin/main');
  await view.press(t('publish', { remote: 'origin' }));
  expect(gitChange.mock.calls[0]?.[1]).toMatchObject({ kind: 'push', branch: 'feature' });
  expect(pushes(view)).toHaveLength(0);
  expect(view.container.querySelector('[role="status"]')?.textContent).toBe(
    t('done.pushTo', { to: 'origin/feature' }),
  );
  oid = 'c'.repeat(40);
  await act(async () => window.dispatchEvent(new Event(WORKSPACE_CHANGED)));
  await settled();
  expect(view.buttons(t('publish', { remote: 'origin' }))).toHaveLength(1);
});

it('offers no publish while the branch still sits on the commit its worktree was made from', async () => {
  const worktree = (baseCommit: string) => vi.fn(async () => ({ missing: false, baseCommit }));
  const untouched = await mount({
    gitStatus: vi.fn(async () => status({ upstream: null })),
    gitChange: vi.fn(),
    worktree: worktree(HEAD),
  });
  expect(pushes(untouched)).toHaveLength(0);
  for (const cleanup of cleanups.splice(0)) await cleanup();
  const worked = await mount({
    gitStatus: vi.fn(async () => status({ upstream: null })),
    gitChange: vi.fn(),
    worktree: worktree('9'.repeat(40)),
  });
  expect(worked.buttons(t('publish', { remote: 'origin' }))).toHaveLength(1);
});

const onRemote = (branch: string, defaultBranch: string | null) => ({
  ...status({ branch, upstream: { name: `origin/${branch}`, ahead: 2, behind: 0 } }),
  pushRemotes: [{ remote: 'origin', defaultBranch, firstPushCommitCount: null }],
});
const confirmPush = () =>
  act(async () =>
    [...(openDialog()?.querySelectorAll('button') ?? [])]
      .find((button) => button.textContent === t('push'))
      ?.click(),
  );

it('asks before pushing to the remote’s default branch, keeps by default, sends on the confirmation and asks that conversation no more', async () => {
  const gitChange = vi.fn(async (_session: string, command: Command) => applied(command));
  const view = await mount({
    gitStatus: vi.fn(async () => onRemote('develop', 'develop')),
    gitChange,
  });
  await view.press(t('pushCount', { count: 2 }));
  const dialog = openDialog();
  expect(dialog?.textContent).toContain(t('pushDefault.title', { to: 'origin/develop' }));
  expect(dialog?.textContent).toContain(t('pushDefault.conversation'));
  expect(dialog?.textContent).toContain(t('pushDefault.count', { count: 2 }));
  expect(dialog?.textContent).toContain(HEAD.slice(0, 7));
  expect(dialog?.textContent).not.toContain(HEAD.slice(0, 8));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(document.activeElement?.textContent).toBe(t('pushDefault.keep'));
  await view.press(t('pushDefault.keep'));
  expect(openDialog()).toBeNull();
  expect(gitChange).not.toHaveBeenCalled();
  await view.press(t('pushCount', { count: 2 }));
  expect(openDialog()).not.toBeNull();
  await confirmPush();
  await settled();
  expect(gitChange).toHaveBeenCalledTimes(1);
  expect(gitChange.mock.calls[0]?.[1]).toMatchObject({ kind: 'push', branch: 'develop' });
  await view.press(t('pushCount', { count: 2 }));
  expect(openDialog()).toBeNull();
  expect(gitChange).toHaveBeenCalledTimes(2);
});

it('asks a first push to the default branch with the count the button shows, and without one only when Git status has none', async () => {
  const first = (firstPushCommitCount: number | null) => ({
    gitStatus: vi.fn(async () => ({
      ...status({ branch: 'develop', upstream: null }),
      pushRemotes: [{ remote: 'origin', defaultBranch: 'develop', firstPushCommitCount }],
    })),
    gitChange: vi.fn(),
  });
  const counted = await mount(first(1));
  await counted.press(t('pushCount', { count: 1 }));
  expect(openDialog()?.textContent).toContain(t('pushDefault.title', { to: 'origin/develop' }));
  expect(openDialog()?.textContent).toContain(t('pushDefault.count', { count: 1 }));
  expect(openDialog()?.textContent).not.toContain(t('pushDefault.unknown'));
  for (const cleanup of cleanups.splice(0)) await cleanup();

  const unknown = await mount(first(null));
  await unknown.press(t('publish', { remote: 'origin' }));
  expect(openDialog()?.textContent).toContain(t('pushDefault.unknown'));
});

it('never guesses the default branch from a name: main is asked only when Git status names it the remote’s default', async () => {
  for (const read of [undefined, null, 'develop'] as const) {
    const gitChange = vi.fn(async (_session: string, command: Command) => applied(command));
    const main =
      read === undefined
        ? status({ branch: 'main', upstream: { name: 'origin/main', ahead: 2, behind: 0 } })
        : onRemote('main', read);
    const view = await mount({ gitStatus: vi.fn(async () => main), gitChange });
    await view.press(t('pushCount', { count: 2 }));
    expect(openDialog(), String(read)).toBeNull();
    expect(gitChange, String(read)).toHaveBeenCalledTimes(1);
    for (const cleanup of cleanups.splice(0)) await cleanup();
  }
  const view = await mount({
    gitStatus: vi.fn(async () => onRemote('main', 'main')),
    gitChange: vi.fn(),
  });
  await view.press(t('pushCount', { count: 2 }));
  expect(openDialog()?.textContent).toContain(t('pushDefault.title', { to: 'origin/main' }));
});

it('says why a push failed beside the button and keeps what Git printed behind a disclosure', async () => {
  const raw = 'fatal: unable to access the remote: Could not resolve host';
  const view = await mount({
    gitStatus: vi.fn(async () => status()),
    gitChange: vi.fn(async (_session: string, command: Command) =>
      refused(command, { code: 'UNKNOWN', reason: 'remote_unavailable', message: raw }),
    ),
  });
  await view.press(t('pushCount', { count: 2 }));
  const alert = view.container.querySelector('[role="alert"]');
  expect(alert?.textContent).toContain(t('remoteUnavailable'));
  expect(alert?.closest('details')).toBeNull();
  const output = [...view.container.querySelectorAll('details')].find(
    (details) => details.querySelector('summary')?.textContent === t('gitOutput'),
  );
  expect(output?.open).toBe(false);
  expect(output?.querySelector('[tabindex="0"]')?.textContent).toBe(raw);
  expect(view.buttons(t('pushCount', { count: 2 }))).toHaveLength(1);
});

it('offers the hook switch beside a push that a hook stopped', async () => {
  const gitChange = vi.fn(async (_session: string, command: Command) =>
    refused(command, { code: 'UNKNOWN', reason: 'hook_failed', message: 'pre-push: lint failed' }),
  );
  const view = await mount({ gitStatus: vi.fn(async () => status()), gitChange });
  expect(switchNamed(t('runHooks'))).toBeUndefined();
  await view.press(t('pushCount', { count: 2 }));
  expect(view.container.querySelector('[role="alert"]')?.textContent).toContain(
    t('hookFailedPush'),
  );
  const hooks = switchNamed(t('runHooks'));
  expect(hooks).toBeDefined();
  await act(async () => hooks?.click());
  await view.press(t('pushCount', { count: 2 }));
  expect(gitChange.mock.calls.at(-1)?.[1]).toMatchObject({ kind: 'push', runHooks: false });
});

it('makes the commit the one primary action while files are staged, with Push beside it', async () => {
  const view = await mount({
    gitStatus: vi.fn(async () => status({ staged: true })),
    gitChange: vi.fn(),
  });
  const [commit] = view.buttons(t('commit', { count: 1 }));
  const [push] = view.buttons(t('pushCount', { count: 2 }));
  expect(commit?.type).toBe('submit');
  expect(push?.type).toBe('button');
  expect(commit?.compareDocumentPosition(push as Node)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
});

it('writes a same-named upstream as its remote and HEAD as seven characters, each with the whole value behind it', async () => {
  const view = await mount({
    gitStatus: vi.fn(async () =>
      status({ upstream: { name: 'origin/feature', ahead: 0, behind: 3 } }),
    ),
    gitChange: vi.fn(),
  });
  const upstream = view.container.querySelector('[title="origin/feature"]');
  expect(upstream?.querySelector('[aria-hidden="true"]')?.textContent).toBe('→ origin');
  expect(view.container.textContent?.split('origin/feature')).toHaveLength(2);
  expect(view.container.textContent).toContain(t('behind', { count: 3 }));
  expect(view.container.textContent).not.toContain(t('ahead', { count: 0 }));
  const head = view.container.querySelector(`[title="${HEAD}"]`);
  expect(head?.textContent).toContain(HEAD.slice(0, 7));
  expect(head?.textContent).not.toContain(HEAD.slice(0, 8));
});

it('opens the author as two fields when nobody is known, sends what was typed, and does not ask the next commit', async () => {
  let remembered: { name: string; email: string } | null = null;
  const projectGitAuthor = vi.fn(async () =>
    remembered ? { source: 'remembered', author: remembered } : { source: 'none', author: null },
  );
  const gitChange = vi.fn(async (_session: string, command: Command) => {
    if (command.author) remembered = command.author as { name: string; email: string };
    return applied(command, { commit: 'c'.repeat(40) });
  });
  const view = await mount({
    gitStatus: vi.fn(async () => status({ staged: true })),
    gitChange,
    projectGitAuthor,
  });
  await view.type(t('commitMessage'), 'Explain the change');
  const commit = () => view.buttons(t('commit', { count: 1 }))[0];
  expect(view.field(t('author.name'))).not.toBeNull();
  expect(commit()?.disabled).toBe(true);
  await view.type(t('author.name'), 'Person');
  expect(commit()?.disabled).toBe(true);
  await view.type(t('author.email'), 'person@example.test');
  expect(commit()?.disabled).toBe(false);
  await view.press(t('commit', { count: 1 }));
  expect(gitChange.mock.calls[0]?.[1]).toMatchObject({
    kind: 'commit',
    author: { name: 'Person', email: 'person@example.test' },
  });
  const said = view.container.querySelector('[role="status"]');
  expect(said?.textContent).toBe(t('done.commit'));
  expect(view.field(t('author.name'))).toBeNull();
  expect(view.container.textContent).toContain('Person <person@example.test>');
  await view.type(t('commitMessage'), 'A second change');
  await view.press(t('commit', { count: 1 }));
  expect(gitChange).toHaveBeenCalledTimes(2);
  expect(gitChange.mock.calls[1]?.[1]).not.toHaveProperty('author');
});

it('never sends back an identity it only displayed, and sends one the person edited', async () => {
  const gitChange = vi.fn(async (_session: string, command: Command) => applied(command));
  const view = await mount({
    gitStatus: vi.fn(async () => status({ staged: true })),
    gitChange,
    projectGitAuthor: vi.fn(async () => ({
      source: 'git',
      author: { name: 'Git Person', email: 'git@example.test' },
    })),
  });
  expect(view.container.textContent).toContain('Git Person <git@example.test>');
  expect(view.field(t('author.name'))).toBeNull();
  await view.type(t('commitMessage'), 'Explain the change');
  await view.press(t('commit', { count: 1 }));
  expect(gitChange.mock.calls[0]?.[1]).not.toHaveProperty('author');

  await view.type(t('commitMessage'), 'Another change');
  await view.press(t('author.change'));
  expect(view.field(t('author.name'))?.value).toBe('Git Person');
  await view.type(t('author.name'), 'A<');
  expect(view.container.textContent).toContain(t('author.invalid'));
  expect(view.buttons(t('commit', { count: 1 }))[0]?.disabled).toBe(true);
  await view.press(t('author.keep'));
  expect(view.field(t('author.name'))).toBeNull();
  expect(view.buttons(t('commit', { count: 1 }))[0]?.disabled).toBe(false);

  await view.press(t('author.change'));
  await view.type(t('author.name'), 'Ada Lovelace <ada@example.test>');
  expect(view.field(t('author.name'))?.value).toBe('Ada Lovelace');
  expect(view.field(t('author.email'))?.value).toBe('ada@example.test');
  await view.press(t('commit', { count: 1 }));
  expect(gitChange.mock.calls[1]?.[1]).toMatchObject({
    author: { name: 'Ada Lovelace', email: 'ada@example.test' },
  });
});

it('opens the author fields when the server requires one, and sends the answer under a new operation ID', async () => {
  const gitChange = vi.fn(async (_session: string, command: Command) =>
    command.author
      ? applied(command, { commit: 'c'.repeat(40) })
      : refused(command, { code: 'GIT_AUTHOR_REQUIRED', message: 'Author identity unknown' }),
  );
  const view = await mount({
    gitStatus: vi.fn(async () => status({ staged: true })),
    gitChange,
    projectGitAuthor: vi.fn(async () => {
      throw new Error('unreachable');
    }),
  });
  expect(view.field(t('author.name'))).toBeNull();
  await view.type(t('commitMessage'), 'Explain the change');
  await view.press(t('commit', { count: 1 }));
  expect(view.container.querySelector('[role="alert"]')?.textContent).toBe(t('author.required'));
  expect(view.container.textContent).not.toContain('Author identity unknown');
  expect(view.field(t('commitMessage'))?.value).toBe('Explain the change');
  await view.type(t('author.name'), 'Person');
  await view.type(t('author.email'), 'person@example.test');
  await view.press(t('commit', { count: 1 }));
  expect(gitChange).toHaveBeenCalledTimes(2);
  const [first, second] = gitChange.mock.calls.map((call) => call[1]);
  expect(second?.operationId).not.toBe(first?.operationId);
  expect(second).toMatchObject({ author: { name: 'Person', email: 'person@example.test' } });
});

const MERGED = 'e'.repeat(40);
function sequenceFixture() {
  let head = HEAD;
  const state = (): GitSequenceState => ({
    target: copy,
    head,
    indexHash: INDEX,
    workingTreeHash: 'f'.repeat(64),
    sequence: null,
    conflicts: [],
    ownerOperationId: null,
    localBranches: [
      { name: 'feature', oid: head },
      { name: 'corral/sub-1', oid: 'd'.repeat(40) },
    ],
  });
  return {
    gitStatus: vi.fn(async () => status({ oid: head, upstream: null, remotes: [] })),
    gitSequence: vi.fn(async () => state()),
    finish() {
      head = MERGED;
    },
  };
}

it('arrives on the review of the branch the address names, changes nothing until Merge, and leaves the merged branch in words', async () => {
  const git = sequenceFixture();
  const changeGitSequence = vi.fn(async (_session: string, command: Command) => {
    git.finish();
    return {
      operationId: command.operationId,
      target: copy,
      kind: 'git.merge',
      state: 'succeeded',
      result: {
        kind: 'applied',
        intent: { command },
        head: MERGED,
        indexHash: INDEX,
        sequence: null,
      },
    };
  });
  const view = await mount(
    {
      gitStatus: git.gitStatus,
      gitSequence: git.gitSequence,
      changeGitSequence,
      gitChange: vi.fn(),
      projectGitAuthor: vi.fn(async () => ({
        source: 'git',
        author: { name: 'Git Person', email: 'git@example.test' },
      })),
    },
    { mergeBranch: 'corral/sub-1' },
  );
  const dialog = openDialog();
  expect(changeGitSequence).not.toHaveBeenCalled();
  expect(dialog?.textContent).toContain(ts('review.merge'));
  expect(dialog?.textContent).toContain('corral/sub-1');
  expect(dialog?.textContent).toContain('d'.repeat(7));
  expect(dialog?.textContent).not.toContain('d'.repeat(8));
  expect(dialog?.textContent).toContain('Git Person <git@example.test>');
  await view.press(ts('run.merge'));
  expect(changeGitSequence).toHaveBeenCalledTimes(1);
  const sent = changeGitSequence.mock.calls[0]?.[1];
  expect(sent).toMatchObject({ kind: 'merge', branch: 'corral/sub-1', runHooks: true });
  expect(sent).not.toHaveProperty('author');
  expect(openDialog()).toBeNull();
  const said = view.container.querySelector('[role="status"]');
  expect(said?.textContent).toBe(t('done.merge', { branch: 'corral/sub-1' }));
  expect(view.buttons(ts('reviewContinue'))).toHaveLength(0);
  expect(view.buttons(ts('reviewMerge'))).toHaveLength(1);
});

it('keeps the merge review open when the server requires an author, then sends the answer under a new operation ID', async () => {
  const git = sequenceFixture();
  const changeGitSequence = vi.fn(async (_session: string, command: Command) => {
    if (!command.author)
      return {
        operationId: command.operationId,
        target: copy,
        kind: 'git.merge',
        state: 'failed',
        result: {
          kind: 'error',
          intent: { command },
          error: { code: 'GIT_AUTHOR_REQUIRED', message: 'Author identity unknown' },
        },
      };
    git.finish();
    return {
      operationId: command.operationId,
      target: copy,
      kind: 'git.merge',
      state: 'succeeded',
      result: {
        kind: 'applied',
        intent: { command },
        head: MERGED,
        indexHash: INDEX,
        sequence: null,
      },
    };
  });
  const view = await mount(
    {
      gitStatus: git.gitStatus,
      gitSequence: git.gitSequence,
      changeGitSequence,
      gitChange: vi.fn(),
      projectGitAuthor: vi.fn(async () => {
        throw new Error('unreachable');
      }),
    },
    { mergeBranch: 'corral/sub-1' },
  );
  await view.press(ts('run.merge'));
  const dialog = openDialog();
  expect(dialog).not.toBeNull();
  expect(dialog?.querySelector('[role="alert"]')?.textContent).toBe(t('author.required'));
  expect(view.buttons(ts('run.merge'))[0]?.disabled).toBe(true);
  await view.type(t('author.name'), 'Person');
  await view.type(t('author.email'), 'person@example.test');
  await view.press(ts('run.merge'));
  expect(changeGitSequence).toHaveBeenCalledTimes(2);
  const [first, second] = changeGitSequence.mock.calls.map((call) => call[1]);
  expect(second?.operationId).not.toBe(first?.operationId);
  expect(second).toMatchObject({
    kind: 'merge',
    author: { name: 'Person', email: 'person@example.test' },
  });
  expect(openDialog()).toBeNull();
});

const ParentLink = (props: ComponentProps<'a'>) => (
  <a href="/sessions/parent?panel=git&merge=feature" {...props} />
);
const parentLink = <ParentLink />;
const mergeLinks = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLAnchorElement>('a')].filter(
    (link) => link.textContent === t('mergeIntoParent'),
  );

it('in a sub-session with commits its parent lacks, Merge into parent stands first under the head line and Push steps behind it', async () => {
  const view = await mount(
    { gitStatus: vi.fn(async () => status()), gitChange: vi.fn() },
    { parentLink },
  );
  const [merge] = mergeLinks(view.container);
  const [push] = view.buttons(t('pushCount', { count: 2 }));
  expect(mergeLinks(view.container)).toHaveLength(1);
  expect(merge?.getAttribute('href')).toBe('/sessions/parent?panel=git&merge=feature');
  expect(merge?.closest('details')).toBeNull();
  expect(merge?.compareDocumentPosition(push as Node)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  for (const cleanup of cleanups.splice(0)) await cleanup();

  const staged = await mount(
    { gitStatus: vi.fn(async () => status({ staged: true })), gitChange: vi.fn() },
    { parentLink },
  );
  const [commit] = staged.buttons(t('commit', { count: 1 }));
  const [beside] = mergeLinks(staged.container);
  expect(commit?.compareDocumentPosition(beside as Node)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(pushes(staged)).toHaveLength(0);
  for (const cleanup of cleanups.splice(0)) await cleanup();

  const nothingToSend = await mount(
    {
      gitStatus: vi.fn(async () =>
        status({ upstream: { name: 'origin/feature', ahead: 0, behind: 0 } }),
      ),
      gitChange: vi.fn(),
    },
    { parentLink },
  );
  expect(mergeLinks(nothingToSend.container)).toHaveLength(1);
  expect(pushes(nothingToSend)).toHaveLength(0);
});

it('offers no Merge into parent while a merge or rebase is in progress', async () => {
  const merging = await mount(
    {
      gitStatus: vi.fn(async () => status()),
      gitSequence: vi.fn(async () => ({
        target: copy,
        head: HEAD,
        indexHash: INDEX,
        workingTreeHash: 'f'.repeat(64),
        ownerOperationId: 'git_merge',
        sequence: {
          kind: 'merge',
          identity: 'e'.repeat(64),
          originalHead: HEAD,
          onto: 'd'.repeat(40),
          headName: 'refs/heads/feature',
          reason: null,
        },
        conflicts: [],
        localBranches: [{ name: 'feature', oid: HEAD }],
      })),
      gitChange: vi.fn(),
    },
    { parentLink },
  );
  expect(merging.buttons(ts('reviewContinue'))).toHaveLength(1);
  expect(mergeLinks(merging.container)).toHaveLength(0);
});

it('opens and reopens the fetched rebase review from the failed pull, writing only after confirmation', async () => {
  const tip = { ref: 'refs/remotes/origin/release', commit: '9'.repeat(40) };
  const git = sequenceFixture();
  const sequence = async () => ({ ...(await git.gitSequence()), upstream: tip });
  const gitChange = vi.fn(async (_id: string, cmd: Command) => ({
    operationId: cmd.operationId,
    target: copy,
    state: 'failed',
    kind: 'git.pull',
    result: {
      kind: 'error',
      code: 'REVISION_CONFLICT',
      reason: 'non_fast_forward',
      message: '',
      rebaseTarget: tip,
      intent: { command: cmd },
    },
  }));
  const advanced = vi.fn(async (_id: string, cmd: Command) => ({
    operationId: cmd.operationId,
    target: copy,
    state: 'succeeded',
    kind: 'git.rebase',
    result: { kind: 'applied', head: MERGED, intent: { command: cmd }, sequence: null },
  }));
  const view = await mount({
    gitStatus: async () => status({ upstream: { name: 'origin/release', ahead: 0, behind: 1 } }),
    gitChange,
    gitSequence: sequence,
    changeGitSequence: advanced,
    projectGitAuthor: async () => ({
      source: 'git',
      author: { name: 'Person', email: 'person@example.test' },
    }),
  });
  await view.press(t('pull'));
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
  await vi.waitFor(() => expect(dialog()?.textContent).toContain('origin/release'));
  expect(dialog()?.textContent).toContain(tip.commit.slice(0, 7));
  expect(advanced).not.toHaveBeenCalled();
  const pressIn = async (label: string) => {
    const button = [...dialog()!.querySelectorAll('button')].find(
      (row) => row.textContent === label,
    );
    expect(button).toBeDefined();
    await act(async () => button?.click());
  };
  await pressIn(ts('cancel'));
  await view.press('Rebase onto origin/release');
  await pressIn(ts('run.rebase'));
  expect(advanced).toHaveBeenCalledExactlyOnceWith(
    'session',
    expect.objectContaining({
      kind: 'rebase',
      branch: tip.ref,
      branchCommit: tip.commit,
      branchSource: 'remote_tracking',
    }),
  );
});

it.each([false, true])(
  'does not apply a missing or moved pull target and rereads the sequence on refresh (offered: %s)',
  async (offered) => {
    const original = { ref: 'refs/remotes/origin/release', commit: '1'.repeat(40) },
      current = { ...original, commit: '2'.repeat(40) };
    const base = sequenceFixture();
    const sequence = vi.fn(async () => ({ ...(await base.gitSequence()), upstream: current }));
    const writes = vi.fn();
    const view = await mount({
      gitStatus: async () => status({ upstream: { name: 'origin/release', ahead: 0, behind: 1 } }),
      gitSequence: sequence,
      gitChange: async (_id: string, c: Command) => ({
        operationId: c.operationId,
        target: copy,
        state: 'failed',
        kind: 'git.pull',
        result: {
          kind: 'error',
          code: 'REVISION_CONFLICT',
          reason: 'non_fast_forward',
          message: '',
          ...(offered ? { rebaseTarget: original } : {}),
          intent: { command: c },
        },
      }),
      changeGitSequence: writes,
      projectGitAuthor: async () => ({
        source: 'git',
        author: { name: 'Pat', email: 'pat@example.test' },
      }),
    });
    await view.press(t('pull'));
    if (!offered) {
      expect(view.buttons('Rebase onto origin/release')).toHaveLength(0);
      expect(document.querySelector('[role="dialog"]')).toBeNull();
    } else {
      const dialog = () => document.querySelector('[role="dialog"]');
      await vi.waitFor(() => expect(dialog()?.textContent).toContain(ts('changed')));
      expect(view.buttons(ts('run.rebase'))[0]?.disabled).toBe(true);
      const n = sequence.mock.calls.length;
      const refresh = [...dialog()!.querySelectorAll('button')].find(
        (b) => b.textContent === t('refresh'),
      );
      await act(async () => refresh?.click());
      await vi.waitFor(() => expect(sequence.mock.calls.length).toBeGreaterThan(n));
      await vi.waitFor(() => expect(dialog()?.textContent).toContain(current.commit.slice(0, 7)));
    }
    expect(writes).not.toHaveBeenCalled();
  },
);

function stagedProposal() {
  const response = Promise.withResolvers<GitCommitMessageProposal>();
  const proposeCommitMessage = vi.fn(
    (_session: string, _request: GitCommitMessageProposalRequest, _signal: AbortSignal) =>
      response.promise,
  );
  const gitChange = vi.fn(async (_session: string, command: Command) => applied(command));
  const gitStatus = vi.fn(async () => ({
    ...status({ staged: true }),
    entries: [
      stagedFile,
      { ...stagedFile, path: 'outside.txt', indexStatus: '.', worktreeStatus: 'M' },
    ],
    commitMessageModelReady: true,
  }));
  const release = async () => {
    const request = proposeCommitMessage.mock.calls[0]?.[1];
    expect(request).toBeDefined();
    await act(async () => response.resolve({ ...request!, message: 'Document the list' }));
    await settled();
  };
  return { response, proposeCommitMessage, gitChange, gitStatus, release };
}

it('asks for a commit message with an operation id the server accepts', async () => {
  vi.spyOn(globalThis.crypto, 'randomUUID').mockReturnValue('0b3f2c1e-7a4d-4e8b-9c2d-1f6e5a4b3c2d');
  const model = stagedProposal();
  const v = await mount(model);
  await v.press('Commit 1 file');
  const proposal = model.proposeCommitMessage.mock.calls[0]?.[1];
  expect(GitCommitMessageProposalRequest.safeParse(proposal).success).toBe(true);
});

it('commits exactly the displayed staged set with a proposed message from one empty submit', async () => {
  const model = stagedProposal();
  const v = await mount(model);
  expect(model.proposeCommitMessage).not.toHaveBeenCalled();
  expect(v.field('Commit message')?.placeholder).toBe('Leave blank to generate a commit message');
  await v.press('Commit 1 file');
  expect(v.buttons('Writing message…')[0]?.disabled).toBe(true);
  expect(v.buttons('Cancel')).toHaveLength(1);
  await act(async () => v.field('Commit message')?.closest('form')?.requestSubmit());
  expect(model.proposeCommitMessage).toHaveBeenCalledTimes(1);
  const proposal = model.proposeCommitMessage.mock.calls[0]?.[1];
  expect(proposal).toMatchObject({ target: copy, expect: { head: HEAD, indexHash: INDEX } });
  expect(model.gitChange).not.toHaveBeenCalled();
  await model.release();
  expect(model.gitChange).toHaveBeenCalledTimes(1);
  const command = model.gitChange.mock.calls[0]?.[1];
  expect(command).toMatchObject({
    kind: 'commit',
    target: copy,
    expect: proposal?.expect,
    message: 'Document the list',
    staged: ['src/list.ts'],
    runHooks: true,
  });
  expect(command?.operationId).not.toBe(proposal?.operationId);
  expect(v.container.textContent).toContain(t('done.commit'));
});

it.each(['type', 'cancel', 'leave'] as const)(
  'discards a late commit proposal after %s',
  async (action) => {
    const model = stagedProposal();
    const v = await mount(model);
    await v.press('Commit 1 file');
    const signal = model.proposeCommitMessage.mock.calls[0]?.[2];
    expect(signal?.aborted).toBe(false);
    if (action === 'type') {
      await v.type('Commit message', 'My own title');
      await v.press('Commit 1 file');
      expect(model.gitChange.mock.calls[0]?.[1].message).toBe('My own title');
    } else if (action === 'cancel') await v.press('Cancel');
    else await cleanups.pop()?.();
    expect(signal?.aborted).toBe(true);
    await model.release();
    expect(model.gitChange).toHaveBeenCalledTimes(action === 'type' ? 1 : 0);
    expect(v.field('Commit message')?.value ?? '').toBe('');
  },
);

it.each([
  new ApiError(502, 'MODEL_UNAVAILABLE', 'MODEL_UNAVAILABLE', { reason: 'no_model' }),
  new ApiError(403, 'CAPABILITY_DENIED', 'CAPABILITY_DENIED'),
  new ApiError(409, 'REQUEST_OUTCOME_UNKNOWN', 'REQUEST_OUTCOME_UNKNOWN'),
])('keeps manual entry and an explicit retry after a refused proposal ($code)', async (cause) => {
  const model = stagedProposal();
  model.proposeCommitMessage.mockRejectedValueOnce(cause);
  const v = await mount(model);
  await v.press('Commit 1 file');
  const failure = "Couldn't write a commit message. Enter one or try again.";
  expect(v.container.querySelector('[role=alert]')?.textContent).toBe(failure);
  expect(model.gitChange).not.toHaveBeenCalled();
  await v.press('Commit 1 file');
  expect(model.proposeCommitMessage.mock.calls[1]?.[1].operationId).not.toBe(
    model.proposeCommitMessage.mock.calls[0]?.[1].operationId,
  );
  expect(v.container.textContent).not.toContain(failure);
  await v.type('Commit message', 'Written by hand');
  await v.press('Commit 1 file');
  expect(model.gitChange.mock.calls[0]?.[1].message).toBe('Written by hand');
});

it('refreshes the changed staged set without committing the earlier proposal', async () => {
  const model = stagedProposal();
  model.proposeCommitMessage.mockRejectedValueOnce(
    new ApiError(409, 'REVISION_CONFLICT', 'REVISION_CONFLICT'),
  );
  const v = await mount(model);
  const before = model.gitStatus.mock.calls.length;
  await v.press('Commit 1 file');
  expect(v.container.textContent).toContain(t('stateChanged'));
  expect(model.gitStatus.mock.calls.length).toBeGreaterThan(before);
  expect(model.gitChange).not.toHaveBeenCalled();
});

it('keeps the ordinary commit field when no model is ready', async () => {
  const model = stagedProposal();
  const v = await mount({
    ...model,
    gitStatus: async () => ({ ...status({ staged: true }), commitMessageModelReady: false }),
  });
  expect(v.field('Commit message')?.placeholder).toBe('Commit message');
  expect(v.buttons('Commit 1 file')[0]?.disabled).toBe(true);
  await v.type('Commit message', 'Manual title');
  await v.press('Commit 1 file');
  expect(model.proposeCommitMessage).not.toHaveBeenCalled();
  expect(model.gitChange.mock.calls[0]?.[1].message).toBe('Manual title');
});

it('drops a successful late response when a refresh observes a different index', async () => {
  const model = stagedProposal();
  const v = await mount(model);
  await v.press('Commit 1 file');
  const changed = { ...(await model.gitStatus()), indexHash: 'e'.repeat(64) };
  model.gitStatus.mockResolvedValue(changed);
  await v.press(t('refresh'));
  await model.release();
  expect(v.container.textContent).toContain(t('stateChanged'));
  expect(model.gitChange).not.toHaveBeenCalled();
});

it('blocks a truncated commit and unstages both paths of a rename', async () => {
  const gitChange = vi.fn(async (_session: string, command: Command) => applied(command));
  const view = await mount({
    gitStatus: async () => ({
      ...status(),
      truncated: true,
      entries: [{ ...stagedFile, kind: 'renamed', indexStatus: 'R', originalPath: 'old.ts' }],
    }),
    gitChange,
  });
  await view.type(t('commitMessage'), 'confirmed');
  expect(view.buttons(t('commit', { count: 1 }))[0]?.disabled).toBe(true);
  await view.press(t('unstage', { path: stagedFile.path }));
  expect(gitChange.mock.calls[0]?.[1]).toMatchObject({
    kind: 'unstage',
    paths: [stagedFile.path, 'old.ts'],
  });
});
