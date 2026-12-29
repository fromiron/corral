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
const SCAN_LIMITS = {
  directoryEntries: 50_000,
  files: 10_000,
  lineBytes: 1024 * 1024,
  messageCharacters: 20_000,
};
const READ_BYTES = 64 * 1024;
const MAX_MESSAGES = 200;
const MAX_CANDIDATES = 200;
const SOURCES = ['claude_code', 'codex'] as const;
const TEXT_LIMIT = Symbol('textLimit');

export interface CliSessionImportOptions {
  roots?: Partial<Record<CliSessionSource, readonly string[]>>;
  fs?: Partial<Pick<typeof fs, 'open' | 'realpath' | 'lstat' | 'opendir'>>;
  totalScanBytes?: number;
  scanLimits?: Partial<typeof SCAN_LIMITS>;
}

type ReadBudget = { remaining: number };
type ScanBudget = { entries: number; files: number; limited: boolean };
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

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const ceiling = (value: number | undefined, max: number) =>
  value !== undefined && Number.isSafeInteger(value) ? Math.max(0, Math.min(value, max)) : max;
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

function contentText(content: unknown, allowed: string, cap: number) {
  if (!Array.isArray(content)) {
    const text = string(content);
    return text.length <= cap ? text : TEXT_LIMIT;
  }
  const parts: string[] = [];
  let length = 0;
  for (const value of content) {
    const part = object(value);
    if (part.type !== allowed) continue;
    const text = string(part.text);
    if (!text) continue;
    length += text.length + (parts.length ? 1 : 0);
    if (length > cap) return TEXT_LIMIT;
    parts.push(text);
  }
  return parts.join('\n');
}

function visibleMessage(
  record: Record<string, unknown>,
  source: CliSessionSource,
  cap: number,
): VisibleMessage | typeof TEXT_LIMIT | null {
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
    const content = contentText(message.content, 'text', cap);
    if (content === TEXT_LIMIT) return TEXT_LIMIT;
    const text = content
      .replace(
        /<(local-command-(?:stdout|stderr)|system-reminder|tool_result)\b[^>]*>[\s\S]*?<\/\1>/g,
        '',
      )
      .replace(/<(?:local-command-(?:stdout|stderr)|tool_result)\b[^>]*>[\s\S]*$/g, '');
    return { role, text, representation: 'message' as const };
  }
  const payload = object(record.payload);
  if (
    record.type === 'event_msg' &&
    (payload.type === 'user_message' || payload.type === 'agent_message')
  ) {
    const text = string(payload.message);
    if (text.length > cap) return TEXT_LIMIT;
    return {
      role: payload.type === 'user_message' ? 'user' : 'assistant',
      text,
      representation: 'event' as const,
    };
  }
  if (
    record.type !== 'response_item' ||
    payload.type !== 'message' ||
    (payload.role !== 'user' && payload.role !== 'assistant')
  )
    return null;
  const text = contentText(
    payload.content,
    payload.role === 'user' ? 'input_text' : 'output_text',
    cap,
  );
  if (text === TEXT_LIMIT) return TEXT_LIMIT;
  if (
    payload.role === 'user' &&
    /^(?:\s*<(?:user_instructions|environment_context|permissions instructions|developer|system)(?:\s|>)|\s*# AGENTS\.md instructions\b)/.test(
      text,
    )
  )
    return null;
  return { role: payload.role, text, representation: 'message' as const };
}

