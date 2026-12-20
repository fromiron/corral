import { motion } from 'motion/react';
import { memo, useMemo, useState } from 'react';
import { useTranslations } from 'use-intl';
import { spring } from '../lib/springs.ts';
import type { RunAgentGraph, RunAgentGraphRelation } from '../run/agent-graph.ts';
import { type AgentGraphPosition, cardRect } from '../run/agent-graph-layout.ts';
import {
  type AgentGraphRoute,
  consultationRoute,
  openMidpoint,
  routeRelation,
  taskBranch,
} from '../run/agent-graph-routes.ts';

type RelationState = 'call' | 'data' | 'ask' | 'failed' | 'settled';
const stateColors: Record<RelationState, string> = {
  call: 'var(--emphasis)',
  data: 'var(--success)',
  ask: 'var(--warning)',
  failed: 'var(--destructive)',
  settled: 'var(--muted-foreground)',
};
const relationStates: RelationState[] = ['call', 'data', 'ask', 'failed', 'settled'];

function relationState(relations: RunAgentGraphRelation[]): RelationState {
  const active = relations.filter((relation) => relation.activeCount > 0);
  if (active.some((relation) => relation.kind === 'question')) return 'ask';
  if (
    active.some(
      (relation) =>
        relation.kind === 'delegate' || relation.kind === 'advice' || relation.kind === 'spawn',
    )
  )
    return 'call';
  if (active.length) return 'data';
  if (relations.some((relation) => relation.failedCount > 0)) return 'failed';
  return 'settled';
}

export interface Edge {
  id: string;
  source: string;
  target: string;
  route: AgentGraphRoute;
  consult?: { center: AgentGraphPosition; reply: AgentGraphRoute; relation: RunAgentGraphRelation };
  delegate?: AgentGraphPosition;
  reported?: 'spawn' | 'message';
  state: RelationState;
  description: string;
  messageCount?: number;
  label: string;
}

function relationKey(relation: RunAgentGraphRelation) {
  const { source, target, kind } = relation;
  return JSON.stringify(
    kind === 'advice' || kind === 'message' ? [source, target, kind] : [source, target],
  );
}

function descriptionOf(
  first: RunAgentGraphRelation,
  relations: RunAgentGraphRelation[],
  t: ReturnType<typeof useTranslations<'RunCanvas'>>,
  advice: ReturnType<typeof useTranslations<'Advice'>>,
) {
  if (first.kind === 'message') return t('messages', { count: first.count });
  if (first.kind === 'spawn') return t('relation.spawn');
  if (first.kind === 'advice')
    return [
      advice('count', { count: first.count }),
      first.returnedCount ? advice('received', { count: first.returnedCount }) : null,
      first.activeCount ? advice('requesting') : null,
      first.failedCount ? advice('failed', { count: first.failedCount }) : null,
    ]
      .filter(Boolean)
      .join(' · ');
  return relations
    .map(({ kind, count }) => t('relationCount', { kind: t(`relation.${kind}`), count }))
    .join(' · ');
}

export function useGraphEdges(
  graph: RunAgentGraph,
  positions: ReadonlyMap<string, AgentGraphPosition>,
  paths: ReadonlyMap<string, AgentGraphRoute>,
  branches: boolean,
  nameOf: (id: string) => string,
) {
  const t = useTranslations('RunCanvas');
  const adviceText = useTranslations('Advice');
  return useMemo<Edge[]>(() => {
    const groups = Map.groupBy(graph.relations, relationKey);
    const leads = new Set(graph.nodes.filter((node) => node.lead).map((node) => node.id));
    const covered = [...positions.values()].map(cardRect);
    return [...groups].map(([id, relations]) => {
      const first = relations[0] as RunAgentGraphRelation;
      const from = positions.get(first.source) ?? { x: 0, y: 0 };
      const to = positions.get(first.target) ?? { x: 0, y: 0 };
      const consult = first.kind === 'advice' ? consultationRoute(from, to) : null;
      const delegate = relations.some((r) => r.kind === 'delegate');

      const reported = first.kind === 'spawn' || first.kind === 'message' ? first.kind : null;
      const description = descriptionOf(first, relations, t, adviceText);
      const opposite =
        first.source !== first.target &&
        (groups.has(JSON.stringify([first.target, first.source])) ||
          groups.has(JSON.stringify([first.target, first.source, 'message'])));
      const sourceLead = leads.has(first.source);
      const branch =
        branches && !consult && from.y !== to.y && (sourceLead || leads.has(first.target));
      const route =
        paths.get(first.id) ??
        consult?.question ??
        (branch
          ? taskBranch(sourceLead ? from : to, sourceLead ? to : from, !sourceLead, opposite)
          : routeRelation({
              source: first.source,
              target: first.target,
              from,
              to,
              leads,
              opposite,
            }));
      const mark = branch || consult || reported ? null : openMidpoint(route, covered, opposite);
      return {
        id,
        source: first.source,
        target: first.target,
        route: mark ? { ...route, label: mark.point, angle: mark.angle } : route,
        ...(consult
          ? { consult: { center: consult.center, reply: consult.reply, relation: first } }
          : {}),
        ...(delegate
          ? { delegate: branch ? { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 } : mark?.point }
          : {}),
        ...(reported ? { reported } : {}),
        ...(reported === 'message' ? { messageCount: first.count } : {}),
        state: relationState(relations),
        description,
        label: t('relationship', {
          source: nameOf(first.source),
          target: nameOf(first.target),
          relations: description,
        }),
      };
    });
  }, [graph, positions, nameOf, t, adviceText, branches, paths]);
}

