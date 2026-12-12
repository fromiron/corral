import { expect, it } from 'vitest';
import { AcpUnsupportedVersion, negotiateAcpAgent } from '../src/transport.ts';

function client(respond: (version: unknown) => Record<string, unknown> | Error) {
  const calls: unknown[] = [];
  return {
    calls,
    connect() {
      calls.push('open');
      return {
        async request(method: string, params: Record<string, unknown>) {
          calls.push({ method, params });
          const response = respond(params.protocolVersion);
          if (response instanceof Error) throw response;
          return response;
        },
        async close() {
          calls.push('close');
          return 'normal';
        },
      };
    },
  };
}

it('reopens a v1 agent with v1 login and terminal capabilities after version negotiation', async () => {
  const agent = client(() => ({ protocolVersion: 1 }));
  const connection = await negotiateAcpAgent(agent.connect, {
    protocolPreference: 'auto',
    login: true,
    terminal: true,
  });

  expect(connection.version).toBe(1);
  expect(agent.calls).toEqual([
    'open',
    {
      method: 'initialize',
      params: expect.objectContaining({
        protocolVersion: 2,
        capabilities: { elicitation: { form: {}, url: {} } },
        info: expect.objectContaining({ name: 'corral' }),
      }),
    },
    'close',
    'open',
    {
      method: 'initialize',
      params: {
        protocolVersion: 1,
        clientCapabilities: { elicitation: { form: {}, url: {} }, terminal: true },
      },
    },
  ]);
});

it('keeps a strict v2 choice from silently starting an agent that supports only v1', async () => {
  const agent = client(() => ({ protocolVersion: 1 }));
  await expect(
    negotiateAcpAgent(agent.connect, { protocolPreference: 'v2' }),
  ).rejects.toBeInstanceOf(AcpUnsupportedVersion);
  expect(agent.calls.filter((call) => call === 'open')).toHaveLength(1);
});

it('retries a structured version refusal but preserves a non-version refusal', async () => {
  const unsupported = Object.assign(new Error('Unsupported protocol version'), {
    code: -32022,
    data: { requested: 2, supported: [1] },
  });
  const legacy = client((version) => (version === 2 ? unsupported : { protocolVersion: 1 }));
  await expect(
    negotiateAcpAgent(legacy.connect, { protocolPreference: 'auto' }),
  ).resolves.toMatchObject({
    version: 1,
  });

  const auth = Object.assign(new Error('Authentication required'), { code: -32000 });
  const locked = client(() => auth);
  await expect(negotiateAcpAgent(locked.connect, { protocolPreference: 'auto' })).rejects.toBe(
    auth,
  );
  expect(locked.calls.filter((call) => call === 'open')).toHaveLength(1);
});
