import { lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  type PlaybookContent,
  type PlaybookIssue,
  type PlaybookLocation,
  RegisteredCheck,
  type SharedConfigStatus,
  type SharedItem,
  VisualScenarioConfig,
} from '@corral/contracts';
import { readPlaybook } from '../playbooks/markdown.ts';
import {
  digest,
  directoryIdentity,
  type EntryContent,
  executionContent,
  hashValue,
} from './content.ts';
import { decodeText, fileLimit, PathError, readBytes, scopedPath } from './paths.ts';

export { digest } from './content.ts';
export interface ConfigInspection extends SharedConfigStatus {
  files: Record<string, string>;
  contentHash?: string;
  entries: Record<string, EntryContent>;
}
function skillMetadata(path: string, text: string) {
  const header = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1];
  if (!header) throw new Error('Skill requires frontmatter');
  const scalar = (key: string) => {
    const entries = [...header.matchAll(new RegExp('^' + key + ':[ \\t]*(.*)$', 'gm'))];
    if (entries.length !== 1) throw new Error('Missing or duplicate skill field');
    let value = entries[0]?.[1]?.trim() ?? '';
    if (value.startsWith('"')) value = JSON.parse(value);
    else if (value.startsWith("'") && value.endsWith("'"))
      value = value.slice(1, -1).replaceAll("''", "'");
    else if (/^[|>][-+]?$/.test(value)) {
      const rest = header.slice((entries[0]?.index ?? 0) + (entries[0]?.[0].length ?? 0));
      const lines = /^(?:\r?\n[ \t]+[^\r\n]*)+/
        .exec(rest)?.[0]
        .trim()
        .split(/\r?\n/)
        .map((line) => line.trim());
      value = lines?.join(value.startsWith('>') ? ' ' : '\n') ?? '';
    }
    return value;
  };
  const name = scalar('name'),
    description = scalar('description');
  if (
    name !== path.split('/')[1] ||
    !/^([a-z0-9]+-)*[a-z0-9]+$/.test(name) ||
    name.length > 64 ||
    typeof description !== 'string' ||
    !description.trim() ||
    description.length > 1024
  )
    throw new Error('Invalid skill metadata');
  return { name, description };
}
export function inspectConfig(root: string | null): ConfigInspection {
  const view: ConfigInspection = {
    state: 'absent',
    diskHash: null,
    versionHash: null,
    trustedHash: null,
    items: [],
    trustedItems: [],
    commands: [],
    invalid: [],
    notLoaded: [],
    diffAgainstTrusted: { added: [], modified: [], removed: [] },
    files: {},
    entries: {},
  };
  if (!root) return view;
  const kindOf = (path: string) =>
    /^skills\/[^/]+\/SKILL\.md$/.test(path)
      ? 'skill'
      : path === 'checks.json'
        ? 'check'
        : path === 'scenarios.json'
          ? 'scenario'
          : 'unknown';
  const ids = new Set<string>();
  const collect = (item: SharedItem) => {
    if (item.kind === 'scenario' || item.kind === 'check') {
      const id = item.kind === 'scenario' ? item.definition.scenarioId : item.definition.id;
      if (ids.has(`${item.kind}:${id}`)) throw new Error('Duplicate ID');
      ids.add(`${item.kind}:${id}`);
    }
    view.items.push(item);
    if (item.kind === 'check' && root) {
      const entry = executionContent(
        root,
        'check',
        item.definition.id,
        item.definition,
        item.definition.argv,
      );
      view.entries['check:' + entry.id] = entry;
      view.commands.push({ ...item.definition, trusted: false, digest: entry.digest });
    }
  };
  try {
    const folder = scopedPath(root, '.corral');
    if (!lstatSync(folder, { throwIfNoEntry: false })) return view;
    let count = 0;
    const walk = (prefix: string) => {
      if (prefix) scopedPath(root, '.corral/' + prefix);
      const entries = readdirSync(join(folder, prefix), { withFileTypes: true }).sort((a, b) =>
        a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
      );
      for (const entry of entries) {
        const path = prefix ? `${prefix}/${entry.name}` : entry.name;
        const collection = path === 'skills';
        if (!prefix && !collection && path !== 'checks.json' && path !== 'scenarios.json') {
          if (
            entry.isFile() &&
            !/^(?:corral\.db|server\.lock\.db|config\.json(?:$|\.)|run-modes\.json(?:$|\.)|workspace-id$)/.test(
              path,
            )
          )
            view.notLoaded.push({ path });
          continue;
        }
        if (entry.isDirectory() && (prefix || collection)) {
          if (path.length > 500) throw new Error('Path too long');
          walk(path);
          continue;
        }
        if (++count > 200) throw new Error('More than 200 files');
        const kind = kindOf(path);
        try {
          if (kind === 'unknown' && !collection && entry.isFile()) view.notLoaded.push({ path });
          const full = scopedPath(root, `.corral/${path}`);
          const info = lstatSync(full);
          if (collection) throw new PathError('Expected a directory');
          if (!info.isFile() || info.size > fileLimit)
            throw new PathError('Expected regular file up to 512 KiB');
          if (kind === 'unknown') continue;
          const bytes = readBytes(full);
          const text = decodeText(bytes);
          if (kind === 'skill') {
            collect({ kind, path, content: text, ...skillMetadata(path, text) });
          } else {
            const array: unknown = JSON.parse(text);
            if (!Array.isArray(array)) throw new Error('Expected an array');
            let valid = 0;
            for (const [index, value] of array.entries()) {
              try {
                if (kind === 'check')
                  collect({ kind, path, definition: RegisteredCheck.parse(value) });
                else
                  collect({
                    kind: 'scenario',
                    path,
                    definition: VisualScenarioConfig.parse(value),
                  });
                valid++;
              } catch {
                view.invalid.push({
                  kind,
                  path,
                  reason: `Invalid or duplicate definition at index ${index}`,
                });
              }
            }
            if (array.length && !valid) continue;
          }
          view.files[path] = digest(bytes);
        } catch (error) {
          view.invalid.push({
            kind,
            path,
            reason:
              error instanceof PathError
                ? error.message
                : error instanceof SyntaxError
                  ? 'Invalid JSON or quoted metadata'
                  : `Cannot read a valid ${kind} definition`,
          });
        }
      }
    };
    walk('');
    view.diskHash = hashValue([
      directoryIdentity(root),
      view.files,
      Object.values(view.entries).map((e) => e.digest),
    ]);
    view.versionHash = view.diskHash;
    view.state = 'untrusted';
    view.diffAgainstTrusted.added = Object.keys(view.files).sort();
  } catch (e) {
    view.state = 'unreadable';
    view.reason =
      e instanceof Error && e.message === 'More than 200 files'
        ? e.message
        : 'Shared configuration folder cannot be read safely';
  }
  return view;
}

