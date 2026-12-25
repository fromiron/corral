import { agentConfig } from '@corral/testkit';
import { describe, expect, it } from 'vitest';
import { defaultEditingMode, withEditingMode } from '../src/editing-mode.ts';

// desktop-contract.md, Hashline: an unset editing mode follows the model family; a chosen one wins.
describe('editing mode by model family, for an agent that chose By model', () => {
  const model = (provider: string, modelId: string) => ({ provider, modelId });
  it('gives Hashline by default and the replace grammar to the families that handle Hashline poorly', () => {
    for (const [provider, id] of [
      ['anthropic', 'claude-opus-5-5'],
      ['openai', 'gpt-6.2'],
      ['zai', 'glm-5.3'],
      ['google', 'gemini-3-pro'],
    ] as const)
      expect(defaultEditingMode(model(provider, id)), id).toBe('hashline');
    for (const [provider, id] of [
      ['deepseek', 'deepseek-v4'],
      ['moonshot', 'kimi-k3'],
      ['minimax', 'MiniMax-M3'],
      ['xiaomi', 'mimo-v2'],
      ['stepfun', 'step-4'],
      ['openai', 'gpt-6.2-codex-spark'],
      ['zai', 'glm-5.3-flash'],
      ['alibaba', 'qwen3.8-max'],
    ] as const)
      expect(defaultEditingMode(model(provider, id)), id).toBe('pi');
    // No model named (simulation): Corral's earlier default.
    expect(defaultEditingMode({ provider: null, modelId: null })).toBe('pi');
  });

  it('resolves only an agent that chose By model, and leaves an unset or chosen mode alone (counterexample)', () => {
    const byModel = agentConfig({ editingMode: 'model' });
    expect(withEditingMode(byModel, model('anthropic', 'claude-opus-5-5'))).toMatchObject({
      editingMode: 'hashline',
    });
    expect(withEditingMode(byModel, model('deepseek', 'deepseek-v4'))).toMatchObject({
      editingMode: 'pi',
    });
    for (const agent of [
      agentConfig({ allowedWorkTools: ['read_file', 'write_file'] }),
      agentConfig({ editingMode: 'pi' }),
      agentConfig({ editingMode: 'hashline' }),
    ])
      expect(withEditingMode(agent, model('anthropic', 'claude-opus-5-5'))).toBe(agent);
  });
});

// The mode reaches the execution's start input, which both the adapter's tool list and the
// Coordinator's tool admission read.
describe('editing mode at the execution start', () => {
  it('resolves By model from the execution model, and keeps an unset or chosen mode', async () => {
    const { Coordinator } = await import('../src/coordinator.ts');
    const { FakeClock, runRequest, SequentialIdFactory } = await import('@corral/testkit');
    const started: (string | undefined)[] = [];
    const run = async (provider: string, modelId: string, chosen?: 'pi' | 'hashline' | 'model') => {
      const definition = runRequest();
      definition.main = {
        ...definition.main,
        allowedWorkTools: [...definition.main.allowedWorkTools, 'read_file', 'write_file'],
        ...(chosen ? { editingMode: chosen } : {}),
      };
      const coordinator = new Coordinator({
        clock: new FakeClock(),
        ids: new SequentialIdFactory(),
        models: {
          resolve: (profile: string) => ({
            ok: true,
            snapshot: { profile, provider, modelId, auth: 'mock' },
          }),
        },
        agents: {
          start: async (input) => {
            started.push(input.agent.editingMode);
            return {
              cancel: async () => {},
              waitForSettlement: async () => ({ outcome: 'failed' as const, error: 'test' }),
            };
          },
        },
      });
      coordinator.startRun({ ...definition, commandId: `cmd_${started.length}_${modelId}` });
      for (let i = 0; i < 20; i++) await Promise.resolve();
    };
    await run('anthropic', 'claude-opus-5-5', 'model');
    await run('deepseek', 'deepseek-v4', 'model');
    await run('deepseek', 'deepseek-v4', 'hashline');
    await run('anthropic', 'claude-opus-5-5');
    // The start input never carries By model; an unset mode stays unset (Pi).
    expect(started).toEqual(['hashline', 'pi', 'hashline', undefined]);
  });
});

// llm-runtime.md: a call whose arguments the record withholds keeps its intent out too.
describe('tool intent in the record', () => {
  it('records an ordinary call’s intent, tidied and cut, and none for a withheld call', async () => {
    const { recordedIntent } = await import('../src/coordinator.ts');
    const call = (intent?: string) => ({
      name: 'write_file',
      args: {},
      ...(intent ? { intent } : {}),
    });
    expect(recordedIntent(call('  Save   the note '), false)).toBe('Save the note');
    expect(recordedIntent(call('x'.repeat(300)), false)).toHaveLength(200);
    expect(recordedIntent(call('   '), false)).toBeUndefined();
    expect(recordedIntent(call(), false)).toBeUndefined();
    expect(recordedIntent(call('Private planning words'), true)).toBeUndefined();
  });
});
