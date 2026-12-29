import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { relative, sep } from 'node:path';
import { type RunStatus, TERMINAL_WORK_PHASES, type WorkPhase } from '@corral/contracts';
import {
  queueSubmissionRevision,
  redactCredentialsAndPaths,
  type SessionEntry,
  sha256Hex,
} from '@corral/core';
import type { StudioConnection } from '@corral/server';
import { type Db, SqliteRunStore } from '@corral/storage-sqlite';
import { CliError } from './input.ts';
import {
  findStudio,
  needsPerson,
  openWorkspace,
  type RunCheck,
  readUntil,
  runChecks,
  type Wait,
} from './observe.ts';

const ANSWER_MAX = 40_000;

export interface WorkView {
  workId: string;
  sessionId: string;
  status: RunStatus | 'queued' | 'refused' | 'removed';
  done: boolean;
  outcome?: WorkPhase;
  reason?: string;
  needsPerson: boolean;
  runId: string | null;
  round: number | null;
  checks: RunCheck[];
  answer: string | null;
  answerCut: boolean;
  branch: string | null;
  url?: string;
}
export interface ChecksView {
  checkRunId: string;
  done: boolean;
  checks: RunCheck[];
}
export interface WorkTarget {
  projectId?: string | undefined;
  sessionId?: string | undefined;
}
export interface WorkDesk {
  start(client: string, text: string, target: WorkTarget): Promise<WorkView>;
  status(workId: string, wait?: Wait): Promise<WorkView>;
  stop(workId: string): Promise<WorkView>;
  check(sessionId: string, checkRunId: string | undefined, wait: Wait): Promise<ChecksView>;
}

const REFUSALS: Record<string, string> = {
  TARGET_NOT_FOUND: 'No such project, conversation or working copy.',
  MODEL_UNAVAILABLE:
    'No model has been used here yet. Send one request in Corral Studio first, then try again.',
  CAPABILITY_DENIED:
    'This is not available here. New work needs a project folder with Git; a meeting, an archived conversation or a PR review takes no outside work.',
  REPOSITORY_TRUST_REQUIRED: 'A person must review the project settings in Corral Studio first.',
  REVISION_CONFLICT: 'Something is still using or changing this working copy. Try again later.',
  RESOURCE_CAPACITY: 'Corral is busy. Try again later.',
};

const NO_COPY = 'This conversation has no working copy where checks can run.';
const CHECK_REFUSALS = { ...REFUSALS, TARGET_NOT_FOUND: NO_COPY, CAPABILITY_DENIED: NO_COPY };

async function answered<T>(response: Response, refusals = REFUSALS): Promise<T> {
  const body = (await response.json().catch(() => null)) as T & { error?: { code?: string } };
  if (response.ok) return body;
  const code = body?.error?.code ?? '';
  throw new CliError(refusals[code] ?? 'Corral Studio refused the request.');
}

import { isAbsolute } from 'node:path';

export function isProjectPath(root: string, path: string, paths = { relative, sep, isAbsolute }) {
  const rest = paths.relative(root, path);
  return !paths.isAbsolute(rest) && rest !== '..' && !rest.startsWith(`..${paths.sep}`);
}

function within(root: string, path: string) {
  try {
    return isProjectPath(realpathSync(root), realpathSync(path));
  } catch {
    return false;
  }
}

function projectOf(db: Db, folder: string) {
  const projects = db
    .prepare<[], { id: string; name: string; root: string }>(
      `SELECT p.id, p.name, b.root_path AS root FROM projects p
        JOIN workspace_bindings b ON b.project_id=p.id
        WHERE p.archived_at IS NULL AND p.deleted_at IS NULL ORDER BY p.created_at`,
    )
    .all();
  const here = projects
    .filter(({ root }) => within(root, folder))
    .sort((a, b) => b.root.length - a.root.length)[0];
  if (here) return here.id;
  throw new CliError(
    projects.length
      ? `Pass projectId. Projects: ${projects.map(({ id, name }) => `${name} (${id})`).join(', ')}.`
      : 'No project has a folder yet. Link one in Corral Studio.',
  );
}

