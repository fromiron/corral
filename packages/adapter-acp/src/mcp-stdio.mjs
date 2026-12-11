import { request } from 'node:http';
import { createInterface } from 'node:readline';

const url = new URL(process.env.CORRAL_ACP_MCP_URL ?? '');
const token = process.env.CORRAL_ACP_MCP_TOKEN;
if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.pathname !== '/mcp' || !token)
  throw new Error('Corral ACP MCP bridge is unavailable');

function forward(line, id) {
  return new Promise((resolve) => {
    const failed = () => {
      if (id !== undefined)
        process.stdout.write(
          `${JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: 'Corral ACP MCP bridge request failed' } })}\n`,
        );
      resolve();
    };
    const outgoing = request(
      url,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      },
      (response) => {
        if (response.statusCode !== 200 || id === undefined) {
          response.resume();
          if (id === undefined) resolve();
          else failed();
          return;
        }
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (part) => {
          body += part;
        });
        response.once('end', () => {
          process.stdout.write(`${body}\n`);
          resolve();
        });
        response.once('error', failed);
      },
    );
    outgoing.once('error', failed);
    outgoing.end(line);
  });
}

const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
const pending = new Set();
for await (const line of input) {
  if (!line.trim()) continue;
  const frame = JSON.parse(line);
  if (pending.size >= 16) await Promise.race(pending);
  const call = forward(line, frame.id).finally(() => pending.delete(call));
  pending.add(call);
}
await Promise.all(pending);
