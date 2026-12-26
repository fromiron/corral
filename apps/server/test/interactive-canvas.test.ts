import { CANVAS_MAX_BYTES } from '@corral/contracts';
import { expect, it } from 'vitest';
import { registerCanvas } from '../src/interactive-canvas/service.ts';

it('serves one immutable credential-free iframe document under a dedicated policy', async () => {
  const studio = 'http://127.0.0.1:4011';
  const canvas = await registerCanvas(studio, {
    html: '<p>Hello</p>',
    theme: { '--background': '#123456' },
  });
  try {
    expect(canvas.descriptor).toMatchObject({
      kind: 'interactive_canvas',
      provenance: 'generated_preview',
      inertFallback: true,
    });
    const url = canvas.url;
    expect(new URL(url).hostname).toBe('127.0.0.3');
    const get = (headers = {}) =>
      fetch(url, { headers: { 'sec-fetch-dest': 'iframe', ...headers } });
    const response = await get();
    expect(response.status).toBe(200);
    expect(response.headers.get('content-security-policy')).toBe(
      "sandbox allow-scripts; default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors " +
        studio +
        ';',
    );
    expect(response.headers.get('x-dns-prefetch-control')).toBe('off');
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(response.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('referrer-policy')).toBe('no-referrer');
    expect(await response.text()).toContain('--background:#123456');
    for (const headers of [
      { cookie: 'x=y' },
      { authorization: 'x' },
      { 'sec-fetch-dest': 'document' },
    ])
      expect((await get(headers)).status).toBe(403);
  } finally {
    await canvas.close();
  }
});

it('accepts a mixed Unicode document at the byte limit and rejects one extra byte', async () => {
  const studio = 'http://127.0.0.1:4000';
  const html = `${'🌱'.repeat(CANVAS_MAX_BYTES / 4 - 1)}글!`;
  const canvas = await registerCanvas(studio, { html });
  try {
    expect(canvas.descriptor.bytes).toBe(CANVAS_MAX_BYTES);
    await expect(registerCanvas(studio, { html: `${html}x` })).rejects.toThrow(
      'Canvas exceeds byte limit',
    );
  } finally {
    await canvas.close();
  }
});

it('refuses oversized byte inputs and non-color theme values', async () => {
  await expect(
    registerCanvas('http://127.0.0.1:4000', { html: 'x'.repeat(CANVAS_MAX_BYTES + 1) }),
  ).rejects.toThrow('Canvas exceeds byte limit');
  for (const body of [
    { html: '글'.repeat(100000) },
    { html: 'ok', theme: { '--background': 'url(test)' } },
  ])
    await expect(registerCanvas('http://127.0.0.1:4000', body)).rejects.toThrow();
});
