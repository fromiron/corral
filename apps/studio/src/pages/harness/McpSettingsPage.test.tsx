// @vitest-environment jsdom
import { ApiError } from '@corral/client';
import type {
  ProjectMcpAddPreviewRequest,
  ProjectMcpAddReceipt,
  ProjectMcpAddRequest,
  ProjectToolConfigRevision,
} from '@corral/contracts';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { McpSettingsPage } from './McpSettingsPage.tsx';

const config = (mcpServers: ProjectToolConfigRevision['mcpServers']) =>
  ({
    projectId: 'p1',
    revision: mcpServers?.length ? 2 : 1,
    hash: 'a'.repeat(64),
    createdAt: '2026-11-11T00:00:00.000Z',
    checks: [],
    lspServers: [],
    mcpServers,
  }) as ProjectToolConfigRevision;
const SAVED = config([
  {
    id: 'docs',
    name: 'Docs',
    timeoutMs: 30_000,
    exposure: 'direct',
    transport: 'stdio',
    argv: ['docs-mcp'],
  },
]);
const target = { kind: 'conversation_lead' } as const;
const base = { scope: 'project' as const, scopeId: 'p1', revision: 1, binding: null };
const role = {
  target,
  policyBefore: 'strict' as const,
  policyAfter: 'trusted-native' as const,
  previousBinding: null,
  binding: { profileId: 'lead', revision: 2 },
  grantedTools: ['mcp_docs_read'],
};
const receipt: ProjectMcpAddReceipt = {
  kind: 'project_mcp_add',
  commandId: 'saved-add',
  projectId: 'p1',
  serverId: 'docs',
  state: 'usable',
  workspace: 'direct_folder',
  registration: {
    source: 'personal',
    enabled: true,
    created: true,
    digest: 'a'.repeat(64),
    reviewRef: 'review-one',
    configRevision: 2,
  },
  discovery: { state: 'listed', tools: role.grantedTools, dispatched: true },
  roles: [role],
  previousDefault: base,
  projectDefault: { ...base, revision: 2, binding: role.binding },
};
const reviewCommand = ['node', 'reviewed-entry.js'];
const pinnedTree = 'e'.repeat(40);
const scopedReview = {
  state: 'trusted',
  diskHash: 'c'.repeat(64),
  trustedHash: 'c'.repeat(64),
  entries: { 'mcp:docs': { dynamic: true, valid: true } },
  pendingLaunches: [
    {
      reviewRef: 'wrong-ref',
      sessionId: 's1',
      entryKey: 'mcp:docs',
      command: 'other program',
      tree: 'other tree',
      owner: { operationId: 'other' },
      state: 'pending',
    },
    {
      reviewRef: 'exact-ref',
      sessionId: 's1',
      entryKey: 'mcp:docs',
      command: reviewCommand,
      tree: pinnedTree,
      owner: { operationId: 'pending-probe' },
      commandId: 'docs',
      digest: 'd'.repeat(64),
      state: 'pending',
    },
  ],
};
const automation = {
  sharedConfig: vi.fn(async () => scopedReview),
  reviewSharedConfig: vi.fn(async () => scopedReview),
  trustReviewSharedConfig: vi.fn(async () => scopedReview),
};
const api = {
  inspectMcpServer: vi.fn(async () => ({
    server: SAVED.mcpServers?.[0],
    fingerprint: 'f'.repeat(64),
    trustedAt: '2026-01-01T00:00:00Z',
    configRevision: 2,
  })),
  mcpAuthStatus: vi.fn(async () => ({ state: 'none' })),
  saveMcpBearer: vi.fn(async () => ({ state: 'ready' })),
  previewMcpAdd: vi.fn(async (_project: string, request: ProjectMcpAddPreviewRequest) => ({
    projectId: 'p1',
    serverId: 'docs',
    stateHash: 'b'.repeat(64),
    workspace: 'direct_folder',
    previousDefault: base,
    roles: request.roles.map((r) => ({ ...role, target: r.target })),
    needsSignIn: false,
    needsContentReview: false,
  })),
  addProjectMcp: vi.fn(async (_project: string, request: ProjectMcpAddRequest) => ({
    ...receipt,
    commandId: request.commandId,
  })),
  mcpAddReceipts: vi.fn(async () => ({ receipts: [] as ProjectMcpAddReceipt[] })),
  projectTools: vi.fn(async () => config([])),
  mcpHistory: vi.fn(async () => []),
  mcpUsages: vi.fn(async () => []),
};
const roleRepository = {
  list: vi.fn(async () => [] as { projectId: string; corralId: string; name: string }[]),
  get: vi.fn(async (id: string) => ({
    projectId: 'p1',
    corralId: id,
    name: 'Research team',
    definition: { roles: [{ id: 'writer', name: 'Writer' }] },
  })),
};
vi.mock('../../services.tsx', () => ({
  useServices: () => ({
    harnesses: api,
    automation,
    mode: 'server',
    repository: {
      listSessions: async () => [
        { sessionId: 's1', projectId: 'p1', title: 'Direct conversation' },
      ],
      list: roleRepository.list,
      get: roleRepository.get,
      getSession: async () => ({ projectId: 'p1', sessionId: 's1' }),
    },
  }),
}));
vi.mock('../settings/SettingsPage.tsx', async (original) => ({
  ...(await original<typeof import('../settings/SettingsPage.tsx')>()),
  SettingsLayout: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('@tanstack/react-router', () => ({ Link: () => null }));
const navigation = vi.hoisted(() => ({
  item: undefined as string | undefined,
  returnTo: '/sessions/s1',
}));
vi.mock('../../workbench/navigation.ts', () => ({
  useSettingsNavigation: () => ({
    projectId: 'p1',
    returnTo: navigation.returnTo,
    item: navigation.item,
    link: () => ({ to: '/' }),
  }),
}));
vi.mock('../../workbench/SettingsLifecycle.tsx', async (original) => ({
  ...(await original<typeof import('../../workbench/SettingsLifecycle.tsx')>()),
  useSettingsTask: () => (action: () => Promise<unknown>) => action(),
  useSettingsForm: () => async () => true,
}));
vi.mock('../../workbench/harness/ConfirmAction.tsx', () => ({
  useManagementConfirmation: () => ({ request: () => {}, dialog: null }),
}));
const cleanup: (() => void)[] = [];
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Element.prototype.getAnimations ??= () => [];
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
});
afterEach(() => {
  for (const dispose of cleanup.splice(0)) act(dispose);
  vi.unstubAllGlobals();
  roleRepository.list.mockResolvedValue([]);
  navigation.item = undefined;
  navigation.returnTo = '/sessions/s1';
  api.mcpAddReceipts.mockResolvedValue({ receipts: [] });
  automation.reviewSharedConfig.mockResolvedValue(scopedReview);
  api.projectTools.mockImplementation(async () => config([]));
});

async function open() {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanup.push(() => {
    root.unmount();
    container.remove();
  });
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <McpSettingsPage />
      </IntlProvider>,
    ),
  );
  return container;
}
const adds = (container: HTMLElement) =>
  [...container.querySelectorAll('button')].filter(
    (button) => button.textContent === messages.Resources.add,
  );

