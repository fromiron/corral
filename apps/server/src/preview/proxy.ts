import {
  Agent,
  request as httpRequest,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { connect, type Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { ServiceOwnerUnconfirmed, ToolRefusal } from '@corral/core';

export type ConnectionAttestation = (
  operationId: string,
  port: number,
  peerPort: number,
) => Promise<boolean>;

/** No request bytes reach a listener before the kernel ties this connection to its owner. */
export async function ownedConnection(
  operationId: string,
  port: number,
  attest: ConnectionAttestation,
  deadline?: AbortSignal,
): Promise<Socket> {
  const timeout = AbortSignal.timeout(5000);
  const pending = deadline ? AbortSignal.any([deadline, timeout]) : timeout;
  const socket = connect({ host: '127.0.0.1', port });
  socket.setTimeout(5000, () => socket.destroy(new Error('preview connection timed out')));
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('error', reject);
  });
  try {
    // TCP connect may finish before accept() exposes the server socket in its process FDs.
    while (socket.localPort && !socket.destroyed) {
      pending.throwIfAborted();
      if (await attest(operationId, port, socket.localPort)) {
        pending.throwIfAborted();
        if (socket.destroyed) break;
        socket.setTimeout(0);
        return socket;
      }
      await delay(50, undefined, { signal: pending });
    }
    throw new ServiceOwnerUnconfirmed('Service does not own this connection');
  } catch (error) {
    socket.destroy();
    if (pending.aborted)
      throw new ServiceOwnerUnconfirmed('Socket ownership could not be confirmed');
    throw error;
  }
}

function headers(request: IncomingMessage, origin: string, port: number) {
  const url = new URL(request.url ?? '/', origin);
  const service = 'http://127.0.0.1:' + port;
  const result: IncomingHttpHeaders = { ...request.headers, host: `127.0.0.1:${port}` };
  for (const key of Object.keys(result))
    if (
      key.startsWith('x-forwarded-') ||
      ['forwarded', 'proxy-authorization', 'proxy-connection', 'x-corral-preview'].includes(key)
    )
      delete result[key];
  const denied = () =>
    new ToolRefusal('CAPABILITY_DENIED', 'The request does not belong to this preview');
  if (
    url.origin !== origin ||
    url.username ||
    url.password ||
    !request.url?.startsWith('/') ||
    request.url.startsWith('//')
  )
    throw denied();
  if (result.origin !== undefined) {
    if (result.origin !== origin) throw denied();
    result.origin = service;
  }
  if (result.referer !== undefined) {
    const ref = new URL(result.referer);
    if (ref.origin !== origin || ref.username || ref.password) throw denied();
    result.referer = service + ref.pathname + ref.search;
  }
  return result;
}

function cookiesForHost(cookies: string[], origin: string) {
  const hosts = new Set(['127.0.0.1', 'localhost', new URL(origin).hostname]);
  return cookies.flatMap((cookie) => {
    const [first, ...attrs] = cookie.split(';');
    const safe = [first];
    for (const attr of attrs) {
      const domain = /^\s*domain\s*=\s*\.?([^;\s]+)\s*$/i.exec(attr);
      if (domain) {
        if (!domain[1] || !hosts.has(domain[1].toLowerCase()) || first?.startsWith('__Host-'))
          return [];
      } else if (/^\s*domain\s*=/i.test(attr)) return [];
      else safe.push(attr);
    }
    return [safe.join(';')];
  });
}

function redirect(location: string, request: string, origin: string, port: number) {
  try {
    const service = 'http://127.0.0.1:' + port;
    const target = new URL(location, new URL(request, service));
    if (
      target.username ||
      target.password ||
      ![service, origin, 'http://localhost:' + port].includes(target.origin)
    )
      return;
    return origin + target.pathname + target.search + target.hash;
  } catch {
    return;
  }
}

/** A fresh Agent consumes exactly the already-attested socket; no pool can reconnect it. */
function socketAgent(socket: Socket) {
  const agent = new Agent({ keepAlive: false });
  agent.createConnection = () => socket;
  return agent;
}

export async function proxyHttp(input: {
  beforeWrite?: () => void;
  operationId: string;
  port: number;
  origin: string;
  request: IncomingMessage;
  response: ServerResponse;
  attest: ConnectionAttestation;
}) {
  const forwarded = headers(input.request, input.origin, input.port);
  const socket = await ownedConnection(input.operationId, input.port, input.attest);
  try {
    input.beforeWrite?.();
  } catch (error) {
    socket.destroy();
    throw error;
  }
  const agent = socketAgent(socket);
  const upstream = httpRequest({
    hostname: '127.0.0.1',
    port: input.port,
    path: input.request.url,
    method: input.request.method,
    headers: forwarded,
    agent,
  });
  input.response.once('close', () => {
    upstream.destroy();
    agent.destroy();
  });
  upstream.once('error', () => {
    if (!input.response.headersSent) input.response.writeHead(502);
    input.response.end('Owned preview service unavailable');
  });
  upstream.once('response', (response) => {
    const output = { ...response.headers };
    if (output['set-cookie'])
      output['set-cookie'] = cookiesForHost(output['set-cookie'], input.origin);
    output['referrer-policy'] =
      output['referrer-policy'] === 'no-referrer' ? 'no-referrer' : 'same-origin';
    delete output['content-security-policy'];
    delete output['x-frame-options'];
    if (output.location) {
      const target = redirect(output.location, input.request.url ?? '/', input.origin, input.port);
      if (!target) {
        response.destroy();
        input.response.writeHead(403).end('Preview redirects cannot leave their owned service');
        return;
      }
      output.location = target;
    }
    input.response.writeHead(response.statusCode ?? 502, output);
    response.pipe(input.response);
  });
  input.request.pipe(upstream);
}

export async function proxyWebSocket(input: {
  origin: string;
  operationId: string;
  port: number;
  request: IncomingMessage;
  client: Duplex;
  head: Buffer;
  attest: ConnectionAttestation;
}) {
  const forwarded = headers(input.request, input.origin, input.port);
  const socket = await ownedConnection(input.operationId, input.port, input.attest);
  const agent = socketAgent(socket);
  const upstream = httpRequest({
    hostname: '127.0.0.1',
    port: input.port,
    path: input.request.url,
    method: 'GET',
    headers: forwarded,
    agent,
  });
  input.client.once('close', () => {
    upstream.destroy();
    socket.destroy();
    agent.destroy();
  });
  upstream.once('error', () => input.client.destroy());
  upstream.once('response', (response) => {
    response.destroy();
    input.client.destroy();
  });
  upstream.once('upgrade', (response, upgraded, head) => {
    if (response.headers['set-cookie'])
      response.headers['set-cookie'] = cookiesForHost(response.headers['set-cookie'], input.origin);
    const responseHeaders = Object.entries(response.headers).flatMap(([name, value]) =>
      value === undefined
        ? []
        : (Array.isArray(value) ? value : [value]).map((item) => `${name}: ${item}`),
    );
    input.client.write(
      `HTTP/1.1 101 Switching Protocols\r\n${responseHeaders.join('\r\n')}\r\n\r\n`,
    );
    if (head.length) input.client.write(head);
    if (input.head.length) upgraded.write(input.head);
    upgraded.on('error', () => input.client.destroy());
    input.client.on('error', () => upgraded.destroy());
    upgraded.pipe(input.client);
    input.client.pipe(upgraded);
  });
  upstream.end();
}
