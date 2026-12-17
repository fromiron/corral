import {
  type AutoCancelRequest,
  type AutoCancelResult,
  type AutoRunStart,
  HarnessApi,
  HttpSseTransport,
  hasSession,
  MeetingHandoffsApi,
  MeetingsApi,
  type MeetingsClient,
  ModelsApi,
  openSession,
  type PathEngineStatus,
  ProjectAutomationApi,
  probeServer,
  RestAgentLibrary,
  RestCorralRepository,
  RunModesApi,
  type SessionDeletionRequest,
  type SessionDeletionSummary,
  TerminalsApi,
  WorkspacesApi,
} from '@corral/client';
import type { Clock } from '@corral/contracts';
import {
  type AgentLibrary,
  type AutoStartResult,
  type CorralRepository,
  createAutoStarter,
  createKeyValueAgentLibrary,
  createKeyValueCorralRepository,
  type KeyValueStore,
  MeetingDecisionsService,
  MeetingService,
  type RunArchive,
  type RuntimeTransport,
  type StartRunResult,
} from '@corral/core';
import { AdviceSeenProvider, createRunCommandRecovery, type RunSessionStore } from '@corral/react';
import { createContext, type ReactNode, useContext } from 'react';
import { createDemoAutomation } from './demo/automation-client.ts';
import { demoExit } from './demo/navigation.ts';
import { createDemoWorkspaces, type WorkspacesClient } from './demo/workspaces-client.ts';
import { demoStartAuto } from './demoAutoContext.ts';
import type {} from './desktop.tsx';
import { createRunSessions } from './runSessions.ts';
import { createDemoRuntime } from './runtime.ts';
import { sessionFetch } from './sessionConnection.ts';
import type { ProjectAutomationClient } from './workbench/automation.ts';
import { showDefaultTitles } from './workbench/defaultTitle.ts';
import { createBrowserPromptStash, type PromptStash } from './workbench/promptStash.ts';

// App-wide services. Studio served by the local server talks to it (saved Corrals, persistent
// runs); opened any other way it runs the in-browser runtime with simulated agents.
// Run pages and team editors keep separate views; the Coordinator owns active runs.

const newCorralId = () => `corral_${crypto.randomUUID().slice(0, 8)}`;

export interface StudioServices {
  mode: 'server' | 'browser';
  serverVersion?: string;
  /**
   * The host shares the Paddock (workbench.md 공유 개발 모드), as `/health` says; a warning that a
   * request would be refused while something else works in the copy is wrong there.
   */
  sharedDevelopment?: boolean;
  leaveDemo?: () => void;
  /** The server's path search engine now; the browser demo has only the built-in one. */
  pathEngine?: () => Promise<PathEngineStatus>;
  workspaceId?: string;
  repository: CorralRepository;
  promptStash: PromptStash;
  cliImports?: Pick<
    RestCorralRepository,
    'scanCliSessions' | 'importCliSession' | 'importedHistory'
  >;
  providerHandoff?: HttpSseTransport['providerHandoff'];
  newCorralId(): string;
  agents: AgentLibrary;
  transport: RuntimeTransport;
  readHistory: (runId: string) => Promise<RunArchive>;
  armGuidePause?: (armed: boolean) => void;
  runFor: (runId: string) => RunSessionStore;
  sessionFor: (sessionId: string) => RunSessionStore;
  retainRun: (runId: string) => () => void;
  hasUnconfirmedRunCommands?: (runId: string) => boolean;
  /** The run's store while a view follows it, else null (runSessions.ts). */
  liveRun?: (runId: string) => RunSessionStore | null;
  /** Calls the listener after a run starts or stops being followed. */
  watchRuns?: (listener: () => void) => () => void;
  disposeRuns: () => void;
  editorSessions: Map<string, RunSessionStore>;
  runModes: Record<string, 'mock' | 'live'>;
  saveRunMode: (key: string, mode: 'mock' | 'live') => Promise<void>;
  /** False when Corrals do not outlive this tab (browser storage refused). */
  persistent: boolean;
  /** Server mode without a valid session: the bootstrap link must be opened again. */
  sessionMissing: boolean;
  /** The server can run real models; null in the in-browser runtime. */
  models: ModelsApi | null;
  harnesses: HarnessApi | null;
  live: boolean;
  /** A sandboxed address for HTML result previews; the browser runtime has none. */
  previewUrl?: (runId: string, artifactVersionId: string) => string;
  /** A request in an auto session: the runtime picks the template and starts it. */
  startAuto: (request: AutoRunStart, signal?: AbortSignal) => Promise<AutoStartResult>;
  /** Server cancellation also reconciles a start whose HTTP response was lost. */
  goalHistory?: HttpSseTransport['goalHistory'];
  controlGoal?: HttpSseTransport['controlGoal'];
  cancelAuto?: (request: AutoCancelRequest) => Promise<AutoCancelResult>;
  /** Work folders and file changes; the browser demo has an in-memory one. */
  workspaces: WorkspacesClient | null;
  automation?: ProjectAutomationClient;
  /** Session deletion exists on the local server. The browser demo has no delete. */
  sessionDeletion: {
    preview(sessionId: string): Promise<SessionDeletionSummary>;
    delete(sessionId: string, body: SessionDeletionRequest): Promise<void>;
  } | null;
  /** meeting rounds; the in-browser runtime runs the same service locally. */
  meetings: MeetingsClient;
  meetingHandoffs?: MeetingHandoffsApi;
  /** User PTYs exist only on the authenticated host, never in the browser demo. */
  terminals?: TerminalsApi | null;
  /**
   * The desktop app's browser tab (features/browser-tab.md); null in web mode and in a shell
   * without it.
   */
  browser?: import('../../desktop/src/browser-bridge.ts').BrowserBridge | null;
}