it('lets the empty server list carry its Add, with no button row of its own above it', async () => {
  const container = await open();
  const empty = container.querySelector('[data-slot="empty-view"]');
  expect(empty?.textContent).toContain(messages.Resources.emptyMcp);
  expect(adds(container)).toHaveLength(1);
  expect(empty?.contains(adds(container)[0] as Node)).toBe(true);
});

it('moves focus to the Add above the list once the first saved server replaces the empty state', async () => {
  const container = await open();
  await act(async () => adds(container)[0]?.click());
  api.projectTools.mockResolvedValue(SAVED);
  const field = document.querySelector<HTMLInputElement>('[aria-label="Server URL or command"]');
  expect(field).toBeInstanceOf(HTMLInputElement);
  await enter(field, 'https://docs.example/mcp');
  const dialog = document.querySelector('[role=dialog]');
  expect(dialog?.textContent).toContain(messages.Harness['trusted-native']);
  const save = [...(dialog?.querySelectorAll('button') ?? [])].find((b) => b.textContent === 'Add');
  await act(async () => save?.click());
  expect(api.addProjectMcp).toHaveBeenCalledTimes(1);
  expect(api.addProjectMcp.mock.calls[0]?.[1]).toMatchObject({
    draft: { transport: 'http', name: 'docs.example', enabled: true },
    roles: [{ target, allowTrustedNative: true }],
    expectedState: 'b'.repeat(64),
    sessionId: 's1',
  });
  expect(container.textContent).toContain('Ready for the next run');
  expect(container.querySelector('details')?.open).toBe(false);
  expect(container.textContent).toContain('mcp_docs_read');
  expect(container.querySelector('[data-slot="empty-view"]')).toBeNull();
  expect(adds(container)).toHaveLength(1);
  expect(document.activeElement).toBe(adds(container)[0]);
});

