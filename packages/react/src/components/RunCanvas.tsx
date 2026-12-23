import { type ExternalAgentDetail, TERMINAL_RUN_STATUSES } from '@corral/contracts';
import { pendingInteractions, type RunProjection } from '@corral/core';
import { motion, useReducedMotion } from 'motion/react';
import {
  type CSSProperties,
  type ReactElement,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useTranslations } from 'use-intl';
import { useStore } from 'zustand';
import { ArrowDown, ArrowRight, ArrowUp, GitBranch, Repeat2, X } from '../icons.ts';
import { useShape } from '../lib/shape-context.tsx';
import { spring } from '../lib/springs.ts';
import { cn } from '../lib/utils.ts';
import {
  buildRunAgentGraph,
  type RunAgentGraph,
  type RunAgentGraphNode,
} from '../run/agent-graph.ts';
import {
  type AgentGraphPosition,
  layoutRunAgents,
  workBranches,
} from '../run/agent-graph-layout.ts';
import { type AgentGraphRoute, TILE } from '../run/agent-graph-routes.ts';
import {
  type ObservedAgentModel,
  observedAgentModels,
  useModelDisplayName,
} from '../run/agent-models.ts';
import { type RunDisplaySnapshot, useRunDisplay, useRunDisplayPast } from '../run/display.tsx';
import { reportedRoutes } from '../run/reported-graph.ts';
import type { NodeRunStatus } from '../run/selectors.ts';
import type { RunSessionStore } from '../run/session.ts';
import {
  type Bounds,
  type FitRule,
  outsideViewport,
  useGraphViewport,
  ZoomControls,
} from './GraphViewport.tsx';
import {
  AgentCard,
  AgentGraphNode,
  type AgentMark,
  type AgentStatus,
  Button,
  focusRingInset,
  fontWeights,
  Popover,
  PopoverClose,
  PopoverCreateHandle,
  PopoverPopup,
  PopoverTitle,
  PopoverTrigger,
  ScrollArea,
  SectionLabel,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  toneColor,
} from './index.ts';
import { type AgentPresentation, RunAgentList } from './RunAgentList.tsx';
import { type Edge, EdgeLegend, RunGraphEdges, useGraphEdges } from './RunGraphEdges.tsx';

/**
 * A fit frames the agents with a margin and may enlarge a small run, so four agents read large
 * while twenty still fit (down to the stage's smallest zoom).
 */
export const RUN_GRAPH_FIT: FitRule = { padding: 40, maxZoom: 1.065 };
/** Room above a mark for its breathing halo and selected scale. */
const HALO = 8;

/** An answer owed reads as the glossary's Waiting for you, short enough for a node's line. */
const waitingWords = {
  answer: 'waiting',
  approval: 'waiting_approval',
  you: 'waiting',
} as const satisfies Record<Awaited, string>;

/** The quick view's size on screen, px: the kit's medium popover and a typical height. */
const QUICK_VIEW = { width: 320, height: 260, gap: 6 } as const;
type QuickViewSide = 'right' | 'left' | 'bottom' | 'top';

/**
 * The side of an agent its quick view opens on: the first, from the right, where it hides no
 * other agent's mark, so the next agent stays one click away. Crowded on every side, right.
 */
export function quickViewSide(
  id: string,
  positions: ReadonlyMap<string, AgentGraphPosition>,
  zoom: number,
): QuickViewSide {
  const at = positions.get(id);
  if (!at) return 'right';
  const w = TILE.halfWidth * zoom;
  const h = TILE.halfHeight * zoom;
  const { width, height, gap } = QUICK_VIEW;
  const x = at.x * zoom;
  const y = at.y * zoom;
  const areas: [QuickViewSide, number, number, number, number][] = [
    ['right', x + w + gap, x + w + gap + width, y - h, y - h + height],
    ['left', x - w - gap - width, x - w - gap, y - h, y - h + height],
    ['bottom', x - w, x - w + width, y + h + gap, y + h + gap + height],
    ['top', x - w, x - w + width, y - h - gap - height, y - h - gap],
  ];
  const others = [...positions].filter(([other]) => other !== id).map(([, p]) => p);
  const free = areas.find(([, x0, x1, y0, y1]) =>
    others.every(
      (p) =>
        p.x * zoom + w <= x0 ||
        p.x * zoom - w >= x1 ||
        p.y * zoom + h <= y0 ||
        p.y * zoom - h >= y1,
    ),
  );
  return free?.[0] ?? 'right';
}

function kitStatus(status: NodeRunStatus): AgentStatus {
  if (['active', 'model', 'tool', 'finalizing'].includes(status)) return 'running';
  if (status === 'done') return 'done';
  if (status === 'failed') return 'failed';
  if (['cancelled', 'paused', 'pausing', 'cancelling'].includes(status)) return 'stopped';
  if (status === 'waiting_approval') return 'waiting';
  return 'queued';
}

function providerMark(provider: string | null | undefined): AgentMark | undefined {
  if (!provider) return undefined;
  if (provider.startsWith('anthropic')) return 'claude';
  if (provider.startsWith('openai')) return 'openai';
  if (provider.startsWith('google') || provider.startsWith('gemini')) return 'gemini';
  if (provider.startsWith('mistral')) return 'mistral';
  return undefined;
}

