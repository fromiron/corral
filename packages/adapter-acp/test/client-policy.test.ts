import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as NodePath from 'node:path';
import { afterEach, assert, describe, it } from 'vitest';

import {
  type AcpRuntimePolicy,
  acpClientExecuteDisposition,
  acpMcpToolApprovalElicitationDisposition,
  acpPermissionDisposition,
  acpPermissionPolicy,
  makeAcpClientPolicyGrants,
} from '../src/client-policy.ts';

type Kind =
  | 'read'
  | 'search'
  | 'think'
  | 'edit'
  | 'delete'
  | 'move'
  | 'execute'
  | 'fetch'
  | 'other';

function permissionRequest(kind: Kind, locations?: ReadonlyArray<{ path: unknown }>) {
  return {
    options: [],
    sessionId: 'permission-session',
    toolCall: {
      kind,
      ...(locations === undefined ? {} : { locations }),
      toolCallId: 'permission-tool-call',
    },
  };
}

const temporary: string[] = [];
const tempDirectory = (prefix: string) => {
  const directory = mkdtempSync(NodePath.join(tmpdir(), prefix));
  temporary.push(directory);
  return directory;
};
afterEach(() => {
  for (const directory of temporary.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe('acpPermissionDisposition', () => {
  const cwd = NodePath.resolve(process.cwd(), 'acp-permission-workspace');
  const writableRoot = NodePath.resolve(process.cwd(), 'acp-additional-writable-root');
  const policy: AcpRuntimePolicy = {
    runtimeMode: 'full-access',
    cwd,
    approvalPolicy: 'never',
    sandboxPolicy: {
      type: 'workspaceWrite',
      writableRoots: [writableRoot],
      networkAccess: false,
    },
  };

  it('auto-allows mutations only when every location is in cwd or an additional writable root', () => {
    assert.equal(
      acpPermissionDisposition(policy, permissionRequest('edit', [{ path: 'src/index.ts' }])),
      'allow',
    );
    assert.equal(
      acpPermissionDisposition(
        policy,
        permissionRequest('delete', [{ path: NodePath.join(writableRoot, 'generated.ts') }]),
      ),
      'allow',
    );
    assert.equal(
      acpPermissionDisposition(
        policy,
        permissionRequest('move', [
          { path: NodePath.join(cwd, 'from.ts') },
          { path: NodePath.join(writableRoot, 'to.ts') },
        ]),
      ),
      'allow',
    );

    const tracked: AcpRuntimePolicy = {
      ...policy,
      sandboxPolicy: { type: 'workspaceWrite', networkAccess: false },
      workspace: { extraRoots: [writableRoot] },
    };
    const edit = (path: string) =>
      acpPermissionDisposition(tracked, permissionRequest('edit', [{ path }]));
    assert.equal(edit(NodePath.join(writableRoot, 'generated.ts')), 'allow');
    assert.equal(edit(NodePath.resolve(process.cwd(), 'untracked-folder', 'file.ts')), 'deny');
  });

  it("auto-accept-edits approves file changes inside the thread's folders and asks for the rest", () => {
    const autoAcceptEdits: AcpRuntimePolicy = { runtimeMode: 'auto-accept-edits', cwd };
    const outside = NodePath.resolve(process.cwd(), 'outside-acp-permission-workspace', 'file.ts');
    for (const kind of ['edit', 'delete', 'move'] as const) {
      assert.equal(
        acpPermissionDisposition(autoAcceptEdits, permissionRequest(kind, [{ path: 'src/a.ts' }])),
        'allow',
      );
      assert.equal(
        acpPermissionDisposition(autoAcceptEdits, permissionRequest(kind, [{ path: outside }])),
        'ask',
      );
      assert.equal(
        acpPermissionDisposition(
          autoAcceptEdits,
          permissionRequest(kind, [{ path: NodePath.join(cwd, 'inside.ts') }, { path: outside }]),
        ),
        'ask',
      );
      assert.equal(
        acpPermissionDisposition(autoAcceptEdits, permissionRequest(kind, [{ path: '../up.ts' }])),
        'ask',
      );

      assert.equal(acpPermissionDisposition(autoAcceptEdits, permissionRequest(kind)), 'ask');
    }

    assert.equal(
      acpPermissionDisposition(
        { ...autoAcceptEdits, workspace: { extraRoots: [writableRoot] } },
        permissionRequest('edit', [{ path: NodePath.join(writableRoot, 'generated.ts') }]),
      ),
      'allow',
    );
    for (const kind of ['execute', 'fetch', 'other'] as const) {
      assert.equal(acpPermissionDisposition(autoAcceptEdits, permissionRequest(kind)), 'ask');
    }
    assert.equal(acpPermissionDisposition(autoAcceptEdits, permissionRequest('read')), 'allow');
    assert.equal(
      acpPermissionDisposition(
        { ...autoAcceptEdits, approvalPolicy: 'on-request' },
        permissionRequest('edit', [{ path: 'src/a.ts' }]),
      ),
      'ask',
    );

    for (const runtimeMode of ['full-access', 'auto'] as const) {
      assert.equal(
        acpPermissionDisposition(
          { runtimeMode, cwd },
          permissionRequest('edit', [{ path: outside }]),
        ),
        'allow',
      );
    }
  });

  it('asks about a file change whose path may mean another file to the agent', () => {
    const autoAcceptEdits: AcpRuntimePolicy = { runtimeMode: 'auto-accept-edits', cwd };
    const edit = (path: unknown) =>
      acpPermissionDisposition(autoAcceptEdits, permissionRequest('edit', [{ path }]));
    assert.equal(edit('src/a.ts'), 'allow');
    assert.equal(edit('./src/../src/a.ts'), 'allow');
    for (const path of [
      '',
      ' ',
      '\n',
      7,
      null,
      undefined,
      ['src/a.ts'],
      '~',
      '~/notes.txt',
      '~other/notes.txt',
      `file://${cwd}/src/a.ts`,
      'file:src/a.ts',
      'vscode-remote://host/src/a.ts',
      'src/a.ts\0',
      `${cwd}/src/a.ts\0.png`,
      'src/../../up.ts',
      `${cwd}/../up.ts`,
    ]) {
      assert.equal(edit(path), 'ask', JSON.stringify(path));
    }
    if (NodePath.sep === '/') {
      for (const path of ['C:\\work\\a.ts', 'C:a.ts', '\\\\host\\share\\a.ts', 'src\\..\\a.ts']) {
        assert.equal(edit(path), 'ask', path);
      }
    }
  });

  it("reads a request's diffs and raw input as well as its locations", () => {
    const autoAcceptEdits: AcpRuntimePolicy = { runtimeMode: 'auto-accept-edits', cwd };
    const outside = NodePath.resolve(process.cwd(), 'outside-acp-permission-workspace', 'file.ts');
    const edit = (toolCall: Record<string, unknown>) =>
      acpPermissionDisposition(autoAcceptEdits, {
        options: [],
        sessionId: 'permission-session',
        toolCall: { kind: 'edit', toolCallId: 'permission-tool-call', ...toolCall },
      });
    const inside = [{ path: 'src/a.ts' }];
    assert.equal(edit({ locations: inside, rawInput: { path: 'src/a.ts' } }), 'allow');
    assert.equal(edit({ content: [{ type: 'diff', path: 'src/a.ts', newText: '' }] }), 'allow');
    assert.equal(edit({ rawInput: { file_path: 'src/a.ts', command: 'write' } }), 'allow');
    for (const toolCall of [
      { locations: inside, content: [{ type: 'diff', path: outside, newText: '' }] },
      { locations: inside, rawInput: { path: outside } },

      { locations: inside, rawInput: { path: 'src/a.ts', filePath: outside } },
      { locations: inside, rawInput: { path: 'src/a.ts', file_path: outside } },
      { locations: inside, rawInput: { path: 7 } },
      { locations: inside, rawInput: { path: ' ' } },
      { locations: inside, content: [{ type: 'diff', newText: '' }] },
      { locations: inside, content: [{ type: 'diff', changes: {} }] },
      {
        locations: inside,
        content: [{ type: '_harbor_unknown', originalType: '_patch', raw: {} }],
      },
      { locations: inside, content: 'diff' },
      { locations: { path: 'src/a.ts' } },

      {
        content: [
          { type: 'diff', path: outside, changes: [{ operation: 'modify', path: 'src/a.ts' }] },
        ],
      },
      { content: [{ type: 'diff', changes: [{ operation: '_swap', path: 'src/a.ts' }] }] },
      {
        content: [
          { type: 'diff', changes: [{ operation: 'move', oldPath: outside, path: 'src/a.ts' }] },
        ],
      },
      { content: [{ type: 'diff', changes: [{ operation: 'move', path: 'src/a.ts' }] }] },

      {},
      { locations: [] },
      { rawInput: 'src/a.ts' },
    ]) {
      assert.equal(edit(toolCall), 'ask', JSON.stringify(toolCall));
    }
  });

  it('auto-allows read-kind permission requests under on-request approval', () => {
    for (const runtimePolicy of [
      { ...policy, approvalPolicy: 'on-request' },
      { ...policy, approvalPolicy: 'on-request', sandboxPolicy: { type: 'readOnly' } },
      { runtimeMode: 'approval-required', cwd },
    ] satisfies ReadonlyArray<AcpRuntimePolicy>) {
      for (const kind of ['read', 'search', 'think'] as const) {
        assert.equal(acpPermissionDisposition(runtimePolicy, permissionRequest(kind)), 'allow');
      }
      for (const kind of ['edit', 'delete', 'move', 'execute', 'fetch', 'other'] as const) {
        assert.equal(acpPermissionDisposition(runtimePolicy, permissionRequest(kind)), 'ask');
      }
    }
  });

  it('denies mutations through workspace symlinks that escape the writable roots', () => {
    const workspace = tempDirectory('corral-acp-permission-workspace-');
    const outside = tempDirectory('corral-acp-permission-outside-');
    const outsideFile = NodePath.join(outside, 'existing.ts');
    writeFileSync(outsideFile, 'outside');
    symlinkSync(outsideFile, NodePath.join(workspace, 'linked-file.ts'));
    symlinkSync(outside, NodePath.join(workspace, 'linked-directory'));

    const realPolicy: AcpRuntimePolicy = {
      runtimeMode: 'full-access',
      cwd: workspace,
      approvalPolicy: 'never',
      sandboxPolicy: {
        type: 'workspaceWrite',
        writableRoots: [],
        networkAccess: false,
      },
    };

    assert.equal(
      acpPermissionDisposition(realPolicy, permissionRequest('edit', [{ path: 'linked-file.ts' }])),
      'deny',
    );
    assert.equal(
      acpPermissionDisposition(
        realPolicy,
        permissionRequest('edit', [{ path: 'linked-directory/new-file.ts' }]),
      ),
      'deny',
      'a missing leaf below an escaping directory symlink must not be auto-approved',
    );
    assert.equal(
      acpPermissionDisposition(
        realPolicy,
        permissionRequest('edit', [{ path: 'linked-directory/../escaped-file.ts' }]),
      ),
      'deny',
      'physical symlink traversal must be resolved before parent segments',
    );
  });

  it('allows existing and new files beneath canonical writable roots', () => {
    const workspace = tempDirectory('corral-acp-permission-workspace-');
    const workspaceLinkParent = tempDirectory('corral-acp-permission-link-parent-');
    const workspaceLink = NodePath.join(workspaceLinkParent, 'workspace-link');
    mkdirSync(NodePath.join(workspace, 'src'), { recursive: true });
    writeFileSync(NodePath.join(workspace, 'src', 'existing.ts'), 'existing');
    symlinkSync(workspace, workspaceLink);

    const realPolicy: AcpRuntimePolicy = {
      runtimeMode: 'full-access',
      cwd: workspaceLink,
      approvalPolicy: 'never',
      sandboxPolicy: {
        type: 'workspaceWrite',
        writableRoots: [],
        networkAccess: false,
      },
    };

    assert.equal(
      acpPermissionDisposition(
        realPolicy,
        permissionRequest('edit', [{ path: 'src/existing.ts' }]),
      ),
      'allow',
    );
    assert.equal(
      acpPermissionDisposition(
        realPolicy,
        permissionRequest('edit', [{ path: 'src/generated/new-file.ts' }]),
      ),
      'allow',
      'non-existent descendants of a real in-root ancestor remain writable',
    );
  });
});

describe('acpMcpToolApprovalElicitationDisposition', () => {
  it('applies runtime policy only to explicitly tagged MCP approval elicitations', () => {
    const fullAccess: AcpRuntimePolicy = {
      runtimeMode: 'full-access',
      cwd: process.cwd(),
    };
    const approvalRequired: AcpRuntimePolicy = {
      runtimeMode: 'approval-required',
      cwd: process.cwd(),
    };
    const tagged = {
      sessionId: 'session-1',
      message: 'Approve this request?',
      mode: 'form',
      requestedSchema: { type: 'object', properties: {} },
      _meta: { codex_approval_kind: 'mcp_tool_call' },
    };

    assert.equal(acpMcpToolApprovalElicitationDisposition(fullAccess, tagged), 'allow');
    assert.equal(acpMcpToolApprovalElicitationDisposition(approvalRequired, tagged), 'ask');
    assert.equal(
      acpMcpToolApprovalElicitationDisposition(
        { ...fullAccess, approvalPolicy: 'on-request' },
        tagged,
      ),
      'ask',
    );
    assert.equal(
      acpMcpToolApprovalElicitationDisposition(
        {
          runtimeMode: 'auto-accept-edits',
          cwd: process.cwd(),
          approvalPolicy: 'never',
          sandboxPolicy: {
            type: 'workspaceWrite',
            writableRoots: [],
            networkAccess: false,
          },
        },
        tagged,
      ),
      'allow',
    );
    const { _meta: _tag, ...untagged } = tagged;
    assert.equal(
      acpMcpToolApprovalElicitationDisposition(
        fullAccess,
        untagged,
        'mcp_tool_call_approval_exec-123',
      ),
      'allow',
    );
    assert.isUndefined(
      acpMcpToolApprovalElicitationDisposition(fullAccess, {
        ...tagged,
        _meta: { codex_approval_kind: 'ordinary_form' },
      }),
    );
    assert.isUndefined(
      acpMcpToolApprovalElicitationDisposition(fullAccess, {
        sessionId: 'session-1',
        message: 'Authenticate',
        mode: 'url',
        elicitationId: 'elicitation-1',
        url: 'https://example.com/login',
        _meta: { codex_approval_kind: 'mcp_tool_call' },
      }),
    );
  });
});

describe('client terminal disposition', () => {
  const cwd = NodePath.resolve(process.cwd(), 'acp-client-policy-workspace');

  it('asks in approval-required and auto-accept-edits, allows in auto and full access', () => {
    assert.equal(acpClientExecuteDisposition({ runtimeMode: 'approval-required', cwd }), 'ask');
    assert.equal(acpClientExecuteDisposition({ runtimeMode: 'auto-accept-edits', cwd }), 'ask');
    assert.equal(acpClientExecuteDisposition({ runtimeMode: 'auto', cwd }), 'allow');
    assert.equal(acpClientExecuteDisposition({ runtimeMode: 'full-access', cwd }), 'allow');
  });

  it('denies terminals under explicit read-only and workspace-write sandboxes', () => {
    for (const sandboxPolicy of [
      { type: 'readOnly' },
      { type: 'workspaceWrite', writableRoots: [], networkAccess: false },
    ]) {
      assert.equal(
        acpClientExecuteDisposition({
          runtimeMode: 'full-access',
          cwd,
          approvalPolicy: 'never',
          sandboxPolicy,
        }),
        'deny',
      );
    }
  });
});

describe('makeAcpClientPolicyGrants', () => {
  it('grants terminals only from execute approvals, never from any other approved kind', () => {
    const grants = makeAcpClientPolicyGrants();
    for (const toolKind of ['read', 'edit', 'switch_mode', 'other', 'unknown', 'browse']) {
      grants.recordApproval({ toolKind, scope: 'session', turnKey: 'turn-1' });
    }
    assert.isFalse(grants.allowsExecute('turn-1'));
    grants.recordApproval({ toolKind: 'execute', scope: 'turn', turnKey: 'turn-1' });
    assert.isTrue(grants.allowsExecute('turn-1'));
    assert.isFalse(grants.allowsExecute('turn-2'));
    assert.isFalse(grants.allowsExecute(null));
  });

  it('keeps accept-for-session command grants across turns', () => {
    const grants = makeAcpClientPolicyGrants();
    grants.recordApproval({ toolKind: 'execute', scope: 'session', turnKey: 'turn-1' });
    assert.isTrue(grants.allowsExecute('turn-9'));
    assert.isTrue(grants.allowsExecute(null));
  });
});

describe('acpPermissionPolicy', () => {
  const cwd = NodePath.resolve(process.cwd(), 'acp-permission-workspace');
  const outside = NodePath.resolve(process.cwd(), 'outside-acp-permission-workspace', 'file.ts');
  const requests = [
    { kind: 'read' },
    { kind: 'search' },
    { kind: 'think' },
    { kind: 'read', locations: [{ path: outside }] },
    { kind: 'edit', locations: [{ path: 'src/a.ts' }] },
    { kind: 'delete', locations: [{ path: 'src/a.ts' }] },
    { kind: 'move', locations: [{ path: 'src/a.ts' }, { path: 'src/b.ts' }] },
    { kind: 'edit', rawInput: { file_path: 'src/a.ts' } },
    { kind: 'edit', locations: [{ path: outside }] },
    { kind: 'edit', locations: [{ path: '../up.ts' }] },
    { kind: 'edit' },
    { kind: 'edit', locations: [{ path: '~/notes.txt' }] },
    { kind: 'delete', locations: { path: 'src/a.ts' } },
    { kind: 'move', locations: [{ path: 'src/a.ts' }, { path: outside }] },
    { kind: 'execute', rawInput: { command: 'pnpm test' } },
    { kind: 'execute' },
    { kind: 'fetch' },
    { kind: 'switch_mode' },
    { kind: 'other' },
    {},
  ];
  const harborMode = {
    ask: 'approval-required',
    accept_edits: 'auto-accept-edits',
    accept_checks: 'auto-accept-edits',
    auto: 'full-access',
    legacy: 'full-access',
  } as const;

  it('asks as often as Harbor does for twenty mixed requests in every mode', () => {
    const asks = (mode: keyof typeof harborMode) =>
      requests.filter((toolCall) => acpPermissionPolicy(cwd, toolCall)(mode) === 'ask').length;
    for (const mode of ['ask', 'accept_edits', 'accept_checks', 'auto', 'legacy'] as const) {
      const harbor = requests.filter(
        (toolCall) =>
          acpPermissionDisposition({ runtimeMode: harborMode[mode], cwd }, { toolCall }) !==
          'allow',
      ).length;
      assert.equal(asks(mode), harbor, mode);
    }
    assert.equal(asks('ask'), 16);
    assert.equal(asks('accept_edits'), 12);
    assert.equal(asks('accept_checks'), 12);
    assert.equal(asks('auto'), 0);
    assert.equal(asks('legacy'), 0);
  });

  it('never waits on read, search or think', () => {
    for (const mode of ['ask', 'accept_edits', 'accept_checks', 'auto', 'legacy'] as const) {
      for (const toolCall of requests.slice(0, 4)) {
        assert.equal(acpPermissionPolicy(cwd, toolCall)(mode), 'allow');
      }
    }
  });

  it('accepts an edit inside the folder and asks for an escaping symlink or an unknown path', () => {
    const workspace = tempDirectory('corral-acp-policy-workspace-');
    const elsewhere = tempDirectory('corral-acp-policy-outside-');
    symlinkSync(elsewhere, NodePath.join(workspace, 'linked'));
    const edit = (toolCall: Record<string, unknown>) =>
      acpPermissionPolicy(workspace, { kind: 'edit', ...toolCall })('accept_edits');
    assert.equal(edit({ locations: [{ path: 'src/new.ts' }] }), 'allow');
    assert.equal(edit({ locations: [{ path: 'linked/new.ts' }] }), 'ask');
    assert.equal(edit({}), 'ask');
    assert.equal(edit({ locations: [{ path: '' }] }), 'ask');
  });
});
