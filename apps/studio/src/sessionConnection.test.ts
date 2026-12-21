// @vitest-environment jsdom

import { koMessages } from '@corral/react';
import { afterEach, expect, it, vi } from 'vitest';
import { SESSION_MISSING, ServerUnreachable, sessionFetch } from './sessionConnection.ts';

afterEach(() => vi.unstubAllGlobals());

it('reports expired authentication without retrying or consuming the response', async () => {
  const expired = vi.fn();
  window.addEventListener(SESSION_MISSING, expired);
  const fetcher = vi.fn(async () =>
    Response.json({ error: { code: 'SESSION_INVALID' } }, { status: 401 }),
  );
  vi.stubGlobal('fetch', fetcher);
  try {
    const response = await sessionFetch('/api/v1/projects');
    expect(expired).toHaveBeenCalledOnce();
    expect(fetcher).toHaveBeenCalledOnce();
    expect(await response.json()).toEqual({ error: { code: 'SESSION_INVALID' } });
  } finally {
    window.removeEventListener(SESSION_MISSING, expired);
  }
});

it('does not treat a denied operation as expired authentication', async () => {
  const expired = vi.fn();
  window.addEventListener(SESSION_MISSING, expired);
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(null, { status: 403 })),
  );
  try {
    expect((await sessionFetch('/api/v1/projects')).status).toBe(403);
    expect(expired).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener(SESSION_MISSING, expired);
  }
});

it('says a server it cannot reach in the chosen language, not the browser’s words', async () => {
  localStorage.setItem('corral:locale', 'ko');
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    }),
  );
  try {
    const failure = await sessionFetch('/api/v1/projects').catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ServerUnreachable);
    expect((failure as Error).message).toBe(koMessages.Studio.connectionFailed);
  } finally {
    localStorage.removeItem('corral:locale');
  }
});

it('lets an aborted request stay an abort', async () => {
  const abort = new DOMException('The operation was aborted.', 'AbortError');
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw abort;
    }),
  );
  expect(await sessionFetch('/api/v1/projects').catch((error: unknown) => error)).toBe(abort);
});

it('describes a receipt timeout without claiming the server is offline', async () => {
  localStorage.setItem('corral:locale', 'ko');
  vi.stubGlobal(
    'fetch',
    vi.fn().mockRejectedValue(new DOMException('Request timed out', 'TimeoutError')),
  );
  try {
    await expect(sessionFetch('/api/v1/runs')).rejects.toMatchObject({
      name: 'TimeoutError',
      message: '서버 응답을 기다리는 시간이 지났습니다.',
    });
  } finally {
    localStorage.removeItem('corral:locale');
  }
});