const TWO = config([
  ...(SAVED.mcpServers ?? []),
  {
    id: 'search',
    name: 'Search',
    timeoutMs: 30_000,
    exposure: 'direct',
    transport: 'stdio',
    argv: ['search-mcp'],
  },
]);
const pressedServers = (container: HTMLElement) =>
  [...container.querySelectorAll('button[aria-pressed="true"]')].map((button) =>
    ['Docs', 'Search'].find((name) => button.textContent?.includes(name)),
  );

// features/library.md: Manage on an MCP row opens the section with that server chosen.
it('chooses the server Manage carried once the project’s config has loaded', async () => {
  navigation.item = 'search';
  api.projectTools.mockResolvedValue(TWO);
  const container = await open();
  expect(pressedServers(container)).toEqual(['Search']);
  expect(api.mcpUsages).toHaveBeenCalledWith('p1', 'search');
});

it('opens only the section when the carried server is gone', async () => {
  navigation.item = 'removed';
  api.projectTools.mockResolvedValue(TWO);
  const container = await open();
  expect(pressedServers(container)).toEqual([]);
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

async function enter(field: HTMLInputElement | null, value: string) {
  if (!field) throw new Error('Missing server input');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
it('refuses a configuration with credentials before preview and retries an uncertain add with the original request', async () => {
  const view = await open();
  await act(async () => adds(view)[0]?.click());
  const field = document.querySelector<HTMLInputElement>('[aria-label="Server URL or command"]');
  await enter(
    field,
    JSON.stringify({
      mcpServers: { docs: { command: 'docs-mcp', env: { TOKEN: 'test-placeholder' } } },
    }),
  );
  expect(document.body.textContent).toContain('Paste one server without credentials');
  expect(api.previewMcpAdd).not.toHaveBeenCalled();
  expect(document.body.textContent).not.toContain('test-placeholder');
  await enter(field, 'docs-mcp "two words"');
  api.addProjectMcp.mockRejectedValueOnce(new TypeError('response lost'));
  const press = async (label: string) => {
    const b = [...document.querySelectorAll<HTMLButtonElement>('[role=dialog] button')].find(
      (b) => b.textContent === label,
    );
    expect(b).toBeTruthy();
    await act(async () => b?.click());
  };
  await press('Add');
  await press('Retry');
  expect(api.addProjectMcp.mock.calls[0]?.[1]).toEqual(api.addProjectMcp.mock.calls[1]?.[1]);
  expect(api.addProjectMcp.mock.calls[0]?.[1].draft).toMatchObject({
    argv: ['docs-mcp', 'two words'],
  });
});

async function pressNamed(label: string, scope: ParentNode = document) {
  const b = [...scope.querySelectorAll<HTMLButtonElement>('button')].find(
    (x) => x.textContent?.trim() === label || x.getAttribute('aria-label') === label,
  );
  expect(b, label).toBeTruthy();
  await act(async () => b?.click());
}
async function savedReview() {
  navigation.item = 'docs';
  api.projectTools.mockResolvedValue(SAVED);
  api.mcpAddReceipts.mockResolvedValue({
    receipts: [{ ...receipt, state: 'saved', reason: 'needs_content_review' }],
  });
  api.addProjectMcp.mockRejectedValueOnce(
    new ApiError(403, 'REPOSITORY_TRUST_REQUIRED', 'content review', {
      reviewRef: 'exact-ref',
      recovery: { kind: 'review_repository_trust' },
    }),
  );
  const view = await open();
  await pressNamed('Review content', view);
  return view;
}
it('reviews only the returned launch reference and pinned tree, then resumes the same saved addition', async () => {
  const view = await savedReview();
  const dialog = document.querySelector('[role=dialog]');
  expect(dialog?.textContent).toContain('reviewed-entry.js');
  expect(dialog?.textContent).toContain(pinnedTree);
  expect(dialog?.textContent).not.toContain('pending-probe');
  expect(dialog?.textContent).not.toContain('other program');
  expect(automation.trustReviewSharedConfig).not.toHaveBeenCalled();
  expect(dialog?.textContent).toContain(messages.SharedConfig.launch.mcp.title);
  expect(dialog?.textContent).not.toContain(messages.SharedConfig.dialog.trust);
  await pressNamed(messages.SharedConfig.launch.mcp.submit, dialog ?? document);
  expect(automation.trustReviewSharedConfig).toHaveBeenCalledExactlyOnceWith('s1', 'c'.repeat(64), {
    reviewRef: 'exact-ref',
    decision: 'approve',
  });
  expect(api.addProjectMcp.mock.calls).toHaveLength(2);
  expect(api.addProjectMcp.mock.calls[0]).toEqual(api.addProjectMcp.mock.calls[1]);
  expect(api.addProjectMcp.mock.calls[1]?.[1].resumeOperationId).toBe(receipt.commandId);
  expect(view.textContent).toContain('Ready for the next run');
});
it('refuses to substitute another pending launch when the returned review reference is gone', async () => {
  automation.reviewSharedConfig.mockResolvedValue({
    ...scopedReview,
    pendingLaunches: [scopedReview.pendingLaunches[0]!],
  });
  await savedReview();
  const dialog = document.querySelector('[role=dialog]');
  expect(dialog?.textContent).toContain(messages.SharedConfig.launch.moved);
  const approve = [...(dialog?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(
    (b) => b.textContent === messages.SharedConfig.launch.mcp.submit,
  );
  expect(approve?.disabled).toBe(true);
  expect(automation.trustReviewSharedConfig).not.toHaveBeenCalled();
  expect(api.addProjectMcp).toHaveBeenCalledTimes(1);
});

it('asks for a conversation only after reviewing a saved dynamic server from Project settings', async () => {
  navigation.returnTo = '/projects/p1';
  const view = await savedReview();
  expect(api.addProjectMcp).not.toHaveBeenCalled();
  const selector = view.querySelector<HTMLElement>('[role=combobox][aria-label="Conversation"]');
  expect(selector).toBeTruthy();
  await act(async () => selector?.click());
  const option = [...document.querySelectorAll<HTMLElement>('[role=option]')].find(
    (o) => o.textContent?.trim() === 'Direct conversation',
  );
  expect(option).toBeTruthy();
  await act(async () => option?.click());
  expect(api.addProjectMcp.mock.calls[0]?.[1]).toMatchObject({
    sessionId: 's1',
    resumeOperationId: receipt.commandId,
  });
  expect(document.querySelector('[role=dialog]')?.textContent).toContain(pinnedTree);
});

it('sends a named server and qualified project role, with the strict policy change beside the role before Add', async () => {
  roleRepository.list.mockResolvedValue([
    { projectId: 'p1', corralId: 'team-a', name: 'Research team' },
    { projectId: 'other', corralId: 'team-b', name: 'Other project' },
  ]);
  const view = await open();
  await act(async () => adds(view)[0]?.click());
  await enter(
    document.querySelector('[aria-label="Server URL or command"]'),
    JSON.stringify({ mcpServers: { Docs: { command: 'docs-mcp', args: ['--local', 'a b'] } } }),
  );
  const d = document.querySelector<HTMLElement>('[role=dialog]')!;
  const box = (name: string) =>
    d.querySelector<HTMLElement>(`[role="group"] [role="checkbox"][aria-label="${name}"]`);
  expect(box('Research team · Writer')?.getAttribute('aria-checked')).toBe('false');
  await act(async () => box('Research team · Writer')?.click());
  const row = box('Research team · Writer');
  expect(row?.getAttribute('aria-checked')).toBe('true');
  expect(
    document.getElementById(row?.getAttribute('aria-describedby') ?? '')?.textContent,
  ).toContain(messages.Harness.strict + ' → ' + messages.Harness['trusted-native']);
  expect(d.textContent).not.toContain('Other project');
  await pressNamed('Add', d);
  expect(api.addProjectMcp.mock.calls[0]?.[1]).toMatchObject({
    draft: { name: 'Docs', argv: ['docs-mcp', '--local', 'a b'] },
    roles: [
      { target, allowTrustedNative: true },
      {
        target: { kind: 'team_role', corralId: 'team-a', roleId: 'writer' },
        allowTrustedNative: true,
      },
    ],
  });
});
it('saves with zero roles and requires a new submit when a preview revision conflicts', async () => {
  const view = await open();
  await act(async () => adds(view)[0]?.click());
  await enter(
    document.querySelector('[aria-label="Server URL or command"]'),
    'https://docs.example/mcp',
  );
  const d = document.querySelector<HTMLElement>('[role=dialog]')!;
  const selected = d.querySelector<HTMLElement>('[role="checkbox"][aria-checked="true"]');
  expect(selected?.getAttribute('aria-label')).toBe(messages.CliImport.role.assistant);
  await act(async () => selected?.click());
  api.addProjectMcp.mockRejectedValueOnce(new ApiError(409, 'REVISION_CONFLICT', 'moved'));
  await pressNamed('Save only', d);
  expect(d.textContent).toContain('Project settings changed.');
  expect(api.addProjectMcp).toHaveBeenCalledTimes(1);
  await pressNamed('Save only', d);
  const [first, second] = api.addProjectMcp.mock.calls;
  expect(second?.[1].roles).toEqual([]);
  expect(second?.[1].commandId).not.toBe(first?.[1].commandId);
});
it('routes folder trust back to the folder settings without writing the MCP addition', async () => {
  api.previewMcpAdd.mockRejectedValueOnce(
    new ApiError(403, 'REPOSITORY_TRUST_REQUIRED', 'folder', {
      recovery: { kind: 'review_repository_trust' },
    }),
  );
  const view = await open();
  await act(async () => adds(view)[0]?.click());
  await enter(
    document.querySelector('[aria-label="Server URL or command"]'),
    'https://docs.example/mcp',
  );
  const d = document.querySelector<HTMLElement>('[role=dialog]')!;
  expect(d.textContent).toContain('Trust the project folder first.');
  expect([...d.querySelectorAll('button')].find((b) => b.textContent === 'Add')?.disabled).toBe(
    true,
  );
  expect(api.addProjectMcp).not.toHaveBeenCalled();
});
it('shows a previous successful receipt as a recorded operation rather than current availability', async () => {
  api.projectTools.mockResolvedValue(SAVED);
  api.mcpAddReceipts.mockResolvedValue({ receipts: [receipt] });
  navigation.item = 'docs';
  const view = await open();
  expect(view.textContent).not.toContain('Ready for the next run');
  const record = view.querySelector('details');
  expect(record?.open).toBe(false);
  expect(record?.textContent).toContain('Usable at the time');
});

it('finishes private sign-in on a saved server and resumes its receipt without putting the credential in the add', async () => {
  const server = {
    id: 'docs',
    name: 'Docs',
    timeoutMs: 30000,
    exposure: 'direct',
    transport: 'http',
    url: 'https://docs.example/mcp',
    auth: { kind: 'bearer', credentialRef: 'fixture-ref' },
  } as const;
  api.projectTools.mockResolvedValue(config([server]));
  navigation.item = 'docs';
  api.mcpAddReceipts.mockResolvedValue({
    receipts: [{ ...receipt, state: 'saved', reason: 'needs_sign_in' }],
  });
  api.mcpAuthStatus.mockResolvedValueOnce({ state: 'missing' });
  api.previewMcpAdd.mockResolvedValueOnce({
    projectId: 'p1',
    serverId: 'docs',
    stateHash: 'b'.repeat(64),
    workspace: 'direct_folder',
    previousDefault: base,
    roles: [role],
    needsSignIn: true,
    needsContentReview: false,
  });
  const view = await open();
  await enter(view.querySelector<HTMLInputElement>('input[type=password]'), 'test-placeholder');
  await pressNamed(messages.Harness.mcpSaveToken, view);
  expect(api.saveMcpBearer).toHaveBeenCalledTimes(1);
  expect(api.addProjectMcp.mock.calls[0]?.[1]).toMatchObject({
    resumeOperationId: receipt.commandId,
    draft: { transport: 'http', auth: { kind: 'bearer' } },
  });
  expect(JSON.stringify(api.addProjectMcp.mock.calls)).not.toContain('test-placeholder');
  expect(view.querySelector('details')?.textContent).not.toContain('fixture-ref');
  expect(view.textContent).toContain('Ready for the next run');
});

it('offers a receipt read retry without presenting a legacy setup step when the record is unavailable', async () => {
  navigation.item = 'docs';
  api.projectTools.mockResolvedValue(SAVED);
  api.mcpAddReceipts
    .mockRejectedValueOnce(new Error('fixture-private-error'))
    .mockResolvedValue({ receipts: [receipt] });
  const view = await open();
  expect(view.textContent).toContain('Could not read the add receipt.');
  expect(view.textContent).not.toContain('fixture-private-error');
  expect(view.textContent).not.toContain(messages.Harness.mcpStepStyle);
  await pressNamed('Retry', view);
  expect(view.querySelector('details')?.textContent).toContain('Usable at the time');
  expect(api.addProjectMcp).not.toHaveBeenCalled();
});
