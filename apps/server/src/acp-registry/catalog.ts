import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { CatalogDiscovery } from '@corral/adapter-acp';
import {
  AcpConfigOption,
  AgentCommand,
  CatalogFailure,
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
  modelConfigId: z.string().max(100).nullable(),
  defaultModelId: z.string().max(200).nullable(),
  models: z.array(ExternalAgentCatalogModel).max(200),
  options: z.array(AcpConfigOption).max(16),
  probeWarnings: z.array(CatalogWarning).max(202),
});
const Entry = z.strictObject({
  command: AgentCommand,
  reported: Reported.nullable(),
  failure: z.strictObject({ reason: CatalogFailure, at: z.iso.datetime() }).nullable(),
  confirmed: z.array(ConfirmedSetting).max(400),
});
type Entry = z.infer<typeof Entry>;
const CacheFile = z.strictObject({ version: z.literal(1), agents: z.record(z.string(), Entry) });

const keyOf = (command: readonly string[]) => JSON.stringify(command);

export class ExternalAgentCatalogCache {
  private readonly file: string | null;
  private entries: Record<string, Entry> = {};

  constructor(file: string | null) {
    this.file = file;
    this.entries = this.load();
  }

  private load(): Record<string, Entry> {
    if (!this.file) return this.entries;
    try {
      if (!existsSync(this.file) || statSync(this.file).size > 16 * 1024 * 1024) return {};
      const parsed = CacheFile.safeParse(JSON.parse(readFileSync(this.file, 'utf8')));
      return parsed.success ? parsed.data.agents : {};
    } catch {
      return {};
    }
  }

  read(command: readonly string[]): Entry | null {
    return this.entries[keyOf(command)] ?? null;
  }

  private change(command: readonly string[], edit: (entry: Entry) => Entry) {
    const all = this.load();
    const key = keyOf(command);
    const entry = Entry.parse(
      edit(all[key] ?? { command: [...command], reported: null, failure: null, confirmed: [] }),
    );
    this.entries = { ...all, [key]: entry };
    if (!this.file) return;
    ensurePrivateDirectory(dirname(this.file));
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    writeFileSync(temporary, JSON.stringify({ version: 1, agents: this.entries }), {
      mode: 0o600,
      flag: 'wx',
    });
    renameSync(temporary, this.file);
  }

  record(command: readonly string[], result: CatalogDiscovery, at: string) {
    this.change(command, (entry) =>
      result.status === 'failed'
        ? { ...entry, failure: { reason: result.reason, at } }
        : {
            ...entry,
            failure: null,
            reported: {
              state: result.status,
              observedAt: at,
              agentVersion: result.agentVersion,
              modelConfigId: result.modelConfigId,
              defaultModelId: result.defaultModelId,
              models: result.models,
              options: result.options,
              probeWarnings: result.warnings,
            },
          },
    );
  }

  confirm(command: readonly string[], setting: ConfirmedSetting) {
    this.change(command, (entry) => ({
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
