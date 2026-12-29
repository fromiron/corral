import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { type CatalogConnect, discoverAcpCatalog, probeAcpAgent } from '../src/index.ts';
import { AcpTimeout } from '../src/transport.ts';

type Message = Record<string, unknown>;
const thinking = (current: string, values: string[]) => ({
  id: 'thinking',
  name: 'Thinking',
  category: 'thought_level',
  type: 'select',
  currentValue: current,
  options: values.map((value) => ({ value, name: value.toUpperCase() })),
});
const state = <Extra extends object>(model: string, extra: Extra[]) => [
  {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: model,
    options: [
      { value: 'gemini-pro', name: 'Gemini Pro' },
      { group: 'flash', name: 'Flash', options: [{ value: 'gemini-flash', name: 'Gemini Flash' }] },
      { value: 'claude-sonnet', name: 'Claude Sonnet' },
    ],
  },
  ...extra,
];

function fakeAgent(
  behave: (method: string, params: Message, late: (msg: Message) => void) => Message | Error,
  {
    quiet = true,
    teardown = 'normal' as const,
  }: { quiet?: boolean; teardown?: 'normal' | 'unconfirmed' | 'rejects' } = {},
) {
  const calls: { method: string; params: Message }[] = [];
  let closed = 0;
  const connect: CatalogConnect = (_agent, onNotification) => {
    let held: Message[] = [];
    return {
      cwd: '/work',
      async request(method, params) {
        calls.push({ method, params: params as Message });
        const reply = behave(method, params as Message, (msg) => held.push(msg));
        if (reply instanceof Error) throw reply;
        return reply;
      },
      async barrier() {
        const due = held;
        held = [];
        for (const msg of due) onNotification(msg);
        return quiet;
      },
      async close() {
        closed++;
        if (teardown === 'rejects') throw new Error('kill EPERM');
        return teardown;
      },
    };
  };
  return { calls, connect, closedCount: () => closed };
}
const agent = {
  id: 'agy',
  command: process.execPath,
  args: ['acp'],
  protocolPreference: 'v1' as const,
};
const init = { protocolVersion: 1, agentInfo: { name: 'agy', version: '1.4.2' } };
const update = (configOptions: object[]) => ({
  method: 'session/update',
  params: {
    sessionId: 'probe-session',
    update: { sessionUpdate: 'config_option_update', configOptions },
  },
});

it('reads each model options after its own barrier, restores the first model and keeps a refused model as a warning', async () => {
  const fake = fakeAgent((method, params, late) => {
    if (method === 'initialize') return init;
    if (method === 'session/new')
      return {
        sessionId: 'probe-session',
        configOptions: state('gemini-pro', [thinking('low', ['low', 'high'])]),
      };
    if (method !== 'session/set_config_option') return new Error(`unexpected ${method}`);
    if (params.value === 'gemini-flash') {
      late(update(state('gemini-flash', [thinking('medium', ['minimal', 'medium'])])));
      return { configOptions: state('gemini-flash', []) };
    }
    if (params.value === 'claude-sonnet')
      return Object.assign(new Error('ACP request refused'), { code: -32602 });
    return { configOptions: state(String(params.value), [thinking('low', ['low', 'high'])]) };
  });
  const result = await discoverAcpCatalog(agent, { connect: fake.connect });
  expect(result).toEqual({
    status: 'reported',
    imageInput: false,
    protocolVersion: 1,
    agentVersion: '1.4.2',
    modelConfigId: 'model',
    defaultModelId: 'gemini-pro',
    models: [
      {
        modelId: 'gemini-pro',
        name: 'Gemini Pro',
        options: [
          {
            id: 'thinking',
            name: 'Thinking',
            category: 'thought_level',
            currentValue: 'low',
            choices: [
              { value: 'low', name: 'LOW' },
              { value: 'high', name: 'HIGH' },
            ],
          },
        ],
      },
      {
        modelId: 'gemini-flash',
        name: 'Gemini Flash',
        options: [
          expect.objectContaining({
            id: 'thinking',
            currentValue: 'medium',
            choices: [
              { value: 'minimal', name: 'MINIMAL' },
              { value: 'medium', name: 'MEDIUM' },
            ],
          }),
        ],
      },
      { modelId: 'claude-sonnet', name: 'Claude Sonnet', options: null },
    ],
    options: [],
    warnings: [{ code: 'option_probe_failed', modelId: 'claude-sonnet' }],
  });
  expect(fake.calls.map((call) => [call.method, call.params.value ?? null])).toEqual([
    ['initialize', null],
    ['session/new', null],
    ['session/set_config_option', 'gemini-flash'],
    ['session/set_config_option', 'claude-sonnet'],
    ['session/set_config_option', 'gemini-pro'],
  ]);
  expect(fake.calls[1]?.params).toEqual({ cwd: '/work', mcpServers: [] });
  expect(fake.closedCount()).toBe(1);
});

