import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';
import type { CatalogDiscovery } from '@corral/adapter-acp';
import {
  AcpConfigOption,
  type AcpProtocolPreference,
  AcpProtocolVersion,
  CatalogAttemptFailure,
  CatalogWarning,
  ConfirmedSetting,
  type ExternalAgent,
  ExternalAgentCatalogModel,
  type ExternalAgentObserved,
} from '@corral/contracts';
import { z } from 'zod';
import { ensurePrivateDirectory } from '../private-files.ts';

const Reported = z.strictObject({
  state: z.enum(['reported', 'unsupported']),
  observedAt: z.iso.datetime(),
  agentVersion: z.string().max(64).nullable(),
  protocolVersion: AcpProtocolVersion.optional(),
  modelConfigId: z.string().max(100).nullable(),
  defaultModelId: z.string().max(200).nullable(),
  models: z.array(ExternalAgentCatalogModel).max(200),
  options: z.array(AcpConfigOption).max(16),
  probeWarnings: z.array(CatalogWarning).max(202),
});
const Entry = z.strictObject({
  reported: Reported.nullable(),
  failure: CatalogAttemptFailure.nullable(),
  confirmed: z.array(ConfirmedSetting).max(400),
});
type Entry = z.infer<typeof Entry>;
const CacheFile = z.strictObject({
  version: z.literal(1),
  agents: z.record(z.string().regex(/^[0-9a-f]{64}$/), Entry),
});

export const catalogKey = (scope: {
  workspace: string;
  executable: string;
  args: readonly string[];
  binding: string;
  protocolPreference?: AcpProtocolPreference | undefined;
  environment?: readonly { name: string; value: string | null }[] | undefined;
}) =>
  createHash('sha256')
    .update(
      JSON.stringify([
        scope.workspace,
        scope.executable,
        scope.args,
        scope.binding,
        ...(scope.environment?.length ? [scope.environment] : []),
        ...(scope.protocolPreference && scope.protocolPreference !== 'v1'
          ? [scope.protocolPreference]
          : []),
      ]),
    )
    .digest('hex');

const LOCK_STALE_MS = 10_000;
const pause = new Int32Array(new SharedArrayBuffer(4));
function withLock<T>(file: string, work: () => T): T {
  const lock = `${file}.lock`;
  for (let attempt = 0; ; attempt++) {
    try {
      closeSync(openSync(lock, 'wx', 0o600));
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const age = Date.now() - (statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
      if (age > LOCK_STALE_MS) rmSync(lock, { force: true });
      else if (attempt > 400) throw new Error('external agent catalog is locked');
      else Atomics.wait(pause, 0, 0, 5);
    }
  }
  try {
    return work();
  } finally {
    rmSync(lock, { force: true });
  }
}

function readCache(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

export class ExternalAgentCatalogCache {
  private readonly file: string | null;
  private entries: Record<string, Entry> = {};

  constructor(file: string | null) {
    this.file = file;
    this.entries = this.load();
  }

  private load(): Record<string, Entry> {
    const file = this.file;
    if (!file) return this.entries;
    const parsed = CacheFile.safeParse(readCache(file));
    if (parsed.success) return parsed.data.agents;
    rmSync(file, { force: true });
    return {};
  }

  read(key: string): Entry | null {
    return this.entries[key] ?? null;
  }

  private change(key: string, edit: (entry: Entry) => Entry) {
    const apply = () => {
      const all = this.load();
      const entry = Entry.parse(edit(all[key] ?? { reported: null, failure: null, confirmed: [] }));
      this.entries = { ...all, [key]: entry };
    };
    const file = this.file;
    if (!file) return apply();
    ensurePrivateDirectory(dirname(file));
    withLock(file, () => {
      apply();
      const temporary = `${file}.${randomUUID()}.tmp`;
      writeFileSync(temporary, JSON.stringify({ version: 1, agents: this.entries }), {
        mode: 0o600,
        flag: 'wx',
      });
      renameSync(temporary, file);
    });
  }

  record(key: string, result: CatalogDiscovery, at: string) {
    this.change(key, (entry) =>
      result.status === 'failed'
        ? {
            ...entry,
            failure: { reason: result.reason, at, warnings: result.warnings.slice(0, 2) },
          }
        : {
            ...entry,
            failure: null,
            reported: {
              state: result.status,
              observedAt: at,
              agentVersion: result.agentVersion,
              protocolVersion: result.protocolVersion,
              modelConfigId: result.modelConfigId,
              defaultModelId: result.defaultModelId,
              models: result.models,
              options: result.options,
              probeWarnings: result.warnings,
            },
          },
    );
  }

  confirm(key: string, setting: ConfirmedSetting) {
    this.change(key, (entry) => ({
      ...entry,
      confirmed: [
        ...entry.confirmed.filter(
          (seen) =>
            seen.modelId !== setting.modelId ||
            seen.configId !== setting.configId ||
            seen.value !== setting.value,
        ),
        setting,
      ].slice(-400),
    }));
  }
}

export function observedOf(agent: ExternalAgent, entry: Entry | null): ExternalAgentObserved {
  const reported = entry?.reported ?? null;
  const failure = entry?.failure ?? null;
  const protocolVersion =
    reported?.protocolVersion ??
    (reported && (agent.protocolPreference ?? 'v1') === 'v1' ? 1 : null);
  return {
    binary:
      agent.probeState === 'not_checked'
        ? 'unknown'
        : agent.probeState === 'not_found'
          ? 'missing'
          : 'found',
    auth:
      failure?.reason === 'auth_required'
        ? 'required'
        : reported && !failure
          ? 'accepted'
          : agent.authMethods === 'none'
            ? 'not_required'
            : 'unknown',
    catalog: {
      state: failure ? 'failed' : (reported?.state ?? 'not_queried'),
      observedAt: reported?.observedAt ?? null,
      agentVersion: reported?.agentVersion ?? null,
      protocolVersion,
      modelConfigId: reported?.modelConfigId ?? null,
      defaultModelId: reported?.defaultModelId ?? null,
      models: reported?.models ?? [],
      options: reported?.options ?? [],
      probeWarnings: reported?.probeWarnings ?? [],
      failure,
      confirmed: entry?.confirmed ?? [],
    },
    runnable:
      agent.probeState === 'not_checked'
        ? 'unknown'
        : agent.probeState === 'ready'
          ? 'ready'
          : 'blocked',
  };
}
