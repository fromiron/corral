import { lstatSync, realpathSync, type Stats } from 'node:fs';
import { resolve } from 'node:path';
import {
  type ApprovedProjectInstructions,
  MAX_PROJECT_INSTRUCTION_BYTES,
  ProjectInstructionRef,
  type ProjectInstructionSource,
  type ProjectInstructionsPreview,
  type ProjectInstructionsStatus,
} from '@corral/contracts';
import { digest, directoryIdentity, hashValue } from './content.ts';
import type { ContentScope } from './decisions.ts';
import { decodeText, readBytes, scopedPath } from './paths.ts';
import { conflict, FeatureError, missing } from './routes.ts';
import type { SharedConfig } from './service.ts';

type Reason = NonNullable<ProjectInstructionsStatus['reason']>;
type Pin = { ref: ProjectInstructionRef; contentHash: string };
type Reading = Pin & { text: string };
const messages: Record<Reason, string> = {
  unlinked: 'Link a project folder first.',
  missing: 'The project instructions file was not found.',
  unsafe: 'Choose a regular, readable file in the project root without links.',
  too_large: 'Project instructions must fit in 64 KiB.',
  invalid_text: 'Project instructions must contain non-empty UTF-8 text.',
  unsupported_import: 'The only supported import is a single @AGENTS.md line in CLAUDE.md.',
};

const identity = (s: Stats) => [s.dev, s.ino, s.birthtimeMs, s.ctimeMs, s.mtimeMs, s.size, s.nlink];

const inlineMentionOrPackage = /^[\w-]+(?:\/[\w-]+)?[.,;:!?)]?$/u;

function unsupportedImport(text: string) {
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*@\S+\s*$/.test(line)) return true;
    for (const [, token] of line.matchAll(/(?:^|\s)@(\S+)/gu)) {
      if (!inlineMentionOrPackage.test(token ?? '')) return true;
    }
  }
  return false;
}

function read(root: string, source: ProjectInstructionSource): Reading | { reason: Reason } {
  try {
    if (realpathSync(root) !== resolve(root)) return { reason: 'unsafe' };
    const directory = directoryIdentity(root);
    const files: { name: ProjectInstructionSource; id: string; hash: string }[] = [];
    let name = source;
    for (;;) {
      const path = scopedPath(root, name);
      const info = lstatSync(path, { throwIfNoEntry: false });
      if (!info) return { reason: 'missing' };
      if (!info.isFile() || info.nlink !== 1) return { reason: 'unsafe' };
      if (info.size > MAX_PROJECT_INSTRUCTION_BYTES) return { reason: 'too_large' };
      const bytes = readBytes(path, MAX_PROJECT_INSTRUCTION_BYTES, info);
      let text: string;
      try {
        text = decodeText(bytes);
      } catch {
        return { reason: 'invalid_text' };
      }
      if (!text.trim()) return { reason: 'invalid_text' };
      const hash = digest(bytes);
      files.push({ name, id: hashValue(identity(info)), hash });
      if (name === 'CLAUDE.md' && /^\uFEFF?@AGENTS\.md(?:\r?\n)?$/.test(text)) {
        name = 'AGENTS.md';
        continue;
      }
      if (unsupportedImport(text)) return { reason: 'unsupported_import' };
      if (
        directoryIdentity(root) !== directory ||
        files.some(
          (file) => hashValue(identity(lstatSync(scopedPath(root, file.name)))) !== file.id,
        )
      )
        return { reason: 'unsafe' };
      return {
        ref: {
          source,
          hash,
          bytes: bytes.length,
          ...(source !== name ? { imported: 'AGENTS.md' } : {}),
        },
        contentHash: hashValue([directory, files]),
        text,
      };
    }
  } catch {
    return { reason: 'unsafe' };
  }
}

export class ProjectInstructions {
  private readonly shared: SharedConfig;
  constructor(shared: SharedConfig) {
    this.shared = shared;
  }

  private scope(projectId: string) {
    const binding = this.shared.projectScope(projectId);
    return binding && { ...binding, key: hashValue(['project-instructions', binding.key]) };
  }

  private revision(scope: ContentScope) {
    return hashValue([scope.key, this.shared.decisions.revision(scope.key)]);
  }

  private current(scope: ContentScope): {
    status: ProjectInstructionsStatus;
    instructions?: ApprovedProjectInstructions;
  } {
    const revision = this.revision(scope);
    const pin = this.shared.decisions.active<Pin>(scope.key);
    if (!pin) return { status: { state: 'off', approved: null, revision } };
    const approved = ProjectInstructionRef.parse(pin.snapshot.ref);
    const reading = read(scope.root, approved.source);
    if ('reason' in reading)
      return { status: { state: 'unavailable', reason: reading.reason, approved, revision } };
    if (reading.contentHash !== pin.snapshot.contentHash)
      return { status: { state: 'changed', approved, revision } };
    return {
      status: { state: 'trusted', approved, revision },
      instructions: { ref: reading.ref, text: reading.text },
    };
  }

  status(projectId: string): ProjectInstructionsStatus {
    const scope = this.scope(projectId);
    return scope
      ? this.current(scope).status
      : {
          state: 'unavailable',
          reason: 'unlinked',
          approved: null,
          revision: hashValue([projectId, null]),
        };
  }

  preview(projectId: string, source: ProjectInstructionSource): ProjectInstructionsPreview {
    const scope = this.scope(projectId);
    if (!scope) throw missing(messages.unlinked, 'unlinked');
    const reading = read(scope.root, source);
    if ('reason' in reading) {
      if (reading.reason === 'missing') throw missing(messages.missing, 'missing');
      throw new FeatureError(400, 'SCHEMA_INVALID', messages[reading.reason], reading.reason);
    }
    return {
      ...reading.ref,
      trusted:
        this.shared.decisions.active<Pin>(scope.key)?.snapshot.contentHash === reading.contentHash,
      text: reading.text,
      expectedHash: hashValue([this.revision(scope), reading.contentHash]),
    };
  }

  trust(projectId: string, source: ProjectInstructionSource, expectedHash: string) {
    const decisions = this.shared.decisions;
    return decisions.db
      .transaction(() => {
        const scope = this.scope(projectId);
        if (!scope) throw conflict();
        const reading = read(scope.root, source);
        if ('reason' in reading) throw conflict();
        const { ref, contentHash } = reading;
        const active = decisions.active<Pin>(scope.key);
        if (active?.hash !== expectedHash || active.snapshot.contentHash !== contentHash) {
          if (expectedHash !== hashValue([this.revision(scope), contentHash])) throw conflict();
          decisions.write(scope, { ref, contentHash }, expectedHash);
        }
        return this.current(scope).status;
      })
      .immediate();
  }

  revoke(projectId: string, revision: string) {
    const decisions = this.shared.decisions;
    return decisions.db
      .transaction(() => {
        const scope = this.scope(projectId);
        if (!scope || revision !== this.revision(scope)) throw conflict();
        decisions.advance(scope, null);
        return this.current(scope).status;
      })
      .immediate();
  }

  forSession(sessionId: string, revision?: string) {
    let session: ContentScope;
    try {
      session = this.shared.sessionScope(sessionId, undefined, undefined, true);
    } catch {
      return null;
    }
    if (session.reviewOrigin || session.reviewTree || session.independentReview) return null;
    const scope = this.scope(session.projectId);
    if (!scope || scope.bindingId !== session.bindingId) return null;
    const current = this.current(scope);
    if (!current.instructions || (revision !== undefined && current.status.revision !== revision))
      return null;
    return { revision: current.status.revision, instructions: current.instructions };
  }
}