it('reports a restore reversed during the settle window', async () => {
  const fake = fakeAgent((method, params, late) => {
    if (method === 'initialize') return init;
    if (method === 'session/new')
      return { sessionId: 'probe-session', configOptions: state('gemini-pro', []) };
    if (params.value === 'gemini-pro') late(update(state('gemini-flash', [])));
    return { configOptions: state(String(params.value), []) };
  });
  expect(await discoverAcpCatalog(agent, { connect: fake.connect })).toMatchObject({
    status: 'reported',
    warnings: [{ code: 'restore_failed', modelId: 'gemini-pro' }],
  });
});

it('does not fall back after an abnormal negotiation exit', async () => {
  const worker = `import { createInterface } from 'node:readline';
    for await (const line of createInterface({input:process.stdin})) {
      const m=JSON.parse(line);
      if (m.params.protocolVersion===2) process.exitCode=9;
      const result=m.method==='initialize'?{protocolVersion:1,agentCapabilities:{}}:{sessionId:'probe'};
      console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result}));
    }`;
  const result = await discoverAcpCatalog({
    ...agent,
    args: ['--input-type=module', '-e', worker],
    protocolPreference: 'auto',
  });
  expect(result.status).toBe('failed');
});

it('records an unconfirmed switch and a failed restore instead of trusting the reply', async () => {
  const fake = fakeAgent((method, params) => {
    if (method === 'initialize') return init;
    if (method === 'session/new')
      return { sessionId: 'probe-session', configOptions: state('gemini-pro', []) };
    if (params.value === 'gemini-pro')
      return Object.assign(new Error('ACP request refused'), { code: -32602 });
    return { configOptions: state('gemini-pro', []) };
  });
  const result = await discoverAcpCatalog(agent, { connect: fake.connect });
  expect(result).toMatchObject({
    status: 'reported',
    warnings: [
      { code: 'option_probe_failed', modelId: 'gemini-flash' },
      { code: 'option_probe_failed', modelId: 'claude-sonnet' },
      { code: 'restore_failed', modelId: 'gemini-pro' },
    ],
  });
});

it('reports an agent without a model option as unsupported and keeps its own options', async () => {
  const fake = fakeAgent((method) =>
    method === 'initialize'
      ? init
      : method === 'session/new'
        ? { sessionId: 'probe-session', configOptions: [thinking('high', ['low', 'high'])] }
        : new Error(`unexpected ${method}`),
  );
  expect(await discoverAcpCatalog(agent, { connect: fake.connect })).toMatchObject({
    status: 'unsupported',
    models: [],
    defaultModelId: null,
    options: [{ id: 'thinking', currentValue: 'high' }],
    warnings: [],
  });
  expect(fake.calls.map((call) => call.method)).toEqual(['initialize', 'session/new']);
});

it.each([
  [Object.assign(new Error('refused'), { code: -32000 }), 'auth_required'],
  [Object.assign(new Error('refused'), { code: -32603 }), 'session_refused'],
  [new Error('ACP connection failed'), 'connection_lost'],
  [new AcpTimeout('ACP session/new timed out'), 'handshake_failed'],
])('ends a refused session as %s without authenticating or prompting', async (error, reason) => {
  const fake = fakeAgent((method) => (method === 'initialize' ? init : error));
  expect(await discoverAcpCatalog(agent, { connect: fake.connect })).toEqual({
    status: 'failed',
    reason,
    agentVersion: '1.4.2',
    warnings: [],
  });
  expect(fake.calls.map((call) => call.method)).toEqual(['initialize', 'session/new']);
  expect(fake.closedCount()).toBe(1);
});

