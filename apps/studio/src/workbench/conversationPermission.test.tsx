// @vitest-environment jsdom
import type { ConversationGrant, PermissionMode } from '@corral/contracts';
import { Gate } from '@corral/testkit';
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { ConversationGrantsDialog } from './ConversationGrants.tsx';
import {
  type ConversationPermission,
  useConversationPermission,
  useGrantList,
} from './conversationPermission.ts';

vi.mock('../services.tsx', () => ({ useServices: () => ({ mode: 'server' }) }));

// features/permission-surface.md "권한 칩", "대화 동안 허용".

Element.prototype.getAnimations ??= () => [];

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.unstubAllGlobals();
});

async function mount(node: React.ReactNode) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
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
        {node}
      </IntlProvider>,
    ),
  );
}

function setting() {
  const server = {
    stored: null as PermissionMode | null,
    revision: 1,
    hold: null as Gate | null,
    refuse: false,
  };
  vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
    if (path === '/api/v1/session') return Response.json({ csrfToken: 'test' });
    if (init.method === 'POST') {
      await server.hold?.wait();
      if (server.refuse)
        return Response.json(
          { error: { code: 'REVISION_CONFLICT', message: 'revision changed' } },
          { status: 409 },
        );
      server.stored = JSON.parse(String(init.body)).permissionMode;
      server.revision++;
    }
    return Response.json({
      permissionMode: server.stored,
      revision: server.revision,
      default: { mode: 'auto', source: 'project' },
      effective: server.stored
        ? { mode: server.stored, source: 'conversation' }
        : { mode: 'auto', source: 'project' },
    });
  });
  return server;
}

async function conversation() {
  let now!: ConversationPermission;
  function Read() {
    now = useConversationPermission('session', { plannedWorktree: false, simulated: false });
    return null;
  }
  await mount(<Read />);
  return () => now;
}

it('shows a choice at once, and a send waits for its save and gets what the server stored', async () => {
  const server = setting();
  const now = await conversation();
  expect(now()).toMatchObject({ mode: 'auto', chosen: false });
  server.hold = new Gate();
  await act(async () => now().choose('ask'));
  expect(now()).toMatchObject({ mode: 'ask', chosen: true, saving: true });
  let remembered: PermissionMode | null | undefined;
  const asked = now()
    .remembered()
    .then((mode) => {
      remembered = mode;
    });
  await act(async () => {});
  expect(remembered).toBeUndefined();
  await act(async () => {
    server.hold?.open();
    await asked;
  });
  expect(remembered).toBe('ask');
  expect(now()).toMatchObject({ mode: 'ask', chosen: true, saving: false, failed: false });
  server.hold = new Gate();
  await act(async () => now().choose(null));
  expect(now()).toMatchObject({ mode: 'auto', chosen: false, saving: true });
  await act(async () => {
    server.hold?.open();
    expect(await now().remembered()).toBeNull();
  });
  expect(now()).toMatchObject({ mode: 'auto', chosen: false, saving: false });
});

it('a refused save goes back to what the server holds and says it failed', async () => {
  const server = setting();
  const now = await conversation();
  server.stored = 'accept_edits';
  server.revision++;
  server.refuse = true;
  await act(async () => now().choose('ask'));
  await act(async () => {
    expect(await now().remembered()).toBe('accept_edits');
  });
  expect(now()).toMatchObject({ mode: 'accept_edits', chosen: true, failed: true });
  await act(async () => now().dismissFailure());
  expect(now().failed).toBe(false);
});

const grant = (approvalId: string, name?: string): ConversationGrant => ({
  originRunId: 'run_one',
  approvalId,
  fingerprint: 'f'.repeat(64),
  target: {
    tool: 'run_command',
    kind: 'worktree',
    id: 'copy_one',
    argumentsHash: 'a'.repeat(64),
    ...(name ? { name } : {}),
  },
  summary: name ?? 'run_command',
  grantedAt: '2026-12-09T00:00:00Z',
});

