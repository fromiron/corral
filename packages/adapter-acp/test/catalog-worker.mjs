import { createInterface } from 'node:readline';

const frame = (msg) => `${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`;
const send = (msg) => process.stdout.write(frame(msg));
const effort = (current, values) => ({
  id: 'effort',
  name: 'Effort',
  category: 'thought_level',
  type: 'select',
  currentValue: current,
  options: values.map((value) => ({ value, name: value })),
});
const options = (model, extra) => [
  {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: model,
    options: [
      { value: 'alpha', name: 'Alpha' },
      { value: 'beta', name: 'Beta' },
    ],
  },
  ...extra,
];
for await (const line of createInterface({ input: process.stdin })) {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize')
    send({
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: 'fixture', version: process.env.ACP_FIXTURE_VERSION ?? '2.0.0' },
        agentCapabilities: {},
      },
    });
  else if (msg.method === 'session/new') {
    if (msg.params.cwd !== process.cwd() || process.env.HOME === '/tmp/home') process.exit(6);
    process.stdout.write(
      frame({
        id: msg.id,
        result: {
          sessionId: 's1',
          configOptions: options('alpha', [effort('low', ['low', 'high'])]),
        },
      }) +
        frame({
          method: 'session/update',
          params: {
            sessionId: 's1',
            update: {
              sessionUpdate: 'config_option_update',
              configOptions: options('alpha', [effort('high', ['low', 'high'])]),
            },
          },
        }),
    );
  } else if (msg.method === 'session/set_config_option') {
    send({ id: msg.id, result: { configOptions: options(msg.params.value, []) } });
    const extra =
      msg.params.value === 'beta' ? [effort('max', ['max'])] : [effort('low', ['low', 'high'])];
    setTimeout(
      () =>
        send({
          method: 'session/update',
          params: {
            sessionId: 's1',
            update: {
              sessionUpdate: 'config_option_update',
              configOptions: options(msg.params.value, extra),
            },
          },
        }),
      40,
    );
  } else process.exit(7);
}
