import { emptyProjection, type RunProjection } from '@corral/core';
import { openDatabase, SqliteRunStore } from '@corral/storage-sqlite';
import { expect, it } from 'vitest';
import { SessionSearch } from '../src/session-search.ts';

it('searches private multilingual entries literally and rebuilds without reviving archived or removed sessions', () => {
  const db = openDatabase(':memory:');
  try {
    const entries = [
      { entryId: 'entry_one', text: '설정 확인 日本語 src/work_plan.ts token_identifier' },
    ];
    db.prepare(
      "INSERT INTO work_sessions (id,project_id,title,objective,pinned,revision,created_at,updated_at,archived_at,entries_json) VALUES ('session_search','default','Metadata title','Objective',0,1,'x','x',NULL,?)",
    ).run(JSON.stringify(entries));
    const search = new SessionSearch(db);
    expect(search.search({ query: '설정', includeTranscript: false }).hits).toHaveLength(0);
    expect(search.search({ query: 'Metadata', includeTranscript: false }).hits[0]?.kind).toBe(
      'session',
    );
    for (const query of ['설정', '日本語', 'src/work_plan.ts', 'token_identifier']) {
      expect(search.search({ query, includeTranscript: true }).hits).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            sessionId: 'session_search',
            entryId: 'entry_one',
            kind: 'entry',
          }),
        ]),
      );
    }
    expect(search.search({ query: '" OR *', includeTranscript: true }).hits).toHaveLength(0);
    db.prepare("UPDATE work_sessions SET archived_at='x' WHERE id='session_search'").run();
    expect(search.search({ query: '설정', includeTranscript: true }).hits).toHaveLength(0);
    expect(
      search.search({ query: '설정', includeTranscript: true, includeArchived: true }).hits,
    ).toHaveLength(1);
    search.rebuild();
    expect(
      search.search({ query: '日本語', includeTranscript: true, includeArchived: true })
        .indexVersion,
    ).toBe(1);
    db.prepare("DELETE FROM work_sessions WHERE id='session_search'").run();
    expect(
      search.search({ query: '日本語', includeTranscript: true, includeArchived: true }).hits,
    ).toHaveLength(0);
  } finally {
    db.close();
  }
});

function transcriptFixture() {
  const db = openDatabase(':memory:');
  db.prepare(
    "INSERT INTO work_sessions (id,project_id,title,objective,pinned,revision,created_at,updated_at,archived_at,entries_json) VALUES ('session','default','Metadata','Objective',0,1,'x','x',NULL,?)",
  ).run(JSON.stringify([{ entryId: 'entry', text: 'ordinaryrequest' }]));
  const projection = emptyProjection('run');
  projection.status = 'succeeded';
  for (const id of ['retired', 'current'])
    projection.artifacts[id] = {
      artifactVersionId: id,
      artifactId: id,
      name: id,
      version: 1,
      parentVersionId: null,
      contract: 'text',
      contentHash: 'a'.repeat(64),
      byteLength: 1,
      authorExecutionId: 'exec',
      modelCallId: null,
      contextSnapshotId: null,
      submitted: true,
      configRevision: 0,
      criteriaVersionId: null,
      inputArtifactVersionIds: [],
    };
  projection.output = { artifactVersionIds: ['retired', 'current'] };
  db.prepare(
    "INSERT INTO runs (id,request_id,spec_hash,snapshot_json,status,last_seq,projection_json,started_at,session_id) VALUES ('run','request','hash','{}','succeeded',2,?,'x','session')",
  ).run(JSON.stringify(projection));
  for (const [index, id] of ['retired', 'current'].entries()) {
    db.prepare('INSERT INTO artifact_texts VALUES (?,?,?)').run('run', id, `${id}bodytoken`);
    const event = {
      type: 'artifact.version_created',
      runSeq: index + 1,
      payload: { artifactVersionId: id },
    };
    db.prepare('INSERT INTO run_events VALUES (?,?,?,?,?)').run(
      'run',
      index + 1,
      `event_${id}`,
      event.type,
      JSON.stringify(event),
    );
  }
  const store = new SqliteRunStore(db);
  store.putConversationTurn('run', {
    runId: 'run',
    request: 'ordinaryrequest',
    answer: 'ordinaryanswertoken',
    artifactVersionId: 'retired',
    status: 'succeeded',
  });
  const retire = () => {
    store.retainArtifactBodies('run', ['current']);
    const retired = projection.artifacts.retired;
    if (!retired) throw new Error('fixture artifact missing');
    retired.bodyAvailable = false;
    db.prepare('UPDATE runs SET projection_json=? WHERE id=?').run(
      JSON.stringify(projection),
      'run',
    );
  };
  return { db, store, retire, search: new SessionSearch(db, store) };
}