export interface PlaybookDocument {
  path: string;
  fileHash: string;
  text: string;
  content: PlaybookContent;
}

export function inspectPlaybooks(
  root: string,
  directory: string,
  scope: PlaybookLocation['scope'],
) {
  const issues: PlaybookIssue[] = [];
  const documents = new Map<string, PlaybookDocument>();
  const result = { documents, issues };
  const seen = new Map<string, string>();
  if (!lstatSync(root, { throwIfNoEntry: false })) return result;
  try {
    const folder = scopedPath(root, directory);
    if (!lstatSync(folder, { throwIfNoEntry: false })) return result;
    const paths = readdirSync(folder, { withFileTypes: true })
      .filter((e) => !(scope === 'personal' && e.name === 'projects' && e.isDirectory()))
      .sort((a, b) => a.name.localeCompare(b.name));
    if (paths.length > 200) {
      issues.push({ scope, path: directory, reason: 'limit' });
      return result;
    }
    for (const entry of paths) {
      const path = `${directory}/${entry.name}`;
      if (!entry.isFile() || !entry.name.endsWith('.md')) {
        issues.push({ scope, path, reason: 'unsafe' });
        continue;
      }
      try {
        const bytes = readBytes(scopedPath(root, path));
        const text = decodeText(bytes);
        const content = readPlaybook(text);
        const prior = seen.get(content.id);
        if (prior) {
          documents.delete(content.id);
          if (!issues.some((issue) => issue.path === prior))
            issues.push({ scope, path: prior, reason: 'duplicate' });
          issues.push({ scope, path, reason: 'duplicate' });
          continue;
        }
        seen.set(content.id, path);
        if (entry.name !== `${content.id}.md`) {
          issues.push({ scope, path, reason: 'mismatch' });
          continue;
        }
        documents.set(content.id, { path, fileHash: digest(bytes), text, content });
      } catch (error) {
        issues.push({ scope, path, reason: error instanceof PathError ? 'unsafe' : 'invalid' });
      }
    }
  } catch {
    issues.push({ scope, path: directory, reason: 'unsafe' });
  }
  return result;
}