async function grantsDialog(held: ConversationGrant[]) {
  const server = {
    held,
    refusal: null as { code: string; status: number } | null,
    hold: null as Gate | null,
  };
  const deleted: string[] = [];
  vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
    if (path === '/api/v1/session') return Response.json({ csrfToken: 'test' });
    if (init.method !== 'DELETE') return Response.json({ grants: server.held });
    await server.hold?.wait();
    deleted.push(path);
    if (server.refusal)
      return Response.json(
        { error: { code: server.refusal.code, message: 'refused' } },
        { status: server.refusal.status },
      );
    server.held = server.held.filter((item) => !path.endsWith(`/${item.approvalId}`));
    return new Response(null, { status: 204 });
  });
  let load!: () => void;
  function Open() {
    const store = useGrantList('session');
    const [open, setOpen] = useState(true);
    load = store.load;
    return (
      <ConversationGrantsDialog
        open={open}
        onOpenChange={setOpen}
        store={store}
        runNumber={(runId) => (runId === 'run_one' ? 3 : 0)}
      />
    );
  }
  await mount(<Open />);
  const rows = () => [...document.querySelectorAll<HTMLElement>('[data-grant]')];
  const revoke = async (row: HTMLElement | undefined) =>
    act(async () => row?.querySelector('button')?.click());
  return { server, deleted, rows, revoke, reload: () => act(async () => load()) };
}

it('lists what the conversation allowed in words and withdraws one without asking again', async () => {
  const f = await grantsDialog([grant('appr_new', 'npm test'), grant('appr_old')]);
  const command = messages.Approvals.toolSummary.runCommand;
  // The approved command first, then what kind of call it was and where; a grant with no saved
  // command is named by its tool, once.
  expect(f.rows().map((row) => row.textContent)).toEqual([
    expect.stringMatching(new RegExp(`^npm test${command} · ${messages.Grants.where.worktree} · `)),
    expect.stringMatching(new RegExp(`^${command}${messages.Grants.where.worktree} · `)),
  ]);
  for (const row of f.rows()) expect(row.textContent?.split(command)).toHaveLength(2);
  expect(document.body.textContent).not.toContain('run_command');
  expect(f.rows()[0]?.textContent).toContain('Run #3');
  expect(f.rows()[0]?.querySelector('button')?.getAttribute('aria-label')).toBe(
    'Withdraw npm test',
  );
  expect(document.body.textContent).not.toContain('f'.repeat(64));
  expect(document.body.textContent).not.toContain('appr_new');
  await f.revoke(f.rows()[0]);
  expect(f.deleted).toEqual(['/api/v1/sessions/session/permission-grants/run_one/appr_new']);
  expect(f.rows()).toHaveLength(1);
  // Focus follows the list: the next row's Withdraw, and the dialog's close once nothing is left.
  expect(document.activeElement).toBe(f.rows()[0]?.querySelector('button'));
  await f.revoke(f.rows()[0]);
  expect(f.rows()).toHaveLength(0);
  expect(document.body.textContent).toContain(messages.Grants.empty);
  expect(document.activeElement?.textContent).toBe('Close');
});

it('shows which withdrawal is going while the server answers, and holds the others', async () => {
  const f = await grantsDialog([grant('appr_new', 'npm test'), grant('appr_old')]);
  f.server.hold = new Gate();
  const [pressed, other] = f.rows().map((row) => row.querySelector('button'));
  await act(async () => pressed?.click());
  expect(pressed?.querySelector('svg')).not.toBeNull();
  expect(other?.querySelector('svg')).toBeNull();
  expect(other?.disabled).toBe(true);
  await act(async () => f.server.hold?.open());
  await vi.waitFor(() => expect(f.rows()).toHaveLength(1));
});

it('reads the list with the conversation, and again when the chip opens', async () => {
  const f = await grantsDialog([grant('appr_old')]);
  expect(f.rows()).toHaveLength(1);
  f.server.held = [grant('appr_new', 'npm test'), grant('appr_old')];
  await f.reload();
  expect(f.rows()).toHaveLength(2);
});

it('keeps the row and says why when a withdrawal is refused, and re-reads a list that moved on', async () => {
  const f = await grantsDialog([grant('appr_new', 'npm test')]);
  f.server.refusal = { code: 'LIMIT_REACHED', status: 429 };
  await f.revoke(f.rows()[0]);
  expect(f.rows()[0]?.textContent).toContain(messages.Grants.refused.busy);
  f.server.refusal = { code: 'STORAGE_UNAVAILABLE', status: 503 };
  await f.revoke(f.rows()[0]);
  expect(f.rows()[0]?.textContent).toContain(messages.Grants.refused.storage);
  f.server.refusal = { code: 'TARGET_NOT_FOUND', status: 404 };
  f.server.held = [];
  await f.revoke(f.rows()[0]);
  expect(f.rows()).toHaveLength(0);
  expect(document.body.textContent).toContain(messages.Grants.empty);
});
