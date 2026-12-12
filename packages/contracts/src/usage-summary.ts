import { z } from 'zod';
import { Identifier } from './ids.ts';

export const UsagePeriod = z.enum(['24h', '7d', '30d', '90d']);
export type UsagePeriod = z.infer<typeof UsagePeriod>;
export const UsageQuery = z.strictObject({
  period: UsagePeriod.default('7d'),
  offset: z.coerce.number().int().min(-720).max(840).default(0),
  projectId: Identifier.optional(),
  provider: z.string().min(1).max(256).optional(),
});
export type UsageQuery = z.infer<typeof UsageQuery>;

const count = z.int().nonnegative();
const amount = z.number().nonnegative().nullable();
const usagePoint = z.strictObject({
  requests: count,
  tokens: count.nullable(),
  costUsd: amount,
});
export type UsagePoint = z.infer<typeof usagePoint>;
const totals = usagePoint.extend({
  sessions: count,
  missing: count,
  unpriced: count,
  subscriptions: count,
  estimatedTokens: count,
  retries: count,
  compactions: count,
  input: count.nullable(),
  uncached: count.nullable(),
  read: count.nullable(),
  write: count.nullable(),
  output: count.nullable(),
  reportedUsd: amount,
  estimatedUsd: amount,
  subscriptionUsd: amount,
  savingsUsd: z.number().nullable(),
  uncachedUsd: amount,
  readUsd: amount,
  writeUsd: amount,
  outputUsd: amount,
  otherUsd: amount,
});
export type UsageTotals = z.infer<typeof totals>;

export const UsageSummary = z.strictObject({
  period: UsagePeriod,
  from: z.iso.datetime(),
  through: z.iso.datetime(),
  buckets: z.array(z.iso.datetime()).max(90),
  total: totals,
  availableProviders: z.array(z.string()),
  providers: z.array(
    z.strictObject({ provider: z.string(), total: totals, points: z.array(usagePoint).max(90) }),
  ),
  models: z.array(z.strictObject({ provider: z.string(), modelId: z.string(), total: totals })),
  conversations: z.array(z.strictObject({ sessionId: Identifier, total: totals })).max(20),
});
export type UsageSummary = z.infer<typeof UsageSummary>;
