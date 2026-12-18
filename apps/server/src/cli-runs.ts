import { type Clock, CreateRunRequest } from '@corral/contracts';
import {
  type Coordinator,
  createWorkStarter,
  planSessionCreate,
  planSessionEntry,
  sha256Hex,
  type WorkStarterDeps,
} from '@corral/core';
import type { Db, SqliteCorralRepository } from '@corral/storage-sqlite';
import type { z } from 'zod';

export const CliStart = CreateRunRequest.omit({
  sessionId: true,
  conversation: true,
  goal: true,
  startFrom: true,
  references: true,
});
export function startCliRun(
  input: z.infer<typeof CliStart>,
  coordinator: Coordinator,
  sessions: SqliteCorralRepository,
  clock: Clock,
  db: Db,
  admission: Pick<WorkStarterDeps, 'precheck' | 'resolvePlaybook'>,
) {
  const sessionId = 'session_cli_' + sha256Hex(input.commandId);
  const start: WorkStarterDeps['startRun'] = (request, _signal, models, options) =>
    db.transaction(() => {
      const fresh = !coordinator.hasStartCommand(input.commandId);
      const brief = request.input.brief;
      if (fresh && !sessions.session(sessionId)) {
        sessions.saveSession(
          planSessionCreate(
            {
              projectId: 'default',
              title: brief.split('\n', 1)[0]!.slice(0, 60),
            },
            { sessionId, now: clock.nowIso() },
          ),
        );
      }
      const result = coordinator.startRun(request, models, options);
      if (fresh && result.runId) {
        sessions.saveSession(
          planSessionEntry(
            sessions.session(sessionId),
            sessionId,
            {
              text: brief,
              start: request.options,
              ...(request.options.permissionMode
                ? { permissionMode: request.options.permissionMode }
                : {}),
              intent: 'next',
              state: 'started',
              commandId: input.commandId,
              runId: result.runId,
            },
            { entryId: sessionId, now: clock.nowIso() },
          ),
        );
      }
      return result;
    })();
  return createWorkStarter({
    ...admission,
    prepareModels: (profiles, mode) => coordinator.prepareModels(profiles, mode),
    previousStart: (id, hash, session) => coordinator.startResult(id, hash, session),
    startRun: start,
  }).start({ ...input, sessionId }, { newSession: { projectId: 'default', mode: 'none' } });
}
