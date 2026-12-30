import { posix } from 'node:path';
import { ResourcePath, TreeHash } from '@corral/contracts';
import { isSecretName, redactCredentials } from '@corral/core';
import { type DefaultTreeAdapterMap, parse } from 'parse5';
import { git, readBlobBatch } from '../files/git.ts';
import { proofGitEnvironment } from './tree-file.ts';

export async function regularFiles(directory: string, tree: string, runGit: typeof git) {
  const { stdout } = await runGit(directory, ['ls-tree', '-rz', tree], {
    env: proofGitEnvironment,
    maxBuffer: 8 * 1024 * 1024,
  });
  const files = new Map<string, string>();
  for (const entry of stdout.toString().split('\0')) {
    const [, oid, path] = /^100(?:644|755) blob ([a-f0-9]+)\t(.+)$/.exec(entry) ?? [];
    if (
      !oid ||
      !path ||
      path.includes('\uFFFD') ||
      /(?:^|\/)(?:\.git|\.corral(?:-state)?|node_modules)(?:\/|$)/.test(path)
    )
      continue;
    files.set(path, oid);
  }
  return files;
}

const types = new Map(
  Object.entries({
    '.html': 'text/html; charset=utf-8',
    '.htm': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.json': 'application/json',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.bmp': 'image/bmp',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.avif': 'image/avif',
    '.ico': 'image/x-icon',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.ttf': 'font/ttf',
    '.otf': 'font/otf',
    '.txt': 'text/plain; charset=utf-8',
    '.xml': 'application/xml',
  }),
);

export function safeTreePath(path: string) {
  return (
    !/[\\\p{Cc}\uFFFD]/u.test(path) &&
    path.split('/').every((part) => part && !part.startsWith('.') && !isSecretName(part))
  );
}

