import { setTimeout as delay } from 'node:timers/promises';
import type { AutoModelChoice, ConversationGoalHead, ParsedGoalCommand } from '@corral/contracts';
import type { CorralServer } from '@corral/server';
import type { CliIO } from './index.ts';
import { CliError } from './input.ts';

interface GoalSession {
  sessionId: string;
  goalRevision: number;
  goal: ConversationGoalHead | null;
}

export async function runGoal(
  server: CorralServer,
  command: ParsedGoalCommand,
  sessionId: string | undefined,
  choice: AutoModelChoice,
  mode: 'mock' | 'live',
  newId: () => string,
  io: CliIO,
): Promise<number> {
  if (!sessionId && command.kind !== 'set')
    throw new CliError('Use --session <id> to read or clear a conversation goal.');
  const base = server.url + '/api/v1';
  const login = await fetch(base + '/session', {
    method: 'POST',
    headers: { origin: server.url, 'content-type': 'application/json' },
    body: JSON.stringify({
      token: new URLSearchParams(new URL(server.bootstrapUrl).hash.slice(1)).get('bootstrap'),
    }),
  });
  if (!login.ok) throw new CliError('Could not open the local session.');
  const headers = {
    origin: server.url,
    'content-type': 'application/json',
    cookie: login.headers.get('set-cookie')!.split(';')[0]!,
    'x-corral-csrf': login.headers.get('x-corral-csrf')!,
  };
  async function request<T>(path: string, body?: unknown): Promise<T> {
    const r = await fetch(base + path, {
      headers,
      ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    });
    const value = (await r.json()) as T & {
      receipt?: { error?: { code: string } };
      error?: { code: string };
    };
    if (!r.ok || value.receipt?.error)
      throw new CliError(value.receipt?.error?.code ?? value.error?.code ?? 'STORAGE_FAILURE');
    return value;
  }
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
        server.coordinator.getSnapshot(session.goal.currentRunId).projection;
      if (io.signal.aborted || (run && run.status === 'awaiting_user')) {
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
