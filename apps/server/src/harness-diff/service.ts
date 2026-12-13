import { randomUUID } from 'node:crypto';
import { linkSync, lstatSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  CreateProposal,
  EditProposal,
  type HarnessProposal,
  type SharedItem,
} from '@corral/contracts';
import type { CorralRepository } from '@corral/core';
import type { Db, SqliteRunStore } from '@corral/storage-sqlite';
import type { HarnessService } from '../harness/service.ts';
import { digest } from '../repo-config/inspect.ts';
import { decodeText, readBytes, scopedPath } from '../repo-config/paths.ts';
import { conflict, FeatureError, missing } from '../repo-config/routes.ts';

import { ProjectExperience } from './experience.ts';

type Deps = {
  folderIdentity: (root: string) => string;
  db: Db;
  worktree: (id: string) => string | null;
  sharedItem: (session: string, path: string) => SharedItem | null;
  assertWritable?: (id: string) => void;
  run: SqliteRunStore['getRun'];
  id: () => string;
  now: () => string;
  corrals: CorralRepository;
  harness: HarnessService;
};
interface Document {
  view: HarnessProposal;
  baseText: string;
  scope: string | null;
  requestId: string | null;
}
function difference(label: string, before: string, after: string) {
  if (before === after) return '';
  const lines = (s: string) => (s ? (s.match(/[^\n]*\n|[^\n]+$/g) ?? []) : []);
  const a = lines(before),
    b = lines(after);
  const block = (ls: string[], prefix: string) =>
    ls
      .map((l) => prefix + (l.endsWith('\n') ? l : `${l}\n\\ No newline at end of file\n`))
      .join('');
  return (
    `--- a/${label}\n+++ b/${label}\n@@ -${a.length ? 1 : 0},${a.length} +${b.length ? 1 : 0},${b.length} @@\n` +
    block(a, '-') +
    block(b, '+')
  );
}
function render(doc: Document, text: string) {
  const target = doc.view.target;
  const path =
    target.kind === 'worktree' || target.kind === 'shared_config'
      ? target.path
      : target.kind === 'skill'
        ? target.key.entry
        : target.roleId;
  return {
    ...doc.view,
    text,
    diff: difference(path, doc.baseText, text),
    alreadyPresent: text === doc.baseText,
  };
}
export class HarnessProposals {
  private readonly deps: Deps;
  private readonly busy = new Map<string, { request: string; result: Promise<HarnessProposal> }>();
  readonly experience: ProjectExperience;
  constructor(deps: Deps) {
    this.experience = new ProjectExperience(deps.db, deps.folderIdentity, deps.now);
    this.deps = deps;
  }
  requireRun(session: string, id: string) {
    const run = this.deps.run(id);
    if (!run || run.sessionId !== session) throw missing('No such run in this session');
    return run;
  }
  root(session: string, write = false) {
    const root = this.deps.worktree(session);
    if (!root) throw new FeatureError(409, 'WORKTREE_REQUIRED', 'Session has no working copy');
    if (write) this.deps.assertWritable?.(session);
    return root;
  }
  private instruction(
    session: string,
    source: CreateProposal['source'],
    target: CreateProposal['target'],
  ) {
    const run = this.requireRun(session, source.runId);
    if (source.kind === 'experience')
      return { text: this.experience.instruction(session, source), replace: false };
    if (source.kind === 'intervention') {
      const d = run.projection.directives[source.directiveId];
      if (d?.origin === 'user' && d.status === 'delivered') return { text: d.text, replace: false };
    } else if (source.kind === 'finding') {
      const issues = run.projection.reviews[source.reviewVersionId]?.issues.filter(
        (i) => i.criterionId === source.criterionId,
      );
      if (issues?.length) return { text: issues.map((i) => i.reason).join('\n'), replace: false };
    } else {
      const parent =
        run.projection.forkedFrom?.runId ??
        run.projection.branchedFrom?.runId ??
        run.projection.startedFrom?.runId;
      const earlier = parent ? this.deps.run(parent) : null;
      if (earlier) {
        const previousById = new Map(
          earlier.snapshot.definition.roles.map((role) => [role.id, role]),
        );
        const changed = run.snapshot.definition.roles.filter(
          (role) => previousById.get(role.id)?.prompt !== role.prompt,
        );
        const chosenRoleId = source.roleId ?? (target.kind === 'crew' ? target.roleId : undefined);
        if (chosenRoleId) {
          const matched = changed.find((role) => role.id === chosenRoleId);
          if (matched)
            return {
              text: matched.prompt,
              replace: target.kind === 'crew' && target.roleId === matched.id,
            };
        } else if (changed.length > 0) {
          return {
            text: changed.map((role) => role.prompt).join('\n\n'),
            replace: false,
          };
        }
      }
    }
    throw missing('No matching delivered instruction, review finding or fork difference');
  }
  private worktreeTarget(session: string, relative: string) {
    const root = this.root(session);
    let path: string;
    try {
      path = scopedPath(root, relative);
    } catch {
      throw new FeatureError(400, 'SCHEMA_INVALID', 'Invalid worktree path');
    }
    const info = lstatSync(path, { throwIfNoEntry: false });
    const text = info ? decodeText(readBytes(path)) : '';
    const identity = lstatSync(root, { bigint: true });
    return {
      text,
      hash: info ? digest(text) : null,
      revision: null,
      scope: `${identity.dev}:${identity.ino}`,
    };
  }
  private skillTarget(key: Extract<CreateProposal['target'], { kind: 'skill' }>['key']) {
    const entry = this.deps.harness
      .entries()
      .find(
        (e) => e.resourceHash === key.resourceHash && e.entry === key.entry && e.kind === 'skill',
      );
    if (!entry || entry.archivedAt || entry.successor) throw conflict('The skill revision changed');
    const text = this.deps.harness.readEntry(key).content;
    return {
      name: entry.name,
      text,
      hash: digest(text),
      revision: entry.managementRevision,
      scope: null,
    };
  }
  private async read(session: string, target: CreateProposal['target']) {
    switch (target.kind) {
      case 'shared_config': {
        const item = this.deps.sharedItem(session, target.path);
        if (!item || (item.kind !== 'skill' && item.kind !== 'crew'))
          throw missing('No such pinned shared definition');
        const text =
          item.kind === 'skill' ? item.content : JSON.stringify(item.definition, null, 2);
        return { text, hash: digest(text), scope: null, revision: null };
      }
      case 'worktree':
        return this.worktreeTarget(session, target.path);
      case 'skill':
        return this.skillTarget(target.key);
      case 'crew': {
        const crew = await this.deps.corrals.get(target.corralId);
        const role = crew?.definition.roles.find((r) => r.id === target.roleId);
        if (!crew || !role) throw missing('No such saved Crew role');
        return {
          text: role.prompt,
          hash: digest(role.prompt),
          revision: crew.definitionRevision,
          scope: null,
        };
      }
    }
  }
  private load(session: string, id: string): Document {
    const row = this.deps.db
      .prepare('SELECT document_json FROM harness_proposals WHERE session_id=? AND proposal_id=?')
      .get(session, id) as { document_json: string } | undefined;
    if (!row) throw missing('No such proposal');
    return JSON.parse(row.document_json);
  }
  private save(doc: Document) {
    this.deps.db
      .prepare('UPDATE harness_proposals SET document_json=? WHERE session_id=? AND proposal_id=?')
      .run(JSON.stringify(doc), doc.view.sessionId, doc.view.proposalId);
    return doc.view;
  }
  list(session: string): HarnessProposal[] {
    return (
      this.deps.db
        .prepare('SELECT document_json FROM harness_proposals WHERE session_id=? ORDER BY rowid')
        .all(session) as { document_json: string }[]
    ).map((r) => (JSON.parse(r.document_json) as Document).view);
  }
  async create(session: string, raw: CreateProposal) {
    const input = CreateProposal.parse(raw);
    const instruction = this.instruction(session, input.source, input.target);
    const base = await this.read(session, input.target);
    const text = instruction.replace
      ? instruction.text
      : base.text.includes(instruction.text)
        ? base.text
        : base.text + (base.text && !base.text.endsWith('\n') ? '\n' : '') + instruction.text;
    EditProposal.parse({ text });
    const doc: Document = {
      baseText: base.text,
      scope: base.scope,
      requestId: null,
      view: {
        ...input,
        sessionId: session,
        proposalId: this.deps.id(),
        createdAt: this.deps.now(),
        baseRevision: base.revision,
        baseContentHash: base.hash,
        text,
        diff: '',
        alreadyPresent: false,
        status: 'draft',
        resultRevision: null,
      },
    };
    doc.view = render(doc, text);
    this.deps.db
      .prepare('INSERT INTO harness_proposals VALUES(?,?,?)')
      .run(session, doc.view.proposalId, JSON.stringify(doc));
    return doc.view;
  }
  private draft(session: string, id: string) {
    const doc = this.load(session, id);
    if (doc.view.status !== 'draft' || this.busy.has(id))
      throw conflict('The proposal is no longer editable');
    return doc;
  }
  edit(session: string, id: string, text: string) {
    const doc = this.draft(session, id);
    doc.view = render(doc, EditProposal.parse({ text }).text);
    return this.save(doc);
  }
  dismiss(session: string, id: string) {
    const doc = this.draft(session, id);
    doc.view.status = 'dismissed';
    return this.save(doc);
  }
  async apply(session: string, id: string, request: string) {
    const doc = this.load(session, id);
    if (doc.view.target.kind === 'shared_config')
      throw new FeatureError(
        409,
        'SHARED_CONFIG_READ_ONLY',
        'Shared config is read-only. Choose a worktree target.',
      );
    if (doc.view.status === 'applied' && doc.requestId === request) return doc.view;
    const running = this.busy.get(id);
    if (running?.request === request) return running.result;
    if (doc.view.alreadyPresent) throw conflict('The proposed text is already present');
    if (doc.view.status !== 'draft' || running) throw conflict('The draft is no longer available');
    if (doc.view.source.kind === 'experience')
      this.experience.requireActive(session, doc.view.source);
    const result = this.write(doc, request);
    this.busy.set(id, { request, result });
    try {
      return await result;
    } finally {
      this.busy.delete(id);
    }
  }
  private async write(doc: Document, request: string) {
    const view = doc.view,
      target = view.target,
      session = view.sessionId;
    const check = (base: {
      hash: string | null;
      revision: number | null;
      scope: string | null;
    }) => {
      if (
        base.hash !== view.baseContentHash ||
        base.revision !== view.baseRevision ||
        base.scope !== doc.scope
      )
        throw conflict();
    };
    if (target.kind === 'worktree') {
      this.deps.assertWritable?.(session);
      check(this.worktreeTarget(session, target.path));
      const root = this.root(session),
        path = scopedPath(root, target.path);
      mkdirSync(dirname(path), { recursive: true });
      const temporary = join(dirname(path), `.corral-edit-${randomUUID()}`);
      try {
        writeFileSync(temporary, view.text, {
          flag: 'wx',
          mode: lstatSync(path, { throwIfNoEntry: false })?.mode ?? 0o600,
        });
        if (view.baseContentHash === null) {
          try {
            linkSync(temporary, path);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw conflict();
            throw error;
          }
        } else renameSync(temporary, path);
      } finally {
        rmSync(temporary, { force: true });
      }
      view.resultRevision = digest(view.text);
    } else if (target.kind === 'skill') {
      const entry = this.skillTarget(target.key);
      check(entry);
      const review = await this.deps.harness.reviewDocument({
        kind: 'skill',
        base: target.key,
        name: entry.name,
        content: view.text,
      });
      try {
        check(this.skillTarget(target.key));
        if (view.source.kind === 'experience') this.experience.requireActive(session, view.source);
        view.resultRevision = this.deps.harness.install(review.reviewId).hash;
      } finally {
        this.deps.harness.cancelReview(review.reviewId);
      }
    } else if (target.kind === 'crew') {
      const crew = await this.deps.corrals.get(target.corralId);
      if (!crew || crew.definitionRevision !== view.baseRevision) throw conflict();
      if (view.source.kind === 'experience') this.experience.requireActive(session, view.source);
      const saved = await this.deps.corrals.save({
        definition: {
          ...crew.definition,
          roles: crew.definition.roles.map((r) =>
            r.id === target.roleId ? { ...r, prompt: view.text } : r,
          ),
        },
        expectedDefinitionRevision: view.baseRevision,
      });
      if (!saved.ok) throw conflict('The Crew revision changed or the prompt is invalid');
      view.resultRevision = saved.record.definitionRevision;
    }
    view.status = 'applied';
    doc.requestId = request;
    return this.save(doc);
  }
}
