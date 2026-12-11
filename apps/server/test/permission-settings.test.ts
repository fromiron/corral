import type { PermissionMode } from '@corral/contracts';
import { Coordinator } from '@corral/core';
import { openDatabase, SqliteCorralRepository } from '@corral/storage-sqlite';
import {
  FakeClock,
  linearCorral,
  ScriptedAgentAdapter,
  SequentialIdFactory,
} from '@corral/testkit';
import Fastify from 'fastify';
import { expect, it, vi } from 'vitest';
import { PermissionSettings, registerPermissionSettings } from '../src/permission-settings.ts';

it('resolves each scope at admission, protects stored choices and serves the same effective value over HTTP', async () => {
  const db = openDatabase(':memory:');
  const app = Fastify();
  try {
    const clock = new FakeClock();
    const ids = new SequentialIdFactory();
    const storage = new SqliteCorralRepository(db, {
      clock,
      newCorralId: () => ids.next('artifact'),
    });
    const created = await storage.createSession({ projectId: 'default', title: 'Work' });
    if (!created.ok) throw new Error(created.message);
    const sessionId = created.session.sessionId;
    const settings = new PermissionSettings(db);
    const coordinator = new Coordinator({
      ids,
      clock,
      timers: clock,
      permissionDefaults: settings.defaults,
      agents: new ScriptedAgentAdapter({ turns: 1 }),
    });
    registerPermissionSettings(app, settings, coordinator);
    const session = '/api/v1/sessions/' + sessionId + '/permission-mode';
    const project = '/api/v1/projects/default/permission-mode';
    const personal = '/api/v1/settings/permission-mode';
    const get = async (url: string) => (await app.inject({ url })).json();
    const post = (url: string, permissionMode: PermissionMode | null, expectedRevision: number) =>
      app.inject({ method: 'POST', url, payload: { permissionMode, expectedRevision } });
    const effective = async (mode: PermissionMode, source: string) =>
      expect((await get(session)).effective).toEqual({ mode, source });
    await effective('auto', 'builtin');
    db.prepare("UPDATE work_sessions SET review_pr_origin_json='{}' WHERE id=?").run(sessionId);
    await effective('auto', 'builtin');
    db.prepare('UPDATE work_sessions SET review_pr_origin_json=NULL WHERE id=?').run(sessionId);
    expect(await get(personal)).toEqual({
      revision: 0,
      permissionMode: null,
      inherited: { mode: 'auto', source: 'builtin' },
    });
    expect((await post(personal, 'ask', 0)).json()).toEqual({
      revision: 1,
      permissionMode: 'ask',
      inherited: { mode: 'auto', source: 'builtin' },
    });
    await effective('ask', 'personal');
    expect((await post(project, 'accept_edits', 0)).statusCode).toBe(200);
    await effective('accept_edits', 'project');
    expect(await get(project)).toMatchObject({ inherited: { mode: 'ask', source: 'personal' } });
    expect(coordinator.resolvePermissionMode()).toEqual({ mode: 'ask', source: 'personal' });
    db.prepare("UPDATE work_sessions SET review_pr_origin_json='{}' WHERE id=?").run(sessionId);
    await effective('accept_edits', 'project');
    db.prepare('UPDATE work_sessions SET review_pr_origin_json=NULL WHERE id=?').run(sessionId);

    expect((await post(session, 'legacy', 0)).json()).toEqual({
      revision: 1,
      permissionMode: 'legacy',
      effective: { mode: 'legacy', source: 'conversation' },
      default: { mode: 'accept_edits', source: 'project' },
    });
    const definition = linearCorral(['writer']);
    const request = {
      schemaVersion: '0.1' as const,
      commandId: 'first',
      definition,
      sessionId,
      mode: 'mock' as const,
      permissionMode: 'accept_checks' as const,
    };
    const first = coordinator.startRun(request);
    expect(first.runId).toBeTruthy();
    expect(coordinator.getRunSnapshot(first.runId!)).toMatchObject({
      permissionMode: 'accept_checks',
      permissionModeSource: 'request',
    });
    await effective('legacy', 'conversation');
    expect((await get(session)).default).toEqual({ mode: 'accept_edits', source: 'project' });
    expect((await post(session, null, 1)).statusCode).toBe(200);
    await effective('accept_edits', 'project');
    expect((await post(session, 'auto', 1)).statusCode).toBe(409);
    expect((await get(session)).permissionMode).toBe(null);
    expect(coordinator.startRun(request)).toEqual(first);
    expect(coordinator.getRunSnapshot(first.runId!)).toMatchObject({
      permissionMode: 'accept_checks',
      permissionModeSource: 'request',
    });
    const other = await storage.createSession({ projectId: 'default', title: 'Independent' });
    if (!other.ok) throw new Error(other.message);
    expect(
      (await get('/api/v1/sessions/' + other.session.sessionId + '/permission-mode')).effective,
    ).toEqual({ mode: 'accept_edits', source: 'project' });
    expect((await app.inject({ url: '/api/v1/sessions/missing/permission-mode' })).statusCode).toBe(
      404,
    );
    expect((await post('/api/v1/projects/missing/permission-mode', 'auto', 0)).statusCode).toBe(
      404,
    );
    expect(
      (
        await app.inject({
          method: 'POST',
          url: personal,
          payload: { permissionMode: 'full-access', expectedRevision: 1 },
        })
      ).statusCode,
    ).toBe(400);
    await vi.waitFor(() =>
      expect(coordinator.getSnapshot(first.runId!).projection.status).toBe('succeeded'),
    );
  } finally {
    await app.close();
    db.close();
  }
});

