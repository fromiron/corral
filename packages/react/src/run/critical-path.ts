import type { ExecutionStatus, RunEvent } from '@corral/contracts';
import { TERMINAL_EXECUTION_STATUSES } from '@corral/contracts';

export interface CriticalPath {
  executionIds: string[];
  durationMs: number;
}

export interface TraceEdge {
  kind: 'fork' | 'join';
  resumeSeq?: number;
  from: string;
  to: string;
  fromAt: number;
  toAt: number;
}

export interface TraceTiming {
  critical: CriticalPath | null;
  edges: TraceEdge[];
}

interface Trail {
  executionId: string;
  previous: Trail | null;
}

interface Score {
  durationMs: number;
  trail: Trail;
}

interface Point {
  time: number;
  best: Score;
  linked: Score | null;
}

interface Lane {
  executionId: string;
  parentId: string | null;
  status: ExecutionStatus;
  point: Point;
  settled?: Point | undefined;
  resultAt?: number;
  children: readonly string[];
}

interface ArtifactInputs {
  lane: Lane;
  versions: readonly string[];
}

function longer(current: Score | null, candidate: Score): Score {
  return !current || candidate.durationMs > current.durationMs ? candidate : current;
}

function advance(lane: Lane, time: number): Point {
  const { point } = lane;
  if (time <= point.time || TERMINAL_EXECUTION_STATUSES.has(lane.status)) return point;
  const duration = lane.status === 'active' ? time - point.time : 0;
  const extend = (score: Score): Score =>
    duration ? { ...score, durationMs: score.durationMs + duration } : score;
  lane.point = {
    time,
    best: extend(point.best),
    linked: point.linked ? extend(point.linked) : null,
  };
  return lane.point;
}

function recordedPoint(lane: Lane, time: number): Point | undefined {
  if (time < lane.point.time) return undefined;
  const point = advance(lane, time);
  return point.time === time ? point : { ...point, time };
}

function dependOn(lane: Lane, from: Point | undefined): void {
  const target = lane.point;
  if (!from || from.time > target.time || from.best.trail.executionId === lane.executionId) return;
  const incoming = {
    durationMs: from.best.durationMs,
    trail: { executionId: lane.executionId, previous: from.best.trail },
  };
  lane.point = {
    time: target.time,
    best: longer(target.best, incoming),
    linked: longer(target.linked, incoming),
  };
}

