import { AgentConfig } from '@corral/contracts';
import { openDatabase } from '@corral/storage-sqlite';
import { expect, it } from 'vitest';
import { ImageProfileStore } from '../src/images-generation/profiles.ts';
import type { ModelRegistry } from '../src/models/registry.ts';

const custom = {
  profileId: 'illustration',
  modelProfileId: 'keyed',
  modelId: 'gpt-image-1',
  api: 'openai-images' as const,
  timeoutMs: 120000,
};
const derived = {
  profileId: 'keyed:gpt-image-1',
  modelProfileId: 'keyed',
  modelId: 'gpt-image-1',
  api: 'openai-images' as const,
  timeoutMs: 60000,
};

it('resolves an agent by the image profile id that was saved', () => {
  const db = openDatabase(':memory:');
  try {
    const registry = {
      resolve: (id: string) =>
        id === 'keyed'
          ? { ok: true as const, snapshot: { auth: 'api_key', provider: 'openai' } }
          : { ok: false as const },
      endpointOf: () => null,
      credentials: async () => 'test-key',
    } as unknown as ModelRegistry;
    const store = new ImageProfileStore(db, () => registry);
    store.put(custom);
    store.put(derived);
    const agent = AgentConfig.parse({
      name: 'Writer',
      prompt: 'Draw the figure.',
      modelProfile: 'text',
      allowedWorkTools: ['generate_image'],
      allowedCollaborationTools: [],
      outputContract: 'text',
      imageProfile: 'illustration',
    });
    expect(agent.imageProfile).toBe('illustration');
    if (!agent.imageProfile) throw new Error('the agent lost its image profile');
    expect(store.resolve(agent.imageProfile)?.profile).toMatchObject({
      profileId: 'illustration',
      modelId: 'gpt-image-1',
      timeoutMs: 120000,
    });
    // The same connection and image model can also be a newer, derived id. It does not replace
    // the agent that still names the saved one.
    expect(store.resolve('keyed:gpt-image-1')?.profile.timeoutMs).toBe(60000);
    expect(
      store
        .list()
        .map((profile) => profile.profileId)
        .sort(),
    ).toEqual(['illustration', 'keyed:gpt-image-1']);
    store.put({ ...custom, modelProfileId: 'removed' });
    expect(store.listWithStatuses().statuses).toEqual({
      illustration: { available: false, reason: expect.any(String) },
      'keyed:gpt-image-1': { available: true, reason: null },
    });
  } finally {
    db.close();
  }
});
