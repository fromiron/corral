import type { WorkSession } from '@corral/core';
import { describe, expect, it, vi } from 'vitest';
import { demoContext } from './context.ts';

describe('demo request context', () => {
  it('reads the current session criteria and optional advisor for each request', async () => {
    const getSession = vi
      .fn()
      .mockResolvedValueOnce({
        criteria: ['Tests pass'],
        advisor: { modelProfile: 'model-a' },
      } as WorkSession)
      .mockResolvedValueOnce({ criteria: [], advisor: null });
    expect(await demoContext({ getSession }, 'session_1')).toEqual({
      sessionCriteria: ['Tests pass'],
      sessionAdvisor: { modelProfile: 'model-a' },
    });
    expect(await demoContext({ getSession }, 'session_1')).toEqual({});
    expect(getSession).toHaveBeenCalledWith('session_1');
  });
});
