import { setImmediate as yieldToServer } from 'node:timers/promises';
import type {
  ModelAttempt,
  UsagePoint,
  UsageQuery,
  UsageSummary,
  UsageTotals,
} from '@corral/contracts';
import { type Db, openReadOnlyDatabase } from '@corral/storage-sqlite';

const hour = 3_600_000;
const day = hour * 24;
const costs = ['uncachedUsd', 'readUsd', 'writeUsd', 'outputUsd'] as const;
type Values = {
  [K in keyof UsageTotals as null extends UsageTotals[K] ? K : never]: UsageTotals[K];
};

const point = (): UsagePoint => ({ tokens: null, costUsd: null, requests: 0 });
function empty(): UsageTotals {
  return {
    ...point(),
    sessions: 0,
    retries: 0,
    compactions: 0,
    estimatedTokens: 0,
    missing: 0,
    unpriced: 0,
    subscriptions: 0,
    input: null,
    uncached: null,
    output: null,
    read: null,
    write: null,
    reportedUsd: null,
    estimatedUsd: null,
    subscriptionUsd: null,
    savingsUsd: null,
    uncachedUsd: null,
    readUsd: null,
    writeUsd: null,
    outputUsd: null,
    otherUsd: null,
  };
}

function amounts(u: ModelAttempt['usage']): Values {
  const {
    inputTokens: input,
    cacheReadTokens: read,
    cacheWriteTokens: write,
    outputTokens: output,
  } = u;
  const uncached =
    input !== null && read !== null && write !== null && input >= read + write
      ? input - read - write
      : null;
  const tokens = input === null && output === null ? null : (input ?? 0) + (output ?? 0);
  const rates = u.pricing?.usdPerMillion;
  const reportedUsd = u.costStatus === 'reported' ? u.costUsd : null;
  const estimatedUsd = u.costStatus === 'estimated' ? u.costUsd : null;
  const values: Values = {
    tokens,
    input,
    uncached,
    read,
    write,
    output,
    costUsd: reportedUsd ?? estimatedUsd,
    reportedUsd,
    estimatedUsd,
    subscriptionUsd: null,
    savingsUsd: null,
    uncachedUsd: null,
    readUsd: null,
    writeUsd: null,
    outputUsd: null,
    otherUsd: reportedUsd ?? estimatedUsd,
  };
  if (!rates || uncached === null || output === null || read === null || write === null)
    return values;
  const million = 1_000_000;
  const parts = {
    uncachedUsd: (uncached * rates.input) / million,
    readUsd: (read * rates.cacheRead) / million,
    writeUsd: (write * rates.cacheWrite) / million,
    outputUsd: (output * rates.output) / million,
  };
  const sum = costs.reduce((acc, key) => acc + parts[key], 0);
  if (u.costStatus === 'subscription' && Object.values(rates).some((n) => n > 0)) {
    values.costUsd = sum;
    values.subscriptionUsd = sum;
  }
  if (values.costUsd !== null && Math.abs(values.costUsd - sum) < 1e-9) {
    Object.assign(values, parts);
    values.otherUsd = null;
    values.savingsUsd =
      (read * (rates.input - rates.cacheRead) + write * (rates.input - rates.cacheWrite)) / million;
  }
  return values;
}

const sumKnown = (sum: number | null, value: number | null) =>
  value === null ? sum : (sum ?? 0) + value;

class Aggregate {
  readonly total = empty();
  private readonly sessions = new Set<string>();

  add(row: ModelAttempt, sessionId: string | null, values: Values) {
    const t = this.total;
    if (sessionId) this.sessions.add(sessionId);
    t.sessions = this.sessions.size;
    t.requests++;
    if (row.intent.purpose === 'retry' || row.intent.retryIndex) t.retries++;
    if (row.intent.purpose === 'compaction') t.compactions++;
    if (row.usage.source === 'estimated') t.estimatedTokens++;
    if (row.usage.costStatus === 'subscription') t.subscriptions++;
    if (values.input === null || values.output === null) t.missing++;
    if (values.costUsd === null) t.unpriced++;
    t.tokens = sumKnown(t.tokens, values.tokens);
    t.input = sumKnown(t.input, values.input);
    t.uncached = sumKnown(t.uncached, values.uncached);
    t.read = sumKnown(t.read, values.read);
    t.write = sumKnown(t.write, values.write);
    t.output = sumKnown(t.output, values.output);
    t.costUsd = sumKnown(t.costUsd, values.costUsd);
    t.reportedUsd = sumKnown(t.reportedUsd, values.reportedUsd);
    t.estimatedUsd = sumKnown(t.estimatedUsd, values.estimatedUsd);
    t.subscriptionUsd = sumKnown(t.subscriptionUsd, values.subscriptionUsd);
    t.savingsUsd = sumKnown(t.savingsUsd, values.savingsUsd);
    t.uncachedUsd = sumKnown(t.uncachedUsd, values.uncachedUsd);
    t.readUsd = sumKnown(t.readUsd, values.readUsd);
    t.writeUsd = sumKnown(t.writeUsd, values.writeUsd);
    t.outputUsd = sumKnown(t.outputUsd, values.outputUsd);
    t.otherUsd = sumKnown(t.otherUsd, values.otherUsd);
  }
}

