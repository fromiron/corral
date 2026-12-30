import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sha256Hex } from '@corral/core';
import {
  deleteSessionRecords,
  openDatabase,
  previewSessionDeletion,
  SqliteRunStore,
} from '@corral/storage-sqlite';
import { Gate } from '@corral/testkit';
import { afterEach, expect, it, vi } from 'vitest';
import { ProjectMaterials } from '../src/projects/materials.ts';
import { SessionSearch } from '../src/session-search.ts';

const close: Array<() => void> = [];
afterEach(() => {
  for (const release of close.splice(0)) release();
});
const live = { aborted: false, onCancel: () => () => {} };
function fixture() {
  const db = openDatabase(':memory:');
  const dir = mkdtempSync(join(tmpdir(), 'corral-recall-'));
  close.push(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  db.prepare(
    "INSERT INTO projects (id,name,description,revision,created_at,updated_at) VALUES('other','Other','',1,'x','x')",
  ).run();
  const store = new SqliteRunStore(db);
  const session = db.prepare(
    "INSERT INTO work_sessions(id,project_id,title,objective,pinned,revision,created_at,updated_at,archived_at,entries_json) VALUES(?,?,'Example','',0,1,'x','x',NULL,'[]')",
  );
  const run = db.prepare(
    "INSERT INTO runs(id,session_id,project_id,request_id,spec_hash,snapshot_json,status,last_seq,projection_json,started_at) VALUES(?,?,?,?,'hash',?,?,0,'{}',?)",
  );
  function add(
    id: string,
    answer: string,
    options: {
      session?: string;
      project?: string;
      status?: string;
      participant?: string;
      aside?: boolean;
      projectInstructionsRevision?: string;
    } = {},
  ) {
    const project = options.project ?? 'default';
    const sid = options.session ?? 'session_' + id;
    if (!options.session) session.run(sid, project);
    const snapshot = {
      ...(options.participant
        ? { meeting: { participantId: options.participant, sessionId: sid, roundId: 'round' } }
        : {}),
      aside: options.aside ?? false,
      projectInstructionsRevision: options.projectInstructionsRevision,
    };
    run.run(
      id,
      sid,
      project,
      'request_' + id,
      JSON.stringify(snapshot),
      options.status ?? 'succeeded',
      '2026-12-01T00:00:00.000Z',
    );
    if (options.status !== 'running')
      store.putConversationTurn(id, {
        runId: id,
        answer,
        request: 'hiddenRequest',
        status: 'succeeded',
        artifactVersionId: null,
      });
  }
  add('owner', '', { status: 'running' });
  add('current', '로그인 cache current', { session: 'session_owner' });
  add(
    'past',
    '로그인은 cache를 확인해서 해결했습니다. /home/user/private/data.txt sk-testtoken1234567890123456789',
  );
  add('minutes', '배포 확인을 마쳤습니다.', { participant: 'secretary' });
  add('speaker', '배포 privateSpeaker', { participant: 'engineer' });
  add('remote', '로그인 cache foreign', { project: 'other' });
  add('aside', '로그인 cache aside', { aside: true });
  add('failed', '로그인 cache failure', { status: 'failed' });
  add('next', 'other answer', { session: 'session_past' });
  store.putConversationSummary('next', 'a'.repeat(64), {
    summary: { throughRunId: 'past', text: 'router 오류를 수정했습니다.' },
    ledger: { goal: ['hiddenLedger'], files: [], pins: [] },
  });
  return { db, dir, add, store };
}

it('only recalls authorized same-project summaries and minutes, preserves curated versions and erases derived FTS rows', async () => {
  const { db, dir } = fixture();
  const materials = new ProjectMaterials(dir);
  materials.save('default', { name: 'Human rule', kind: 'memory', text: 'curated content' });
  const file = join(dir, 'materials.json');
  const before = readFileSync(file);
  const { SessionRecall } = await import('../src/session-recall.ts');
  const index = new SessionRecall(db);
  const grant = vi.fn();
  const ask = (query: string) => index.search('owner', { query }, live, grant);
  const result = await ask('로그인을 CACHE가');
  expect(result).toMatchObject({
    trust: 'untrusted_reference',
    ranking: 'lexical',
    hits: [{ source: 'answer', runId: 'past', sessionId: 'session_past' }],
  });
  for (const secret of ['/home/user', 'sk-testtoken', 'hiddenRequest', 'curated content'])
    expect(JSON.stringify(result)).not.toContain(secret);
  expect(await ask('배포')).toMatchObject({ hits: [{ source: 'meeting', runId: 'minutes' }] });
  expect(await ask('router를 수정했던')).toMatchObject({
    hits: [{ source: 'summary', runId: 'next', throughRunId: 'past' }],
  });
  for (const needle of ['hiddenRequest', 'hiddenLedger', 'curated', 'privateSpeaker', 'foreign'])
    expect((await ask(needle)).hits).toEqual([]);
  expect(
    await index.search('owner', { query: '배포', sources: ['answer'] }, live, grant),
  ).toMatchObject({ hits: [] });
  await expect(
    index.search('owner', { query: '배포', projectId: 'other' } as never, live, grant),
  ).rejects.toThrow();
  await expect(
    index.search('owner', { query: '배포' }, live, () => {
      throw Error('denied');
    }),
  ).rejects.toThrow('denied');
  expect(await ask('로그인')).toMatchObject({ hits: [{ runId: 'past' }] });
  expect(db.prepare("SELECT count(*) AS n FROM session_recalls WHERE run_id='past'").get()).toEqual(
    { n: 1 },
  );
  expect(
    deleteSessionRecords(
      db,
      'session_past',
      previewSessionDeletion(db, 'session_past')!.revision,
      dir,
    ),
  ).toEqual({ ok: true });
  expect((await ask('로그인')).hits).toEqual([]);
  expect(
    db
      .prepare(
        "SELECT count(*) AS n FROM session_recalls_fts WHERE session_recalls_fts MATCH '로그인'",
      )
      .get(),
  ).toEqual({ n: 0 });
  db.prepare("UPDATE work_sessions SET archived_at='x' WHERE id='session_minutes'").run();
  expect((await ask('배포')).hits).toEqual([]);
  expect(readFileSync(file)).toEqual(before);
  expect(db.prepare('SELECT count(*) AS n FROM experience_candidate_states').get()).toEqual({
    n: 0,
  });
  new SessionSearch(db).rebuild();
  expect(db.prepare('SELECT count(*) AS n FROM session_recalls').get()).toEqual({ n: 0 });
});

it.each(['fresh', 'cached'])(
  'keeps project instruction summaries out of cross-session recall (%s)',
  async (state) => {
    const { db, add, store } = fixture();
    const projectInstructionsRevision = 'b'.repeat(64);
    add('approved', '', { status: 'running', projectInstructionsRevision });
    const scope = 'c'.repeat(64);
    const text = 'use router v2';
    for (let i = 0; i < (state === 'cached' ? 8 : 1); i++) {
      const id = `guided${i}`;
      add(id, 'ordinary reply', { session: 'session_past', projectInstructionsRevision });
      store.putConversationSummary(id, scope, {
        summary: { throughRunId: 'next', text },
        ledger: { goal: [], files: [], pins: [] },
      });
      if (state === 'cached')
        db.prepare(
          `INSERT INTO session_recalls(project_id,session_id,run_id,source,scope_hash,
             through_run_id,source_hash,excerpt,normalized)
           VALUES('default','session_past',?,'summary',?,'next',?,?,?)`,
        ).run(id, scope, sha256Hex(text), text, `${text}\nuse\nrouter\nv2`);
    }
    const { SessionRecall } = await import('../src/session-recall.ts');
    const index = new SessionRecall(db);
    for (const owner of ['owner', 'approved']) {
      expect(await index.search(owner, { query: 'router' }, live, () => {})).toMatchObject({
        hits: [{ source: 'summary', runId: 'next', throughRunId: 'past' }],
      });
    }
    if (state === 'fresh') {
      expect(db.prepare("SELECT source FROM session_recalls WHERE run_id='guided0'").all()).toEqual(
        [{ source: 'answer' }],
      );
      expect(await index.search('owner', { query: 'ordinary' }, live, () => {})).toMatchObject({
        hits: [{ source: 'answer', runId: 'guided0' }],
      });
    }
  },
);

it('reranks text matches only, drops removed sources during inference and discards a changed model generation', async () => {
  const { db, dir, add } = fixture();
  add('right', 'cache invalidation fixed');
  add('unrelated', 'invalidation only');
  const { SessionRecall } = await import('../src/session-recall.ts');
  const entered = new Gate(),
    release = new Gate();
  let version = 'one',
    change = false,
    wait = true;
  const requests: string[] = [];
  const engine = {
    status: () => ({ release: version }),
    async embedIfIdle(task: 'query' | 'document', text: string) {
      requests.push(text);
      if (wait) {
        entered.open();
        await release.wait();
        wait = false;
      }
      if (change) version = 'two';
      return Float32Array.of(task === 'query' || text.includes('fixed') ? 1 : 0, 0);
    },
  };
  const index = new SessionRecall(db, engine);
  const query = () => index.search('owner', { query: 'cache', rerank: true }, live, () => {});
  const started = query();
  await entered.wait();
  expect(
    deleteSessionRecords(
      db,
      'session_past',
      previewSessionDeletion(db, 'session_past')!.revision,
      dir,
    ),
  ).toEqual({ ok: true });
  release.open();
  const page = await started;
  expect(page.hits.map((hit) => hit.runId)).toEqual(['right']);
  expect(requests.some((text) => text.includes('invalidation only'))).toBe(false);
  expect(requests.some((text) => text.includes('로그인은'))).toBe(false);
  add('another', 'cache other');
  expect(await query()).toMatchObject({
    ranking: 'hybrid',
    hits: [{ runId: 'right' }, { runId: 'another' }],
  });
  change = true;
  expect((await query()).ranking).toBe('lexical');
  await expect(
    index.search('owner', { query: 'cache' }, { ...live, aborted: true }, () => {}),
  ).rejects.toThrow();
});