function transcriptParser(
  source: CliSessionSource,
  stamp: string,
  projectRoot: string,
  textCap: number,
) {
  let nativeSessionId = '';
  let cwd = '';
  let observedAt = stamp;
  let count = 0;
  let recordCount = 0;
  let firstUser: ImportedCliMessage | undefined;
  const recent: ImportedCliMessage[] = [];
  let previous: VisibleMessage | undefined;
  const inProject = (path: string) => sourcePath(path) && resolve(path) === projectRoot;

  const push = (line: string): 'file' | 'foreign' | undefined => {
    if (++recordCount > FILE_RECORDS) return 'file';
    let record: Record<string, unknown>;
    try {
      record = object(JSON.parse(line));
    } catch {
      return;
    }
    if (source === 'claude_code' && !record.isSidechain) {
      const directory = string(record.cwd);
      if (Object.hasOwn(record, 'cwd') && !inProject(directory)) return 'foreign';
      if (record.type === 'user' || record.type === 'assistant') {
        const id = string(record.sessionId);
        if (id && nativeSessionId && id !== nativeSessionId) return 'foreign';
        nativeSessionId ||= id;
        cwd ||= directory;
      }
    } else if (source === 'codex' && record.type === 'session_meta') {
      const payload = object(record.payload);
      const id = string(payload.id ?? payload.session_id);
      if (id && nativeSessionId && id !== nativeSessionId) return 'foreign';
      if (id) nativeSessionId = id;
      if (Object.hasOwn(payload, 'cwd')) cwd = string(payload.cwd);
    } else if (source === 'codex' && record.type === 'turn_context') {
      const payload = object(record.payload);
      if (Object.hasOwn(payload, 'cwd')) cwd = string(payload.cwd);
    }
    if (!cwd) {
      previous = undefined;
      return;
    }
    if (!inProject(cwd)) return 'foreign';
    const message = visibleMessage(record, source, textCap);
    if (message === TEXT_LIMIT) return 'file';
    if (!message) return;
    const original = message.text.trim();
    const text = redactPortableText(original);
    if (text.length > textCap) return 'file';
    if (!text) return;
    if (
      source === 'codex' &&
      previous?.role === message.role &&
      previous.text === original &&
      previous.representation !== message.representation
    ) {
      previous = undefined;
      return;
    }
    if (source === 'codex') previous = { ...message, text: original };
    observedAt = isoTime(record.timestamp, stamp);
    const entry = { index: ++count, role: message.role, text, at: observedAt };
    if (entry.role === 'user') firstUser ??= entry;
    recent.push(entry);
    if (recent.length > MAX_MESSAGES) recent.shift();
  };
  return {
    push,
    finish(): Transcript | null {
      if (!firstUser || !/^[A-Za-z0-9_-]{1,120}$/.test(nativeSessionId)) return null;
      const messages =
        firstUser.index < (recent[0]?.index ?? 0) ? [firstUser, ...recent.slice(1)] : recent;
      const title = (firstUser.text.split('\n', 1)[0] ?? '')
        .slice(0, 120)
        .replace(/\p{Cs}$/u, '')
        .trim();
      return {
        nativeSessionId,
        title,
        observedAt,
        messages,
        omittedMessageCount: count - messages.length,
      };
    },
  };
}

export class CliSessionImport {
  private readonly fs;
  private readonly roots;
  private readonly totalScanBytes;
  private readonly limits;
  private readonly selected = new Map<string, Map<string, Selection>>();

  constructor(options: CliSessionImportOptions = {}) {
    this.fs = { ...fs, ...options.fs };
    const claude = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
    const codex = process.env.CODEX_HOME || join(homedir(), '.codex');
    this.roots = options.roots ?? {
      claude_code: [join(claude, 'projects')],
      codex: [join(codex, 'sessions'), join(codex, 'archived_sessions')],
    };
    this.totalScanBytes = ceiling(options.totalScanBytes, SCAN_BYTES);
    this.limits = {
      directoryEntries: ceiling(options.scanLimits?.directoryEntries, SCAN_LIMITS.directoryEntries),
      files: ceiling(options.scanLimits?.files, SCAN_LIMITS.files),
      lineBytes: ceiling(options.scanLimits?.lineBytes, SCAN_LIMITS.lineBytes),
      messageCharacters: ceiling(
        options.scanLimits?.messageCharacters,
        SCAN_LIMITS.messageCharacters,
      ),
    };
  }

