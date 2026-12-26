import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { PublicProofBriefView, type RunStatus, TERMINAL_RUN_STATUSES } from '@corral/contracts';
import { pendingInteractions, type RunSummary } from '@corral/core';
import { type Db, openReadOnlyDatabase, SqliteRunStore } from '@corral/storage-sqlite';
import { CliError } from './input.ts';

export const RUN_LIST_LIMIT = 100;
const RUN_LIST_DEFAULT = 20;
const CHANGE_CHECK_MS = 500;

export type PublicProof = ReturnType<typeof PublicProofBriefView.parse>;

export interface RunView {
  runId: string;
  status: RunStatus;
  needsPerson: boolean;
  startedAt: string;
  sessionId: string | null;
  projectId: string | null;
  round: number;
  url?: string;
}
export interface RunCheck {
  name: string;
  state: string;
  verdict: string;
  tree: string;
}
export interface RunStatusView extends RunView {
  checks: RunCheck[];
}
export interface RunFilter {
  sessionId?: string | undefined;
  status?: RunStatus | undefined;
  limit?: number | undefined;
}
export interface RunReader {
  list(filter?: RunFilter): Promise<RunView[]>;
  status(runId: string, wait?: Wait): Promise<RunStatusView>;
  brief(runId: string): Promise<PublicProof>;
}

export const settled = (run: RunView) => TERMINAL_RUN_STATUSES.has(run.status) || run.needsPerson;

export function readProof(store: SqliteRunStore, runId: string): PublicProof {
  const raw = store.getPublicProof(runId);
  if (!raw) throw new CliError('This run has no recorded public proof.');
  return PublicProofBriefView.parse(JSON.parse(raw));
}

export interface Wait {
  ms: number;
  signal: AbortSignal;
}

export function openWorkspace(workspace: string): Db {
  const path = join(workspace, '.corral-state', 'corral.db');
  if (!existsSync(path))
    throw new CliError('This folder has no Corral workspace. Use --workspace <dir>.');
  return openReadOnlyDatabase(path);
}

export async function findStudio(workspace: string) {
  const { locateStudio } = await import('@corral/server/studio-runtime');
  return locateStudio(workspace).catch(() => null);
}

export async function readUntil<T>(
  db: Db,
  read: () => T,
  enough: (value: T) => boolean,
  wait?: Wait,
): Promise<T> {
  const version = () => db.pragma('data_version', { simple: true });
  const until = performance.now() + (wait?.ms ?? 0);
  let seen = version();
  let value = read();
  while (wait && !enough(value)) {
    const left = until - performance.now();
    if (left <= 0) break;
    await delay(Math.min(CHANGE_CHECK_MS, left), undefined, { signal: wait.signal });
    const now = version();
    if (now === seen) continue;
    seen = now;
    value = read();
  }
  return value;
}

export function needsPerson(store: SqliteRunStore, run: Pick<RunSummary, 'runId' | 'status'>) {
  if (TERMINAL_RUN_STATUSES.has(run.status) || run.status === 'cancelling') return false;
  const projection = store.getRun(run.runId)?.projection;
  return Boolean(
    projection && pendingInteractions(() => store.readEvents(run.runId, 0), projection).length,
  );
}

export const runChecks = (db: Db, runId: string) =>
  db
    .prepare<[string], RunCheck>(
      `SELECT json_extract(command_json,'$.name') AS name,
        json_extract(report_json,'$.state') AS state,
        json_extract(report_json,'$.verdict') AS verdict, tree
      FROM verifications WHERE json_extract(report_json,'$.owner.runId')=?
      ORDER BY started_at, id`,
    )
    .all(runId);

export function runReader(workspace: string): RunReader {
  const open = () => openWorkspace(workspace);
  const studio = () => findStudio(workspace);
  const view = (store: SqliteRunStore, run: RunSummary, origin?: string): RunView => {
    return {
      runId: run.runId,
      status: run.status,
      needsPerson: needsPerson(store, run),
      startedAt: run.startedAt,
      sessionId: run.sessionId,
      projectId: run.projectId,
      round: run.round,
      ...(origin ? { url: `${origin}/runs/${encodeURIComponent(run.runId)}` } : {}),
    };
  };
  const summary = (store: SqliteRunStore, runId: string) => {
    const [run] = store.listRuns({ runId });
    if (!run) throw new CliError('No such run.');
    return run;
  };

  return {
    async list({ sessionId, status, limit = RUN_LIST_DEFAULT } = {}) {
      const db = open();
      try {
        const store = new SqliteRunStore(db);
        const origin = (await studio())?.origin;
        return store
          .listRuns(sessionId ? { sessionId } : undefined)
          .filter((run) => !run.aside && (!status || run.status === status))
          .slice(0, limit)
          .map((run) => view(store, run, origin));
      } finally {
        db.close();
      }
    },
    async status(runId, wait) {
      const db = open();
      try {
        const store = new SqliteRunStore(db);
        if (wait) await readUntil(db, () => view(store, summary(store, runId)), settled, wait);
        else summary(store, runId);
        const origin = (await studio())?.origin;
        return { ...view(store, summary(store, runId), origin), checks: runChecks(db, runId) };
      } finally {
        db.close();
      }
    },
    async brief(runId) {
      const db = open();
      try {
        const store = new SqliteRunStore(db);
        const { sessionId } = summary(store, runId);
        const latest = sessionId && store.listRuns({ sessionId }).find((run) => !run.aside);
        const found = latest && latest.runId === runId ? await studio() : null;
        if (found) {
          const { connectExecStudio } = await import('@corral/server/studio-runtime');
          await connectExecStudio(found.origin, found.token)
            .then(({ http }) => http.request(`/sessions/${sessionId}/proof-brief`))
            .catch(() => undefined);
        }
        return readProof(store, runId);
      } finally {
        db.close();
      }
    },
  };
}
