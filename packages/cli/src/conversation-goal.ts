import { setTimeout as delay } from 'node:timers/promises';
import type { ConversationGoalHead, ParsedGoalCommand, WorkOptions } from '@corral/contracts';
import { afterWorkRound } from '@corral/core';
import type { StudioConnection } from '@corral/server';
import type { CliIO } from './index.ts';
import { CliError } from './input.ts';

interface GoalSession {
  sessionId: string;
  goalRevision: number;
  goal: ConversationGoalHead | null;
}

export async function runGoal(
  studio: StudioConnection,
  attached: boolean,
  command: ParsedGoalCommand,
  sessionId: string | undefined,
  startOptions: () => Promise<Pick<WorkOptions, 'choice' | 'mode'>>,
  newId: () => string,
  io: CliIO,
): Promise<number> {
  if (!sessionId && command.kind !== 'set')
    throw new CliError('Use --session <id> to read or clear a conversation goal.');
  const options = command.kind === 'set' ? await startOptions() : null;
  if (io.signal.aborted) return 130;
  const request = <T>(path: string, body?: unknown) =>
    studio.http.json<T>(
      path,
      body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) },
    );
  const id =
    sessionId ??
    (
      await request<{ session: GoalSession }>('/sessions', {
        projectId: 'default',
        title: 'Conversation goal',
      })
    ).session.sessionId;
  const path = '/sessions/' + encodeURIComponent(id);
  const read = () => request<GoalSession>(path);
  const control = (type: 'stop_goal' | 'clear_goal', session: GoalSession) =>
    request(path + '/goal/commands', {
      type,
      commandId: newId(),
      goalId: session.goal!.goalId,
      expectedGoalRevision: session.goalRevision,
    });
  let session = await read();
  if (command.kind === 'clear' && session.goal) {
    await control('clear_goal', session);
    session = await read();
  } else if (command.kind === 'set') {
    if (io.signal.aborted) return 130;
    const started = await request<{ runId: string; requestId: string }>('/runs', {
      schemaVersion: '0.1',
      commandId: newId(),
      sessionId: id,
      brief: command.criteria.join('\n'),
      ...options,
      goal: { criteria: command.criteria, expectedGoalRevision: session.goalRevision },
    });
    session = await read();
    while (session.goal?.goalId === started.runId && session.goal.phase !== 'stopped') {
      const run =
        session.goal.currentRunId &&
        (await studio.transport.getSnapshot(session.goal.currentRunId)).projection;
      if (io.signal.aborted || (run && run.status === 'awaiting_user')) {
        if (attached && !io.signal.aborted) {
          io.write(
            JSON.stringify({
              sessionId: id,
              goal: session.goal,
              runUrl: studio.origin + '/runs/' + session.goal.currentRunId,
            }),
          );
          return 3;
        }
        await control('stop_goal', session);
        io.write(JSON.stringify({ sessionId: id, goal: (await read()).goal }));
        return io.signal.aborted ? 130 : 3;
      }
      await delay(100);
      session = await read();
    }
    if (
      session.goal?.goalId === started.runId &&
      session.goal.stopReason === 'met' &&
      session.goal.latestResultRunId
    ) {
      const runId = session.goal.latestResultRunId;
      const { work, needsApproval } = await afterWorkRound(
        studio.transport,
        started.requestId,
        runId,
        {
          signal: io.signal,
          newCommandId: newId,
          waitForChange: () => delay(100),
          approval: attached ? 'leave' : 'cancel',
        },
      );
      if (work.phase !== 'completed') {
        io.write(
          JSON.stringify({
            sessionId: id,
            goal: session.goal,
            status: work.phase,
            ...(attached && needsApproval
              ? { runUrl: studio.origin + '/runs/' + encodeURIComponent(runId) }
              : {}),
          }),
        );
        return io.signal.aborted ? 130 : needsApproval ? 3 : 1;
      }
    }
  }
  io.write(JSON.stringify({ sessionId: id, goal: session.goal }));
  return command.kind === 'set' && session.goal?.stopReason !== 'met' ? 1 : 0;
}
