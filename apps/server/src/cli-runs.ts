import {
  AutoModelChoice,
  type Clock,
  CorralDefinition,
  Identifier,
  type StartRunRequest,
} from '@corral/contracts';
import {
  type Coordinator,
  createAutoStarter,
  planSessionCreate,
  planSessionEntry,
  sha256Hex,
} from '@corral/core';
import type { Db, SqliteCorralRepository } from '@corral/storage-sqlite';
import { z } from 'zod';

const base = { commandId: Identifier, mode: z.enum(['mock', 'live']) };
export const CliStart = z.union([
  z.strictObject({ ...base, definition: CorralDefinition }),
  z.strictObject({ ...base, choice: AutoModelChoice, brief: z.string().min(1).max(20000) }),
]);
export function startCliRun(
  input: z.infer<typeof CliStart>,
  coordinator: Coordinator,
  sessions: SqliteCorralRepository,
  clock: Clock,
  db: Db,
) {
  const sessionId = 'session_cli_' + sha256Hex(input.commandId);
  const start = (request: StartRunRequest) =>
    db.transaction(() => {
      const fresh = !coordinator.hasStartCommand(input.commandId);
      const brief = request.definition.input.brief;
      if (fresh && !sessions.session(sessionId)) {
        sessions.saveSession(
          planSessionCreate(
            {
              projectId: 'default',
              title: brief.trim().split('\n')[0]?.slice(0, 60) || request.definition.name,
            },
            { sessionId, now: clock.nowIso() },
          ),
        );
      }
      const result = coordinator.startRun({ ...request, sessionId });
      if (fresh && result.runId) {
        sessions.saveSession(
          planSessionEntry(
            sessions.session(sessionId),
            sessionId,
            {
              text: brief || request.definition.name,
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
  if ('definition' in input) return start({ schemaVersion: '0.1', ...input });
  return createAutoStarter({ startRun: start }).start(
    { ...input, sessionId },
    { fileTools: false },
  );
}
