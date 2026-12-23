import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import {
  Identifier,
  MeetingBotBook,
  RemoveMeetingItem,
  SaveMeetingBot,
  SaveMeetingTeam,
} from '@corral/contracts';
import { MeetingBotError, type MeetingBotStore, type MeetingBots } from '@corral/core';
import type { FastifyInstance, FastifyReply } from 'fastify';

class UnreadableBook extends Error {}

export function meetingBotFile(path: string): MeetingBotStore {
  return {
    read() {
      if (!existsSync(path)) return { bots: [], teams: [] };
      try {
        return MeetingBotBook.parse(JSON.parse(readFileSync(path, 'utf8')));
      } catch (cause) {
        throw new UnreadableBook('Saved bots cannot be read.', { cause });
      }
    },
    write(book) {
      const temporary = `${path}.${randomUUID()}.tmp`;
      writeFileSync(temporary, JSON.stringify(book), { mode: 0o600 });
      renameSync(temporary, path);
    },
  };
}

export function registerMeetingBotRoutes(app: FastifyInstance, books: MeetingBots) {
  app.register(async (routes) => {
    const refuse = (reply: FastifyReply, status: number, code: string, message: string) =>
      reply.code(status).send({ error: { code, message } });
    routes.setErrorHandler((error, _request, reply) => {
      if (error instanceof UnreadableBook)
        return refuse(reply, 503, 'STORAGE_UNAVAILABLE', error.message);
      if (error instanceof MeetingBotError)
        return refuse(
          reply,
          error.code === 'REVISION_CONFLICT' ? 409 : 400,
          error.code,
          error.message,
        );
      throw error;
    });
    type Target = { Params: { id: string } };
    const invalid = (reply: FastifyReply) =>
      refuse(reply, 400, 'SCHEMA_INVALID', 'Invalid bot or team.');
    routes.get('/api/v1/meeting-bots', async () => books.list());
    routes.put<Target>('/api/v1/meeting-bots/:id', async ({ params, body }, reply) => {
      const id = Identifier.safeParse(params.id);
      const request = SaveMeetingBot.safeParse(body);
      return id.success && request.success ? books.saveBot(id.data, request.data) : invalid(reply);
    });
    routes.delete<Target>('/api/v1/meeting-bots/:id', async ({ params, body }, reply) => {
      const request = RemoveMeetingItem.safeParse(body);
      if (!request.success) return invalid(reply);
      books.removeBot(params.id, request.data);
      return reply.code(204).send();
    });
    routes.put<Target>('/api/v1/meeting-teams/:id', async ({ params, body }, reply) => {
      const id = Identifier.safeParse(params.id);
      const request = SaveMeetingTeam.safeParse(body);
      return id.success && request.success ? books.saveTeam(id.data, request.data) : invalid(reply);
    });
    routes.delete<Target>('/api/v1/meeting-teams/:id', async ({ params, body }, reply) => {
      const request = RemoveMeetingItem.safeParse(body);
      if (!request.success) return invalid(reply);
      books.removeTeam(params.id, request.data);
      return reply.code(204).send();
    });
  });
}
