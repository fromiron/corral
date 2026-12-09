import { createHash } from 'node:crypto';
import {
  type BranchDraftTurn,
  type BranchMessageAnchor,
  type BranchMessagePoints,
  type Clock,
  type ConversationBranchDraft,
  canonicalJson,
  type OpenBranchDraft,
  type RunReference,
  TERMINAL_RUN_STATUSES,
} from '@corral/contracts';
import {
  type Coordinator,
  type DraftConversationContext,
  type SessionEntry,
  type StoredConversationTurn,
  type StoredRun,
  ToolRefusal,
} from '@corral/core';
import type { Db, SqliteRunStore } from '@corral/storage-sqlite';
import type { WorkspaceService } from './files/service.ts';
import { ImageRefusal, type ImageStore } from './images.ts';
import { reserveDraftSession } from './sub-sessions.ts';

interface DraftRow {
  request_hash: string;
  draft_json: string;
  context_json: string;
  binding_id: string | null;
  ready: number;
}
type LocalTurn = { run: StoredRun; turn: StoredConversationTurn; entry: SessionEntry | undefined };
const refused = (code: ConstructorParameters<typeof ToolRefusal>[0]) => new ToolRefusal(code, code);
const digest = (value: unknown) => createHash('sha256').update(canonicalJson(value)).digest('hex');

export class ConversationDrafts {
  private readonly db: Db;
  private readonly clock: Clock;
  private readonly runs: SqliteRunStore;
  private readonly files: WorkspaceService;
  private readonly images: ImageStore;
  private readonly maxBytes: number;
  constructor(
    db: Db,
    clock: Clock,
    runs: SqliteRunStore,
    files: WorkspaceService,
    images: ImageStore,
    maxBytes: number,
  ) {
    this.db = db;
    this.clock = clock;
    this.runs = runs;
    this.files = files;
    this.images = images;
    this.maxBytes = maxBytes;
  }

  private row(column: 'session_id' | 'command_id', id: string) {
    return this.db
      .prepare<[string], DraftRow>(
        `SELECT request_hash,draft_json,context_json,binding_id,ready FROM conversation_branch_drafts WHERE ${column}=?`,
      )
      .get(id);
  }
  context = (id: string) => {
    const row = this.row('session_id', id);
    return row
      ? { ready: !!row.ready, context: JSON.parse(row.context_json) as DraftConversationContext }
      : null;
  };
  read(id: string): ConversationBranchDraft {
    const row = this.row('session_id', id);
    if (!row) throw refused('TARGET_NOT_FOUND');
    if (!row.ready) throw refused('RUN_ALREADY_ACTIVE');
    return JSON.parse(row.draft_json) as ConversationBranchDraft;
  }

  private source(parentId: string, runId: string, coordinator: Coordinator) {
    const parent = this.db
      .prepare<[string], { entries_json: string; meeting_json: string | null }>(
        `SELECT s.entries_json,s.meeting_json FROM work_sessions s JOIN projects p ON p.id=s.project_id WHERE s.id=? AND s.archived_at IS NULL AND p.archived_at IS NULL`,
      )
      .get(parentId);
    if (!parent) throw refused('TARGET_NOT_FOUND');
    if (parent.meeting_json) throw refused('CAPABILITY_DENIED');
    const row = this.row('session_id', parentId);
    if (row && !row.ready) throw refused('RUN_ALREADY_ACTIVE');
    const prior = row ? (JSON.parse(row.draft_json) as ConversationBranchDraft) : null;
    const fixed = prior?.turns.find((t) => t.runId === runId);
    const entries = JSON.parse(parent.entries_json) as SessionEntry[];
    if (fixed) return { prior, entries, selected: fixed, inherited: true };
    const run = this.runs.getRun(runId);
    if (!run || run.sessionId !== parentId || run.snapshot.meeting || run.snapshot.aside)
      throw refused('TARGET_NOT_FOUND');
    coordinator.requireSettledBranchSource(run, parentId);
    const selected = this.local(run, entries);
    return { prior, entries, selected: this.display(selected), inherited: false };
  }

  private local(run: StoredRun, entries: SessionEntry[]): LocalTurn {
    const turn = this.runs.getConversationTurn(run.runId);
    if (!turn) throw refused('TARGET_NOT_FOUND');
    const entry = entries.find(
      (e) =>
        e.runId === run.runId &&
        (e.intent === 'next' || e.intent === 'queue') &&
        e.state === 'started',
    );
    return { run, turn, entry };
  }

