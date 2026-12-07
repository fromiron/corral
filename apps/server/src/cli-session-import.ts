import { createHash } from 'node:crypto';
import { constants, type Dirent } from 'node:fs';
import * as fs from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import type {
  CliImportCandidate,
  CliImportScan,
  CliSessionSource,
  ImportedCliMessage,
} from '@corral/contracts';
import { redactPortableText } from '@corral/core';

const FILE_BYTES = 32 * 1024 * 1024;
const FILE_RECORDS = 100_000;
const SCAN_BYTES = 4 * 1024 * 1024 * 1024;
const MAX_MESSAGES = 200;
const MAX_CANDIDATES = 200;
const SOURCES = ['claude_code', 'codex'] as const;

export interface CliSessionImportOptions {
  roots?: Partial<Record<CliSessionSource, readonly string[]>>;
  fs?: Partial<
    Pick<typeof fs, 'open' | 'realpath' | 'lstat'> & { readdir(path: string): Promise<Dirent[]> }
  >;
  totalScanBytes?: number;
}

type ReadBudget = { remaining: number };
type Transcript = {
  nativeSessionId: string;
  title: string;
  observedAt: string;
  messages: ImportedCliMessage[];
  omittedMessageCount: number;
};
type Selection = {
  root: string;
  file: string;
  digest: string;
  nativeSessionId: string;
  view: CliImportCandidate;
};
type VisibleMessage = Pick<ImportedCliMessage, 'role' | 'text'> & {
  representation: 'event' | 'message';
};

const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const string = (value: unknown) => (typeof value === 'string' ? value : '');
const inside = (root: string, path: string) => {
  const suffix = relative(root, path);
  return (
    suffix !== '..' &&
    !suffix.startsWith('../') &&
    !suffix.startsWith('..\\') &&
    !isAbsolute(suffix)
  );
};
const sourcePath = (path: string) => isAbsolute(path) && !path.split(/[\\/]/).includes('..');
const isoTime = (value: unknown, fallback: string) => {
  const time = Date.parse(string(value));
  return Number.isFinite(time) ? new Date(time).toISOString() : fallback;
};

function contentText(content: unknown, allowed: readonly string[]) {
  if (!Array.isArray(content)) return string(content);
  return content
    .map(object)
    .filter((part) => allowed.includes(string(part.type)))
    .map((part) => string(part.text))
    .join('\n');
}

function visibleMessage(
  record: Record<string, unknown>,
  source: CliSessionSource,
): VisibleMessage | null {
  if (source === 'claude_code') {
    const role = record.type;
    if (
      (role !== 'user' && role !== 'assistant') ||
      record.isSidechain ||
      record.isMeta ||
      record.isCompactSummary ||
      record.isVisibleInTranscriptOnly === true
    )
      return null;
    const message = object(record.message);
    if (message.role !== role || message.model === '<synthetic>') return null;
    const text = contentText(message.content, ['text'])
      .replace(
        /<(local-command-(?:stdout|stderr)|system-reminder|tool_result)\b[^>]*>[\s\S]*?<\/\1>/g,
        '',
      )
      .replace(/<(?:local-command-(?:stdout|stderr)|tool_result)\b[^>]*>[\s\S]*$/g, '');
    return { role, text, representation: 'message' as const };
  }
  const payload = object(record.payload);
  if (record.type === 'event_msg' && payload.type === 'user_message')
    return {
      role: 'user' as const,
      text: string(payload.message),
      representation: 'event' as const,
    };
  if (record.type === 'event_msg' && payload.type === 'agent_message')
    return {
      role: 'assistant' as const,
      text: string(payload.message),
      representation: 'event' as const,
    };
  if (
    record.type !== 'response_item' ||
    payload.type !== 'message' ||
    (payload.role !== 'user' && payload.role !== 'assistant')
  )
    return null;
  const text = contentText(
    payload.content,
    payload.role === 'user' ? ['input_text'] : ['output_text'],
  );
  if (
    payload.role === 'user' &&
    /^(?:\s*<(?:user_instructions|environment_context|permissions instructions|developer|system)(?:\s|>)|\s*# AGENTS\.md instructions\b)/.test(
      text,
    )
  )
    return null;
  return { role: payload.role, text, representation: 'message' as const };
}

