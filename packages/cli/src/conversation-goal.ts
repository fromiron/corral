import { setTimeout as delay } from 'node:timers/promises';
import type { AutoModelChoice, ConversationGoalHead, ParsedGoalCommand } from '@corral/contracts';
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
  choice: AutoModelChoice,
  mode: 'mock' | 'live',
  newId: () => string,
  io: CliIO,
): Promise<number> {
  if (!sessionId && command.kind !== 'set')
    throw new CliError('Use --session <id> to read or clear a conversation goal.');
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
    const started = await request<{ runId: string }>('/runs/auto', {
      schemaVersion: '0.1',
      commandId: newId(),
      sessionId: id,
      brief: command.criteria.join('\n'),
      team: 'none',
      choice,
      mode,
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
  }
  io.write(JSON.stringify({ sessionId: id, goal: session.goal }));
  return command.kind === 'set' && session.goal?.stopReason !== 'met' ? 1 : 0;
}
