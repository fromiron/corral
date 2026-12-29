import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import {
  ASSISTANT_PROJECT_ID,
  type AssistantDraft,
  AssistantProfile,
  type Clock,
  canonicalJson,
  type MeetingBotBook,
  type MeetingBotDraft,
  SaveAssistant,
  type WorkspaceStatus,
} from '@corral/contracts';
import type { AssistantVoice } from '@corral/core';
import type { Db } from '@corral/storage-sqlite';
import type { FastifyInstance, FastifyReply } from 'fastify';

export class UnreadableAssistant extends Error {}

export class AssistantProfiles {
  private readonly path: string;
  private readonly clock: Pick<Clock, 'nowIso'>;
  constructor(path: string, clock: Pick<Clock, 'nowIso'>) {
    this.path = path;
    this.clock = clock;
  }

  read(): AssistantProfile | null {
    if (!existsSync(this.path)) return null;
    try {
      return AssistantProfile.parse(JSON.parse(readFileSync(this.path, 'utf8')));
    } catch (cause) {
      throw new UnreadableAssistant('The saved assistant cannot be read.', { cause });
    }
  }

  known(): AssistantProfile | null {
    try {
      return this.read();
    } catch {
      return null;
    }
  }

  voice(): AssistantVoice {
    const saved = this.known();
    return { name: saved?.name, instructions: saved?.instructions };
  }

  save(draft: AssistantDraft, expectedRevision: number): AssistantProfile | null {
    const current = this.read();
    if (current && current.revision === expectedRevision + 1) {
      const { revision: _revision, updatedAt: _at, ...kept } = current;
      if (canonicalJson(kept) === canonicalJson(draft)) return current;
    }
    if ((current?.revision ?? 0) !== expectedRevision) return null;
    const saved = { ...draft, revision: expectedRevision + 1, updatedAt: this.clock.nowIso() };
    const temporary = `${this.path}.${randomUUID()}.tmp`;
    writeFileSync(temporary, JSON.stringify(saved), { mode: 0o600 });
    renameSync(temporary, this.path);
    return saved;
  }
}

export function keepAssistantProject(db: Db, clock: Pick<Clock, 'nowIso'>) {
  db.prepare(
    `INSERT INTO projects (id, name, description, revision, created_at, updated_at)
     VALUES (@id, '', '', 1, @at, @at) ON CONFLICT(id) DO NOTHING`,
  ).run({ id: ASSISTANT_PROJECT_ID, at: clock.nowIso() });
}

const refuse = (reply: FastifyReply, status: number, code: string, message: string) =>
  reply.code(status).send({ error: { code, message } });

export function guardAssistantProject(app: FastifyInstance) {
  app.addHook('preHandler', async (request, reply) => {
    if (request.method === 'GET' || request.method === 'HEAD') return;
    const { projectId, id } = (request.params ?? {}) as { projectId?: unknown; id?: unknown };
    const named =
      projectId ?? (request.routeOptions.url?.startsWith('/api/v1/projects/') ? id : undefined);
    if (named === ASSISTANT_PROJECT_ID)
      return refuse(reply, 403, 'CAPABILITY_DENIED', 'The assistant’s project cannot be changed.');
  });
}

export const botNames = ({ name, aliases = [] }: Pick<MeetingBotDraft, 'name' | 'aliases'>) =>
  [name, ...aliases].map((text) => text.toLowerCase());

export function registerAssistantRoutes(
  app: FastifyInstance,
  {
    profiles,
    bots,
    status,
  }: {
    profiles: AssistantProfiles;
    bots: () => MeetingBotBook;
    status: () => WorkspaceStatus;
  },
) {
  app.register(async (routes) => {
    routes.setErrorHandler((error, _request, reply) => {
      if (error instanceof UnreadableAssistant)
        return refuse(reply, 503, 'STORAGE_UNAVAILABLE', error.message);
      throw error;
    });
    routes.get('/api/v1/assistant', async () => ({ profile: profiles.read() }));
    routes.put('/api/v1/assistant', async ({ body }, reply) => {
      const request = SaveAssistant.safeParse(body);
      if (!request.success) return refuse(reply, 400, 'SCHEMA_INVALID', 'Invalid assistant.');
      const { draft, expectedRevision } = request.data;
      if (bots().bots.some((bot) => botNames(bot).includes(draft.name.toLowerCase())))
        return refuse(reply, 400, 'SCHEMA_INVALID', 'A saved bot already has this name.');
      return (
        profiles.save(draft, expectedRevision) ??
        refuse(reply, 409, 'REVISION_CONFLICT', 'This was changed elsewhere. Reload it first.')
      );
    });
    routes.get('/api/v1/assistant/status', async (_request, reply) =>
      reply.header('Cache-Control', 'private, no-store').send(status()),
    );
  });
}