const systemClock: Clock = {
  nowIso: () => new Date().toISOString(),
  monotonicMs: () => performance.now(),
};

function browserStore(memoryOnly = false): { store: KeyValueStore; persistent: boolean } {
  if (!memoryOnly) {
    try {
      const store = window.localStorage;
      const probe = 'corral:probe';
      store.setItem(probe, '1');
      store.removeItem(probe);
      return { store, persistent: true };
    } catch {
      // Storage can be refused in private browsing; keep the editor usable in memory.
    }
  }
  const memory = new Map<string, string>();
  return {
    persistent: false,
    store: {
      getItem: (key) => memory.get(key) ?? null,
      setItem: (key, value) => void memory.set(key, value),
      removeItem: (key) => void memory.delete(key),
    },
  };
}

/** Removes `#bootstrap=<token>` from the address to avoid sharing it accidentally. */
function takeBootstrapToken(): string | null {
  const match = /^#bootstrap=([A-Za-z0-9_-]+)$/.exec(window.location.hash);
  if (!match) return null;
  window.history.replaceState(null, '', window.location.pathname + window.location.search);
  return match[1] ?? null;
}

/** Set by the local server on the page it serves; the demo build has no such tag. */
function servedByLocalServer(): boolean {
  return (
    document.querySelector('meta[name="corral-runtime"]')?.getAttribute('content') === 'server'
  );
}

