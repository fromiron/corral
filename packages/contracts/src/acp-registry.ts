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
const acpText = z.string().min(1).max(200);
const acpId = z.string().min(1).max(100);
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
  authMethods: z.enum(['none', 'advertised']).nullable().default(null),
  writeCheckPassed: z.strictObject({ version: z.string(), checkedAt: z.iso.datetime() }).nullable(),
  lastCheckedAt: z.iso.datetime().nullable(),
  diagnostics: z.string().nullable(),
});
export type ExternalAgent = z.infer<typeof ExternalAgent>;

export const AcpConfigSetting = z.strictObject({ configId: acpId, value: acpText });
export type AcpConfigSetting = z.infer<typeof AcpConfigSetting>;
export const ExternalAgentConfig = z
  .strictObject({
    model: AcpConfigSetting,
    reasoning: AcpConfigSetting.optional(),
  })
  .refine((config) => config.reasoning?.configId !== config.model.configId, {
    message: 'model and reasoning must set different ACP options',
  });
export type ExternalAgentConfig = z.infer<typeof ExternalAgentConfig>;

const EXTERNAL_WRITE_TOOLS = [
  'write_file',
  'delete_file',
  'move_file',
  'run_command',
  'write',
  'edit',
  'edit_hashline',
];
export const requiresExternalWriter = (role: {
  outputContract?: string | undefined;
  allowedWorkTools: readonly string[];
}) =>
  (role.outputContract !== undefined && role.outputContract !== 'review') ||
  role.allowedWorkTools.some((tool) => EXTERNAL_WRITE_TOOLS.includes(tool));

export const AcpConfigOption = z.strictObject({
  id: acpId,
  name: acpText,
  category: acpId.nullable(),
  currentValue: acpText.nullable(),
  choices: z.array(z.strictObject({ value: acpText, name: acpText })).max(64),
});
export type AcpConfigOption = z.infer<typeof AcpConfigOption>;
export const ExternalAgentCatalogModel = z.strictObject({
  modelId: acpText,
  name: acpText,
  options: z.array(AcpConfigOption).max(16).nullable(),
});
export type ExternalAgentCatalogModel = z.infer<typeof ExternalAgentCatalogModel>;
export const CatalogWarning = z.strictObject({
  code: z.enum([
    'option_probe_failed',
    'options_incomplete',
    'restore_failed',
    'teardown_unconfirmed',
  ]),
  modelId: acpText.nullable(),
});
export type CatalogWarning = z.infer<typeof CatalogWarning>;
export const CatalogFailure = z.enum([
  'not_found',
  'isolation_unavailable',
  'handshake_failed',
  'unsupported_version',
  'auth_required',
  'session_refused',
  'connection_lost',
]);
export type CatalogFailure = z.infer<typeof CatalogFailure>;
export const CatalogAttemptFailure = z.strictObject({
  reason: CatalogFailure,
  at: z.iso.datetime(),
  warnings: z.array(CatalogWarning).max(2),
});
export type CatalogAttemptFailure = z.infer<typeof CatalogAttemptFailure>;
export const ConfirmedSetting = z.strictObject({
  modelId: acpText.nullable(),
  configId: acpId,
  value: acpText,
  at: z.iso.datetime(),
});
export type ConfirmedSetting = z.infer<typeof ConfirmedSetting>;
export const ExternalAgentCatalog = z.strictObject({
  state: z.enum(['not_queried', 'reported', 'unsupported', 'failed']),
  observedAt: z.iso.datetime().nullable(),
  agentVersion: z.string().max(64).nullable(),
  modelConfigId: acpId.nullable(),
  defaultModelId: acpText.nullable(),
  models: z.array(ExternalAgentCatalogModel).max(200),
  options: z.array(AcpConfigOption).max(16),
  probeWarnings: z.array(CatalogWarning).max(202),
  failure: CatalogAttemptFailure.nullable(),
  confirmed: z.array(ConfirmedSetting).max(400),
});
export type ExternalAgentCatalog = z.infer<typeof ExternalAgentCatalog>;
export const ExternalAgentObserved = z.strictObject({
  binary: z.enum(['unknown', 'found', 'missing']),
  auth: z.enum(['unknown', 'not_required', 'accepted', 'required']),
  catalog: ExternalAgentCatalog,
  runnable: z.enum(['unknown', 'ready', 'blocked']),
});
export type ExternalAgentObserved = z.infer<typeof ExternalAgentObserved>;
export const ExternalAgentView = ExternalAgent.extend({ observed: ExternalAgentObserved });
export type ExternalAgentView = z.infer<typeof ExternalAgentView>;

export interface ExternalAgentList {
  agents: ExternalAgentView[];
  presets: {
    preset: Exclude<ExternalAgent['preset'], 'custom'>;
    name: string;
    command: string[];
  }[];
}