  private display({ run, turn, entry }: LocalTurn): BranchDraftTurn {
    const refs = run.snapshot.requestReferences ?? [
      ...(entry?.references ?? []),
      ...(entry?.attachments ?? []),
      ...(entry?.images ?? []),
    ];
    const references = [
      ...new Map(
        [...refs, ...(run.snapshot.definition.input.images ?? [])].map((r) => [
          canonicalJson(r),
          r,
        ]),
      ).values(),
    ];
    return {
      ...turn,
      request: entry?.text ?? run.snapshot.authoredRequest ?? turn.request,
      references,
    };
  }

  async points(
    parentId: string,
    runId: string,
    coordinator: Coordinator,
  ): Promise<BranchMessagePoints> {
    const { selected, inherited } = this.source(parentId, runId, coordinator);
    const point = async (anchor: BranchMessageAnchor) => ({
      anchor,
      checkpoint: inherited ? null : await this.files.draftCheckpoint(parentId, anchor),
    });
    return {
      request: await point({ kind: 'request', runId }),
      answer:
        selected.answer !== null && selected.artifactVersionId
          ? await point({ kind: 'answer', runId, artifactVersionId: selected.artifactVersionId })
          : null,
    };
  }

  private freeze(parentId: string, anchor: BranchMessageAnchor, coordinator: Coordinator) {
    const { prior, entries, selected, inherited } = this.source(
      parentId,
      anchor.runId,
      coordinator,
    );
    if (
      anchor.kind === 'answer' &&
      (selected.answer === null || selected.artifactVersionId !== anchor.artifactVersionId)
    )
      throw refused('TARGET_NOT_FOUND');
    const parentContext = this.context(parentId)?.context;
    const turns: BranchDraftTurn[] = [];
    const context: DraftConversationContext = { turns: [], results: [], runReferences: [] };
    const append = (turn: BranchDraftTurn, modelTurn: StoredConversationTurn) => {
      turns.push(turn);
      context.turns.push(modelTurn);
    };
    const included = (id: string) => id !== anchor.runId || anchor.kind === 'answer';
    for (const [index, turn] of (prior?.turns ?? []).entries()) {
      if (included(turn.runId)) append(turn, parentContext!.turns[index]!);
      if (turn.runId === anchor.runId) break;
    }
    if (!inherited) {
      const rows = this.db
        .prepare<[string], { id: string }>(
          'SELECT id FROM runs WHERE session_id=? ORDER BY started_at,rowid',
        )
        .all(parentId);
      for (const { id } of rows) {
        const run = this.runs.getRun(id);
        if (!run || run.snapshot.meeting || run.snapshot.aside) continue;
        if (!prior && turns.length === 0 && run.snapshot.conversation?.turns.length) {
          for (const ref of run.snapshot.conversation.turns) {
            const source = this.runs.getRun(ref.runId);
            if (!source) throw refused('TARGET_NOT_FOUND');
            if (source.sessionId === parentId) continue;
            const previous = this.local(source, []);
            if (
              ref.artifactVersionId !== previous.turn.artifactVersionId &&
              ref.artifactVersionId !== null
            )
              throw refused('REVISION_CONFLICT');
            if (ref.artifactVersionId === null && previous.turn.answer !== null)
              previous.turn = {
                ...previous.turn,
                answer: null,
                answerOmitted: true,
                artifactVersionId: null,
              };
            append(this.display(previous), previous.turn);
          }
        }
        if (included(id) && TERMINAL_RUN_STATUSES.has(run.projection.status)) {
          const t = this.local(run, entries);
          append(this.display(t), t.turn);
        }
        if (id === anchor.runId) break;
      }
    }
    const composer =
      anchor.kind === 'request'
        ? { text: selected.request, references: selected.references }
        : null;
    const references = [...turns.flatMap((t) => t.references), ...(composer?.references ?? [])];
    const byRef = new Map(references.map((r) => [canonicalJson(r), r]));
    for (const ref of byRef.values()) {
      if (ref.kind === 'result') {
        const existing = parentContext?.results.find(
          (r) => r.runId === ref.runId && r.artifactVersionId === ref.artifactVersionId,
        );
        if (existing) {
          context.results.push(existing);
          continue;
        }
        const version = this.runs.getRun(ref.runId)?.projection.artifacts[ref.artifactVersionId];
        const primary = this.runs.getConversationTurn(ref.runId);
        const text =
          this.runs.getArtifactText(ref.runId, ref.artifactVersionId) ??
          (primary?.artifactVersionId === ref.artifactVersionId ? primary.answer : null);
        if (!version || text == null) throw refused('TARGET_NOT_FOUND');
        context.results.push({ ...ref, name: version.name, version: version.version, text });
      } else if (ref.kind === 'run') {
        const status =
          this.runs.getRun(ref.runId)?.projection.status ??
          parentContext?.runReferences.find((r) => r.runId === ref.runId)?.status;
        if (!status) throw refused('TARGET_NOT_FOUND');
        context.runReferences.push({ runId: ref.runId, status });
      }
    }
    if (Buffer.byteLength(canonicalJson({ turns, context, composer })) > this.maxBytes)
      throw refused('LIMIT_REACHED');
    return { turns, context, composer, references: [...byRef.values()] };
  }

