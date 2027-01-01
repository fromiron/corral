import { z } from 'zod';
import { AcpRegistryInstallation } from './acp-registry-install.ts';
import { Identifier } from './ids.ts';
export const AgentPreset = z.enum(['codex-acp', 'claude-code-acp', 'agy-acp', 'custom']);
export type AgentPreset = z.infer<typeof AgentPreset>;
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
export const AcpProtocolPreference = z.enum(['v1', 'auto', 'v2']);
export type AcpProtocolPreference = z.infer<typeof AcpProtocolPreference>;
export const AcpProtocolVersion = z.union([z.literal(1), z.literal(2)]);
export type AcpProtocolVersion = z.infer<typeof AcpProtocolVersion>;
const environmentName = z
  .string()
  .max(128)
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/);
const environmentValue = z
  .string()
  .max(8192)
  .refine((value) => !value.includes('\0'))
  .nullable();
const environmentEntry = z.strictObject({ name: environmentName, value: environmentValue });
const uniqueNames = (entries: readonly { name: string }[]) =>
  new Set(entries.map((entry) => entry.name)).size === entries.length;
export const ExternalAgentEnvironment = z.array(environmentEntry).max(64).refine(uniqueNames);
export type ExternalAgentEnvironment = z.infer<typeof ExternalAgentEnvironment>;
const customModels = z
  .array(
    z
      .string()
      .trim()
      .min(1)
      .max(200)
      .refine((value) => !value.includes('\0')),
  )
  .max(64)
  .refine((models) => new Set(models).size === models.length);
export const RegisterExternalAgent = z
  .strictObject({
    name: name.optional(),
    preset: AgentPreset,
    command: AgentCommand.optional(),
    environment: ExternalAgentEnvironment.optional(),
    customModels: customModels.optional(),
    protocolPreference: AcpProtocolPreference.optional(),
  })
  .refine((v) => (v.preset === 'custom' ? !!v.command : !v.command));
export type RegisterExternalAgent = z.infer<typeof RegisterExternalAgent>;
export const UpdateExternalAgent = z
  .strictObject({
    command: AgentCommand.optional(),
    environment: z
      .array(environmentEntry.partial({ value: true }))
      .max(64)
      .refine(uniqueNames)
      .optional(),
    customModels: customModels.optional(),
    modelAvailability: z.strictObject({ modelId: acpText, enabled: z.boolean() }).optional(),
    protocolPreference: AcpProtocolPreference.optional(),
  })
  .refine(
    ({ command, environment, customModels, modelAvailability, protocolPreference }) =>
      !!(command || environment || customModels || modelAvailability || protocolPreference),
  );
export type UpdateExternalAgent = z.infer<typeof UpdateExternalAgent>;
export function updatedAgentAvailability(
  previous: string[] | undefined,
  change: UpdateExternalAgent['modelAvailability'],
) {
  if (!change) return {};
  const disabled = new Set(previous);
  if (change.enabled) disabled.delete(change.modelId);
  else disabled.add(change.modelId);
  return { disabledModels: [...disabled] };
}
export const ExternalAgent = z.strictObject({
  agentId: Identifier,
  name,
  preset: AgentPreset,
  command: AgentCommand,
  environment: ExternalAgentEnvironment.optional(),
  customModels: customModels.optional(),
  disabledModels: z.array(acpText).optional(),
  installation: AcpRegistryInstallation.optional(),
  protocol: z.literal('acp-v1'),
  protocolPreference: AcpProtocolPreference.optional(),
  probeState: z.enum([
    'not_checked',
    'ready',
    'not_found',
    'handshake_failed',
    'unsupported_version',
  ]),
  imageInput: z.boolean().nullish(),
  detectedVersion: z.string().nullable(),
  detectedProtocolVersion: AcpProtocolVersion.nullable().optional(),
  authMethods: z.enum(['none', 'advertised']).nullable().default(null),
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

export const isAcpReasoningCategory = (category: unknown) =>
  category === 'thought_level' || category === 'thinking';

export const isAcpModelOption = (option: { id: string; category?: unknown }) =>
  option.category === 'model' || (option.id === 'model' && option.category == null);

export const isAcpReadOnlyMode = (id: string) =>
  ['read-only', 'readonly', 'read_only'].includes(id.toLowerCase());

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
  protocolVersion: AcpProtocolVersion.nullable().optional(),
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
export const ExternalAgentView = ExternalAgent.omit({ environment: true }).extend({
  environment: z
    .array(z.strictObject({ name: environmentName, kind: z.enum(['set', 'unset']) }))
    .max(64)
    .optional(),
  observed: ExternalAgentObserved,
});
export type ExternalAgentView = z.infer<typeof ExternalAgentView>;

export interface ExternalAgentList {
  agents: ExternalAgentView[];
  presets: {
    preset: Exclude<ExternalAgent['preset'], 'custom'>;
    name: string;
    command: string[];
    onPath?: boolean;
  }[];
}

export interface ExternalAgentLogin {
  url: string | null;
}
