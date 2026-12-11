import type {
  AttemptGroup,
  AttemptGroupMember,
  AttemptGroupRef,
  CommandError,
  ComparisonExternalAgent,
  ComparisonOrigin,
  RunUsage,
} from '@corral/contracts';
import { comparisonGroupId } from '@corral/contracts';
import { type RunProjection, usageTotals } from '@corral/core';
import type { Db } from '@corral/storage-sqlite';
import { comparisonSideCommand } from '../sub-sessions.ts';

interface Edge {
  source: string;
  runId: string;
  sessionId: string;
  at: string;
}
interface Lineage {
  up: Map<string, string>;
  down: Map<string, Edge[]>;
}
interface RunRow {
  id: string;
  session_id: string | null;
  started_at: string;
}

const TREE = `WITH RECURSIVE up(id) AS (
    SELECT @session UNION
    SELECT s.parent_session_id FROM work_sessions s JOIN up ON s.id=up.id
     WHERE s.parent_session_id IS NOT NULL),
  tree(id) AS (
    SELECT id FROM up UNION
    SELECT s.id FROM work_sessions s JOIN tree ON s.parent_session_id=tree.id)`;
const RERUNS = `${TREE}
  SELECT b.source_run_id AS source, c.run_id AS runId, b.session_id AS sessionId, b.created_at AS at
    FROM message_branches b JOIN commands c ON c.scope='*' AND c.command_id=b.command_id
   WHERE b.artifact_id='request_start' AND c.run_id IS NOT NULL
     AND b.session_id IN (SELECT id FROM tree)`;
const FORKS = `${TREE}
  SELECT json_extract(e.event_json,'$.payload.forkedFrom.runId') AS source, r.id AS runId,
         r.session_id AS sessionId, r.started_at AS at
    FROM runs r JOIN run_events e ON e.run_id=r.id AND e.seq=1
   WHERE r.session_id IN (SELECT id FROM tree)
     AND json_extract(e.event_json,'$.payload.forkedFrom.runId') IS NOT NULL`;

function lineage(db: Db, sql: string, sessionId: string): Lineage {
  const edges = db.prepare<[{ session: string }], Edge>(sql).all({ session: sessionId });
  const up = new Map<string, string>();
  const down = new Map<string, Edge[]>();
  for (const edge of edges) {
    up.set(edge.runId, edge.source);
    down.set(edge.source, [...(down.get(edge.source) ?? []), edge]);
  }
  return { up, down };
}

function rootOf({ up }: Lineage, runId: string): string {
  const seen = new Set([runId]);
  let current = runId;
  for (;;) {
    const source = up.get(current);
    if (!source || seen.has(source)) return current;
    seen.add(source);
    current = source;
  }
}

function descendants({ down }: Lineage, runId: string): Edge[] {
  const found: Edge[] = [];
  const seen = new Set([runId]);
  const queue = [runId];
  for (let next = queue.shift(); next; next = queue.shift())
    for (const edge of down.get(next) ?? []) {
      if (seen.has(edge.runId)) continue;
      seen.add(edge.runId);
      found.push(edge);
      queue.push(edge.runId);
    }
  return found.sort((a, b) => a.at.localeCompare(b.at));
}

const member = (
  index: number,
  sessionId: string | null,
  runId: string | null,
  modelProfile: string | null = null,
  error: CommandError | null = null,
  externalAgent?: ComparisonExternalAgent,
): AttemptGroupMember => ({
  index,
  sessionId,
  runId,
  modelProfile,
  ...(externalAgent ? { externalAgent } : {}),
  status: runId ? 'started' : 'not_started',
  error,
});

const readRun = (db: Db, runId: string) =>
  db.prepare<[string], RunRow>('SELECT id, session_id, started_at FROM runs WHERE id=?').get(runId);

const startedBy = (db: Db, commandId: string) =>
  (db
    .prepare("SELECT run_id FROM commands WHERE scope='*' AND command_id=?")
    .pluck()
    .get(commandId) as string | null | undefined) ?? null;

function comparisonOf(db: Db, runId: string): string | null {
  const origin = db
    .prepare<[string], { commandId: string | null; side: number | null }>(
      `SELECT json_extract(s.comparison_origin_json,'$.commandId') AS commandId,
              json_extract(s.comparison_origin_json,'$.side') AS side
         FROM runs r JOIN work_sessions s ON s.id=r.session_id WHERE r.id=?`,
    )
    .get(runId);
  if (!origin?.commandId || origin.side === null) return null;
  return startedBy(db, comparisonSideCommand(origin.commandId, origin.side)) === runId
    ? origin.commandId
    : null;
}

