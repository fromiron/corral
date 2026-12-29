import { createHash, randomUUID } from 'node:crypto';
import { open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { ModelProviderConfig } from '@corral/core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { LiveModels } from '../app.ts';
import { readWorkspaceConfig, type Workspace, writeConfigFields } from '../workspace.ts';
import type { ModelCatalogService } from './catalog-service.ts';
import { connectionProfileId } from './connection-models.ts';
import { endpointClashes, registerEndpoints } from './endpoints.ts';
import {
  IMPORT_SOURCES,
  type ImportDraft,
  type ImportSource,
  MAX_IMPORT_BYTES,
  parseModelImport,
} from './imports/parsers.ts';
import type { ModelRegistry } from './registry.ts';

const previewBody = z.strictObject({
  source: z.enum(IMPORT_SOURCES),
  path: z.string().min(1).max(2000).optional(),
});
const commitBody = z.strictObject({
  previewId: z.string().uuid(),
  revision: z.string().min(1).max(100),
  selected: z
    .array(z.strictObject({ id: z.string().min(1).max(100), copyKey: z.boolean() }))
    .min(1)
    .max(20),
});
const defaultPaths: Record<ImportSource, string[]> = {
  'claude-code': ['.claude', 'settings.json'],
  codex: ['.codex', 'config.toml'],
  opencode: ['.config', 'opencode', 'opencode.json'],
  pi: ['.pi', 'agent', 'models.json'],
};
const digest = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16);
const providerId = (draft: ImportDraft) =>
  draft.baseUrl ? `import-${draft.provider}-${digest(draft.baseUrl)}` : draft.provider;
const choiceId = (draft: ImportDraft, profiles: ReturnType<ModelRegistry['profileConfigs']>) => {
  const provider = providerId(draft);
  return (
    profiles.find((item) => item.provider === provider && item.model === draft.model)?.id ??
    connectionProfileId(provider, draft.model)
  );
};

function importConflict(
  draft: ImportDraft,
  profiles: ReturnType<ModelRegistry['profileConfigs']>,
  providers: readonly ModelProviderConfig[] = [],
) {
  const provider = providerId(draft);
  if (
    providers.some(
      (item) =>
        item.id === provider && (item.baseUrl !== draft.baseUrl || item.access !== 'api_key'),
    )
  )
    return 'This connection has a different endpoint or authentication method.';
  const id = choiceId(draft, profiles);
  if (
    profiles.some(
      (item) => item.id === id && (item.provider !== provider || item.model !== draft.model),
    )
  )
    return 'A named profile already uses this ID for a different model.';
  return null;
}