  private copyImages(parentId: string, childId: string, refs: RunReference[]) {
    for (const ref of refs)
      if (ref.kind === 'image_attachment') {
        const data = this.images.read(parentId, ref);
        if (!data) throw refused('TARGET_NOT_FOUND');
        try {
          this.images.put(childId, ref.name, Buffer.from(data.data, 'base64'));
        } catch (error) {
          if (error instanceof ImageRefusal) throw refused(error.code);
          throw error;
        }
      }
  }

  async open(parentId: string, request: OpenBranchDraft, coordinator: Coordinator) {
    const identity = digest({ parentId, ...request, files: request.files ?? { kind: 'current' } });
    let row = this.row('command_id', request.commandId);
    let created = false;
    if (!row) {
      const { inherited, selected } = this.source(parentId, request.anchor.runId, coordinator);
      if (
        request.anchor.kind === 'answer' &&
        selected.artifactVersionId !== request.anchor.artifactVersionId
      )
        throw refused('TARGET_NOT_FOUND');
      const origin = await this.files.draftFiles(
        parentId,
        request.anchor,
        request.files,
        inherited,
      );
      row = this.db.transaction(() => {
        const winner = this.row('command_id', request.commandId);
        if (winner) return winner;
        const frozen = this.freeze(parentId, request.anchor, coordinator);
        const child = reserveDraftSession(
          this.db,
          this.clock,
          parentId,
          request.commandId,
          request.title,
          identity,
        );
        const draft: ConversationBranchDraft = {
          sessionId: child,
          sourceSessionId: parentId,
          anchor: request.anchor,
          inclusive: request.anchor.kind === 'answer',
          turns: frozen.turns,
          composer: frozen.composer,
          files: origin.files,
        };
        this.copyImages(parentId, child, frozen.references);
        this.db
          .prepare(
            'INSERT INTO conversation_branch_drafts (session_id,command_id,request_hash,draft_json,context_json,binding_id,ready) VALUES (?,?,?,?,?,?,?)',
          )
          .run(
            child,
            request.commandId,
            identity,
            canonicalJson(draft),
            canonicalJson(frozen.context),
            origin.bindingId,
            Number(origin.files.source === 'none'),
          );
        created = true;
        return this.row('command_id', request.commandId)!;
      })();
    }
    if (row.request_hash !== identity) throw refused('IDEMPOTENCY_CONFLICT');
    const draft = JSON.parse(row.draft_json) as ConversationBranchDraft;
    if (!row.ready) {
      const child = this.db
        .prepare<[string], { title: string }>('SELECT title FROM work_sessions WHERE id=?')
        .get(draft.sessionId);
      if (!child) throw refused('TARGET_NOT_FOUND');
      await this.files.prepareDraftCopy(
        draft.sessionId,
        parentId,
        child.title,
        draft.files,
        row.binding_id,
      );
      const marked = this.db
        .prepare(
          'UPDATE conversation_branch_drafts SET ready=1 WHERE session_id=? AND request_hash=?',
        )
        .run(draft.sessionId, identity);
      if (!marked.changes) throw refused('TARGET_NOT_FOUND');
    }
    return { draft, created };
  }
}