it('does not rebuild released bodies while keeping current results and ordinary conversation searchable', () => {
  const { db, retire, search } = transcriptFixture();
  try {
    expect(search.search({ query: 'retiredbodytoken', includeTranscript: true }).hits).toHaveLength(
      1,
    );
    retire();
    expect(search.search({ query: 'retiredbodytoken', includeTranscript: true }).hits).toEqual([]);
    expect(search.search({ query: 'currentbodytoken', includeTranscript: true }).hits).toHaveLength(
      1,
    );
    expect(search.search({ query: 'ordinaryanswertoken', includeTranscript: true }).hits).toEqual([
      expect.objectContaining({ runId: 'run', artifactVersionId: null, kind: 'response' }),
    ]);
    expect(
      search.search({ query: 'ordinaryrequest', includeTranscript: true }).hits.length,
    ).toBeGreaterThan(0);
    expect(search.search({ query: 'ordinaryanswertoken', includeTranscript: false }).hits).toEqual(
      [],
    );
    search.rebuild();
    expect(search.search({ query: 'retiredbodytoken', includeTranscript: true }).hits).toEqual([]);
    expect(
      search.search({ query: 'ordinaryanswertoken', includeTranscript: true }).hits,
    ).toHaveLength(1);
  } finally {
    db.close();
  }
});

it('stops indexing a model response that is not a result once its run settles, though the body stays', () => {
  const { db, search } = transcriptFixture();
  try {
    const row = db.prepare("SELECT projection_json FROM runs WHERE id='run'").get() as {
      projection_json: string;
    };
    const projection = JSON.parse(row.projection_json) as RunProjection;
    projection.modelCalls.mc = {
      modelCallId: 'mc',
      responseRef: 'response_mc',
    } as RunProjection['modelCalls'][string];
    const save = (status: RunProjection['status']) => {
      projection.status = status;
      db.prepare("UPDATE runs SET status=?, last_seq=3, projection_json=? WHERE id='run'").run(
        status,
        JSON.stringify(projection),
      );
    };
    save('running');
    db.prepare('INSERT INTO artifact_texts VALUES (?,?,?)').run(
      'run',
      'response_mc',
      'liveresponsetoken',
    );
    const event = { type: 'model.finished', runSeq: 3, payload: { responseRef: 'response_mc' } };
    db.prepare('INSERT INTO run_events VALUES (?,?,?,?,?)').run(
      'run',
      3,
      'event_mc',
      event.type,
      JSON.stringify(event),
    );
    expect(search.search({ query: 'liveresponsetoken', includeTranscript: true }).hits).toEqual([
      expect.objectContaining({ runId: 'run', kind: 'response' }),
    ]);
    save('succeeded');
    const store = new SqliteRunStore(db);
    store.retainArtifactBodies('run', ['retired', 'current', 'response_mc']);
    expect(store.getArtifactText('run', 'response_mc')).toBe('liveresponsetoken');
    expect(search.search({ query: 'liveresponsetoken', includeTranscript: true }).hits).toEqual([]);
    search.rebuild();
    expect(search.search({ query: 'liveresponsetoken', includeTranscript: true }).hits).toEqual([]);
  } finally {
    db.close();
  }
});

