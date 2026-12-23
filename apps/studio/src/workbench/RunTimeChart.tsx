import {
  type RunEvent,
  TERMINAL_EXECUTION_STATUSES,
  TERMINAL_RUN_STATUSES,
} from '@corral/contracts';
import type { RunProjection, RunSnapshot } from '@corral/core';
import {
  executionIntervals,
  executionToolEntries,
  useAgentName,
  useModelDisplayName,
} from '@corral/react';
import {
  AgentLanes,
  type AgentLanesLabels,
  executionAgentStatus,
  formatClock,
  type LaneAgent,
  type LaneHandoff,
  TabItem,
  TabPanel,
  Tabs,
  TabsList,
  useNow,
  usePresenceWord,
} from '@corral/react/components';
import { Monitor } from '@corral/react/icons';
import { useMemo, useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { RunTaskTimeline } from './RunTaskTimeline.tsx';
import { toolMarks } from './toolMarks.ts';

/** Waits that keep the work in the span: a person or another agent owes an answer. */
const ASKS = new Set(['waiting_message', 'waiting_approval']);

/** Where an execution waited on its children; an unfinished last wait of a live run is open. */
function gapsOf(row: ReturnType<typeof executionIntervals>[number], open: boolean) {
  return row.segments
    .filter((segment) => segment.status === 'waiting_children')
    .map((segment, i, all) => ({
      startedAt: Date.parse(segment.startedAt),
      endedAt:
        open && i === all.length - 1 && segment === row.segments.at(-1)
          ? Number.POSITIVE_INFINITY
          : Date.parse(segment.endedAt),
    }));
}

interface TimeChartProps {
  events: RunEvent[];
  projection: RunProjection | null;
  snapshot: RunSnapshot;
  selected: string | undefined;
  onSelect: (executionId: string) => void;
  replayAt?: number;
  group?: 'agents' | 'tasks';
}

/** The run's observed time, by agent (swimlanes of executions) or by task (actual intervals). */
export function RunTimeChart(props: TimeChartProps) {
  const t = useTranslations('RunMonitor');
  const [view, setView] = useState('agents');
  const nameOf = useAgentName(props.snapshot);
  const titles = useMemo(() => timelineTaskTitles(props.events, nameOf), [props.events, nameOf]);
  if (props.group === 'agents') return <AgentTimeline {...props} titles={titles} />;
  if (props.group === 'tasks')
    return (
      <RunTaskTimeline
        events={props.events}
        projection={props.projection}
        replayAt={props.replayAt}
        nameOf={nameOf}
        titles={titles}
        selected={props.selected}
        onSelect={props.onSelect}
      />
    );
  return (
    <Tabs value={view} onValueChange={setView}>
      <div className="px-3 pt-3">
        <TabsList aria-label={t('timeViews')}>
          <TabItem value="agents" label={t('byAgent')} />
          <TabItem value="tasks" label={t('byTask')} />
        </TabsList>
      </div>
      <TabPanel value="agents">
        <AgentTimeline {...props} titles={titles} />
      </TabPanel>
      <TabPanel value="tasks">
        <RunTaskTimeline
          events={props.events}
          projection={props.projection}
          replayAt={props.replayAt}
          nameOf={nameOf}
          titles={titles}
          selected={props.selected}
          onSelect={props.onSelect}
        />
      </TabPanel>
    </Tabs>
  );
}

/**
 * The run's observed time as the kit's swimlanes: one lane per agent node, every execution
 * (each retry and round) its own span named by what it created and marked with the tools
 * it used, broken where it waited on another agent, answers and approvals tinted inside it, and
 * observed delegations linked. While the run is live the open spans grow to the present; once it
 * ended the window stops at the last record.
 */
function AgentTimeline({
  events,
  projection,
  snapshot,
  selected,
  onSelect,
  replayAt,
  titles,
}: TimeChartProps & { titles: ReadonlyMap<string, string> }) {
  const t = useTranslations('RunMonitor');
  const lanesText = useTranslations('RunMonitor.lanes');
  const modelName = useModelDisplayName();
  const status = usePresenceWord();
  const nameOf = useAgentName(snapshot);
  const format = useFormatter();
  const live = projection ? !TERMINAL_RUN_STATUSES.has(projection.status) : false;
  const previewControls = projection?.previewControlIntervals;
  const activePreview = live && previewControls?.some((interval) => !interval.endedAt);
  // Waiting for the person or paused, the run records nothing new: its axis stops at the last
  // record instead of stretching with the clock and squeezing what was recorded.
  const held = projection?.status === 'awaiting_user' || projection?.status === 'paused';
  const clock = useNow(1000, replayAt === undefined && live && (!held || activePreview === true));
  const rows = useMemo(() => executionIntervals(events), [events]);
  const tools = useMemo(() => executionToolEntries(events), [events]);
  const { created, authors } = useMemo(() => {
    const names = new Map<string, string[]>();
    const authors = new Map<string, { executionId: string; at: number }>();
    for (const event of events) {
      if (event.type !== 'artifact.version_created') continue;
      const own = names.get(event.payload.authorExecutionId) ?? [];
      if (!own.includes(event.payload.name)) own.push(event.payload.name);
      names.set(event.payload.authorExecutionId, own);
      authors.set(event.payload.artifactVersionId, {
        executionId: event.payload.authorExecutionId,
        at: Date.parse(event.recordedAt),
      });
    }
    return { created: names, authors };
  }, [events]);
  const labels = useMemo<Partial<AgentLanesLabels>>(
    () => ({
      running: (count) => lanesText('running', { count }),
      needsYou: (count) => lanesText('needsYou', { count }),
      needsYouChip: lanesText('needsYouChip'),
      // Every lane of an ended run is idle; saying so on each would be noise.
      idle: live ? lanesText('idle') : '',
      now: lanesText('now'),
      window: formatClock,
      tick: (ms) => lanesText('tick', { time: formatClock(ms) }),
      lane: (name) => name,
      timing: (task, now) => formatClock((task.endedAt ?? now) - task.startedAt),
      needsYouLine: (what) => lanesText('needsYouLine', { what }),
      review: lanesText('review'),
      announce: (count) => lanesText('announce', { count }),
    }),
    [lanesText, live],
  );
  const board = useMemo(() => {
    if (!rows.length) return null;
    const start = Math.min(
      ...rows.map((row) => Date.parse(row.startedAt)),
      ...(previewControls ?? []).map((interval) => Date.parse(interval.startedAt)),
    );
    const latest = Date.parse(events.at(-1)?.recordedAt ?? '');
    const end = Math.max(
      ...rows.map((row) => Date.parse(row.endedAt)),
      ...(previewControls?.length && Number.isFinite(latest) ? [latest] : []),
    );
    const agents: LaneAgent[] = [...Map.groupBy(rows, (row) => row.taskId)].map(
      ([taskId, lane]) => {
        const first = lane[0];
        const execution = first ? projection?.executions[first.executionId] : undefined;
        const name = nameOf(first?.purpose ?? 'main', execution?.name);
        const profile = execution?.modelProfile;
        const model =
          profile && projection
            ? modelName(profile, projection.mode, projection.modelProfiles[profile])
            : undefined;
        return {
          id: taskId,
          name,
          ...(model ? { model } : {}),
          tasks: lane.map((row) => {
            const title = titles.get(row.taskId);
            const output = created.get(row.executionId)?.join(', ');
            const round = projection?.round;
            const used = [...new Set((tools.get(row.executionId) ?? []).map((tool) => tool.name))];
            const marks = toolMarks(used).slice(0, 3);
            const state = executionAgentStatus(row.status);
            const statusLabel = status(row.status);
            const open = live && !TERMINAL_EXECUTION_STATUSES.has(row.status);
            return {
              id: row.executionId,
              label: [
                title,
                round && round > 1 ? t('iteration', { number: round }) : null,
                output === title ? null : output,
                !title && !output ? name : null,
                row.attemptNo > 1 ? t('attempt', { number: row.attemptNo }) : null,
              ]
                .filter(Boolean)
                .join(' · '),
              status: state,
              statusLabel,
              startedAt: Date.parse(row.startedAt),
              ...(open ? {} : { endedAt: Date.parse(row.endedAt) }),
              ...(marks.length ? { tools: marks } : {}),
              ...(used.length ? { details: used } : {}),
              ...(state === 'waiting' ? { ask: { title: statusLabel } } : {}),
              // Waiting on another agent leaves the span; waiting on an answer or approval stays in it.
              waits: row.segments
                .filter((segment) => ASKS.has(segment.status))
                .map((segment) => ({
                  startedAt: Date.parse(segment.startedAt),
                  endedAt: Date.parse(segment.endedAt),
                })),
              gaps: gapsOf(row, open),
              buttonProps: { 'data-execution-id': row.executionId },
            };
          }),
        };
      },
    );
    const known = new Set(rows.map((row) => row.executionId));
    if (previewControls?.length) {
      const label = t('humanPreviewControl');
      agents.push({
        id: 'preview-control-observations',
        name: label,
        logo: Monitor,
        observation: true,
        tasks: previewControls.map((interval) => ({
          id: `preview-${interval.leaseId}-${interval.takenEpoch}`,
          label,
          status: interval.endedAt || !live ? 'done' : 'running',
          startedAt: Date.parse(interval.startedAt),
          ...(interval.endedAt || !live || replayAt !== undefined
            ? { endedAt: interval.endedAt ? Date.parse(interval.endedAt) : (replayAt ?? end) }
            : {}),
          observation: {
            detail: t(
              interval.snapshotRef
                ? 'previewSnapshotReady'
                : interval.endedAt || !live
                  ? 'previewSnapshotUnavailable'
                  : 'previewControlActive',
            ),
          },
        })),
      });
    }
    const byId = new Map(rows.map((row) => [row.executionId, row]));
    const handoffs: LaneHandoff[] = rows.flatMap((row) => {
      const parent = projection?.executions[row.executionId]?.parentExecutionId;
      const from = parent ? byId.get(parent) : undefined;
      if (!parent || !from) return [];
      const childStart = Date.parse(row.startedAt);
      const childEnd = Date.parse(row.endedAt);
      // A delegation leaves where the parent stopped to wait for this child, when it did.
      const gap = gapsOf(from, live && !TERMINAL_EXECUTION_STATUSES.has(from.status)).find(
        (wait) => wait.endedAt >= childStart && wait.startedAt <= childEnd,
      );
      return [{ from: parent, to: row.executionId, fromAt: gap?.startedAt ?? childStart }];
    });
    // Work handed over: an artifact runs from its creation on the author's span to the moment
    // another execution read it or put it in its model input, once per pair of executions.
    const linked = new Set(handoffs.map((link) => `${link.from}>${link.to}`));
    for (const use of artifactUses(events)) {
      const source = authors.get(use.versionId);
      if (!source || source.executionId === use.executionId) continue;
      if (!known.has(source.executionId) || !known.has(use.executionId)) continue;
      const key = `${source.executionId}>${use.executionId}`;
      if (linked.has(key)) continue;
      linked.add(key);
      handoffs.push({
        from: source.executionId,
        to: use.executionId,
        fromAt: source.at,
        toAt: use.at,
      });
    }
    return { start, end, agents, handoffs };
  }, [
    rows,
    tools,
    titles,
    created,
    authors,
    events,
    projection,
    previewControls,
    live,
    replayAt,
    t,
    status,
    nameOf,
    modelName,
  ]);

  if (!board) return <p className="p-3 text-body text-muted-foreground">{t('noIntervals')}</p>;
  const calls = rows.find((row) => row.executionId === selected)?.calls ?? [];
  const longest = Math.max(1, ...calls.map((call) => call.durationMs));
  // Model calls go by their order in the execution, tools by name; identifiers stay out.
  const modelOrder = calls.filter((call) => call.kind === 'model').map((call) => call.callId);
  const callName = (call: (typeof calls)[number]) =>
    call.kind === 'model'
      ? t('modelCall', { no: modelOrder.indexOf(call.callId) + 1 })
      : (projection?.toolCalls[call.callId]?.name ?? t('tool'));
  const milliseconds = (value: number) =>
    t('milliseconds', { value: format.number(value, { maximumFractionDigits: 0 }) });
  const lastRecord = Date.parse(events.at(-1)?.recordedAt ?? '');
  const now =
    replayAt ??
    (!live
      ? board.end
      : held && !activePreview
        ? Math.max(board.end, Number.isFinite(lastRecord) ? lastRecord : board.end)
        : Math.max(clock, board.end));
  const endAt = replayAt ?? (live ? undefined : board.end);
  return (
    <section aria-label={t('time')} className="flex h-full flex-col gap-3 overflow-auto p-3">
      <AgentLanes
        agents={board.agents}
        handoffs={board.handoffs}
        startAt={board.start}
        now={now}
        {...(endAt === undefined ? {} : { endAt })}
        // The tab names the lanes and the run header carries the state and the elapsed time.
        className="[&>header]:hidden"
        selectedTaskId={selected ?? null}
        onSelectTask={onSelect}
        labels={labels}
      />
      {calls.length ? (
        <ul
          data-call-breakdown
          aria-label={t('callBreakdown')}
          className="grid min-w-0 grid-cols-[minmax(0,12rem)_1fr_auto] items-center gap-x-3 gap-y-1.5 text-caption text-muted-foreground"
        >
          {calls.map((call) => (
            <li key={`${call.kind}:${call.callId}`} className="contents">
              <span className="truncate text-foreground">{callName(call)}</span>
              <span className="h-1.5 min-w-0 rounded-full bg-muted" aria-hidden>
                <span
                  data-call-bar
                  className="block h-full rounded-full"
                  style={{
                    width: `${Math.max(2, (call.durationMs / longest) * 100)}%`,
                    background: call.kind === 'model' ? 'var(--emphasis)' : 'var(--success)',
                  }}
                />
              </span>
              <span className="text-right tabular-nums">{milliseconds(call.durationMs)}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function timelineTaskTitles(
  events: readonly RunEvent[],
  nameOf: (purpose: string, recorded?: string) => string,
) {
  const groups = new Map<string, { taskId: string; label?: string | undefined }[]>();
  for (const event of events) {
    if (event.type !== 'task.created') continue;
    const task = event.payload;
    const name = task.label?.trim() ? task.label : nameOf(task.purpose, task.name);
    const siblings = groups.get(name);
    if (siblings) siblings.push(task);
    else groups.set(name, [task]);
  }
  const titles = new Map<string, string>();
  for (const [name, siblings] of groups) {
    for (const [index, task] of siblings.entries()) {
      if (siblings.length > 1) titles.set(task.taskId, `${index + 1}. ${name}`);
      else if (task.label?.trim()) titles.set(task.taskId, name);
    }
  }
  return titles;
}

/** Every observed use of an artifact version by an execution, in record order. */
function artifactUses(events: readonly RunEvent[]) {
  return events.flatMap((event) => {
    const at = Date.parse(event.recordedAt);
    if (event.type === 'artifact.read')
      return [
        {
          versionId: event.payload.resolvedVersionId,
          executionId: event.payload.consumerExecutionId,
          at,
        },
      ];
    if (event.type === 'model.request_prepared')
      return event.payload.inputArtifactVersionIds.map((versionId) => ({
        versionId,
        executionId: event.payload.executionId,
        at,
      }));
    return [];
  });
}
