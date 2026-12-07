import { RunCommand, RunEvent } from '@corral/contracts';
import {
  CommandReceiptReference,
  type CommandRecovery,
  type CommandRecoveryRecord,
  commandRecoveryRecord,
  sameRecoveryCommand,
} from '@corral/core';

export interface RecoveryStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface RunRecovery extends CommandRecovery {
  events(runId: string): RunEvent[];
  committed(runId: string, events: RunEvent[]): void;
}

const recoveryKey = (namespace: string, runId: string, kind: 'commands' | 'events') =>
  `corral:run-recovery:v1:${encodeURIComponent(namespace)}:${encodeURIComponent(runId)}:${kind}`;

export function createRunCommandRecovery(
  storage: Pick<RecoveryStorage, 'getItem' | 'setItem'>,
  namespace: string,
): CommandRecovery {
  if (!namespace) throw new Error('A recovery host namespace is required.');
  const key = (runId: string) => recoveryKey(namespace, runId, 'commands');
  const saveCommands = (runId: string, values: CommandRecoveryRecord[]) => {
    try {
      const raw = JSON.stringify(values);
      if (values.length > 100 || raw.length > 2 * 1024 * 1024) throw new Error();
      storage.setItem(key(runId), raw);
    } catch {
      throw new Error(
        'Could not save command recovery state. Check the host receipt before retrying.',
      );
    }
  };
  const commands = (runId: string): CommandRecoveryRecord[] => {
    try {
      const raw = storage.getItem(key(runId));
      if (!raw) return [];
      if (raw.length > 2 * 1024 * 1024) throw new Error();
      const values: unknown = JSON.parse(raw);
      if (!Array.isArray(values) || values.length > 100) throw new Error();
      const parsed = values.map((value) =>
        value && typeof value === 'object' && 'digest' in value
          ? CommandReceiptReference.parse(value)
          : RunCommand.parse(value),
      );
      if (
        parsed.some((command) => command.runId !== runId) ||
        new Set(parsed.map((command) => command.commandId)).size !== parsed.length
      )
        throw new Error();
      const records = parsed.map(commandRecoveryRecord);
      if (records.some((record, index) => record !== parsed[index])) saveCommands(runId, records);
      return records;
    } catch {
      throw new Error('Command recovery storage is unavailable or invalid. No command was resent.');
    }
  };
  return {
    commands,
    pending(command) {
      const record = commandRecoveryRecord(command);
      const saved = commands(command.runId);
      const prior = saved.find((entry) => entry.commandId === command.commandId);
      if (prior && !sameRecoveryCommand(prior, record))
        throw new Error('A recovery command ID already belongs to another request.');
      if (!prior) saveCommands(command.runId, [...saved, record]);
    },
    confirmed(runId, commandId) {
      saveCommands(
        runId,
        commands(runId).filter((command) => command.commandId !== commandId),
      );
    },
  };
}

export function createRunRecovery(storage: RecoveryStorage, namespace: string): RunRecovery {
  const key = (runId: string) => recoveryKey(namespace, runId, 'events');
  return {
    ...createRunCommandRecovery(storage, namespace),
    events(runId) {
      try {
        const raw = storage.getItem(key(runId));
        if (!raw || raw.length > 4 * 1024 * 1024) return [];
        const values: unknown = JSON.parse(raw);
        if (!Array.isArray(values)) return [];
        const parsed = values.map((value) => RunEvent.parse(value));
        if (parsed.some((event, index) => event.runId !== runId || event.runSeq !== index + 1))
          return [];
        return parsed;
      } catch {
        // A lost event cache is replayable. A cursor alone must never skip missing history.
        return [];
      }
    },
    committed(runId, events) {
      try {
        const value = JSON.stringify(events);
        if (value.length > 4 * 1024 * 1024) storage.removeItem(key(runId));
        else storage.setItem(key(runId), value);
      } catch {
        // Keep the previous contiguous prefix; the server supplies every missing event.
      }
    },
  };
}
