import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MeetingBots } from '@corral/core';
import { FakeClock } from '@corral/testkit';
import Fastify from 'fastify';
import { afterEach, expect, it } from 'vitest';
import { meetingBotFile, registerMeetingBotRoutes } from '../src/meeting-bots.ts';

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true });
});

function serve() {
  const directory = mkdtempSync(join(tmpdir(), 'corral-meeting-bots-'));
  directories.push(directory);
  const path = join(directory, 'meeting-bots.json');
  const open = () => {
    const app = Fastify();
    registerMeetingBotRoutes(
      app,
      new MeetingBots(meetingBotFile(path), new FakeClock()),
      () => undefined,
    );
    return app;
  };
  return { path, open };
}

const draft = { name: 'Loop', prompt: '', face: 'cat' };

it('keeps bots across a restart and answers a stale save with a conflict', async () => {
  const { open } = serve();
  const url = '/api/v1/meeting-bots/bot_1';
  const saved = await open().inject({
    method: 'PUT',
    url,
    payload: { expectedRevision: 0, draft },
  });
  expect(saved.statusCode).toBe(200);
  const app = open();
  const list = await app.inject('/api/v1/meeting-bots');
  expect(list.json()).toMatchObject({ bots: [{ botId: 'bot_1', name: 'Loop' }], teams: [] });
  const stale = await app.inject({
    method: 'PUT',
    url,
    payload: { expectedRevision: 0, draft: { ...draft, name: 'Other' } },
  });
  expect(stale.statusCode).toBe(409);
  expect(stale.json().error.code).toBe('REVISION_CONFLICT');
  const remove = (payload: object) => app.inject({ method: 'DELETE', url, payload });
  expect((await remove({})).statusCode).toBe(400);
  expect((await remove({ expectedRevision: 2 })).statusCode).toBe(409);
  expect((await remove({ expectedRevision: 1 })).statusCode).toBe(204);
  expect((await app.inject('/api/v1/meeting-bots')).json()).toEqual({ bots: [], teams: [] });
});

it('reports an unreadable file and leaves it as it is', async () => {
  const { path, open } = serve();
  writeFileSync(path, '{broken');
  const app = open();
  expect((await app.inject('/api/v1/meeting-bots')).statusCode).toBe(503);
  const save = await app.inject({
    method: 'PUT',
    url: '/api/v1/meeting-bots/bot_1',
    payload: { expectedRevision: 0, draft },
  });
  expect(save.statusCode).toBe(503);
  expect(readFileSync(path, 'utf8')).toBe('{broken');
});