function Direction({ route, color }: { route: AgentGraphRoute; color: string }) {
  return (
    <path
      data-direction-marker
      d="M-4 -3.5L1 0L-4 3.5"
      transform={`translate(${route.label.x} ${route.label.y}) rotate(${route.angle})`}
      fill="none"
      stroke={color}
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  );
}

function AdviceReturn({
  consult,
  animated,
}: {
  consult: NonNullable<Edge['consult']>;
  animated: boolean;
}) {
  const { reply, relation } = consult;
  const replies = relation.returnedCount ?? 0;
  const [first] = useState(replies);
  if (!replies) return null;
  return (
    <>
      <path
        data-advice-return={relation.source}
        d={reply.d}
        fill="none"
        stroke="var(--reply-line)"
        strokeDasharray="4 5"
        strokeWidth={1.3}
      />
      <Direction route={reply} color="var(--reply-line)" />
      {animated && replies > first ? (
        <path
          key={replies}
          pathLength={1}
          className="advice-return"
          d={reply.d}
          strokeWidth={3}
          fill="none"
          stroke="var(--advice-ink)"
          strokeLinecap="round"
        />
      ) : null}
    </>
  );
}

export const RunGraphEdges = memo(function RunGraphEdges({
  edges,
  selectedNodeId,
  reduce,
  past,
  display,
  message,
}: {
  edges: Edge[];
  selectedNodeId: string | null;
  reduce: boolean;
  past: boolean;
  display: 'map' | 'list';
  message: Edge | undefined;
}) {
  return (
    <svg
      className="pointer-events-none absolute top-0 left-0 overflow-visible"
      width={1}
      height={1}
      aria-hidden
    >
      {edges.map((edge, index) => {
        const flowing = edge.state !== 'failed' && edge.state !== 'settled';
        const touched = edge.source === selectedNodeId || edge.target === selectedNodeId;
        const active = message === edge;
        const opacity = message ? (active ? 1 : 0.2) : selectedNodeId && !touched ? 0.78 : 1;
        const color = active
          ? 'var(--emphasis)'
          : edge.state !== 'settled'
            ? stateColors[edge.state]
            : edge.reported === 'message' || edge.consult
              ? 'var(--request-line)'
              : 'var(--branch-line)';
        return (
          <motion.g
            key={edge.id}
            initial={reduce || past ? false : { opacity: 0 }}
            animate={{ opacity }}
            transition={
              reduce
                ? { duration: 0 }
                : { ...spring.moderate, delay: edge.reported ? 0 : Math.min(index, 8) * 0.035 }
            }
          >
            {edge.reported === 'message' ? (
              <path d={edge.route.d} stroke="var(--card)" strokeWidth={5} fill="none" />
            ) : null}
            <path
              data-relation
              data-source={edge.source}
              data-target={edge.target}
              data-relation-state={edge.state}
              data-advice-question={edge.consult ? edge.source : undefined}
              d={edge.route.d}
              fill="none"
              stroke={color}
              strokeWidth={active ? 2 : 1.3}
              strokeDasharray={edge.reported === 'message' ? undefined : '4 5'}
              strokeLinecap="round"
              className={flowing && !reduce && !past && display === 'map' ? 'flow-dash' : undefined}
            />
            {edge.reported !== 'message' ? (
              <Direction
                route={edge.route}
                color={
                  edge.state === 'settled' && !edge.consult ? 'var(--muted-foreground)' : color
                }
              />
            ) : null}
            {edge.consult ? (
              <AdviceReturn
                key={past ? 'past' : 'live'}
                consult={edge.consult}
                animated={!reduce && !past && display === 'map'}
              />
            ) : null}
          </motion.g>
        );
      })}
    </svg>
  );
});

export function EdgeLegend({ edges, ended }: { edges: Edge[]; ended: boolean }) {
  const t = useTranslations('RunCanvas');
  const onScreen = relationStates.filter((state) =>
    edges.some((edge) => !edge.consult && !edge.reported && edge.state === state),
  );
  const shownStates = onScreen.length === 1 && (ended || onScreen[0] === 'settled') ? [] : onScreen;

  return shownStates.length ? (
    <ul
      aria-label={t('relationsLegend')}
      className="flex shrink-0 flex-wrap justify-center gap-x-3.5 gap-y-1 px-2.5 py-2 text-caption text-muted-foreground"
    >
      {shownStates.map((state) => (
        <li key={state} className="inline-flex items-center gap-1.5">
          <svg width="20" height="8" aria-hidden>
            <path d="M2 4H18" stroke={stateColors[state]} strokeWidth={2} strokeLinecap="round" />
          </svg>
          {t(`state.${state}`)}
        </li>
      ))}
    </ul>
  ) : null;
}