function slot<T>(map: Map<string, T>, key: string, make: () => T): T {
  let value = map.get(key);
  if (value === undefined) {
    value = make();
    map.set(key, value);
  }
  return value;
}

function aggregateWindow(query: UsageQuery, end: number) {
  const hourly = query.period === '24h';
  const interval = hourly ? hour : day;
  const length = hourly ? 24 : Number.parseInt(query.period, 10);
  const offset = query.offset * 60_000;
  const begin = hourly
    ? end - 24 * hour
    : Math.floor((end + offset) / day) * day - offset - (length - 1) * day;
  const buckets = Array.from({ length }, (_, i) => new Date(begin + i * interval).toISOString());
  return {
    begin,
    buckets,
    index: (time: number) => Math.min(length - 1, Math.floor((time - begin) / interval)),
  };
}

export async function usageSummary(
  db: Db,
  query: UsageQuery,
  now: string,
  cancelled: () => boolean = () => false,
): Promise<UsageSummary> {
  const end = Date.parse(now);
  const { begin, buckets, index } = aggregateWindow(query, end);
  const total = new Aggregate();
  const available = new Set<string>();
  const providers = new Map<string, { stats: Aggregate; points: UsagePoint[] }>();
  const models = new Map<string, { provider: string; modelId: string; stats: Aggregate }>();
  const sessions = new Map<string, Aggregate>();
  if (db.inTransaction || db.prepare('SELECT 1 FROM model_attempts LIMIT 1').get()) {
    const reader = openReadOnlyDatabase(db.name);
    try {
      reader.exec('BEGIN');
      const rows = reader.prepare<
        [number, number, number, number, string | null, string | null],
        { record: string; sessionId: string | null }
      >(`
     SELECT a.record_json AS record,s.id AS sessionId
     FROM model_attempts a
     LEFT JOIN runs r ON r.id=json_extract(a.record_json,'$.intent.owner.runId')
     LEFT JOIN work_sessions s ON s.id=COALESCE(r.session_id,json_extract(a.record_json,'$.intent.owner.sessionId'))
     WHERE a.rowid>? AND a.rowid<=? AND unixepoch(json_extract(a.record_json,'$.startedAt'),'subsec') BETWEEN ? AND ?
       AND (? IS NULL OR COALESCE(r.project_id,s.project_id)=?)
   `);
      const pageEnd = reader.prepare<[number], { last: number }>(
        'SELECT rowid AS last FROM model_attempts WHERE rowid>? ORDER BY rowid LIMIT 1 OFFSET 511',
      );
      let after = 0;
      for (;;) {
        if (cancelled()) throw new Error('usage request cancelled');
        const next = pageEnd.get(after)?.last;
        for (const { record, sessionId } of rows.iterate(
          after,
          next ?? Number.MAX_SAFE_INTEGER,
          begin / 1000,
          end / 1000,
          query.projectId ?? null,
          query.projectId ?? null,
        )) {
          const row = JSON.parse(record) as ModelAttempt;
          const { provider, modelId } = row;
          if (row.policy?.auth === 'mock') continue;
          available.add(provider);
          if (query.provider && provider !== query.provider) continue;
          const values = amounts(row.usage);
          total.add(row, sessionId, values);
          const source = slot(providers, provider, () => ({
            stats: new Aggregate(),
            points: buckets.map(point),
          }));
          source.stats.add(row, sessionId, values);
          const bin = source.points[index(Date.parse(row.startedAt))];
          if (bin) {
            bin.requests++;
            bin.tokens = sumKnown(bin.tokens, values.tokens);
            bin.costUsd = sumKnown(bin.costUsd, values.costUsd);
          }
          slot(models, JSON.stringify([provider, modelId]), () => ({
            provider,
            modelId,
            stats: new Aggregate(),
          })).stats.add(row, sessionId, values);
          if (sessionId)
            slot(sessions, sessionId, () => new Aggregate()).add(row, sessionId, values);
        }
        if (next === undefined) break;
        after = next;
        await yieldToServer();
      }
    } finally {
      reader.close();
    }
  } else if (cancelled()) {
    throw new Error('usage request cancelled');
  }
  const work = Array.from(sessions, ([sessionId, stats]) => ({ sessionId, total: stats.total }));
  const highlights = new Set<string>();
  for (const metric of ['tokens', 'costUsd'] as const) {
    work.sort((a, b) => (b.total[metric] ?? -1) - (a.total[metric] ?? -1));
    for (const row of work.slice(0, 10)) highlights.add(row.sessionId);
  }
  return {
    period: query.period,
    from: new Date(begin).toISOString(),
    through: now,
    buckets,
    total: total.total,
    availableProviders: [...available].sort(),
    providers: Array.from(providers, ([provider, { stats, points }]) => ({
      provider,
      total: stats.total,
      points,
    })),
    models: Array.from(models.values(), ({ provider, modelId, stats }) => ({
      provider,
      modelId,
      total: stats.total,
    })),
    conversations: work.filter((s) => highlights.has(s.sessionId)),
  };
}