it('resolves a conversation, a PR review, its review copy and a sessionless run through one chain that ends in auto', async () => {
  const db = openDatabase(':memory:');
  const app = Fastify();
  try {
    const clock = new FakeClock();
    const ids = new SequentialIdFactory();
    const storage = new SqliteCorralRepository(db, {
      clock,
      newCorralId: () => ids.next('artifact'),
    });
    const session = await storage.createSession({ projectId: 'default', title: 'Direct' });
    if (!session.ok) throw new Error(session.message);
    const id = session.session.sessionId;
    const settings = new PermissionSettings(db);
    const coordinator = new Coordinator({
      clock,
      timers: clock,
      ids,
      permissionDefaults: settings.defaults,
      agents: new ScriptedAgentAdapter({ turns: 1 }),
    });
    registerPermissionSettings(app, settings, coordinator);
    const read = async () => {
      const response = await app.inject({ url: '/api/v1/sessions/' + id + '/permission-mode' });
      expect(response.statusCode).toBe(200);
      return response.json().effective;
    };
    const kinds = async () => {
      const direct = await read();
      db.prepare("UPDATE work_sessions SET review_pr_origin_json='{}' WHERE id=?").run(id);
      const review = await read();
      db.prepare(
        'UPDATE work_sessions SET review_pr_origin_json=NULL, permission_review_copy=1 WHERE id=?',
      ).run(id);
      const reviewCopy = await read();
      db.prepare('UPDATE work_sessions SET permission_review_copy=0 WHERE id=?').run(id);
      return {
        direct,
        review,
        reviewCopy,
        sessionless: coordinator.resolvePermissionMode(),
      };
    };
    const every = (value: { mode: string; source: string }) => ({
      direct: value,
      review: value,
      reviewCopy: value,
      sessionless: value,
    });
    expect(await kinds()).toEqual(every({ mode: 'auto', source: 'builtin' }));
    settings.save('personal', 1, { permissionMode: 'ask', expectedRevision: 0 });
    expect(await kinds()).toEqual(every({ mode: 'ask', source: 'personal' }));
    settings.save('project', 'default', { permissionMode: 'accept_checks', expectedRevision: 0 });
    expect(await kinds()).toEqual({
      ...every({ mode: 'accept_checks', source: 'project' }),
      sessionless: { mode: 'ask', source: 'personal' },
    });
  } finally {
    await app.close();
    db.close();
  }
});
