import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { mergeAgentEnvironment } from '../src/instance-environment.ts';

describe('mergeAgentEnvironment', () => {
  const host = { home: '/home/ada', platform: 'linux' } as const;

  it('hands the host environment on untouched when the agent has no overrides', () => {
    const baseEnv = { PATH: '/bin', HOME: '/home/ada' };
    expect(mergeAgentEnvironment(undefined, baseEnv, host)).toBe(baseEnv);
    expect(mergeAgentEnvironment([], baseEnv, host)).toBe(baseEnv);
  });

  it('expands configured provider homes set to ~/.account', () => {
    const baseEnv = {
      CODEX_HOME: '~/.inherited-codex',
      CLAUDE_CONFIG_DIR: '~/.inherited-claude',
      GROK_HOME: '~/.inherited-grok',
    };
    expect(
      mergeAgentEnvironment(
        [
          { name: 'CODEX_HOME', value: '~/.account' },
          { name: 'CLAUDE_CONFIG_DIR', value: '~/.account' },
          { name: 'GROK_HOME', value: '~/.account' },
          { name: 'CUSTOM_VALUE', value: '~/.account' },
        ],
        baseEnv,
        host,
      ),
    ).toEqual({
      CODEX_HOME: join('/home/ada', '.account'),
      CLAUDE_CONFIG_DIR: join('/home/ada', '.account'),
      GROK_HOME: join('/home/ada', '.account'),
      CUSTOM_VALUE: '~/.account',
    });
    expect(baseEnv.CODEX_HOME).toBe('~/.inherited-codex');
  });

  it('overrides inherited values, preserves empty strings and drops values that are not strings', () => {
    expect(
      mergeAgentEnvironment(
        [
          { name: 'OPENROUTER_API_KEY', value: 'sk-or-test' },
          { name: 'ANTHROPIC_API_KEY', value: '' },
          { name: 'OPENAI_API_KEY', value: { reference: 'op://Private/OpenAI/credential' } },
        ],
        { ANTHROPIC_API_KEY: 'inherited', OPENAI_API_KEY: 'inherited', PATH: '/bin' },
        host,
      ),
    ).toEqual({ OPENROUTER_API_KEY: 'sk-or-test', ANTHROPIC_API_KEY: '', PATH: '/bin' });
  });

  it('replaces a Windows variable whatever its inherited casing', () => {
    expect(
      mergeAgentEnvironment(
        [{ name: 'Path', value: 'C:\\agent' }],
        { path: 'C:\\inherited', OTHER: '1' },
        { home: 'C:\\Users\\ada', platform: 'win32' },
      ),
    ).toEqual({ PATH: 'C:\\agent', OTHER: '1' });
  });
});
