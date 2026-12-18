import {
  ApiError,
  type ChangeScopeQuery,
  type ChangeSetView,
  type CopyRemovalPlan,
  type FileBrowseScope,
  type FileChangeView,
  type FileOperationView,
  type FileSideView,
  type IntegrationPlanFile,
  type IntegrationResultView,
  type ReviewCommentView,
  type ReviewDecisionView,
  type VerificationResultView,
  type WorkspaceBindingView,
  type WorktreeView,
} from '@corral/client';
import {
  type ChangeOrigin,
  type CheckExecution,
  type CheckPlan,
  type FileImage,
  OBSERVATION_KEYS,
  type RunIntegrationReceipt,
  type RunIntegrationRevert,
  type RunResultBundle,
  type SessionResultReview,
  TERMINAL_RUN_STATUSES,
  type VerificationReport,
  type WholeCopyApply,
  type WholeCopyPlan,
  type WholeCopyPlanFile,
  type WorkCheck,
  type WorkspaceTarget,
} from '@corral/contracts';
import {
  canonicalJson,
  exportRunArchive,
  type FileTools,
  type RegisteredDispatch,
  type RunStore,
  rankFuzzy,
  runChecks,
  runVerdict,
  sha256Hex,
  type ToolCancellation,
  ToolRefusal,
  usageTotals,
} from '@corral/core';
import { diffLines } from '@corral/react/diff';

// The browser demo's work folder: the same flow as the local server's
// on files kept in memory, so the demo shows multi-file changes, review,
// decisions, applying and reverting without a server. A page reload starts it again, as it
// does demo runs. The example login check reads this in-memory copy without launching a process.

type Files = Map<string, string>;

/** Paths as the server's broker accepts them: relative, inside, without reserved folders. */
function safeRelative(input: string): string {
  if (!input || input.includes('\0') || input.includes('\\') || input.startsWith('/'))
    throw new ToolRefusal('SCHEMA_INVALID', 'use a relative path with / separators');
  const parts = input.split('/').filter((p) => p !== '' && p !== '.');
  if (parts.length === 0) throw new ToolRefusal('SCHEMA_INVALID', 'the path names no file');
  if (parts.some((p) => p === '..'))
    throw new ToolRefusal('CAPABILITY_DENIED', 'paths may not leave the working copy');
  if (parts.some((p) => ['.git', '.corral', '.corral-state'].includes(p.toLowerCase())))
    throw new ToolRefusal('CAPABILITY_DENIED', 'that folder is not part of the working copy');
  return parts.join('/');
}

/** A folder to list, as the server's broker takes it: one that names the root is the root. */
function safeFolder(input: string): string {
  if (!input.startsWith('/') && input.split('/').every((p) => p === '' || p === '.')) return '';
  return safeRelative(input);
}