function comparisonGroup(db: Db, commandId: string, reruns: Lineage): AttemptGroup | null {
  const rows = db
    .prepare<
      [string],
      {
        side: number;
        model_profile: string;
        session_id: string | null;
        refusal_json: string | null;
        comparison_origin_json: string | null;
      }
    >(
      `SELECT m.side, m.model_profile, m.session_id, m.refusal_json, s.comparison_origin_json
       FROM comparison_members m LEFT JOIN work_sessions s ON s.id=m.session_id
       WHERE m.command_id=? ORDER BY m.side`,
    )
    .all(commandId);
  const head = db
    .prepare<
      [string],
      { created_at: string | null; prompt_hash: string | null; tree: string | null }
    >(
      `SELECT min(s.created_at) AS created_at,
              min(json_extract(s.comparison_origin_json,'$.promptHash')) AS prompt_hash,
              (SELECT json_extract(c.source_json,'$.tree') FROM comparison_commands c
                WHERE c.command_id=m.command_id) AS tree
         FROM comparison_members m JOIN work_sessions s ON s.id=m.session_id
        WHERE m.command_id=?`,
    )
    .get(commandId);
  if (!rows.length || !head?.created_at) return null;
  const sides = rows.map((row) => ({
    ...row,
    runId: startedBy(db, comparisonSideCommand(commandId, row.side)),
    externalAgent: row.comparison_origin_json
      ? (JSON.parse(row.comparison_origin_json) as ComparisonOrigin).externalAgent
      : undefined,
  }));
  const repeats = sides
    .flatMap((side) =>
      side.runId
        ? descendants(reruns, side.runId).map((edge) => ({
            ...edge,
            profile: side.model_profile,
            externalAgent: side.externalAgent,
          }))
        : [],
    )
    .sort((a, b) => a.at.localeCompare(b.at));
  return {
    groupId: comparisonGroupId(commandId),
    origin: 'multi_model',
    relation: 'alternatives',
    createdAt: head.created_at,
    requestHash: head.prompt_hash,
    startTree: head.tree,
    members: [
      ...sides.map((side, index) =>
        member(
          index,
          side.session_id,
          side.runId,
          side.model_profile,
          side.runId || !side.refusal_json ? null : (JSON.parse(side.refusal_json) as CommandError),
          side.externalAgent,
        ),
      ),
      ...repeats.map((edge, index) =>
        member(
          sides.length + index,
          edge.sessionId,
          edge.runId,
          edge.profile,
          null,
          edge.externalAgent,
        ),
      ),
    ],
  };
}

function lineageGroup(
  db: Db,
  origin: 'rerun' | 'fork',
  edges: Lineage,
  runId: string,
): AttemptGroup | null {
  const rootId = rootOf(edges, runId);
  const later = descendants(edges, rootId);
  const root = readRun(db, rootId);
  if (!root || !later.length) return null;
  return {
    groupId: `${origin}:${rootId}`,
    origin,
    relation: origin === 'rerun' ? 'repeats' : 'alternatives',
    createdAt: root.started_at,
    requestHash: null,
    startTree:
      (db
        .prepare("SELECT tree FROM run_snapshots WHERE run_id=? AND phase='start'")
        .pluck()
        .get(rootId) as string | undefined) ?? null,
    members: [
      member(0, root.session_id, root.id),
      ...later.map((edge, index) => member(index + 1, edge.sessionId, edge.runId)),
    ],
  };
}

function requestGroup(db: Db, reruns: Lineage, runId: string): AttemptGroup | null {
  const commandId = comparisonOf(db, rootOf(reruns, runId));
  return commandId
    ? comparisonGroup(db, commandId, reruns)
    : lineageGroup(db, 'rerun', reruns, runId);
}

function goalGroups(db: Db, sessionId: string): AttemptGroup[] {
  const goals = db
    .prepare<[string], { goal_id: string; record: string }>(
      'SELECT goal_id, record FROM conversation_goals WHERE session_id=? ORDER BY rowid',
    )
    .all(sessionId);
  return goals.flatMap(({ goal_id, record }) => {
    const { events } = JSON.parse(record) as {
      events: { type: string; recordedAt: string; payload: { roundNo?: number; runId?: string } }[];
    };
    const rounds = new Map<number, { runId: string; at: string }>();
    for (const event of events)
      if (
        (event.type === 'goal.set' || event.type === 'goal.round_started') &&
        event.payload.roundNo &&
        event.payload.runId
      )
        rounds.set(event.payload.roundNo, { runId: event.payload.runId, at: event.recordedAt });
    const ordered = [...rounds].sort(([a], [b]) => a - b).map(([, round]) => round);
    const [first] = ordered;
    if (!first || ordered.length < 2) return [];
    return [
      {
        groupId: `goal_round:${sessionId}:${goal_id}`,
        origin: 'goal_round',
        relation: 'sequence',
        createdAt: first.at,
        requestHash: null,
        startTree: null,
        members: ordered.map((round, index) => member(index, sessionId, round.runId)),
      } satisfies AttemptGroup,
    ];
  });
}

