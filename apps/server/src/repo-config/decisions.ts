import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import type {
  ContentLaunchOwner,
  RegisteredExecutionRecord,
  RegisteredLaunchOutcome,
  RegisteredLaunchReceipt,
} from '@corral/contracts';
import { type RegisteredDispatch, redactPortableText, ToolRefusal } from '@corral/core';
import type { Db } from '@corral/storage-sqlite';
import { changedInputs, type EntryContent, hashValue } from './content.ts';
import { type InputTexts, inputDiffs } from './input-diff.ts';
import type { ConfigInspection } from './inspect.ts';

function contentOwner(owner: ContentLaunchOwner): ContentLaunchOwner {
  return 'operationId' in owner
    ? { operationId: owner.operationId, ...(owner.side ? { side: owner.side } : {}) }
    : {
        runId: owner.runId,
        executionId: owner.executionId,
        attemptNo: owner.attemptNo,
        effectId: owner.effectId,
      };
}
export class ContentReviewRequired extends ToolRefusal {
  constructor(message = 'Skipped: no accepted version covers this repository execution content.') {
    super('REPOSITORY_TRUST_REQUIRED', message);
  }
}
export interface ContentScope {
  key: string;
  projectId: string;
  bindingId: string;
  root: string;
  sessionId?: string;
  copyGeneration?: number;
  baseTree?: string;
  reviewTree?: string;
  reviewOrigin?: boolean;
  independentReview?: boolean;
}
export interface ContentDecision<T = ConfigInspection> {
  ref: string;
  hash: string;
  previous: string | null;
  reviewedAt: string;
  snapshot: T;
}
export class ExecutionDecisions {
  readonly db: Db;
  readonly now: () => string;
  readonly id: () => string;
  private readonly texts = new Map<string, InputTexts>();
  constructor(db: Db, options: { now?: () => string; id?: () => string } = {}) {
    this.db = db;
    this.now = options.now ?? (() => new Date().toISOString());
    this.id = options.id ?? randomUUID;
  }
  revision(scope: string) {
    return Number(
      this.db
        .prepare('SELECT revision FROM execution_review_scopes WHERE scope_key=?')
        .pluck()
        .get(scope) ?? 0,
    );
  }
  version<T = ConfigInspection>(ref: string | null): ContentDecision<T> | null {
    if (!ref) return null;
    const row = this.db
      .prepare<
        [string],
        {
          review_ref: string;
          review_hash: string;
          previous_ref: string | null;
          reviewed_at: string;
          snapshot_json: string;
        }
      >('SELECT * FROM execution_review_versions WHERE review_ref=?')
      .get(ref);
    return row
      ? {
          ref: row.review_ref,
          hash: row.review_hash,
          previous: row.previous_ref,
          reviewedAt: row.reviewed_at,
          snapshot: JSON.parse(row.snapshot_json),
        }
      : null;
  }
  active<T = ConfigInspection>(key: string) {
    return this.version<T>(
      this.db
        .prepare('SELECT active_ref FROM execution_review_scopes WHERE scope_key=?')
        .pluck()
        .get(key) as string | null,
    );
  }
  write<T extends { contentHash?: string }>(
    scope: ContentScope,
    view: T,
    expected: string,
    inherited?: ContentDecision | null,
  ) {
    const key = scope.key;
    const old = this.active<T>(key);
    if (old?.hash === expected) return old;
    const ref = 'review_' + this.id();
    const previous =
      old?.ref ??
      (this.db
        .prepare(
          'SELECT review_ref FROM execution_review_versions WHERE scope_key=? ORDER BY rowid DESC LIMIT 1',
        )
        .pluck()
        .get(key) as string | undefined) ??
      inherited?.ref ??
      null;
    const reviewedAt = this.now();
    this.db
      .prepare('INSERT INTO execution_review_versions VALUES(?,?,?,?,?,?,?)')
      .run(ref, key, expected, view.contentHash, previous, reviewedAt, JSON.stringify(view));
    this.advance(scope, ref);
    return { ref, hash: expected, previous, reviewedAt, snapshot: view };
  }
  advance(scope: ContentScope, ref: string | null) {
    const key = scope.key;
    this.db
      .prepare(
        `INSERT INTO execution_review_scopes (scope_key,binding_id,revision,active_ref,session_id) VALUES(?,?,1,?,?) ON CONFLICT(scope_key) DO UPDATE SET revision=revision+1,active_ref=excluded.active_ref`,
      )
      .run(key, scope.bindingId, ref, scope.sessionId ?? null);
  }
  source(
    scope: ContentScope,
    kind: string,
    id: string,
    definition: unknown,
    source?: string,
    at?: string | null,
    evidence?: RegisteredExecutionRecord,
  ) {
    const key = [scope.projectId, kind, id, hashValue(definition)] as const;
    if (source)
      this.db
        .prepare(
          `INSERT INTO execution_registered_sources VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(project_id,kind,entry_id,definition_hash) DO UPDATE SET source=excluded.source,scope_key=excluded.scope_key,trusted_at=excluded.trusted_at,evidence_json=coalesce(excluded.evidence_json,execution_registered_sources.evidence_json)`,
        )
        .run(...key, source, scope.key, at ?? null, evidence ? JSON.stringify(evidence) : null);
    return this.db
      .prepare<
        [string, string, string, string],
        {
          source: string;
          scope_key: string;
          trusted_at: string | null;
          evidence_json: string | null;
        }
      >(
        'SELECT * FROM execution_registered_sources WHERE project_id=? AND kind=? AND entry_id=? AND definition_hash=?',
      )
      .get(...key);
  }
  registerPersonal(
    scope: ContentScope,
    kind: string,
    id: string,
    definition: unknown,
    command: string | string[],
    source = 'personal',
  ) {
    const old = this.db
      .prepare(
        'SELECT evidence_json FROM execution_registered_sources WHERE project_id=? AND scope_key=? AND kind=? AND entry_id=? AND evidence_json IS NOT NULL ORDER BY rowid DESC LIMIT 1',
      )
      .pluck()
      .get(scope.projectId, scope.key, kind, id) as string | undefined;
    const before: RegisteredExecutionRecord | undefined = old ? JSON.parse(old) : undefined;
    const digest = hashValue({ kind, id, definition });
    const reviewedCommand =
      typeof command === 'string'
        ? redactPortableText(command)
        : command.map((c) => redactPortableText(c));
    const record: RegisteredExecutionRecord =
      before?.digest === digest
        ? before
        : {
            source: 'personal',
            reviewRef: 'personal_' + this.id(),
            digest,
            previousDigest: before?.digest ?? null,
            previousCommand: before?.reviewedCommand ?? null,
            reviewedCommand,
            launchedCommand: null,
          };
    this.source(scope, kind, id, definition, source, this.now(), record);
    return record;
  }
  record(
    scope: Pick<ContentScope, 'sessionId' | 'key'>,
    id: string,
    operationId: string | null,
    evidence: RegisteredExecutionRecord,
  ) {
    this.db.prepare('INSERT INTO registered_launch_records VALUES(?,?,?,?,?)').run(
      id,
      scope.sessionId ?? null,
      operationId,
      scope.key,
      JSON.stringify({
        ...evidence,
        ...(evidence.owner ? { owner: contentOwner(evidence.owner) } : {}),
      }),
    );
    if (evidence.changedInputs?.length) this.describe(id);
  }
  remember(...entries: ({ digest: string; inputs: InputTexts } | undefined)[]) {
    for (const entry of entries) {
      if (!entry) continue;
      this.texts.delete(entry.digest);
      this.texts.set(entry.digest, entry.inputs);
    }
    for (const digest of this.texts.keys()) {
      if (this.texts.size <= 64) break;
      this.texts.delete(digest);
    }
  }
  private describe(id: string) {
    setImmediate(() => {
      try {
        const raw = this.db
          .prepare('SELECT evidence_json FROM registered_launch_records WHERE record_id=?')
          .pluck()
          .get(id) as string | undefined;
        const evidence: RegisteredLaunchReceipt | undefined = raw ? JSON.parse(raw) : undefined;
        const changed = evidence?.changedInputs;
        if (
          !evidence ||
          !changed?.length ||
          changed.some((input) => input.diff !== undefined || input.truncated || input.noDiff)
        )
          return;
        const described = inputDiffs(
          changed,
          evidence.previousDigest ? this.texts.get(evidence.previousDigest) : undefined,
          this.texts.get(evidence.digest),
        );
        this.db
          .prepare('UPDATE registered_launch_records SET evidence_json=? WHERE record_id=?')
          .run(JSON.stringify({ ...evidence, changedInputs: described }), id);
      } catch {}
    });
  }
  blocked(
    scope: ContentScope,
    owner: ContentLaunchOwner | undefined,
    entry: EntryContent,
    previous: EntryContent | undefined,
    tree: string | undefined,
    outcome: RegisteredLaunchOutcome,
  ) {
    if (!scope.sessionId || !owner) return;
    owner = contentOwner(owner);
    this.remember(previous, entry);
    const id = outcome + '_' + hashValue([scope.key, owner, entry.digest, tree ?? null]);
    const record: RegisteredLaunchReceipt = {
      source: 'repository',
      reviewRef: null,
      digest: entry.digest,
      previousDigest: previous?.digest ?? null,
      previousCommand: previous?.command ?? null,
      reviewedCommand: entry.command,
      launchedCommand: null,
      commandId: entry.id,
      owner,
      tree,
      outcome,
      changedInputs: changedInputs(previous, entry),
    };
    this.skipped(scope, id, record);
  }
  skipped(scope: ContentScope, id: string, record: RegisteredLaunchReceipt) {
    this.db
      .prepare('INSERT OR IGNORE INTO registered_launch_records VALUES(?,?,NULL,?,?)')
      .run(id, scope.sessionId ?? null, scope.key, JSON.stringify(record));
    if (record.changedInputs?.length) this.describe(id);
  }
  records(target: { sessionId: string } | { runId: string }) {
    const filter =
      'runId' in target ? "json_extract(evidence_json,'$.owner.runId')=?" : 'session_id=?';
    return this.db
      .prepare<[string], { record_id: string; operation_id: string | null; evidence_json: string }>(
        'SELECT record_id,operation_id,evidence_json FROM registered_launch_records WHERE ' +
          filter +
          ' ORDER BY rowid DESC LIMIT 250',
      )
      .all('runId' in target ? target.runId : target.sessionId)
      .map((row) => ({
        recordId: row.record_id,
        operationId: row.operation_id,
        executionTrust: JSON.parse(row.evidence_json) as RegisteredLaunchReceipt,
      }));
  }
  started(recordId: string, executable?: string) {
    const before = this.db
      .prepare('SELECT evidence_json FROM registered_launch_records WHERE record_id=?')
      .pluck()
      .get(recordId) as string | undefined;
    if (!before) return;
    const evidence: RegisteredExecutionRecord = JSON.parse(before);
    this.db.prepare('UPDATE registered_launch_records SET evidence_json=? WHERE record_id=?').run(
      JSON.stringify({
        ...evidence,
        launchedCommand: evidence.reviewedCommand,
        ...(executable
          ? { executable: { name: basename(executable), identityHash: hashValue(executable) } }
          : {}),
      }),
      recordId,
    );
  }
  admit(evidence: RegisteredExecutionRecord | null, dispatch?: RegisteredDispatch) {
    if (!evidence) return dispatch?.();
    const { source, digest, reviewRef } = evidence;
    return dispatch?.({ source, digest, reviewRef });
  }
}