export async function createStudioServices(): Promise<StudioServices> {
  const http = { baseUrl: '', fetch: sessionFetch };
  const needsServer = window.location.pathname !== '/demo' && servedByLocalServer();
  const health = needsServer ? await probeServer(http) : null;
  // A failed connection cannot change the host or persistence contract.
  // Leave the bootstrap token intact so retry can authenticate against the same server.
  if (needsServer && !health) throw new Error('SERVER_UNAVAILABLE');
  if (health) {
    const token = takeBootstrapToken();
    if (token) await openSession(http, token);
    const sessionMissing = !(await hasSession(http));
    const modesApi = new RunModesApi(http);
    const choices = await modesApi.read().catch(() => null);
    const workspaceId = health.workspaceId ?? choices?.workspaceId;
    const commands = createRunCommandRecovery(
      {
        getItem: (key) => window.sessionStorage.getItem(key),
        setItem: (key, value) => window.sessionStorage.setItem(key, value),
      },
      health.workspaceId ?? health.backendSessionId,
    );
    const transport = new HttpSseTransport(http, { commands });
    let modeWrite: Promise<void> = Promise.resolve();
    const runs = createRunSessions(transport, commands);
    const repository = showDefaultTitles(new RestCorralRepository(http));
    return {
      mode: 'server',
      serverVersion: health.version,
      sharedDevelopment: health.sharedDevelopment,
      pathEngine: async () => {
        const current = await probeServer(http);
        if (!current) throw new Error('SERVER_UNAVAILABLE');
        return current.pathEngine;
      },
      workspaceId,
      repository,
      promptStash: createBrowserPromptStash(`server:${workspaceId ?? window.location.origin}`),
      cliImports: repository,
      providerHandoff: (runId) => transport.providerHandoff(runId),
      newCorralId,
      agents: new RestAgentLibrary(http),
      sessionDeletion: {
        preview: (sessionId) => repository.deletionPreview(sessionId),
        delete: (sessionId, body) => repository.deleteSession(sessionId, body),
      },
      transport,
      readHistory: (runId) => transport.exportRun(runId, { privateTranscript: true }),
      runFor: runs.runFor,
      sessionFor: runs.sessionFor,
      retainRun: runs.retainRun,
      hasUnconfirmedRunCommands: runs.hasUnconfirmedRunCommands,
      liveRun: runs.liveRun,
      watchRuns: runs.watchRuns,
      disposeRuns: runs.dispose,
      editorSessions: new Map(),
      runModes: choices?.modes ?? {},
      saveRunMode: (key, mode) => {
        modeWrite = modeWrite.catch(() => {}).then(() => modesApi.set(key, mode));
        return modeWrite;
      },
      persistent: true,
      sessionMissing,
      models: new ModelsApi(http),
      harnesses: new HarnessApi(http),
      live: health.live,
      previewUrl: (runId, artifactVersionId) => transport.previewUrl(runId, artifactVersionId),
      startAuto: (request, signal) => transport.startAuto(request, signal),
      goalHistory: (sessionId, goalId) => transport.goalHistory(sessionId, goalId),
      controlGoal: (sessionId, command) => transport.controlGoal(sessionId, command),
      cancelAuto: (request) => transport.cancelAuto(request),
      workspaces: new WorkspacesApi(http),
      automation: new ProjectAutomationApi(http),
      meetings: new MeetingsApi(http),
      meetingHandoffs: new MeetingHandoffsApi(http),
      terminals: new TerminalsApi(http),
      browser: window.corralDesktop?.browser ?? null,
    };
  }
  const { store, persistent } = browserStore(window.location.pathname === '/demo');
  const repository = showDefaultTitles(
    createKeyValueCorralRepository(store, {
      clock: systemClock,
      newCorralId,
    }),
  );
  const { transport, workspace, readHistory, armGuidePause } = createDemoRuntime(repository);
  const runs = createRunSessions(transport);
  // The demo's agents are simulated, so the local rule chooses and no model is called.
  const autoStarter = createAutoStarter({
    startRun: (request) => transport.startRun(request),
    // a saved Corral lends its roles to the conversation lead.
    corral: (corralId) => repository.get(corralId),
  });
  const meetings = new MeetingService({
    random: Math.random,
    repository,
    transport,
    clock: systemClock,
    newRoundId: () => `round_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`,
  });
  const { workspaces, sessionReads } = createDemoWorkspaces(
    workspace,
    repository,
    transport,
    systemClock,
    (id) => meetings.collaborationStatus(id),
  );
  const meetingDecisions = new MeetingDecisionsService({
    repository,
    clock: systemClock,
    newDecisionId: () => `decision_${crypto.randomUUID().replaceAll('-', '')}`,
  });
  return {
    mode: 'browser',
    ...(servedByLocalServer() ? { leaveDemo: demoExit() } : {}),
    terminals: null,
    sessionDeletion: null,
    persistent,
    sessionMissing: false,
    models: null,
    harnesses: null,
    live: false,
    repository: { ...repository, ...sessionReads },
    promptStash: createBrowserPromptStash(persistent ? 'browser' : 'demo'),
    newCorralId,
    agents: createKeyValueAgentLibrary(store, {
      projects: repository,
      clock: systemClock,
      newAgentId: () => `agent_${crypto.randomUUID()}`,
      locks: persistent ? navigator.locks : undefined,
    }),
    transport,
    readHistory,
    armGuidePause,
    runFor: runs.runFor,
    sessionFor: runs.sessionFor,
    retainRun: runs.retainRun,
    liveRun: runs.liveRun,
    watchRuns: runs.watchRuns,
    disposeRuns: runs.dispose,
    editorSessions: new Map(),
    runModes: {},
    saveRunMode: async () => {},
    // An in-memory example folder in the demo worker.
    workspaces,
    automation: createDemoAutomation(),
    meetings: {
      view: (id) => meetings.view(id),
      send: (id, request) => meetings.send(id, request),
      stop: (id, roundId) => meetings.stop(id, roundId),
      sendQueued: (id) => meetings.sendQueued(id),
      dropQueued: (id) => meetings.dropQueued(id),
      editQueued: (id, request) => meetings.editQueued(id, request),
      adopt: (id, request) => meetingDecisions.adopt(id, request),
      withdraw: (id, request) => meetingDecisions.withdraw(id, request),
    },
    // As on the server: the stored session's criteria and advisor, read when it is admitted.
    startAuto: demoStartAuto({
      worktree: (sessionId) => workspaces.worktree(sessionId),
      getSession: (sessionId) => repository.getSession(sessionId),
      start: (request, context) => autoStarter.start(request, context),
    }),
  };
}

const ServicesContext = createContext<StudioServices | null>(null);

export function ServicesProvider({
  services,
  children,
}: {
  services: StudioServices;
  children: ReactNode;
}) {
  return (
    <ServicesContext.Provider value={services}>
      {/* Advice shown in full tells the server once, wherever it shows (features/inbox.md). The
          client is read when telling: with none, nothing is told, and it is tried again. */}
      <AdviceSeenProvider
        send={(runId, executionId) =>
          services.workspaces
            ? services.workspaces.executionOpened(runId, executionId)
            : Promise.reject(new Error('no workspace client'))
        }
      >
        {children}
      </AdviceSeenProvider>
    </ServicesContext.Provider>
  );
}

export function useServices(): StudioServices {
  const services = useContext(ServicesContext);
  if (!services) throw new Error('useServices must be used inside ServicesProvider');
  return services;
}
