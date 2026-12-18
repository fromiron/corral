import { lstatSync, mkdirSync } from 'node:fs';
import {
  type CreateProposal,
  type PlaybookCatalog,
  PlaybookContent,
  type PlaybookFile,
  PlaybookFileId,
  type PlaybookLocation,
  type PlaybookPreview,
  type PlaybookSelection,
  type PlaybookSnapshot,
  type PlaybookVersionEntry,
  type PreviewPlaybook,
  type SavePlaybook,
  type TrustPlaybook,
} from '@corral/contracts';
import {
  builtinPlaybooks,
  playbookSnapshot,
  resolveBuiltinPlaybook,
  ToolRefusal,
} from '@corral/core';
import type { Db } from '@corral/storage-sqlite';
import type { HarnessService } from '../harness/service.ts';
import { difference, writeReviewedFile } from '../harness-diff/service.ts';
import { digest, hashValue } from '../repo-config/content.ts';
import { inspectPlaybooks, type PlaybookDocument } from '../repo-config/inspect.ts';
import { scopedPath } from '../repo-config/paths.ts';
import { conflict, FeatureError, missing } from '../repo-config/routes.ts';
import type { SharedConfig } from '../repo-config/service.ts';
import { writePlaybook } from './markdown.ts';

interface Directory {
  root: string;
  directory: string;
  source?: string;
  target: PlaybookLocation;
  writable: boolean;
}
interface Options {
  db: Db;
  profile: string;
  workspaceId: string;
  shared: SharedConfig;
  harness: HarnessService;
  id: () => string;
  assertWritable: (sessionId: string) => void;
}
type Indexed = { revision: number; file_hash: string; snapshot_json: string };

function entry(row: Indexed): PlaybookVersionEntry {
  return {
    version: { fileHash: row.file_hash, revision: row.revision },
    snapshot: JSON.parse(row.snapshot_json),
  };
}
function snapshot(dir: Directory, document: PlaybookDocument) {
  return {
    ...playbookSnapshot(dir.target.scope, document.content),
    ...(dir.source ? { source: dir.source } : {}),
  };
}
export class Playbooks {
  private readonly options: Options;
  private readonly db: Db;
  constructor(options: Options) {
    this.options = options;
    this.db = options.db;
  }

  private directories(projectId: string, sessionId?: string) {
    const { profile, workspaceId, shared } = this.options;
    if (
      !this.db.prepare('SELECT 1 FROM projects WHERE id=? AND deleted_at IS NULL').get(projectId) ||
      (sessionId &&
        !this.db
          .prepare('SELECT 1 FROM work_sessions WHERE id=? AND project_id=?')
          .get(sessionId, projectId))
    )
      throw missing('No such project or conversation');
    const source = hashValue(['project', workspaceId, projectId]);
    const dirs: Directory[] = [
      {
        target: { scope: 'project', key: source },
        source,
        root: profile,
        directory: `playbooks/projects/${source}`,
        writable: true,
      },
      {
        target: { scope: 'personal', key: hashValue(['personal']) },
        root: profile,
        directory: 'playbooks',
        writable: true,
      },
    ];
    try {
      const scope = shared.workspaceScope(projectId, sessionId);
      if (!scope.reviewOrigin && !scope.reviewTree)
        dirs.push({
          root: scope.root,
          directory: '.corral/playbooks',
          source: hashValue(['repository', source, scope.bindingId]),
          target: { scope: 'repository', key: hashValue(['playbooks', scope.key]) },
          writable: !!sessionId && !!scope.copyGeneration && !scope.independentReview,
        });
    } catch (error) {
      if (!(error instanceof ToolRefusal)) throw error;
    }
    return dirs;
  }

