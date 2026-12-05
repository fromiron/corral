import { existsSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const mode = process.argv[1];
const send = (msg) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`);
let prompt,
  queue,
  current,
  next = 500;
const advance = () => {
  current = queue.shift();
  if (!current) {
    if (mode === 'wait') return;
    return send({ id: prompt, result: { stopReason: 'end_turn', usage: { inputTokens: 3 } } });
  }
  send({
    id: current.repeat ? next : ++next,
    method: 'fs/write_text_file',
    params: { sessionId: current.sessionId ?? 's', path: current.path, content: 'new text' },
  });
  if (mode === 'crash') process.exit(7);
};
for await (const line of createInterface({ input: process.stdin })) {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    if (mode === 'garbage') {
      process.stdout.write('no protocol\n');
      continue;
    }
    const claim = { method: 'fs/write_text_file', directFilesystem: mode === 'direct' };
    send({
      id: msg.id,
      result: {
        protocolVersion: mode === 'v2' ? 2 : 1,
        agentInfo: { name: 'mock', version: '1.0' },
        agentCapabilities: mode === 'readonly' ? {} : { _meta: { 'corral/brokeredWrite': claim } },
      },
    });
    if (mode === 'invalid-tail') process.stdout.write('not JSON');
  } else if (mode.startsWith('probe')) process.exit(9);
  else if (msg.method === 'session/new') {
    if (existsSync(`${msg.params.cwd}/private-marker`)) process.exit(8);
    try {
      writeFileSync('direct-write', 'forbidden');
      process.exit(4);
    } catch (error) {
      if (error.code !== 'EROFS' && error.code !== 'EACCES') throw error;
    }
    send({ id: msg.id, result: { sessionId: 's' } });
  } else if (msg.method === 'session/prompt') {
    prompt = msg.id;
    queue = JSON.parse(msg.params.prompt[0].text);
    advance();
  } else if (msg.method === 'session/cancel') {
    send({ id: prompt, result: { stopReason: 'cancelled', usage: { outputTokens: 2 } } });
    if (mode === 'wait') setInterval(() => {}, 60000);
  } else if (msg.id === next) {
    if (Boolean(msg.error) === current.allow) process.exit(6);
    if (mode === 'exit-after-write') process.exit(7);
    advance();
  } else process.exit(5);
}