function graphBounds(
  positions: Iterable<AgentGraphPosition>,
  paths?: Iterable<AgentGraphRoute>,
): Bounds | null {
  const points = [...positions];
  if (!points.length) return null;
  const bounds = {
    minX: Math.min(...points.map((p) => p.x)) - TILE.halfWidth,
    maxX: Math.max(...points.map((p) => p.x)) + TILE.halfWidth,
    minY: Math.min(...points.map((p) => p.y)) - (TILE.halfHeight + HALO),
    maxY: Math.max(...points.map((p) => p.y)) + TILE.halfHeight + HALO,
  };
  if (paths)
    for (const { label } of paths) {
      bounds.minX = Math.min(bounds.minX, label.x - 56);
      bounds.maxX = Math.max(bounds.maxX, label.x + 56);
      bounds.minY = Math.min(bounds.minY, label.y - 16);
      bounds.maxY = Math.max(bounds.maxY, label.y + 16);
    }
  return bounds;
}

/** What an agent waiting on the person waits for: an answer, an approval, or both kinds. */
type Awaited = 'answer' | 'approval' | 'you';

interface GraphSnapshot {
  graph: RunAgentGraph;
  models: Record<string, ObservedAgentModel[]>;
  tools: Record<string, number>;
  ended: boolean;
  awaiting: Record<string, Awaited>;
}

/** For each waiting agent, what the person owes it, from the run's pending interactions. */
function awaitingOf(
  graph: RunAgentGraph,
  projection: RunProjection | null,
  events: RunDisplaySnapshot['events'],
): Record<string, Awaited> {
  const waiting = graph.nodes.filter((node) => node.summary.status === 'waiting_approval');
  if (!projection || !waiting.length) return {};
  const kinds = new Map<string, Set<Awaited>>();
  for (const item of pendingInteractions(events, projection)) {
    const executionId =
      item.kind === 'approval' ? item.approval.tool?.executionId : item.event.payload.executionId;
    const nodeId = executionId ? projection.executions[executionId]?.taskId : undefined;
    if (!nodeId) continue;
    const kind: Awaited =
      item.kind === 'approval' ? 'approval' : item.kind === 'question' ? 'answer' : 'you';
    kinds.set(nodeId, (kinds.get(nodeId) ?? new Set()).add(kind));
  }
  return Object.fromEntries(
    waiting.map((node) => {
      const own = kinds.get(node.id);
      return [node.id, own?.size === 1 ? ([...own][0] as Awaited) : 'you'];
    }),
  );
}

function summarizeAgents(
  graph: RunAgentGraph,
  nameOf: (id: string) => string,
  t: ReturnType<typeof useTranslations<'RunCanvas'>>,
) {
  const outgoingByNode = Map.groupBy(graph.relations, (edge) => edge.source);
  const incomingByNode = Map.groupBy(graph.relations, (edge) => edge.target);
  return graph.nodes.map((node) => {
    const outgoing = outgoingByNode.get(node.id) ?? [];
    const incoming = incomingByNode.get(node.id) ?? [];
    const delegates = outgoing.filter(
      (edge) => edge.kind === 'delegate' && edge.source !== edge.target,
    );
    const spawned = outgoing.filter((edge) => edge.kind === 'spawn');
    const parent = incoming.find(
      (edge) => edge.source !== edge.target && (edge.kind === 'delegate' || edge.kind === 'spawn'),
    );
    const callers = incoming.filter((edge) => edge.kind === 'advice');
    const delivered = callers.reduce((n, r) => n + (r.returnedCount ?? 0), 0);
    const requests = outgoing.find((edge) => edge.kind === 'advice');
    const sent = outgoing.reduce((n, r) => n + (r.kind === 'message' ? r.count : 0), 0);
    const received = incoming.reduce((n, r) => n + (r.kind === 'message' ? r.count : 0), 0);
    const caption = [
      parent
        ? t(parent.kind === 'spawn' ? 'fork' : 'owner', { name: nameOf(parent.source) })
        : null,
      delegates.length ? t('assigned', { count: delegates.length }) : null,
      spawned.length ? t('spawned', { count: spawned.length }) : null,
      requests ? t('requested', { count: requests.count }) : null,
      callers.length ? t('callers', { count: callers.length }) : null,
      delivered ? t('delivered', { count: delivered }) : null,
      received ? t('received', { count: received }) : null,
    ]
      .filter(Boolean)
      .join(' · ');

    return {
      node,
      caption,
      sent,
      hasParent: !!parent || !!callers.length,
      hasChildren: !!delegates.length || !!spawned.length || !!requests,
    };
  });
}

function useMessageFocus() {
  const [pinned, pin] = useState<string | null>(null);
  const [preview, show] = useState<string | null>(null);
  const clear = useCallback(() => {
    pin(null);
    show(null);
  }, []);
  return {
    id: pinned ?? preview,
    clear,
    button: (id: string) => ({
      'aria-pressed': pinned === id,
      onFocus: () => show(id),
      onBlur: () => show(null),
      onMouseEnter: () => show(id),
      onMouseLeave: () => show(null),
      onClick: () => {
        show(null);
        pin(pinned === id ? null : id);
      },
    }),
  };
}

