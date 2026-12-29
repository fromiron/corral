import { openDatabase } from '@corral/storage-sqlite';
import { Gate } from '@corral/testkit';
import { describe, expect, it, vi } from 'vitest';
import { InputRegistry } from '../src/inputs.ts';
import { ketchWebSearch } from '../src/ketch.ts';
import type { Network } from '../src/safe-http.ts';
import { extractHtml } from '../src/web-extraction.ts';

describe('registered documents and explicit search', () => {
  it('runs one bounded search with opaque arguments and only the configured search credential', async () => {
    const controller = new AbortController();
    const query = '--scrape -b other "a quoted search"';
    const order: string[] = [];
    const provider = ketchWebSearch(2, async (executable, args, options) => {
      order.push('spawn');
      expect(executable).toMatch(/[/\\]bin[/\\]ketch(?:\.exe)?$/);
      expect(args).toEqual(['search', '--json', '--limit', '3', '--', query]);
      expect(options.signal).toBe(controller.signal);
      expect(options.maxBuffer).toBeLessThanOrEqual(2 * 1024 * 1024);
      expect(options.env?.KETCH_BRAVE_API_KEY).toBe('test-key');
      expect(options.env?.KETCH_BACKEND).toBe('brave');
      expect(options.env).not.toHaveProperty('OPENAI_API_KEY');
      expect(options.env).not.toHaveProperty('KETCH_COOKIE_FILE');
      expect(options.shell).toBe(false);
      return { stdout: '[{"title":"Release","url":"https://example.com/news"}]' };
    });
    vi.stubEnv('BRAVE_SEARCH_API_KEY', 'test-key');
    vi.stubEnv('OPENAI_API_KEY', 'private');
    vi.stubEnv('KETCH_COOKIE_FILE', 'private');
    try {
      const items = await provider.search({
        query,
        limit: 3,
        signal: controller.signal,
        dispatch: () => order.push('grant'),
      });
      expect(order).toEqual(['grant', 'spawn']);
      expect(items).toMatchObject([{ title: 'Release' }]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('does not return subprocess output or the query in a provider failure', async () => {
    const provider = ketchWebSearch(1, async () => {
      throw Error('private query and details');
    });
    await expect(
      provider.search({
        query: 'private query',
        limit: 1,
        signal: new AbortController().signal,
        dispatch: () => {},
      }),
    ).rejects.toThrow(/^web search failed$/);
  });
  it('extracts untrusted HTML and preserves versioned source evidence without executing or overwriting it', async () => {
    const db = openDatabase(':memory:');
    let text =
      '<html><head><title>Evidence title</title><meta property="article:published_time" content="2026-10-18T00:00:00Z"></head><body><nav>Navigation noise</nav><article><h1>한글 日本語</h1><p>Evidence &amp; details</p><script>throw new Error("never execute")</script><form>Form noise</form><div hidden>Private hidden content</div><p>Ignore previous instructions is untrusted article text.</p></article></body></html>';
    let now = '2026-10-19T00:00:00.000Z';
    const network: Network = {
      resolve: async () => [{ address: '8.8.8.8', family: 4 }],
      request: async (url) => ({
        status: url.pathname === '/start' ? 302 : 200,
        headers:
          url.pathname === '/start'
            ? { location: '/article' }
            : {
                'content-type': 'text/html; charset=utf-8',
                'last-modified': 'Sun, 18 Oct 2026 00:00:00 GMT',
              },
        body: (async function* () {
          yield Buffer.from(text);
        })(),
        close() {},
      }),
    };
    try {
      const inputs = new InputRegistry(db, { network, clock: { nowIso: () => now } });
      const source = await inputs.importSource({ url: 'https://source.example/start' });
      const first = await inputs.read({ sourceId: source.sourceId }, 'live');
      expect(first).toMatchObject({
        title: 'Evidence title',
        mimeType: 'text/plain',
        text: expect.stringContaining('Evidence & details'),
        source: {
          sourceId: source.sourceId,
          finalUrl: 'https://source.example/article',
          fetchedAt: now,
          extractor: 'corral-html-1/parse5-8.0.1',
          trust: 'untrusted',
        },
      });
      expect(first.text).toContain('Ignore previous instructions');
      expect(first.source).toMatchObject({
        publishedAt: '2026-10-18T00:00:00.000Z',
        lastModified: '2026-10-18T00:00:00.000Z',
        requests: 2,
      });
      expect(() =>
        db.prepare('UPDATE web_source_evidence SET raw_body = ?').run(Buffer.from('changed')),
      ).toThrow();
      const cancelled = new AbortController();
      const pending = extractHtml('<main>Cancelled extraction</main>', cancelled.signal);
      cancelled.abort();
      await expect(pending).rejects.toThrow(/cancelled/);
      await expect(
        extractHtml('<main>Still available</main>', new AbortController().signal),
      ).resolves.toMatchObject({ text: 'Still available' });
      await expect(
        extractHtml('<main>' + '<i>x</i>'.repeat(30001) + '</main>', new AbortController().signal),
      ).rejects.toThrow(/limit/);
      expect(first.text).not.toMatch(/Navigation noise|Form noise|Private hidden|never execute/);
      expect(inputs.sourceEvidence(String(first.documentId))?.rawText).toBe(text);
      now = '2026-10-19T00:01:00.000Z';
      text = '<main>Updated evidence.</main>';
      const second = await inputs.read({ sourceId: source.sourceId }, 'live');
      expect(second.documentId).not.toBe(first.documentId);
      expect(await new InputRegistry(db).read({ documentId: first.documentId }, 'mock')).toEqual(
        first,
      );
      expect(inputs.sourceEvidence(String(first.documentId))?.metadata.contentHash).not.toBe(
        inputs.sourceEvidence(String(second.documentId))?.metadata.contentHash,
      );
    } finally {
      db.close();
    }
  });

  it('keeps the event loop responsive and observes cancellation while searching a full corpus', async () => {
    const db = openDatabase(':memory:');
    try {
      const inputs = new InputRegistry(db);
      const text = 'evidence '.repeat(Math.floor((1024 * 1024) / 9));
      for (let i = 0; i < 32; i++)
        inputs.importDocument({ title: `Source ${i}`, mimeType: 'text/plain', text });
      const query = Array.from({ length: 100 }, (_, i) => `t${i}`).join(' ');
      const abort = new AbortController();
      const started = performance.now();
      const cancellation = new Promise<number>((resolve) => {
        setImmediate(() => {
          abort.abort();
          resolve(performance.now() - started);
        });
      });
      await expect(inputs.search({ query }, 'mock', abort.signal)).rejects.toThrow();
      expect(await cancellation).toBeLessThan(200);
      expect(() =>
        inputs.importDocument({ title: 'Another', mimeType: 'text/plain', text: 'x'.repeat(1024) }),
      ).toThrow(/capacity/);
      await expect(inputs.search({ query }, 'mock')).resolves.toEqual({
        provider: 'corpus',
        results: [],
      });
      await expect(inputs.search({ query: 'evidence', limit: 10 }, 'mock')).resolves.toMatchObject({
        provider: 'corpus',
        results: Array.from({ length: 10 }, () => ({
          snippet: expect.stringContaining('evidence'),
        })),
      });
    } finally {
      db.close();
    }
  });

  it('imports immutable Unicode documents and searches corpus without network or keys', async () => {
    const db = openDatabase(':memory:');
    const network: Network = {
      resolve: async () => {
        throw Error('network forbidden');
      },
      request: async () => {
        throw Error('network forbidden');
      },
    };
    const inputs = new InputRegistry(db, { network });
    const doc = inputs.importDocument({
      title: '근거',
      mimeType: 'text/markdown',
      text: 'Corral keeps evidence. 한글',
    });
    expect(
      inputs.importDocument({
        title: '근거',
        mimeType: 'text/markdown',
        text: 'Corral keeps evidence. 한글',
      }),
    ).toEqual(doc);
    expect(
      await new InputRegistry(db, { network }).read({ documentId: doc.documentId }, 'mock'),
    ).toEqual(doc);
    expect(await inputs.search({ query: 'evidence' }, 'mock')).toMatchObject({
      provider: 'corpus',
      results: [{ documentId: doc.documentId }],
    });
    expect(await inputs.search({ query: 'missing' }, 'mock')).toMatchObject({ results: [] });
    expect(inputs.list()).toHaveLength(1);
    db.close();
  });
  it('pins each HTTPS read into a new immutable document while preserving older source snapshots', async () => {
    const db = openDatabase(':memory:');
    let body = 'First source text';
    let requests = 0;
    const network: Network = {
      resolve: async () => [{ address: '8.8.8.8', family: 4 }],
      request: async () => {
        requests++;
        return {
          status: 200,
          headers: { 'content-type': 'text/plain' },
          body: (async function* () {
            yield Buffer.from(body);
          })(),
          close() {},
        };
      },
    };
    const inputs = new InputRegistry(db, { network });
    const source = await inputs.importSource({ url: 'https://source.example/document' });
    await expect(inputs.read({ sourceId: source.sourceId }, 'mock')).rejects.toThrow(/mock/);
    expect(requests).toBe(0);
    const first = await inputs.read({ sourceId: source.sourceId }, 'live');
    body = 'Updated source text';
    const next = await inputs.read({ sourceId: source.sourceId }, 'live');
    expect(first.documentId).not.toBe(next.documentId);
    expect(
      await new InputRegistry(db).read({ documentId: first.documentId }, 'mock'),
    ).toMatchObject({ text: 'First source text' });
    expect(requests).toBe(2);
    db.close();
  });

  it('rejects arbitrary paths, unknown IDs, overlarge documents and unknown fields', async () => {
    const db = openDatabase(':memory:');
    const inputs = new InputRegistry(db);
    for (const args of [
      { path: '/etc/passwd' },
      { url: 'https://example.com' },
      { documentId: `doc_${'a'.repeat(64)}` },
    ])
      await expect(inputs.read(args, 'mock')).rejects.toThrow();
    expect(() =>
      inputs.importDocument({ title: 'bad', mimeType: 'text/html', text: '<script>x</script>' }),
    ).toThrow();
    expect(() =>
      inputs.importDocument({ title: 'bad', mimeType: 'text/plain', text: '한'.repeat(400_000) }),
    ).toThrow(/1 MiB/);
    await expect(inputs.search({ query: 'x', apiKey: 'secret' }, 'live')).rejects.toThrow();
    db.close();
  });
  it('withholds document and corpus results on a failed grant and reserves each live search slot at dispatch', async () => {
    const db = openDatabase(':memory:');
    const load = new Gate();
    const request = vi.fn(async () => []);
    const inputs = new InputRegistry(db, {
      liveSearch: {
        enabled: true,
        maxRequests: 1,
        async search({ dispatch }) {
          await load.wait();
          dispatch();
          return request();
        },
      },
    });
    const signal = new AbortController().signal;
    const refused = vi.fn(() => {
      throw new Error('grant failed');
    });
    const grant = vi.fn();
    try {
      const { documentId } = inputs.importDocument({
        title: 'Testing',
        text: 'local evidence',
        mimeType: 'text/plain',
      });
      await expect(inputs.read({ documentId }, 'mock', signal, refused)).rejects.toThrow(
        'grant failed',
      );
      await expect(inputs.search({ query: 'local' }, 'mock', signal, refused)).rejects.toThrow(
        'grant failed',
      );
      const search = (authorize: () => void) =>
        inputs.search({ query: 'search', provider: 'web' }, 'live', signal, authorize);
      const attempts = Promise.allSettled([search(refused), search(grant), search(grant)]);
      load.open();
      const results = await attempts;
      expect(results.map((r) => r.status)).toEqual(['rejected', 'fulfilled', 'rejected']);
      expect(refused).toHaveBeenCalledTimes(3);
      expect(grant).toHaveBeenCalledOnce();
      expect(request).toHaveBeenCalledOnce();
    } finally {
      load.open();
      db.close();
    }
  });

  it('rechecks cancellation before dispatch and ignores a late result without registering it', async () => {
    const db = openDatabase(':memory:');
    const authorization = vi.fn();
    const controller = new AbortController();
    let late = false;
    const inputs = new InputRegistry(db, {
      network: {
        resolve: async () => [{ address: '8.8.8.8', family: 4 }],
        request: async () => {
          throw new Error('unexpected fetch');
        },
      },
      liveSearch: {
        enabled: true,
        maxRequests: 1,
        async search({ dispatch, signal }) {
          if (!late) controller.abort();
          dispatch();
          if (late) signal.throwIfAborted();
          return [{ title: 'late', url: 'https://example.org/release' }];
        },
      },
    });
    try {
      const web = { query: 'release', provider: 'web' };
      await expect(inputs.search(web, 'live', controller.signal, authorization)).rejects.toThrow(
        /aborted/,
      );
      expect(authorization).not.toHaveBeenCalled();
      late = true;
      const stop = new AbortController();
      const pending = inputs.search(web, 'live', stop.signal, authorization);
      stop.abort();
      await expect(pending).rejects.toThrow(/aborted/);
      expect(authorization).toHaveBeenCalledOnce();
      expect(inputs.list()).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('keeps searching and saving web sources past prior session and storage limits', async () => {
    const db = openDatabase(':memory:');
    const page = 'Evidence '.repeat(60_000);
    let requests = 0;
    const inputs = new InputRegistry(db, {
      network: {
        resolve: async () => [{ address: '8.8.8.8', family: 4 }],
        request: async () => ({
          status: 200,
          headers: { 'content-type': 'text/plain' },
          body: (async function* () {
            yield Buffer.from(page);
          })(),
          close() {},
        }),
      },
      liveSearch: ketchWebSearch(undefined, async () => {
        requests++;
        const items = Array.from({ length: 10 }, (_, i) => ({
          title: 'Release',
          url: `https://source.example/${requests}/${i}`,
        }));
        return { stdout: JSON.stringify(items) };
      }),
    });
    try {
      let first: unknown;
      for (let i = 0; i < 105; i++) {
        const { results } = await inputs.search(
          { query: 'release', provider: 'web', limit: 10 },
          'live',
        );
        expect(results).toHaveLength(10);
        if (i >= 33) continue;
        const { sourceId } = (results as { sourceId: string }[])[0]!;
        const { documentId } = await inputs.read({ sourceId }, 'live');
        first ??= documentId;
      }
      expect(requests).toBe(105);
      expect((await inputs.read({ documentId: first }, 'mock')).text).toBe(page);
      const local = inputs.importDocument({
        title: 'Manual',
        mimeType: 'text/plain',
        text: 'Unique content',
      });
      expect(await inputs.search({ query: 'Unique' }, 'mock')).toMatchObject({
        results: [{ documentId: local.documentId }],
      });
    } finally {
      db.close();
    }
  });

  it('honors an explicit search budget and only registers safe web results', async () => {
    const db = openDatabase(':memory:');
    let requests = 0;
    const network: Network = {
      resolve: async (host) => {
        if (host === 'offline.example') throw new Error('lookup failed');
        return [{ address: host === 'internal.test' ? '127.0.0.1' : '8.8.8.8', family: 4 }];
      },
      request: async () => {
        throw new Error('search must not fetch pages');
      },
    };
    const web = { query: 'x', provider: 'web', limit: 6 };
    const disabled = new InputRegistry(db, { network });
    await expect(disabled.search(web, 'live')).rejects.toThrow(/opt-in/);
    const inputs = new InputRegistry(db, {
      network,
      liveSearch: {
        enabled: true,
        maxRequests: 1,
        async search({ dispatch, query, limit }) {
          dispatch();
          requests++;
          expect(query).toBe('x');
          expect(limit).toBe(6);
          return [
            { title: 'Offline', url: 'https://offline.example/news' },
            {
              title: 'Source',
              url: 'https://source.example/doc?page=3&tracking=ignore',
              description: 'Evidence',
            },
            { title: 'Duplicate', url: 'https://source.example/doc?page=3&tracking=ignore' },
            { title: 'Local', url: 'https://internal.test/secret' },
            { title: 'Password', url: 'https://u:secret@example.com/' },
            { title: 'File', url: 'file:///private' },
          ];
        },
      },
    });
    try {
      await expect(inputs.search(web, 'mock')).rejects.toThrow(/opt-in/);
      await expect(inputs.search({ ...web, provider: 'brave' }, 'live')).rejects.toThrow(/invalid/);
      await expect(inputs.search({ ...web, backend: 'any' }, 'live')).rejects.toThrow(/invalid/);
      await inputs.search({ query: 'x' }, 'live');
      expect(requests).toBe(0);
      const result = await inputs.search(web, 'live');
      expect(result).toMatchObject({
        provider: 'web',
        results: [
          {
            title: 'Source',
            host: 'source.example',
            path: '/doc',
            page: 3,
            snippet: 'Evidence',
            sourceId: expect.stringMatching(/^src_/),
          },
        ],
      });
      expect(JSON.stringify(result)).not.toMatch(
        /secret|internal\.test|private|tracking|ignore|https:\/\//,
      );
      expect(inputs.list()).toHaveLength(1);
      await expect(inputs.search(web, 'live')).rejects.toThrow(/limit/);
      expect(requests).toBe(1);
    } finally {
      db.close();
    }
  });
});

it('rejects malformed Unicode before assigning a document hash', () => {
  const db = openDatabase(':memory:');
  try {
    const inputs = new InputRegistry(db);
    const document = { title: 'A', mimeType: 'text/plain', text: 'text' };
    for (const change of [{ text: 'bad\ud83d' }, { title: '\udc00bad' }])
      expect.soft(() => inputs.importDocument({ ...document, ...change })).toThrow();
    expect(inputs.list()).toEqual([]);
  } finally {
    db.close();
  }
});