export function registerModelImportRoutes(
  app: FastifyInstance,
  options: {
    workspace: Workspace;
    registry: ModelRegistry | null;
    live: LiveModels | undefined;
    /** models.dev metadata; the server shares one with endpoint model fetches. */
    catalog: ModelCatalogService | null;
    now?: () => number;
    previewId?: () => string;
  },
) {
  const { workspace, registry, live } = options;
  const now = options.now ?? Date.now;
  const nextPreviewId = options.previewId ?? randomUUID;
  const previews = new Map<
    string,
    { created: number; revision: string; drafts: ImportDraft[]; supported: boolean[] }
  >();
  const catalog = options.catalog;
  app.get('/api/v1/model-catalog/metadata', async () => catalog?.view() ?? null);
  app.post('/api/v1/model-catalog/metadata/refresh', async (_request, reply) =>
    catalog
      ? catalog.refresh()
      : reply.code(503).send({
          error: { code: 'CAPABILITY_DENIED', message: 'Live models are not configured.' },
        }),
  );
  app.post('/api/v1/model-imports/preview', async (request, reply) => {
    if (!registry || !live)
      return reply
        .code(503)
        .send({ error: { code: 'CAPABILITY_DENIED', message: 'Live models are not configured.' } });
    const body = previewBody.safeParse(request.body);
    if (!body.success)
      return reply.code(400).send({
        error: { code: 'SCHEMA_INVALID', message: 'Choose a source and configuration file.' },
      });
    let drafts: ImportDraft[];
    try {
      const path = body.data.path
        ? resolve(body.data.path)
        : join(homedir(), ...defaultPaths[body.data.source]);
      const file = await open(path, 'r');
      try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.size > MAX_IMPORT_BYTES) throw new Error();
        const bytes = Buffer.alloc(MAX_IMPORT_BYTES + 1);
        let length = 0;
        while (length < bytes.length) {
          const read = await file.read(bytes, length, bytes.length - length, null);
          if (!read.bytesRead) break;
          length += read.bytesRead;
        }
        if (length > MAX_IMPORT_BYTES) throw new Error();
        drafts = parseModelImport(body.data.source, bytes.subarray(0, length).toString('utf8'));
      } finally {
        await file.close();
      }
    } catch {
      return reply.code(400).send({
        error: {
          code: 'SCHEMA_INVALID',
          message:
            'Cannot read this model configuration. Select a valid file up to 1 MiB; model fields must use supported JSON or TOML syntax.',
        },
      });
    }
    const snapshot = readWorkspaceConfig(workspace.root);
    const profiles = snapshot.config.modelProfiles ?? registry.profileConfigs();
    const candidates = drafts.map((draft, index) => {
      const provider = providerId(draft);
      const old = snapshot.config.modelProviders?.find(
        (item) => item.id === provider && item.models.some((model) => model.id === draft.model),
      );
      const known = registry
        .catalog()
        .find((provider) => provider.providerId === draft.provider)
        ?.models.some((model) => model.id === draft.model);
      const reason =
        draft.unsupported ??
        importConflict(draft, profiles, snapshot.config.modelProviders) ??
        (!draft.baseUrl && !known
          ? 'Model is not available in the runtime provider catalog. Add a supported endpoint or choose an available model.'
          : null);
      return {
        id: String(index),
        profileId: choiceId(draft, profiles),
        provider,
        model: draft.model,
        endpoint: draft.baseUrl ?? null,
        hasKey: Boolean(draft.secret),
        supported: reason === null,
        reason,
        warnings: draft.warnings,
        change: old ? 'replace' : 'add',
        previous: old
          ? {
              provider,
              model: draft.model,
              endpoint: old.baseUrl,
            }
          : null,
      };
    });
    for (const [id, preview] of previews) if (now() - preview.created > 600000) previews.delete(id);
    const oldest = previews.keys().next().value;
    if (previews.size >= 20 && oldest) previews.delete(oldest);
    const previewId = nextPreviewId();
    previews.set(previewId, {
      created: now(),
      revision: snapshot.revision,
      drafts,
      supported: candidates.map((candidate) => candidate.supported),
    });
    return { previewId, revision: snapshot.revision, source: body.data.source, candidates };
  });
  app.post('/api/v1/model-imports/commit', async (request, reply) => {
    if (!registry || !live)
      return reply
        .code(503)
        .send({ error: { code: 'CAPABILITY_DENIED', message: 'Live models are not configured.' } });
    const body = commitBody.safeParse(request.body);
    if (!body.success)
      return reply.code(400).send({
        error: { code: 'SCHEMA_INVALID', message: 'Choose models from a current preview.' },
      });
    const preview = previews.get(body.data.previewId);
    if (!preview || now() - preview.created > 600000 || preview.revision !== body.data.revision)
      return reply.code(409).send({
        error: {
          code: 'REVISION_CONFLICT',
          message: 'Preview expired. Read the configuration again.',
        },
      });
    const ids = new Set(body.data.selected.map((selection) => selection.id));
    if (
      ids.size !== body.data.selected.length ||
      body.data.selected.some(
        (selection) =>
          !/^(0|[1-9]\d*)$/.test(selection.id) || !preview.supported[Number(selection.id)],
      )
    )
      return reply.code(400).send({
        error: {
          code: 'SCHEMA_INVALID',
          message: 'The selection contains an unavailable or duplicate model.',
        },
      });
    const snapshot = readWorkspaceConfig(workspace.root);
    const profiles = [...(snapshot.config.modelProfiles ?? registry.profileConfigs())];
    const providers = structuredClone(snapshot.config.modelProviders ?? []);
    for (const selection of body.data.selected) {
      const draft = preview.drafts[Number(selection.id)];
      if (!draft) throw new Error('Validated import candidate is missing.');
      const conflict = importConflict(draft, profiles, providers);
      if (conflict)
        return reply.code(409).send({ error: { code: 'REVISION_CONFLICT', message: conflict } });
      if (draft.baseUrl) {
        const id = providerId(draft);
        let provider = providers.find((item) => item.id === id);
        if (!provider) {
          provider = {
            id,
            name: draft.provider,
            baseUrl: draft.baseUrl,
            access: 'api_key',
            models: [],
          };
          providers.push(provider);
        }
        // Imported metadata never grants reasoning/image capabilities.
        if (!provider.models.some((model) => model.id === draft.model))
          provider.models.push({ id: draft.model, reasoning: false, imageInput: false });
      }
    }
    const written = writeConfigFields(
      workspace.root,
      { modelProviders: providers },
      body.data.revision,
      (config) => {
        const endpoints = registry.endpointsFor(config.modelProviders);
        return [
          ...endpointClashes(live.models, endpoints),
          ...registry.unknownProviders(config.modelProfiles ?? [], endpoints),
        ];
      },
    );
    if (!written.ok)
      return reply.code(written.conflict ? 409 : 400).send({
        error: {
          code: written.conflict ? 'REVISION_CONFLICT' : 'SCHEMA_INVALID',
          message: written.errors.join('; '),
        },
      });
    // No await occurs between the revision check, atomic config save and endpoint registration.
    workspace.config = written.config;
    workspace.configRevision = written.revision;
    const endpoints = registry.endpointsFor(written.config.modelProviders);
    registerEndpoints(live.models, endpoints);
    await registry.reconfigure(
      profiles,
      endpoints,
      written.revision,
      written.config.modelContextWindows ?? [],
    );
    const keyFailures: string[] = [];
    for (const selection of body.data.selected) {
      const draft = preview.drafts[Number(selection.id)];
      if (!draft) throw new Error('Validated import candidate is missing.');
      if (!selection.copyKey || !draft.secret) continue;
      // Recheck after async credential writes. Existing origin binding is maintained by registry.
      if (readWorkspaceConfig(workspace.root).revision !== written.revision) {
        keyFailures.push(choiceId(draft, profiles));
        continue;
      }
      try {
        await registry.setApiKey(providerId(draft), draft.secret, draft.baseUrl ?? null);
      } catch {
        keyFailures.push(choiceId(draft, profiles));
      }
    }
    previews.delete(body.data.previewId);
    const readback = readWorkspaceConfig(workspace.root);
    return {
      revision: readback.revision,
      modelProfiles: readback.config.modelProfiles ?? registry.profileConfigs(),
      modelProviders: readback.config.modelProviders ?? [],
      keyFailures,
    };
  });
}