it('indexes each question and extension source once across incremental searches', () => {
  const { db, store, search } = transcriptFixture();
  try {
    const run = store.getRun('run');
    if (!run) throw new Error('missing fixture run');
    const projection = { ...run.projection, status: 'running' as const, lastSeq: 2 };
    const append = (type: string, payload: object) => {
      const runSeq = ++projection.lastSeq;
      db.prepare('INSERT INTO run_events VALUES (?,?,?,?,?)').run(
        'run',
        runSeq,
        `event_${runSeq}`,
        type,
        JSON.stringify({ type, runSeq, payload }),
      );
      store.saveProjection('run', projection);
    };
    const find = () => search.search({ query: 'interactiontoken', includeTranscript: true }).hits;
    for (const id of ['question', 'answer', 'prompt', 'reply'])
      store.putArtifactText('run', id, `interactiontoken ${id}`);
    append('user_input.requested', { bodyRef: 'question' });
    append('extension.ui_requested', { bodyRef: 'prompt' });
    append('extension.ui_notified', { bodyRef: 'not_searchable' });
    expect(find().map((hit) => hit.sequence)).toEqual([4, 3]);
    append('user_input.answered', { answerRef: 'answer' });
    append('extension.ui_answered', { answerRef: 'reply' });
    expect(find().map((hit) => hit.sequence)).toEqual([7, 6, 4, 3]);
    expect(
      db
        .prepare(
          "SELECT sequence FROM session_search_v1 WHERE run_id='run' AND sequence IS NOT NULL ORDER BY sequence",
        )
        .pluck()
        .all(),
    ).toEqual([1, 2, 3, 4, 6, 7]);
  } finally {
    db.close();
  }
});

it('does not hide a missing body that remains readable', () => {
  const { db, search } = transcriptFixture();
  try {
    db.prepare('DELETE FROM artifact_texts WHERE artifact_version_id=?').run('current');
    expect(() => search.search({ query: 'currentbodytoken', includeTranscript: true })).toThrow(
      'private search source is incomplete',
    );
  } finally {
    db.close();
  }
});

it('keeps a side question out of the transcript it reads (features/transparent-context.md 곁질문)', () => {
  const { db, search } = transcriptFixture();
  try {
    const projection = emptyProjection('run_aside');
    projection.status = 'succeeded';
    db.prepare(
      `INSERT INTO runs (id,request_id,spec_hash,snapshot_json,status,last_seq,projection_json,started_at,session_id) VALUES ('run_aside','aside_session','hash','{"aside":true}','succeeded',1,?,'y','session')`,
    ).run(JSON.stringify(projection));
    db.prepare('INSERT INTO artifact_texts VALUES (?,?,?)').run(
      'run_aside',
      'aside_answer',
      'asidebodytoken',
    );
    const event = {
      type: 'artifact.version_created',
      runSeq: 1,
      payload: { artifactVersionId: 'aside_answer' },
    };
    db.prepare('INSERT INTO run_events VALUES (?,?,?,?,?)').run(
      'run_aside',
      1,
      'event_aside',
      event.type,
      JSON.stringify(event),
    );
    new SqliteRunStore(db).putConversationTurn('run_aside', {
      runId: 'run_aside',
      request: 'asidequestiontoken',
      answer: 'asideanswertoken',
      artifactVersionId: 'aside_answer',
      status: 'succeeded',
    });
    for (const query of ['asidequestiontoken', 'asideanswertoken', 'asidebodytoken'])
      expect(search.search({ query, includeTranscript: true }).hits).toEqual([]);
    expect(
      search.search({ query: 'ordinaryanswertoken', includeTranscript: true }).hits,
    ).toHaveLength(1);
  } finally {
    db.close();
  }
});

it('numbers runs without the asides and never returns an aside row indexed earlier', () => {
  const { db, search } = transcriptFixture();
  try {
    const projection = emptyProjection('run_aside');
    projection.status = 'succeeded';
    db.prepare(
      `INSERT INTO runs (id,request_id,spec_hash,snapshot_json,status,last_seq,projection_json,started_at,session_id) VALUES ('run_aside','aside_session','hash','{"aside":true}','succeeded',0,?,'w','session')`,
    ).run(JSON.stringify(projection));
    db.prepare(
      'INSERT INTO session_search_v1(id,session_id,run_id,entry_id,artifact_id,sequence,kind,normalized,source_text,source_hash) VALUES (?,?,?,?,?,?,?,?,?,?)',
    ).run(
      'conversation:run_aside',
      'session',
      'run_aside',
      null,
      null,
      null,
      'response',
      'earlierasidetoken',
      'earlierasidetoken',
      'f'.repeat(64),
    );
    expect(search.search({ query: 'earlierasidetoken', includeTranscript: true }).hits).toEqual([]);
    expect(
      search.search({ query: 'ordinaryanswertoken', includeTranscript: true }).hits[0]?.runNumber,
    ).toBe(1);
  } finally {
    db.close();
  }
});