  private async *files(
    root: string,
    directory: string,
    budget: ScanBudget,
  ): AsyncGenerator<string> {
    if (!budget.entries) {
      budget.limited = true;
      return;
    }
    const entries: Dirent[] = [];
    try {
      if (!inside(root, directory) || (await this.fs.realpath(directory)) !== directory) return;
      for await (const entry of await this.fs.opendir(directory)) {
        if (!budget.entries) {
          budget.limited = true;
          return;
        }
        budget.entries--;
        entries.push(entry);
      }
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
      if (entry.isDirectory()) yield* this.files(root, file, budget);
      else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        if (!budget.files) {
          budget.limited = true;
          return;
        }
        budget.files--;
        yield file;
      }
      if (budget.limited) return;
    }
  }

  private async read(
    root: string,
    file: string,
    budget: ReadBudget,
    source: CliSessionSource,
    projectRoot: string,
  ) {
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
      const parser = transcriptParser(
        source,
        opened.mtime.toISOString(),
        projectRoot,
        this.limits.messageCharacters,
      );
      const digest = createHash('sha256');
      const chunk = Buffer.allocUnsafe(Math.min(stat.size, READ_BYTES));
      const line = Buffer.allocUnsafe(Math.min(stat.size, this.limits.lineBytes));
      let lineLength = 0;
      for (let offset = 0; offset < stat.size; ) {
        const { bytesRead } = await handle.read(
          chunk,
          0,
          Math.min(chunk.length, stat.size - offset),
          offset,
        );
        if (!bytesRead) return null;
        budget.remaining -= bytesRead;
        offset += bytesRead;
        const data = chunk.subarray(0, bytesRead);
        digest.update(data);
        for (let start = 0; start < data.length; ) {
          const newline = data.indexOf(10, start);
          const end = newline < 0 ? data.length : newline;
          const nextLength = lineLength + end - start;
          if (nextLength > line.length) return 'file' as const;
          data.copy(line, lineLength, start, end);
          lineLength = nextLength;
          start = end + 1;
          if (newline < 0) break;
          const state = parser.push(line.toString('utf8', 0, lineLength));
          if (state) return state === 'file' ? state : null;
          lineLength = 0;
        }
      }
      if (lineLength) {
        const state = parser.push(line.toString('utf8', 0, lineLength));
        if (state) return state === 'file' ? state : null;
      }
      const after = await handle.stat();
      if (
        after.size !== stat.size ||
        after.mtimeMs !== stat.mtimeMs ||
        after.ctimeMs !== stat.ctimeMs
      )
        return null;
      const parsed = parser.finish();
      return parsed ? { parsed, digest: digest.digest('hex') } : null;
    } catch {
      return null;
    }
  }

  async scan(projectId: string, projectRoot: string): Promise<CliImportScan> {
    const budget = { remaining: this.totalScanBytes };
    const enumeration = {
      entries: this.limits.directoryEntries,
      files: this.limits.files,
      limited: false,
    };
    const selected = new Map<string, Selection>();
    const origins = new Set<string>();
    let limited = false;
    scan: for (const source of SOURCES) {
      for (const configured of this.roots[source] ?? []) {
        if (!sourcePath(configured)) continue;
        const root = resolve(configured);
        for await (const file of this.files(root, root, enumeration)) {
          const read = await this.read(root, file, budget, source, projectRoot);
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
          const { parsed, digest } = read;
          const origin = `${source}:${parsed.nativeSessionId}`;
          if (origins.has(origin)) continue;
          if (selected.size === MAX_CANDIDATES) {
            limited = true;
            break scan;
          }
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
        if (enumeration.limited) break scan;
      }
    }
    this.selected.set(projectId, selected);
    return {
      limited: limited || enumeration.limited,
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
    const read = await this.read(root, file, { remaining: FILE_BYTES }, view.source, projectRoot);
    return read &&
      typeof read !== 'string' &&
      read.digest === digest &&
      read.parsed.nativeSessionId === nativeSessionId
      ? read.parsed
      : null;
  }
}
