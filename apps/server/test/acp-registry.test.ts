import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CatalogDiscovery } from '@corral/adapter-acp';
import { openDatabase } from '@corral/storage-sqlite';
import { expect, test, vi } from 'vitest';
import { ExternalAgentCatalogCache } from '../src/acp-registry/catalog.ts';
import { AgentRegistry, type CatalogDiscoverer } from '../src/acp-registry/service.ts';

test('registration cannot grant writes, missing binary is observed and migration replays', async () => {
  const root = mkdtempSync(join(tmpdir(), 'registry-reopen-')),
    path = join(root, 'state.sqlite');
  let db = openDatabase(path);
  try {
    const registry = new AgentRegistry(
      db,
      () => 'agent_one',
      () => new Date(0).toISOString(),
    );
    const input = { preset: 'custom', name: 'Test', command: ['corral-no-such-acp-binary'] };
    expect(() => registry.register({ ...input, command: ['bad\0arg'] })).toThrow();
    expect(() => registry.register({ ...input, accessLevel: 'brokered_write' })).toThrow();
    const agent = registry.register(input);
    expect(agent.writeCheckPassed).toBeNull();
    expect((await registry.check(agent.agentId)).probeState).toBe('not_found');
    db.pragma('user_version=57');
    db.close();
    db = openDatabase(path);
    const reopened = new AgentRegistry(
      db,
      () => 'unused',
      () => new Date(0).toISOString(),
    );
    expect(reopened.get(agent.agentId).probeState).toBe('not_found');
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
test('registry admission checks the current registration and audited write version', async () => {
  const db = openDatabase(':memory:');
  try {
    const registry = new AgentRegistry(
      db,
      () => 'acp_one',
      () => new Date(0).toISOString(),
      async () => ({ probeState: 'ready', detectedVersion: '1.2.3' }),
    );
    const agent = registry.register({ preset: 'custom', command: ['fixture'] });
    const role = { externalAgentId: agent.agentId, allowedWorkTools: ['read_file'] } as const;
    expect(() => registry.admit(role, true)).toThrow(/not ready/i);
    await registry.check(agent.agentId);
    expect(registry.admit(role, true)?.agentId).toBe(agent.agentId);
    expect(() => registry.admit({ ...role, allowedWorkTools: ['write_file'] }, false)).toThrow(
      /write/i,
    );
    registry.remove(agent.agentId);
    expect(() => registry.admit(role, true)).toThrow(/no such/i);
  } finally {
    db.close();
  }
});

const reported: CatalogDiscovery = {
  status: 'reported',
  agentVersion: '1.4.2',
  modelConfigId: 'model',
  defaultModelId: 'gemini-pro',
  models: [
    { modelId: 'gemini-pro', name: 'Gemini Pro', options: [] },
    { modelId: 'gemini-flash', name: 'Gemini Flash', options: null },
  ],
  options: [],
  warnings: [{ code: 'option_probe_failed', modelId: 'gemini-flash' }],
};
function catalogFixture() {
  const root = mkdtempSync(join(tmpdir(), 'acp-catalog-'));
  const file = join(root, 'config', 'external-agent-catalog-v1.json');
  const db = openDatabase(':memory:');
  let clock = 0;
  const probe = vi.fn(async () => ({
    probeState: 'ready' as const,
    accessLevel: 'brokered_write' as const,
    detectedVersion: '1.4.2',
    authMethods: 'advertised' as const,
  }));
  const discover = vi.fn<CatalogDiscoverer>();
  const registry = new AgentRegistry(
    db,
    () => 'agent_agy',
    () => new Date(clock++ * 60_000).toISOString(),
    probe,
    () => ({ version: '1.4.2', checkedAt: '2026-12-01T00:00:00Z' }),
    { cache: new ExternalAgentCatalogCache(file), discover },
  );
  return {
    file,
    db,
    probe,
    discover,
    registry,
    row: () =>
      (db.prepare('SELECT agent_json FROM external_agents').get() as { agent_json: string })
        .agent_json,
    close() {
      db.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test('a check stays a check and a failed discovery leaves the check and write trust as they were', async () => {
  const f = catalogFixture();
  try {
    const agent = f.registry.register({ preset: 'agy-acp' });
    expect(agent.observed).toMatchObject({
      binary: 'unknown',
      auth: 'unknown',
      catalog: { state: 'not_queried', models: [] },
      runnable: 'unknown',
    });
    const checked = await f.registry.check(agent.agentId);
    expect(f.discover).not.toHaveBeenCalled();
    expect(checked).toMatchObject({ accessLevel: 'brokered_write', authMethods: 'advertised' });
    expect(checked.observed).toMatchObject({
      binary: 'found',
      auth: 'unknown',
      catalog: { state: 'not_queried' },
      runnable: 'ready',
    });
    const before = f.row();

    f.discover.mockResolvedValueOnce({
      status: 'failed',
      reason: 'auth_required',
      agentVersion: '1.4.2',
    });
    const refused = await f.registry.discoverCatalog(agent.agentId);
    expect(f.row()).toBe(before);
    expect(f.probe).toHaveBeenCalledOnce();
    expect(refused.observed).toMatchObject({
      binary: 'found',
      auth: 'required',
      catalog: { state: 'failed', failure: { reason: 'auth_required' }, models: [] },
      runnable: 'ready',
    });

    f.discover.mockResolvedValueOnce(reported);
    const found = await f.registry.discoverCatalog(agent.agentId);
    expect(found.observed.auth).toBe('accepted');
    expect(found.observed.catalog).toMatchObject({
      state: 'reported',
      agentVersion: '1.4.2',
      defaultModelId: 'gemini-pro',
      failure: null,
      probeWarnings: [{ code: 'option_probe_failed', modelId: 'gemini-flash' }],
    });
    const observedAt = found.observed.catalog.observedAt;

    f.discover.mockResolvedValueOnce({
      status: 'failed',
      reason: 'session_refused',
      agentVersion: null,
    });
    const kept = await f.registry.discoverCatalog(agent.agentId);
    expect(kept.observed.catalog).toMatchObject({
      state: 'failed',
      observedAt,
      failure: { reason: 'session_refused' },
      models: [{ modelId: 'gemini-pro' }, { modelId: 'gemini-flash' }],
    });
    expect(f.row()).toBe(before);
    expect(f.discover).toHaveBeenCalledWith(['agy', 'acp']);

    const reopened = new AgentRegistry(
      f.db,
      () => 'unused',
      () => new Date(0).toISOString(),
      f.probe,
      undefined,
      { cache: new ExternalAgentCatalogCache(f.file), discover: f.discover },
    );
    expect(reopened.list().agents[0]?.observed.catalog.models).toHaveLength(2);
    expect(readFileSync(f.file, 'utf8')).not.toMatch(/key|token|secret|prompt/i);
    expect(statSync(f.file).mode & 0o777).toBe(0o600);
  } finally {
    f.close();
  }
});

test('one discovery runs per agent and a result for a replaced command is dropped', async () => {
  const f = catalogFixture();
  try {
    const agent = f.registry.register({ preset: 'custom', command: ['agy', 'acp'] });
    let finish!: (result: CatalogDiscovery) => void;
    f.discover.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const first = f.registry.discoverCatalog(agent.agentId);
    const second = f.registry.discoverCatalog(agent.agentId);
    expect(f.discover).toHaveBeenCalledOnce();
    f.registry.update(agent.agentId, { command: ['agy', 'acp', '--beta'] });
    finish(reported);
    await expect(first).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    await expect(second).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    expect(f.registry.get(agent.agentId)).toMatchObject({ command: ['agy', 'acp', '--beta'] });
    expect(f.registry.list().agents[0]?.observed.catalog.state).toBe('not_queried');
    expect(existsSync(f.file)).toBe(false);
  } finally {
    f.close();
  }
});

test('admission refuses agent settings on a writer role or a role without an agent', async () => {
  const f = catalogFixture();
  try {
    const agent = f.registry.register({ preset: 'agy-acp' });
    await f.registry.check(agent.agentId);
    const externalAgentConfig = { model: { configId: 'model', value: 'gemini-pro' } };
    const review = {
      externalAgentId: agent.agentId,
      externalAgentConfig,
      allowedWorkTools: ['read_file'],
      outputContract: 'review',
    };
    expect(f.registry.admit(review, true)?.agentId).toBe(agent.agentId);
    expect(() => f.registry.admit({ ...review, outputContract: 'text' }, true)).toThrow(
      /review roles/i,
    );
    const { externalAgentId: _agent, ...unbound } = review;
    expect(() => f.registry.admit(unbound, true)).toThrow(/external agent/i);
  } finally {
    f.close();
  }
});