export function workDesk(workspace: string, folder: string): WorkDesk {
  const reading = async <T>(read: (db: Db, store: SqliteRunStore) => Promise<T> | T) => {
    const db = openWorkspace(workspace);
    try {
      return await read(db, new SqliteRunStore(db));
    } finally {
      db.close();
    }
  };
  const studio = async (): Promise<StudioConnection> => {
    const found = await findStudio(workspace);
    if (found) {
      const { connectExecStudio } = await import('@corral/server/studio-runtime');
      const connected = await connectExecStudio(found.origin, found.token).catch(() => null);
      if (connected) return connected;
    }
    throw new CliError('Open Corral Studio for this workspace, then try again.');
  };
  const post = async <T>(
    { http }: StudioConnection,
    path: string,
    body: unknown,
    refusals = REFUSALS,
  ) =>
    answered<T>(await http.request(path, { method: 'POST', body: JSON.stringify(body) }), refusals);

  const entryOf = (db: Db, workId: string) => {
    const row = db
      .prepare<[string], { sessionId: string; entry: string }>(
        `SELECT s.id AS sessionId, e.value AS entry FROM work_sessions s, json_each(s.entries_json) e
          WHERE json_extract(e.value,'$.commandId')=?
            AND json_extract(e.value,'$.sentFrom') IS NOT NULL`,
      )
      .get(workId);
    if (!row) throw new CliError('No such work.');
    return { sessionId: row.sessionId, entry: JSON.parse(row.entry) as SessionEntry };
  };
  const view = (db: Db, store: SqliteRunStore, workId: string): WorkView => {
    const { sessionId, entry } = entryOf(db, workId);
    const copy = db
      .prepare<[string], { branch: string | null; path: string; root: string }>(
        `SELECT w.created_branch AS branch, w.worktree_path AS path, b.root_path AS root
          FROM session_worktrees w JOIN workspace_bindings b ON b.id=w.binding_id
          WHERE w.session_id=? AND w.removed_at IS NULL`,
      )
      .get(sessionId);
    const base = {
      workId,
      sessionId,
      needsPerson: false,
      runId: null,
      round: null,
      checks: [],
      answer: null,
      answerCut: false,
      branch: copy?.branch ?? null,
    };
    const first = entry.runId ? store.getRun(entry.runId) : null;
    if (!first) {
      const status =
        entry.state === 'queued' ? 'queued' : entry.state === 'dismissed' ? 'removed' : 'refused';
      return {
        ...base,
        status,
        done: status !== 'queued',
        ...(entry.refusal ? { reason: entry.refusal.code } : {}),
      };
    }
    const work = store.getWorkRequest(first.snapshot.requestId);
    const [run] = store.listRuns({ runId: work?.currentRunId ?? first.projection.runId });
    if (!run) throw new CliError('No such work.');
    const done = Boolean(work && TERMINAL_WORK_PHASES.has(work.phase));
    const answer = done
      ? db
          .prepare<[string], string | null>(
            "SELECT json_extract(turn_json,'$.answer') FROM conversation_turns WHERE run_id=?",
          )
          .pluck()
          .get(run.runId)
      : null;
    const text = answer
      ? redactCredentialsAndPaths(answer, copy ? [copy.path, copy.root] : [], {
          preserveLines: true,
        })
      : null;
    return {
      ...base,
      status: run.status,
      done,
      ...(done && work ? { outcome: work.phase } : {}),
      needsPerson: work?.phase === 'awaiting_approval' || needsPerson(store, run),
      runId: run.runId,
      round: run.round,
      checks: runChecks(db, run.runId),
      answer: text && text.length > ANSWER_MAX ? `${text.slice(0, ANSWER_MAX)}…` : text,
      answerCut: Boolean(text && text.length > ANSWER_MAX),
    };
  };
  const status = async (workId: string, wait?: Wait) => {
    const read = await reading((db, store) =>
      readUntil(
        db,
        () => view(db, store, workId),
        (work) => work.done || work.needsPerson,
        wait,
      ),
    );
    const origin = (await findStudio(workspace))?.origin;
    const path = read.runId
      ? `/runs/${encodeURIComponent(read.runId)}`
      : `/sessions/${encodeURIComponent(read.sessionId)}`;
    return origin ? { ...read, url: origin + path } : read;
  };

  return {
    status,
    async start(client, text, { projectId, sessionId }) {
      const connection = await studio();
      const target = sessionId
        ? { sessionId }
        : { projectId: projectId ?? (await reading((db) => projectOf(db, folder))) };
      const commandId = `outside_${randomUUID()}`;
      try {
        await post(connection, '/outside-work', { commandId, client, text, ...target });
      } catch (error) {
        if (error instanceof CliError) throw error;
        throw new CliError(
          `Corral Studio did not confirm the request. Do not send it again: read it with work_status and workId ${commandId}.`,
        );
      }
      return status(commandId);
    },
    async stop(workId) {
      const now = await status(workId);
      if (now.done) return now;
      const { sessionId, entry } = await reading((db) => entryOf(db, workId));
      const connection = await studio();
      const cancel = (queueRevision?: string) =>
        post<{ queue?: string }>(connection, `/runs/${encodeURIComponent(workId)}/cancel`, {
          sessionId,
          cancelCommandId: `stop_${randomUUID()}`,
          ...(queueRevision ? { queueRevision } : {}),
        });
      const queued = entry.state === 'queued';
      const stopped = await cancel(queued ? queueSubmissionRevision(sessionId, entry) : undefined);
      if (stopped.queue === 'started') await cancel();
      return status(workId);
    },
    async check(sessionId, given, wait) {
      const connection = await studio();
      const session = encodeURIComponent(sessionId);
      const found = await connection.http.request(`/sessions/${session}`);
      const { projectId } = await answered<{ projectId: string }>(found);
      const { binding } = await answered<{ binding: { verifyCommands: { id: string }[] } | null }>(
        await connection.http.request(`/projects/${encodeURIComponent(projectId)}/workspace`),
      );
      const commands = binding?.verifyCommands ?? [];
      if (!commands.length) throw new CliError('This project has no registered checks.');
      const checkRunId = given ?? `checks_${randomUUID()}`;
      const ids: string[] = [];
      for (const { id } of commands) {
        const { verificationId } = await post<{ verificationId: string }>(
          connection,
          `/sessions/${session}/verifications`,
          {
            commandId: id,
            operationId: `check_${sha256Hex(`${checkRunId}:${id}`).slice(0, 40)}`,
          },
          CHECK_REFUSALS,
        );
        ids.push(verificationId);
      }
      return reading(async (db) => {
        const one = db.prepare<[string], RunCheck & { row: string }>(
          `SELECT json_extract(command_json,'$.name') AS name, state AS row,
            coalesce(json_extract(report_json,'$.state'), state) AS state,
            coalesce(json_extract(report_json,'$.verdict'), 'not_evaluated') AS verdict, tree
          FROM verifications WHERE id=?`,
        );
        const rows = await readUntil(
          db,
          () => ids.flatMap((id) => one.get(id) ?? []),
          (checks) => checks.every((check) => check.row !== 'running'),
          wait,
        );
        return {
          checkRunId,
          done: rows.every((check) => check.row !== 'running'),
          checks: rows.map(({ row: _row, ...check }) => check),
        };
      });
    },
  };
}