it.each([
  [new Error('ACP connection failed'), 'connection_lost'],
  [Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }), 'connection_lost'],
  [new AcpTimeout('ACP session/set_config_option timed out'), 'handshake_failed'],
] as const)(
  'stops on %s mid-probe, restores the first model and keeps no partial list',
  async (error, reason) => {
    const fake = fakeAgent((method, params) => {
      if (method === 'initialize') return init;
      if (method === 'session/new')
        return { sessionId: 'probe-session', configOptions: state('gemini-pro', []) };
      if (params.value === 'gemini-flash') return error;
      return { configOptions: state(String(params.value), []) };
    });
    expect(await discoverAcpCatalog(agent, { connect: fake.connect })).toEqual({
      status: 'failed',
      reason,
      agentVersion: '1.4.2',
      warnings: [],
    });
    expect(fake.calls.map((call) => call.params.value ?? null)).toEqual([
      null,
      null,
      'gemini-flash',
      'gemini-pro',
    ]);
  },
);

it('reports a failed restore when the transport is gone after it dropped', async () => {
  let gone = false;
  const fake = fakeAgent((method, params) => {
    if (method === 'initialize') return init;
    if (method === 'session/new')
      return { sessionId: 'probe-session', configOptions: state('gemini-pro', []) };
    if (gone || params.value === 'gemini-flash') {
      gone = true;
      return new Error('ACP connection unavailable');
    }
    return { configOptions: state(String(params.value), []) };
  });
  expect(await discoverAcpCatalog(agent, { connect: fake.connect })).toEqual({
    status: 'failed',
    reason: 'connection_lost',
    agentVersion: '1.4.2',
    warnings: [{ code: 'restore_failed', modelId: 'gemini-pro' }],
  });
});

it.each([
  [new Error('ACP connection failed'), 'connection_lost'],
  [new AcpTimeout('ACP session/set_config_option timed out'), 'handshake_failed'],
] as const)(
  'ends as %s when restoring the first model fails that way, keeping the restore warning',
  async (error, reason) => {
    const fake = fakeAgent((method, params) => {
      if (method === 'initialize') return init;
      if (method === 'session/new')
        return { sessionId: 'probe-session', configOptions: state('gemini-pro', []) };
      if (params.value === 'gemini-pro') return error;
      return { configOptions: state(String(params.value), []) };
    });
    expect(await discoverAcpCatalog(agent, { connect: fake.connect })).toEqual({
      status: 'failed',
      reason,
      agentVersion: '1.4.2',
      warnings: [{ code: 'restore_failed', modelId: 'gemini-pro' }],
    });
  },
);

it('ends an unreadable initialize reply on an open pipe as a failed handshake', async () => {
  const worker = `
    import { createInterface } from 'node:readline';
    for await (const _ of createInterface({ input: process.stdin })) process.stdout.write('{not json\\n');`;
  expect(
    await discoverAcpCatalog({
      id: 'garbled',
      command: process.execPath,
      args: ['--input-type=module', '-e', worker],
    }),
  ).toEqual({ status: 'failed', reason: 'handshake_failed', agentVersion: null, warnings: [] });
});

