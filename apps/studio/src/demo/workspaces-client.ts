import { ApiError, type WorkspacesApi } from '@corral/client';
import type { Clock, NeedsYouItem, RunEvent } from '@corral/contracts';
import {
  type CorralRepository,
  isAsideRun,
  type RuntimeTransport,
  requestWaits,
} from '@corral/core';
import type { DemoWorkspaceCall } from '../runtime.ts';
import { demoBrief } from './brief.ts';
import { demoConversationSignals } from './conversation-signals.ts';
import { loginBug, loginFix } from './examples.ts';

// The browser demo's side of the work folder: the same calls Studio makes to
// the local server, answered by the demo worker's in-memory folder (demo/workspace.ts).

/** What Studio uses of the server's workspaces API; the demo offers the same. */
export type WorkspacesClient = Pick<WorkspacesApi, keyof WorkspacesApi>;

export function createDemoWorkspaces(
  call: DemoWorkspaceCall,
  repository: CorralRepository,
  transport: RuntimeTransport,
  clock: Pick<Clock, 'nowIso'>,
  activeCollaboration?: (id: string) => 'running' | 'cancelling' | undefined,
) {
  const as = <T>(promise: Promise<unknown>) => promise as Promise<T>;
  const projectOf = async (sessionId: string) => {
    const session = await repository.getSession(sessionId);
    if (!session) throw new Error('no such session');
    return session.projectId;
  };
  const noLsp = async (): Promise<never> => {
    throw new Error('Language server changes require the local backend.');
  };
  const noCheckpoints = async (): Promise<never> => {
    throw new Error('File checkpoints require the local server.');
  };
  const noDocuments = async (): Promise<never> => {
    throw new Error('File editing requires the local server.');
  };
  const noGit = async (): Promise<never> => {
    throw new ApiError(501, 'COMMAND_NOT_SUPPORTED', 'Git inspection requires the local server.', {
      reason: 'server_required',
    });
  };
  const noTasks = async (): Promise<never> => {
    throw new Error('Development tasks require the local server.');
  };
  const { sessionReads, ...signals } = demoConversationSignals(
    repository,
    transport,
    clock,
    activeCollaboration,
  );
  const waitOf = async (runId: string): Promise<Pick<NeedsYouItem, 'waits' | 'since' | 'call'>> => {
    const { projection, seq } = await transport.getSnapshot(runId);
    let stop: (() => void) | undefined;
    const events = await new Promise<RunEvent[]>((resolve, reject) => {
      const read: RunEvent[] = [];
      stop = transport.subscribe(runId, 0, {
        onEvent(event) {
          if (event.runSeq > seq) return;
          read.push(event);
          if (event.runSeq === seq) resolve(read);
        },
        onError: reject,
      });
    }).finally(() => stop?.());
    if (projection.status !== 'paused') return requestWaits(events, projection) ?? {};
    const since = events.findLast(
      (event) => event.type === 'run.state_changed' && event.payload.to === 'paused',
    )?.recordedAt;
    return since ? { since } : {};
  };
  /** Stopped work in this browser's sessions, by the server's rules; the demo writes nothing uncertain. */
  const needsYou = async (projectId?: string) => {
    const projects = (await repository.listProjects()).filter(
      (p) => !p.archivedAt && (projectId === undefined || p.projectId === projectId),
    );
    const sessions = (await Promise.all(projects.map((p) => repository.listSessions(p.projectId))))
      .flat()
      .filter((s) => !s.archivedAt);
    const listed = new Map(sessions.map((s) => [s.sessionId, s]));
    const items: NeedsYouItem[] = [];
    for (const run of await transport.listRuns()) {
      const s = run.sessionId ? listed.get(run.sessionId) : undefined;
      if (s && (run.status === 'awaiting_user' || run.status === 'paused') && !isAsideRun(run))
        items.push({
          projectId: s.projectId,
          kind: 'decision',
          sessionId: s.sessionId,
          sessionTitle: s.title,
          runId: run.runId,
          detail: run.status === 'paused' ? 'paused' : null,
          ...(await waitOf(run.runId)),
        });
    }
    return items;
  };
  const workspaces: WorkspacesClient = {
    ...signals,
    worktreeCandidates: async () => [],
    registerInteractiveCanvas: noTasks,
    releaseInteractiveCanvas: async () => undefined,
    proofBrief: async (sessionId, locale = 'en', options) => {
      const runId = options?.runId;
      const run = runId
        ? await workspaces.runResultBundle?.(sessionId, runId, { scope: 'run' })
        : null;
      const changes =
        run?.changes.kind === 'snapshot' && run.sessionId === sessionId && run.runId === runId
          ? run.changes
          : !runId
            ? await workspaces.changes(sessionId, { kind: 'session' })
            : null;
      if (!changes?.from || !changes.to)
        throw new ApiError(404, 'TARGET_NOT_FOUND', 'No recorded demo comparison.');
      const { from, to, files } = changes;
      const source = files.some((file) => file.path === loginFix.path)
        ? await workspaces.fileVersions(sessionId, from, to, loginFix.path)
        : null;
      const fix =
        source?.before.kind === 'text' &&
        source.before.text === loginBug &&
        source.after.kind === 'text' &&
        source.after.text === loginFix.text;
      const reports = await workspaces.verifications(sessionId);
      return demoBrief({
        locale,
        sessionId,
        baseTree: from,
        headTree: to,
        files,
        reports: run
          ? reports.filter((row) =>
              run.checks.some((check) => check.verificationId === row.verificationId),
            )
          : reports,
        login: fix ? 'fix' : undefined,
        run: run ? { runId: run.runId, status: run.status, matches: true } : undefined,
      });
    },
    generateReviewGuide: noGit,
    reviewGuideFile: noGit,
    proofCaptureOptions: noGit,
    captureProofBriefOnce: noGit,
    forgetProofSignIn: noGit,
    captureProofBrief: async () => ({
      kind: 'visual_compare',
      pairs: [],
      provenance: { kind: 'unavailable', reason: 'scenario_not_configured' },
    }),
    proofCaptureImageUrl: () => '',
    commands: async () => [],
    tasks: async () => ({ candidates: { packageManager: null, scripts: [] }, tasks: [] }),
    deployments: async () => ({ profiles: [], deployments: [] }),
    inspectDeployment: noTasks,
    startDeployment: noTasks,
    deployment: noTasks,
    checkDeployment: noTasks,
    stopDeployment: noTasks,
    startTask: noTasks,
    taskOutput: noTasks,
    stopTask: noTasks,
    startSetup: noTasks,
    stopSetup: noTasks,
    setup: noTasks,
    pullRequest: noGit,
    pullRequestDetail: noGit,
    pullRequestCheckLog: noGit,
    rerunPullRequestChecks: noGit,
    pullRequestTimeline: noGit,
    pullRequestDiff: noGit,
    refreshPullRequestEvidenceBlock: noGit,
    addPullRequestEvidenceBlock: noGit,
    pullRequestPassive: async () => ({ kind: 'hidden', reason: 'no_paddock' }) as const,
    pullRequestDraft: noGit,
    openPullRequest: noGit,
    checkPullRequestPush: noGit,
    openSubSession: noGit,
    compareLaunch: noGit,
    parentMerge: noGit,
    projectGitAuthor: async () => ({ source: 'none', author: null }),
    rememberProjectGitAuthor: async () => {
      throw new ApiError(501, 'COMMAND_NOT_SUPPORTED', 'COMMAND_NOT_SUPPORTED');
    },
    commandReport: noCheckpoints,
    commandOutput: noCheckpoints,
    stopCommand: noCheckpoints,
    previews: async () => [],
    previewCandidates: async () => [],
    watchPreviews: (_sessionId, { changed }) => {
      let active = true;
      queueMicrotask(() => {
        if (active) changed();
      });
      return () => {
        active = false;
      };
    },
    startPreview: async () => {
      throw new Error('File previews require the local server.');
    },
    stopPreview: async () => {},
    uploadImage: async () => {
      throw new Error('Image attachments require the local server.');
    },
    imageBlob: async () => {
      throw new Error('Image attachments require the local server.');
    },
    imageUrl: () => '',
    stepStartForkPreview: async () => ({
      eligible: false,
      error: {
        code: 'TARGET_NOT_FOUND',
        forkReason: 'files_unavailable',
        message: 'File checkpoints require the local server.',
      },
    }),
    branchPreview: async () => {
      throw new Error('Message branches require the local server.');
    },
    branchMessage: async () => {
      throw new Error('Message branches require the local server.');
    },
    messageBranches: async () => [],
    searchSessions: async () => {
      throw new Error('Private search requires the local server.');
    },
    rebuildSessionSearch: async () => {
      throw new Error('Private search requires the local server.');
    },
    runtimeCheckpoints: async () => [],
    runtimeCheckpointContext: async () => null,
    externalAgentDetail: async () => null,
    runEvidence: async () => {
      throw new Error('Run evidence requires the local server.');
    },
    resumeRuntime: async () => {
      throw new Error('Runtime recovery requires the local server.');
    },
    checkpoints: async () => ({ checkpoints: [], restores: [] }),
    captureCheckpoint: noCheckpoints,
    pinCheckpoint: noCheckpoints,
    pruneCheckpoints: noCheckpoints,
    planCheckpointRestore: noCheckpoints,
    restoreCheckpoint: noCheckpoints,
    hunks: noCheckpoints,
    planHunks: noCheckpoints,
    lspProposals: async () => [],
    lspProposal: noLsp,
    applyLspProposal: noLsp,
    dismissLspProposal: noLsp,
    listFiles: (scope, path) => as(call('listFiles', scope, path)),
    searchFiles: (scope, query, limit) => as(call('searchFiles', scope, query, limit)),
    searchContents: noDocuments,
    searchComparison: noGit,
    pinContext: noGit,
    sessionTitles: noGit,
    readFile: (scope, path) => as(call('readFile', scope, path)),
    gitStatus: noGit,
    gitDiff: noGit,
    gitChange: noGit,
    gitOperation: noGit,
    cancelGitOperation: noGit,
    gitHunks: noGit,
    gitSequence: noGit,
    gitConflict: noGit,
    changeGitHunks: noGit,
    changeGitSequence: noGit,
    gitAdvancedOperation: noGit,
    reconcileGitAdvanced: noGit,
    cancelGitAdvanced: noGit,
    readDocument: noDocuments,
    changeDocument: noDocuments,
    documentOperation: noDocuments,
    fileEditProposals: noDocuments,
    previewFileEdits: noDocuments,
    fileEditProposal: noDocuments,
    applyFileEdits: noDocuments,
    dismissFileEdits: noDocuments,
    inverseFileEdits: noDocuments,
    fileEditOperation: noDocuments,
    reconcileFileEdits: noDocuments,
    binding: (projectId) => as(call('binding', projectId)),
    checkCandidates: async (projectId) => {
      const binding = await workspaces.binding(projectId);
      if (!binding) throw new Error('this project has no folder');
      return {
        bindingId: binding.bindingId,
        checksRevision: binding.checksRevision,
        packageManager: null,
        candidates: [],
        reason: 'manifest_unavailable',
      };
    },
    bind: (projectId, path) => as(call('bind', projectId, path)),
    configure: (projectId, change) => as(call('configure', projectId, change)),
    unbind: (projectId) => as(call('unbind', projectId)),
    worktree: (sessionId) => as(call('worktree', sessionId)),
    createWorktree: async (sessionId, options) =>
      options?.source === 'working_tree'
        ? noGit()
        : as(call('createWorktree', sessionId, await projectOf(sessionId))),
    removeWorktree: (sessionId) => as(call('removeWorktree', sessionId)),
    removalPlan: (sessionId) => as(call('removalPlan', sessionId)),
    changes: (sessionId, scope) => as(call('changes', sessionId, scope)),
    fileVersions: (sessionId, from, to, path) =>
      as(call('fileVersions', sessionId, from, to, path)),
    folderChanges: (projectId) => as(call('folderChanges', projectId)),
    folderFileVersions: (projectId, path) => as(call('folderFileVersions', projectId, path)),
    markReviewed: (sessionId) => as(call('markReviewed', sessionId)),
    verifications: (sessionId) => as(call('verifications', sessionId)),
    snapshotVerifications: async () => ({ target: null, records: [] }),
    startSnapshotVerification: async () => {
      throw new Error('Snapshot verification requires the local server.');
    },
    preparationOutput: async () => ({ available: false }),
    verify: () => as(call('verify')),
    cancelVerification: () => as(call('verify')),
    fileOperations: (sessionId, filter) => as(call('fileOperations', sessionId, filter)),
    runSnapshots: (sessionId) => as(call('runSnapshots', sessionId)),
    comments: (sessionId) => as(call('listComments', sessionId)),
    addComment: (sessionId, comment) => as(call('addComment', sessionId, comment)),
    setCommentState: (sessionId, commentId, state) =>
      as(call('setCommentState', sessionId, commentId, state)),
    feedbackText: (sessionId, commentIds) => as(call('feedbackText', sessionId, commentIds)),
    recordFeedback: (sessionId, batch) => as(call('recordFeedback', sessionId, batch)),
    decisions: (sessionId) => as(call('decisions', sessionId)),
    decide: (sessionId, decision) => as(call('decide', sessionId, decision)),
    integrationPlan: (sessionId, decisionId) => as(call('integrationPlan', sessionId, decisionId)),
    integrate: (sessionId, decisionId) => as(call('integrate', sessionId, decisionId)),
    integrations: (sessionId) => as(call('integrations', sessionId)),
    revert: (sessionId, integrationId) => as(call('revert', sessionId, integrationId)),
    runResultBundle: (sessionId, runId) => as(call('runResultBundle', sessionId, runId)),
    wholeCopyPlan: (sessionId, runId) => as(call('wholeCopyPlan', sessionId, runId)),
    applyWholeCopy: (sessionId, command) => as(call('applyWholeCopy', sessionId, command)),
    runIntegration: (sessionId, operationId) => as(call('runIntegration', sessionId, operationId)),
    runIntegrationRevert: (sessionId, operationId) =>
      as(call('runIntegrationRevert', sessionId, operationId)),
    revertRunIntegration: (sessionId, operationId) =>
      as(call('revertRunIntegration', sessionId, operationId)),
    inbox: (projectId) => needsYou(projectId),
    allInbox: () => needsYou(),
    /** The demo has no server workspace; Studio does not read evidence there. */
    sessionEvidence: async () => [],
  };
  return { workspaces, sessionReads };
}
