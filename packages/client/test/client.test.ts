import type { RunEvent } from '@corral/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Gate } from '../../testkit/src/gate.ts';
import {
  Http,
  HttpSseTransport,
  hasSession,
  MeetingsApi,
  openSession,
  RestCorralRepository,
} from '../src/index.ts';

const event = (runSeq: number): RunEvent => ({
  schemaVersion: '0.1',
  eventId: `event_${runSeq}`,
  runId: 'run_test',
  runSeq,
  recordedAt: '2026-10-15T00:00:00.000Z',
  actor: { kind: 'runtime', id: 'runtime' },
  causedByEventIds: [],
  type: 'run.state_changed',
  payload: { from: 'running', to: 'succeeded', reasonCode: 'done' },
});
const sse = (...events: RunEvent[]) =>
  new Response(events.map((e) => `event: domain\ndata: ${JSON.stringify(e)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  });
const chunked = (...chunks: string[]) =>
  new Response(
    new ReadableStream({
      start(controller) {
        const encoder = new TextEncoder();
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    }),
  );
afterEach(() => vi.useRealTimers());

describe('HTTP boundaries and replay', () => {
  it('releases stalled run and delivery reads so the next refresh can recover', async () => {
    let stalled = true;
    const transport = new HttpSseTransport({
      baseUrl: '',
      receiptTimeoutMs: 20,
      fetch: async (url, init) => {
        if (!stalled) {
          return Response.json(
            String(url).endsWith('/runs')
              ? [{ runId: 'run_test' }]
              : { projection: { runId: 'run_test' } },
          );
        }
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.throwIfAborted();
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), {
            once: true,
          });
        });
      },
    });
    await Promise.all([
      expect(transport.listRuns()).rejects.toMatchObject({ name: 'TimeoutError' }),
      expect(transport.getSnapshot('run_test')).rejects.toMatchObject({ name: 'TimeoutError' }),
    ]);
    stalled = false;
    await expect(transport.listRuns()).resolves.toMatchObject([{ runId: 'run_test' }]);
    await expect(transport.getSnapshot('run_test')).resolves.toMatchObject({
      projection: { runId: 'run_test' },
    });
  }, 2000);

  it('bounds queue save, removal and cancellation even while the server is silent', async () => {
    const options = {
      baseUrl: '',
      receiptTimeoutMs: 20,
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).endsWith('/session')) return Response.json({ csrfToken: 'csrf' });
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.throwIfAborted();
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), {
            once: true,
          });
        });
      },
    };
    const repository = new RestCorralRepository(options);
    const transport = new HttpSseTransport(options);
    const saved = await repository.addSessionEntry('session', {
      intent: 'queue',
      state: 'queued',
      commandId: 'cmd_1',
      text: 'Review',
    });
    expect(saved).toMatchObject({ ok: false, error: 'storage_unavailable' });
    if (!saved.ok) expect(saved.message).not.toMatch(/Could not save|TimeoutError:/);
    await expect(
      repository.updateSessionEntry('session', 'entry_1', {
        state: 'dismissed',
        dismissal: { by: 'person', reason: 'removed' },
      }),
    ).resolves.toMatchObject({ ok: false, error: 'storage_unavailable' });
    await expect(
      transport.cancelStart({
        sessionId: 'session',
        commandId: 'cmd_1',
        cancelCommandId: 'cancel_1',
      }),
    ).rejects.toMatchObject({ name: 'TimeoutError' });
  }, 2000);
  it('uses the checked session for each new client only within the same connection', async () => {
    const exchanges: string[] = [];
    const transport =
      (name: string): typeof fetch =>
      async (url, init) => {
        const host = new URL(String(url)).host;
        if (String(url).endsWith('/session')) {
          exchanges.push(`${name}@${host}`);
          return Response.json({ ok: true, csrfToken: `${name}@${host}` });
        }
        return Response.json(new Headers(init?.headers).get('x-corral-csrf'));
      };
    const options = { baseUrl: 'http://localhost:3000', fetch: transport('a') };
    const send = (http: Http) => http.json('/runs/auto', { method: 'POST', body: '{}' });
    expect(await hasSession(options)).toBe(true);
    expect(await send(new Http(options))).toBe('a@localhost:3000');
    expect(await send(new Http(options))).toBe('a@localhost:3000');
    expect(exchanges).toEqual(['a@localhost:3000']);
    expect(await send(new Http({ ...options }))).toBe('a@localhost:3000');
    options.baseUrl = 'http://localhost:3001';
    expect(await send(new Http(options))).toBe('a@localhost:3001');
    options.baseUrl = 'http://localhost:3000';
    options.fetch = transport('b');
    expect(await send(new Http(options))).toBe('b@localhost:3000');
    expect(exchanges).toHaveLength(4);
  });
  it('drops old startup credentials on another bootstrap or failed check and never retries a rejected write', async () => {
    const writes: (string | null)[] = [];
    let valid = true;
    let current = 'initial';
    const options = {
      baseUrl: '',
      fetch: (async (url, init) => {
        if (String(url).endsWith('/session')) {
          if (init?.method === 'POST') {
            current = 'changed';
            return new Response(null, { status: 204 });
          }
          return valid
            ? Response.json({ ok: true, csrfToken: current })
            : new Response(null, { status: 401 });
        }
        writes.push(new Headers(init?.headers).get('x-corral-csrf'));
        return new Response(null, { status: 403 });
      }) satisfies typeof fetch,
    };
    expect(await hasSession(options)).toBe(true);
    await openSession(options, 'link');
    const send = () => new Http(options).request('/runs/auto', { method: 'POST', body: '{}' });
    expect((await send()).status).toBe(403);
    expect(await hasSession(options)).toBe(true);
    valid = false;
    expect(await hasSession(options)).toBe(false);
    await expect(send()).rejects.toMatchObject({ status: 401 });
    expect(writes).toEqual(['changed']);
  });
  it('ignores a late session check from before a new connection', async () => {
    const gate = new Gate();
    let reads = 0;
    const options = {
      baseUrl: '',
      fetch: (async (url, init) => {
        if (!String(url).endsWith('/session'))
          return Response.json(new Headers(init?.headers).get('x-corral-csrf'));
        const check = ++reads;
        if (check === 1) await gate.wait();
        return Response.json({ ok: true, csrfToken: String(check) });
      }) satisfies typeof fetch,
    };
    const previous = hasSession(options);
    expect(await hasSession(options)).toBe(true);
    gate.open();
    await previous;
    expect(await new Http(options).json('/runs/auto', { method: 'POST', body: '{}' })).toBe('2');
  });
  it.each(['/model-profiles', '/external-agents'])(
    'shares only overlapping reads of %s before a write',
    async (path) => {
      const gate = new Gate();
      let revision = 0;
      const options = {
        baseUrl: '',
        fetch: (async (url, init) => {
          if (String(url).endsWith('/session')) return Response.json({ csrfToken: 'test' });
          if (init?.method === 'PUT') return Response.json({ ok: true });
          const value = ++revision;
          await gate.wait();
          return Response.json({ value });
        }) satisfies typeof fetch,
      };
      const read = () => new Http(options).json(path);
      const first = read(),
        second = read();
      await new Http(options).json(path, { method: 'PUT', body: '{}' });
      const updated = read();
      gate.open();
      expect(await Promise.all([first, second, updated])).toEqual([
        { value: 1 },
        { value: 1 },
        { value: 2 },
      ]);
      expect(await read()).toEqual({ value: 3 });
    },
  );
  it('shares concurrent navigation GETs only for identical queries and headers, with independent bodies', async () => {
    const gate = new Gate();
    const fetch = vi.fn<typeof globalThis.fetch>(async () => {
      await gate.wait();
      return Response.json([{ title: 'Original' }]);
    });
    const options = { baseUrl: '', fetch };
    const repo = new RestCorralRepository(options);
    const other = new RestCorralRepository(options);
    const http = new Http(options);
    const reads = [
      repo.listSessions('p'),
      other.listSessions('p'),
      repo.listSessions('q'),
      http.json('/sessions?projectId=p', { headers: { 'accept-language': 'en' } }),
      http.json('/sessions?projectId=p', { headers: { 'Accept-Language': 'ko' } }),
      http.json('/sessions?projectId=p', { headers: { 'Accept-Language': 'en' } }),
    ];
    gate.open();
    const [first, second] = await Promise.all(reads);
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(first).toEqual(second);
    expect(first).not.toBe(second);
    await repo.listSessions('p');
    expect(fetch).toHaveBeenCalledTimes(5);
  });
  it('isolates pending navigation reads when clients replace the transport on the same options', async () => {
    const gate = new Gate();
    const transport = (session: string) =>
      vi.fn<typeof globalThis.fetch>(async () => {
        await gate.wait();
        return Response.json([{ title: session }]);
      });
    const first = transport('First session');
    const second = transport('Second session');
    const options = { baseUrl: '', fetch: first };
    const read = () => new RestCorralRepository(options).listSessions('p');
    const original = read();
    const sibling = read();
    options.fetch = second;
    const replacement = read();
    const replacementSibling = read();
    gate.open();
    expect(await Promise.all([original, sibling, replacement, replacementSibling])).toEqual([
      [{ title: 'First session' }],
      [{ title: 'First session' }],
      [{ title: 'Second session' }],
      [{ title: 'Second session' }],
    ]);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });
  it('delivers independent HTTP errors and retries with a fresh read after settlement', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      Response.json({ error: { code: 'TARGET_NOT_FOUND', message: 'Missing' } }, { status: 404 }),
    );
    const repo = new RestCorralRepository({ baseUrl: '', fetch });
    const [a, b] = await Promise.all([
      repo.listProjects().catch((e) => e),
      repo.listProjects().catch((e) => e),
    ]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(a).toMatchObject({ code: 'TARGET_NOT_FOUND' });
    expect(b).toMatchObject({ code: 'TARGET_NOT_FOUND' });
    expect(a).not.toBe(b);
    await expect(repo.listProjects()).rejects.toMatchObject({ code: 'TARGET_NOT_FOUND' });
    expect(fetch).toHaveBeenCalledTimes(2);
    fetch.mockRejectedValueOnce(new TypeError('Offline'));
    const errors = await Promise.all([
      repo.listProjects().catch((e) => e),
      repo.listProjects().catch((e) => e),
    ]);
    expect(errors[0]).toBeInstanceOf(TypeError);
    expect(errors[1]).toBeInstanceOf(TypeError);
    expect(errors[0]).not.toBe(errors[1]);
    expect(fetch).toHaveBeenCalledTimes(3);
  });
  it('cancels each navigation reader independently and aborts the transport when the last reader leaves', async () => {
    const gate = new Gate();
    const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
      init?.signal?.throwIfAborted();
      await Promise.race([
        gate.wait(),
        new Promise<void>((_, reject) =>
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), {
            once: true,
          }),
        ),
      ]);
      init?.signal?.throwIfAborted();
      return Response.json([]);
    });
    const http = new Http({ baseUrl: '', fetch });
    const read = (c: AbortController) => http.json('/projects', { signal: c.signal });
    const a = new AbortController(),
      b = new AbortController(),
      c = new AbortController();
    const first = read(a),
      second = read(b);
    a.abort();
    await expect(first).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
    b.abort();
    const third = read(c);
    await expect(second).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(2);
    gate.open();
    expect(await third).toEqual([]);
    const cancelled = read(a);
    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetch).toHaveBeenCalledTimes(2);
  }, 10000);
  it('keeps writes and streaming reads separate and rereads across a mutation', async () => {
    const gate = new Gate();
    const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
      if (String(url).endsWith('/session')) return Response.json({ csrfToken: 'test' });
      if (init?.method === 'POST') return Response.json({ ok: true });
      await gate.wait();
      return Response.json([]);
    });
    const http = new Http({ baseUrl: '', fetch });
    const paths = ['/sessions/s/previews/events', '/sessions/s/images/i'];
    const streams = paths.flatMap((path) =>
      [1, 2].map(() =>
        http.request(path, {
          headers: { accept: path.endsWith('events') ? 'text/event-stream' : 'image/png' },
        }),
      ),
    );
    const previous = http.json('/projects');
    await Promise.all([1, 2].map(() => http.json('/projects', { method: 'POST', body: '{}' })));
    const next = http.json('/projects');
    gate.open();
    await Promise.all([...streams, previous, next]);
    for (const path of paths)
      expect(fetch.mock.calls.filter(([url]) => String(url).endsWith(path))).toHaveLength(2);
    expect(
      fetch.mock.calls.filter(
        ([url, init]) => String(url).endsWith('/projects') && init?.method === 'POST',
      ),
    ).toHaveLength(2);
    expect(
      fetch.mock.calls.filter(
        ([url, init]) => String(url).endsWith('/projects') && init?.method !== 'POST',
      ),
    ).toHaveLength(2);
  });

  it('shares the immutable record between readers while keeping each run separate', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async (url) =>
      Response.json({
        requestId: 'one',
        round: String(url).endsWith('/first/record') ? 1 : 2,
      }),
    );
    const transport = new HttpSseTransport({ baseUrl: '', fetch });
    const [first, same, second] = await Promise.all(
      ['first', 'first', 'second'].map((id) => transport.getRunSnapshot(id)),
    );
    expect(first?.round).toBe(1);
    expect(same).toEqual(first);
    expect(second?.round).toBe(2);
    expect(await transport.getRunSnapshot('second')).toEqual(second);
    expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([
      '/api/v1/runs/first/record',
      '/api/v1/runs/second/record',
    ]);
  });

  it('does not cache a missing run or a failed run source read', async () => {
    const source = { requestId: 'one', round: 1 };
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockRejectedValueOnce(new Error('Disconnected'))
      .mockResolvedValueOnce(Response.json(source));
    const transport = new HttpSseTransport({ baseUrl: '', fetch });
    expect(await transport.getRunSnapshot('saved')).toBeNull();
    await expect(transport.getRunSnapshot('saved')).rejects.toThrow('Disconnected');
    expect(await transport.getRunSnapshot('saved')).toEqual(source);
    expect(await transport.getRunSnapshot('saved')).toEqual(source);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('acquires CSRF before mutation and excludes session bootstrap', async () => {
    const requests: { path: string; headers: Headers }[] = [];
    const fetcher: typeof fetch = async (input, init) => {
      const path = String(input);
      requests.push({ path, headers: new Headers(init?.headers) });
      if (path.endsWith('/session') && init?.method === 'POST')
        return new Response(null, { status: 204 });
      if (path.endsWith('/session')) return Response.json({ ok: true, csrfToken: 'csrf-test' });
      return Response.json({ status: 'accepted' });
    };
    await openSession({ baseUrl: 'http://localhost', fetch: fetcher }, 'one-time');
    expect(requests).toHaveLength(1);
    const transport = new HttpSseTransport({ baseUrl: 'http://localhost', fetch: fetcher });
    await transport.sendCommand({
      schemaVersion: '0.1',
      commandId: 'cancel_test',
      runId: 'run_test',
      type: 'cancel',
      payload: { scope: { kind: 'run' }, reason: 'test' },
    });
    expect(requests).toHaveLength(3);
    expect(requests[2]?.headers.get('x-corral-csrf')).toBe('csrf-test');
  });

  it('posts a secret response to its own path and never keeps it for command recovery', async () => {
    const requests: { path: string; method?: string; body?: string }[] = [];
    const fetcher: typeof fetch = async (input, init) => {
      const path = String(input);
      requests.push({
        path,
        ...(init?.method ? { method: init.method } : {}),
        ...(typeof init?.body === 'string' ? { body: init.body } : {}),
      });
      if (path.endsWith('/session')) return Response.json({ ok: true, csrfToken: 'csrf-test' });
      return Response.json({ status: 'applied' });
    };
    const pending = vi.fn();
    const transport = new HttpSseTransport(
      { baseUrl: 'http://localhost', fetch: fetcher },
      { commands: { pending, confirmed: vi.fn(), commands: () => [] } as never },
    );
    const submission = {
      commandId: 'cmd_secret',
      requestId: 'approval_secret',
      expectedRevision: 3,
      decision: 'provide' as const,
      values: { NPM_TOKEN: 'npm_s3cret' },
    };
    await transport.sendSecretResponse('run_test', submission);
    const sent = requests.at(-1);
    expect(sent?.path).toBe('http://localhost/api/v1/runs/run_test/secret-responses');
    expect(sent?.method).toBe('POST');
    expect(JSON.parse(sent?.body ?? '')).toEqual(submission);
    expect(pending).not.toHaveBeenCalled();
  });

  it('reconnects at committed cursor, discards duplicate events and retrieves lost events', async () => {
    vi.useFakeTimers();
    const cursors: string[] = [];
    const received: number[] = [];
    const errors: unknown[] = [];
    const fetcher: typeof fetch = async (_input, init) => {
      cursors.push(new Headers(init?.headers).get('last-event-id') ?? '');
      return cursors.length === 1 ? sse(event(1), event(3)) : sse(event(1), event(2), event(3));
    };
    const transport = new HttpSseTransport({ baseUrl: '', fetch: fetcher });
    const stop = transport.subscribe('run_test', 0, {
      onEvent: (e) => received.push(e.runSeq),
      onError: (e) => errors.push(e),
    });
    await vi.advanceTimersByTimeAsync(300);
    stop();
    expect(received).toEqual([1, 2, 3]);
    expect(cursors.slice(0, 2)).toEqual(['0', '1']);
    expect(errors).toEqual([]);
  });

  it('reads coalesced replay frames larger than the individual frame bound', async () => {
    vi.useFakeTimers();
    const received: number[] = [];
    const events = Array.from({ length: 4000 }, (_, index) => event(index + 1));
    const transport = new HttpSseTransport({ baseUrl: '', fetch: async () => sse(...events) });
    const stop = transport.subscribe('run_test', 0, { onEvent: (e) => received.push(e.runSeq) });
    await vi.advanceTimersByTimeAsync(0);
    stop();
    expect(received).toHaveLength(4000);
  });

  it('accepts CRLF split across network chunks', async () => {
    vi.useFakeTimers();
    const chunks = ['event: domain\r', `\ndata: ${JSON.stringify(event(1))}\r`, '\n\r', '\n'];
    const transport = new HttpSseTransport({
      baseUrl: '',
      fetch: async () => chunked(...chunks),
    });
    const received: number[] = [];
    const stop = transport.subscribe('run_test', 0, { onEvent: (e) => received.push(e.runSeq) });
    await vi.advanceTimersByTimeAsync(0);
    stop();
    expect(received).toEqual([1]);
  });

  it('replays an interrupted large domain frame from its unadvanced cursor', async () => {
    vi.useFakeTimers();
    const large = {
      ...event(1),
      type: 'run.state_changed',
      payload: { from: 'running', to: 'succeeded', reasonCode: 'x'.repeat(2_200_000) },
    } satisfies RunEvent;
    const whole = `event: domain\ndata: ${JSON.stringify(large)}\n\n`;
    const cursors: string[] = [];
    const transport = new HttpSseTransport({
      baseUrl: '',
      fetch: async (_input, init) => {
        cursors.push(new Headers(init?.headers).get('last-event-id') ?? '');
        return new Response(cursors.length === 1 ? whole.slice(0, -20) : whole);
      },
    });
    const received: RunEvent[] = [];
    const stop = transport.subscribe('run_test', 0, { onEvent: (e) => received.push(e) });
    await vi.advanceTimersByTimeAsync(300);
    stop();
    expect(cursors).toEqual(['0', '0']);
    expect(received).toEqual([large]);
  });

  it.each(['\n', '\r\n'])(
    'accepts a split %j delimiter after a large domain record',
    async (eol) => {
      vi.useFakeTimers();
      const large = {
        ...event(1),
        type: 'run.state_changed',
        payload: { from: 'running', to: 'succeeded', reasonCode: '가'.repeat(720_000) },
      } satisfies RunEvent;
      const transport = new HttpSseTransport({
        baseUrl: '',
        fetch: async () =>
          chunked(
            `id: 1${eol}event: domain${eol}data: ${JSON.stringify(large)}`,
            ...eol,
            ...eol,
            `id: 2${eol}event: domain${eol}data: ${JSON.stringify(event(2))}${eol}${eol}`,
          ),
      });
      const received: RunEvent[] = [];
      const errors: unknown[] = [];
      const stop = transport.subscribe('run_test', 0, {
        onEvent: (e) => received.push(e),
        onError: (e) => errors.push(e),
      });
      await vi.advanceTimersByTimeAsync(0);
      stop();
      expect(errors).toEqual([]);
      expect(received).toEqual([large, event(2)]);
    },
  );

  it('enforces the UTF-8 limit across chunks and only exempts one domain data line', async () => {
    vi.useFakeTimers();
    const payload = '가'.repeat(720_000);
    for (const chunks of [
      ['event: stream\ndata: "', payload.slice(0, 400_000), payload.slice(400_000), '"\n\n'],
      [
        `id: 1\nevent: domain\ndata: ${JSON.stringify(event(1))}`,
        ' '.repeat(2_100_000),
        '\n',
        'data: \n\n',
      ],
    ]) {
      const transport = new HttpSseTransport({
        baseUrl: '',
        fetch: async () => chunked(...chunks),
      });
      const errors: unknown[] = [];
      const received: unknown[] = [];
      const stop = transport.subscribe('run_test', 0, {
        onEvent: (e) => received.push(e),
        onFrame: (frame) => received.push(frame),
        onError: (e) => errors.push(e),
      });
      await vi.advanceTimersByTimeAsync(0);
      stop();
      expect(received).toEqual([]);
      expect(errors).toEqual([
        expect.objectContaining({ message: expect.stringContaining('size limit') }),
      ]);
    }
  });

  it.each([
    ['domain', '{"type":"invalid"}'],
    ['stream', '가'.repeat(800_000)],
    ['domain', 'not json'],
  ])('stops on an invalid %s frame without retrying', async (kind, data) => {
    vi.useFakeTimers();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => new Response(`event: ${kind}\ndata: ${data}\n\n`));
    const errors: unknown[] = [];
    const transport = new HttpSseTransport({ baseUrl: '', fetch: fetcher });
    const stop = transport.subscribe('run_test', 0, {
      onEvent() {
        throw new Error('invalid frame must not be delivered');
      },
      onError: (error) => errors.push(error),
    });
    await vi.advanceTimersByTimeAsync(20_000);
    stop();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(errors).toHaveLength(1);
  });

  it('retains the size bound for an unfinished comment or header', async () => {
    vi.useFakeTimers();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => new Response(':'.repeat(2 * 1024 * 1024 + 1)));
    const errors: unknown[] = [];
    const transport = new HttpSseTransport({ baseUrl: '', fetch: fetcher });
    const stop = transport.subscribe('run_test', 0, {
      onEvent() {},
      onError: (e) => errors.push(e),
    });
    await vi.advanceTimersByTimeAsync(20_000);
    stop();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(errors).toHaveLength(1);
  });

  it('cancellation stops retrying a disconnected stream', async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error('offline'));
    const transport = new HttpSseTransport({ baseUrl: '', fetch: fetcher });
    const stop = transport.subscribe('run_test', 0, { onEvent() {} });
    await vi.advanceTimersByTimeAsync(10);
    stop();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(10000);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe('a meeting command', () => {
  it('keeps a gateway failure distinct from a rejected meeting request', async () => {
    const meetings = new MeetingsApi({
      baseUrl: 'http://localhost',
      fetch: async (input) =>
        String(input).endsWith('/session')
          ? Response.json({ ok: true, csrfToken: 'csrf-test' })
          : new Response('Bad Gateway', { status: 502 }),
    });
    const request = { kind: 'message', commandId: 'message_1', mode: 'mock', text: 'Go' } as const;
    await expect(meetings.send('session 1', request)).resolves.toMatchObject({
      ok: false,
      error: 'storage_unavailable',
    });
  });

  it('posts the request it was given, and a refusal says why', async () => {
    const requests: { path: string; method: string; body: unknown }[] = [];
    let refuse = false;
    const fetcher: typeof fetch = async (input, init) => {
      const path = String(input);
      if (path.endsWith('/session')) return Response.json({ ok: true, csrfToken: 'csrf-test' });
      requests.push({
        path,
        method: init?.method ?? 'GET',
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      return refuse
        ? Response.json(
            { error: { code: 'RUN_ALREADY_ACTIVE', message: 'A reply is starting.' } },
            { status: 409 },
          )
        : Response.json({ ok: true, outcome: 'started', roundId: 'round_9' });
    };
    const meetings = new MeetingsApi({ baseUrl: 'http://localhost', fetch: fetcher });
    const request = { kind: 'message', commandId: 'message_1', mode: 'mock', text: 'Go' } as const;
    await expect(meetings.send('session 1', request)).resolves.toEqual({
      ok: true,
      outcome: 'started',
      roundId: 'round_9',
    });
    expect(requests.at(-1)).toEqual({
      path: 'http://localhost/api/v1/sessions/session%201/meeting/rounds',
      method: 'POST',
      body: request,
    });
    refuse = true;
    await expect(meetings.send('session 1', request)).resolves.toEqual({
      ok: false,
      error: 'busy',
      message: 'A reply is starting.',
    });
  });
});

it('parses explicit new goal text into the same read, clear and typed set intents for CLI and Studio', async () => {
  const api = await import('../src/index.ts');
  expect(api).toHaveProperty('parseGoalCommand', expect.any(Function));
  const { parseGoalCommand } = api as typeof api & {
    parseGoalCommand(
      text: string,
    ): { kind: 'show' | 'clear' } | { kind: 'set'; criteria: string[] } | null;
  };
  expect(parseGoalCommand(' /goal ')).toEqual({ kind: 'show' });
  expect(parseGoalCommand('/goal clear')).toEqual({ kind: 'clear' });
  expect(parseGoalCommand('/goal First criterion\n Second criterion ')).toEqual({
    kind: 'set',
    criteria: ['First criterion', 'Second criterion'],
  });
  expect(parseGoalCommand('/goals ordinary')).toBeNull();
  expect(parseGoalCommand('> /goal quoted')).toBeNull();
});

it('keeps automatic visual capture decisions project-scoped and retries session-scoped', async () => {
  const { WorkspacesApi } = await import('../src/index.ts');
  const project = { projectId: 'p:id', state: 'ask', revision: 0 };
  const approved = { ...project, state: 'approved', revision: 1 };
  const queued = { state: 'approved', revision: 1, status: 'queued', runId: 'run_1' };
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(project))
    .mockResolvedValueOnce(Response.json({ csrfToken: 'csrf' }))
    .mockResolvedValueOnce(Response.json(approved))
    .mockResolvedValueOnce(Response.json(queued, { status: 202 }));
  const client = new WorkspacesApi({ baseUrl: '', fetch: fetcher });
  const decision = {
    operationId: 'approve_1',
    action: 'approve' as const,
    expectedRevision: 0,
    expectedHash: 'a'.repeat(64),
    sessionId: 's:id',
    candidateId: 'option_1',
  };
  const retry = { operationId: 'retry_1', runId: 'run_1', route: '/account?tab=profile' };
  expect(await client.projectAutoCapture?.(project.projectId)).toEqual(project);
  expect(await client.decideProjectAutoCapture?.(project.projectId, decision)).toEqual(approved);
  expect(await client.retryProofAutoCapture?.(decision.sessionId, retry)).toEqual(queued);
  const url = '/api/v1/projects/p%3Aid/auto-capture';
  expect(fetcher.mock.calls[0]).toMatchObject([url, { method: 'GET' }]);
  expect(fetcher.mock.calls[2]).toMatchObject([
    url,
    { method: 'POST', body: JSON.stringify(decision) },
  ]);
  expect(fetcher.mock.calls[3]).toMatchObject([
    '/api/v1/sessions/s%3Aid/proof/auto-capture/retry',
    { method: 'POST', body: JSON.stringify(retry) },
  ]);
});

it('keeps direct snapshot listing and the exact launch intent on the session route', async () => {
  const { WorkspacesApi } = await import('../src/index.ts');
  const target = { bindingId: 'binding_a', identity: 'a'.repeat(64), checksRevision: 3 };
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ target, records: [] }))
    .mockResolvedValueOnce(Response.json({ csrfToken: 'csrf' }))
    .mockResolvedValueOnce(Response.json({ verificationId: 'verify_a' }, { status: 202 }));
  const client = new WorkspacesApi({ baseUrl: '', fetch: fetcher });
  expect(await client.snapshotVerifications('s/id')).toEqual({ target, records: [] });
  const url = '/api/v1/sessions/s%2Fid/snapshot-verifications';
  expect(fetcher.mock.calls[0]?.[0]).toBe(url);
  const body = {
    operationId: 'request',
    commandId: 'lint',
    expectedBindingId: target.bindingId,
    expectedIdentity: target.identity,
    expectedChecksRevision: target.checksRevision,
  };
  expect(await client.startSnapshotVerification('s/id', body)).toEqual({
    verificationId: 'verify_a',
  });
  expect(fetcher.mock.calls[2]).toMatchObject([
    url,
    { method: 'POST', body: JSON.stringify(body) },
  ]);
});

it('discovers project checks before a session and keeps the original revision on a rejected save', async () => {
  const { WorkspacesApi } = await import('../src/index.ts');
  const snapshot = {
    bindingId: 'binding_a',
    checksRevision: 3,
    packageManager: 'bun',
    candidates: [{ name: 'lint', argv: ['bun', 'run', 'lint'] }],
  };
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(snapshot))
    .mockResolvedValueOnce(Response.json({ csrfToken: 'csrf' }))
    .mockResolvedValueOnce(
      Response.json({ error: { code: 'REVISION_CONFLICT', message: 'stale' } }, { status: 409 }),
    );
  const client = new WorkspacesApi({ baseUrl: '', fetch: fetcher });
  expect(await client.checkCandidates('p/id')).toEqual(snapshot);
  expect(fetcher.mock.calls[0]?.[0]).toBe('/api/v1/projects/p%2Fid/workspace/check-candidates');
  const change = { verifyCommands: [], expectedBindingId: 'binding_a', expectedChecksRevision: 3 };
  await expect(client.configure('p/id', change)).rejects.toMatchObject({
    status: 409,
    code: 'REVISION_CONFLICT',
  });
  expect(fetcher).toHaveBeenCalledTimes(3);
  expect(fetcher.mock.calls[2]?.[1]).toMatchObject({
    method: 'PATCH',
    body: JSON.stringify(change),
  });
});
