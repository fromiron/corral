import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTextAttachment } from '@corral/core';

export interface ProjectMaterial {
  id: string;
  projectId: string;
  kind: 'instructions' | 'memory';
  name: string;
  revision: number;
  text: string;
  deleted?: boolean;
}

/** Append-only document versions; request attachments contain immutable text and its hash. */
export class ProjectMaterials {
  private readonly path: string;
  private versions: ProjectMaterial[];
  constructor(root: string) {
    mkdirSync(root, { recursive: true });
    this.path = join(root, 'materials.json');
    const saved = existsSync(this.path) ? JSON.parse(readFileSync(this.path, 'utf8')) : [];
    this.versions = Array.isArray(saved) ? saved : saved.versions;
  }
  private persist(next: ProjectMaterial[]) {
    const temporary = `${this.path}.${randomUUID()}.tmp`;
    writeFileSync(temporary, JSON.stringify({ versions: next }), {
      mode: 0o600,
    });
    renameSync(temporary, this.path);
    this.versions = next;
  }
  list(projectId: string) {
    const latest = new Map<string, ProjectMaterial>();
    for (const item of this.versions) if (item.projectId === projectId) latest.set(item.id, item);
    return [...latest.values()].filter((item) => !item.deleted);
  }
  save(
    projectId: string,
    input: {
      id?: string;
      kind: ProjectMaterial['kind'];
      name: string;
      text: string;
      expectedRevision?: number;
    },
  ) {
    const previous = input.id
      ? this.list(projectId).find((item) => item.id === input.id)
      : undefined;
    if (input.id && (!previous || previous.revision !== input.expectedRevision))
      throw new Error('The document changed. Reload before saving.');
    const name = input.name.trim();
    createTextAttachment(name, 'text/markdown', input.text);
    const item: ProjectMaterial = {
      id: previous?.id ?? `material_${randomUUID()}`,
      projectId,
      kind: input.kind,
      name,
      text: input.text,
      revision: (previous?.revision ?? 0) + 1,
    };
    this.persist([...this.versions, item]);
    return item;
  }
  remove(projectId: string, id: string, expectedRevision: number) {
    const previous = this.list(projectId).find((item) => item.id === id);
    if (!previous || previous.revision !== expectedRevision)
      throw new Error('The document changed. Reload before removing.');
    this.persist([
      ...this.versions,
      { ...previous, revision: previous.revision + 1, deleted: true },
    ]);
  }
  attachment(projectId: string, id: string, revision: number) {
    const item = this.versions.find(
      (item) => item.projectId === projectId && item.id === id && item.revision === revision,
    );
    if (!item || item.deleted) throw new Error('This document version does not exist.');
    return createTextAttachment(
      `${item.name.slice(0, 90)} (v${revision}).md`,
      'text/markdown',
      item.text,
    );
  }
}