function parseTranscript(
  source: CliSessionSource,
  body: string,
  stamp: string,
  projectRoot: string,
): Transcript | 'records' | null {
  let nativeSessionId = '';
  let cwd = '';
  let observedAt = stamp;
  let count = 0;
  let recordCount = 0;
  let firstUser: ImportedCliMessage | undefined;
  const recent: ImportedCliMessage[] = [];
  let previous: { role: string; text: string; representation: 'event' | 'message' } | undefined;
  for (let start = 0; start < body.length; ) {
    if (++recordCount > FILE_RECORDS) return 'records';
    const newline = body.indexOf('\n', start);
    const line = body.slice(start, newline === -1 ? body.length : newline);
    start = newline === -1 ? body.length : newline + 1;
    let record: Record<string, unknown>;
    try {
      record = object(JSON.parse(line));
    } catch {
      continue;
    }
    if (
      source === 'claude_code' &&
      !record.isSidechain &&
      (record.type === 'user' || record.type === 'assistant')
    ) {
      const id = string(record.sessionId);
      const directory = string(record.cwd);
      if (
        (id && nativeSessionId && id !== nativeSessionId) ||
        (directory && (!sourcePath(directory) || resolve(directory) !== projectRoot))
      )
        continue;
      nativeSessionId ||= id;
      cwd ||= directory;
    } else if (source === 'codex' && record.type === 'session_meta') {
      const payload = object(record.payload);
      nativeSessionId ||= string(payload.id ?? payload.session_id);
      cwd ||= string(payload.cwd);
    } else if (source === 'codex' && record.type === 'turn_context') {
      cwd ||= string(object(record.payload).cwd);
    }
    if (cwd && (!sourcePath(cwd) || resolve(cwd) !== projectRoot)) return null;
    const message = visibleMessage(record, source);
    if (!message) continue;
    const original = message.text.trim();
    const text = redactPortableText(original);
    if (!text) continue;
    if (
      source === 'codex' &&
      previous?.role === message.role &&
      previous.text === original &&
      previous.representation !== message.representation
    ) {
      previous = undefined;
      continue;
    }
    if (source === 'codex') previous = { ...message, text: original };
    observedAt = isoTime(record.timestamp, stamp);
    const entry = { index: ++count, role: message.role, text, at: observedAt };
    if (entry.role === 'user') firstUser ??= entry;
    recent.push(entry);
    if (recent.length > MAX_MESSAGES) recent.shift();
  }
  if (!firstUser || !cwd || !/^[A-Za-z0-9_-]{1,120}$/.test(nativeSessionId)) return null;
  const messages =
    firstUser.index < (recent[0]?.index ?? 0) ? [firstUser, ...recent.slice(1)] : recent;
  const title = (firstUser.text.trim().split('\n', 1)[0] ?? '').slice(0, 120).trim();
  return {
    nativeSessionId,
    title,
    observedAt,
    messages,
    omittedMessageCount: count - messages.length,
  };
}

export class CliSessionImport {
  private readonly fs;
  private readonly roots;
  private readonly totalScanBytes;
  private readonly selected = new Map<string, Map<string, Selection>>();

  constructor(options: CliSessionImportOptions = {}) {
    this.fs = {
      ...fs,
      readdir: (path: string) => fs.readdir(path, { withFileTypes: true }),
      ...options.fs,
    };
    const claude = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
    const codex = process.env.CODEX_HOME || join(homedir(), '.codex');
    this.roots = options.roots ?? {
      claude_code: [join(claude, 'projects')],
      codex: [join(codex, 'sessions'), join(codex, 'archived_sessions')],
    };
    const ceiling = options.totalScanBytes ?? SCAN_BYTES;
    this.totalScanBytes = Number.isSafeInteger(ceiling)
      ? Math.max(0, Math.min(ceiling, SCAN_BYTES))
      : SCAN_BYTES;
  }

  private async *files(root: string, directory: string): AsyncGenerator<string> {
    let entries: Dirent[];
    try {
      if (!inside(root, directory) || (await this.fs.realpath(directory)) !== directory) return;
      entries = await this.fs.readdir(directory);
    } catch {
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (
        entry.name !== basename(entry.name) ||
        entry.name === '..' ||
        entry.name === '.' ||
        entry.isSymbolicLink()
      )
        continue;
      const file = join(directory, entry.name);
      if (entry.isDirectory()) yield* this.files(root, file);
      else if (entry.isFile() && entry.name.endsWith('.jsonl')) yield file;
    }
  }

