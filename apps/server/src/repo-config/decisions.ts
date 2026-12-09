import { randomUUID } from 'node:crypto';
import {
  type ContentLaunchOwner,
  canonicalJson,
  type PendingContentLaunch,
  type RegisteredExecutionRecord,
} from '@corral/contracts';
import { redactPortableText, ToolRefusal } from '@corral/core';
import type { Db } from '@corral/storage-sqlite';
import { type EntryContent, hashValue } from './content.ts';
import type { ConfigInspection } from './inspect.ts';

export class ContentReviewRequired extends ToolRefusal {
  readonly launch?: PendingContentLaunch;
  constructor(launch?: PendingContentLaunch) {
    super('REPOSITORY_TRUST_REQUIRED', 'Review the repository execution content before starting.');
    this.launch = launch;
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
  arm?: string;
}
export interface ContentDecision {
  ref: string;
  hash: string;
  previous: string | null;
  reviewedAt: string;
  snapshot: ConfigInspection;
}
export class ExecutionDecisions {
  readonly db: Db;
  readonly now: () => string;
  readonly id: () => string;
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
  version(ref: string | null): ContentDecision | null {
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
  active(key: string) {
    return this.version(
      this.db
        .prepare('SELECT active_ref FROM execution_review_scopes WHERE scope_key=?')
        .pluck()
        .get(key) as string | null,
    );
  }
  write(
    scope: ContentScope,
    view: ConfigInspection,
    expected: string,
    inherited?: ContentDecision | null,
  ) {
    const key = scope.key;
    const old = this.active(key);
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
        `INSERT INTO execution_review_scopes VALUES(?,?,1,?) ON CONFLICT(scope_key) DO UPDATE SET revision=revision+1,active_ref=excluded.active_ref`,
      )
      .run(key, scope.bindingId, ref);
    this.db
      .prepare(
        "UPDATE execution_review_launches SET state='rejected' WHERE scope_key=? AND state IN ('pending','approved')",
      )
      .run(key);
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
    scope: ContentScope,
    id: string,
    operationId: string | null,
    evidence: RegisteredExecutionRecord,
  ) {
    if (!scope.sessionId) return;
    this.db
      .prepare('INSERT INTO registered_launch_records VALUES(?,?,?,?,?)')
      .run(id, scope.sessionId, operationId, scope.key, JSON.stringify(evidence));
  }
  started(recordId: string) {
    this.db
      .prepare(
        "UPDATE registered_launch_records SET evidence_json=json_set(evidence_json,'$.launchedCommand',json_extract(evidence_json,'$.reviewedCommand')) WHERE record_id=?",
      )
      .run(recordId);
  }
  pending(key: string): PendingContentLaunch[] {
    return this.db
      .prepare<[string], { launch_json: string }>(
        "SELECT launch_json FROM execution_review_launches WHERE scope_key=? AND state IN ('pending','approved') ORDER BY rowid",
      )
      .all(key)
      .map((r) => JSON.parse(r.launch_json));
  }
  once(
    scope: ContentScope,
    entry: EntryContent,
    tree: string,
    owner: ContentLaunchOwner,
    consume: boolean,
    basisRef: string,
    useStarted: boolean,
    entryKey: string,
  ) {
    owner =
      'operationId' in owner
        ? { operationId: owner.operationId, ...(owner.side ? { side: owner.side } : {}) }
        : {
            runId: owner.runId,
            executionId: owner.executionId,
            attemptNo: owner.attemptNo,
            effectId: owner.effectId,
          };
    const ownerKey = hashValue([scope.key, owner]);
    const existing = this.db
      .prepare<
        [string],
        {
          review_ref: string;
          tree: string;
          digest: string;
          state: string;
          scope_revision: number;
          launch_json: string;
        }
      >('SELECT * FROM execution_review_launches WHERE owner_key=?')
      .get(ownerKey);
    if (existing) {
      if (
        JSON.parse(existing.launch_json).basisRef !== basisRef ||
        existing.tree !== tree ||
        existing.digest !== entry.digest ||
        existing.scope_revision !== this.revision(scope.key) ||
        existing.state === 'rejected' ||
        (existing.state === 'consumed' && !useStarted)
      ) {
        this.db
          .prepare(
            "UPDATE execution_review_launches SET state='rejected' WHERE review_ref=? AND state IN ('pending','approved')",
          )
          .run(existing.review_ref);
        throw new ToolRefusal('REVISION_CONFLICT', 'The reviewed operation or target changed.');
      }
      if (useStarted && existing.state !== 'consumed') throw new ContentReviewRequired();
      if (existing.state === 'pending')
        throw new ContentReviewRequired(JSON.parse(existing.launch_json));
      if (
        consume &&
        !this.db
          .prepare(
            "UPDATE execution_review_launches SET state='consumed' WHERE review_ref=? AND state='approved'",
          )
          .run(existing.review_ref).changes
      )
        throw new ToolRefusal('REVISION_CONFLICT', 'The reviewed launch already finished.');
      return existing.review_ref;
    }
    if (useStarted) throw new ContentReviewRequired();
    const launch: PendingContentLaunch = {
      reviewRef: 'launch_' + this.id(),
      commandId: entry.id,
      command: entry.command,
      digest: entry.digest,
      tree,
      owner,
      basisRef,
      entryKey,
      bindingId: scope.bindingId,
      sessionId: scope.sessionId!,
      copyGeneration: scope.copyGeneration!,
    };
    this.db
      .prepare("INSERT INTO execution_review_launches VALUES(?,?,?,?,?,?,?,'pending')")
      .run(
        launch.reviewRef,
        scope.key,
        this.revision(scope.key),
        ownerKey,
        tree,
        entry.digest,
        canonicalJson(launch),
      );
    throw new ContentReviewRequired(launch);
  }
  decide(scope: string, ref: string, decision: 'approve' | 'reject', tree: string, digest: string) {
    const state = decision === 'approve' ? 'approved' : 'rejected';
    if (
      !this.db
        .prepare(
          "UPDATE execution_review_launches SET state=? WHERE review_ref=? AND scope_key=? AND scope_revision=? AND tree=? AND digest=? AND state='pending'",
        )
        .run(state, ref, scope, this.revision(scope), tree, digest).changes
    )
      throw new ToolRefusal('REVISION_CONFLICT', 'The content review is no longer pending.');
  }
  cancel(ref: string) {
    this.db
      .prepare(
        "UPDATE execution_review_launches SET state='rejected' WHERE review_ref=? AND state IN ('pending','approved')",
      )
      .run(ref);
  }
}
