import { accessSync, constants, existsSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const send = (value) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...value })}\n`);
const update = (update) => send({ method: 'session/update', params: { sessionId: 's', update } });
let pending;
const applied = [];
const current = { model: 'auto', thinking: 'low' };
let shifted = false;
const listed = () => [
  {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: current.model,
    options: [],
  },
  {
    id: 'thinking',
    name: 'Thinking',
    category: 'thought_level',
    type: 'select',
    currentValue: current.thinking,
    options: [],
  },
  ...(shifted
    ? [
        {
          id: 'active_model',
          name: 'Active model',
          category: 'model',
          type: 'select',
          currentValue: 'other',
          options: [],
        },
      ]
    : []),
];
for await (const line of createInterface({ input: process.stdin })) {
  const { method, params, id } = JSON.parse(line);
  if (method === 'initialize') send({ id, result: { protocolVersion: 1, agentCapabilities: {} } });
  if (method === 'session/new')
    send({
      id,
      result: {
        sessionId: 's',
        modes: {
          currentModeId: 'read-only',
          availableModes: [{ id: 'read-only', name: 'Read only' }],
        },
        configOptions: listed(),
      },
    });
  if (method === 'session/set_mode') send({ id, result: {} });
  if (method === 'session/set_config_option') {
    applied.push(`${params.configId}=${params.value}`);
    if (params.value !== 'unconfirmed') current[params.configId] = params.value;
    if (params.value === 'drift') current.model = 'other';
    if (params.value === 'shift') shifted = true;
    send({ id, result: { configOptions: listed() } });
  }
  if (method === 'session/prompt') {
    if (params.prompt[0].text === 'settings') {
      update({
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: applied.join(',') },
      });
      send({ id, result: { stopReason: 'end_turn', usage: {} } });
      continue;
    }
    if (params.prompt[0].text === 'wait') {
      pending = id;
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ready' } });
      continue;
    }
    if (params.prompt[0].text.startsWith('{')) {
      const request = JSON.parse(params.prompt[0].text);
      const target = request.inputs.find((i) => i.artifactVersionId);
      update({
        sessionUpdate: 'agent_message_chunk',
        content: {
          type: 'text',
          text: JSON.stringify({
            verdict: 'pass',
            criteriaVersionId: request.criteriaVersionId,
            targetArtifactVersionId: target.artifactVersionId,
            evidenceRefs: [],
            issues: [],
          }),
        },
      });
      send({
        id,
        result: {
          stopReason: 'end_turn',
          usage: { inputTokens: 11, outputTokens: 3, totalTokens: 14 },
        },
      });
      continue;
    }
    if (existsSync(params.prompt[0].text)) process.exit(3);
    try {
      accessSync('target.txt', constants.W_OK);
      process.exit(4);
    } catch {}
    update({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: readFileSync('target.txt', 'utf8') },
    });
    send({ id, result: { stopReason: 'end_turn', usage: { inputTokens: 7 } } });
  }
  if (method === 'session/cancel')
    send({ id: pending, result: { stopReason: 'cancelled', usage: { inputTokens: 2 } } });
}