it('keeps ordinary runs whose request id starts with aside_ visible and numbered', () => {
  const { db, search } = transcriptFixture();
  try {
    const projection = emptyProjection('run_planner');
    projection.status = 'succeeded';
    db.prepare(
      "INSERT INTO runs (id,request_id,spec_hash,snapshot_json,status,last_seq,projection_json,started_at,session_id) VALUES ('run_planner','aside_planner','hash','{}','succeeded',0,?,'w','session')",
    ).run(JSON.stringify(projection));
    new SqliteRunStore(db).putConversationTurn('run_planner', {
      runId: 'run_planner',
      request: 'plannerquestiontoken',
      answer: 'planneranswertoken',
      artifactVersionId: null,
      status: 'succeeded',
    });
    expect(
      new SqliteRunStore(db).listRuns().find((run) => run.runId === 'run_planner')?.aside,
    ).toBeUndefined();
    expect(
      search.search({ query: 'planneranswertoken', includeTranscript: true }).hits,
    ).toMatchObject([{ runId: 'run_planner', runNumber: 1 }]);
    expect(
      search.search({ query: 'ordinaryanswertoken', includeTranscript: true }).hits[0]?.runNumber,
    ).toBe(2);
  } finally {
    db.close();
  }
});

it('indexes steering as a user message and excludes internal context from session search', () => {
  const { db, search } = transcriptFixture();
  try {
    for (const [seq, origin, text] of [
      [3, 'user', 'personsteertoken'],
      [4, 'corral', 'internalcontexttoken'],
    ] as const) {
      const event = {
        type: 'directive.accepted',
        runSeq: seq,
        payload: {
          directiveId: `dir_${seq}`,
          targetExecutionId: 'exec',
          text,
          delivery: 'next_request',
          origin,
        },
      };
      db.prepare('INSERT INTO run_events VALUES (?,?,?,?,?)').run(
        'run',
        seq,
        `event_dir_${seq}`,
        event.type,
        JSON.stringify(event),
      );
    }
    db.prepare("UPDATE runs SET last_seq=4 WHERE id='run'").run();
    expect(search.search({ query: 'personsteertoken', includeTranscript: true }).hits).toEqual([
      expect.objectContaining({ kind: 'interaction' }),
    ]);
    expect(search.search({ query: 'internalcontexttoken', includeTranscript: true }).hits).toEqual(
      [],
    );
  } finally {
    db.close();
  }
});

it('finds sessions by title and purpose, never by their internal ID, including rows indexed before', () => {
  const db = openDatabase(':memory:');
  try {
    db.prepare(
      "INSERT INTO work_sessions (id,project_id,title,objective,pinned,revision,created_at,updated_at,archived_at,entries_json) VALUES ('session_internal','default','Café plan','Ship it',0,1,'x','x',NULL,'[]')",
    ).run();
    const text = 'Default\nCafé plan\nShip it\nsession_internal';
    db.prepare(
      "INSERT INTO session_search_v1(id,session_id,run_id,entry_id,artifact_id,sequence,kind,normalized,source_text,source_hash) VALUES ('metadata:session_internal','session_internal',NULL,NULL,NULL,NULL,'session',?,?,'h')",
    ).run(text.toLowerCase(), text);
    db.prepare(
      "INSERT INTO session_search_state_v1 VALUES ('metadata:session_internal','1:1')",
    ).run();
    const search = new SessionSearch(db);
    for (const query of ['session_', 'internal', 'session_internal'])
      expect(search.search({ query, includeTranscript: false }).hits, query).toHaveLength(0);
    for (const query of ['café', 'café', 'CAFÉ', 'ship it'])
      expect(search.search({ query, includeTranscript: false }).hits, query).toHaveLength(1);
  } finally {
    db.close();
  }
});