  private index(dir: Directory, document: PlaybookDocument) {
    const key = dir.target.key;
    const id = document.content.id;
    const prior = this.db
      .prepare<[string, string], Indexed>(
        'SELECT revision,file_hash,snapshot_json FROM playbook_versions WHERE scope_key=? AND id=? ORDER BY revision DESC LIMIT 1',
      )
      .get(key, id);
    if (prior?.file_hash === document.fileHash) return entry(prior);
    const version = { fileHash: document.fileHash, revision: (prior?.revision ?? 0) + 1 };
    const book = snapshot(dir, document);
    this.db
      .prepare(
        'INSERT INTO playbook_versions(scope_key,id,revision,file_hash,content_hash,snapshot_json) VALUES(?,?,?,?,?,?)',
      )
      .run(key, id, version.revision, version.fileHash, book.hash, JSON.stringify(book));
    return { version, snapshot: book };
  }
  private inspect(dir: Directory) {
    const result = inspectPlaybooks(dir.root, dir.directory, dir.target.scope);
    if (dir.target.scope === 'repository') {
      const rows = this.db
        .prepare<[string], { id: string; file_hash: string }>(
          'SELECT id,file_hash FROM playbook_trust WHERE scope_key=? AND file_hash IS NOT NULL',
        )
        .all(dir.target.key);
      for (const row of rows) {
        if (result.documents.get(row.id)?.fileHash !== row.file_hash) {
          this.db
            .prepare(
              'UPDATE playbook_trust SET trusted=0, file_hash=NULL, decision_revision=decision_revision+1 WHERE scope_key=? AND id=? AND file_hash=?',
            )
            .run(dir.target.key, row.id, row.file_hash);
        }
      }
    }
    return result;
  }
  private decision(dir: Directory, doc: PlaybookDocument) {
    if (dir.target.scope !== 'repository') return { trusted: true, decisionRevision: 0 };
    const key = dir.target.key;
    const id = doc.content.id;
    const row = this.db
      .prepare<
        [string, string],
        { file_hash: string | null; trusted: number; decision_revision: number }
      >('SELECT file_hash,trusted,decision_revision FROM playbook_trust WHERE scope_key=? AND id=?')
      .get(key, id);
    if (row?.file_hash === doc.fileHash)
      return { trusted: !!row.trusted, decisionRevision: row.decision_revision };
    const decisionRevision = (row?.decision_revision ?? 0) + (row?.file_hash ? 1 : 0);
    this.db
      .prepare(`INSERT INTO playbook_trust(scope_key,id,file_hash,decision_revision,trusted) VALUES(?,?,?,?,0)
      ON CONFLICT(scope_key,id) DO UPDATE SET file_hash=excluded.file_hash,decision_revision=excluded.decision_revision,trusted=0`)
      .run(key, id, doc.fileHash, decisionRevision);
    return { trusted: false, decisionRevision };
  }
  private file(
    dir: Directory,
    doc: PlaybookDocument,
    projectId: string,
    sessionId?: string,
    entries = new Map<string, ReadonlySet<string>>(),
  ): PlaybookFile {
    const record = this.index(dir, doc);
    const { checkIds, skills } = doc.content;
    const harness = this.options.harness;
    const checks = checkIds.length ? harness.checkConfig(projectId, sessionId)?.checks : undefined;
    const repository = dir.target.scope === 'repository';
    return {
      ...record,
      target: dir.target,
      path: doc.path,
      ...(repository ? { text: doc.text } : {}),
      ...this.decision(dir, doc),
      missing: {
        checkIds: checkIds.filter((id) => !checks?.some((check) => check.id === id)),
        skills: skills.filter(({ resourceHash, entry }) => {
          let usable = entries.get(resourceHash);
          if (!usable) {
            usable = harness.usableSkillEntries(resourceHash);
            entries.set(resourceHash, usable);
          }
          return !usable.has(entry);
        }),
      },
    };
  }

  catalog(projectId: string, sessionId?: string): PlaybookCatalog {
    const catalog: PlaybookCatalog = {
      builtin: builtinPlaybooks(),
      locations: [],
      files: [],
      issues: [],
    };
    const entries = new Map<string, ReadonlySet<string>>();
    for (const dir of this.directories(projectId, sessionId)) {
      if (dir.writable) catalog.locations.push(dir.target);
      const { documents, issues } = this.inspect(dir);
      catalog.issues.push(...issues);
      for (const item of documents.values())
        catalog.files.push(this.file(dir, item, projectId, sessionId, entries));
    }
    return catalog;
  }

  versions(projectId: string, scope: PlaybookLocation['scope'], id: string, sessionId?: string) {
    const dir = this.directories(projectId, sessionId).find((d) => d.target.scope === scope);
    if (!dir) throw missing('No such source');
    const { documents } = this.inspect(dir);
    const doc = documents.get(id);
    if (doc) this.index(dir, doc);
    return this.db
      .prepare<[string, string], Indexed>(
        'SELECT revision,file_hash,snapshot_json FROM playbook_versions WHERE scope_key=? AND id=? ORDER BY revision DESC',
      )
      .all(dir.target.key, id)
      .map(entry);
  }

  resolve(selection: PlaybookSelection, sessionId?: string, newProjectId?: string) {
    if (selection.kind === 'draft' || selection.ref.scope === 'builtin')
      return resolveBuiltinPlaybook(selection);
    const { id, scope, hash, source } = selection.ref;
    if (!PlaybookFileId.safeParse(id).success) return null;
    const projectId =
      newProjectId ??
      (sessionId &&
        this.db
          .prepare<[string], string>('SELECT project_id FROM work_sessions WHERE id=?')
          .pluck()
          .get(sessionId));
    if (!projectId) return null;
    const dir = this.directories(projectId, sessionId).find(
      (d) => d.target.scope === scope && d.source === source,
    );
    if (!dir) return null;
    const doc = this.inspect(dir).documents.get(id);
    if (scope === 'repository') {
      if (!doc || !this.decision(dir, doc).trusted)
        return {
          error: {
            code: 'REPOSITORY_TRUST_REQUIRED' as const,
            message: 'Review the selected playbook in this working copy.',
          },
        };
    }
    if (doc) {
      const current = snapshot(dir, doc);
      if (current.hash === hash) return current;
    }
    if (scope === 'repository') return null;
    const row = this.db
      .prepare<[string, string, string], Indexed>(
        'SELECT snapshot_json FROM playbook_versions WHERE scope_key=? AND id=? AND content_hash=? LIMIT 1',
      )
      .get(dir.target.key, id, hash);
    return row ? (JSON.parse(row.snapshot_json) as PlaybookSnapshot) : null;
  }