it.each([
  ['initialize', 'after-init', []],
  ['single-session', 'after-session', []],
  ['restore', 'after-restore', [{ code: 'restore_failed', modelId: 'alpha' }]],
] as const)(
  'ends as handshake_failed when malformed JSON follows a valid %s reply in one write',
  async (stage, id, warnings) => {
    const worker = `
      import { createInterface } from 'node:readline';
      const stage = ${JSON.stringify(stage)};
      const frame = (msg) => JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\\n';
      const single = [{ id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'alpha', options: [{ value: 'alpha', name: 'Alpha' }] }];
      const pair = (m) => [{ id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: m, options: [{ value: 'alpha', name: 'Alpha' }, { value: 'beta', name: 'Beta' }] }];
      for await (const line of createInterface({ input: process.stdin })) {
        const msg = JSON.parse(line);
        if (msg.method === 'initialize') {
          const ok = frame({ id: msg.id, result: { protocolVersion: 1, agentInfo: { name: 'x', version: '1.4.2' }, agentCapabilities: {} } });
          process.stdout.write(stage === 'initialize' ? ok + '{bad\\n' : ok);
        } else if (msg.method === 'session/new') {
          const ok = frame({ id: msg.id, result: { sessionId: 's1', configOptions: stage === 'single-session' ? single : pair('alpha') } });
          process.stdout.write(stage === 'single-session' ? ok + '{bad\\n' : ok);
        } else if (msg.method === 'session/set_config_option') {
          const ok = frame({ id: msg.id, result: { configOptions: pair(msg.params.value) } });
          process.stdout.write(stage === 'restore' && msg.params.value === 'alpha' ? ok + '{bad\\n' : ok);
        }
      }`;
    expect(
      await discoverAcpCatalog({
        id,
        command: process.execPath,
        args: ['--input-type=module', '-e', worker],
      }),
    ).toEqual({
      status: 'failed',
      reason: 'handshake_failed',
      agentVersion: '1.4.2',
      warnings,
    });
  },
);

it.each([
  ['single-session', 'after-session-eof'],
  ['restore', 'after-restore-eof'],
] as const)(
  'ends as handshake_failed when trailing incomplete JSON follows a valid %s reply without a newline',
  async (stage, id) => {
    const worker = `
      import { createInterface } from 'node:readline';
      const stage = ${JSON.stringify(stage)};
      const frame = (msg) => JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\\n';
      const single = [{ id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'alpha', options: [{ value: 'alpha', name: 'Alpha' }] }];
      const pair = (m) => [{ id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: m, options: [{ value: 'alpha', name: 'Alpha' }, { value: 'beta', name: 'Beta' }] }];
      for await (const line of createInterface({ input: process.stdin })) {
        const msg = JSON.parse(line);
        if (msg.method === 'initialize') {
          process.stdout.write(frame({ id: msg.id, result: { protocolVersion: 1, agentInfo: { name: 'x', version: '1.4.2' }, agentCapabilities: {} } }));
        } else if (msg.method === 'session/new') {
          const ok = frame({ id: msg.id, result: { sessionId: 's1', configOptions: stage === 'single-session' ? single : pair('alpha') } });
          process.stdout.write(stage === 'single-session' ? ok + '{bad' : ok);
        } else if (msg.method === 'session/set_config_option') {
          const ok = frame({ id: msg.id, result: { configOptions: pair(msg.params.value) } });
          process.stdout.write(stage === 'restore' && msg.params.value === 'alpha' ? ok + '{bad' : ok);
        }
      }`;
    expect(
      await discoverAcpCatalog({
        id,
        command: process.execPath,
        args: ['--input-type=module', '-e', worker],
      }),
    ).toEqual({
      status: 'failed',
      reason: 'handshake_failed',
      agentVersion: '1.4.2',
      warnings: [],
    });
  },
);

it.each([
  [new Error('ACP connection failed'), 'connection_lost'],
  [Object.assign(new Error('ACP request refused'), { code: -32603 }), 'handshake_failed'],
  [new AcpTimeout('ACP initialize timed out'), 'handshake_failed'],
] as const)('ends an initialize that fails with %s as %s', async (error, reason) => {
  const fake = fakeAgent(() => error);
  expect(await discoverAcpCatalog(agent, { connect: fake.connect })).toEqual({
    status: 'failed',
    reason,
    agentVersion: null,
    warnings: [],
  });
  expect(fake.calls.map((call) => call.method)).toEqual(['initialize']);
});

it.each(['unconfirmed', 'rejects'] as const)(
  'keeps the shutdown warning on a failed discovery when teardown %s',
  async (teardown) => {
    const fake = fakeAgent(
      (method) =>
        method === 'initialize' ? init : Object.assign(new Error('refused'), { code: -32000 }),
      { teardown },
    );
    expect(await discoverAcpCatalog(agent, { connect: fake.connect })).toEqual({
      status: 'failed',
      reason: 'auth_required',
      agentVersion: '1.4.2',
      warnings: [{ code: 'teardown_unconfirmed', modelId: null }],
    });
  },
);