export async function staticTree(directory: string, tree: string, signal?: AbortSignal) {
  const files = await regularFiles(directory, TreeHash.parse(tree), git);
  return async (rawPath: string) => {
    if (!rawPath.startsWith('/')) return null;
    try {
      const [raw = ''] = rawPath.slice(1).split(/[?#]/, 1);
      if (/%2f/i.test(raw)) return null;
      const path = decodeURIComponent(raw) + (raw === '' || raw.endsWith('/') ? 'index.html' : '');
      if (!safeTreePath(path)) return null;
      const type = types.get(posix.extname(path).toLowerCase());
      const oid = files.get(path);
      if (!type || !oid) return null;
      const { stdout: bytes } = await git(directory, ['cat-file', 'blob', oid], {
        env: proofGitEnvironment,
        maxBuffer: 16 * 1024 * 1024,
        signal,
      });
      return { type, bytes };
    } catch {
      return null;
    }
  };
}

type Files = ReadonlyMap<string, string>;
export async function treeSources(
  directory: string,
  files: Files,
  paths: string[],
  runGit: typeof git,
) {
  const ids = new Set(paths.flatMap((path) => files.get(path) ?? []));
  const sources = new Map<string, string>();
  if (!ids.size) return sources;
  const env = proofGitEnvironment;
  const { stdout } = await runGit(directory, ['cat-file', '--batch-check'], {
    env,
    input: Buffer.from([...ids].join('\n') + '\n'),
    maxBuffer: ids.size * 128,
  });
  const sizes = new Map<string, number>();
  for (const line of stdout.toString().split('\n')) {
    const [id, kind, size] = line.split(' ');
    if (id && ids.has(id) && kind === 'blob' && Number(size) <= 256 * 1024)
      sizes.set(id, Number(size));
  }
  const blobs = await readBlobBatch(directory, sizes, { env }, runGit);
  for (const path of paths) {
    const oid = files.get(path);
    const bytes = oid ? blobs.get(oid) : undefined;
    if (bytes && !bytes.includes(0)) sources.set(path, bytes.toString());
  }
  return sources;
}

function resolveFrom(path: string) {
  const base = new URL(
    '/' + path.split('/').map(encodeURIComponent).join('/'),
    'http://proof.test',
  );
  return (ref: string) => {
    if (!ref || /^(?:[a-z]+:|\/\/)|\\/i.test(ref.trim())) return;
    try {
      const url = new URL(ref, base);
      if (url.origin !== base.origin || /%2f/i.test(url.pathname)) return;
      const file = decodeURIComponent(url.pathname.slice(1));
      if (safeTreePath(file)) return file;
    } catch {}
  };
}

function cssReferences(text: string, resolve: ReturnType<typeof resolveFrom>, assets: Set<string>) {
  for (const match of text.matchAll(/url\(\s*(?:"([^"]+)"|'([^']+)'|([^\s)]+))\s*\)/gi)) {
    const file = resolve(match[1] ?? match[2] ?? match[3] ?? '');
    if (file && assets.has(file)) return true;
  }
  return false;
}

function references(
  html: string,
  path: string,
  assets: Set<string>,
  stylesheet: (file: string) => void,
) {
  const resolve = resolveFrom(path);
  const nodes: DefaultTreeAdapterMap['node'][] = [parse(html)];
  while (nodes.length) {
    const node = nodes.pop();
    if (!node) break;
    if ('attrs' in node) {
      for (const { name, value } of node.attrs) {
        if (name === 'style' && cssReferences(value, resolve, assets)) return true;
        if (name !== 'src' && name !== 'href') continue;
        const file = resolve(value);
        if (!file) continue;
        if (assets.has(file)) return true;
        if (
          node.tagName === 'link' &&
          name === 'href' &&
          /\.css$/i.test(file) &&
          node.attrs.some(
            (attr) => attr.name === 'rel' && /(?:^|\s)stylesheet(?:\s|$)/i.test(attr.value),
          )
        )
          stylesheet(file);
      }
    }
    if (
      'value' in node &&
      node.parentNode &&
      'tagName' in node.parentNode &&
      node.parentNode.tagName === 'style' &&
      cssReferences(node.value, resolve, assets)
    )
      return true;
    if ('childNodes' in node) for (const child of node.childNodes) nodes.push(child);
  }
  return false;
}

export async function staticTargets(
  directory: string,
  files: Files,
  changed: string[],
  runGit: typeof git,
) {
  const readable = (path: string) =>
    safeTreePath(path) && ResourcePath.safeParse(path).success && redactCredentials(path) === path;
  const html = (path: string) => /\.html?$/i.test(path) && readable(path);
  const found = changed.filter(html);
  if (!found.length) {
    const assets = new Set(
      changed.filter(
        (path) =>
          /\.(?:css|png|jpe?g|webp|gif|svg|avif|ico|bmp)$/i.test(path) && safeTreePath(path),
      ),
    );
    if (!assets.size) return [];
    const paths: string[] = [];
    for (const path of files.keys()) {
      if (html(path)) paths.push(path);
      if (paths.length === 64) break;
    }
    const linked = new Map<string, Set<string>>();
    const matches = new Set<string>();
    for (const [path, body] of await treeSources(directory, files, paths, runGit)) {
      if (
        references(body, path, assets, (file) => {
          if (!files.has(file)) return;
          let pages = linked.get(file);
          if (!pages) {
            if (linked.size >= 64 || !readable(file)) return;
            pages = new Set();
            linked.set(file, pages);
          }
          pages.add(path);
        })
      )
        matches.add(path);
    }
    for (const [file, css] of await treeSources(directory, files, [...linked.keys()], runGit)) {
      if (cssReferences(css, resolveFrom(file), assets))
        for (const page of linked.get(file) ?? []) matches.add(page);
    }
    found.push(...paths.filter((path) => matches.has(path)));
  }
  return found
    .flatMap((relatedPath) => {
      const route = '/' + relatedPath.split('/').map(encodeURIComponent).join('/');
      return route.length <= 2048
        ? [{ route, relatedPath, routeSource: 'direct_file' as const }]
        : [];
    })
    .slice(0, 4);
}
