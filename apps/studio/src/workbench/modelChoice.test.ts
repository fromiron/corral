import { describe, expect, it } from 'vitest';
import {
  modelChoiceFor,
  modelNotReady,
  newConversationModel,
  reasoningFrom,
  reasoningValue,
  requestCommandSeed,
  sessionRunMode,
} from './modelChoice.ts';
import type { ProfileInfo } from './useModels.ts';

const profiles: ProfileInfo[] = [
  { profileId: 'model-a', label: 'OpenAI · a', available: false },
  { profileId: 'model-b', label: 'OpenAI · b', available: true },
];

describe('session run mode', () => {
  it('a server with live models runs sessions live; there is no choice to make', () => {
    expect(sessionRunMode('server', true)).toBe('live');
  });

  it('simulation stays only where live is impossible, and a disconnected model blocks instead of simulating', () => {
    expect(sessionRunMode('server', false)).toBe('mock');
    expect(sessionRunMode('browser', false)).toBe('mock');
    expect(modelNotReady({ modelProfile: 'model-a' }, profiles, 'live')).toBe(true);
    expect(modelNotReady({ modelProfile: 'model-x' }, profiles, 'live')).toBe(true);
    expect(modelNotReady({ modelProfile: 'model-b' }, profiles, 'live')).toBe(false);
    expect(modelNotReady({ modelProfile: 'model-a' }, null, 'mock')).toBe(false);
  });
});

describe('the model a new conversation starts with', () => {
  const agents = [{ agentId: 'claude' }];
  it('is the chosen one while it can be used, and nothing once it cannot', () => {
    const chosen = { modelProfile: 'model-b' };
    expect(newConversationModel(chosen, profiles, agents)).toBe(chosen);
    expect(newConversationModel({ modelProfile: 'model-a' }, profiles, agents)).toBeNull();
    expect(newConversationModel({ modelProfile: 'removed' }, profiles, agents)).toBeNull();
    expect(newConversationModel(chosen, null, agents)).toBeNull();
    expect(newConversationModel(null, profiles, agents)).toBeNull();
  });
  it('may be an external agent that is still set up', () => {
    const agent = (agentId: string) => ({ modelProfile: 'model-b', externalAgent: { agentId } });
    expect(newConversationModel(agent('claude'), profiles, agents)).toEqual(agent('claude'));
    expect(newConversationModel(agent('gone'), profiles, agents)).toBeNull();
  });
});

describe('the session model choice', () => {
  it('a saved choice wins; otherwise the first connected model', () => {
    const saved = { modelProfile: 'model-a', reasoning: { mode: 'provider_default' as const } };
    expect(modelChoiceFor(saved, profiles)).toEqual(saved);
    expect(modelChoiceFor(null, profiles)).toEqual({ modelProfile: 'model-b' });
    expect(modelChoiceFor(null, [profiles[0] as ProfileInfo])).toEqual({ modelProfile: 'model-a' });
    // The demo has no profiles; its simulated agents use the default profile.
    expect(modelChoiceFor(null, null)).toEqual({ modelProfile: 'model-a' });
  });

  it('a request sent with one model is a different command from the same text with another', () => {
    const a = requestCommandSeed('Hello', [], { modelProfile: 'model-a' });
    expect(requestCommandSeed('Hello', [], { modelProfile: 'model-a' })).toBe(a);
    expect(requestCommandSeed('Hello', [], { modelProfile: 'model-b' })).not.toBe(a);
    expect(
      requestCommandSeed('Hello', [], {
        modelProfile: 'model-a',
        reasoning: { mode: 'fixed', level: 'high' },
      }),
    ).not.toBe(a);
  });
});

describe('work reasoning', () => {
  it('the reasoning chip round-trips the default and fixed levels', () => {
    for (const policy of [
      { mode: 'provider_default' as const },
      { mode: 'fixed' as const, level: 'low' as const },
    ])
      expect(reasoningFrom(reasoningValue(policy))).toEqual(policy);
    expect(reasoningValue(undefined)).toBe('');
    expect(reasoningFrom('')).toBeUndefined();
  });

  it('provider default is a different command from a fixed level', () => {
    expect(
      requestCommandSeed('Hi', [], {
        modelProfile: 'model-a',
        reasoning: { mode: 'provider_default' },
      }),
    ).not.toBe(
      requestCommandSeed('Hi', [], {
        modelProfile: 'model-a',
        reasoning: { mode: 'fixed', level: 'medium' },
      }),
    );
  });
});