/** A stable 40-hex id for content (not cryptographic: the demo has nothing to protect). */
function contentId(text: string): string {
  let out = '';
  for (let seed = 0; seed < 5; seed++) {
    let h = 0x811c9dc5 ^ seed;
    for (let i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    out += (h >>> 0).toString(16).padStart(8, '0');
  }
  return out;
}

const hash64 = (text: string) => (contentId(text) + contentId(`\u0001${text}`)).slice(0, 64);

const image = (text: string | undefined): FileImage =>
  text === undefined
    ? { kind: 'absent', hash: null, mode: null }
    : { kind: 'file', hash: contentId(text), mode: '100644' };

const sameImage = (a: FileImage, b: FileImage) => a.kind === b.kind && a.hash === b.hash;

const refusal = (status: number, code: ApiError['code'], reason?: string) =>
  new ApiError(status, code, code, reason ? { reason } : {});

const treeId = (files: Files) =>
  contentId(
    [...files.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([path, text]) => `${path}\0${contentId(text)}`)
      .join('\n'),
  );

export const loginFix = {
  path: 'src/logout.ts',
  text: 'export const logout = () => ({ session: null });\n',
};
const EXAMPLE_FOLDER: [string, string][] = [
  ['README.md', '# Release notes\n\nNotes for each version live in `notes/`.\n'],
  ['notes/1.3.md', '# 1.3\n\n- Faster start\n- Fixed the export dialog\n'],
  ['src/version.ts', "export const VERSION = '1.3.0';\n"],
];

interface Binding {
  bindingId: string;
  projectId: string;
  head: Files;
  folder: Files;
}

interface Copy {
  bindingId: string;
  copyGeneration: number;
  files: Files;
  baseTree: string;
  reviewedTree: string | null;
  reviewedAt: string | null;
  createdAt: string;
}

export class DemoWorkspace implements FileTools {
  korean = false;
  private readonly reports = new Map<string, VerificationResultView>();
  private readonly store: RunStore;
  private readonly bindings = new Map<string, Binding>();
  private readonly copies = new Map<string, Copy>();
  private readonly copyGenerations = new Map<string, number>();
  private readonly trees = new Map<string, Files>();
  private readonly runTrees = new Map<
    string,
    { sessionId: string; target: WorkspaceTarget | null; start?: string; end?: string }
  >();
  private readonly callTrees = new Map<string, { from: string; to: string; paths: Set<string> }>();
  private readonly reads = new Map<string, Map<string, string>>();
  private readonly ops: (FileOperationView & { sessionId: string })[] = [];
  private readonly comments: (ReviewCommentView & { sessionId: string })[] = [];
  private readonly decisionsList: (Omit<ReviewDecisionView, 'stale'> & { sessionId: string })[] =
    [];
  private readonly integrationsList: (IntegrationResultView & {
    sessionId: string;
    from: string;
    to: string;
  })[] = [];
  private readonly runIntegrationsList: (RunIntegrationReceipt & {
    sessionId: string;
    runId: string | null;
    request: string;
    preimages: Record<string, string | null>;
    revert: RunIntegrationRevert | null;
  })[] = [];
  private next = 0;

  constructor(store: RunStore) {
    this.store = store;
  }

  private id(prefix: string) {
    this.next += 1;
    return `${prefix}_demo${String(this.next).padStart(4, '0')}`;
  }

  private keep(files: Files): string {
    const id = treeId(files);
    if (!this.trees.has(id)) this.trees.set(id, new Map(files));
    return id;
  }

  // ── folder ──────────────────────────────────────────────────────────────────

  binding(projectId: string): WorkspaceBindingView | null {
    const b = this.bindings.get(projectId);
    if (!b) return null;
    const changed = [...new Set([...b.head.keys(), ...b.folder.keys()])].filter(
      (p) => b.head.get(p) !== b.folder.get(p),
    ).length;
    return {
      bindingId: b.bindingId,
      projectId,
      path: 'demo://example-repo',
      isGit: true,
      verifyCommands: [],
      setupCommand: null,
      setupRevision: 0,
      lastSetupMs: null,
      status: { branch: 'main', head: treeId(b.head).slice(0, 7), changed },
      missing: false,
    };
  }

  /** Any path links the same example folder: the demo has no disk to read. */
  bind(projectId: string, _path: string): WorkspaceBindingView {
    if (!this.bindings.has(projectId))
      this.bindings.set(projectId, {
        bindingId: this.id('binding'),
        projectId,
        head: new Map(EXAMPLE_FOLDER),
        folder: new Map(EXAMPLE_FOLDER),
      });
    return this.binding(projectId) as WorkspaceBindingView;
  }

  configure(projectId: string, change: { verifyCommands?: unknown[] }) {
    const b = this.bindings.get(projectId);
    if (!b) throw new Error('this project has no folder');
    if (change.verifyCommands?.length)
      throw new Error('checks run commands on a computer; they need the local server');
    return this.binding(projectId);
  }

  unbind(projectId: string) {
    this.bindings.delete(projectId);
    return null;
  }

  // ── working copies ──────────────────────────────────────────────────────────

  worktree(sessionId: string): WorktreeView | null {
    const c = this.copies.get(sessionId);
    return c
      ? {
          sessionId,
          bindingId: c.bindingId,
          copyGeneration: c.copyGeneration,
          baseCommit: c.baseTree,
          createdAt: c.createdAt,
          removedAt: null,
          setup: null,
          reviewed: c.reviewedTree !== null,
          missing: false,
        }
      : null;
  }

  createWorktree(sessionId: string, projectId: string): WorktreeView {
    const b = this.bindings.get(projectId);
    if (!b) throw new Error('link a folder to the project first');
    if (this.copies.has(sessionId)) throw new Error('this session already has a working copy');
    const files = new Map(b.head);
    const copyGeneration = (this.copyGenerations.get(sessionId) ?? 0) + 1;
    this.copyGenerations.set(sessionId, copyGeneration);
    this.copies.set(sessionId, {
      bindingId: b.bindingId,
      copyGeneration,
      files,
      baseTree: this.keep(files),
      reviewedTree: null,
      reviewedAt: null,
      createdAt: new Date().toISOString(),
    });
    return this.worktree(sessionId) as WorktreeView;
  }

  removeWorktree(sessionId: string) {
    this.copies.delete(sessionId);
    return null;
  }

  /** The demo keeps its copy in memory: no Git state, owners or runs of its own to report. */
  removalPlan(sessionId: string): CopyRemovalPlan {
    const c = this.copy(sessionId);
    return {
      sessionId,
      bindingId: c.bindingId,
      copyGeneration: 1,
      missing: false,
      git: null,
      owners: [],
      draftComments: this.listComments(sessionId).filter((comment) => comment.state === 'draft')
        .length,
      uncertainWrites: 0,
      openRuns: [],
    };
  }

  private copy(sessionId: string): Copy {
    const c = this.copies.get(sessionId);
    if (!c) throw new Error('this session has no working copy');
    return c;
  }

  private projectOfCopy(c: Copy): Binding | null {
    return [...this.bindings.values()].find((b) => b.bindingId === c.bindingId) ?? null;
  }

  // ── run snapshots (the server does this around POST /runs) ──────────────────

  recordRunTarget(runId: string, sessionId: string) {
    const start = this.runStarting(sessionId);
    if (start) this.runStarted(runId, sessionId, start);
  }
  captureRunEnd(runId: string) {
    const entry = this.runTrees.get(runId);
    if (entry) return Promise.resolve(this.runStarting(entry.sessionId));
  }
  recordRunEnd(runId: string, tree: string | null) {
    const entry = this.runTrees.get(runId);
    if (entry && tree) entry.end = tree;
  }
  worktreeScope(sessionId: string) {
    const copy = this.copies.get(sessionId);
    return copy ? sessionId + ':' + copy.copyGeneration : null;
  }
  ownedWorktree(runId: string) {
    const entry = this.runTrees.get(runId);
    return entry ? this.worktreeScope(entry.sessionId) : null;
  }
  runStarting(sessionId: string | undefined): string | null {
    if (!sessionId) return null;
    const c = this.copies.get(sessionId);
    return c ? this.keep(c.files) : null;
  }

  runStarted(runId: string, sessionId: string, startTree: string) {
    this.runTrees.set(runId, { sessionId, target: this.copyTarget(sessionId), start: startTree });
  }

  private copyTarget(sessionId: string): WorkspaceTarget | null {
    const c = this.copies.get(sessionId);
    const b = c && this.projectOfCopy(c);
    return c && b
      ? {
          hostId: 'demo',
          projectId: b.projectId,
          bindingId: c.bindingId,
          sessionId,
          copyGeneration: c.copyGeneration,
        }
      : null;
  }

  runEnded(runId: string) {
    const entry = this.runTrees.get(runId);
    if (!entry || entry.end) return;
    const c = this.copies.get(entry.sessionId);
    if (c) entry.end = this.keep(c.files);
  }

  exportRunArchive(runId: string) {
    return exportRunArchive(this.store, runId);
  }
  runSnapshots(sessionId: string) {
    return [...this.runTrees.entries()]
      .filter(([, v]) => v.sessionId === sessionId)
      .flatMap(([runId, v]) => [
        ...(v.start ? [{ runId, phase: 'start' as const, tree: v.start }] : []),
        ...(v.end ? [{ runId, phase: 'end' as const, tree: v.end }] : []),
      ]);
  }

  // ── comparing ───────────────────────────────────────────────────────────────

  private compare(from: string, to: string, managed: Set<string>): FileChangeView[] {
    const a = this.trees.get(from) ?? new Map<string, string>();
    const b = this.trees.get(to) ?? new Map<string, string>();
    const paths = [...new Set([...a.keys(), ...b.keys()])].sort();
    return paths.flatMap((path) => {
      const before = a.get(path);
      const after = b.get(path);
      if (before === after) return [];
      const lines = diffLines(before ?? '', after ?? '');
      return [
        {
          path,
          status: before === undefined ? 'added' : after === undefined ? 'deleted' : 'modified',
          additions: lines.filter((l) => l.kind === 'added').length,
          deletions: lines.filter((l) => l.kind === 'removed').length,
          binary: false,
          provenance: managed.has(path) ? 'managed_agent' : 'external_observed',
          beforeBlob: before === undefined ? null : contentId(before),
          afterBlob: after === undefined ? null : contentId(after),
        } satisfies FileChangeView,
      ];
    });
  }

  private managed(sessionId: string, runId: string | null) {
    return new Set(
      this.ops
        .filter(
          (o) =>
            o.sessionId === sessionId &&
            o.state === 'applied' &&
            (runId === null || o.run_id === runId),
        )
        .flatMap((o) => (o.to_path ? [o.path, o.to_path] : [o.path])),
    );
  }

  changes(sessionId: string, scope: ChangeScopeQuery): ChangeSetView {
    const c = this.copy(sessionId);
    if (scope.kind === 'call') {
      const pair = this.callTrees.get(JSON.stringify([sessionId, scope.runId, scope.toolCallId]));
      if (!pair) return { from: null, to: null, unavailable: null, files: [] };
      const files = this.compare(pair.from, pair.to, pair.paths).filter((file) =>
        pair.paths.has(file.path),
      );
      return {
        from: pair.from,
        to: pair.to,
        unavailable: null,
        callEvidence: { kind: 'file_operation', paths: files.map((file) => file.path) },
        files,
      };
    }
    const now = this.keep(c.files);
    const managed = this.managed(sessionId, scope.kind === 'run' ? scope.runId : null);
    if (scope.kind === 'run') {
      const run = this.runTrees.get(scope.runId);
      if (!run?.start)
        return { from: null, to: null, unavailable: 'no baseline was recorded', files: [] };
      const to = run.end ?? now;
      return {
        from: run.start,
        to,
        unavailable: null,
        files: this.compare(run.start, to, managed),
      };
    }
    const from = scope.kind === 'review' ? (c.reviewedTree ?? c.baseTree) : c.baseTree;
    return { from, to: now, unavailable: null, files: this.compare(from, now, managed) };
  }

  fileVersions(_sessionId: string, from: string, to: string, path: string) {
    const side = (tree: string): FileSideView => {
      const text = this.trees.get(tree)?.get(path);
      return text === undefined ? { kind: 'absent' } : { kind: 'text', text };
    };
    return { path, before: side(from), after: side(to) };
  }

  folderChanges(projectId: string) {
    const b = this.bindings.get(projectId);
    if (!b) throw new Error('this project has no folder');
    const from = this.keep(b.head);
    const to = this.keep(b.folder);
    return {
      from,
      to: null,
      unavailable: null,
      files: this.compare(from, to, new Set()),
      staged: [],
    };
  }

  private browseFiles(scope: FileBrowseScope) {
    const files =
      scope.kind === 'project'
        ? this.bindings.get(scope.id)?.folder
        : this.copies.get(scope.id)?.files;
    if (!files) throw new Error('the linked folder is unavailable');
    return files;
  }

  listFiles(scope: FileBrowseScope, path = '') {
    const folder = path ? `${safeRelative(path)}/` : '';
    const files = [...this.browseFiles(scope)]
      .filter(([name]) => name.startsWith(folder))
      .map(([name, text]) => ({ path: name, bytes: new TextEncoder().encode(text).length }));
    return { files: files.slice(0, 500), truncated: files.length > 500 };
  }

  /** the same ranking as the local server's `@` search, over the example folder. */
  searchFiles(scope: FileBrowseScope, query: string, limit = 20) {
    const paths = [...this.browseFiles(scope).keys()];
    const folders = new Set<string>();
    for (const path of paths) {
      const parts = path.split('/');
      for (let i = 1; i < parts.length; i++) folders.add(parts.slice(0, i).join('/'));
    }
    const items = rankFuzzy(
      query,
      [
        ...[...folders].sort().map((path) => ({ path, kind: 'folder' as const })),
        ...paths.map((path) => ({ path, kind: 'file' as const })),
      ],
      (item) => (item.kind === 'folder' ? `${item.path}/` : item.path),
      Math.min(50, Math.max(1, limit)),
    );
    return { items, truncated: false };
  }

  readFile(scope: FileBrowseScope, path: string): { path: string; content: FileSideView } {
    const rel = safeRelative(path);
    const text = this.browseFiles(scope).get(rel);
    if (text === undefined) throw new Error('the file is unavailable');
    const bytes = new TextEncoder().encode(text).length;
    return {
      path: rel,
      content:
        bytes > 1024 * 1024
          ? { kind: 'too_large', bytes }
          : text.includes('\0')
            ? { kind: 'binary', bytes }
            : { kind: 'text', text },
    };
  }

  folderFileVersions(projectId: string, path: string) {
    const b = this.bindings.get(projectId);
    const side = (files: Files | undefined): FileSideView => {
      const text = files?.get(path);
      return text === undefined ? { kind: 'absent' } : { kind: 'text', text };
    };
    return { path, before: side(b?.head), after: side(b?.folder) };
  }

  markReviewed(sessionId: string) {
    const c = this.copy(sessionId);
    c.reviewedTree = this.keep(c.files);
    c.reviewedAt = new Date().toISOString();
    return null;
  }

  verifications(sessionId: string): VerificationResultView[] {
    const tree = this.runStarting(sessionId);
    return [...this.reports.values()]
      .filter((r) => r.report?.sessionId === sessionId)
      .map((r) => ({ ...r, stale: r.tree !== tree }))
      .reverse();
  }
  projectChecks(sessionId: string, checkIds: string[]) {
    const target = this.copyTarget(sessionId);
    if (!target || checkIds.some((id) => id !== 'demo-login'))
      throw new Error('Unknown demo check');
    return {
      projectId: target.projectId,
      revision: 1,
      hash: hash64('demo-login'),
      checkIds,
      lspServerIds: [],
    };
  }
  async planCheck(input: CheckExecution): Promise<CheckPlan> {
    const sessionId = this.runTrees.get(input.runId)?.sessionId;
    const tree = this.runStarting(sessionId);
    if (!tree || input.commandId !== 'demo-login')
      throw new ToolRefusal('CAPABILITY_DENIED', 'No demo login check');
    return {
      commandId: input.commandId,
      name: this.korean ? '모의 검사 · 로그아웃 후 재로그인' : 'Demo · Sign in after logout',
      argv: ['demo-login'],
      timeoutMs: 1000,
      configRevision: 1,
      fingerprint: input.selection.hash,
      tree,
    };
  }
  async runCheck(
    input: CheckExecution,
    plan: CheckPlan,
    _approved: string | null,
    cancellation: ToolCancellation,
    authorize?: RegisteredDispatch,
  ) {
    const { runId, executionId, attemptNo, effectId, commandId } = input;
    const sessionId = this.runTrees.get(runId)?.sessionId;
    if (!sessionId || this.runStarting(sessionId) !== plan.tree || cancellation.aborted)
      throw new ToolRefusal('REVISION_CONFLICT', 'Demo copy changed.');
    authorize?.();
    const passed = this.copy(sessionId).files.get(loginFix.path) === loginFix.text;
    const text = this.korean
      ? passed
        ? '모의 검사 통과. 로그아웃하면 세션이 지워지고 다시 로그인할 수 있습니다.'
        : '모의 검사 실패. 다시 로그인할 때 이전 세션이 남아 있습니다. 로그아웃 시 세션을 지워야 합니다.'
      : passed
        ? 'Simulated check passed. Logging out clears the session. You can sign in again.'
        : 'Simulated check failed. Signing in again reuses the previous session. Clear the session on logout.';
    const time = new Date().toISOString();
    const report: VerificationReport = {
      verificationId: this.id('login'),
      owner: { kind: 'execution', runId, executionId, attemptNo, effectId },
      sessionId,
      commandId,
      configRevision: plan.configRevision,
      fingerprint: plan.fingerprint,
      tree: plan.tree,
      state: 'completed',
      verdict: passed ? 'pass' : 'fail',
      exitCode: passed ? 0 : 1,
      signal: null,
      timedOut: false,
      cleanupConfirmed: true,
      targetUnchanged: true,
      durationMs: 0,
      startedAt: time,
      endedAt: time,
      output: {
        text,
        bytes: new TextEncoder().encode(text).length,
        hash: sha256Hex(text),
        truncated: false,
      },
    };
    this.reports.set(runId, {
      verificationId: report.verificationId,
      commandId,
      name: plan.name,
      argv: plan.argv,
      tree: report.tree,
      state: passed ? 'passed' : 'failed',
      exitCode: report.exitCode,
      signal: null,
      timedOut: false,
      durationMs: 0,
      output: text,
      startedAt: time,
      endedAt: time,
      stale: false,
      report,
    });
    return { ...report, stale: false };
  }
  workChecks(runId: string, tree: string | null): WorkCheck[] {
    const check = this.reports.get(runId);
    const report = check?.report;
    if (!report || report.tree !== tree || report.owner.kind !== 'execution') return [];
    const { commandId, verificationId, configRevision, fingerprint, verdict } = report;
    return [
      {
        runId,
        commandId,
        name: check.name,
        tree,
        verificationId,
        configRevision,
        fingerprint,
        executionId: report.owner.executionId,
        verdict: verdict === 'pass' || verdict === 'fail' ? verdict : 'unverified',
      },
    ];
  }

  verify(): never {
    throw new Error('checks run commands on a computer; they need the local server');
  }

  fileOperations(
    sessionId: string,
    filter?: { runId: string; toolCallId?: string },
  ): FileOperationView[] {
    return this.ops
      .filter(
        (o) =>
          o.sessionId === sessionId &&
          (!filter ||
            (o.run_id === filter.runId &&
              (!filter.toolCallId || o.tool_call_id === filter.toolCallId))),
      )
      .map(({ sessionId: _s, ...o }) => o)
      .reverse();
  }

  // ── the file broker ─────────────────────────────────────────────────────────

  available(runId: string): boolean {
    const sessionId = this.store.getRun(runId)?.sessionId;
    return Boolean(sessionId && this.copies.has(sessionId));
  }

  async execute(
    input: {
      name: 'list_files' | 'read_file' | 'write_file' | 'delete_file' | 'move_file';
      args: Record<string, unknown>;
      runId: string;
      executionId: string;
      toolCallId: string;
    },
    cancellation: ToolCancellation,
  ): Promise<Record<string, unknown>> {
    const sessionId = this.store.getRun(input.runId)?.sessionId;
    const c = sessionId ? this.copies.get(sessionId) : undefined;
    if (!sessionId || !c)
      throw new ToolRefusal('CAPABILITY_DENIED', 'this run has no working copy');
    const reads = this.reads.get(input.runId) ?? new Map<string, string>();
    this.reads.set(input.runId, reads);
    const requireRead = (rel: string) => {
      const current = contentId(c.files.get(rel) ?? '');
      const read = reads.get(rel);
      if (!read) throw new ToolRefusal('REVISION_CONFLICT', `read ${rel} before changing it`);
      if (read !== current)
        throw new ToolRefusal(
          'REVISION_CONFLICT',
          `${rel} changed since you read it; read it again`,
        );
    };
    const record = (from: string, kind: string, path: string, toPath: string | null = null) => {
      this.callTrees.set(JSON.stringify([sessionId, input.runId, input.toolCallId]), {
        from,
        to: this.keep(c.files),
        paths: new Set(toPath ? [path, toPath] : [path]),
      });
      this.ops.push({
        id: this.id('fileop'),
        sessionId,
        run_id: input.runId,
        tool_call_id: input.toolCallId,
        kind,
        path,
        to_path: toPath,
        state: 'applied',
        detail: null,
        created_at: new Date().toISOString(),
      });
    };
    if (cancellation.aborted) throw new ToolRefusal('TARGET_TERMINAL', 'the task was cancelled');
    switch (input.name) {
      case 'list_files': {
        const folder = typeof input.args.path === 'string' ? safeFolder(input.args.path) : '';
        const files = [...c.files.entries()]
          .filter(([path]) => !folder || path === folder || path.startsWith(`${folder}/`))
          .map(([path, text]) => ({ path, bytes: new TextEncoder().encode(text).length }));
        return { files, truncated: false };
      }
      case 'read_file': {
        const rel = safeRelative(String(input.args.path));
        const text = c.files.get(rel);
        if (text === undefined) throw new ToolRefusal('TARGET_NOT_FOUND', `${rel} is not a file`);
        reads.set(rel, contentId(text));
        return { path: rel, text, sha256: contentId(text) };
      }
      case 'write_file': {
        const rel = safeRelative(String(input.args.path));
        const text = String(input.args.text ?? '');
        const exists = c.files.has(rel);
        if (exists) requireRead(rel);
        const before = this.keep(c.files);
        c.files.set(rel, text);
        reads.set(rel, contentId(text));
        record(before, 'write', rel);
        return { path: rel, bytes: text.length, created: !exists };
      }
      case 'delete_file': {
        const rel = safeRelative(String(input.args.path));
        if (!c.files.has(rel)) throw new ToolRefusal('TARGET_NOT_FOUND', `${rel} is not a file`);
        requireRead(rel);
        const before = this.keep(c.files);
        c.files.delete(rel);
        reads.delete(rel);
        record(before, 'delete', rel);
        return { path: rel, deleted: true };
      }
      case 'move_file': {
        const from = safeRelative(String(input.args.from));
        const to = safeRelative(String(input.args.to));
        const text = c.files.get(from);
        if (text === undefined) throw new ToolRefusal('TARGET_NOT_FOUND', `${from} is not a file`);
        if (c.files.has(to)) throw new ToolRefusal('REVISION_CONFLICT', `${to} already exists`);
        requireRead(from);
        const before = this.keep(c.files);
        c.files.delete(from);
        c.files.set(to, text);
        reads.delete(from);
        reads.set(to, contentId(text));
        record(before, 'move', from, to);
        return { from, to, moved: true };
      }
    }
  }

  // ── review, decisions, applying ────────────────────────────────────

  listComments(sessionId: string): ReviewCommentView[] {
    return this.comments
      .filter((c) => c.sessionId === sessionId)
      .map(({ sessionId: _s, ...c }) => c);
  }

  addComment(
    sessionId: string,
    input: Omit<ReviewCommentView, 'commentId' | 'state' | 'batchId' | 'createdAt'>,
  ): ReviewCommentView {
    const comment = {
      ...input,
      path: safeRelative(input.path),
      commentId: this.id('comment'),
      state: 'draft' as const,
      batchId: null,
      createdAt: new Date().toISOString(),
    };
    this.comments.push({ ...comment, sessionId });
    return comment;
  }

  setCommentState(
    sessionId: string,
    commentId: string,
    state: ReviewCommentView['state'] | 'deleted',
  ) {
    const index = this.comments.findIndex(
      (c) => c.sessionId === sessionId && c.commentId === commentId,
    );
    const comment = this.comments[index];
    if (!comment) throw new Error('no such comment');
    if (state === 'deleted') {
      if (comment.state !== 'draft') throw new Error('only drafts can be deleted');
      this.comments.splice(index, 1);
    } else comment.state = state;
    return null;
  }

  feedbackText(sessionId: string, commentIds: string[]): string {
    const chosen = this.comments.filter(
      (c) => c.sessionId === sessionId && commentIds.includes(c.commentId) && c.state === 'draft',
    );
    if (chosen.length === 0) throw new Error('choose draft comments');
    return [
      'Review comments on the working copy. Change the files so each one is addressed:',
      ...chosen.map(
        (c, i) =>
          `${i + 1}. ${c.path} lines ${c.startLine}–${c.endLine} (${c.side === 'after' ? 'current' : 'removed'} text):\n   > ${c.quote}\n   ${c.body}`,
      ),
    ].join('\n');
  }

  recordFeedback(sessionId: string, batch: { commentIds: string[]; sent: boolean }) {
    const batchId = this.id('batch');
    if (batch.sent)
      for (const c of this.comments)
        if (
          c.sessionId === sessionId &&
          batch.commentIds.includes(c.commentId) &&
          c.state === 'draft'
        ) {
          c.state = 'submitted';
          c.batchId = batchId;
        }
    return { batchId };
  }

  decisions(sessionId: string): ReviewDecisionView[] {
    const c = this.copies.get(sessionId);
    const latest = c ? this.keep(c.files) : null;
    return this.decisionsList
      .filter((d) => d.sessionId === sessionId)
      .map(({ sessionId: _s, ...d }) => ({ ...d, stale: latest !== null && latest !== d.to }))
      .reverse();
  }

  decide(
    sessionId: string,
    input: {
      from: string;
      to: string;
      decision: ReviewDecisionView['decision'];
      note: string;
      expectedCopyGeneration?: number;
      expectedComparison?: {
        headSha: string;
        baseRefName: string;
        baseSha: string;
        mergeBase: string;
      };
    },
  ) {
    this.copy(sessionId);
    const decisionId = this.id('decision');
    this.decisionsList.push({
      from: input.from,
      to: input.to,
      decision: input.decision,
      note: input.note,
      decisionId,
      sessionId,
      createdAt: new Date().toISOString(),
    });
    return { decisionId };
  }

  private approved(sessionId: string, decisionId: string) {
    const d = this.decisionsList.find(
      (x) => x.sessionId === sessionId && x.decisionId === decisionId,
    );
    if (!d) throw new Error('no such decision');
    if (d.decision !== 'approved') throw new Error('only approved changes are applied');
    return d;
  }

  integrationPlan(sessionId: string, decisionId: string): IntegrationPlanFile[] {
    const c = this.copy(sessionId);
    const d = this.approved(sessionId, decisionId);
    const folder = this.projectOfCopy(c)?.folder ?? new Map<string, string>();
    const base = this.trees.get(c.baseTree) ?? new Map<string, string>();
    const target = this.trees.get(d.to) ?? new Map<string, string>();
    return this.compare(c.baseTree, d.to, new Set()).map((f) => {
      const action = f.status === 'deleted' ? ('delete' as const) : ('write' as const);
      const now = folder.get(f.path);
      if (now === target.get(f.path))
        return { path: f.path, action, outcome: 'skip' as const, reason: 'already like this' };
      if (now === base.get(f.path))
        return { path: f.path, action, outcome: 'apply' as const, reason: null };
      return {
        path: f.path,
        action,
        outcome: 'conflict' as const,
        reason: 'changed in the folder since the copy was made',
      };
    });
  }

  integrate(sessionId: string, decisionId: string): IntegrationResultView {
    const c = this.copy(sessionId);
    const d = this.approved(sessionId, decisionId);
    const binding = this.projectOfCopy(c);
    if (!binding) throw new Error('this project has no folder');
    const target = this.trees.get(d.to) ?? new Map<string, string>();
    const files = this.integrationPlan(sessionId, decisionId).map((f) => {
      if (f.outcome !== 'apply')
        return {
          path: f.path,
          action: f.action,
          outcome: f.outcome === 'skip' ? 'skipped' : 'conflict',
          detail: f.reason,
        };
      const text = target.get(f.path);
      if (text === undefined) binding.folder.delete(f.path);
      else binding.folder.set(f.path, text);
      return { path: f.path, action: f.action, outcome: 'applied', detail: null };
    });
    const outcomes = files.map((f) => f.outcome);
    const result: IntegrationResultView = {
      integrationId: this.id('integration'),
      decisionId,
      state: outcomes.every((o) => o === 'applied' || o === 'skipped')
        ? 'applied'
        : outcomes.includes('applied')
          ? 'partial'
          : 'conflict',
      createdAt: new Date().toISOString(),
      files,
    };
    this.integrationsList.push({ ...result, sessionId, from: c.baseTree, to: d.to });
    return result;
  }

  integrations(sessionId: string): IntegrationResultView[] {
    const decided = this.integrationsList
      .filter((i) => i.sessionId === sessionId)
      .map(({ sessionId: _s, from: _f, to: _t, ...i }) => i);
    const applied = this.runIntegrationsList
      .filter((i) => i.sessionId === sessionId)
      .map(
        (i): IntegrationResultView => ({
          integrationId: i.integrationId,
          decisionId: i.approval.decisionId,
          state: i.state,
          createdAt: i.approval.approvedAt,
          runId: i.runId,
          files: i.files.map((f) => ({
            path: f.path,
            action: f.action,
            outcome: f.outcome,
            detail: f.reason,
          })),
        }),
      );
    return [...decided, ...applied]
      .reverse()
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  revert(sessionId: string, integrationId: string): IntegrationResultView {
    const entry = this.integrationsList.find(
      (i) => i.sessionId === sessionId && i.integrationId === integrationId,
    );
    if (!entry) throw new Error('no such integration');
    const binding = this.projectOfCopy(this.copy(sessionId));
    const base = this.trees.get(entry.from) ?? new Map<string, string>();
    const target = this.trees.get(entry.to) ?? new Map<string, string>();
    for (const file of entry.files) {
      if (file.outcome !== 'applied' || !binding) continue;
      if (binding.folder.get(file.path) !== target.get(file.path)) {
        file.outcome = 'revert_conflict';
        file.detail = 'changed in the folder after it was applied';
        continue;
      }
      const before = base.get(file.path);
      if (before === undefined) binding.folder.delete(file.path);
      else binding.folder.set(file.path, before);
      file.outcome = 'reverted';
    }
    if (entry.files.some((f) => f.outcome === 'reverted'))
      entry.state = entry.files.every(
        (f) => f.outcome !== 'applied' && f.outcome !== 'revert_conflict',
      )
        ? 'reverted'
        : 'partial';
    const { sessionId: _s, from: _f, to: _t, ...view } = entry;
    return view;
  }

  private finished(sessionId: string, runId: string) {
    const run = this.store.getRun(runId);
    if (!run || run.sessionId !== sessionId) throw refusal(404, 'TARGET_NOT_FOUND');
    if (!TERMINAL_RUN_STATUSES.has(run.projection.status)) throw refusal(409, 'RUN_ALREADY_ACTIVE');
    return run;
  }

  private sessionReview(sessionId: string, runId: string): SessionResultReview | null {
    const latest = this.store
      .listRuns()
      .filter((r) => r.sessionId === sessionId && !r.aside && TERMINAL_RUN_STATUSES.has(r.status))
      .sort((a, b) => a.startedAt.localeCompare(b.startedAt))
      .at(-1);
    if (latest?.runId !== runId) return null;
    const last = this.integrationsList.filter((i) => i.sessionId === sessionId).at(-1);
    const check = this.verifications(sessionId).find((v) => !v.stale);
    return {
      check: check
        ? {
            verificationId: check.verificationId,
            name: check.name,
            tree: check.tree,
            state: check.state,
          }
        : null,
      integration:
        last && last.state !== 'uncertain'
          ? { integrationId: last.integrationId, state: last.state }
          : null,
      pullRequest: null,
    };
  }

  runResultBundle(sessionId: string, runId: string): RunResultBundle {
    const { projection } = this.finished(sessionId, runId);
    const entry = this.runTrees.get(runId);
    const usage = usageTotals(projection);
    const check = this.reports.get(runId);
    const checks: RunResultBundle['checks'] = [];
    if (check?.report) {
      const { verificationId, commandId, configRevision, fingerprint, tree, state, verdict } =
        check.report;
      checks.push({
        verificationId,
        commandId,
        configRevision,
        fingerprint,
        tree,
        state,
        verdict,
        name: check.name,
        match: 'run',
        matchesFinalTree: tree === entry?.end,
        qualifiesForRunEnd:
          tree === entry?.end &&
          check.report.cleanupConfirmed &&
          check.report.targetUnchanged === true,
      });
    }
    const changes: RunResultBundle['changes'] =
      entry?.start && entry.end
        ? {
            kind: 'snapshot',
            from: entry.start,
            to: entry.end,
            files: this.compare(entry.start, entry.end, this.managed(sessionId, runId)),
          }
        : { kind: 'unavailable', reason: entry ? 'snapshot_missing' : 'no_workspace' };
    return {
      sessionId,
      runId,
      status: projection.status as RunResultBundle['status'],
      source: entry ? 'worktree' : null,
      target: entry?.target ?? null,
      lineage: [],
      reviewComparison: null,
      ownerUnconfirmed: false,
      changes,
      verdict: runVerdict(projection, {
        checks: runChecks(checks, [], !!check),
        changedFilesCount: changes.kind === 'snapshot' ? changes.files.length : null,
        evidenceAuthority: 'simulated',
      }),
      checks,
      criteria: { versionId: null, candidateVersionId: null, rows: [], latestVerdict: null },
      captures: [],
      restorePoint: null,
      requestRestorePoints: [],
      integrations: this.runIntegrationsList
        .filter((i) => i.sessionId === sessionId && i.runId === runId)
        .map((i) => ({
          operationId: i.operationId,
          runId,
          state: i.state,
          revert: i.revert && { state: i.revert.state },
        })),
      proposals: [],
      sessionReview: this.sessionReview(sessionId, runId),
      advice: Object.values(projection.advice ?? {}).map((a) => {
        const directive = a.directiveId ? projection.directives[a.directiveId] : null;
        return {
          adviceId: a.adviceId,
          targetExecutionId: a.targetExecutionId,
          severity: a.severity,
          delivery: a.delivery,
          directiveStatus: directive?.status ?? null,
          note: a.note ?? directive?.text ?? null,
          personRead: false,
        };
      }),
      observation: Object.fromEntries(
        OBSERVATION_KEYS.map((key) => [
          key,
          {
            level: ['modelRequests', 'context', 'reasoning'].includes(key)
              ? 'unobserved'
              : 'observed',
          },
        ]),
      ) as RunResultBundle['observation'],
      retention: { tierB: 'kept', releasedAt: null },
      checkQueue: [],
      claimReport: 'not_offered',
      claims: [],
      group: null,
      usage: { requests: usage.requests, outputTokens: usage.outputTokens, unknown: usage.unknown },
    };
  }

  private origins(sessionId: string, selected?: string) {
    const runs = [...this.runTrees].filter(([, run]) => run.sessionId === sessionId);
    const at = selected ? runs.findIndex(([runId]) => runId === selected) : runs.length;
    const found = new Map<string, ChangeOrigin[]>();
    for (const [index, [runId, run]] of runs.entries()) {
      if (!run.start || !run.end) continue;
      const relation = index < at ? 'earlier' : index === at ? 'selected' : 'later';
      for (const change of this.compare(run.start, run.end, new Set()))
        found.set(change.path, [
          ...(found.get(change.path) ?? []),
          { kind: 'run', sessionId, runId, relation },
        ]);
    }
    return found;
  }

  wholeCopyPlan(sessionId: string, runId?: string): WholeCopyPlan {
    if (runId) this.finished(sessionId, runId);
    const entry = runId ? this.runTrees.get(runId) : undefined;
    if (runId && (!entry?.start || !entry.end))
      throw refusal(409, 'REVISION_CONFLICT', 'snapshot_unavailable');
    const c = this.copies.get(sessionId);
    const binding = c && this.projectOfCopy(c);
    const target = this.copyTarget(sessionId);
    if (
      !c ||
      !binding ||
      !target ||
      (entry && canonicalJson(target) !== canonicalJson(entry.target))
    )
      throw refusal(409, 'REVISION_CONFLICT', 'copy_changed');
    const copyTree = this.keep(c.files);
    const base = this.trees.get(c.baseTree) ?? new Map<string, string>();
    const origins = this.origins(sessionId, runId);
    const files = this.compare(c.baseTree, copyTree, new Set()).flatMap(
      ({ path }): WholeCopyPlanFile[] => {
        const baseline = image(base.get(path));
        const before = image(binding.folder.get(path));
        const after = image(c.files.get(path));
        const outcome = sameImage(before, after)
          ? 'skip'
          : sameImage(baseline, before)
            ? 'apply'
            : 'conflict';
        return [
          {
            path,
            action: after.kind === 'absent' ? 'delete' : 'write',
            baseline,
            before,
            after,
            outcome,
            reason: outcome === 'conflict' ? 'original_changed' : null,
            origins: origins.get(path) ?? [{ kind: 'outside_run' }],
          },
        ];
      },
    );
    const shown = {
      scope: { kind: 'whole_copy' as const, ...(runId ? { runId } : {}) },
      target,
      original: {
        hostId: 'demo',
        projectId: binding.projectId,
        bindingId: binding.bindingId,
        identity: binding.bindingId,
      },
      sourceIdentity: `${sessionId}:${c.copyGeneration}`,
      baseline: c.baseTree,
      copyTree,
      originalsHash: hash64(canonicalJson(files.map((f) => ({ path: f.path, ...f.before })))),
      files,
    };
    return { ...shown, planDigest: hash64(canonicalJson(shown)) };
  }

  private runIntegrationOf(sessionId: string, operationId: string) {
    const found = this.runIntegrationsList.find((i) => i.operationId === operationId);
    if (!found || found.sessionId !== sessionId) throw refusal(404, 'TARGET_NOT_FOUND');
    return found;
  }

  runIntegration(sessionId: string, operationId: string): RunIntegrationReceipt {
    const {
      sessionId: _s,
      runId: _r,
      request: _q,
      preimages: _p,
      revert: _v,
      ...receipt
    } = this.runIntegrationOf(sessionId, operationId);
    return receipt;
  }

  applyWholeCopy(sessionId: string, command: WholeCopyApply): RunIntegrationReceipt {
    const { runId } = command.scope;
    if (
      command.target.sessionId !== sessionId ||
      (runId && this.store.getRun(runId)?.sessionId !== sessionId)
    )
      throw refusal(404, 'TARGET_NOT_FOUND');
    const request = canonicalJson(command);
    const known = this.runIntegrationsList.find((i) => i.operationId === command.operationId);
    if (known) {
      if (known.sessionId !== sessionId) throw refusal(404, 'TARGET_NOT_FOUND');
      if (known.request !== request) throw refusal(409, 'IDEMPOTENCY_CONFLICT');
      return this.runIntegration(sessionId, command.operationId);
    }
    const plan = this.wholeCopyPlan(sessionId, runId);
    if (
      canonicalJson(command.target) !== canonicalJson(plan.target) ||
      command.copyTree !== plan.copyTree
    )
      throw refusal(409, 'REVISION_CONFLICT', 'copy_changed');
    if (command.originalsHash !== plan.originalsHash)
      throw refusal(409, 'REVISION_CONFLICT', 'original_changed');
    if (command.planDigest !== plan.planDigest)
      throw refusal(409, 'REVISION_CONFLICT', 'scope_mismatch');
    if (plan.files.every((f) => f.outcome === 'skip'))
      throw refusal(409, 'REVISION_CONFLICT', 'nothing_to_apply');
    const c = this.copy(sessionId);
    const folder = (this.projectOfCopy(c) as Binding).folder;
    const preimages: Record<string, string | null> = {};
    const files = plan.files.map((f): RunIntegrationReceipt['files'][number] => {
      if (f.outcome !== 'apply')
        return {
          path: f.path,
          action: f.action,
          outcome: f.outcome === 'skip' ? 'skipped' : 'conflict',
          reason: f.reason,
        };
      preimages[f.path] = folder.get(f.path) ?? null;
      const text = c.files.get(f.path);
      if (text === undefined) folder.delete(f.path);
      else folder.set(f.path, text);
      return { path: f.path, action: f.action, outcome: 'applied', reason: null };
    });
    const outcomes = files.map((f) => f.outcome);
    this.runIntegrationsList.push({
      operationId: command.operationId,
      integrationId: command.operationId,
      approval: { ...plan, decisionId: this.id('decision'), approvedAt: new Date().toISOString() },
      beforeCheckpointId: null,
      state: outcomes.every((o) => o === 'applied' || o === 'skipped')
        ? 'applied'
        : outcomes.includes('applied')
          ? 'partial'
          : 'conflict',
      files,
      sessionId,
      runId: runId ?? null,
      request,
      preimages,
      revert: null,
    });
    return this.runIntegration(sessionId, command.operationId);
  }

  runIntegrationRevert(sessionId: string, operationId: string): RunIntegrationRevert | null {
    return this.runIntegrationOf(sessionId, operationId).revert ?? null;
  }

  revertRunIntegration(sessionId: string, operationId: string): RunIntegrationRevert {
    const entry = this.runIntegrationOf(sessionId, operationId);
    if (entry.revert) return entry.revert;
    if (!entry.files.some((f) => f.outcome === 'applied'))
      throw refusal(409, 'REVISION_CONFLICT', 'nothing_to_revert');
    const folder = [...this.bindings.values()].find(
      (b) => b.bindingId === entry.approval.original.bindingId,
    )?.folder;
    if (!folder) throw refusal(409, 'REVISION_CONFLICT', 'copy_changed');
    const planned = new Map(entry.approval.files.map((f) => [f.path, f]));
    const files = entry.files.map((f): RunIntegrationRevert['files'][number] => {
      if (f.outcome !== 'applied') return { path: f.path, outcome: 'skipped', reason: null };
      if (!sameImage(image(folder.get(f.path)), (planned.get(f.path) as WholeCopyPlanFile).after))
        return { path: f.path, outcome: 'conflict', reason: 'original_changed' };
      const before = entry.preimages[f.path];
      if (before === null || before === undefined) folder.delete(f.path);
      else folder.set(f.path, before);
      return { path: f.path, outcome: 'reverted', reason: null };
    });
    entry.revert = {
      integrationId: entry.integrationId,
      state: files.every((f) => f.outcome === 'skipped' || f.outcome === 'reverted')
        ? 'reverted'
        : files.some((f) => f.outcome === 'reverted')
          ? 'partial'
          : 'failed',
      files,
    };
    return entry.revert;
  }
}
