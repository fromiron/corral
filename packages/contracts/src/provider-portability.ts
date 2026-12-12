import { z } from 'zod';
import { AgentPreset } from './acp-registry.ts';
import { ContentHash } from './harness.ts';
import { Identifier } from './ids.ts';

export const CliSessionSource = z.enum(['claude_code', 'codex']);
export type CliSessionSource = z.infer<typeof CliSessionSource>;

const CliHistorySummary = z.strictObject({
  source: CliSessionSource,
  observedAt: z.iso.datetime(),
  messageCount: z.int().min(1).max(200),
  omittedMessageCount: z.int().nonnegative(),
});
export const CliImportOrigin = CliHistorySummary.extend({ importedAt: z.iso.datetime() });
export type CliImportOrigin = z.infer<typeof CliImportOrigin>;
export const CliImportCandidate = CliHistorySummary.extend({
  candidateId: ContentHash,
  title: z.string().min(1).max(120),
});
export type CliImportCandidate = z.infer<typeof CliImportCandidate>;
export const CliImportScan = z.strictObject({
  candidates: z.array(CliImportCandidate).max(200),
  limited: z.boolean(),
});
export type CliImportScan = z.infer<typeof CliImportScan>;
export const CliImportSelection = CliImportCandidate.pick({ candidateId: true });

export const ImportedCliMessage = z.strictObject({
  index: z.int().positive(),
  role: z.enum(['user', 'assistant']),
  text: z.string().min(1),
  at: z.iso.datetime(),
});
export type ImportedCliMessage = z.infer<typeof ImportedCliMessage>;
export const ImportedCliHistory = z.strictObject({
  origin: CliImportOrigin,
  messages: z.array(ImportedCliMessage).min(1).max(200),
});
export type ImportedCliHistory = z.infer<typeof ImportedCliHistory>;

const RuntimeKind = z.enum(['pi', 'external_acp']);
export const ProviderContinuationTarget = z.strictObject({
  kind: RuntimeKind,
  key: z.string().min(1).max(200),
  label: z.string().min(1).max(200),
  nodeId: Identifier,
  providerId: Identifier.optional(),
  externalAgentPreset: AgentPreset.optional(),
});
export type ProviderContinuationTarget = z.infer<typeof ProviderContinuationTarget>;

export const PROVIDER_HANDOFF_BYTES = 16_384;
export const PROVIDER_HANDOFF_CHARACTERS = 8_192;
export const ProviderHandoffMetadata = z.strictObject({
  portableVersion: z.literal(1).optional(),
  sourceKind: z.enum(['pi', 'external_acp', 'imported']),
  sourceRunId: Identifier.nullable(),
  sourceSessionId: Identifier,
  sourceLabel: z.string().min(1).max(200),
  sourceProviderId: Identifier.optional(),
  sourceCli: CliSessionSource.optional(),
  targetKind: RuntimeKind,
  targetLabel: z.string().min(1).max(200),
  targetProviderId: Identifier.optional(),
  builtAt: z.iso.datetime(),
  unobservedSource: z.boolean(),
  byteBudget: z.int().nonnegative().max(PROVIDER_HANDOFF_BYTES),
  characterBudget: z.int().positive().max(PROVIDER_HANDOFF_CHARACTERS),
  byteCount: z.int().nonnegative().max(PROVIDER_HANDOFF_BYTES),
  characterCount: z.int().nonnegative().max(PROVIDER_HANDOFF_CHARACTERS),
  textHash: ContentHash,
  includedCount: z.int().nonnegative(),
  omittedRange: z
    .strictObject({
      omittedCount: z.int().positive(),
      firstIndex: z.int().positive(),
      lastIndex: z.int().positive(),
      firstRunId: Identifier.optional(),
      lastRunId: Identifier.optional(),
    })
    .nullable(),
});
export type ProviderHandoffMetadata = z.infer<typeof ProviderHandoffMetadata>;
export const ProviderHandoffPacket = z.strictObject({
  metadata: ProviderHandoffMetadata,
  text: z.string().max(PROVIDER_HANDOFF_CHARACTERS),
});
export type ProviderHandoffPacket = z.infer<typeof ProviderHandoffPacket>;

export const ProviderQuotaWindow = z.strictObject({
  label: z.string().min(1).max(100),
  remaining: z.number().nonnegative().nullable(),
  limit: z.number().nonnegative().nullable(),
  unit: z.string().min(1).max(48),
  resetAt: z.iso.datetime().nullable(),
});
export type ProviderQuotaWindow = z.infer<typeof ProviderQuotaWindow>;
export const ProviderQuotaSnapshot = z.strictObject({
  providerId: Identifier,
  source: z.enum(['response_headers', 'provider_endpoint']),
  observedAt: z.iso.datetime(),
  status: z.enum(['reported', 'not_reported', 'unsupported', 'failed']),
  windows: z.array(ProviderQuotaWindow).max(16),
});
export type ProviderQuotaSnapshot = z.infer<typeof ProviderQuotaSnapshot>;