it('restores the first model after switching to the only listed model', async () => {
  const pair = (model: string) => [
    {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      currentValue: model,
      options: [{ value: 'gemini-flash', name: 'Gemini Flash' }],
    },
  ];
  const fake = fakeAgent((method, params) => {
    if (method === 'initialize') return init;
    if (method === 'session/new')
      return { sessionId: 'probe-session', configOptions: pair('gemini-pro') };
    if (params.value === 'gemini-flash')
      return Object.assign(new Error('ACP request refused'), { code: -32602 });
    return { configOptions: pair(String(params.value)) };
  });
  expect(await discoverAcpCatalog(agent, { connect: fake.connect })).toMatchObject({
    status: 'reported',
    warnings: [{ code: 'option_probe_failed', modelId: 'gemini-flash' }],
  });
  expect(fake.calls.map((call) => call.params.value ?? null)).toEqual([
    null,
    null,
    'gemini-flash',
    'gemini-pro',
  ]);
});

it('reads a 65-model catalog instead of calling it unsupported', async () => {
  const many = Array.from({ length: 65 }, (_, index) => ({
    value: `m${index}`,
    name: `M${index}`,
  }));
  const catalog = (model: string) => [
    {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      currentValue: model,
      options: many,
    },
  ];
  const fake = fakeAgent((method, params) =>
    method === 'initialize'
      ? init
      : method === 'session/new'
        ? { sessionId: 'probe-session', configOptions: catalog('m0') }
        : { configOptions: catalog(String(params.value)) },
  );
  const result = await discoverAcpCatalog(agent, { connect: fake.connect });
  expect(result).toMatchObject({ status: 'reported', defaultModelId: 'm0', warnings: [] });
  expect(result.status === 'reported' && result.models.length).toBe(65);
});

it('marks options as incomplete when updates do not settle before the barrier gives up', async () => {
  const fake = fakeAgent(
    (method, params) =>
      method === 'initialize'
        ? init
        : method === 'session/new'
          ? { sessionId: 'probe-session', configOptions: state('gemini-pro', []) }
          : { configOptions: state(String(params.value), []) },
    { quiet: false },
  );
  expect(await discoverAcpCatalog(agent, { connect: fake.connect })).toMatchObject({
    status: 'reported',
    warnings: [
      { code: 'options_incomplete', modelId: 'gemini-pro' },
      { code: 'options_incomplete', modelId: 'gemini-flash' },
      { code: 'options_incomplete', modelId: 'claude-sonnet' },
    ],
  });
});

it('discovers over the stdio transport, reads an update sent with the session reply and waits for one sent 40 ms after a switch', async () => {
  const worker = readFileSync(new URL('./catalog-worker.mjs', import.meta.url), 'utf8');
  const result = await discoverAcpCatalog({
    id: 'stdio',
    command: process.execPath,
    args: ['--input-type=module', '-e', worker],
  });
  expect(result).toMatchObject({
    status: 'reported',
    agentVersion: '2.0.0',
    defaultModelId: 'alpha',
    models: [
      { modelId: 'alpha', options: [{ id: 'effort', currentValue: 'high' }] },
      { modelId: 'beta', options: [{ id: 'effort', currentValue: 'max' }] },
    ],
    warnings: [],
  });
});

it('discovers and checks in the host environment with the per-agent overrides', async () => {
  const worker = readFileSync(new URL('./catalog-worker.mjs', import.meta.url), 'utf8');
  const agent = {
    id: 'stdio',
    command: process.execPath,
    args: ['--input-type=module', '-e', worker],
  };
  const environment = [{ name: 'ACP_FIXTURE_VERSION', value: '2.0.1' }];
  expect(await discoverAcpCatalog(agent, { environment })).toMatchObject({
    status: 'reported',
    agentVersion: '2.0.1',
  });
  expect(
    await discoverAcpCatalog(agent, {
      environment: [{ name: 'ACP_FIXTURE_VERSION', value: null }],
      baseEnv: { ...process.env, ACP_FIXTURE_VERSION: '2.0.2' },
    }),
  ).toMatchObject({ status: 'reported', agentVersion: '2.0.0' });
  expect(await probeAcpAgent(agent, environment)).toMatchObject({
    status: 'ready',
    detectedVersion: '2.0.1',
  });
});