  private async read(root: string, file: string, budget: ReadBudget) {
    try {
      if (!inside(root, file) || (await this.fs.realpath(file)) !== file) return null;
      const stat = await this.fs.lstat(file);
      if (!stat.isFile() || stat.size === 0) return null;
      if (stat.size > FILE_BYTES) return 'file' as const;
      if (stat.size > budget.remaining) return 'budget' as const;
      await using handle = await this.fs.open(
        file,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      const opened = await handle.stat();
      const openedPath = process.platform === 'linux' ? `/proc/self/fd/${handle.fd}` : file;
      if (
        !opened.isFile() ||
        opened.size !== stat.size ||
        opened.ino !== stat.ino ||
        opened.dev !== stat.dev ||
        (await this.fs.realpath(openedPath)) !== file
      )
        return null;
      const data = Buffer.allocUnsafe(stat.size);
      for (let offset = 0; offset < data.length; ) {
        const { bytesRead } = await handle.read(data, offset, data.length - offset, offset);
        if (!bytesRead) return null;
        budget.remaining -= bytesRead;
        offset += bytesRead;
      }
      const after = await handle.stat();
      if (
        after.size !== stat.size ||
        after.mtimeMs !== stat.mtimeMs ||
        after.ctimeMs !== stat.ctimeMs
      )
        return null;
      return { data, stamp: opened.mtime.toISOString() };
    } catch {
      return null;
    }
  }

  async scan(projectId: string, projectRoot: string): Promise<CliImportScan> {
    const budget = { remaining: this.totalScanBytes };
    const selected = new Map<string, Selection>();
    const origins = new Set<string>();
    let limited = false;
    scan: for (const source of SOURCES) {
      for (const configured of this.roots[source] ?? []) {
        if (!sourcePath(configured)) continue;
        const root = resolve(configured);
        for await (const file of this.files(root, root)) {
          const read = await this.read(root, file, budget);
          if (read === 'budget') {
            limited = true;
            if (budget.remaining === 0) break scan;
            continue;
          }
          if (read === 'file') {
            limited = true;
            continue;
          }
          if (!read) continue;
          const parsed = parseTranscript(
            source,
            read.data.toString('utf8'),
            read.stamp,
            projectRoot,
          );
          if (parsed === 'records') {
            limited = true;
            continue;
          }
          if (!parsed) continue;
          const origin = `${source}:${parsed.nativeSessionId}`;
          if (origins.has(origin)) continue;
          if (selected.size === MAX_CANDIDATES) {
            limited = true;
            break scan;
          }
          const digest = hash(read.data);
          const candidateId = hash(JSON.stringify([projectId, origin, digest]));
          origins.add(origin);
          selected.set(candidateId, {
            root,
            file,
            digest,
            nativeSessionId: parsed.nativeSessionId,
            view: {
              candidateId,
              source,
              title: parsed.title,
              observedAt: parsed.observedAt,
              messageCount: parsed.messages.length,
              omittedMessageCount: parsed.omittedMessageCount,
            },
          });
        }
      }
    }
    this.selected.set(projectId, selected);
    return {
      limited,
      candidates: [...selected.values()]
        .map(({ view }) => view)
        .sort(
          (a, b) =>
            b.observedAt.localeCompare(a.observedAt) || a.candidateId.localeCompare(b.candidateId),
        ),
    };
  }

  selection(projectId: string, candidateId: string) {
    return this.selected.get(projectId)?.get(candidateId);
  }

  async load(selection: Selection, projectRoot: string): Promise<Transcript | null> {
    const { root, file, digest, view, nativeSessionId } = selection;
    const read = await this.read(root, file, { remaining: FILE_BYTES });
    if (!read || typeof read === 'string' || hash(read.data) !== digest) return null;
    const parsed = parseTranscript(
      view.source,
      read.data.toString('utf8'),
      read.stamp,
      projectRoot,
    );
    return parsed && parsed !== 'records' && parsed.nativeSessionId === nativeSessionId
      ? parsed
      : null;
  }
}