  private target(projectId: string, input: PreviewPlaybook | TrustPlaybook, write: boolean) {
    const { target, sessionId, expected } = input;
    const id = 'id' in input ? input.id : input.content.id;
    const dir = this.directories(projectId, sessionId).find(
      (d) => d.target.key === target.key && d.target.scope === target.scope,
    );
    if (!dir) throw conflict('The selected source changed');
    if (write && !dir.writable)
      throw new FeatureError(409, 'WORKTREE_REQUIRED', 'Share in a writable working copy');
    const path = `${dir.directory}/${id}.md`;
    const { documents, issues } = this.inspect(dir);
    if (issues.some((issue) => issue.path === path || issue.path === dir.directory))
      throw conflict();
    const base = documents.get(id);
    const current = base ? this.index(dir, base).version : null;
    if (current?.fileHash !== expected?.fileHash || current?.revision !== expected?.revision)
      throw conflict();
    if (!base && documents.size + issues.length >= 200)
      throw conflict('Playbook directory is full');
    return { dir, base, path };
  }

  proposal(sessionId: string, target: Extract<CreateProposal['target'], { kind: 'playbook' }>) {
    const projectId = this.db
      .prepare<[string], string>('SELECT project_id FROM work_sessions WHERE id=?')
      .pluck()
      .get(sessionId);
    if (!projectId) throw missing('No such conversation');
    const file = this.catalog(projectId, sessionId).files.find(
      (f) =>
        f.target.key === target.location.key &&
        f.target.scope === target.location.scope &&
        f.snapshot.id === target.id,
    );
    if (
      !file?.trusted ||
      file.version.revision !== target.expected.revision ||
      file.version.fileHash !== target.expected.fileHash
    )
      throw conflict('The selected Playbook changed');
    return { projectId, file, text: file.text ?? writePlaybook(file.snapshot.content) };
  }

  preview(projectId: string, input: PreviewPlaybook): PlaybookPreview {
    const { base, path } = this.target(projectId, input, true);
    const { feedback, content } = input;
    const next =
      feedback && !content.instructions.includes(feedback)
        ? PlaybookContent.parse({
            ...content,
            instructions: `${content.instructions}\n${feedback}`,
          })
        : content;
    const before = base?.text ?? '';
    const text = writePlaybook(next);
    const alreadyPresent = !!base && hashValue(base.content) === hashValue(next);
    return {
      path,
      content: next,
      diff: alreadyPresent ? '' : difference(path, before, text),
      alreadyPresent,
    };
  }

  private command<T>(
    projectId: string,
    input: SavePlaybook | TrustPlaybook,
    apply: (target: ReturnType<Playbooks['target']>) => T,
  ): T {
    const result = this.db
      .transaction(() => {
        const fingerprint = hashValue(input);
        const first = this.db
          .prepare<[string, string], { input_hash: string; result_json: string }>(
            'SELECT input_hash,result_json FROM playbook_receipts WHERE project_id=? AND command_id=?',
          )
          .get(projectId, input.commandId);
        if (first) {
          if (first.input_hash !== fingerprint)
            throw conflict('The same command ID was already used');
          return JSON.parse(first.result_json) as T;
        }
        let target: ReturnType<Playbooks['target']>;
        try {
          target = this.target(projectId, input, 'content' in input);
        } catch (error) {
          if (error instanceof FeatureError) return error;
          throw error;
        }
        const value = apply(target);
        this.db
          .prepare('INSERT INTO playbook_receipts VALUES(?,?,?,?)')
          .run(projectId, input.commandId, fingerprint, JSON.stringify(value));
        return value;
      })
      .immediate();
    if (result instanceof FeatureError) throw result;
    return result;
  }

  save(projectId: string, input: SavePlaybook) {
    return this.command(projectId, input, ({ dir, base, path }) => {
      const { content, sessionId } = input;
      if (base && hashValue(base.content) === hashValue(content))
        throw conflict('These changes are already present');
      if (dir.target.scope === 'repository' && sessionId) this.options.assertWritable(sessionId);
      else mkdirSync(dir.root, { recursive: true, mode: 0o700 });
      const text = writePlaybook(content);
      const filename = scopedPath(dir.root, path);
      if (!base && lstatSync(filename, { throwIfNoEntry: false })) throw conflict();
      writeReviewedFile(filename, text, base?.fileHash ?? null, this.options.id);
      return this.file(dir, { content, fileHash: digest(text), path, text }, projectId, sessionId);
    });
  }

  trust(projectId: string, input: TrustPlaybook) {
    return this.command(projectId, input, ({ dir, base }) => {
      if (!base) throw conflict();
      const { key } = dir.target;
      const update = this.db
        .prepare(`UPDATE playbook_trust SET trusted=?,decision_revision=decision_revision+1
       WHERE scope_key=? AND id=? AND file_hash=? AND decision_revision=?`)
        .run(Number(input.trusted), key, input.id, base.fileHash, input.decisionRevision);
      if (update.changes !== 1) throw conflict();
      return { recorded: true as const };
    });
  }
}