it('keeps the check to initialize alone while it reads advertised sign-in methods', async () => {
  const worker = `
    import { createInterface } from 'node:readline';
    for await (const line of createInterface({ input: process.stdin })) {
      const msg = JSON.parse(line);
      if (msg.method !== 'initialize') process.exit(9);
      console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {
        protocolVersion: 1, agentInfo: { version: '3.1.0' }, agentCapabilities: {},
        authMethods: [{ id: 'google', name: 'Google' }],
      } }));
    }`;
  expect(
    await probeAcpAgent({
      id: 'check',
      command: process.execPath,
      args: ['--input-type=module', '-e', worker],
    }),
  ).toEqual({
    status: 'ready',
    imageInput: false,
    access: 'read_only',
    detectedVersion: '3.1.0',
    detectedProtocolVersion: 1,
    authMethods: 'advertised',
  });
});

it('discovers ACP v2 configuration with typed values and closes the throwaway session', async () => {
  const v2State = (model: string) =>
    state(model, []).map(({ id, ...option }) => ({ ...option, configId: id }));
  const fake = fakeAgent((method, params) => {
    if (method === 'initialize')
      return {
        protocolVersion: 2,
        capabilities: { session: {} },
        info: { name: 'fixture', version: '3.0.0' },
      };
    if (method === 'session/new')
      return { sessionId: 'probe-session', configOptions: v2State('gemini-pro') };
    if (method === 'session/set_config_option')
      return { configOptions: v2State(String(params.value)) };
    if (method === 'session/close') return {};
    return new Error('unexpected method');
  });
  expect(
    await discoverAcpCatalog({ ...agent, protocolPreference: 'v2' }, { connect: fake.connect }),
  ).toMatchObject({
    status: 'reported',
    protocolVersion: 2,
    agentVersion: '3.0.0',
    defaultModelId: 'gemini-pro',
  });
  expect(fake.calls[0]?.params).toMatchObject({ protocolVersion: 2, capabilities: {} });
  expect(fake.calls.slice(2)).toEqual([
    {
      method: 'session/set_config_option',
      params: { sessionId: 'probe-session', configId: 'model', type: 'id', value: 'gemini-flash' },
    },
    {
      method: 'session/set_config_option',
      params: { sessionId: 'probe-session', configId: 'model', type: 'id', value: 'claude-sonnet' },
    },
    {
      method: 'session/set_config_option',
      params: { sessionId: 'probe-session', configId: 'model', type: 'id', value: 'gemini-pro' },
    },
    { method: 'session/close', params: { sessionId: 'probe-session' } },
  ]);
  expect(fake.closedCount()).toBe(1);
});

it.each([
  ['valid', 'ready'],
  ['malformed', 'handshake_failed'],
  ['abnormal', 'handshake_failed'],
] as const)(
  'distinguishes %s initialization from a confirmed forced shutdown',
  async (variant, status) => {
    const worker = String.raw`
    import { createInterface } from 'node:readline';
    const variant = ${JSON.stringify(variant)};
    if (variant !== 'abnormal') setInterval(() => {}, 1000);
    for await (const line of createInterface({ input: process.stdin })) {
      const msg = JSON.parse(line);
      if (msg.method !== 'initialize' || msg.params.protocolVersion !== 2) process.exit(9);
      const out = JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {
        protocolVersion: 2, info: { name: 'fixture', version: '1.0.0' }, capabilities: {},
      } }) + '\n';
      process.stdout.write(variant === 'malformed' ? out + '{bad\n' : out);
    }
    if (variant === 'abnormal') process.exitCode = 9;
  `;
    const result = await probeAcpAgent({
      id: 'check',
      command: process.execPath,
      args: ['--input-type=module', '-e', worker],
      protocolPreference: 'v2',
    });
    expect(result.status).toBe(status);
    if (variant === 'valid')
      expect(result).toMatchObject({ detectedProtocolVersion: 2, detectedVersion: '1.0.0' });
  },
);
