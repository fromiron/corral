import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { CanvasRegistration, InteractiveCanvas } from '@corral/contracts';

export async function registerCanvas(studio: string, input: unknown) {
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(studio) || new URL(studio).origin !== studio)
    throw new Error('Invalid Studio origin');
  const { html, theme } = CanvasRegistration.parse(input);
  const id = randomUUID();
  const descriptor = InteractiveCanvas.parse({
    id,
    bytes: Buffer.byteLength(html),
    kind: 'interactive_canvas',
    provenance: 'generated_preview',
    inertFallback: true,
  });
  const css = Object.entries(theme ?? {})
    .map(([key, value]) => `${key}:${value}`)
    .join(';');
  const document = `<!doctype html><meta charset="utf-8"><style>:root{${css}}</style>${html}`;
  const path = `/document/${id}`;
  const headers = {
    'content-type': 'text/html; charset=utf-8',
    'content-security-policy': `sandbox allow-scripts; default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors ${studio};`,
    'x-dns-prefetch-control': 'off',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'cache-control': 'no-store',
    'cross-origin-resource-policy': 'cross-origin',
  };
  let host = '';
  const server = createServer((req, res) => {
    if (
      req.headers.host !== host ||
      req.url !== path ||
      req.method !== 'GET' ||
      req.headers.cookie !== undefined ||
      req.headers.authorization !== undefined ||
      req.headers['sec-fetch-dest'] !== 'iframe'
    ) {
      res.writeHead(403).end();
      return;
    }
    res.writeHead(200, headers).end(document);
  });
  server.listen(0, '127.0.0.3');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Canvas unavailable');
  host = `127.0.0.3:${address.port}`;
  return {
    descriptor,
    url: `http://${host}${path}`,
    async close() {
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}
