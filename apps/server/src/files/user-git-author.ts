import { realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import {
  GIT_IDENTITY_KEYS,
  GitAuthor,
  type GitOperationAuthor,
  type ProjectGitAuthor,
} from '@corral/contracts';
import { ToolRefusal } from '@corral/core';
import type { Db } from '@corral/storage-sqlite';
import { GitError, git } from './git.ts';
import { GitWriteError } from './user-git-write.ts';

const authorKeys = ['user.name', 'user.email'];
const signingKeys = GIT_IDENTITY_KEYS.filter((key) => !authorKeys.includes(key));

async function readGitConfig(root: string | null, keys: readonly string[]) {
  const pattern = `^(${keys.map((key) => key.replaceAll('.', '\\.')).join('|')})$`;
  const values: Record<string, string> = {};
  try {
    const { stdout } = await git(
      root ?? homedir(),
      [
        ...(root ? ['--git-dir=.git'] : []),
        'config',
        ...(root ? [] : ['--global']),
        '--includes',
        '--null',
        '--get-regexp',
        pattern,
      ],
      {
        env: {
          GIT_NO_LAZY_FETCH: '1',
          ...(process.env.XDG_CONFIG_HOME ? { XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME } : {}),
        },
      },
    );
    for (const entry of stdout.toString('utf8').split('\0')) {
      const split = entry.indexOf('\n');
      if (split !== -1) values[entry.slice(0, split)] = entry.slice(split + 1).trim();
    }
  } catch (error) {
    if (!(error instanceof GitError) || error.code !== 1)
      throw new ToolRefusal('STORAGE_UNAVAILABLE', 'STORAGE_UNAVAILABLE');
  }
  return values;
}

export class ProjectGitAuthors {
  private readonly db: Db;
  private readonly config: typeof readGitConfig;

  constructor(db: Db, config = readGitConfig) {
    this.db = db;
    this.config = config;
  }

  async read(projectId: string): Promise<ProjectGitAuthor> {
    const row = this.db
      .prepare(`
      SELECT a.name, a.email, CASE WHEN b.is_git=1 THEN b.root_path END AS root
      FROM projects p LEFT JOIN project_git_authors a ON a.project_id=p.id
      LEFT JOIN workspace_bindings b ON b.project_id=p.id WHERE p.id=?
    `)
      .get(projectId) as
      | { name: string | null; email: string | null; root: string | null }
      | undefined;
    if (!row) throw new ToolRefusal('TARGET_NOT_FOUND', 'TARGET_NOT_FOUND');
    if (row.name !== null && row.email !== null)
      return { source: 'remembered', author: { name: row.name, email: row.email } };
    if (row.root && (await realpath(row.root)) !== row.root)
      throw new ToolRefusal('REVISION_CONFLICT', 'REVISION_CONFLICT');
    const values = await this.config(row.root, authorKeys);
    const author = GitAuthor.safeParse({ name: values['user.name'], email: values['user.email'] });
    return author.success
      ? { source: 'git', author: author.data }
      : { source: 'none', author: null };
  }

  remember(projectId: string, input: unknown) {
    const parsed = GitAuthor.safeParse(input);
    if (!parsed.success) throw new ToolRefusal('SCHEMA_INVALID', 'SCHEMA_INVALID');
    const author = parsed.data;
    const saved = this.db
      .prepare(`
      INSERT INTO project_git_authors(project_id, latest_order, saved_order, name, email)
      SELECT id, 1, 1, ?, ? FROM projects WHERE id=?
      ON CONFLICT(project_id) DO UPDATE SET latest_order=latest_order+1, saved_order=latest_order+1,
        name=excluded.name, email=excluded.email
    `)
      .run(author.name, author.email, projectId);
    if (!saved.changes) throw new ToolRefusal('TARGET_NOT_FOUND', 'TARGET_NOT_FOUND');
    return { source: 'remembered' as const, author };
  }

  async forCommand(projectId: string, worktree: string, provided?: GitAuthor) {
    const choice = provided
      ? { source: 'provided' as const, author: provided }
      : await this.read(projectId);
    if (!choice.author)
      throw new GitWriteError('GIT_AUTHOR_REQUIRED', 'GIT_AUTHOR_REQUIRED', 'author_missing');
    const author: GitOperationAuthor = { ...choice.author, source: choice.source };
    const identity = {
      ...(await this.config(worktree, signingKeys)),
      'user.name': author.name,
      'user.email': author.email,
    };
    return { author, identity };
  }
}
