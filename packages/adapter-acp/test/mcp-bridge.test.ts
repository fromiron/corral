import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { expect, it, vi } from 'vitest';
import { type AcpMcpScope, openAcpMcpBridge } from '../src/mcp-bridge.ts';

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((fulfill) => {
    resolve = fulfill;
  });
  return { promise, resolve };
}

it('lists scoped tools during setup but executes them only for the active attempt', async () => {
  let controller = new AbortController();
  const output = { content: [{ type: 'text', text: 'allowed' }] };
  const call = vi.fn(async (_args: Record<string, unknown>, _signal: AbortSignal) => output);
  let active = false;
  const scope = (): AcpMcpScope => ({
    active,
    signal: controller.signal,
    tools: [{ name: 'report_claims', inputSchema: { type: 'object' }, call }],
  });
  const bridge = await openAcpMcpBridge(scope);
  try {
    const env = Object.fromEntries(bridge.stdio.env.map(({ name, value }) => [name, value]));
    const url = env.CORRAL_ACP_MCP_URL;
    if (!url) throw new Error('MCP descriptor does not expose a relay URL');
    const send = async (method: string, params?: unknown, token = env.CORRAL_ACP_MCP_TOKEN) => {
      const response = await fetch(url, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      return [response.status, await response.json()] as const;
    };
    expect((await send('tools/list', undefined, 'unrelated'))[0]).toBe(401);
    expect((await send('tools/list'))[1]).toMatchObject({
      result: { tools: [{ name: 'report_claims', inputSchema: { type: 'object' } }] },
    });
    const args = { name: 'report_claims', arguments: { claims: [] } };
    expect((await send('tools/call', args))[1]).toHaveProperty('error');
    active = true;
    expect((await send('tools/call', { name: 'run_command', arguments: {} }))[1]).toHaveProperty(
      'error',
    );
    expect((await send('tools/call', args))[1]).toMatchObject({
      result: output,
    });
    expect(call).toHaveBeenCalledOnce();
    const began = deferred<AbortSignal>();
    const finish = deferred<typeof output>();
    call.mockImplementationOnce(async (_args, signal) => {
      began.resolve(signal);
      return finish.promise;
    });
    const late = send('tools/call', args);
    const oldSignal = await began.promise;
    controller.abort();
    controller = new AbortController();
    finish.resolve(output);
    expect(oldSignal.aborted).toBe(true);
    expect((await late)[1]).toHaveProperty('error');
    controller.abort();
    expect((await send('tools/call', args))[1]).toHaveProperty('error');
    expect(call).toHaveBeenCalledTimes(2);
  } finally {
    await bridge.close();
  }
});

it('carries MCP negotiation through the standard ACP stdio descriptor', async () => {
  const bridge = await openAcpMcpBridge(() => undefined);
  try {
    const child = spawn(bridge.stdio.command, [...bridge.stdio.args], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: Object.fromEntries(bridge.stdio.env.map(({ name, value }) => [name, value])),
    });
    const close = once(child, 'close');
    const chunks: string[] = [];
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => chunks.push(chunk));
    const requests = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    ];
    child.stdin.end(`${requests.map((message) => JSON.stringify(message)).join('\n')}\n`);
    expect((await close)[0]).toBe(0);
    const frames = chunks
      .join('')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(frames.sort((a, b) => a.id - b.id)).toMatchObject([
      { id: 1, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} } } },
      { id: 2, result: { tools: [] } },
    ]);
  } finally {
    await bridge.close();
  }
});
