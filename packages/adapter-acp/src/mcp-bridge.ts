import { randomBytes, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';

export interface AcpMcpTool {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  call(args: Record<string, unknown>, signal: AbortSignal): Promise<Record<string, unknown>>;
}

export interface AcpMcpScope {
  readonly active: boolean;
  readonly signal: AbortSignal;
  readonly tools: readonly AcpMcpTool[];
}

export interface AcpStdioMcpServer {
  name: string;
  command: string;
  args: string[];
  env: { name: string; value: string }[];
}

export interface AcpMcpBridge {
  readonly stdio: AcpStdioMcpServer;
  close(): Promise<void>;
}

export const CORRAL_MCP_SERVER = 'corral';

type RequestId = string | number;
const MAX_FRAME_BYTES = 1024 * 1024;
const MCP_VERSIONS = new Set(['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25']);

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function requestId(value: unknown): RequestId | undefined {
  return typeof value === 'string' || typeof value === 'number' ? value : undefined;
}

function send(response: ServerResponse, status: number, value: Record<string, unknown>) {
  if (response.destroyed) return;
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(value));
}

function rpcError(id: RequestId | undefined, code: number, message: string) {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
}

async function readRequest(request: IncomingMessage): Promise<Record<string, unknown> | undefined> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const segment of request.iterator({ destroyOnReturn: false })) {
    const chunk = Buffer.isBuffer(segment) ? segment : Buffer.from(segment);
    size += chunk.length;
    if (size > MAX_FRAME_BYTES) {
      request.resume();
      return undefined;
    }
    chunks.push(chunk);
  }
  try {
    return record(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  } catch {
    return undefined;
  }
}

export async function openAcpMcpBridge(
  readScope: () => AcpMcpScope | undefined,
): Promise<AcpMcpBridge> {
  const token = randomBytes(32).toString('base64url');
  const expected = Buffer.from(`Bearer ${token}`);
  const pending = new Map<RequestId, { scope: AcpMcpScope; cancel: AbortController }>();

  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    const supplied = Buffer.from(request.headers.authorization ?? '');
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      send(response, 401, { error: 'Unauthorized' });
      return;
    }
    if (request.url !== '/mcp' || request.method !== 'POST') {
      send(response, 405, { error: 'MCP requires POST' });
      return;
    }
    const frame = await readRequest(request);
    const id = requestId(frame?.id);
    if (frame?.jsonrpc !== '2.0' || typeof frame.method !== 'string') {
      send(response, 400, rpcError(id, -32600, 'Invalid MCP request'));
      return;
    }
    const scope = readScope();
    const params = record(frame.params);
    if (id === undefined) {
      if (frame.method === 'notifications/cancelled') {
        const cancelledId = requestId(params?.requestId);
        const cancelled = cancelledId === undefined ? undefined : pending.get(cancelledId);
        if (cancelled && cancelled.scope.signal === scope?.signal) cancelled.cancel.abort();
      }
      response.writeHead(202).end();
      return;
    }
    const result = (value: Record<string, unknown>) =>
      send(response, 200, { jsonrpc: '2.0', id, result: value });
    if (frame.method === 'initialize') {
      const requested = params?.protocolVersion;
      result({
        protocolVersion:
          typeof requested === 'string' && MCP_VERSIONS.has(requested) ? requested : '2025-11-25',
        serverInfo: { name: 'Corral ACP tools', version: '1' },
        capabilities: { tools: {} },
      });
      return;
    }
    if (frame.method === 'ping') {
      result({});
      return;
    }
    if (frame.method === 'tools/list') {
      result({
        tools:
          scope?.tools.map(({ name, description, inputSchema }) => ({
            name,
            description,
            inputSchema,
          })) ?? [],
      });
      return;
    }
    if (frame.method !== 'tools/call') {
      send(response, 200, rpcError(id, -32601, 'Method not found'));
      return;
    }
    const tool = scope?.tools.find(({ name }) => name === params?.name);
    const args = params?.arguments === undefined ? {} : record(params.arguments);
    if (!scope?.active || scope.signal.aborted || !tool || !args || pending.has(id)) {
      send(response, 200, rpcError(id, -32602, 'Tool is unavailable for this attempt'));
      return;
    }
    const cancel = new AbortController();
    const signal = AbortSignal.any([cancel.signal, scope.signal]);
    const cancelOnClose = () => cancel.abort();
    response.once('close', cancelOnClose);
    pending.set(id, { scope, cancel });
    try {
      const output = await tool.call(args, signal);
      const current = readScope();
      if (signal.aborted || current?.signal !== scope.signal || !current.active)
        throw new Error('Attempt ended');
      if (Buffer.byteLength(JSON.stringify(output)) > MAX_FRAME_BYTES)
        throw new Error('MCP result is too large');
      result(output);
    } catch {
      send(response, 200, rpcError(id, -32000, 'Corral MCP tool call failed'));
    } finally {
      response.off('close', cancelOnClose);
      pending.delete(id);
    }
  };

  const server = createServer({ requestTimeout: 15_000 }, (request, response) => {
    void handle(request, response).catch(() => {
      send(response, 500, rpcError(undefined, -32603, 'Corral MCP bridge request failed'));
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  return {
    stdio: {
      name: CORRAL_MCP_SERVER,
      command: process.execPath,
      args: [fileURLToPath(new URL('./mcp-stdio.mjs', import.meta.url))],
      env: [
        { name: 'CORRAL_ACP_MCP_URL', value: `http://127.0.0.1:${port}/mcp` },
        { name: 'CORRAL_ACP_MCP_TOKEN', value: token },
      ],
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const request of pending.values()) request.cancel.abort();
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
