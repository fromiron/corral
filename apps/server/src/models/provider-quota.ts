import { Identifier, type ProviderQuotaSnapshot, ProviderQuotaWindow } from '@corral/contracts';
import { redactCredentialsAndPaths } from '@corral/core';
import { z } from 'zod';

export type ProviderQuotaReaders = Readonly<
  Partial<Record<string, (signal: AbortSignal) => Promise<readonly ProviderQuotaWindow[]>>>
>;

const STANDARD_WINDOWS = [
  ['requests', 'Requests', 'requests'],
  ['tokens', 'Tokens', 'tokens'],
] as const;
const ANTHROPIC_WINDOWS = [
  ...STANDARD_WINDOWS,
  ['input-tokens', 'Input tokens', 'tokens'],
  ['output-tokens', 'Output tokens', 'tokens'],
] as const;
const endpointWindows = z.array(ProviderQuotaWindow).max(16);
const absoluteTime = z.iso.datetime({ offset: true });

function integer(header: string | null) {
  if (header === null || !/^\d+$/.test(header)) return null;
  const number = Number(header);
  return Number.isSafeInteger(number) ? number : null;
}

function resetAt(seconds: string | null) {
  const value = integer(seconds);
  if (!value) return null;
  const at = new Date(value * 1000);
  return Number.isFinite(at.getTime()) && at.getUTCFullYear() <= 9999 ? at.toISOString() : null;
}

function subscriptionWindows(headers: Headers) {
  const windows: ProviderQuotaWindow[] = [];
  function add(label: string, raw: string | null, scale: number, reset: string | null) {
    if (!raw || !/^\d+(?:\.\d+)?$/.test(raw)) return;
    const used = Number(raw) * scale;
    if (!Number.isFinite(used) || used > 100) return;
    windows.push({ label, unit: '%', limit: 100, remaining: 100 - used, resetAt: resetAt(reset) });
  }
  for (const key of ['primary', 'secondary']) {
    const prefix = 'x-codex-' + key + '-';
    const min = integer(headers.get(prefix + 'window-minutes'));
    const label = min === 300 ? '5h' : min === 10080 ? '7d' : min ? min + 'm' : key;
    add(label, headers.get(prefix + 'used-percent'), 1, headers.get(prefix + 'reset-at'));
  }
  for (const key of ['5h', '7d']) {
    const prefix = 'anthropic-ratelimit-unified-' + key + '-';
    add(key, headers.get(prefix + 'utilization'), 100, headers.get(prefix + 'reset'));
  }
  return windows;
}

function rateLimits(headers: Headers): ProviderQuotaWindow[] {
  const windows: ProviderQuotaWindow[] = [];
  for (const [prefix, order, definitions] of [
    ['anthropic-ratelimit', 'resource-first', ANTHROPIC_WINDOWS],
    ['x-ratelimit', 'field-first', STANDARD_WINDOWS],
  ] as const) {
    for (const [resource, label, unit] of definitions) {
      if (windows.some((window) => window.label === label)) continue;
      const field = (part: string) =>
        headers.get(
          order === 'resource-first'
            ? `${prefix}-${resource}-${part}`
            : `${prefix}-${part}-${resource}`,
        );
      const remaining = integer(field('remaining'));
      const limit = integer(field('limit'));
      const reset = absoluteTime.safeParse(field('reset'));
      const resetTime = reset.success ? Date.parse(reset.data) : NaN;
      const resetAt = Number.isFinite(resetTime) ? new Date(resetTime).toISOString() : null;
      if (remaining !== null || limit !== null || resetAt !== null)
        windows.push({ label, unit, remaining, limit, resetAt });
    }
  }
  return [...subscriptionWindows(headers), ...windows];
}

export class ProviderQuota {
  private readonly headers = new Map<
    string,
    {
      revision: string | undefined;
      snapshot: ProviderQuotaSnapshot;
    }
  >();
  private readonly now: () => string;
  private readonly readers: ProviderQuotaReaders;
  private readonly revisionOf?: (providerId: string) => string | undefined;
  private readonly refreshRevision?: (providerId: string) => Promise<void>;

  constructor(
    now: () => string,
    readers: ProviderQuotaReaders = {},
    revisionOf?: (providerId: string) => string | undefined,
    refreshRevision?: (providerId: string) => Promise<void>,
  ) {
    this.now = now;
    this.readers = readers;
    this.revisionOf = revisionOf;
    this.refreshRevision = refreshRevision;
  }

  observe(providerId: string, headers: Headers, observedAt: string, revision?: string) {
    if (!Identifier.safeParse(providerId).success || revision !== this.revisionOf?.(providerId))
      return;
    const windows = rateLimits(headers);
    this.headers.set(providerId, {
      revision,
      snapshot: {
        providerId,
        source: 'response_headers',
        observedAt,
        status: windows.length ? 'reported' : 'not_reported',
        windows,
      },
    });
  }

  async read(providerId: string): Promise<ProviderQuotaSnapshot> {
    await this.refreshRevision?.(providerId);
    const revision = this.revisionOf?.(providerId);
    const reader = Object.hasOwn(this.readers, providerId) ? this.readers[providerId] : undefined;
    if (!reader) {
      const entry = this.headers.get(providerId);
      if (entry && entry.revision === revision) return entry.snapshot;
      return {
        providerId,
        source: 'response_headers',
        observedAt: this.now(),
        status: 'unsupported',
        windows: [],
      };
    }
    try {
      const signal = AbortSignal.timeout(10_000);
      const windows = endpointWindows.parse(await reader(signal)).map((window) => ({
        ...window,
        label: redactCredentialsAndPaths(window.label, []),
        unit: redactCredentialsAndPaths(window.unit, []),
      }));
      signal.throwIfAborted();
      await this.refreshRevision?.(providerId);
      if (revision !== this.revisionOf?.(providerId)) throw new Error('connection changed');
      return {
        providerId,
        source: 'provider_endpoint',
        observedAt: this.now(),
        status: windows.length ? 'reported' : 'not_reported',
        windows,
      };
    } catch {
      return {
        providerId,
        source: 'provider_endpoint',
        observedAt: this.now(),
        status: 'failed',
        windows: [],
      };
    }
  }
}