function restartGroup(db: Db, runId: string): AttemptGroup | null {
  const before = db
    .prepare('SELECT source_run_id FROM run_interruptions WHERE successor_run_id=?')
    .pluck();
  const after = db
    .prepare(
      'SELECT successor_run_id FROM run_interruptions WHERE source_run_id=? AND successor_run_id IS NOT NULL',
    )
    .pluck();
  const seen = new Set([runId]);
  let rootId = runId;
  for (let source = before.get(rootId); typeof source === 'string'; source = before.get(rootId)) {
    if (seen.has(source)) break;
    seen.add(source);
    rootId = source;
  }
  const chain = [rootId];
  for (let next = after.get(rootId); typeof next === 'string'; next = after.get(next)) {
    if (chain.includes(next)) break;
    chain.push(next);
  }
  const runs = chain.flatMap((id) => readRun(db, id) ?? []);
  const [root] = runs;
  if (!root || runs.length < 2) return null;
  return {
    groupId: `restart_continuation:${root.id}`,
    origin: 'restart_continuation',
    relation: 'sequence',
    createdAt: root.started_at,
    requestHash: null,
    startTree: null,
    members: runs.map((run, index) => member(index, run.session_id, run.id)),
  };
}

function groupsOfRun(db: Db, sessionId: string, runId: string, reruns: Lineage, forks: Lineage) {
  return [
    requestGroup(db, reruns, runId),
    lineageGroup(db, 'fork', forks, runId),
    ...goalGroups(db, sessionId).filter((group) =>
      group.members.some((item) => item.runId === runId),
    ),
    restartGroup(db, runId),
  ].flatMap((group) => group ?? []);
}

export function attemptGroups(db: Db, sessionId: string): AttemptGroup[] {
  const reruns = lineage(db, RERUNS, sessionId);
  const forks = lineage(db, FORKS, sessionId);
  const found = new Map<string, AttemptGroup>();
  const add = (group: AttemptGroup | null) => {
    if (group && !found.has(group.groupId)) found.set(group.groupId, group);
  };
  const launched = db
    .prepare('SELECT command_id FROM comparison_commands WHERE parent_session_id=? ORDER BY rowid')
    .pluck()
    .all(sessionId) as string[];
  for (const commandId of launched) add(comparisonGroup(db, commandId, reruns));
  const joined = db
    .prepare(
      "SELECT json_extract(comparison_origin_json,'$.commandId') FROM work_sessions WHERE id=?",
    )
    .pluck()
    .get(sessionId) as string | null | undefined;
  if (joined) add(comparisonGroup(db, joined, reruns));
  const runs = db
    .prepare('SELECT id FROM runs WHERE session_id=? ORDER BY started_at, id')
    .pluck()
    .all(sessionId) as string[];
  for (const runId of runs) {
    add(requestGroup(db, reruns, runId));
    add(lineageGroup(db, 'fork', forks, runId));
    add(restartGroup(db, runId));
  }
  for (const group of goalGroups(db, sessionId)) add(group);
  return [...found.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export function groupFor(db: Db, sessionId: string, runId: string): AttemptGroup | null {
  return (
    groupsOfRun(
      db,
      sessionId,
      runId,
      lineage(db, RERUNS, sessionId),
      lineage(db, FORKS, sessionId),
    ).find((group) => group.members.some((item) => item.runId === runId)) ?? null
  );
}

export function groupOf(db: Db, sessionId: string, runId: string): AttemptGroupRef | null {
  const group = groupFor(db, sessionId, runId);
  const member = group?.members.find((item) => item.runId === runId);
  return group && member
    ? { groupId: group.groupId, origin: group.origin, index: member.index }
    : null;
}

export function usageOf(projection: RunProjection): RunUsage {
  const { requests, outputTokens, unknown } = usageTotals(projection);
  return { requests, outputTokens, unknown };
}
