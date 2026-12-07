import { ContentHash, Identifier, type RunCommand } from '@corral/contracts';
import { z } from 'zod';
import { canonicalJson } from './canonical-json.ts';
import { sha256Hex } from './definition-hash.ts';

export const CommandReceiptReference = z.strictObject({
  runId: Identifier,
  commandId: Identifier,
  digest: ContentHash,
});
export type CommandRecoveryRecord = RunCommand | z.infer<typeof CommandReceiptReference>;

export interface CommandRecovery {
  commands(runId: string): CommandRecoveryRecord[];
  pending(command: CommandRecoveryRecord): void;
  confirmed(runId: string, commandId: string): void;
}

export function commandRecoveryRecord(command: CommandRecoveryRecord): CommandRecoveryRecord {
  if (
    'type' in command &&
    command.type === 'answer_user' &&
    command.payload.answers.some((answer) => answer.attachments?.length)
  )
    return {
      runId: command.runId,
      commandId: command.commandId,
      digest: sha256Hex(canonicalJson({ ...command, commandId: '' })),
    };
  return command;
}

export function sameRecoveryCommand(a: CommandRecoveryRecord, b: CommandRecoveryRecord): boolean {
  return canonicalJson({ ...a, commandId: '' }) === canonicalJson({ ...b, commandId: '' });
}
