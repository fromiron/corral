import { z } from 'zod';
import { Identifier } from './ids.ts';
export const AgentPreset = z.enum(['codex-acp', 'claude-code-acp', 'agy-acp', 'custom']);
export const AgentCommand = z
  .array(
    z
      .string()
      .min(1)
      .max(4096)
      .refine((s) => !s.includes('\0')),
  )
  .min(1)
  .max(64);
const name = z.string().trim().min(1).max(100);
export const RegisterExternalAgent = z
  .strictObject({ name: name.optional(), preset: AgentPreset, command: AgentCommand.optional() })
  .refine((v) => (v.preset === 'custom' ? !!v.command : !v.command));
export type RegisterExternalAgent = z.infer<typeof RegisterExternalAgent>;
export const UpdateExternalAgent = z.strictObject({ command: AgentCommand });
export const ExternalAgent = z.strictObject({
  agentId: Identifier,
  name,
  preset: AgentPreset,
  command: AgentCommand,
  protocol: z.literal('acp-v1'),
  accessLevel: z.enum(['read_only', 'brokered_write', 'write_denied']),
  probeState: z.enum([
    'not_checked',
    'ready',
    'not_found',
    'handshake_failed',
    'unsupported_version',
    'isolation_unavailable',
  ]),
  detectedVersion: z.string().nullable(),
  writeCheckPassed: z.strictObject({ version: z.string(), checkedAt: z.iso.datetime() }).nullable(),
  lastCheckedAt: z.iso.datetime().nullable(),
  diagnostics: z.string().nullable(),
});
export type ExternalAgent = z.infer<typeof ExternalAgent>;
export interface ExternalAgentList {
  agents: ExternalAgent[];
  presets: {
    preset: Exclude<ExternalAgent['preset'], 'custom'>;
    name: string;
    command: string[];
  }[];
}
