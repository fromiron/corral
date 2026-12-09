import { createHash } from 'node:crypto';
import {
  type BranchDraftTurn,
  type BranchMessageAnchor,
  type BranchMessagePoints,
  type Clock,
  type ConversationBranchDraft,
  canonicalJson,
  type ImageAttachment,
  ImageInput,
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
  draft_json: string | null;
  context_json: string | null;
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
  preparing(id: string): boolean {
    return Boolean(
      this.db
        .prepare('SELECT 1 FROM conversation_branch_drafts WHERE session_id=? AND ready=0')
        .get(id),
    );
  }

  context = (id: string) => {
    const row = this.row('session_id', id);
    return row?.context_json
      ? { ready: !!row.ready, context: JSON.parse(row.context_json) as DraftConversationContext }
      : null;
  };
  read(id: string): ConversationBranchDraft | null {
    const row = this.row('session_id', id);
    if (!row && this.db.prepare('SELECT 1 FROM work_sessions WHERE id=?').get(id)) return null;
    if (!row?.draft_json || !row.ready) throw refused('TARGET_NOT_FOUND');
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
    if (row && !row.ready) throw refused('TARGET_NOT_FOUND');
    const prior = row?.draft_json ? (JSON.parse(row.draft_json) as ConversationBranchDraft) : null;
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
    const imageRefs = (run.snapshot.definition.input.images ?? []).filter(
      (image) =>
        !refs.some((ref) => ref.kind === 'result' && ref.artifactVersionId === image.imageId),
    );
    const references = [
      ...new Map([...refs, ...imageRefs].map((r) => [canonicalJson(r), r])).values(),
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
    const source = (() => {
      try {
        return this.source(parentId, runId, coordinator);
      } catch (error) {
        if (error instanceof ToolRefusal && error.code === 'RUN_ALREADY_ACTIVE') return null;
        throw error;
      }
    })();
    if (!source) return { request: null, answer: null };
    const { selected, inherited } = source;
    try {
      this.files.draftFileSource(parentId);
    } catch (error) {
      if (error instanceof ToolRefusal && error.code === 'REPOSITORY_TRUST_REQUIRED')
        return { request: null, answer: null };
      throw error;
    }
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

  private freeze(
    parentId: string,
    childId: string,
    anchor: BranchMessageAnchor,
    coordinator: Coordinator,
  ) {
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
    const fixed = new Map<string, RunReference | null>();
    const inputs = (turn: BranchDraftTurn) => {
      const references: RunReference[] = [];
      const unavailableReferences = [...(turn.unavailableReferences ?? [])];
      for (const ref of turn.references) {
        const key = canonicalJson(ref);
        let copy = fixed.get(key);
        if (copy === undefined) {
          copy = this.pinReference(parentId, childId, turn.runId, ref, parentContext, context);
          if (copy !== null) fixed.set(key, copy);
        }
        if (copy === null) unavailableReferences.push(ref);
        else if (!references.some((r) => canonicalJson(r) === canonicalJson(copy)))
          references.push(copy);
      }
      return { references, ...(unavailableReferences.length ? { unavailableReferences } : {}) };
    };
    const captured = turns.map((turn) => ({ ...turn, ...inputs(turn) }));
    const composer =
      anchor.kind === 'request' ? { text: selected.request, ...inputs(selected) } : null;
    if (Buffer.byteLength(canonicalJson({ turns: captured, context, composer })) > this.maxBytes)
      throw refused('LIMIT_REACHED');
    return { turns: captured, context, composer };
  }

  private pinReference(
    parentId: string,
    childId: string,
    ownerRunId: string,
    ref: RunReference,
    prior: DraftConversationContext | undefined,
    context: DraftConversationContext,
  ): RunReference | null {
    if (ref.kind === 'image_attachment') return this.copyImage(parentId, childId, ownerRunId, ref);
    if (ref.kind === 'result') {
      const existing = prior?.results.find(
        (r) => r.runId === ref.runId && r.artifactVersionId === ref.artifactVersionId,
      );
      const image =
        existing?.image ??
        this.runs
          .getRun(ownerRunId)
          ?.snapshot.definition.input.images?.find(
            (image) => image.imageId === ref.artifactVersionId,
          );
      const captured = image ? this.copyImage(parentId, childId, ownerRunId, image) : null;
      if (image && !captured) return null;
      if (existing) {
        context.results.push(existing);
        return ref;
      }
      const version = this.runs.getRun(ref.runId)?.projection.artifacts[ref.artifactVersionId];
      const primary = this.runs.getConversationTurn(ref.runId);
      const text =
        this.runs.getArtifactText(ref.runId, ref.artifactVersionId) ??
        (primary?.artifactVersionId === ref.artifactVersionId ? primary.answer : null);
      if (!version || text == null) return captured;
      context.results.push({
        runId: ref.runId,
        artifactVersionId: ref.artifactVersionId,
        name: version.name,
        version: version.version,
        text,
        ...(captured ? { image: captured } : {}),
      });
    } else if (ref.kind === 'run') {
      const status =
        prior?.runReferences.find((r) => r.runId === ref.runId)?.status ??
        this.runs.getRun(ref.runId)?.projection.status;
      if (!status) return null;
      context.runReferences.push({ runId: ref.runId, status });
    }
    return ref;
  }

  private copyImage(parentId: string, childId: string, ownerRunId: string, ref: ImageAttachment) {
    let image = this.images.read(parentId, ref);
    if (!image) {
      const source = this.runs.getRun(ownerRunId);
      if (
        !source?.snapshot.definition.input.images?.some(
          (meta) => canonicalJson(meta) === canonicalJson(ref),
        )
      )
        return null;
      if (source.sessionId) image = this.images.read(source.sessionId, ref);
      if (!image) {
        const body = this.runs.getArtifactText(ownerRunId, ref.imageId);
        if (!body) return null;
        const parsed = ImageInput.safeParse(JSON.parse(body));
        if (!parsed.success) return null;
        const { data, ...metadata } = parsed.data;
        if (
          canonicalJson(metadata) !== canonicalJson(ref) ||
          createHash('sha256').update(Buffer.from(data, 'base64')).digest('hex') !== ref.sha256
        )
          return null;
        image = parsed.data;
      }
    }
    try {
      return this.images.put(childId, ref.name, Buffer.from(image.data, 'base64'), ref);
    } catch (error) {
      if (error instanceof ImageRefusal) {
        if (error.code === 'SCHEMA_INVALID') return null;
        throw refused(error.code);
      }
      throw error;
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
        request.commandId,
      );
      row = this.db.transaction(() => {
        const winner = this.row('command_id', request.commandId);
        if (winner) return winner;
        const child = reserveDraftSession(
          this.db,
          this.clock,
          parentId,
          request.commandId,
          request.title,
          identity,
        );
        const frozen = this.freeze(parentId, child.sessionId, request.anchor, coordinator);
        const draft: ConversationBranchDraft = {
          ...child,
          sourceSessionId: parentId,
          anchor: request.anchor,
          inclusive: request.anchor.kind === 'answer',
          turns: frozen.turns,
          composer: frozen.composer,
          files: origin.files,
        };
        this.db
          .prepare(
            'INSERT INTO conversation_branch_drafts (session_id,command_id,request_hash,draft_json,context_json,binding_id,ready) VALUES (?,?,?,?,?,?,?)',
          )
          .run(
            child.sessionId,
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
    if (!row.draft_json) throw refused('TARGET_NOT_FOUND');
    const draft = JSON.parse(row.draft_json) as ConversationBranchDraft;
    if (!row.ready) {
      await this.files.prepareDraftCopy(draft.sessionId, draft.title, draft.files, row.binding_id);
    }
    return { draft, created };
  }
}