type ExternalPreview = {
  runId: string;
  nodeId: string;
  value: ExternalAgentDetail | 'loading' | 'unavailable';
};

function ReportedRelations({
  nodeId,
  edges,
  nameOf,
}: {
  nodeId: string;
  edges: Edge[];
  nameOf: (id: string) => string;
}) {
  const t = useTranslations('RunCanvas');
  const shape = useShape();
  const lineage = [];
  const peers = new Map<string, { sent?: number; received?: number }>();
  for (const edge of edges) {
    const outgoing = edge.source === nodeId;
    if (!outgoing && edge.target !== nodeId) continue;
    const peer = outgoing ? edge.target : edge.source;
    if (edge.reported === 'spawn') {
      const Icon = outgoing ? ArrowRight : GitBranch;
      lineage.push(
        <li key={edge.id} className="flex items-center gap-1.5 wrap-anywhere text-muted-foreground">
          <Icon aria-hidden className="size-3.5 shrink-0" />
          {t(outgoing ? 'startedChild' : 'fork', { name: nameOf(peer) })}
        </li>,
      );
    } else if (edge.reported === 'message' && edge.messageCount) {
      const counts = peers.get(peer) ?? {};
      counts[outgoing ? 'sent' : 'received'] = edge.messageCount;
      peers.set(peer, counts);
    }
  }
  return (
    <>
      {lineage.length ? <ul className="grid gap-1">{lineage}</ul> : null}
      {peers.size ? (
        <Table className="text-caption">
          <caption className="pb-1">
            <SectionLabel>{t('peerMessages')}</SectionLabel>
          </caption>
          <TableBody>
            {[...peers].map(([peer, counts]) => (
              <TableRow key={peer} className="*:border-b-0">
                <TableHead scope="row" className="p-0 wrap-anywhere">
                  {nameOf(peer)}
                </TableHead>
                {(['sent', 'received'] as const).map((direction) => {
                  const count = counts[direction];
                  const Icon = direction === 'sent' ? ArrowUp : ArrowDown;
                  const label = count && t(direction, { count });
                  return (
                    <TableCell key={direction} className="w-px py-0.5 pr-0 pl-1 text-right">
                      {label ? (
                        <span title={label}>
                          <span className="sr-only">{label}</span>
                          <span
                            aria-hidden
                            className={cn(
                              shape.chip,
                              'inline-flex items-center gap-1 bg-muted px-1.5 py-0.5 align-middle text-foreground tabular-nums',
                            )}
                          >
                            <Icon className="size-3.5 text-emphasis" />
                            {count}
                          </span>
                        </span>
                      ) : null}
                    </TableCell>
                  );
                })}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : null}
    </>
  );
}

function ReportedDetail({ value }: { value: ExternalPreview['value'] }) {
  const t = useTranslations('RunCanvas');
  const summary = useTranslations('RunSummary');
  const status = useTranslations('Status');
  if (typeof value === 'string')
    return (
      <p role="status" className="text-muted-foreground">
        {t(value)}
      </p>
    );
  const { task, reply, tools } = value;
  const occurrences = new Map<string, number>();
  const activity = tools.items.length ? (
    <ul className="grid gap-1">
      {tools.items.map(({ kind, status: state }) => {
        const occurrence = (occurrences.get(kind) ?? 0) + 1;
        occurrences.set(kind, occurrence);
        return (
          <li
            key={`${kind}:${occurrence}`}
            className="flex items-center justify-between gap-2 text-caption"
          >
            <span className="text-foreground">{summary(`reportedTool.${kind}`)}</span>
            <span className="text-muted-foreground">
              {state === 'unknown' ? t('unknown') : status(state)}
            </span>
          </li>
        );
      })}
    </ul>
  ) : null;
  return (
    <div className="min-w-0 border-t border-border pt-1">
      <ScrollArea
        scrollFade
        scrollFadePadding={false}
        className="-mx-1 rounded-lg"
        viewportClassName={cn(
          'max-h-60 pr-3 pb-2 pl-1 focus-visible:mask-none! [&>div]:!min-w-0',
          focusRingInset,
        )}
      >
        <dl className="grid gap-3 pt-2.5 pb-1">
          {(
            [
              ['childTask', task?.text, task?.truncated],
              ['childTools', activity, tools.truncated],
              ['childReply', reply?.text, reply?.truncated],
            ] as const
          ).map(([label, content, truncated]) => (
            <div key={label} className="grid min-w-0 gap-0.5">
              <dt
                className="text-caption text-muted-foreground"
                style={{ fontVariationSettings: fontWeights.semibold }}
              >
                {t(label)}
              </dt>
              <dd className="whitespace-pre-wrap wrap-anywhere text-body text-foreground">
                {content || (
                  <span className="text-caption text-muted-foreground">{t('notReported')}</span>
                )}
                {truncated && (
                  <span className="block text-caption text-muted-foreground">{t('truncated')}</span>
                )}
              </dd>
            </div>
          ))}
        </dl>
      </ScrollArea>
    </div>
  );
}

/** An observed relationship graph. Authoring nodes, ports and saved layout never enter this view. */
export function RunCanvas({
  session,
  display = 'map',
  onDisplayChange,
  selectedNodeId,
  onSelectNode,
  renderNodePreview,
  loadExternalAgentDetail,
  onFitWidthZoom,
}: {
  session: RunSessionStore;
  /**
   * The relationship map, or the same agents as a list. The map stays mounted while the list
   * is shown, so its position and zoom survive the switch.
   */
  display?: 'map' | 'list';
  onDisplayChange?: (display: 'map' | 'list') => void;
  selectedNodeId: string | null;
  onSelectNode: (nodeId: string | null, trigger?: HTMLElement | null) => void;
  loadExternalAgentDetail?: (
    runId: string,
    executionId: string,
    agent: number,
  ) => Promise<ExternalAgentDetail | null>;
  renderNodePreview?: (
    nodeId: string,
    context: { close: () => void; trigger: HTMLElement | null; callerId?: string },
  ) => ReactNode;
  /**
   * For each fit the map makes on its own (its first display, as the page settles), the zoom
   * that fits the graph's width, before it is painted; a fit the person asks for is not reported.
   */
  onFitWidthZoom?: (zoom: number) => void;
}) {
  const t = useTranslations('RunCanvas');
  const modelName = useModelDisplayName();
  const statusText = useTranslations('Canvas.nodeStatus');
  const reduce = useReducedMotion() ?? false;
  const shape = useShape();
  const hasPreview = renderNodePreview !== undefined;
  const past = useRunDisplayPast();
  const runId = useStore(session, (state) => state.runId);
  const [external, setExternal] = useState<ExternalPreview | null>(null);
  const [previewHandle] = useState(() =>
    PopoverCreateHandle<{ nodeId: string; callerId?: string }>(),
  );
  const previewTrigger = useRef<HTMLElement | null>(null);
  const [restorePreviewFocus, setRestorePreviewFocus] = useState(true);
  const closePreviewForNavigation = () => {
    setRestorePreviewFocus(false);
    previewHandle.close();
  };
  const readGraph = useMemo(() => {
    let previous: RunProjection | null | undefined;
    let previousEvents: RunDisplaySnapshot['events'] | undefined;
    let serialized = '';
    return ({ projection, events }: RunDisplaySnapshot) => {
      if (projection === previous && events === previousEvents && serialized) return serialized;
      previous = projection;
      previousEvents = events;
      const graph = buildRunAgentGraph(projection);
      const models = Object.fromEntries(
        graph.nodes.map((node) => [
          node.id,
          observedAgentModels(projection, node.executionIds, modelName),
        ]),
      );
      const calls = Map.groupBy(
        Object.values(projection?.toolCalls ?? {}),
        (call) => call.executionId,
      );
      const tools = Object.fromEntries(
        graph.nodes.map((node) => [
          node.id,
          node.executionIds.reduce((n, id) => n + (calls.get(id)?.length ?? 0), 0),
        ]),
      );
      serialized = JSON.stringify({
        tools,
        graph,
        models,
        ended: !!projection && TERMINAL_RUN_STATUSES.has(projection.status),
        awaiting: awaitingOf(graph, projection, events),
      });
      return serialized;
    };
  }, [modelName]);
  const signature = useRunDisplay(session, readGraph);
  const adviceText = useTranslations('Advice');
  const advisorWord = adviceText('advisor');
  const { graph, models, tools, ended, awaiting } = useMemo(() => {
    const snapshot = JSON.parse(signature) as GraphSnapshot;
    snapshot.graph.nodes = snapshot.graph.nodes.map((node) => {
      if (node.reported)
        return { ...node, label: t(node.reported.origin, { number: node.reported.agent }) };
      if (node.sessionAdvisor) return { ...node, label: advisorWord };
      if (node.lead && node.label === 'Assistant')
        return { ...node, label: adviceText('purpose.main') };
      if (node.label === 'Investigator') return { ...node, label: adviceText('purpose.inspect') };
      return node;
    });
    return snapshot;
  }, [signature, advisorWord, adviceText, t]);
  const readingInitialHistory = useStore(session, (state) => state.initialLoadSeq !== undefined);
  const placed = useRef(new Map<string, AgentGraphPosition>());
  const positions = useMemo(() => {
    if (readingInitialHistory) return placed.current;
    placed.current = layoutRunAgents(graph, placed.current);
    return placed.current;
  }, [graph, readingInitialHistory]);
  const hasNodes = graph.nodes.length > 0;
  const hasAdvisor = graph.nodes.some((node) => node.sessionAdvisor);
  const hasReports = graph.nodes.some((node) => node.reported);
  const messages = useMessageFocus();
  const paths = useMemo(() => reportedRoutes(graph, positions), [graph, positions]);
  const branches = hasAdvisor || workBranches(graph);
  const gridId = useId();
  const { pane, viewport, size, fit, zoomAt, paneHandlers } = useGraphViewport({
    bounds: graphBounds(positions.values(), paths.values()),
    ready: hasNodes && !readingInitialHistory,
    fitRule: hasAdvisor && !paths.size ? { ...RUN_GRAPH_FIT, padding: 16 } : RUN_GRAPH_FIT,
    onMove: () => previewHandle.close(),
    // A press on the empty stage that did not pan dismisses the quick view.
    onTap: () => {
      messages.clear();
      previewHandle.close();
    },
    ...(onFitWidthZoom
      ? { onAutoFit: (_view: unknown, across: number) => onFitWidthZoom(across) }
      : {}),
  });

  const outside =
    viewport && size.width && size.height
      ? [...positions.values()].filter((at) => {
          const rect = graphBounds([at]);
          return rect && outsideViewport(rect, viewport, size.width, size.height);
        }).length
      : 0;
  const fitAll = () => {
    previewHandle.close();
    fit();
  };

  // A quick view belongs to the display it opened from; switching displays closes it.
  const shownDisplay = useRef(display);
  useEffect(() => {
    if (shownDisplay.current === display) return;
    shownDisplay.current = display;
    // Focus stays on the control that switched; the closed view's trigger may be gone.
    setRestorePreviewFocus(false);
    previewHandle.close();
  }, [display, previewHandle]);

  const adjacent = useMemo(() => {
    const set = new Set([selectedNodeId]);
    for (const relation of graph.relations)
      if (relation.source === selectedNodeId || relation.target === selectedNodeId) {
        set.add(relation.source);
        set.add(relation.target);
      }
    return set;
  }, [graph.relations, selectedNodeId]);
  const nameOf = useMemo(() => {
    const labels = new Map(graph.nodes.map((node) => [node.id, node.label]));
    return (id: string) => labels.get(id) ?? id;
  }, [graph.nodes]);
  const summaries = useMemo(() => summarizeAgents(graph, nameOf, t), [graph, nameOf, t]);
  const edges = useGraphEdges(graph, positions, paths, branches, nameOf);
  const message =
    messages.id && display === 'map' ? edges.find((edge) => edge.id === messages.id) : undefined;
  const compactCard = (viewport?.k ?? 1) < 0.78;
  const compact = edges.filter((edge) => edge.reported === 'message').length > 3;
  const clearMessage = messages.clear;
  // One reading of each agent for both displays: the map's node and the list's row.
  const present = useCallback(
    (node: RunAgentGraphNode): AgentPresentation & { logo?: AgentMark } => {
      const recordedModels = models[node.id] ?? [];
      const model =
        recordedModels.length > 1
          ? t(recordedModels.every((model) => model.identified) ? 'models' : 'profiles', {
              count: recordedModels.length,
            })
          : recordedModels[0]?.name;
      const provider = recordedModels.length === 1 ? recordedModels[0]?.provider : null;
      const logo = providerMark(provider);
      const summary = node.summary;
      const unsettled = ended && !['done', 'failed', 'cancelled', 'idle'].includes(summary.status);
      return {
        ...(model ? { model } : {}),
        ...(logo ? { logo } : {}),
        status: unsettled ? 'stopped' : kitStatus(summary.status),
        statusLabel:
          node.reported &&
          (node.reported.state === 'unknown' ||
            node.reported.state === 'idle' ||
            (node.reported.state === 'waiting' && !ended))
            ? t(node.reported.state)
            : unsettled
              ? t('unsettled')
              : summary.status === 'waiting_approval'
                ? statusText(waitingWords[awaiting[node.id] ?? 'you'])
                : statusText(summary.status),
      };
    },
    [models, ended, awaiting, t, statusText],
  );
  const triggerFor = useCallback(
    (nodeId: string, button: ReactElement, callerId?: string) => (
      <PopoverTrigger
        handle={previewHandle}
        data-preview-node={nodeId}
        payload={{ nodeId, ...(callerId ? { callerId } : {}) }}
        render={button}
      />
    ),
    [previewHandle],
  );

  const nodeLayer = useMemo(
    () =>
      summaries.map(({ node, caption, sent, hasParent, hasChildren }, index) => {
        const position = positions.get(node.id) ?? { x: 0, y: 0 };
        const { model, logo, status, statusLabel: label } = present(node);
        const summary = node.summary;
        const endpoint = message?.source === node.id || message?.target === node.id;
        const count = tools[node.id] ?? 0;
        const activity = sent ? t('sent', { count: sent }) : count ? t('tools', { count }) : null;
        const details = node.sessionAdvisor
          ? adviceText('count', { count: node.executionIds.length })
          : [
              ...(node.executionIds.length > 1
                ? [statusText('executions', { count: node.executionIds.length })]
                : []),
              ...(summary.previousFailures
                ? [statusText('previousFailures', { count: summary.previousFailures })]
                : []),
            ].join(' · ');
        return (
          <div
            key={node.id}
            data-agent-id={node.id}
            className="absolute top-0 left-0 size-0"
            style={{
              transform: `translate(${position.x}px, ${position.y}px)`,
              zIndex: node.lead ? 2 : 1,
            }}
          >
            <motion.div
              data-run-status={summary.status}
              className="absolute"
              style={{
                left: -TILE.halfWidth,
                top: -TILE.halfHeight,
                width: TILE.halfWidth * 2,
                height: TILE.halfHeight * 2,
              }}
              initial={reduce || past ? false : { opacity: 0, scale: 0.4 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ ...spring.moderate, delay: reduce ? 0 : Math.min(index, 8) * 0.07 }}
            >
              <AgentGraphNode
                name={node.label}
                compact={compactCard}
                tone={
                  node.sessionAdvisor || node.reported?.origin === 'skill'
                    ? 'purple'
                    : node.reported
                      ? 'blue'
                      : 'amber'
                }
                {...(model
                  ? { model }
                  : node.reported
                    ? { model: t(node.reported.origin === 'skill' ? 'skillType' : 'agentType') }
                    : {})}
                incoming={hasParent}
                outgoing={hasChildren}
                summary={caption}
                {...(logo ? { logo } : {})}
                status={status}
                statusLabel={label}
                detail={details || activity || (hasPreview ? t('detail') : '')}
                label={[node.label, model, label, details || activity].filter(Boolean).join(' · ')}
                description={edges
                  .filter((edge) => edge.source === node.id || edge.target === node.id)
                  .map((edge) => edge.label)
                  .join('; ')}
                selected={message ? endpoint : selectedNodeId === node.id}
                dimmed={message ? !endpoint : !!selectedNodeId && !adjacent.has(node.id)}
                onClick={(event) => {
                  clearMessage();
                  onSelectNode(node.id, event.currentTarget);
                }}
                renderTrigger={hasPreview ? (button) => triggerFor(node.id, button) : undefined}
              />
            </motion.div>
          </div>
        );
      }),
    [
      summaries,
      compactCard,
      tools,
      t,
      positions,
      present,
      edges,
      message,
      clearMessage,
      selectedNodeId,
      adjacent,
      onSelectNode,
      statusText,
      adviceText,
      triggerFor,
      hasPreview,
      reduce,
      past,
    ],
  );
  const adviceButton = (edge: Edge) => {
    const relation = edge.consult?.relation;
    if (!relation) return null;
    const button = (
      <Button
        data-consult-caller={edge.source}
        variant={display === 'map' ? 'tertiary' : 'ghost'}
        aria-label={edge.label}
        title={edge.label}
        className={cn(
          'max-w-full tabular-nums',
          display === 'map' && [
            'bg-card px-2.5 text-muted-foreground hover:text-foreground',
            shape.chip,
          ],
        )}
        leadingIcon={Repeat2}
        onClick={(e) => onSelectNode(edge.target, e.currentTarget)}
      >
        {adviceText('count', { count: relation.count })}
        {relation.failedCount ? (
          <span className="text-danger">
            {adviceText('failed', { count: relation.failedCount })}
          </span>
        ) : null}
      </Button>
    );
    return hasPreview ? triggerFor(edge.target, button, edge.source) : button;
  };
  const links = edges.map((edge) => {
    if (edge.reported === 'message') {
      const { label, angle } = edge.route;
      return (
        <div
          key={edge.id}
          className="absolute z-10 w-max -translate-x-1/2 -translate-y-1/2"
          style={{ left: label.x, top: label.y }}
        >
          <Button
            data-relationship-message
            variant="tertiary"
            className={cn(
              'bg-card px-2 tabular-nums',
              message === edge && 'ring-1 ring-emphasis',
              message && message !== edge && 'text-muted-foreground',
            )}
            aria-label={edge.label}
            {...messages.button(edge.id)}
          >
            <span className="flex items-center gap-1">
              <ArrowRight
                aria-hidden
                className="size-4 text-[var(--request-line)]"
                style={{ transform: `rotate(${angle}deg)` }}
              />
              {compact ? edge.messageCount : edge.description}
            </span>
          </Button>
        </div>
      );
    }
    const at = edge.consult?.center ?? edge.delegate;
    if (!at) return null;
    return (
      <div
        key={edge.id}
        className="absolute z-10 grid w-max -translate-x-1/2 -translate-y-1/2 justify-items-center text-caption"
        style={{ left: at.x, top: at.y, scale: 'min(1.32, var(--agent-reading-scale))' }}
      >
        {edge.consult ? (
          adviceButton(edge)
        ) : (
          <span
            aria-hidden
            data-delegate-label
            className={cn(
              'pointer-events-none bg-card px-2.5 py-1 text-muted-foreground',
              branches && 'border border-border',
              shape.chip,
              !branches && '-translate-y-4',
            )}
          >
            {t('relation.delegate')}
          </span>
        )}
      </div>
    );
  });
  const selectedRelations = message
    ? [message]
    : selectedNodeId
      ? edges.filter(
          (edge) =>
            !edge.consult &&
            !edge.reported &&
            (edge.source === selectedNodeId || edge.target === selectedNodeId),
        )
      : [];
  return (
    // The source AgentGraph names its stage as a group; a fieldset would imply form controls.
    // biome-ignore lint/a11y/useSemanticElements: a labelled group of agent buttons, not a form.
    <div
      className={cn('relative flex h-full w-full flex-col bg-card', display === 'list' && 'p-3')}
      role="group"
      aria-label={t('label')}
      style={
        {
          '--branch-line': 'color-mix(in srgb, var(--muted-foreground) 45%, var(--card))',
          '--request-line': 'color-mix(in srgb, var(--emphasis) 34%, var(--muted-foreground) 37%)',
          '--reply-line': 'color-mix(in srgb, var(--advice-ink) 45%, var(--muted-foreground) 26%)',
          '--agent-reading-scale': Math.min(1.54, Math.max(1, 0.94 / (viewport?.k ?? 1))),
          '--agent-surface': `color-mix(in srgb, var(--card) 96%, color-mix(in srgb, var(--muted-foreground) 68%, var(--emphasis)))`,
          '--advice-ink': `color-mix(in srgb, ${toneColor('purple')} 68%, var(--foreground))`,
        } as CSSProperties
      }
    >
      {onDisplayChange ? (
        // biome-ignore lint/a11y/useSemanticElements: a labelled pair of toggle buttons, not a form.
        <div
          role="group"
          aria-label={t('display.label')}
          className={cn(
            shape.bg,
            'absolute top-3 right-4 z-10 flex gap-0.5 border border-border bg-card p-0.5',
          )}
        >
          {(['map', 'list'] as const).map((option) => (
            <Button
              key={option}
              size="compact"
              variant={display === option ? 'secondary' : 'ghost'}
              aria-pressed={display === option}
              onClick={() => {
                clearMessage();
                onDisplayChange(option);
              }}
            >
              {t(`display.${option}`)}
            </Button>
          ))}
        </div>
      ) : null}
      {display === 'list' && hasReports ? (
        <span className="absolute left-6 right-32 top-6 z-10 truncate text-caption text-muted-foreground">
          {t('reported')}
        </span>
      ) : null}
      {display === 'list' ? (
        <AgentCard className={cn('min-h-0 flex-1 overflow-auto p-2', onDisplayChange && 'pt-11')}>
          {readingInitialHistory || !hasNodes ? (
            <p className="grid h-full place-items-center text-caption text-muted-foreground">
              {t(readingInitialHistory ? 'loading' : 'empty')}
            </p>
          ) : (
            <RunAgentList
              session={session}
              nodes={graph.nodes}
              present={present}
              relationships={(node) =>
                edges.map((edge) =>
                  edge.source === node.id && edge.consult ? (
                    <div
                      key={edge.id}
                      className="flex min-w-0 flex-wrap items-center text-caption text-muted-foreground"
                    >
                      <span>{advisorWord}</span>
                      {adviceButton(edge)}
                    </div>
                  ) : edge.reported &&
                    (edge.reported === 'message' ? edge.source : edge.target) === node.id ? (
                    <div key={edge.id} className="text-caption text-muted-foreground wrap-anywhere">
                      {edge.label}
                    </div>
                  ) : edge.target === node.id && edge.delegate ? (
                    <div
                      key={edge.id}
                      className="truncate text-caption text-muted-foreground"
                      title={edge.label}
                    >
                      {t('relation.delegate')} · {nameOf(edge.source)}
                    </div>
                  ) : null,
                )
              }
              selectedNodeId={selectedNodeId}
              onSelectNode={onSelectNode}
              {...(hasPreview ? { trigger: triggerFor } : {})}
            />
          )}
        </AgentCard>
      ) : null}
      <div
        className={cn(
          'flex min-h-0 flex-1 flex-col',
          display === 'list' && 'invisible absolute inset-0',
        )}
        inert={display === 'list'}
      >
        <div
          ref={pane}
          data-graph-pane
          className="relative min-h-0 flex-1 touch-none overflow-hidden select-none"
          {...paneHandlers}
        >
          {viewport && !readingInitialHistory ? (
            <svg
              aria-hidden
              className="pointer-events-none absolute inset-0 size-full text-foreground opacity-[0.12]"
            >
              <defs>
                <pattern
                  id={gridId}
                  patternUnits="userSpaceOnUse"
                  x={viewport.x}
                  y={viewport.y}
                  width={24 * viewport.k}
                  height={24 * viewport.k}
                >
                  <circle cx="2" cy="2" r={Math.min(1, viewport.k)} fill="currentColor" />
                </pattern>
              </defs>
              <rect width="100%" height="100%" fill={`url(#${gridId})`} />
            </svg>
          ) : null}
          {viewport && !readingInitialHistory ? (
            <div
              data-graph-stage
              className="absolute top-0 left-0 origin-top-left"
              style={{
                transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.k})`,
              }}
            >
              <RunGraphEdges
                edges={edges}
                selectedNodeId={selectedNodeId}
                reduce={reduce}
                past={past}
                display={display}
                message={message}
              />
              {nodeLayer}
              {display === 'map' ? links : null}
            </div>
          ) : null}
          {hasReports && !hasAdvisor && !selectedRelations.length ? (
            <div className="pointer-events-none absolute top-3 left-3 right-32 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-muted-foreground">
              {t('reported')}
              <span className="inline-flex items-center gap-1">
                <ArrowRight aria-hidden className="size-4" />
                {t('relation.spawn')}
              </span>
              {compact ? (
                <span className="inline-flex items-center gap-1">
                  <ArrowRight aria-hidden className="size-4 text-emphasis" />
                  {t('relation.message')}
                </span>
              ) : null}
            </div>
          ) : null}
          {hasAdvisor && !selectedRelations.length ? (
            <div className="pointer-events-none absolute left-4 top-4 flex flex-wrap items-center gap-x-4 gap-y-1 text-caption text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                <ArrowRight aria-hidden className="size-4 text-emphasis" />
                {adviceText('question')}
              </span>
              {edges.some((edge) => edge.consult?.relation.returnedCount) ? (
                <span className="inline-flex items-center gap-1.5">
                  <ArrowRight aria-hidden className="size-4 rotate-180 text-[var(--reply-line)]" />
                  {adviceText('response')}
                </span>
              ) : null}
            </div>
          ) : null}
          {selectedRelations.length ? (
            <ul
              className={cn(
                'pointer-events-none absolute top-3 left-3 grid grid-cols-[minmax(0,1fr)] justify-items-start gap-1',
                onDisplayChange ? 'right-32' : 'right-3',
              )}
            >
              {selectedRelations.map((edge) => (
                <li
                  key={edge.id}
                  data-relation-label
                  aria-hidden
                  className={cn(
                    shape.chip,
                    'inline-flex max-w-full items-center gap-1 whitespace-nowrap bg-muted px-1.5 text-caption text-muted-foreground',
                  )}
                >
                  <span className="text-foreground">{nameOf(edge.source)}</span>
                  <ArrowRight data-direction size={12} className="shrink-0" />
                  <span className="text-foreground">{nameOf(edge.target)}</span>
                  <span className="min-w-0 truncate">{edge.description}</span>
                </li>
              ))}
            </ul>
          ) : null}
          {readingInitialHistory || !hasNodes ? (
            <p className="pointer-events-none absolute inset-0 grid place-items-center text-caption text-muted-foreground">
              {t(readingInitialHistory ? 'loading' : 'empty')}
            </p>
          ) : null}
          {outside ? (
            <Button variant="secondary" className="absolute bottom-3 right-3 z-10" onClick={fitAll}>
              {t('offscreen', { count: outside })}
            </Button>
          ) : null}
          {viewport && hasNodes ? (
            <ZoomControls
              labels={{ zoomIn: t('zoomIn'), zoomOut: t('zoomOut'), fit: t('fit') }}
              onZoom={(factor) => zoomAt(factor)}
              onFit={fitAll}
            />
          ) : null}
        </div>
        <EdgeLegend edges={edges} ended={ended} />
      </div>
      <ul className="sr-only">
        {edges.map((edge) => (
          <li key={edge.id} data-source={edge.source} data-target={edge.target}>
            {edge.label}
          </li>
        ))}
      </ul>
      {renderNodePreview ? (
        <Popover
          key={runId}
          handle={previewHandle}
          onOpenChange={(open, details) => {
            setExternal(null);
            if (!open) return;
            const trigger = details.trigger instanceof HTMLElement ? details.trigger : null;
            previewTrigger.current = trigger;
            setRestorePreviewFocus(true);
            const node = graph.nodes.find((item) => item.id === trigger?.dataset.previewNode);
            if (past || !node?.reported || !loadExternalAgentDetail || !runId) return;
            const request: ExternalPreview = { runId, nodeId: node.id, value: 'loading' };
            setExternal(request);
            const finish = (value: ExternalPreview['value'] | null) => {
              setExternal((current) =>
                current === request ? (value ? { ...request, value } : null) : current,
              );
            };
            void loadExternalAgentDetail(
              runId,
              node.reported.executionId,
              node.reported.agent,
            ).then(finish, () => finish('unavailable'));
          }}
        >
          {({ payload }) => {
            const node = graph.nodes.find((item) => item.id === payload?.nodeId);
            const onLoop = display === 'map' && !!payload?.callerId;
            const onReported = display === 'map' && node?.reported;
            return node ? (
              <PopoverPopup
                width="md"
                side={
                  onLoop || onReported
                    ? 'bottom'
                    : quickViewSide(node.id, positions, viewport?.k ?? 1)
                }
                align={onLoop || onReported ? 'center' : 'start'}
                sideOffset={onLoop ? 12 * (viewport?.k ?? 1) + 8 : 8}
                padding="compact"
                finalFocus={restorePreviewFocus}
              >
                <div className="flex items-center justify-between gap-3 px-2 pb-2">
                  <PopoverTitle className="min-w-0 truncate">{node.label}</PopoverTitle>
                  <PopoverClose
                    render={<Button variant="ghost" size="icon" />}
                    aria-label={t('closePreview')}
                  >
                    <X />
                  </PopoverClose>
                </div>
                {node.reported ? (
                  <div className="grid gap-2 px-2 pb-2 text-caption">
                    <span className="text-muted-foreground">
                      {t('reported')} · {present(node).statusLabel}
                    </span>
                    <ReportedRelations nodeId={node.id} edges={edges} nameOf={nameOf} />
                    {!past && external?.runId === runId && external?.nodeId === node.id ? (
                      <ReportedDetail value={external.value} />
                    ) : null}
                  </div>
                ) : (
                  renderNodePreview(node.id, {
                    close: closePreviewForNavigation,
                    trigger: previewTrigger.current,
                    ...(payload?.callerId ? { callerId: payload.callerId } : {}),
                  })
                )}
              </PopoverPopup>
            ) : null;
          }}
        </Popover>
      ) : null}
    </div>
  );
}