export function traceTiming(events: readonly RunEvent[]): TraceTiming {
  const edges: TraceEdge[] = [];
  const lanes = new Map<string, Lane>();
  const taskLanes = new Map<string, Lane>();
  const taskDependencies = new Map<string, string[]>();
  const completedTasks = new Map<string, Point>();
  const artifacts = new Map<string, Point>();
  const preparedInputs = new Map<string, ArtifactInputs>();
  const admittedInputs = new Map<string, ArtifactInputs>();
  let longest: Score | null = null;

  const consider = (point: Point | undefined) =>
    point?.linked ? longer(longest, point.linked) : longest;
  const consumeArtifacts = (lane: Lane | undefined, time: number, versions: readonly string[]) => {
    if (!lane || TERMINAL_EXECUTION_STATUSES.has(lane.status) || !recordedPoint(lane, time))
      return longest;
    for (const version of versions) dependOn(lane, artifacts.get(version));
    return consider(lane.point);
  };

  for (const event of events) {
    const time = Date.parse(event.recordedAt);
    if (!Number.isFinite(time)) continue;
    switch (event.type) {
      case 'task.created':
        if (event.payload.dependsOnTaskIds?.length)
          taskDependencies.set(event.payload.taskId, event.payload.dependsOnTaskIds);
        break;
      case 'task.completed': {
        const taskId = event.payload.taskId;
        const lane = taskLanes.get(taskId);
        if (!lane) break;
        const point = recordedPoint(lane, time);
        if (point) {
          completedTasks.set(taskId, point);
          if (!event.executionId || event.executionId === lane.executionId) lane.resultAt ??= time;
        }
        longest = consider(point);
        break;
      }
      case 'execution.created': {
        const { executionId, taskId, parentExecutionId, previousExecutionId, start, purpose } =
          event.payload;
        if (purpose === 'advisor' || lanes.has(executionId)) break;
        const lane: Lane = {
          executionId,
          parentId: parentExecutionId,
          status: 'queued',
          point: {
            time,
            best: { durationMs: 0, trail: { executionId, previous: null } },
            linked: null,
          },
          children: [],
        };
        const parent = parentExecutionId ? lanes.get(parentExecutionId) : undefined;
        if (parent) {
          const point = recordedPoint(parent, time);
          dependOn(lane, point);
          if (point && !TERMINAL_EXECUTION_STATUSES.has(parent.status))
            edges.push({
              kind: 'fork',
              from: parent.executionId,
              to: executionId,
              fromAt: time,
              toAt: time,
            });
        }
        const previous = previousExecutionId ? lanes.get(previousExecutionId) : undefined;
        dependOn(lane, previous?.settled);
        for (const task of taskDependencies.get(taskId) ?? [])
          dependOn(lane, completedTasks.get(task));
        for (const input of start?.inputs ?? [])
          for (const version of input.artifactVersionIds) dependOn(lane, artifacts.get(version));
        lanes.set(executionId, lane);
        taskLanes.set(taskId, lane);
        longest = consider(lane.point);
        break;
      }
      case 'execution.state_changed': {
        const { executionId, to, waitingOn } = event.payload;
        const lane = lanes.get(executionId);
        if (!lane || TERMINAL_EXECUTION_STATUSES.has(lane.status)) break;
        const point = recordedPoint(lane, time);
        if (point && to === 'active' && lane.status === 'waiting_children') {
          const targets = [
            ...new Set(lane.children.map((id) => lanes.get(id) ?? taskLanes.get(id))),
          ];
          if (
            targets.every(
              (target) =>
                target?.parentId === executionId && target.settled && target.settled.time <= time,
            )
          ) {
            for (const target of targets) dependOn(lane, target?.settled);
          }
          const landed = targets.flatMap((target) => {
            const at = target?.resultAt ?? target?.settled?.time;
            return target?.parentId === executionId && at !== undefined && at <= time
              ? [{ from: target.executionId, fromAt: at }]
              : [];
          });
          if (landed.length === targets.length) {
            for (const source of landed)
              edges.push({
                kind: 'join',
                ...source,
                to: executionId,
                toAt: time,
                resumeSeq: event.runSeq,
              });
          }
        }
        lane.status = to;
        if (TERMINAL_EXECUTION_STATUSES.has(to)) lane.settled = point;
        lane.children =
          to === 'waiting_children' && waitingOn?.kind === 'children' && waitingOn.required
            ? waitingOn.targetIds
            : [];
        longest = consider(lane.point);
        break;
      }
      case 'execution.settled': {
        const lane = lanes.get(event.payload.executionId);
        if (!lane || TERMINAL_EXECUTION_STATUSES.has(lane.status)) break;
        lane.settled = recordedPoint(lane, time);
        longest = consider(lane.settled);
        lane.status = event.payload.outcome;
        break;
      }
      case 'artifact.version_created': {
        const lane = lanes.get(event.payload.authorExecutionId);
        if (!lane) break;
        const point = recordedPoint(lane, time);
        if (point) artifacts.set(event.payload.artifactVersionId, point);
        longest = consider(point);
        break;
      }
      case 'artifact.read': {
        const lane = lanes.get(event.payload.consumerExecutionId);
        longest = consumeArtifacts(lane, time, [event.payload.resolvedVersionId]);
        break;
      }
      case 'model.request_prepared': {
        const { executionId, modelCallId, inputArtifactVersionIds } = event.payload;
        const lane = lanes.get(executionId);
        if (lane && inputArtifactVersionIds?.length)
          preparedInputs.set(modelCallId, { lane, versions: inputArtifactVersionIds });
        break;
      }
      case 'effect.admitted': {
        const { kind, modelCallId, scope, effectId } = event.payload;
        if (kind !== 'model_request' || !modelCallId) break;
        const input = preparedInputs.get(modelCallId);
        if (input?.lane.executionId === scope) {
          admittedInputs.set(effectId, input);
          preparedInputs.delete(modelCallId);
        }
        break;
      }
      case 'effect.dispatch_observed': {
        const effectId = event.payload.effectId;
        const input = admittedInputs.get(effectId);
        if (input) {
          longest = consumeArtifacts(input.lane, time, input.versions);
          admittedInputs.delete(effectId);
        }
        break;
      }
      case 'effect.settled':
        admittedInputs.delete(event.payload.effectId);
        break;
    }
  }

  if (!longest || longest.durationMs === 0) return { critical: null, edges };
  const executionIds: string[] = [];
  for (let trail: Trail | null = longest.trail; trail; trail = trail.previous)
    executionIds.push(trail.executionId);
  return {
    critical: { executionIds: executionIds.reverse(), durationMs: longest.durationMs },
    edges,
  };
}

export function criticalPath(events: readonly RunEvent[]): CriticalPath | null {
  return traceTiming(events).critical;
}
