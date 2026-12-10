export const stdioProgram = `const results = {
  initialize: { capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } },
  'tools/list': { tools: [{ name: 'echo', inputSchema: { type: 'object', properties: {} } }] },
  'tools/call': { content: [{ type: 'text', text: 'fixture result' }] },
};
require('node:readline').createInterface({input: process.stdin}).on('line', line => {
  const {method, id, params} = JSON.parse(line);
  if (id === undefined) return;
  const result = results[method];
  if (method === 'initialize') result.protocolVersion = params.protocolVersion;
  process.stdout.write(JSON.stringify({jsonrpc: '2.0', id, result}) + '\\n');
});`;
