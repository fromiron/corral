import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLiveModels } from '../src/live-models.ts';
import { ModelRegistry } from '../src/models/index.ts';

const dirs: string[] = [];
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'corral-live-models-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('live models', () => {
  it('offers GPT-6.3 Astra to a signed-in OpenAI subscription and resolves the picker choice', async () => {
    vi.stubEnv('CORRAL_CONFIG_DIR', temp());
    vi.stubEnv('CODEX_HOME', temp());
    const live = createLiveModels();
    await live.credentials.modify('openai', async () => ({
      type: 'oauth',
      access: 'fixture-access',
      refresh: 'fixture-refresh',
      expires: Date.now() + 3_600_000,
    }));
    const registry = new ModelRegistry(live.models, [], live);
    try {
      await registry.refreshStatus('openai');
      const astra = registry.profilesView().find((p) => p.profileId === 'openai:gpt-6.3-astra');
      expect(astra).toMatchObject({
        available: true,
        method: 'oauth',
        subscriptionSupported: true,
      });
      expect(registry.resolve('openai:gpt-6.3-astra', 'live')).toMatchObject({
        ok: true,
        snapshot: { provider: 'openai', modelId: 'gpt-6.3-astra' },
      });
    } finally {
      registry.close();
    }
  });

  it('a ChatGPT sign-in reaches the GPT-6.2 and GPT-6.3 models of the bundled Codex catalog', () => {
    vi.stubEnv('CORRAL_CONFIG_DIR', temp());
    vi.stubEnv('CODEX_HOME', temp());
    const live = createLiveModels();
    for (const provider of ['openai', 'openai-codex']) {
      const allowed = live.subscriptionModels?.(provider);
      expect(allowed?.has('gpt-6.3-astra')).toBe(true);
      expect(allowed?.has('gpt-6.2-astra')).toBe(true);
      expect(allowed?.has('gpt-6.2-sol')).toBe(true);
      // The models already listed stay.
      expect(allowed?.has('gpt-6.1-sol')).toBe(true);
    }
    expect(live.subscriptionModels?.('anthropic')).toBeNull();
  });
});
