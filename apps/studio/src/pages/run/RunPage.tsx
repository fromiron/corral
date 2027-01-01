import { TERMINAL_EXECUTION_STATUSES, TERMINAL_RUN_STATUSES } from '@corral/contracts';
import type { RunSnapshot } from '@corral/core';
import {
  canReadArtifactBody,
  isTierBBody,
  pendingInteractions,
  type RunProjection,
} from '@corral/core';
import {
  buildRunAgentGraph,
  conversationResults,
  executionViewPresence,
  isConversationAnswer,
  projectionPresence,
  type RunAgentGraphNode,
  RunDisplayProvider,
  type RunSessionStore,
  type RunTrace,
  runTrace,
  type TraceCall,
  useAgentName,
  useRunDisplay,
  useRunPast,
  useSimulatedText,
} from '@corral/react';
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
  ArtifactViewer,
  Button,
  cn,
  EmptyView,
  ExecutionTranscript,
  FailureNotice,
  fontWeights,
  formatClock,
  linkClass,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  MetaDot,
  ObservationLine,
  type ObservationSection,
  ObservedCommands,
  ObservedReads,
  PresenceBadge,
  primaryWorkPlan,
  QuestionsPanel,
  RunCanvas,
  RunPermission,
  RunReason,
  RunResults,
  sharedObservation,
  TabItem,
  TabPanel,
  Tabs,
  TabsList,
  TaskBoard,
  Timeline,
  ToolStack,
  Tooltip,
  UsageInspector,
  useNow,
  useRunWorkPlan,
  WorkPlanPanel,
} from '@corral/react/components';
import {
  ArrowLeft,
  Bot,
  Check,
  Copy,
  Ellipsis,
  FileText,
  Gauge,
  Info,
  List,
  ListTree,
  Play,
  Split,
  X,
} from '@corral/react/icons';
import { Link, useNavigate } from '@tanstack/react-router';
import {
  Fragment,
  type ReactElement,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { useStore } from 'zustand';
import { newConversationTarget } from '../../compareEntry.ts';
import { useModelPrices } from '../../prices.ts';
import { currentProject, projectOfRun, setCurrentProject } from '../../projects.ts';
import { runRoute } from '../../router.tsx';
import { useServices } from '../../services.tsx';
import { ConsultationDetail, ConsultationText } from '../../workbench/ConsultationDetail.tsx';
import { callChanges, commandCall } from '../../workbench/callChanges.ts';
import { ExecutionEvidence } from '../../workbench/ExecutionEvidence.tsx';
import { InspectionReturn } from '../../workbench/InspectionReturn.tsx';
import { ProviderHandoff } from '../../workbench/ProviderHandoff.tsx';
import { panelKey } from '../../workbench/panels/registry.ts';
import type { RunDetailSearch } from '../../workbench/panels/routes.ts';
import { reviewSessionSearch } from '../../workbench/panels/routes.ts';
import { RunPlanStrip } from '../../workbench/RunActivity.tsx';
import { RunCounts } from '../../workbench/RunCounts.tsx';
import { RunCriteria } from '../../workbench/RunCriteria.tsx';
import { RecordedSaying, type SaidText } from '../../workbench/RunRecord.tsx';
import { useRecoveryRecord } from '../../workbench/RunRecoveryRecord.tsx';
import { RunResultVersions } from '../../workbench/RunResultVersions.tsx';
import { ExecutionContext, RunStatusCards } from '../../workbench/RunStatusCards.tsx';
import { RunSummary, SnapshotRunPresence } from '../../workbench/RunSummary.tsx';
import { RunTimeChart } from '../../workbench/RunTimeChart.tsx';
import { RunViews } from '../../workbench/RunViews.tsx';
import { useRunEvidence } from '../../workbench/runEvidence.ts';
import { useRunResultBundle } from '../../workbench/runResultData.ts';
import { useRespondInConversation } from '../../workbench/session/PendingTray.tsx';
import { TraceCallFiles } from '../../workbench/TraceCallFiles.tsx';
import {
  TraceCallInspector,
  traceOutputRef,
  traceProgressRef,
} from '../../workbench/TraceCallInspector.tsx';
import { ConsultationRow, consultationNumbers } from '../../workbench/TraceConsultations.tsx';
import { failedCommands, toolActions, toolTargets } from '../../workbench/toolFacts.ts';
import { toolMarks } from '../../workbench/toolMarks.ts';
import { traceCallKey, useTraceCallName } from '../../workbench/trace-call-text.ts';
import { useSpanText } from '../../workbench/trace-clock.ts';
import {
  inspectionLinkState,
  inspectionTarget,
  rememberInspection,
  restoreInspection,
} from '../../workbench/traceInspection.ts';
import { selectedTraceCall, type TraceCallKey } from '../../workbench/traceSelection.ts';
import { useContainerAtLeast } from '../../workbench/useContainerAtLeast.ts';
import { failedExecutionId } from '../../workbench/widgets/selectors.ts';
import { markRunReviewed } from '../GettingStarted.tsx';
import { RunForkOrigin } from './RunForkOrigin.tsx';
import { RunTimePoint } from './RunTimePoint.tsx';

export type { RunDetailSearch } from '../../workbench/panels/routes.ts';

export function NoRunsPage() {
  const t = useTranslations('SessionPanel');
  const shell = useTranslations('Shell');
  return (
    <EmptyView
      title={t('noRuns')}
      action={{
        label: shell('newConversation'),
        render: <Link {...newConversationTarget(currentProject())} />,
      }}
      className="m-4"
      data-testid="no-runs"
    />
  );
}

export function RunPage() {
  const services = useServices();
  const { runId } = runRoute.useParams();
  const search = runRoute.useSearch();
  const navigate = useNavigate({ from: '/runs/$runId' });
  return (
    <RunDetail
      key={panelKey(services, { kind: 'run', runId })}
      runId={runId}
      search={search}
      setSearch={(patch, options) =>
        void navigate({ search: (s) => ({ ...s, ...patch }), replace: options?.replace })
      }
    />
  );
}

/**
 * A run's detail, on its own page or inside a session's workbench.
 * The caller keeps the search state; `embedded` drops the page landmarks.
 */
export function RunDetail({
  runId,
  search,
  setSearch,
  embedded = false,
  sessionId = null,
  request = null,
  lead = null,
  conversationOperable,
  tabSelected = true,
  trace = false,
  onOpenTrace,
}: {
  sessionId?: string | null;
  /** The request that started the run, when the caller knows it: the run's title. */
  request?: string | null;
  /** What the caller puts at the end of the title's line (a session's other requests). */
  lead?: ReactNode;
  runId: string;
  search: RunDetailSearch;
  setSearch: (patch: RunDetailSearch, options?: { replace?: boolean }) => void;
  embedded?: boolean;
  /**
   * A session's run tab: whether its conversation can be operated (the panel beside it, closed or
   * withdrawn) or is covered (maximized, a drawer). Left out on the run's own page.
   */
  conversationOperable?: boolean;
  tabSelected?: boolean;
  trace?: boolean;
  onOpenTrace?: (() => void) | undefined;
}) {
  const t = useTranslations('RunPage');
  const shell = useTranslations('Shell');
  const { runFor, retainRun, transport, mode } = useServices();
  const session = runFor(runId);
  const activeRunId = useStore(session, (s) => s.runId);
  const missing = useStore(session, (s) => s.missingRunId === runId);
  const error = useStore(session, (s) => s.streamError ?? s.snapshotError);
  const snapshot = useStore(session, (s) => s.snapshot);
  const [recordSession, setRecordSession] = useState<{
    runId: string;
    sessionId: string | null;
  } | null>(null);
  // On its own page, a run whose session could not be looked up says so instead of guessing one.
  const [lookupFailed, setLookupFailed] = useState<string | null>(null);

  // A direct link or a reload: follow the run from the runtime's record.
  useEffect(() => {
    const release = retainRun(runId);
    void session.getState().open(runId);
    return release;
  }, [session, runId, retainRun]);

  // the header shows the project this run started in.
  useEffect(() => {
    let live = true;
    transport.listRuns().then(
      (runs) => {
        const run = runs.find((r) => r.runId === runId);
        if (live && run) {
          setCurrentProject(projectOfRun(run));
          setRecordSession({ runId: run.runId, sessionId: run.sessionId });
        }
      },
      () => {
        if (live) setLookupFailed(runId);
      },
    );
    return () => {
      live = false;
    };
  }, [transport, runId]);

  if ((error || missing) && (activeRunId !== runId || !snapshot))
    return (
      <main className="flex flex-col items-start gap-3 p-6">
        {lead}
        <EmptyView
          role="status"
          className="mx-auto w-full max-w-xl"
          title={
            <h2 className="m-0">{error ?? t(mode === 'server' ? 'missingServer' : 'missing')}</h2>
          }
          action={{
            ...(error
              ? {
                  before: (
                    <Button
                      variant="tertiary"
                      size="compact"
                      onClick={() => void session.getState().open(runId)}
                    >
                      {t('retry')}
                    </Button>
                  ),
                }
              : {}),
            label: shell('allProjects'),
            render: <Link to="/projects" />,
          }}
        />
      </main>
    );
  if (activeRunId !== runId || !snapshot) {
    return (
      <main className="flex flex-col items-start gap-3 p-6">
        <h2 className="text-title" style={{ fontVariationSettings: fontWeights.semibold }}>
          {t('heading', { runId })}
        </h2>
        <p role="status" className="text-body text-muted-foreground">
          {t('loading')}
        </p>
      </main>
    );
  }
  return (
    <RunWorkspace
      runId={runId}
      key={runId}
      session={session}
      snapshot={snapshot}
      sessionId={sessionId ?? (recordSession?.runId === runId ? recordSession.sessionId : null)}
      request={request}
      lead={lead}
      search={search}
      setSearch={setSearch}
      embedded={embedded}
      tabSelected={tabSelected}
      trace={trace}
      onOpenTrace={onOpenTrace}
      conversation={
        conversationOperable === undefined ? null : conversationOperable ? 'operable' : 'covered'
      }
      notice={
        !embedded && lookupFailed === runId ? (
          <p role="alert" className="shrink-0 border-b border-border px-4 py-2 text-caption">
            {t('sessionLookupFailed')}
          </p>
        ) : null
      }
    />
  );
}

const shownRow = (within: Element | null | undefined, key: string | undefined) =>
  key
    ? [...(within?.querySelectorAll<HTMLElement>('[data-snapshot-key]') ?? [])].find(
        (button) => button.dataset.snapshotKey === key && !button.closest('[hidden]'),
      )
    : undefined;

function RunWorkspace({
  runId,
  session,
  sessionId,
  snapshot,
  search,
  setSearch,
  embedded,
  tabSelected,
  trace,
  onOpenTrace,
  request,
  lead,
  notice,
  conversation,
}: {
  runId: string;
  request: string | null;
  lead: ReactNode;
  /** A session's run tab beside its conversation; null on the run's own page. */
  conversation: 'operable' | 'covered' | null;
  session: RunSessionStore;
  sessionId: string | null;
  snapshot: RunSnapshot;
  search: RunDetailSearch;
  setSearch: (patch: RunDetailSearch, options?: { replace?: boolean }) => void;
  embedded: boolean;
  tabSelected: boolean;
  trace: boolean;
  onOpenTrace: (() => void) | undefined;
  notice?: ReactNode;
}) {
  const t = useTranslations('RunPage');
  const m = useTranslations('RunMonitor');
  const summary = useTranslations('RunSummary');
  const nameCall = useTraceCallName();
  const recovery = useTranslations('RuntimeRecovery');
  const nameOf = useAgentName(snapshot);
  const { execution, artifact, result } = search;
  const resultOpen = search.view === 'results' || result !== undefined;
  const documentOpen = resultOpen || artifact !== undefined;
  const Main = embedded ? 'div' : 'main';
  const conversationResponds = useRespondInConversation();
  const navigate = useNavigate();
  const respond = useCallback(() => {
    if (embedded && conversationResponds) conversationResponds();
    else if (sessionId) void navigate({ to: '/sessions/$sessionId', params: { sessionId } });
    else void navigate({ to: '/inbox' });
  }, [embedded, conversationResponds, navigate, sessionId]);
  const { previewUrl, workspaces, harnesses } = useServices();
  const projection = useStore(session, (s) => s.projection);
  const streamError = useStore(session, (s) => s.streamError);
  const events = useStore(session, (s) => s.events);
  const past = useRunPast(session, search.atSeq);
  const evidenceRead = useRunEvidence(session, runId);
  const evidence = evidenceRead?.state === 'ready' ? evidenceRead.evidence : null;
  const verdictRead = useRunResultBundle(
    tabSelected &&
      search.atSeq === undefined &&
      projection &&
      TERMINAL_RUN_STATUSES.has(projection.status)
      ? sessionId
      : null,
    runId,
    projection?.status,
  );
  const resultBundle = search.atSeq === undefined ? verdictRead.value : null;
  const sharedState = evidence ? sharedObservation(evidence) : null;
  const releasedAt =
    evidence?.retention.tierB === 'released' ? evidence.retention.releasedAt : null;
  const shown = past ? past.snapshot.projection : projection;
  const say = useSimulatedText(shown?.mode);
  const graph = useMemo(() => buildRunAgentGraph(shown), [shown]);
  const graphNode = (executionId: string) =>
    graph.nodes.find((node) => node.executionIds.includes(executionId))?.id ?? null;
  const separateResults = useMemo(() => (shown ? conversationResults(shown) : null), [shown]);
  const shownEvents = past ? past.snapshot.events : events;
  const replayRecord = past?.snapshot.events.at(-1);
  // Why the selected execution failed, as recorded; the detail leads its failure with it.
  const selectedExecution = execution ? shown?.executions[execution] : undefined;
  const failedError =
    selectedExecution && executionViewPresence(selectedExecution).kind === 'failed'
      ? selectedExecution.error
      : null;
  const failedTools = execution
    ? Object.values(shown?.toolCalls ?? {}).filter(
        (call) =>
          call.executionId === execution &&
          call.phase === 'failed' &&
          (!call.effectId || shown?.effects[call.effectId]?.outcome !== 'cancelled'),
      )
    : [];
  const [view, setView] = useState<string | undefined>(undefined);
  const [viewsBeside, setViewsBeside] = useState(false);
  if (trace && viewsBeside) setViewsBeside(false);
  const [addressedEvent, setAddressedEvent] = useState<string | undefined>(undefined);
  const prices = useModelPrices();
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [listed, setListed] = useState<{ nodeId: string; callerId?: string } | null>(null);
  const listedNodeId = listed?.nodeId;
  // The graph view's display, kept with the other view state across view switches. Until the
  // person picks one, a stage too narrow for the map's names to read starts as the list.
  const [graphChoice, setGraphChoice] = useState<'map' | 'list' | null>(null);
  const [fittedDisplay, setFittedDisplay] = useState<'map' | 'list'>('map');
  const graphDisplay = graphChoice ?? fittedDisplay;
  const fitZoomed = useCallback(
    (zoom: number) => setFittedDisplay(zoom < READABLE_MAP_ZOOM ? 'list' : 'map'),
    [],
  );
  const [panel, setPanel] = useState<'closed' | 'selection' | 'run' | 'call'>(
    execution ? 'selection' : 'closed',
  );
  const [pickedCall, setCall] = useState<TraceCallKey | null>(null);
  const readTrace = useMemo(() => {
    let data: RunTrace | null | undefined;
    return () => {
      if (data === undefined) data = shown ? runTrace(shown, shownEvents) : null;
      return data;
    };
  }, [shown, shownEvents]);
  const call = panel === 'call' && pickedCall ? selectedTraceCall(readTrace(), pickedCall) : null;
  const outputRef = traceOutputRef(shown, call);
  const progressRef = traceProgressRef(shown, call);
  const readableOutput = (id: string) =>
    !(releasedAt && isTierBBody(id)) && canReadArtifactBody(projection, id, events);
  const said: SaidText = (modelCallId, fallback) => {
    const { responseRef, progressRef } = shown?.modelCalls[modelCallId] ?? {};
    const progress = progressRef && readableOutput(progressRef) ? progressRef : null;
    return progress || !responseRef || readableOutput(responseRef) ? (
      <RecordedSaying
        session={session}
        modelCallId={modelCallId}
        progressRef={progress}
        fallback={fallback}
      />
    ) : (
      fallback
    );
  };
  const hasWords = (modelCallId: string) =>
    Boolean(
      shown?.modelCalls[modelCallId]?.progressRef ||
        session.getState().streams[modelCallId]?.text.trim(),
    );
  const previewQuestion = (id: string) =>
    readableOutput(id) ? <ConsultationText session={session} id={id} preview /> : null;
  const outputLoad =
    outputRef && readableOutput(outputRef) && !shown?.artifacts[outputRef]?.media
      ? outputRef
      : null;
  const progressLoad =
    progressRef && readableOutput(progressRef) && !shown?.artifacts[progressRef]?.media
      ? progressRef
      : null;
  useEffect(() => {
    for (const ref of [outputLoad, progressLoad]) {
      if (ref && session.getState().artifactTexts[ref] === undefined)
        void session
          .getState()
          .loadArtifact(ref)
          .catch(() => undefined);
    }
  }, [session, outputLoad, progressLoad]);
  const outputText = useStore(session, (state) =>
    outputRef ? state.artifactTexts[outputRef] : undefined,
  );
  const progressText = useStore(session, (state) =>
    progressRef && readableOutput(progressRef) ? state.artifactTexts[progressRef] : undefined,
  );
  if (search.event !== addressedEvent) {
    setAddressedEvent(search.event);
    if (search.event) {
      setView('events');
      setPanel('closed');
    }
  }
  const eventSeq = search.event
    ? events.find((event) => event.eventId === search.event)?.runSeq
    : undefined;
  const viewAt = (atSeq: number) => {
    setView('summary');
    setSearch({ atSeq, event: undefined }, past ? { replace: true } : undefined);
  };
  const reviewChanges = sessionId
    ? () =>
        void navigate({
          to: '/sessions/$sessionId',
          params: { sessionId },
          search: reviewSessionSearch({
            scope: 'run',
            runId,
            ...('compare' in search ? { compare: search.compare } : {}),
          }),
        })
    : undefined;
  const openCall = sessionId
    ? (toolCallId: string, trigger?: HTMLButtonElement) => {
        const target = inspectionTarget('call', sessionId, runId, toolCallId);
        if (trigger) rememberInspection(target, target, trigger);
        void navigate({
          to: '/sessions/$sessionId',
          params: { sessionId },
          search: reviewSessionSearch({
            scope: 'call',
            runId,
            toolCallId,
            compare: search.compare,
          }),
          ...(trigger ? { state: inspectionLinkState } : {}),
        });
      }
    : undefined;
  const inspectedTool = call?.kind === 'tool' ? shown?.toolCalls[call.callId] : undefined;
  const changeCount =
    inspectedTool &&
    inspectedTool.executionId === call?.executionId &&
    openCall &&
    search.atSeq === undefined
      ? callChanges(inspectedTool, evidence)
      : 0;
  const openRecord = (eventId: string) =>
    setSearch({
      event: eventId,
      execution: undefined,
      artifact: undefined,
      result: undefined,
      view: undefined,
    });
  const documentTrigger = useRef<HTMLElement | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const wide = useContainerAtLeast(body, 640 + 360);
  const [detail, setDetail] = useState('overview');
  const [infoOpen, setInfoOpen] = useState<string[]>([]);
  const observation = useTranslations('Observation');
  const review = useTranslations('ReviewScope');
  const trigger = useRef<HTMLElement | null>(null);
  const replayFocus = useRef<'entering' | 'inside' | 'returning' | null>(null);
  const replayOrigin = useRef<{
    runId: string;
    search: RunDetailSearch;
    panel: typeof panel;
  } | null>(null);
  const detailsButton = useRef<HTMLButtonElement>(null);
  const detailPane = useRef<HTMLElement>(null);
  const documentPane = useRef<HTMLElement>(null);
  const hasOutput = useStore(session, (s) => s.outputText !== null);
  const interactions = projection ? pendingInteractions(events, projection) : [];
  const pending = search.atSeq === undefined ? interactions.length : 0;
  const responding = pending > 0;
  const operable = conversation === 'operable';
  const showSummary =
    !trace && operable && !viewsBeside && search.atSeq === undefined && !search.event;
  const showView = (id: string) => {
    setView(id);
    if (operable && !trace) setViewsBeside(id !== 'summary');
  };
  const unfolded = showSummary && call !== null;
  const sideShown =
    !documentOpen && !unfolded && panel !== 'closed' && (panel !== 'call' || call !== null);
  useEffect(() => {
    if (hasOutput) markRunReviewed();
  }, [hasOutput]);
  const executionNodeId = execution ? graphNode(execution) : null;
  const [routedExecution, setRoutedExecution] = useState(execution);
  if (routedExecution !== execution) {
    setRoutedExecution(execution);
    if (execution) {
      setPanel('selection');
      setSelectedNodeId(executionNodeId);
    } else if (listedNodeId) {
      setSelectedNodeId(listedNodeId);
    } else {
      setPanel((current) => (current === 'selection' ? 'closed' : current));
    }
  }
  const root = useRef<HTMLDivElement>(null);
  const wasResponding = useRef(responding);
  useEffect(() => {
    const left = wasResponding.current && !responding;
    wasResponding.current = responding;
    if (!left) return;
    const frame = requestAnimationFrame(() => {
      if (document.activeElement !== document.body) return;
      const record = root.current;
      (
        record?.querySelector<HTMLElement>('[data-run-title]') ??
        record?.querySelector<HTMLElement>(
          '[data-run-view-row]:not([hidden]) [role="tab"][aria-selected="true"]',
        ) ??
        detailsButton.current
      )?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [responding]);
  const historyRead = useStore(session, (s) => s.initialLoadSeq === undefined);
  const respondHandled = useRef(false);
  useEffect(() => {
    if (!search.respond) {
      respondHandled.current = false;
      return;
    }
    if (respondHandled.current || (pending === 0 && !historyRead)) return;
    respondHandled.current = true;
    setSearch({ respond: undefined }, { replace: true });
    if (pending > 0) respond();
  }, [search.respond, pending, historyRead, setSearch, respond]);
  const activeElement = () =>
    document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const rememberTrigger = (origin = activeElement()) => {
    trigger.current = origin;
  };
  const chooseExecution = (id: string, origin = activeElement()) => {
    rememberTrigger(origin);
    setCall(null);
    const nodeId = graphNode(id);
    setSelectedNodeId(nodeId);
    setListed((current) => (current?.nodeId === nodeId ? current : null));
    setPanel('selection');
    setDetail('overview');
    setSearch({ execution: id, artifact: undefined, result: undefined, view: undefined });
    requestAnimationFrame(() => detailPane.current?.focus({ preventScroll: true }));
  };
  const openArtifact = (id: string, origin = activeElement()) => {
    documentTrigger.current = origin;
    setSearch({ artifact: id, view: undefined, result: undefined });
    requestAnimationFrame(() => documentPane.current?.focus({ preventScroll: true }));
  };
  const openResult = (id: string, origin = activeElement()) => {
    documentTrigger.current = origin;
    setSearch({ result: id, view: undefined, artifact: undefined });
    requestAnimationFrame(() => documentPane.current?.focus({ preventScroll: true }));
  };
  const chooseCall = (chosen: TraceCall, origin = activeElement()) => {
    if (unfolded && chosen === call) {
      setCall(null);
      setPanel('closed');
      return;
    }
    rememberTrigger(origin);
    setCall({ executionId: chosen.executionId, kind: chosen.kind, callId: chosen.callId });
    setListed(null);
    setSelectedNodeId(null);
    if (execution || artifact || result || search.view)
      setSearch({ execution: undefined, artifact: undefined, result: undefined, view: undefined });
    setPanel('call');
    requestAnimationFrame(() => {
      if (!showSummary) return detailPane.current?.focus({ preventScroll: true });
      const key = traceCallKey(chosen);
      const row = shownRow(root.current, key);
      if (!row || row === origin) return;
      row.focus({ preventScroll: true });
      row.scrollIntoView({ block: 'nearest' });
    });
  };
  const closeDocument = () => {
    setSearch({ artifact: undefined, result: undefined, view: undefined });
    requestAnimationFrame(() => {
      if (documentTrigger.current?.isConnected) documentTrigger.current.focus();
      else detailsButton.current?.focus();
    });
  };
  const closeDetail = () => {
    setListed(null);
    setCall(null);
    setPanel('closed');
    setSearch({ execution: undefined, artifact: undefined });
    requestAnimationFrame(() => {
      const origin = trigger.current;
      const workspace = detailsButton.current?.closest('[data-testid="run-column"]');
      const restored = shownRow(workspace, origin?.dataset.snapshotKey);
      const target = origin?.isConnected && !origin.closest('[hidden]') ? origin : restored;
      target?.closest('details')?.setAttribute('open', '');
      (target ?? detailsButton.current)?.focus();
    });
  };
  const highlightedNode = selectedNodeId ?? executionNodeId;
  const listedLabel = listedNodeId && shown ? taskLabel(shown, listedNodeId, nameOf) : null;
  // The execution read in the side; it offers Give instruction only when a person may instruct it.
  const selected = selectedExecution
    ? {
        executionId: selectedExecution.executionId,
        nodeLabel: nameOf(selectedExecution.purpose, selectedExecution.name),
        finished: TERMINAL_EXECUTION_STATUSES.has(selectedExecution.status),
      }
    : null;
  const closeDetails = (
    <Button
      variant="ghost"
      size="icon-compact"
      aria-label={m('closeDetails')}
      onClick={closeDetail}
    >
      <X />
    </Button>
  );
  const openRunInfo = (origin: HTMLElement | null) => {
    rememberTrigger(origin);
    setSearch({ artifact: undefined, result: undefined, view: undefined });
    setDetail('overview');
    setPanel(panel === 'run' && sideShown ? 'closed' : 'run');
  };
  const runInfo = (
    <Button
      ref={detailsButton}
      variant="ghost"
      size="compact"
      className="@max-[36rem]/run-views:w-7 @max-[36rem]/run-views:px-0"
      aria-pressed={panel === 'run' && sideShown}
      onClick={() => openRunInfo(activeElement())}
    >
      <Info aria-hidden="true" className="hidden @max-[36rem]/run-views:inline" />
      <span className="@max-[36rem]/run-views:sr-only">{m('runInfo')}</span>
    </Button>
  );
  const openInfo = (section: ObservationSection, origin = activeElement()) => {
    rememberTrigger(origin);
    setSearch({ artifact: undefined, result: undefined, view: undefined });
    setPanel('run');
    setDetail(section === 'usage' ? 'usage' : 'overview');
    if (section !== 'usage')
      setInfoOpen((open) => (open.includes(section) ? open : [...open, section]));
    requestAnimationFrame(() => {
      const target =
        section === 'usage'
          ? detailPane.current?.querySelector<HTMLElement>('[data-run-usage]')
          : detailPane.current?.querySelector<HTMLElement>(`[data-run-info="${section}"] button`);
      target?.scrollIntoView({ block: 'nearest' });
      (target ?? detailPane.current)?.focus({ preventScroll: true });
    });
  };
  const recoveryRecord = useRecoveryRecord(
    tabSelected
      ? search.atSeq === undefined
        ? projection
        : (past?.snapshot.projection ?? null)
      : null,
    search.atSeq !== undefined,
    embedded ? sessionId : null,
  );
  const ownCall = call?.kind === 'tool' && shown ? shown.toolCalls : null;
  const callAction = call ? toolActions(evidence).get(call.callId)?.action : undefined;
  const callTarget = ownCall && call ? toolTargets(evidence, ownCall).get(call.callId) : undefined;
  const callExit = ownCall && call ? failedCommands(evidence, ownCall).get(call.callId) : undefined;
  const callDetail =
    call && shown ? (
      <TraceCallInspector
        inline={unfolded}
        exitCode={callExit}
        call={call}
        projection={shown}
        events={shownEvents}
        snapshot={snapshot}
        progressText={progressText && say(progressText)}
        output={
          outputRef
            ? {
                readable: readableOutput(outputRef),
                ...(outputText === undefined || shown.artifacts[outputRef]?.media
                  ? {}
                  : { text: say(outputText) }),
                open: () => openArtifact(outputRef),
              }
            : null
        }
        changes={
          changeCount && openCall && sessionId
            ? {
                name: review('reviewCallChanges'),
                files: workspaces ? (
                  <TraceCallFiles
                    workspaces={workspaces}
                    sessionId={sessionId}
                    runId={runId}
                    toolCallId={call.callId}
                  />
                ) : (
                  <p className="text-caption text-muted-foreground">
                    {review('fileEvidenceUnavailable')}
                  </p>
                ),
                anchor: (el) => {
                  if (tabSelected)
                    restoreInspection(inspectionTarget('call', sessionId, runId, call.callId), el);
                },
                open: (el) => openCall(call.callId, el),
              }
            : null
        }
        onOpenExecution={() => chooseExecution(call.executionId)}
        onOpenRecord={call.eventId ? () => openRecord(call.eventId as string) : undefined}
      />
    ) : null;
  const startReplay = () => {
    replayFocus.current = 'entering';
    replayOrigin.current = { runId, search, panel };
    setPanel('closed');
    setSearch({
      atSeq: 0,
      event: undefined,
      execution: undefined,
      artifact: undefined,
      result: undefined,
      view: undefined,
    });
  };
  const replayable = projection && !past && (trace || TERMINAL_RUN_STATUSES.has(projection.status));
  const replay =
    !showSummary && replayable ? (
      <Button
        variant="tertiary"
        size="compact"
        leadingIcon={Play}
        ref={(button) => {
          if (!button || replayFocus.current === 'entering') return;
          if (replayFocus.current === 'returning') button.focus();
          replayFocus.current = null;
        }}
        onClick={startReplay}
      >
        {m('timePoint.replay')}
      </Button>
    ) : null;
  const related = graph.relations.some((r) => r.source !== r.target);
  const leaveDocument = () => {
    const sideCovered = !wide && panel !== 'closed';
    if (sideCovered) {
      setListed(null);
      setPanel('closed');
    }
    setSearch({
      artifact: undefined,
      result: undefined,
      view: undefined,
      ...(sideCovered ? { execution: undefined } : {}),
    });
  };
  const chooseView = (id: string) => {
    showView(id);
    if (search.event && id !== 'events') setSearch({ event: undefined }, { replace: true });
  };
  const openMore = (id: string) => {
    chooseView(id);
    if (documentOpen) leaveDocument();
  };
  const moreViews = (
    <Menu>
      <Tooltip content={summary('moreViews')}>
        <MenuTrigger
          render={<Button variant="ghost" size="icon" aria-label={summary('moreViews')} />}
        >
          <Ellipsis aria-hidden />
        </MenuTrigger>
      </Tooltip>
      <MenuPopup align="end" className="min-w-48">
        <MenuItem icon={List} onClick={() => openMore('events')}>
          {`${m('events')} ${events.length}`}
        </MenuItem>
        <MenuItem icon={Bot} onClick={() => openMore('time')}>
          {m('byAgent')}
        </MenuItem>
        <MenuItem icon={ListTree} onClick={() => openMore('time-tasks')}>
          {m('byTask')}
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
  const recordMenu = (
    <Menu>
      <Tooltip content={summary('moreViews')}>
        <MenuTrigger
          ref={detailsButton}
          render={<Button variant="ghost" size="icon" aria-label={summary('moreViews')} />}
        >
          <Ellipsis aria-hidden />
        </MenuTrigger>
      </Tooltip>
      <MenuPopup align="end" className="min-w-48">
        <MenuItem icon={ListTree} onClick={() => showView('waterfall')}>
          {m('time')}
        </MenuItem>
        {replayable ? (
          <MenuItem icon={Play} onClick={startReplay}>
            {m('timePoint.replay')}
          </MenuItem>
        ) : null}
        {related ? (
          <MenuItem icon={Split} onClick={() => showView('graph')}>
            {m('graph')}
          </MenuItem>
        ) : null}
        <MenuItem icon={List} onClick={() => showView('events')}>
          {`${m('events')} ${events.length}`}
        </MenuItem>
        {separateResults?.defaultId ? (
          <MenuItem icon={FileText} onClick={() => showView('results')}>
            {m('results')}
          </MenuItem>
        ) : null}
        <MenuSeparator />
        <MenuItem icon={Info} onClick={() => openRunInfo(detailsButton.current)}>
          {m('runInfo')}
        </MenuItem>
        <MenuItem icon={Gauge} onClick={() => openInfo('usage', detailsButton.current)}>
          {m('usage')}
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
  return (
    <div ref={root} className="@container flex h-full min-h-0 flex-col" data-testid="run-monitor">
      {notice}
      {trace && tabSelected && sessionId ? (
        <div className="empty:hidden px-3 pt-1">
          <InspectionReturn
            target={inspectionTarget('trace', sessionId, runId)}
            to="comparison"
            compare={search.compare}
          />
        </div>
      ) : null}
      <RunHeader
        viewingPast={search.atSeq !== undefined}
        recoveryLine={recoveryRecord.line}
        session={session}
        snapshot={snapshot}
        request={request}
        lead={lead}
        operable={operable}
        waiting={pending}
        onRespond={respond}
        onOpenExecution={(id) => {
          chooseExecution(id);
        }}
      />
      {projection && !TERMINAL_RUN_STATUSES.has(projection.status) && streamError ? (
        <div role="status" className="flex flex-wrap items-center gap-2 px-4 py-1 text-caption">
          <p>{recovery('reconnectHint')}</p>
          <Button variant="tertiary" onClick={() => void session.getState().open(runId)}>
            {recovery('reconnect')}
          </Button>
        </div>
      ) : null}
      {projection?.branchedFrom?.artifactVersionId === null ? (
        <RunForkOrigin
          originRunId={projection.branchedFrom.runId}
          filesFromThen={projection.branchedFrom.kind === 'checkpoint'}
        />
      ) : null}
      {past && search.atSeq !== undefined ? (
        <RunTimePoint
          session={session}
          atSeq={search.atSeq}
          history={past.history}
          active={tabSelected}
          onMove={(atSeq) => setSearch({ atSeq }, { replace: true })}
          playRef={(button) => {
            if (button && replayFocus.current === 'entering') {
              replayFocus.current = 'inside';
              button.focus();
            }
          }}
          onLive={() => {
            replayFocus.current = replayFocus.current === 'inside' ? 'returning' : null;
            const origin = replayOrigin.current;
            replayOrigin.current = null;
            if (origin?.runId === runId) {
              setPanel(origin.panel);
              setSearch({ ...origin.search, atSeq: undefined });
            } else setSearch({ atSeq: undefined });
          }}
        />
      ) : null}
      <div ref={body} className="flex min-h-0 flex-1">
        <div
          data-testid="run-column"
          hidden={!wide && sideShown}
          className="flex min-h-0 min-w-0 flex-1 flex-col"
        >
          <Main data-testid="run-column-scroll" className="min-h-0 flex-1">
            <RunDisplayProvider snapshot={past?.snapshot ?? null}>
              <RunViews
                {...(past ? {} : { runId })}
                view={view ?? 'summary'}
                onViewChange={chooseView}
                visible={!showSummary && !documentOpen && (wide || !sideShown)}
                cover={
                  showSummary
                    ? {
                        row: (
                          <>
                            {projection ? (
                              <>
                                <SnapshotRunPresence
                                  runId={runId}
                                  presence={projectionPresence(projection, events)}
                                />
                                <span className="text-caption text-muted-foreground">
                                  <RunElapsed
                                    startedAt={projection.startedAt}
                                    endedAt={projection.endedAt}
                                    live={!TERMINAL_RUN_STATUSES.has(projection.status)}
                                  />
                                </span>
                              </>
                            ) : null}
                            <div className="ml-auto flex min-w-0 items-center gap-1">
                              <RunCounts session={session} runId={runId} onOpen={openInfo} />
                              {recordMenu}
                            </div>
                          </>
                        ),
                        body: (
                          <RunSummary
                            previewQuestion={previewQuestion}
                            bundle={resultBundle}
                            onReviewChanges={reviewChanges}
                            compact
                            selectedCall={unfolded || sideShown ? call : null}
                            modelObservation={evidence?.levels.modelRequests.level}
                            handoff={
                              projection?.providerHandoff ? (
                                <ProviderHandoff
                                  compact
                                  runId={runId}
                                  record={projection.providerHandoff}
                                />
                              ) : null
                            }
                            evidence={evidence}
                            said={said}
                            hasWords={hasWords}
                            callDetail={unfolded ? callDetail : null}
                            trace={readTrace()}
                            projection={projection}
                            events={events}
                            snapshot={snapshot}
                            prices={prices}
                            selectedExecution={execution}
                            onSelectExecution={chooseExecution}
                            onSelectCall={chooseCall}
                            onOpenUsage={() => openInfo('usage')}
                          >
                            <RecordedPlan session={session} />
                            <RunResultVersions
                              bare
                              session={session}
                              onOpenResult={openResult}
                              onOpenArtifact={openArtifact}
                            />
                          </RunSummary>
                        ),
                      }
                    : undefined
                }
                trailing={
                  past ? (
                    <span className="flex items-center gap-2">
                      {moreViews}
                      {runInfo}
                    </span>
                  ) : (
                    <span className="flex items-center gap-2">
                      <RunCounts
                        session={session}
                        runId={runId}
                        onOpen={openInfo}
                        failedOnly={panel === 'run' && sideShown}
                      />
                      {wide || !sideShown ? replay : null}
                      {moreViews}
                      {runInfo}
                    </span>
                  )
                }
                // A result or a step result is read under the view row, Results shown as chosen;
                // choosing a view, Results included, closes it and shows that view. Without room
                // for both, the side the reading covered closes too, so the chosen view shows.
                reading={{
                  view: documentOpen ? 'results' : null,
                  onLeave: leaveDocument,
                  pane: (
                    <section
                      ref={documentPane}
                      tabIndex={-1}
                      data-testid="run-document"
                      hidden={!documentOpen}
                      className={cn(
                        'min-h-0 flex-1 overflow-auto outline-none',
                        artifact ? 'p-6' : 'py-3',
                      )}
                      aria-label={m('results')}
                    >
                      {showSummary && documentOpen && !artifact ? (
                        <Button variant="ghost" className="mx-2" onClick={closeDocument}>
                          <ArrowLeft aria-hidden />
                          {m('backToWork')}
                        </Button>
                      ) : null}
                      {documentOpen ? (
                        artifact ? (
                          <ArtifactViewer
                            review={resultBundle?.criteria.review}
                            session={session}
                            versionId={artifact}
                            onOpen={openArtifact}
                            onClose={closeDocument}
                          />
                        ) : (
                          <RunResults
                            review={resultBundle?.criteria.review}
                            session={session}
                            headed={false}
                            embedded
                            selectedId={result ?? null}
                            onSelect={(id) => setSearch({ result: id })}
                            {...(previewUrl ? { previewUrl } : {})}
                          />
                        )
                      ) : null}
                    </section>
                  ),
                }}
                views={[
                  {
                    id: 'summary',
                    label: m('overview'),
                    testId: 'run-summary-tab',
                    render: () => (
                      <RunSummary
                        stateShown={!operable && search.atSeq === undefined}
                        evidence={evidence}
                        said={said}
                        hasWords={hasWords}
                        previewQuestion={previewQuestion}
                        bundle={resultBundle}
                        handoff={
                          shown?.providerHandoff ? (
                            <ProviderHandoff runId={runId} record={shown.providerHandoff} />
                          ) : null
                        }
                        onReviewChanges={reviewChanges}
                        trace={readTrace()}
                        projection={shown}
                        events={shownEvents}
                        snapshot={snapshot}
                        prices={prices}
                        {...(replayRecord ? { replayAt: Date.parse(replayRecord.recordedAt) } : {})}
                        selectedExecution={execution}
                        selectedCall={sideShown ? call : null}
                        onSelectExecution={chooseExecution}
                        onSelectCall={chooseCall}
                        onOpenUsage={() => openInfo('usage')}
                      >
                        <RecordedPlan session={session} />
                      </RunSummary>
                    ),
                  },
                  {
                    id: 'waterfall',
                    label: m('time'),
                    render: () => (
                      <RunSummary
                        waterfall
                        evidence={evidence}
                        trace={readTrace()}
                        projection={shown}
                        events={shownEvents}
                        snapshot={snapshot}
                        replayAt={replayRecord ? Date.parse(replayRecord.recordedAt) : undefined}
                        selectedExecution={execution}
                        selectedCall={sideShown ? call : null}
                        onSelectExecution={chooseExecution}
                        onSelectCall={chooseCall}
                        onOpenUsage={() => openInfo('usage')}
                      />
                    ),
                  },
                  {
                    id: 'graph',
                    available: related,
                    label: m('graph'),
                    render: () => (
                      <RunCanvas
                        session={session}
                        {...(workspaces
                          ? {
                              loadExternalAgentDetail: (id, executionId, agent) =>
                                workspaces.externalAgentDetail(id, executionId, agent),
                            }
                          : {})}
                        display={graphDisplay}
                        onDisplayChange={setGraphChoice}
                        onFitWidthZoom={fitZoomed}
                        selectedNodeId={highlightedNode}
                        onSelectNode={(id) => setSelectedNodeId(id)}
                        renderNodePreview={(nodeId, { close, trigger: origin, callerId }) =>
                          shown ? (
                            <NodeExecutions
                              previewQuestion={previewQuestion}
                              projection={shown}
                              snapshot={snapshot}
                              nodeId={nodeId}
                              callerId={callerId}
                              agent={graph.nodes.find((node) => node.id === nodeId)}
                              trace={readTrace()}
                              selectedExecutionId={execution ?? null}
                              preview
                              onChoose={(id) => {
                                close();
                                chooseExecution(id, origin);
                              }}
                              onOpenArtifact={(id) => {
                                close();
                                openArtifact(id, origin);
                              }}
                              onShowAll={() => {
                                close();
                                rememberTrigger(origin);
                                setListed({ nodeId, ...(callerId ? { callerId } : {}) });
                                setSelectedNodeId(nodeId);
                                setPanel('selection');
                                setDetail('overview');
                                setSearch({
                                  execution: undefined,
                                  artifact: undefined,
                                  result: undefined,
                                  view: undefined,
                                });
                                requestAnimationFrame(() =>
                                  detailPane.current?.focus({ preventScroll: true }),
                                );
                              }}
                            />
                          ) : null
                        }
                      />
                    ),
                  },
                  ...(['agents', 'tasks'] as const).map((group) => ({
                    id: group === 'tasks' ? 'time-tasks' : 'time',
                    secondary: true,
                    label: group === 'agents' ? m('byAgent') : m('byTask'),
                    render: () => (
                      <RunTimeChart
                        events={shownEvents}
                        projection={shown}
                        snapshot={snapshot}
                        group={group}
                        {...(replayRecord ? { replayAt: Date.parse(replayRecord.recordedAt) } : {})}
                        selected={execution}
                        onSelect={chooseExecution}
                      />
                    ),
                  })),
                  {
                    id: 'events',
                    secondary: true,
                    label: `${m('events')} ${events.length}`,
                    render: () => (
                      <RunDisplayProvider>
                        <Timeline
                          session={session}
                          fill
                          headed={false}
                          cursorSeq={past ? search.atSeq : undefined}
                          selectedSeq={eventSeq}
                          onSelectSeq={(seq) => {
                            if (search.event && seq !== eventSeq)
                              setSearch({ event: undefined }, { replace: true });
                          }}
                          onViewAt={viewAt}
                          onOpenExecution={(id) => chooseExecution(id)}
                        />
                      </RunDisplayProvider>
                    ),
                  },
                  {
                    id: 'results',
                    available: documentOpen || !!separateResults?.defaultId,
                    label: m('results'),
                    render: () => (
                      <RunResultVersions
                        session={session}
                        onOpenResult={openResult}
                        onOpenArtifact={openArtifact}
                      />
                    ),
                  },
                ]}
              />
            </RunDisplayProvider>
          </Main>
        </div>
        <aside
          ref={detailPane}
          data-testid="run-side"
          hidden={!sideShown}
          tabIndex={-1}
          aria-label={m('details')}
          className={
            'min-h-0 overflow-auto p-4 outline-none ' +
            (wide ? 'w-[360px] shrink-0 border-l border-border' : 'min-w-0 flex-1')
          }
        >
          {/* One column the panel's width: an open part wraps or scrolls in it, never widens it. */}
          <div className="grid grid-cols-1 gap-4">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h2
                  className="truncate text-subtitle"
                  style={{ fontVariationSettings: fontWeights.semibold }}
                >
                  {panel === 'run' ? (
                    m('runInfo')
                  ) : panel === 'call' && call ? (
                    <>
                      {nameCall(call, Boolean(callTarget), callAction)}
                      {callTarget ? (
                        <code className="ml-2 text-body">{callTarget.split('\n')[0]}</code>
                      ) : null}
                    </>
                  ) : (
                    (selected?.nodeLabel ?? listedLabel ?? m('details'))
                  )}
                </h2>
                {panel === 'selection' && execution && shown?.executions[execution] ? (
                  <div className="text-caption text-muted-foreground">
                    <ExecutionIdentity projection={shown} executionId={execution} />
                  </div>
                ) : null}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {showSummary && onOpenTrace && (panel === 'call' || panel === 'selection') ? (
                  <Button
                    variant="tertiary"
                    onClick={() => {
                      setView(panel === 'call' ? 'waterfall' : 'summary');
                      onOpenTrace();
                    }}
                  >
                    {summary('openTrace')}
                  </Button>
                ) : null}
                {!wide && sideShown ? replay : null}
                {closeDetails}
              </div>
            </div>
            <div>
              <RunDisplayProvider snapshot={past?.snapshot ?? null}>
                {execution && shown && !shown.executions[execution] ? (
                  past && projection?.executions[execution] ? (
                    <p role="status">{t('executionLater')}</p>
                  ) : (
                    <p role="alert">{t('executionMissing', { executionId: execution })}</p>
                  )
                ) : null}
                {listedNodeId && !execution && shown && panel === 'selection' ? (
                  <NodeExecutions
                    previewQuestion={previewQuestion}
                    projection={shown}
                    snapshot={snapshot}
                    nodeId={listedNodeId}
                    callerId={listed?.callerId}
                    agent={graph.nodes.find((node) => node.id === listedNodeId)}
                    trace={readTrace()}
                    selectedExecutionId={execution ?? null}
                    onChoose={(id) => chooseExecution(id, trigger.current)}
                  />
                ) : null}
                {panel === 'run' ? (
                  <Tabs value={detail} onValueChange={setDetail} className="mt-3">
                    <div className="overflow-x-auto">
                      <TabsList aria-label={m('details')}>
                        {['overview', 'usage'].map((value) => (
                          <TabItem key={value} value={value} label={m(value)} />
                        ))}
                      </TabsList>
                    </div>
                    <TabPanel value="overview" keepMounted className="space-y-3 pt-3">
                      <RunFacts
                        session={session}
                        snapshot={snapshot}
                        request={request}
                        beside={operable}
                        modelRequestsUnobserved={
                          evidence?.levels.modelRequests.level === 'unobserved'
                        }
                      />
                      {past || !sharedState ? null : (
                        <ObservationLine observation={sharedState} data-run-info="reads" />
                      )}
                      {/* Run info's parts open independently, as one kind of row. */}
                      <Accordion
                        type="multiple"
                        className="w-full"
                        value={infoOpen}
                        onValueChange={setInfoOpen}
                      >
                        <RunCriteria
                          earlierReviews={resultBundle?.criteria.earlierReviews}
                          review={resultBundle?.criteria.review}
                          session={session}
                          sessionId={sessionId}
                          onOpenArtifact={openArtifact}
                        />
                        <AccordionItem value="tasks">
                          <AccordionTrigger>{t('tabs.tasks')}</AccordionTrigger>
                          <AccordionContent>
                            <TaskBoard session={session} onOpenArtifact={openArtifact} />
                          </AccordionContent>
                        </AccordionItem>
                        {Object.keys(shown?.questions ?? {}).length ? (
                          <AccordionItem value="questions">
                            <AccordionTrigger>{t('tabs.questions')}</AccordionTrigger>
                            <AccordionContent>
                              <QuestionsPanel session={session} onOpenArtifact={openArtifact} />
                            </AccordionContent>
                          </AccordionItem>
                        ) : null}
                        {past || !evidence || sharedState ? null : (
                          <>
                            <AccordionItem value="reads" data-run-info="reads">
                              <AccordionTrigger>
                                {observation(
                                  evidence.reported?.writes
                                    ? 'sections.fileActivity'
                                    : 'sections.reads',
                                )}
                              </AccordionTrigger>
                              <AccordionContent>
                                <ObservedReads evidence={evidence} />
                              </AccordionContent>
                            </AccordionItem>
                            <AccordionItem value="commands" data-run-info="commands">
                              <AccordionTrigger>
                                {observation('sections.commands')}
                              </AccordionTrigger>
                              <AccordionContent>
                                <ObservedCommands
                                  evidence={evidence}
                                  {...(openCall && projection
                                    ? {
                                        callOf: (command) =>
                                          commandCall(projection.toolCalls, command),
                                        onOpenCall: openCall,
                                      }
                                    : {})}
                                />
                              </AccordionContent>
                            </AccordionItem>
                          </>
                        )}
                        {past ? null : (
                          <>
                            <RunStatusCards
                              session={session}
                              sessionId={sessionId}
                              executionId={null}
                            />
                          </>
                        )}
                      </Accordion>
                    </TabPanel>
                    <TabPanel value="usage" keepMounted className="space-y-3 pt-3" data-run-usage>
                      <UsageInspector session={session} prices={prices} headed={false} />
                    </TabPanel>
                  </Tabs>
                ) : null}
                {panel === 'call' && !unfolded ? callDetail : null}
                {panel === 'selection' && selectedExecution?.purpose === 'advisor' && shown ? (
                  <ConsultationDetail
                    session={session}
                    projection={shown}
                    execution={selectedExecution}
                    caller={
                      selectedExecution.parentExecutionId
                        ? executionLabel(shown, selectedExecution.parentExecutionId, nameOf)
                        : null
                    }
                    step={readTrace()?.steps.find((step) => step.executionId === execution)}
                    readable={readableOutput}
                    releasedAt={releasedAt}
                  />
                ) : null}
                {panel === 'selection' && selected && sessionId && !past ? (
                  <ExecutionEvidence
                    session={session}
                    sessionId={sessionId}
                    executionId={selected.executionId}
                    onOpenArtifact={openArtifact}
                  />
                ) : null}
                {panel === 'selection' && (failedError || failedTools.length) ? (
                  <section
                    aria-label={m('failedSteps')}
                    data-testid="execution-failure"
                    className="mt-4 grid gap-2"
                  >
                    {failedError ? <FailureNotice message={failedError} open /> : null}
                    {failedTools.map((call) => (
                      <div key={call.toolCallId} data-testid={`failed-step-${call.toolCallId}`}>
                        <p
                          className="text-caption"
                          style={{ fontVariationSettings: fontWeights.semibold }}
                        >
                          {call.name}
                        </p>
                        <FailureNotice code={call.errorCode} message={call.reason ?? ''} />
                      </div>
                    ))}
                  </section>
                ) : null}
                {panel === 'selection' && selected ? (
                  <div className="mt-4 grid gap-4">
                    {past ? null : (
                      <ExecutionContext session={session} executionId={selected.executionId} />
                    )}
                    <section aria-label={m('calls')} className="-mx-4 grid">
                      <ExecutionTranscript
                        compact={selectedExecution?.purpose === 'advisor'}
                        session={session}
                        executionId={selected.executionId}
                        onOpenArtifact={openArtifact}
                        failureShown={Boolean(failedError)}
                        releasedAt={releasedAt}
                        onTimePoint={viewAt}
                        {...(openCall
                          ? {
                              callChanges: (toolCallId: string) =>
                                callChanges(shown?.toolCalls[toolCallId], evidence),
                              onOpenCall: openCall,
                            }
                          : {})}
                        {...(workspaces
                          ? {
                              readContext: (checkpointId: string) =>
                                workspaces.runtimeCheckpointContext(runId, checkpointId),
                            }
                          : {})}
                        {...(harnesses
                          ? {
                              readSkillBody: (key) =>
                                harnesses
                                  .readEntry({ ...key, kind: 'skill' })
                                  .then((entry) => entry.content),
                            }
                          : {})}
                      />
                    </section>
                  </div>
                ) : null}
              </RunDisplayProvider>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}

/**
 * Start with the list if fitting the map across the stage shrinks its 14px labels below 10px.
 */
const READABLE_MAP_ZOOM = 10 / 14;

/** A compact, bounded run heading; optional diagnostics belong to the run inspector. */
function RunHeader({
  viewingPast,
  recoveryLine,
  session,
  snapshot,
  request,
  lead,
  operable = false,
  waiting = 0,
  onRespond,
  onOpenExecution,
}: {
  viewingPast: boolean;
  recoveryLine: ReactNode;
  session: RunSessionStore;
  snapshot: RunSnapshot;
  request: string | null;
  /** What the caller puts at the end of the title's line. */
  lead?: ReactNode;
  /**
   * Beside an operable conversation: the head keeps only what the conversation does not say
   * (an open question or the reason a run failed), and is not there
   * without any (features/execution-monitor.md).
   */
  operable?: boolean;
  /** Questions and approvals waiting for the person; the status becomes the way to them. */
  waiting?: number;
  onRespond?: () => void;
  /** Opens an execution's detail: a failed run's one way to the execution that failed. */
  onOpenExecution?: (executionId: string) => void;
}) {
  const t = useTranslations('RunPage');
  const m = useTranslations('RunMonitor');
  const tp = useTranslations('Presence');
  const nameOf = useAgentName(snapshot);
  const projection = useRunDisplay(session, (s) => s.projection);
  const events = useRunDisplay(session, (s) => s.events);
  if (!projection) return null;
  // The run's state, as every screen says it (docs/specs/features/presence.md): every open
  // request once, by the order the record holds them.
  const presence = projectionPresence(projection, events);
  // A failed run says why beside its state, in Run info's words, and leads to what failed. With
  // one agent, "{agent} failed" only restates the state chip, so it is left out.
  const failed = presence.kind === 'failed';
  const failedExecution = failed ? failedExecutionId(projection) : null;
  const soleAgent =
    new Set(
      Object.values(projection.executions)
        .filter((execution) => execution.purpose !== 'advisor')
        .map((execution) => execution.taskId),
    ).size <= 1;
  const endReason =
    projection.statusReason &&
    !(soleAgent && projection.statusReason.split(': ')[0] === 'execution_failed')
      ? projection.statusReason
      : null;
  const labelOf = nameOf;
  const title = request ?? snapshot.authoredRequest ?? snapshot.input.brief;
  const failure =
    failed && (endReason || (failedExecution && onOpenExecution)) ? (
      <div className="flex min-w-0 items-center gap-2 @max-[44rem]/run-head:flex-1">
        {endReason ? (
          <span
            data-testid="run-end-reason"
            className="min-w-0 truncate text-caption text-muted-foreground"
          >
            <RunReason code={endReason} nodeLabel={labelOf} />
          </span>
        ) : null}
        {failedExecution && onOpenExecution ? (
          <Button
            variant="tertiary"
            size="compact"
            className="shrink-0"
            onClick={() => onOpenExecution(failedExecution)}
          >
            {m('openFailure')}
          </Button>
        ) : null}
      </div>
    ) : null;
  // While something waits the state is the way to respond. Beside an operable conversation,
  // which says the state, Respond keeps its own words only.
  const respond =
    waiting > 0 && onRespond ? (
      <Button
        variant="tertiary"
        tone="warning"
        size="compact"
        data-testid="run-respond"
        className="shrink-0"
        onClick={onRespond}
      >
        {operable ? null : (
          <>
            <span data-presence-label={`run:${projection.runId}`}>{tp(presence.labelKey)}</span> ·{' '}
          </>
        )}
        {m('respond', { count: waiting })}
      </Button>
    ) : null;
  if (operable) {
    // What the conversation's answer row and activity bar say (the request, the state, the clock)
    // is not said again.
    if (!respond && !failure && !recoveryLine) return null;
    return (
      <section
        data-testid="run-header"
        aria-label={t('summary')}
        className="@container/run-head max-h-[40%] shrink-0 overflow-auto border-b border-border px-4 py-2"
      >
        {respond || failure || recoveryLine ? (
          <div className="flex min-h-9 min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            {respond}
            {recoveryLine}
            {failure}
          </div>
        ) : null}
      </section>
    );
  }
  return (
    <section
      data-testid="run-header"
      aria-label={t('summary')}
      className="@container/run-head max-h-[40%] shrink-0 overflow-auto border-b border-border px-4 py-2"
    >
      <div className="flex min-h-9 min-w-0 items-center gap-x-3 gap-y-1 @max-[44rem]/run-head:flex-wrap">
        <div
          className={cn(
            'flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1',
            lead ? '@max-[44rem]/run-head:contents' : '@max-[44rem]/run-head:basis-full',
          )}
        >
          <h2
            title={title}
            tabIndex={-1}
            data-run-title
            className={cn(
              'line-clamp-2 min-w-[16ch] shrink whitespace-pre-line text-subtitle outline-none [overflow-wrap:anywhere]',
              lead && '@max-[44rem]/run-head:basis-full',
            )}
            style={{ fontVariationSettings: fontWeights.semibold }}
          >
            {title}
          </h2>
          <span className="inline-flex items-center gap-1.5 text-caption text-muted-foreground">
            {viewingPast ? m('timePoint.currentStatus') : null}
            <span aria-live="polite" data-testid="run-status" className="shrink-0">
              {respond ?? <PresenceBadge presence={presence} target={`run:${projection.runId}`} />}
            </span>
          </span>
          <span className="shrink-0 text-caption text-muted-foreground tabular-nums">
            <RunElapsed
              startedAt={projection.startedAt}
              endedAt={projection.endedAt}
              live={!TERMINAL_RUN_STATUSES.has(projection.status)}
            />
          </span>
        </div>
        {recoveryLine}
        {failure}
        {lead ? <div className="ml-auto min-w-0 max-w-full shrink-0">{lead}</div> : null}
      </div>
    </section>
  );
}

function RecordedPlan({ session }: { session: RunSessionStore }) {
  const projection = useRunDisplay(session, (s) => s.projection);
  const plans = projection?.workPlans;
  const main = Object.values(plans ?? {}).find(
    (ref) => projection?.executions[ref.executionId]?.purpose === 'main',
  );
  const { status } = useRunWorkPlan(session, main ?? primaryWorkPlan(plans));
  if (!projection || !plans || !Object.keys(plans).length) return null;
  if (!('plan' in status) || status.state !== 'ready') return <WorkPlanPanel session={session} />;
  return (
    <RunPlanStrip
      projection={projection}
      plan={status.plan}
      planCount={Object.keys(plans).length}
      allPlans={<WorkPlanPanel session={session} />}
    />
  );
}

function RunFacts({
  session,
  snapshot,
  request,
  beside,
  modelRequestsUnobserved,
}: {
  session: RunSessionStore;
  snapshot: RunSnapshot;
  request: string | null;
  beside: boolean;
  modelRequestsUnobserved: boolean;
}) {
  const t = useTranslations('RunPage');
  const tr = useTranslations('Run');
  const observation = useTranslations('Observation');
  const format = useFormatter();
  const projection = useRunDisplay(session, (s) => s.projection);
  const events = useRunDisplay(session, (s) => s.events);
  const labelOf = useAgentName(snapshot);
  if (!projection) return null;
  const executions = projection.executionOrder.flatMap((id) => projection.executions[id] ?? []);
  const kinds = executions.map((e) => ({ e, presence: executionViewPresence(e, projection) }));
  const working = [
    ...new Set(
      kinds
        .filter(({ presence }) => presence.kind === 'working' && !presence.detail)
        .map(({ e }) => labelOf(e.purpose, e.name)),
    ),
  ];
  const waiting = kinds.filter(({ presence }) => presence.detail || presence.need).length;
  const runKind = projectionPresence(projection).kind;
  const tasks = Object.values(projection.tasks);
  const calls = Object.values(projection.toolCalls);
  const requests = Object.values(projection.modelCalls);
  const inFlight = modelRequestsUnobserved ? 0 : requests.filter((c) => !c.finished).length;
  const ended = TERMINAL_RUN_STATUSES.has(projection.status);
  const facts = [
    projection.startedFrom ? (
      <span key="from">
        {t('startedFrom')}:{' '}
        <Link
          to="/runs/$runId"
          params={{ runId: projection.startedFrom.runId }}
          search={{ artifact: projection.startedFrom.artifactVersionId }}
          className={linkClass}
        >
          {t('startedFromLink', {
            name: projection.startedFrom.artifactVersionId,
            runId: projection.startedFrom.runId,
          })}
        </Link>
      </span>
    ) : null,
    projection.statusReason ? (
      <span key="reason">
        {tr('reasonPrefix')} <RunReason code={projection.statusReason} nodeLabel={labelOf} />
      </span>
    ) : null,
  ];
  // What is still moving; an ended run keeps only requests whose end was never confirmed.
  const progress = [
    runKind === 'stopping' ? (
      <span key="working">{t('cancelling')}</span>
    ) : ended ? null : working.length ? (
      <span key="working">{t('working', { labels: working.join(', ') })}</span>
    ) : inFlight || waiting || runKind === 'paused' ? null : (
      <span key="working">{t('starting')}</span>
    ),
    waiting ? <span key="waiting">{t('waitingExecutions', { count: waiting })}</span> : null,
    inFlight ? (
      <span key="requests">
        {t(ended || runKind === 'stopping' ? 'unconfirmedRequests' : 'requests', {
          count: inFlight,
        })}
      </span>
    ) : null,
  ];
  const marks = toolMarks(calls.map((call) => call.name));
  return (
    <div data-testid="run-facts" className="grid gap-3 text-caption text-muted-foreground">
      {request ? (
        <p title={request} className="line-clamp-6 whitespace-pre-wrap [overflow-wrap:anywhere]">
          {request}
        </p>
      ) : null}
      <div data-run-meta className="flex flex-wrap items-center gap-2">
        {snapshot.round > 1 ? <span>{tr('round', { no: snapshot.round })}</span> : null}
        {projection.startedAt ? (
          <time dateTime={projection.startedAt}>
            {format.dateTime(new Date(projection.startedAt), {
              month: 'short',
              day: 'numeric',
              hour: 'numeric',
              minute: '2-digit',
            })}
          </time>
        ) : null}
        <details className="min-w-0">
          <summary className="cursor-pointer">{t('runId')}</summary>
          <div className="flex items-center gap-1">
            <span className="break-all font-mono">{projection.runId}</span>
            <CopyRunId runId={projection.runId} />
          </div>
        </details>
      </div>
      {marks.length ? <ToolStack tools={marks} max={5} size={20} /> : null}
      <p data-run-stats className="flex flex-wrap items-center gap-2 tabular-nums">
        <span>
          {t('stats.tasks', {
            done: tasks.filter((task) => task.status === 'completed').length,
            total: tasks.length,
          })}
        </span>
        <span>{t('stats.toolCalls', { count: calls.length })}</span>
        <span>
          {modelRequestsUnobserved
            ? `${observation('modelRequests')} ${observation('unobserved')}`
            : t('stats.modelRequests', { count: requests.length })}
        </span>
      </p>
      {beside ? null : <RunPermission events={events} className="text-foreground" />}
      <MetaLine items={progress} />
      <MetaLine items={facts} />
    </div>
  );
}

/** Copies the run's id; the icon turns into a check once it is on the clipboard. */
function CopyRunId({ runId }: { runId: string }) {
  const t = useTranslations('RunPage');
  const [copied, setCopied] = useState(false);
  return (
    <>
      <Button
        variant="ghost"
        size="icon"
        aria-label={t('copyRunId')}
        onClick={() =>
          void navigator.clipboard?.writeText(runId).then(
            () => setCopied(true),
            () => setCopied(false),
          )
        }
      >
        {copied ? <Check /> : <Copy />}
      </Button>
      <span role="status" className="sr-only">
        {copied ? t('runIdCopied') : ''}
      </span>
    </>
  );
}

/** Caption-sized facts separated by the kit's meta dot; empty entries are skipped. */
function MetaLine({ items }: { items: ReactNode[] }) {
  const shown = items.filter(Boolean);
  if (!shown.length) return null;
  return (
    <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-caption text-muted-foreground">
      {shown.map((item, index) => (
        <Fragment key={(item as ReactElement).key ?? index}>
          {index > 0 ? <MetaDot /> : null}
          {item}
        </Fragment>
      ))}
    </p>
  );
}

/**
 * Run time as a clock. It ticks only while the latest view of a live run is shown; a past
 * record without an observed end shows no clock rather than one running to the present.
 */
function RunElapsed({
  startedAt,
  endedAt,
  live,
  lead,
}: {
  startedAt: string | null;
  endedAt: string | null;
  live: boolean;
  /** Shown before the clock, only when there is one. */
  lead?: ReactNode;
}) {
  const t = useTranslations('RunPage');
  const span = useSpanText();
  const now = useNow(1000, live && startedAt !== null);
  if (!startedAt) return null;
  const end = endedAt ? Date.parse(endedAt) : live ? now : null;
  if (end === null) return null;
  const elapsed = end - Date.parse(startedAt);
  const clock = endedAt ? span(elapsed) : formatClock(elapsed);
  return (
    <>
      {lead}
      <span className="tabular-nums">
        <span className="sr-only">{t('elapsed')} </span>
        {clock}
      </span>
    </>
  );
}

function ExecutionIdentity({
  projection,
  executionId,
}: {
  projection: RunProjection;
  executionId: string;
}) {
  const t = useTranslations('Run');
  const commands = useTranslations('RunCommands');
  const advice = useTranslations('Advice');
  const execution = projection.executions[executionId];
  if (!execution) return null;
  if (execution.purpose === 'advisor') {
    const number = consultationNumbers(projection).get(executionId);
    if (number) return <span title={executionId}>{advice('request', { number })}</span>;
  }
  const number = projection.executionOrder.indexOf(executionId) + 1;
  const round = projection.round;
  const parts = [
    number ? commands('executionNumber', { number }) : executionId,
    ...(round > 1 ? [t('round', { no: round })] : []),
    t('attempt', { no: execution.attemptNo }),
  ];
  return <span title={executionId}>{parts.join(' · ')}</span>;
}

/** Exact executions of one observed agent, either a quick list or its complete inspector. */
function NodeExecutions({
  previewQuestion,
  projection,
  snapshot,
  nodeId,
  callerId,
  agent,
  trace,
  selectedExecutionId,
  onChoose,
  preview = false,
  onShowAll,
  onOpenArtifact,
}: {
  projection: RunProjection;
  snapshot: RunSnapshot;
  nodeId: string;
  callerId: string | undefined;
  agent: RunAgentGraphNode | undefined;
  trace: RunTrace | null;
  selectedExecutionId: string | null;
  previewQuestion: (ref: string) => ReactNode;
  onChoose: (executionId: string) => void;
  preview?: boolean;
  onShowAll?: () => void;
  onOpenArtifact?: (artifactVersionId: string) => void;
}) {
  const t = useTranslations('RunPage');
  const m = useTranslations('RunMonitor');
  const results = useTranslations('Results');
  const identityPrefix = useId();
  const nameOf = useAgentName(snapshot);
  const advice = useTranslations('Advice');
  const label = taskLabel(projection, nodeId, nameOf);
  const numbers = agent?.sessionAdvisor ? consultationNumbers(projection) : null;
  const summary = useTranslations('RunSummary');
  const span = useSpanText();
  const ids = (agent?.executionIds ?? []).filter((id) => {
    if (!callerId) return true;
    const parent = projection.executions[id]?.parentExecutionId;
    return parent && projection.executions[parent]?.taskId === callerId;
  });
  const runEnded = TERMINAL_RUN_STATUSES.has(projection.status);
  const isActive = (id: string) => {
    const execution = projection.executions[id];
    return !!execution && !runEnded && !TERMINAL_EXECUTION_STATUSES.has(execution.status);
  };
  const visibleIds = preview
    ? agent?.sessionAdvisor
      ? ids.slice(0, 3)
      : [...ids]
          .reverse()
          .sort((a, b) => Number(isActive(b)) - Number(isActive(a)))
          .slice(0, 3)
    : ids;
  return (
    <section
      aria-label={t('nodeExecutions', { label })}
      className="flex flex-col gap-2 text-caption"
    >
      {ids.length === 0 ? <p className="text-muted-foreground">{t('noNodeExecutions')}</p> : null}
      {callerId ? (
        <span className="px-2 text-muted-foreground">
          {advice('from', { caller: taskLabel(projection, callerId, nameOf) })}
        </span>
      ) : null}
      <ul className="flex flex-col divide-y divide-border">
        {visibleIds.map((id, index) => {
          const e = projection.executions[id];
          if (!e) return null;
          const identityId = `${identityPrefix}-${id}`;
          const step = trace?.steps.find((item) => item.executionId === id);
          if (agent?.sessionAdvisor) {
            const caller =
              !callerId && e.parentExecutionId
                ? executionLabel(projection, e.parentExecutionId, nameOf)
                : null;
            return (
              <ConsultationRow
                previewQuestion={previewQuestion}
                key={id}
                id={id}
                step={step}
                number={numbers?.get(id) ?? index + 1}
                caller={caller}
                projection={projection}
                selected={selectedExecutionId}
                onChoose={onChoose}
              />
            );
          }
          const artifacts = Object.values(projection.artifacts).filter(
            (artifact) =>
              artifact.authorExecutionId === id &&
              !isConversationAnswer(projection, artifact.artifactVersionId),
          );
          const calls = preview ? step?.calls : undefined;
          const models = calls?.filter((call) => call.kind === 'model').length;
          const tools = calls?.filter((call) => call.kind === 'tool').length;
          const metrics =
            preview && step
              ? [
                  step.finished ? span(step.endMs - step.startMs) : null,
                  models
                    ? t(
                        projection.mode === 'mock'
                          ? 'stats.simulatedRequests'
                          : 'stats.modelRequests',
                        { count: models },
                      )
                    : null,
                  tools ? t('stats.toolCalls', { count: tools }) : null,
                  step.failedCalls ? summary('failedCalls', { count: step.failedCalls }) : null,
                ]
                  .filter(Boolean)
                  .join(' · ')
              : null;
          const latest = artifacts.at(-1);
          const readable = artifacts
            .filter((artifact) => canReadArtifactBody(projection, artifact.artifactVersionId))
            .at(-1);
          return (
            <li key={id} data-execution-id={id} className="grid gap-1 px-2 py-2">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 break-words">
                  {latest ? (
                    readable?.artifactVersionId === latest.artifactVersionId && onOpenArtifact ? (
                      <Button
                        variant="ghost"
                        className="max-w-full justify-start whitespace-normal text-left"
                        aria-describedby={identityId}
                        onClick={() => onOpenArtifact(latest.artifactVersionId)}
                      >
                        {results('itemName', { name: latest.name, version: latest.version })}
                      </Button>
                    ) : (
                      <div style={{ fontVariationSettings: fontWeights.semibold }}>
                        {results('itemName', { name: latest.name, version: latest.version })}
                      </div>
                    )
                  ) : null}
                  <div id={identityId}>
                    <ExecutionIdentity projection={projection} executionId={id} />
                  </div>
                </div>
                <PresenceBadge
                  presence={executionViewPresence(e, projection)}
                  target={`execution:${id}`}
                />
              </div>
              {metrics ? <p className="text-muted-foreground tabular-nums">{metrics}</p> : null}
              <div className="flex flex-wrap gap-1">
                <Button
                  variant="ghost"
                  aria-pressed={id === selectedExecutionId}
                  aria-describedby={identityId}
                  onClick={() => onChoose(id)}
                >
                  {m('details')}
                </Button>
                {readable &&
                readable.artifactVersionId !== latest?.artifactVersionId &&
                onOpenArtifact ? (
                  <Button
                    variant="ghost"
                    aria-describedby={identityId}
                    onClick={() => onOpenArtifact(readable.artifactVersionId)}
                  >
                    {results('itemName', { name: readable.name, version: readable.version })}
                  </Button>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
      {preview && ids.length > visibleIds.length ? (
        <Button variant="ghost" className="justify-start" onClick={onShowAll}>
          {agent?.sessionAdvisor ? advice('all') : t('allExecutions')} · {ids.length}
        </Button>
      ) : null}
    </section>
  );
}

function executionLabel(
  projection: RunProjection,
  id: string,
  nameOf: ReturnType<typeof useAgentName>,
) {
  const execution = projection.executions[id];
  return execution ? taskLabel(projection, execution.taskId, nameOf) : null;
}

function taskLabel(
  projection: RunProjection,
  taskId: string,
  nameOf: ReturnType<typeof useAgentName>,
) {
  const task = projection.tasks[taskId];
  const source =
    task ?? Object.values(projection.executions).find((execution) => execution.taskId === taskId);
  return source?.purpose === 'advisor'
    ? nameOf('advisor')
    : (task?.label ?? (source ? nameOf(source.purpose, source.name) : taskId));
}
